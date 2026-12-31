import { useSyncExternalStore } from 'react';
import { authState, subscribeAuth } from '../account/auth';
import { columnById } from '../domain/columns';
import { checkKey } from '../encryption/accountKey';
import { keyFor, subscribeKeys } from '../encryption/keyStore';
import { dropProjectKeys, isMoving, onProjectKeys, projectsWithKey } from '../encryption/projectKeys';
import type { Project, Task } from '../domain/types';
import { ConnectError } from '@connectrpc/connect';
import { isWrongKey } from './exhausted';
import * as remote from './remote';
import { createTaskLists } from './taskLists';

// The projects on the server, as far as this browser knows them.

// off: nobody is signed in. failed: could not be loaded, or the connection is
// gone. What was loaded before is kept, but cannot be used until it is ready.
export type OnlineStatus = 'off' | 'loading' | 'ready' | 'failed';
export type OnlineState = { status: OnlineStatus; projects: Project[]; tasks: Task[] };

const nothing: OnlineState = { status: 'off', projects: [], tasks: [] };
let state = nothing;
const listeners = new Set<() => void>();
const set = (change: Partial<OnlineState>) => { state = { ...state, ...change }; listeners.forEach(listener => listener()); };

export const snapshot = () => state;
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useOnline = () => useSyncExternalStore(subscribe, snapshot);
export const has = (projectId: string) => state.projects.some(p => p.id === projectId);

const taskLists = createTaskLists(remote.listTasks);

async function fetchAll(timeoutMs?: number, attempt = 0): Promise<Pick<OnlineState, 'projects' | 'tasks'>> {
  // A key that is stored while the list is on its way can belong to a newer project.
  const { userId } = authState(), known = projectsWithKey(userId).filter(id => !isMoving(id));
  const listed = await remote.listWithDigests(timeoutMs), projects = listed.map(p => p.project);
  dropProjectKeys(userId, known.filter(id => !projects.some(p => p.id === id)));
  const tasks = (await Promise.all(listed.filter(p => !p.project.locked).map(p => taskLists.read(p.project.id, p.digest, timeoutMs)))).flat();
  // The columns of a project can change between the two requests.
  if (attempt < 2 && tasks.some(t => !columnById(projects.find(p => p.id === t.projectId)!, t.status))) { taskLists.forget(); return fetchAll(timeoutMs, attempt + 1); }
  return { projects, tasks };
}

// Keeps a copy of every project key for the person's other devices. What fails is
// tried again with the next refresh.
let copying = false, outdatedKey = '';
async function saveCopies() {
  const current = session, own = keyFor(person)?.id;
  if (copying || !own || own === outdatedKey) return;
  copying = true;
  for (const { id } of state.projects.filter(p => !p.locked && p.copyKeyId !== own)) {
    try {
      const copyKeyId = await remote.saveCopy(id);
      if (current !== session) break;
      set({ projects: state.projects.map(p => p.id === id ? { ...p, copyKeyId } : p) });
    } catch (error) {
      if (!(error instanceof ConnectError && isWrongKey(error))) continue;
      outdatedKey = own;
      // Finds out that there is a newer key, which the app then asks for.
      void checkKey().catch(() => undefined);
      break;
    }
  }
  copying = false;
}
// Everything is listed again after this time, whatever the digests say. This also
// draws again what depends on the time, such as "Today".
const listAllAfter = 5 * 60_000;
let listedAllAt = 0;
const isShown = ({ projects, tasks }: Pick<OnlineState, 'projects' | 'tasks'>) => state.status === 'ready'
  && tasks.length === state.tasks.length && tasks.every((task, i) => task === state.tasks[i]) && JSON.stringify(projects) === JSON.stringify(state.projects);
const show = (next: Pick<OnlineState, 'projects' | 'tasks'>, all = true) => {
  if (all) listedAllAt = Date.now();
  if (all || !isShown(next)) set({ status: 'ready', ...next });
  void saveCopies();
};

// Goes up when someone signs in or out, so that answers for the previous person are dropped.
let session = 0;

export async function load() {
  const current = session;
  set({ status: 'loading' });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      taskLists.forget();
      const next = await fetchAll();
      if (current === session) show(next);
      return;
    } catch {
      if (current !== session) return;
      if (attempt < 4) await new Promise(resolve => setTimeout(resolve, [300, 600, 1200, 2000][attempt]));
      if (current !== session) return;
    }
  }
  set({ status: 'failed' });
}

// For after a change whose result is not known here, such as an undo. What is
// still being loaded can be from before it, and is dropped.
export async function reload() {
  const current = ++session;
  taskLists.forget();
  try {
    const next = await fetchAll();
    if (current === session) show(next);
  } catch (error) {
    if (current === session && state.status === 'loading') set({ status: 'failed' });
    throw error;
  }
}

// For each request of a refresh. Without a limit, one that is never answered would
// stop all later ones. A slow phone needs about a minute to list thousands of tasks.
const refreshTimeout = 120_000;
let refreshing = false, paused = false, failures = 0;
// While a card is being dragged, the list must not change under it.
export const pause = (value: boolean) => { paused = value; };

// Picks up what other members changed. Skipped while it could undo something in progress here.
export async function refresh() {
  if (state.status === 'off' || state.status === 'loading' || refreshing || document.hidden || paused || remote.writes.pending) return;
  refreshing = true;
  const current = session, epoch = remote.writes.epoch;
  // The clock can also be set back.
  const all = state.status !== 'ready' || Math.abs(Date.now() - listedAllAt) >= listAllAfter;
  if (all) taskLists.forget();
  try {
    const next = await fetchAll(refreshTimeout);
    failures = 0;
    if (current === session && epoch === remote.writes.epoch && !paused) show(next, all);
  } catch {
    // One failed request is not worth hiding anything for.
    failures++;
    if (current === session && (failures > 1 || !navigator.onLine)) set({ status: 'failed' });
  }
  refreshing = false;
}

// The changes below show the server's answer to something done here at once.
export const putProject = (project: Project) => set({ projects: has(project.id) ? state.projects.map(p => p.id === project.id ? project : p) : [...state.projects, project] });
export const putColumns = (project: Project, tasks: Task[]) => set({ projects: state.projects.map(p => p.id === project.id ? project : p), tasks: [...state.tasks.filter(t => t.projectId !== project.id), ...tasks] });
export const dropProject = (id: string) => set({ projects: state.projects.filter(p => p.id !== id), tasks: state.tasks.filter(t => t.projectId !== id) });
export const putTask = (task: Task) => set({ tasks: state.tasks.some(t => t.id === task.id) ? state.tasks.map(t => t.id === task.id ? task : t) : [...state.tasks, task] });
export const dropTask = (id: string) => set({ tasks: state.tasks.filter(t => t.id !== id) });
export const replaceTasks = (projectId: string, tasks: Task[]) => set({ tasks: [...state.tasks.filter(t => t.projectId !== projectId), ...tasks] });

let person = '', encryptionKey: string | undefined;
subscribeAuth(() => {
  const { status, userId } = authState();
  const next = status === 'signed-in' ? userId : '';
  if (next === person) return;
  person = next;
  encryptionKey = keyFor(person)?.id;
  outdatedKey = '';
  session++;
  remote.forgetOpened();
  taskLists.forget();
  set(nothing);
});
// Another tab has unlocked a project, or this browser was cleared there.
onProjectKeys(() => { if (state.status === 'ready') void reload().catch(() => undefined); });
// An encryption key that was just entered opens projects that were locked.
subscribeKeys(() => {
  const id = keyFor(person)?.id;
  if (id === encryptionKey) return;
  encryptionKey = id;
  if (id && state.status === 'ready') void reload().catch(() => undefined);
});
window.addEventListener('offline', () => { if (state.status === 'ready') set({ status: 'failed' }); });
window.addEventListener('online', () => void refresh());
