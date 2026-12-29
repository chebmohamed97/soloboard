import { useSyncExternalStore } from 'react';
import { createClient } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import { authState } from '../account/auth';
import type { Project, Task } from '../domain/types';
import { SoloBoard } from '../gen/soloboard/v1/soloboard_connect';
import { explainMove, isMoveError } from '../sharing/explainMove';
import { mover, onlineReady } from '../sharing/sharing';
import { deleteOnline, keepStorage, leaveProject, local, moveToProject, steps } from '../store';
import { subscribeDevice } from '../store/device';
import * as online from '../store/online';
import * as remote from '../store/remote';
import { browserEnvironment } from '../sync';
import { activeAccess, chooseProject, noteUse } from './access';
import { refuse } from './arguments';
import { createConnection } from './connection';
import { unreachable, type Undo } from './places';
import { problemOf } from './problems';
import { runTool, type ToolSources } from './tools';

// Lets agents use SoloBoard in this browser, see SPEC-mcp.md. The two calls identify the
// browser and not the person, so they are made without the sign-in.

const client = createClient(SoloBoard, createGrpcWebTransport({ baseUrl: window.location.origin, useBinaryFormat: true }));
const identify = (secret: string) => ({ headers: { Authorization: `Bearer ${secret}` } });

type Watcher = {
  // The app shows what was deleted, and offers to undo it.
  onDeleted: (taskCount: number, undo: Undo, project?: { id: string; name: string }) => void;
  onNoteDeleted: (id: string, undo: Undo) => void;
};
let watcher: Watcher | undefined;
export const watchAgents = (next: Watcher) => { watcher = next; return () => { watcher = undefined; }; };

// Shows a change on the server at once, unless this tab has not loaded the project yet.
const show = async (request: Promise<Task>) => { const task = await request; if (online.has(task.projectId)) online.putTask(task); return task; };
const showProject = (project: Project) => { if (online.has(project.id)) online.putProject(project); return project; };
const reload = () => { void online.reload().catch(() => undefined); };
const explained = async <T>(move: Promise<T>): Promise<T> => { try { return await move; } catch (error) { return isMoveError(error) ? refuse(explainMove(error)) : Promise.reject(error); } };
const undoOnline = (token: string): Undo => async () => { await remote.undoTask(token); await online.reload(); };

const sources: ToolSources = {
  access: activeAccess,
  local: () => { local.refresh(); return local.snapshot(); },
  isOnline: () => navigator.onLine && authState().status === 'signed-in',
  change: async (apply, must) => {
    const isEmpty = () => { const { tasks, notes } = local.snapshot().data; return !tasks.length && !notes.length; };
    const isFirst = isEmpty(), result = await local.change(apply, must);
    if (isFirst && !isEmpty()) keepStorage();
    return result;
  },
  shared: {
    listProjects: remote.listProjects, listTasks: remote.listTasks,
    createTask: task => show(remote.createTask(task)),
    updateTask: edit => show(remote.updateTask(edit)),
    moveTask: (task, status) => show(remote.moveTask(task, status)),
    placeTask: async (task, status, ids) => { const tasks = await remote.placeTask(task, status, ids); if (online.has(task.projectId)) online.replaceTasks(task.projectId, tasks); return tasks; },
    moveToProject: async (task, projectId, status) => {
      if (!await onlineReady()) refuse(unreachable);
      const isLoaded = (id: string) => online.has(id) || local.snapshot().data.projects.some(p => p.id === id);
      if (!isLoaded(task.projectId) || !isLoaded(projectId)) await online.reload();
      if (!isLoaded(task.projectId) || !isLoaded(projectId)) refuse(unreachable);
      return (await moveToProject(task, projectId, status)).task;
    },
    deleteTask: async id => { const { undoToken } = await remote.deleteTask(id); online.dropTask(id); return undoOnline(undoToken); },
    deleteFinishedTasks: async projectId => { const { tasks, undoToken } = await remote.deleteFinishedTasks(projectId); tasks.forEach(t => online.dropTask(t.id)); return { tasks, undo: undoOnline(undoToken) }; },
    renameProject: async (project, name) => showProject(await remote.renameProject(project, name)),
    updateColumns: async (current, edit) => { const { project, tasks } = await remote.updateColumns(current, edit); if (online.has(project.id)) online.putColumns(project, tasks); return project; },
    deleteProject: async id => (await deleteOnline(id)).undo,
    leaveProject,
    listMembers: remote.listMembers,
    removeMember: async (id, userId) => { await remote.removeMember(id, userId); reload(); },
  },
  move: {
    ready: async () => { if (!await onlineReady()) refuse(unreachable); },
    stop: async (id, tasks) => {
      const project = online.snapshot().projects.find(p => p.id === id) ?? refuse(unreachable);
      await explained(mover.stop(id, project.name, { project, tasks }));
    },
  },
  choose: chooseProject,
  problemOf,
  deleted: (ids, undo, project) => { ids.forEach(id => steps.forget(id)); watcher?.onDeleted(ids.length, undo, project); },
  noteDeleted: (id, undo) => watcher?.onNoteDeleted(id, undo),
};

const name = 'soloboard-agents';
const connection = createConnection({
  ...browserEnvironment(name),
  secret: () => activeAccess()?.secret,
  onSecret: subscribeDevice,
  // Without locks every tab waits, and the server passes calls to the newest one.
  alone: (signal, run) => navigator.locks ? navigator.locks.request(name, { signal }, run) : run(),
  transport: {
    wait: async (secret, signal) => (await client.awaitAgentCall(remote.empty(), { ...identify(secret), signal, timeoutMs: 40_000 })).call,
    answer: async (secret, callId, { text, isError }) => { await client.answerAgentCall({ callId, text, isError }, { ...identify(secret), timeoutMs: 15_000 }); },
  },
  run: call => { noteUse(); return runTool(sources, call.tool, call.arguments); },
});

export const startAgents = connection.start;
export const useConnectionState = () => useSyncExternalStore(connection.subscribe, connection.state);
