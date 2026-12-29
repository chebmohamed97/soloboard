import { describe, expect, test } from 'bun:test';
import type { Project, Task } from '../domain/types';
import type { StorageMode } from '../store/local';
import { project, task } from '../store/testing';
import { newSecret } from './secret';
import { noProjectChanges } from './testing';
import { pageSize, runTool, type ToolSources } from './tools';

const remoteProject = (id: string, name: string): Project => ({ ...project(id, { name }), location: 'online', owned: false, memberCount: 1, ownerName: 'Bob' });
const remoteTask = (id: string, projectId: string, title: string): Task => ({ ...task(id, { projectId, title }), createdBy: 'Bob' });

const never = async () => { throw new Error('nothing may be changed here'); };
const noChanges = { ...noProjectChanges.shared, createTask: never, updateTask: never, moveTask: never, placeTask: never, moveToProject: never, deleteTask: never, deleteFinishedTasks: never };

// A browser with the chosen projects Website and Team (online), and others that were not chosen.
function setup() {
  const world = {
    mode: 'stored' as StorageMode, online: true, failing: false, requests: [] as string[], chosen: [{ id: 'website', online: false }, { id: 'team', online: true }] as { id: string; online: boolean }[] | null,
    projects: [project('workspace', { name: 'Workspace' }), project('website', { name: 'Website' }), project('secret', { name: 'Hidden plan' })],
    tasks: [
      task('w1', { projectId: 'website', title: 'Write text', description: 'About us', due: '2026-07-01', order: 1, version: 4, subtasks: [{ id: 's1', title: 'Draft', done: true }] }),
      task('w2', { projectId: 'website', title: 'Choose a font', order: 0 }),
      task('w3', { projectId: 'website', title: 'Buy domain', status: 'done', due: '2026-06-01' }),
      task('w4', { projectId: 'website', title: 'Photos', status: 'progress', due: '2026-08-01' }),
      task('x1', { projectId: 'secret', title: 'Hidden task' }),
    ],
  };
  const lost = () => { if (world.failing) throw new Error('Hidden plan could not be loaded'); };
  const sources: ToolSources = {
    access: () => world.chosen ? { secret: newSecret(), projects: world.chosen, allowed: [], app: [] } : undefined,
    local: () => ({ mode: world.mode, data: { ...world, notes: [] }, used: 0 }),
    isOnline: () => world.online,
    change: async () => { throw new Error('nothing may be changed here'); },
    shared: { ...noChanges,
    listProjects: async () => { world.requests.push('projects'); lost(); return [remoteProject('team', 'Team'), remoteProject('other', 'Hidden team')]; },
    listTasks: async (id: string) => { world.requests.push(id); lost(); return [remoteTask(`${id}-1`, id, 'Plan party')]; },
    },
    problemOf: () => 'uncertain', deleted: () => {}, move: noProjectChanges.move, choose: noProjectChanges.choose, noteDeleted: noProjectChanges.noteDeleted,
  };
  const run = async (name: string, input: unknown = {}) => {
    const { text, isError } = await runTool(sources, name, typeof input === 'string' ? input : JSON.stringify(input));
    expect(text).not.toContain('Hidden');
    return { isError, text, data: isError ? null : JSON.parse(text) };
  };
  const titles = async (input: unknown) => (await run('list_tasks', input)).data.tasks.map((t: { title: string }) => t.title);
  return { world, run, titles };
}

describe('list_projects', () => {
  test('shows the chosen projects only', async () => {
    const { run } = setup();
    const { data } = await run('list_projects');
    expect(data.projects.map((p: { name: string }) => p.name)).toEqual(['Website', 'Team']);
    expect(data.projects[0]).toMatchObject({ id: 'website', done_column: 'done', shared: false, allowed: ['read'] });
    expect(data.projects[1].shared).toBe(true);
    expect(data.note).toBeUndefined();
  });

  test('says why shared projects are missing, and still shows the others', async () => {
    for (const change of [{ online: false }, { failing: true }]) {
      const { world, run } = setup();
      Object.assign(world, change);
      const { data } = await run('list_projects');
      expect(data.projects).toHaveLength(1);
      expect(data.note).toContain('online and signed in');
    }
  });

  test('asks the server only if a shared project is chosen', async () => {
    const { world, run } = setup();
    world.chosen = [{ id: 'website', online: false }, { id: 'deleted', online: false }];
    expect((await run('list_projects')).data.note).toBeUndefined();
    await run('list_tasks');
    expect(world.requests).toEqual([]);
  });

  test('a project that came back from the server is found here', async () => {
    const { world, run } = setup();
    world.chosen = [{ id: 'website', online: true }];
    expect((await run('list_projects')).data.projects).toMatchObject([{ id: 'website', shared: false }]);
    expect(world.requests).toEqual([]);
  });
});

describe('list_tasks', () => {
  test('lists open tasks in the order of the board', async () => {
    const { run, titles } = setup();
    expect(await titles({})).toEqual(['Choose a font', 'Write text', 'Photos', 'Plan party']);
    const { data } = await run('list_tasks', { project: 'website' });
    expect(data.tasks[1]).toEqual({ id: 'w1', title: 'Write text', project: 'Website', project_id: 'website', column: 'To do', due: '2026-07-01', finished: false, version: 4 });
  });

  test('filters', async () => {
    const { titles } = setup();
    expect(await titles({ project: 'website', include_finished: true })).toEqual(['Choose a font', 'Write text', 'Photos', 'Buy domain']);
    expect(await titles({ search: ' ABOUT ' })).toEqual(['Write text']);
    expect(await titles({ column: 'in PROGRESS' })).toEqual(['Photos']);
    expect(await titles({ column: 'done' })).toEqual(['Buy domain']);
    expect(await titles({ due_before: '2026-08-01' })).toEqual(['Write text']);
    expect(await titles({ search: 'nothing like it' })).toEqual([]);
  });

  test('gives a page at a time', async () => {
    const { world, run } = setup();
    world.chosen = [{ id: 'website', online: false }];
    world.tasks = Array.from({ length: pageSize + 5 }, (_, i) => task(`t${i}`, { projectId: 'website', order: i }));
    const first = (await run('list_tasks')).data;
    expect(first.tasks).toHaveLength(pageSize);
    expect(first).toMatchObject({ next_offset: pageSize, total: pageSize + 5 });
    const second = (await run('list_tasks', { offset: first.next_offset })).data;
    expect(second.tasks).toHaveLength(5);
    expect(second.next_offset).toBeUndefined();
  });

  test('refuses what it does not understand', async () => {
    const { run } = setup();
    const cases: [unknown, string][] = [
      ['{', 'JSON'], ['[]', 'object'], [{ projekt: 'website' }, 'projekt'], [{ search: 5 }, 'text'], [{ offset: -1 }, 'at least 0'], [{ offset: 1.5 }, 'whole number'], [{ include_finished: 'yes' }, 'true or false'],
      [{ search: 'x'.repeat(501) }, '500'], [{ due_before: '2026-02-30' }, 'YYYY-MM-DD'], [{ column: 'Nope' }, 'To do, In progress, Waiting, Done'], ['{"__proto__":1}', '__proto__'],
    ];
    for (const [input, expected] of cases) {
      const { isError, text } = await run('list_tasks', input);
      expect(isError).toBe(true);
      expect(text).toContain(expected);
    }
  });
});

describe('get_task', () => {
  test('returns everything', async () => {
    const { run } = setup();
    expect((await run('get_task', { task: 'w1' })).data).toMatchObject({ title: 'Write text', description: 'About us', subtasks: [{ id: 's1', title: 'Draft', done: true }], version: 4 });
    expect((await run('get_task', { task: 'team-1' })).data).toMatchObject({ project: 'Team', created_by: 'Bob' });
    expect((await run('get_task')).text).toContain('task is missing');
  });
});

describe('access', () => {
  test('what was not chosen looks like what does not exist', async () => {
    const { run } = setup();
    for (const [hidden, nowhere] of [['secret', 'nowhere'], ['other', 'nowhere'], ['workspace', 'nowhere']]) {
      expect(await run('list_tasks', { project: hidden })).toEqual(await run('list_tasks', { project: nowhere }));
    }
    for (const id of ['x1', 'other-1']) expect(await run('get_task', { task: id })).toEqual(await run('get_task', { task: 'nowhere' }));
  });

  test('a shared project that cannot be reached is not called missing', async () => {
    const { world, run } = setup();
    world.online = false;
    expect((await run('list_tasks', { project: 'team' })).text).toContain('online and signed in');
    expect((await run('get_task', { task: 'team-1' })).text).toContain('online and signed in');
    expect((await run('list_tasks', { project: 'other' })).text).toContain('None of the projects');
  });

  test('nothing is answered while disconnected, or while the tasks cannot be read', async () => {
    const { world, run } = setup();
    for (const mode of ['newer', 'unreadable'] as const) { world.mode = mode; expect((await run('list_projects')).isError).toBe(true); }
    world.mode = 'stored';
    world.chosen = null;
    expect((await run('list_projects')).text).toContain('not connected');
  });

  test('an unknown tool is refused, and answers have a limit', async () => {
    const { world, run } = setup();
    for (const name of ['remove_everything', 'constructor', '']) expect((await run(name)).isError).toBe(true);
    world.tasks[0].description = 'x'.repeat(1 << 20);
    expect((await run('get_task', { task: 'w1' })).text).toBe('The answer is too large.');
  });
});
