import { useSyncExternalStore } from 'react';
import { authState } from '../account/auth';
import { followMove } from '../agents/access';
import { createMover, MoveError, moveProblemOf, movesKey, type OnlineCopy } from './shareLocal';
import { createProjectKey, projectKeyId } from '../encryption/projectKey';
import { dropProjectKeys, movingId, projectKey, saveProjectKey } from '../encryption/projectKeys';
import { deviceSettings } from '../store/device';
import { local } from '../store';
import * as online from '../store/online';
import { deleteProject, forgetStopped, isGone, LockedError, listProjects, listTasks, shareLocalProject, stopSharing } from '../store/remote';
import { flushSync } from '../sync/syncSession';
import type { Project, Task } from '../domain/types';

// Moving projects online and back, with the server and storage of this app.

export type Shared = OnlineCopy<Project, Task>;

let last: Promise<unknown> = Promise.resolve();
const inTurn = <R>(job: () => Promise<R>): Promise<R> => {
  if (navigator.locks) return navigator.locks.request(movesKey, job) as Promise<R>;
  const result = last.then(job);
  last = result.catch(() => undefined);
  return result;
};

const account = () => authState().status === 'signed-in' ? authState().userId : '';
const movingKey = (projectId: string) => {
  const key = projectKey(account(), movingId(projectId));
  if (!key) throw new LockedError('The key is gone.');
  return key;
};
// The page can close at any moment, so the key has to be stored first.
const keepKey = (projectId: string, key: string) => {
  if (!saveProjectKey(account(), movingId(projectId), key) && local.snapshot().mode !== 'memory') throw new MoveError('not-stored');
};

export const mover = createMover<Project, Task>({
  store: local, storage: () => window.localStorage, inTurn,
  account,
  owner: () => deviceSettings().account,
  isConnected: () => navigator.onLine,
  problemOf: error => error instanceof LockedError ? 'locked' : moveProblemOf(error, { connected: navigator.onLine, signedIn: authState().status === 'signed-in' }),
  flush: flushSync,
  keys: {
    create: async projectId => {
      const key = createProjectKey();
      keepKey(projectId, key);
      return projectKeyId(key);
    },
    keep: projectId => {
      const key = projectKey(account(), projectId);
      if (!key) throw new MoveError('locked');
      keepKey(projectId, key);
    },
    forget: projectId => dropProjectKeys(account(), [movingId(projectId)]),
  },
  send: async (requestId, { project, tasks }) => shareLocalProject(requestId, project, tasks, movingKey(project.id)),
  fetch: async id => {
    const project = (await listProjects()).find(p => p.id === id);
    try { return project ? { project, tasks: await listTasks(id) } : null; } catch (error) { if (isGone(error)) return null; throw error; }
  },
  remove: async id => { try { await deleteProject(id); } catch (error) { if (!isGone(error)) throw error; } },
  stop: async id => stopSharing(id, movingKey(id)),
  forgetStopped,
  arrived: ({ project, tasks }) => { online.putProject(project); online.replaceTasks(project.id, tasks); },
  left: online.dropProject,
  moved: followMove,
});

export const useMoves = () => useSyncExternalStore(mover.subscribe, mover.pending);
window.addEventListener('storage', event => { if (event.key === movesKey || event.key === null) mover.refresh(); });

// A list that is still loading was asked for before the project existed, and
// would drop it again. Resolves to false if the online projects cannot be loaded.
export const onlineReady = () => new Promise<boolean>(resolve => {
  if (online.snapshot().status === 'failed' && navigator.onLine) void online.load();
  const check = () => {
    const { status } = online.snapshot();
    if (status === 'loading' || (status === 'off' && authState().status === 'signed-in')) return;
    unsubscribe();
    resolve(status === 'ready');
  };
  const unsubscribe = online.subscribe(check);
  check();
});
