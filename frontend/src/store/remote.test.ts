import { expect, test } from 'bun:test';
import { createProjectKey, projectKeyId, sealContent } from '../encryption/projectKey';
import { ListProjectsResponse, ListTasksResponse, Task } from '../gen/soloboard/v1/soloboard_pb';
import { projectDocument, taskDocument } from './schema';
import { defaultColumns } from '../domain/columns';

// The modules listen to other tabs and the connection as soon as they are loaded.
const page = ((globalThis as { window?: unknown }).window ??= {}) as Record<string, unknown>;
page.addEventListener ??= () => {};
page.location ??= { origin: 'https://board.test' };
const { saveProjectKey } = await import('../encryption/projectKeys');
const { createTask, forgetOpened, listProjects, listTasks, listWithDigests, opened, rpc } = await import('./remote');

const key = createProjectKey();
const wireTask = async (id: string, title = id, projectId = 'team') => new Task({ id, projectId, columnId: 'todo', version: 1, content: await sealContent(taskDocument({ title, description: '', subtasks: [] }), key, 'task') });
// As it arrives: every task and project is a view of the same bytes.
const answerTasks = (tasks: Task[]) => Object.assign(rpc, { listTasks: async () => ListTasksResponse.fromBinary(new ListTasksResponse({ tasks }).toBinary()) });
async function answerProjects(ids: string[]) {
  const content = await sealContent(projectDocument('Team', defaultColumns()), key, 'project'), keyId = await projectKeyId(key);
  Object.assign(rpc, { listProjects: async () => ListProjectsResponse.fromBinary(new ListProjectsResponse({ projects: ids.map(id => ({ id, keyId, content, columns: defaultColumns() })) }).toBinary()) });
}
const names = () => [...opened.keys()].sort();
saveProjectKey('', 'team', key);
saveProjectKey('', 'other', key);

test('keeps only the content of a task or project, not the whole answer', async () => {
  forgetOpened();
  await answerProjects(['team', 'other']);
  answerTasks(await Promise.all(['a', 'b', 'c'].map(id => wireTask(id))));
  await listProjects(); await listTasks('team');
  expect(opened.size).toBe(5);
  for (const { content } of opened.values()) expect(content.buffer.byteLength).toBe(content.length);
});

test('opens and copies only what has changed', async () => {
  forgetOpened();
  const [a, b] = await Promise.all([wireTask('a'), wireTask('b')]);
  answerTasks([a, b]);
  await listTasks('team');
  const before = new Map(opened);
  answerTasks([a, await wireTask('b', 'New title')]);
  expect((await listTasks('team')).map(t => t.title)).toEqual(['a', 'New title']);
  expect(opened.get('task:a')).toBe(before.get('task:a')!);
  expect(opened.get('task:b')).not.toBe(before.get('task:b')!);
});

test('lets go of tasks that are no longer in their project', async () => {
  forgetOpened();
  const [a, b] = await Promise.all([wireTask('a'), wireTask('b')]);
  await answerProjects(['team']);
  await listProjects();
  answerTasks([await wireTask('x', 'x', 'other')]); await listTasks('other');
  answerTasks([a, b]); await listTasks('team');
  // A task can also arrive outside a list, and be deleted before the next one.
  Object.assign(rpc, { createTask: async () => wireTask('new') });
  await createTask({ projectId: 'team', title: 'new', description: '', status: 'todo', subtasks: [] });
  expect(names()).toContain('task:new');
  answerTasks([a]);
  await listTasks('team');
  expect(names()).toEqual(['project:team', 'task:a', 'task:x']);
  // It came back, after an undo for example.
  answerTasks([a, b]);
  expect((await listTasks('team')).map(t => t.title)).toEqual(['a', 'b']);
});

test('lets go of projects that are no longer listed, with their tasks', async () => {
  forgetOpened();
  await answerProjects(['team', 'other']);
  await listProjects();
  answerTasks([await wireTask('a')]); await listTasks('team');
  answerTasks([await wireTask('x', 'x', 'other')]); await listTasks('other');
  await answerProjects(['other']);
  await listProjects();
  expect(names()).toEqual(['project:other', 'task:x']);
});

test('a refresh with digests and a time limit lets go of what is gone too', async () => {
  forgetOpened();
  const limits: unknown[] = [], content = await sealContent(projectDocument('Team', defaultColumns()), key, 'project'), keyId = await projectKeyId(key);
  const answer = (ids: string[]) => Object.assign(rpc, {
    listProjects: async (_: unknown, options: { timeoutMs?: number }) => { limits.push(options.timeoutMs); return new ListProjectsResponse({ projects: ids.map(id => ({ id, keyId, content, columns: defaultColumns(), tasksDigest: `digest of ${id}` })) }); },
    listTasks: async ({ projectId }: { projectId: string }, options: { timeoutMs?: number }) => { limits.push(options.timeoutMs); return new ListTasksResponse({ tasks: [await wireTask(`task of ${projectId}`, 'Task', projectId)] }); },
  });
  answer(['team', 'other']);
  expect((await listWithDigests(5)).map(p => [p.project.id, p.digest])).toEqual([['team', 'digest of team'], ['other', 'digest of other']]);
  await listTasks('team', 5); await listTasks('other', 5);
  answer(['other']);
  await listWithDigests(5);
  expect(names()).toEqual(['project:other', 'task:task of other']);
  expect(limits).toEqual([5, 5, 5, 5]);
});
