import { useMemo, useRef, useSyncExternalStore } from 'react';
import type { Board, Column, Note, Project, Status, StoredProject, StoredTask, Subtask, Task } from '../domain/types';
import type { ColumnsEdit, NewNote, NewTask, NoteEdit, TaskEdit } from './edits';
import { createLocalStore, dataKey, StoreError } from './local';
import { isProjectFull, projectFull } from './exhausted';
import * as online from './online';
import * as remote from './remote';
import { emptyBoard } from './schema';
import { createStepSaver, usePending, withPending } from './steps';
import { transfer, TwoCopies } from './transfer';
import { keepUnchanged } from './unchanged';
import { sameColumns } from '../domain/columns';
import { authState } from '../account/auth';
import { dropProjectKeys, projectKey, saveProjectKey } from '../encryption/projectKeys';

// One interface for projects in this browser and on the server. The project
// decides where a change goes, and both show up in useBoard.

export { workspaceId } from './schema';
export { useOnline } from './online';
export { TwoCopies } from './transfer';

export const local = createLocalStore({ storage: () => window.localStorage, locks: navigator.locks });
export const useLocal = () => useSyncExternalStore(local.subscribe, local.snapshot);

window.addEventListener('storage', event => { if (event.key === dataKey || event.key === null) local.refresh(); });
// A page that was frozen or kept for the back button has missed those events.
window.addEventListener('pageshow', () => local.refresh());
document.addEventListener('visibilitychange', () => { if (!document.hidden) local.refresh(); });

const localProject = (p: StoredProject): Project => ({ ...p, location: 'local', owned: true, memberCount: 0, ownerName: '' });
const localTask = (t: StoredTask): Task => ({ ...t, createdBy: '' });

const isLocal = (projectId: string) => local.snapshot().data.projects.some(p => p.id === projectId);
// If the same project exists in both places, only the one here is shown and used.
const isOnline = (projectId: string) => online.has(projectId) && !isLocal(projectId);

// Asks the browser not to clear this site's data on its own when space runs low.
export const keepStorage = () => { void navigator.storage?.persist?.().catch(() => undefined); };

export const createProject = (name: string, columns: Column[]) => local.createProject(name, columns).then(localProject);
// The version on screen, which a change to it is based on.
const changedElsewhere = () => new StoreError('conflict', 'This was changed somewhere else.');
const onlineProject = (id: string) => online.snapshot().projects.find(p => p.id === id) ?? (() => { throw changedElsewhere(); })();

export async function renameProject(id: string, name: string): Promise<Project> {
  if (!isOnline(id)) return localProject(await local.renameProject(id, name));
  for (let attempt = 0; ; attempt++) {
    try {
      const saved = await remote.renameProject(onlineProject(id), name.trim());
      online.putProject(saved);
      return saved;
    } catch (error) {
      // The columns were changed on another device. Their names are stored with this one.
      if (!remote.isConflict(error) || attempt) throw error;
      await online.reload();
    }
  }
}

export async function updateColumns(edit: ColumnsEdit): Promise<void> {
  if (!isOnline(edit.id)) { await local.updateColumns(edit); return; }
  const current = onlineProject(edit.id);
  if (!sameColumns(current.columns, edit.before)) throw changedElsewhere();
  const { project, tasks } = await loadOnConflict(remote.updateColumns(current, { ...edit, columns: edit.columns.map(c => ({ ...c, name: c.name.trim() })) }));
  online.putColumns(project, tasks);
}

export type Deletion = { undo: () => Promise<void> };
export async function deleteProject(id: string): Promise<Deletion> {
  return isOnline(id) ? deleteOnline(id) : local.deleteProject(id);
}
export async function deleteOnline(id: string): Promise<Deletion> {
  const { userId } = authState(), key = projectKey(userId, id);
  const { undoToken } = await remote.deleteProject(id);
  online.dropProject(id);
  return { undo: async () => {
    await remote.undoProject(undoToken);
    if (key) saveProjectKey(userId, id, key);
    await online.reload();
  } };
}
export async function leaveProject(id: string) {
  const me = (await remote.listMembers(id)).find(m => m.you);
  if (!me) throw new Error('not a member');
  await remote.removeMember(id, me.userId);
  dropProjectKeys(authState().userId, [id]);
  online.dropProject(id);
}

export async function getTask(projectId: string, id: string): Promise<Task | undefined> {
  if (isOnline(projectId)) {
    const task = await remote.getTask(projectId, id);
    if (task) online.putTask(task);
    return task;
  }
  const task = local.snapshot().data.tasks.find(t => t.id === id);
  return task && localTask(task);
}
// After a conflict the person needs to see what is there now, such as the columns
// of the board, or that they can only view it.
const loadOnConflict = async <T>(request: Promise<T>) => {
  try { return await request; } catch (error) { if (remote.isConflict(error) || remote.isViewOnly(error)) await online.reload(); throw error; }
};
const saveOnline = async (request: Promise<Task>) => {
  const task = await request.catch(error => { throw isProjectFull(error) ? projectFull() : error; });
  online.putTask(task);
  return task;
};
export async function createTask(task: NewTask): Promise<Task> {
  if (isOnline(task.projectId)) return saveOnline(loadOnConflict(remote.createTask(task)));
  const isFirst = !local.snapshot().data.tasks.length;
  const saved = await local.createTask(task);
  if (isFirst) keepStorage();
  return localTask(saved);
}
export async function updateTask(projectId: string, edit: TaskEdit): Promise<Task> {
  if (!isOnline(projectId)) return localTask(await local.updateTask(edit));
  // The sub-tasks are stored in the same document, so it needs the ones of that version.
  const current = online.snapshot().tasks.find(t => t.id === edit.id);
  if (current?.version !== edit.version) throw changedElsewhere();
  return saveOnline(loadOnConflict(remote.updateTask({ ...edit, projectId, subtasks: current.subtasks })));
}
export const setStatus = async (task: Task, status: Status): Promise<Task> => isOnline(task.projectId) ? saveOnline(loadOnConflict(remote.moveTask(task, status))) : localTask(await local.setStatus(task.id, status));

// ids is the whole column in its new order.
export async function placeTask(task: Task, status: Status, ids: string[]): Promise<void> {
  if (!isOnline(task.projectId)) { await local.placeTask(task.id, status, ids); return; }
  online.replaceTasks(task.projectId, await loadOnConflict(remote.placeTask(task, status, ids)));
}

async function removeTask({ id, projectId }: Task, version?: number): Promise<Deletion> {
  if (!isOnline(projectId)) return local.deleteTask(id, version);
  const { undoToken } = await loadOnConflict(remote.deleteTask(id, version));
  online.dropTask(id);
  return { undo: async () => { await remote.undoTask(undoToken); await online.reload(); } };
}
export async function deleteTask(task: Task): Promise<Deletion> {
  const deletion = await removeTask(task);
  steps.forget(task.id);
  return deletion;
}

// Moves a task as it is saved, to the bottom of a column of another project. It
// gets a new id, unless both projects are in this browser.
export async function moveToProject({ id, projectId: from }: Pick<Task, 'id' | 'projectId'>, projectId: string, status: Status): Promise<{ task: Task } & Deletion> {
  // Sub-tasks that are still being saved have to come along.
  if (steps.snapshot().has(id)) await steps.send(id);
  if (!isOnline(from) && !isOnline(projectId)) {
    const { task, undo } = await local.moveToProject(id, projectId, status);
    return { task: localTask(task), undo };
  }
  const original = await getTask(from, id);
  if (!original || original.projectId !== from) throw new StoreError('gone', 'This task was deleted or moved.');
  try {
    const { title, description, due, subtasks, version } = original;
    const moved = await transfer({
      copy: () => createTask({ projectId, status, title, description, due, subtasks }),
      removeOriginal: async () => (await removeTask(original, version)).undo,
      removeCopy: copy => removeTask(copy, copy.version),
      isRefused: error => error instanceof StoreError || remote.isRefused(error),
    });
    steps.forget(id);
    return moved;
  } catch (error) {
    // Shows what is there now.
    if (error instanceof TwoCopies) await online.reload().catch(() => undefined);
    const name = online.snapshot().projects.find(p => p.id === projectId)?.name;
    throw isProjectFull(error) ? projectFull(name && `“${name}”`) : error;
  }
}

// Notes are only ever in this browser and its encrypted copies.
export async function createNote(note: NewNote): Promise<Note> {
  const { notes, tasks } = local.snapshot().data;
  const saved = await local.createNote(note);
  if (!notes.length && !tasks.length) keepStorage();
  return saved;
}
export const updateNote = (edit: NoteEdit): Promise<Note> => local.updateNote(edit);
export const deleteNote = (id: string): Promise<Deletion> => local.deleteNote(id);

export const { isViewOnly } = remote;
export const isConflict = (error: unknown) => error instanceof StoreError ? error.code === 'conflict' : remote.isConflict(error);

const loadOnViewOnly = async <T>(request: Promise<T>) => { try { return await request; } catch (error) { if (remote.isViewOnly(error)) await online.reload(); throw error; } };
export const steps = createStepSaver({
  update: async (task, list) => isOnline(task.projectId) ? saveOnline(loadOnViewOnly(remote.updateTask({ ...task, status: undefined, subtasks: list }))) : localTask(await local.updateSubtasks(task.id, list, task.version)),
  latest: task => getTask(task.projectId, task.id),
  isConflict,
});
export const saveSteps = (task: Task, list: Subtask[]) => steps.save(task, list);

function useUnchanged<T extends { id: string }>(items: T[]) {
  const last = useRef(items);
  return last.current = useMemo(() => keepUnchanged(last.current, items), [items]);
}

// Everything there is to show, with sub-task edits that are still being saved.
export function useBoard() {
  const { data } = useLocal(), remoteState = online.useOnline(), pending = usePending(steps);
  const projects = useUnchanged(useMemo(() => {
    const own = data.projects.map(localProject), ids = new Set(own.map(p => p.id));
    return [...own, ...remoteState.projects.filter(p => !ids.has(p.id))];
  }, [data.projects, remoteState.projects]));
  const saved = useUnchanged(useMemo(() => {
    const ids = new Set([...data.projects, ...data.tasks].map(item => item.id));
    // While an account is being moved, its tasks can be in both places.
    return [...data.tasks.map(localTask), ...remoteState.tasks.filter(t => !ids.has(t.projectId) && !ids.has(t.id))];
  }, [data.projects, data.tasks, remoteState.tasks]));
  const tasks = useMemo(() => withPending(saved, pending), [saved, pending]);
  return { projects, tasks, pending };
}

// The latest import can be undone for as long as nothing else has changed since.
let lastImport: { before: Board; revision: number } | null = null;
const importListeners = new Set<() => void>();
const setLastImport = (next: typeof lastImport) => { lastImport = next; importListeners.forEach(listener => listener()); };
local.subscribe(() => { if (lastImport && lastImport.revision !== local.snapshot().data.revision) setLastImport(null); });
const subscribeImport = (listener: () => void) => { importListeners.add(listener); return () => { importListeners.delete(listener); }; };
export const useCanUndoImport = () => useSyncExternalStore(subscribeImport, () => lastImport !== null);

// Writes imported data in one step. `apply` turns the latest board into the new one.
export async function importBoard(apply: (current: Board) => Board) {
  const done = await local.change(data => {
    const { projects, tasks, notes, revision } = data;
    const before: Board = { projects, tasks, notes };
    const board = apply(before);
    const changed = board.projects !== projects || board.tasks !== tasks || board.notes !== notes;
    return { board: changed ? board : data, result: { before, revision: revision + 1, changed } };
  });
  // Another change can already have followed.
  if (done.changed && done.revision === local.snapshot().data.revision) setLastImport(done);
  const { tasks, notes } = local.snapshot().data;
  if (tasks.length || notes.length) keepStorage();
}
export async function undoImport() {
  const undoing = lastImport;
  if (!undoing) return;
  await local.change(({ revision }) => {
    if (revision !== undoing.revision) throw new StoreError('conflict', 'Something was changed since the import, so it can no longer be undone.');
    return { board: undoing.before, result: undefined };
  });
}

// Leaves out the sync state, which turns sync off: clearing this browser must
// not delete tasks on other devices.
export const removeEverything = () => local.rewrite(() => emptyBoard());
