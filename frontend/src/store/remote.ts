import { Empty } from '@bufbuild/protobuf';
import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcWebTransport } from '@connectrpc/connect-web';
import { SoloBoard } from '../gen/soloboard/v1/soloboard_connect';
import { type Project as WireProject, type ProjectWithTasks, type Task as WireTask } from '../gen/soloboard/v1/soloboard_pb';
import { authState, endSignIn, refreshAccessToken } from '../account/auth';
import { DamagedError } from '../backup/gzip';
import { KeyNeededError } from '../encryption/document';
import { keyFor } from '../encryption/keyStore';
import { knownKey } from '../encryption/ownKey';
import { openContent, openCopy, projectKeyId, sealContent, sealCopy, type ContentKind } from '../encryption/projectKey';
import { projectKey, saveProjectKey } from '../encryption/projectKeys';
import { isSignedOut } from './exhausted';
import type { Column, Project, Status, StoredProject, StoredTask, Task } from '../domain/types';
import type { ColumnsEdit, NewTask } from './edits';
import { InvalidData, projectDocument, readProjectDocument, readTaskDocument, taskDocument, type TaskContent } from './schema';
import { columnsFromWire } from './wire';

// Projects that live on the server. They need a connection and a sign-in. What
// people write in them is encrypted and decrypted here, so that the rest of the
// app works with ordinary projects and tasks.

const transport = createGrpcWebTransport({
  baseUrl: window.location.origin,
  useBinaryFormat: true,
  interceptors: [next => async req => {
    const token = await refreshAccessToken();
    if (token) req.header.set('Authorization', `Bearer ${token}`);
    try { return await next(req); }
    catch (error) { if (isSignedOut(error)) void endSignIn(); throw error; }
  }],
});
export const rpc = createClient(SoloBoard, transport);
export const empty = () => new Empty();

// This browser does not have the key of the project.
export class LockedError extends Error {}
const keyOf = (projectId: string) => {
  const key = projectKey(authState().userId, projectId);
  if (!key) throw new LockedError('The key of this project is needed.');
  return key;
};

// Refreshing reads everything again, and most of it is the same as before.
// Exported for its test.
export const opened = new Map<string, { projectId: string; content: Uint8Array; key: string; read: unknown }>();
export const forgetOpened = () => opened.clear();
// What the server no longer lists is not kept either. If it comes back, it is opened again.
const forgetWhere = (isGone: (name: string, projectId: string) => boolean) => opened.forEach(({ projectId }, name) => { if (isGone(name, projectId)) opened.delete(name); });
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
// Returns null for content that is damaged. It goes through the same checks as an imported file.
async function open<T>(kind: ContentKind, id: string, projectId: string, content: Uint8Array, key: string, read: (document: string) => T): Promise<T | null> {
  const name = `${kind}:${id}`, known = opened.get(name);
  if (known && known.key === key && sameBytes(known.content, content)) return known.read as T;
  try {
    const result = read(await openContent(content, key, kind));
    // The content is a view of the whole answer. Only a copy lets go of the rest.
    opened.set(name, { projectId, content: content.slice(), key, read: result });
    return result;
  } catch (error) {
    if (error instanceof DamagedError || error instanceof InvalidData) return null;
    throw error;
  }
}

async function taskFromWire(t: WireTask, key: string): Promise<Task> {
  const content = await open<TaskContent>('task', t.id, t.projectId, t.content, key, readTaskDocument);
  return {
    id: t.id, projectId: t.projectId, ...(content ?? { title: 'Damaged task', description: '', subtasks: [], damaged: true }),
    status: t.columnId, order: t.position, version: t.version, createdAt: t.createdAt, updatedAt: t.updatedAt, createdBy: t.createdByName,
  };
}
const tasksFromWire = (tasks: WireTask[], key: string) => Promise.all(tasks.map(t => taskFromWire(t, key)));

// With the encryption key, this browser gets the project key without asking for it.
async function keyFromCopy(p: WireProject): Promise<string | undefined> {
  const account = authState().userId, own = knownKey(keyFor(account), p.ownKeyId);
  const key = own && await openCopy(p.ownSealedKey, p.keyId, own.key);
  // Keys must not come back to a browser that was cleared in the meantime.
  if (!key || authState().userId !== account || !keyFor(account)) return undefined;
  saveProjectKey(account, p.id, key);
  return key;
}
// Stores the project key for the person's other devices. Returns the ID of the
// encryption key it is encrypted with, or '' if this browser does not have both keys.
export async function saveCopy(projectId: string): Promise<string> {
  const account = authState().userId, own = keyFor(account), key = projectKey(account, projectId);
  if (!own || !key) return '';
  await rpc.saveProjectKey({ projectId, accountKeyId: own.id, sealedKey: await sealCopy(key, own.key) }, { timeoutMs: 10_000 });
  return own.id;
}

async function projectFromWire(p: WireProject, key = projectKey(authState().userId, p.id)): Promise<Project> {
  if (!key || await projectKeyId(key) !== p.keyId) key = await keyFromCopy(p);
  const project = { id: p.id, color: p.color, createdAt: p.createdAt, updatedAt: p.createdAt, location: 'online' as const, owned: p.owned, memberCount: p.memberCount, ownerName: p.ownerName, version: p.version, viewOnly: p.role === 'viewer', keyId: p.keyId, copyKeyId: p.ownKeyId };
  const columns = columnsFromWire(p.columns);
  if (!key) return { ...project, name: 'Locked project', columns, locked: true };
  // The names of the columns can change without the document, when only their colors do.
  const names = await open('project', p.id, p.id, p.content, key, document => document);
  let content: Pick<Project, 'name' | 'columns'> = { name: 'Damaged project', columns };
  if (names !== null) try { content = readProjectDocument(names, columns); } catch (error) { if (!(error instanceof InvalidData)) throw error; }
  return { ...project, ...content };
}

// Lets the background refresh tell that a change was in flight while it was reading.
export const writes = { pending: 0, epoch: 0 };
const write = async <T>(change: () => Promise<T>) => {
  writes.pending++; writes.epoch++;
  try { return await change(); } finally { writes.pending--; writes.epoch++; }
};
export const isConflict = (e: unknown) => e instanceof ConnectError && e.code === Code.Aborted;
// The person can only view this project.
export const isViewOnly = (e: unknown) => e instanceof ConnectError && e.code === Code.PermissionDenied;
export const isInvalid = (e: unknown) => e instanceof ConnectError && e.code === Code.InvalidArgument;
export const isGone = (e: unknown) => e instanceof ConnectError && e.code === Code.NotFound;
// The server answered that it did not make the change. After any other failure it may have.
const refusals = [Code.NotFound, Code.Aborted, Code.PermissionDenied, Code.InvalidArgument, Code.FailedPrecondition, Code.Unauthenticated, Code.ResourceExhausted];
export const isRefused = (e: unknown) => e instanceof ConnectError && refusals.includes(e.code);

const sealTask = (task: TaskContent, key: string) => sealContent(taskDocument(task), key, 'task');
const sealProject = (name: string, columns: Column[], key: string) => sealContent(projectDocument(name, columns), key, 'project');
// What the server gets to know about the columns.
const bareColumns = (columns: Column[]) => columns.map(({ id, color, done }) => ({ id, color, done }));

// The digest changes with the tasks of the project. A server from before it was added sends ''.
export async function listWithDigests(timeoutMs?: number) {
  const { projects } = await rpc.listProjects(empty(), { timeoutMs }), listed = new Set(projects.map(p => p.id));
  forgetWhere((_, projectId) => !listed.has(projectId));
  return Promise.all(projects.map(async p => ({ project: await projectFromWire(p), digest: p.tasksDigest })));
}
export const listProjects = async () => (await listWithDigests()).map(p => p.project);
export const renameProject = ({ id: projectId, columns, version }: Project, name: string) => write(async () => {
  const key = keyOf(projectId);
  return projectFromWire(await rpc.renameProject({ projectId, version, keyId: await projectKeyId(key), content: await sealProject(name, columns, key) }));
});
export const deleteProject = (projectId: string) => write(() => rpc.deleteProject({ projectId }));
export const undoProject = (undoToken: string) => write(() => rpc.undoDeleteProject({ undoToken }));
export async function listTasks(projectId: string, timeoutMs?: number) {
  const key = keyOf(projectId);
  const { tasks } = await rpc.listTasks({ projectId }, { timeoutMs }), listed = new Set(tasks.map(t => `task:${t.id}`));
  forgetWhere((name, of) => of === projectId && name.startsWith('task:') && !listed.has(name));
  return tasksFromWire(tasks, key);
}
export const getTask = async (projectId: string, taskId: string) => (await listTasks(projectId)).find(t => t.id === taskId);
export const createTask = (task: NewTask) => write(async () => {
  const key = keyOf(task.projectId);
  return taskFromWire(await rpc.createTask({ projectId: task.projectId, columnId: task.status, keyId: await projectKeyId(key), content: await sealTask({ ...task, title: task.title.trim() }, key) }), key);
});
// Without a status, the task stays in its column.
export const updateTask = (task: TaskContent & { id: string; projectId: string; status?: Status; version: number }) => write(async () => {
  const key = keyOf(task.projectId);
  return taskFromWire(await rpc.updateTask({ taskId: task.id, columnId: task.status ?? '', version: task.version, keyId: await projectKeyId(key), content: await sealTask({ ...task, title: task.title.trim() }, key) }), key);
});
type Place = Pick<Task, 'id' | 'projectId'>;
export const moveTask = ({ id: taskId, projectId }: Place, status: Status) => write(async () => {
  const key = keyOf(projectId);
  return taskFromWire(await rpc.moveTask({ taskId, columnId: status }), key);
});
export const placeTask = ({ id: taskId, projectId }: Place, status: Status, seenIds: string[]) => write(async () => {
  const key = keyOf(projectId);
  return tasksFromWire((await rpc.placeTask({ taskId, columnId: status, seenIds })).tasks, key);
});
// With a version, only if the task was not changed since.
export const deleteTask = (taskId: string, version = 0) => write(() => rpc.deleteTask({ taskId, version }));
export const deleteFinishedTasks = (projectId: string) => write(async () => {
  const key = keyOf(projectId);
  const { tasks, undoToken } = await rpc.deleteFinishedTasks({ projectId });
  return { tasks: await tasksFromWire(tasks, key), undoToken };
});
export const undoTask = (undoToken: string) => write(() => rpc.undoDeleteTask({ undoToken }));
export type Role = 'editor' | 'viewer';
const roleFromWire = (role: string): Role => role === 'editor' ? 'editor' : 'viewer';
export const createInvite = (projectId: string, email: string, role: Role) => rpc.createInvite({ projectId, email, role });
export const listInvites = async (projectId: string) => (await rpc.listInvites({ projectId })).invites.map(i => ({ email: i.email, role: roleFromWire(i.role), expiresAt: i.expiresAt }));
export const cancelInvite = (projectId: string, email: string) => rpc.cancelInvite({ projectId, email });
export const setMemberRole = (projectId: string, userId: string, role: Role) => rpc.setMemberRole({ projectId, userId, role });
export const acceptInvite = (token: string) => write(async () => projectFromWire(await rpc.acceptInvite({ token })));
export const listMembers = async (projectId: string) => (await rpc.listMembers({ projectId })).members.map(m => ({ userId: m.userId, name: m.name, email: m.email, owner: m.owner, you: m.you, role: roleFromWire(m.role) }));
export const removeMember = (projectId: string, userId: string) => write(() => rpc.removeMember({ projectId, userId }));
// Neither may wait forever: the project cannot be used here until there is an answer.
const moveTimeout = { timeoutMs: 60_000 };
const fromWireWithTasks = async ({ project, tasks }: ProjectWithTasks, key: string) => ({ project: await projectFromWire(project!, key), tasks: await tasksFromWire(tasks, key) });
export const shareLocalProject = (requestId: string, project: StoredProject, tasks: StoredTask[], key: string) => write(async () => {
  const account = authState().userId, own = keyFor(account);
  if (!own) throw new KeyNeededError();
  const answer = await rpc.shareLocalProject({
    requestId, color: project.color, columns: bareColumns(project.columns), content: await sealProject(project.name.trim(), project.columns, key),
    tasks: await Promise.all(tasks.map(async t => ({ columnId: t.status, content: await sealTask(t, key) }))),
    // With the project, so that it is never online without a copy that its owner can open elsewhere.
    keyId: await projectKeyId(key), accountKeyId: own.id, ownSealedKey: await sealCopy(key, own.key),
  }, moveTimeout);
  saveProjectKey(account, answer.project!.id, key);
  const shared = await fromWireWithTasks(answer, key);
  return { ...shared, project: { ...shared.project, copyKeyId: own.id } };
});
export const updateColumns = ({ id: projectId, name, version }: Project, { columns, moves }: ColumnsEdit) => write(async () => {
  const key = keyOf(projectId);
  return fromWireWithTasks(await rpc.updateColumns({ projectId, columns: bareColumns(columns), moves, version, keyId: await projectKeyId(key), content: await sealProject(name, columns, key) }), key);
});
// The server may delete its copy, because this browser has saved the project.
export const forgetStopped = (projectId: string) => rpc.forgetStoppedProject({ projectId }, { timeoutMs: 10_000 });
export const stopSharing = (projectId: string, key: string) => write(async () => fromWireWithTasks(await rpc.stopSharing({ projectId }, moveTimeout), key));
