import { describe, expect, test } from 'bun:test';
import type { Project, Task } from '../domain/types';
import { columnOf } from '../store/edits';
import { limits } from '../store/schema';
import { openTabs, project, task } from '../store/testing';
import type { Undo } from './places';
import type { Problem } from './problems';
import { permissions, type Permission } from './permissions';
import { newSecret, type AgentAccess } from './secret';
import { noProjectChanges } from './testing';
import { runTool, tooLate, type ToolSources } from './tools';

class ServerError extends Error { constructor(readonly problem: Problem) { super('Hidden plan'); } }

// A browser with the project Website, and a server with the project Team. Both are chosen, Hidden is not.
async function setup(allowed: Permission[] = [...permissions]) {
  const { storage, tabs: [local, other] } = openTabs(2);
  await local.change(() => ({
    board: {
      notes: [],
      projects: [project('workspace', { name: 'Workspace' }), project('website', { name: 'Website' }), project('hidden', { name: 'Hidden plan' })],
      tasks: [
        task('a', { projectId: 'website', title: 'A', subtasks: [{ id: 's1', title: 'One', done: false }, { id: 's2', title: 'Two', done: true }] }),
        task('b', { projectId: 'website', title: 'B', order: 1 }), task('c', { projectId: 'website', title: 'C', order: 2 }),
        task('f', { projectId: 'website', title: 'F', status: 'done' }), task('g', { projectId: 'website', title: 'G', status: 'done', order: 1 }),
        task('h', { projectId: 'hidden', title: 'Hidden task', status: 'done' }),
      ],
    }, result: undefined,
  }));
  const online = (id: string, change: Partial<Task> = {}): Task => ({ ...task(id, { projectId: 'team', title: id }), createdBy: 'Bob', ...change });
  const world = {
    access: { secret: newSecret(), projects: [{ id: 'website', online: false }, { id: 'team', online: true }], allowed, app: [] } as AgentAccess,
    team: [online('t1', { version: 3 }), online('t2', { order: 1 }), online('t3', { status: 'done' })],
    requests: [] as string[], problems: {} as Record<string, Problem>, before: () => {}, deleted: [] as { ids: string[]; undo: Undo }[],
  };
  const request = (name: string) => {
    world.requests.push(name);
    if (world.problems[name]) throw new ServerError(world.problems[name]);
  };
  const put = (id: string, change: Partial<Task>) => { world.team = world.team.map(t => t.id === id ? { ...t, ...change, version: t.version + 1 } : t); return world.team.find(t => t.id === id)!; };
  const sources: ToolSources = {
    access: () => world.access,
    local: () => { local.refresh(); return local.snapshot(); },
    // Another tab can write right before this one.
    change: async (apply, must) => { world.before(); return local.change(apply, must); },
    isOnline: () => true,
    ...noProjectChanges,
    shared: {
      ...noProjectChanges.shared,
      listProjects: async () => [{ ...project('team', { name: 'Team' }), location: 'online', owned: false, memberCount: 1, ownerName: 'Bob' } satisfies Project],
      listTasks: async () => world.team,
      createTask: async input => { request('create'); const made = online(`new${world.team.length}`, input); world.team.push(made); return made; },
      updateTask: async ({ id, projectId: _, version: __, status, ...content }) => { request('update'); return put(id, { ...content, ...(status ? { status } : {}) }); },
      moveTask: async ({ id }, status) => { request('move'); return put(id, { status }); },
      placeTask: async ({ id }, status, ids) => { request(`place ${status} ${ids}`); put(id, { status }); return world.team; },
      moveToProject: async (moved, projectId, status) => {
        request(`to ${projectId} ${status}`);
        const { data } = local.snapshot(), original = [...data.tasks, ...world.team].find(t => t.id === moved.id)!;
        return online(`moved-${moved.id}`, { ...original, id: `moved-${moved.id}`, projectId, status });
      },
      deleteTask: async id => { request('delete'); world.team = world.team.filter(t => t.id !== id); return async () => {}; },
      deleteFinishedTasks: async () => { request('finished'); return { tasks: world.team.filter(t => t.status === 'done'), undo: async () => {} }; },
    },
    problemOf: error => error instanceof ServerError ? error.problem : 'uncertain',
    deleted: (ids, undo) => { world.deleted.push({ ids, undo }); },
  };
  const run = async (name: string, input: unknown) => {
    const { text, isError } = await runTool(sources, name, JSON.stringify(input));
    expect(text).not.toContain('Hidden');
    return { isError, text, data: isError ? null : JSON.parse(text) };
  };
  const refused = async (name: string, input: unknown, ...expected: string[]) => {
    const before = JSON.stringify([local.snapshot().data, world.team]), { isError, text } = await run(name, input);
    expect(isError).toBe(true);
    for (const part of expected) expect(text).toContain(part);
    expect(JSON.stringify([local.snapshot().data, world.team])).toBe(before);
  };
  const find = (id: string) => local.snapshot().data.tasks.find(t => t.id === id);
  const column = (status: string) => columnOf(local.snapshot().data.tasks, 'website', status).map(t => t.title);
  return { storage, local, other, world, run, refused, find, column };
}

describe('move_task', () => {
  const garden = project('garden', { name: 'Garden', columns: [{ id: 'g1', name: 'Ideas', color: 'gray', done: false }, { id: 'g2', name: 'in progress', color: 'blue', done: false }, { id: 'g3', name: 'Grown', color: 'green', done: true }] });
  const withGarden = async (allowed?: Permission[]) => {
    const all = await setup();
    await all.local.change(data => ({ board: { ...data, projects: [...data.projects, garden] }, result: undefined }));
    all.world.access.projects.push({ id: 'garden', online: false, ...(allowed ? { allowed } : {}) });
    return all;
  };

  test('keeps the task and picks a column', async () => {
    const { run, find, world } = await withGarden();
    expect((await run('move_task', { task: 'a', project: 'garden' })).data).toMatchObject({ id: 'a', title: 'A', project_id: 'garden', column: 'Ideas', subtasks: [{ title: 'One' }, { title: 'Two' }] });
    expect(find('a')).toMatchObject({ projectId: 'garden', status: 'g1' });
    expect((await run('move_task', { task: 'f', project: 'garden' })).data).toMatchObject({ column: 'Grown', finished: true });
    expect((await run('move_task', { task: 'b', project: 'garden', column: 'In Progress' })).data.column).toBe('in progress');
    expect(world.requests).toEqual([]);
  });

  test('needs the permission in both projects', async () => {
    const { refused, world } = await withGarden(['create_tasks', 'edit_tasks', 'delete_tasks']);
    await refused('move_task', { task: 'a', project: 'garden' }, 'not allowed', '“Garden”', 'Move tasks');
    await refused('move_task', { task: 't1', project: 'garden' }, '“Garden”');
    world.access.allowed = ['create_tasks', 'delete_tasks'];
    world.access.projects.find(p => p.id === 'garden')!.allowed = ['move_tasks'];
    await refused('move_task', { task: 'a', project: 'garden' }, '“Website”', 'Move tasks');
    expect(world.requests).toEqual([]);
  });

  test('refuses if the permission is withdrawn at the last moment', async () => {
    const { refused, world } = await withGarden(['move_tasks']);
    world.before = () => { world.access.projects = world.access.projects.map(p => p.id === 'garden' ? { ...p, allowed: [] } : p); };
    await refused('move_task', { task: 'a', project: 'garden' }, '“Garden”');
  });

  test('does not tell which other projects and tasks exist', async () => {
    const { refused } = await withGarden();
    await refused('move_task', { task: 'a', project: 'hidden' }, 'None of the projects');
    await refused('move_task', { task: 'a', project: 'nope' }, 'None of the projects');
    await refused('move_task', { task: 'h', project: 'garden' }, 'None of the projects');
  });

  test('refuses what makes no sense', async () => {
    const { refused, local } = await withGarden();
    await refused('move_task', { task: 'a', project: 'website' }, 'already', 'update_task');
    await refused('move_task', { task: 'a', project: 'garden', column: 'Done' }, 'Ideas, in progress, Grown');
    await refused('move_task', { task: 'a' }, 'project is missing');
    await local.change(data => ({ board: { ...data, tasks: [...data.tasks, ...Array.from({ length: limits.tasksPerProject }, (_, i) => task(`many${i}`, { projectId: 'garden', status: 'g1' }))] }, result: undefined }));
    await refused('move_task', { task: 'a', project: 'garden' }, '1000');
  });

  test('to and from a shared project gives a new id', async () => {
    const { run, refused, world } = await withGarden();
    expect((await run('move_task', { task: 'a', project: 'team' })).data).toMatchObject({ id: 'moved-a', project: 'Team', column: 'To do' });
    expect((await run('move_task', { task: 't3', project: 'garden' })).data).toMatchObject({ id: 'moved-t3', project: 'Garden', column: 'Grown' });
    expect(world.requests).toEqual(['to team todo', 'to garden g3']);
    world.problems = { 'to team todo': 'two-copies' };
    await refused('move_task', { task: 'b', project: 'team' }, 'not certain whether it was removed');
    world.team[0].damaged = true;
    await refused('move_task', { task: 't1', project: 'garden' }, 'damaged');
  });
});

describe('create_tasks', () => {
  test('creates all in one write', async () => {
    const { storage, run, local, column } = await setup(['create_tasks']);
    const writes = storage.writes;
    const { data } = await run('create_tasks', { project: 'website', tasks: [{ title: ' New ', description: 'Text', due: '2027-01-02', subtasks: ['x', 'y'] }, { title: 'Later', column: 'in PROGRESS' }] });
    expect(data.tasks).toMatchObject([{ title: 'New', column: 'To do', due: '2027-01-02' }, { title: 'Later', column: 'In progress' }]);
    expect(storage.writes - writes).toBeLessThanOrEqual(2);
    expect(local.snapshot().data.tasks.find(t => t.id === data.tasks[0].id)).toMatchObject({ description: 'Text', subtasks: [{ title: 'x', done: false }, { title: 'y', done: false }] });
    expect(column('todo')).toEqual(['A', 'B', 'C', 'New']);
  });

  test('creates nothing if one is wrong', async () => {
    const { refused, local } = await setup();
    const cases: [object[], string][] = [
      [[{ title: 'ok' }, { title: '  ' }], 'tasks[1].title is empty'], [[{ title: 'ok' }, {}], 'tasks[1].title is missing'], [[{ title: 'ok', due: '2027-02-30' }], 'tasks[0].due'],
      [[{ title: 'ok' }, { title: 'ok', column: 'Nope' }], 'To do, In progress, Waiting, Done'], [[], 'at least 1'], [Array(51).fill({ title: 'x' }), 'up to 50'], [[{ title: 'ok', done: true }], 'tasks[0].done'],
      [[{ title: 'ok', subtasks: [' '] }], 'tasks[0].subtasks[0] is empty'],
    ];
    for (const [tasks, expected] of cases) await refused('create_tasks', { project: 'website', tasks }, expected);
    await refused('create_tasks', { project: 'hidden', tasks: [{ title: 'x' }] }, 'None of the projects');
    await local.change(data => ({ board: { ...data, tasks: [...data.tasks, ...Array.from({ length: limits.tasksPerProject - 6 }, (_, i) => task(`many${i}`, { projectId: 'website' }))] }, result: undefined }));
    await refused('create_tasks', { project: 'website', tasks: [{ title: '1' }, { title: '2' }] }, '1000');
  });

  test('names what exists if a shared project stops halfway', async () => {
    const { world, run, refused } = await setup();
    expect((await run('create_tasks', { project: 'team', tasks: [{ title: 'One' }, { title: 'Two' }] })).data.tasks).toHaveLength(2);
    const push = world.requests.push.bind(world.requests);
    let left = 1;
    world.requests.push = (...names) => { if (!left--) world.problems.create = 'busy'; return push(...names); };
    const { data } = await run('create_tasks', { project: 'team', tasks: [{ title: 'Three' }, { title: 'Four' }, { title: 'Five' }] });
    expect(data.tasks).toMatchObject([{ title: 'Three' }]);
    expect(data.not_created).toEqual(['Four', 'Five']);
    expect(data.note).toContain('Wait a moment');
    await refused('create_tasks', { project: 'team', tasks: [{ title: 'Six' }] }, 'Wait a moment');
  });
});

describe('update_task', () => {
  test('changes only what is given', async () => {
    const { run, find, column } = await setup();
    const { data } = await run('update_task', { task: 'a', version: find('a')!.version, title: 'New', due: '2027-01-02' });
    expect(data).toMatchObject({ title: 'New', due: '2027-01-02', version: find('a')!.version });
    expect(find('a')!.subtasks).toHaveLength(2);
    expect((await run('update_task', { task: 'a', version: data.version, due: '' })).data.due).toBeUndefined();
    expect((await run('update_task', { task: 'a', column: 'Done' })).data).toMatchObject({ column: 'Done', finished: true });
    expect(column('done')).toEqual(['F', 'G', 'New']);
  });

  test('puts it into a position', async () => {
    const { run, column } = await setup();
    await run('update_task', { task: 'c', position: 1 });
    expect(column('todo')).toEqual(['C', 'A', 'B']);
    await run('update_task', { task: 'c', position: 2 });
    expect(column('todo')).toEqual(['A', 'C', 'B']);
    await run('update_task', { task: 'a', position: 99 });
    expect(column('todo')).toEqual(['C', 'B', 'A']);
    await run('update_task', { task: 'b', column: 'done', position: 2 });
    expect(column('done')).toEqual(['F', 'B', 'G']);
    // The done column is shown from its end, so 1 is the last one stored.
    await run('update_task', { task: 'b', position: 1 });
    expect(column('done')).toEqual(['F', 'G', 'B']);
    await run('update_task', { task: 'b', position: 99 });
    expect(column('done')).toEqual(['B', 'F', 'G']);
    expect((await run('list_tasks', { project: 'website', column: 'done' })).data.tasks.map((t: { title: string }) => t.title)).toEqual(['G', 'F', 'B']);
  });

  test('never overwrites what was changed since, also in another tab at the last moment', async () => {
    const { world, other, run, refused, find } = await setup();
    const version = find('a')!.version;
    await refused('update_task', { task: 'a', title: 'x' }, 'version is missing');
    await refused('update_task', { task: 'a', version: version + 1, title: 'x' }, 'changed since', '"title":"A"');
    world.before = () => { world.before = () => {}; void other.change(data => ({ board: { ...data, tasks: data.tasks.map(t => t.id === 'a' ? { ...t, title: 'Mine' } : t) }, result: undefined })); };
    const { isError, text } = await run('update_task', { task: 'a', version, title: 'x' });
    expect(isError).toBe(true);
    expect(text).toContain('"title":"Mine"');
    expect(find('a')!.title).toBe('Mine');
  });

  test('refuses what makes no sense', async () => {
    const { refused } = await setup();
    await refused('update_task', { task: 'a', version: 1 }, 'Say what to change');
    await refused('update_task', { task: 'a', version: 1, title: ' ' }, 'title is empty');
    await refused('update_task', { task: 'a', column: 'Nope' }, 'To do');
    await refused('update_task', { task: 'a', position: 0 }, 'at least 1');
    await refused('update_task', { task: 'h', column: 'todo' }, 'None of the projects');
  });

  test('in a shared project', async () => {
    const { world, run, refused } = await setup();
    await refused('update_task', { task: 't1', version: 2, title: 'x' }, 'changed since');
    expect(world.requests).toEqual([]);
    expect((await run('update_task', { task: 't1', version: 3, title: 'x', column: 'done' })).data).toMatchObject({ title: 'x', column: 'Done', version: 4 });
    expect(world.requests).toEqual(['update']);
    expect((await run('update_task', { task: 't2', column: 'done', position: 2 })).data).toMatchObject({ column: 'Done', version: 2 });
    expect(world.requests).toHaveLength(2);
    expect(world.requests[1]).toMatch(/^place done \w+,t2,\w+$/);
    world.problems = { update: 'conflict' };
    await refused('update_task', { task: 't1', version: 4, title: 'y' }, 'changed since', '"version":4');
    world.problems = { update: 'uncertain' };
    await refused('update_task', { task: 't1', version: 4, title: 'y' }, 'not certain', 'list_tasks');
    world.problems = { 'place todo t1': 'busy' };
    await refused('update_task', { task: 't1', column: 'todo', position: 1 }, 'Too many changes at once');
    const { data } = await run('update_task', { task: 't1', version: 4, title: 'y', column: 'todo', position: 1 });
    expect(data).toMatchObject({ column: 'To do' });
    expect(data.note).toContain('not put into this position');
  });
});

describe('update_subtasks', () => {
  test('does everything at once', async () => {
    const { run, find } = await setup();
    const { data } = await run('update_subtasks', { task: 'a', version: find('a')!.version, add: ['Three'], rename: [{ id: 's1', title: 'First' }], tick: ['s1'], remove: ['s2'] });
    expect(data.subtasks).toMatchObject([{ id: 's1', title: 'First', done: true }, { title: 'Three', done: false }]);
    expect((await run('update_subtasks', { task: 'a', version: data.version, untick: ['s1'] })).data.subtasks[0].done).toBe(false);
    expect((await run('update_subtasks', { task: 't1', version: 3, add: ['x'] })).data.subtasks).toMatchObject([{ title: 'x' }]);
  });

  test('refuses', async () => {
    const { refused, find } = await setup();
    const version = find('a')!.version;
    await refused('update_subtasks', { task: 'a', add: ['x'] }, 'version is missing');
    await refused('update_subtasks', { task: 'a', version }, 'Say what to change');
    await refused('update_subtasks', { task: 'a', version, tick: ['s9'] }, 's9');
    await refused('update_subtasks', { task: 'a', version, tick: ['s1'], remove: ['s1'] }, 'contradict');
    await refused('update_subtasks', { task: 'a', version: version + 1, tick: ['s1'] }, 'changed since');
    await refused('update_subtasks', { task: 'a', version, add: Array(99).fill('x') }, '100');
  });
});

describe('deleting', () => {
  test('one task, which can be undone', async () => {
    const { world, run, refused, find } = await setup();
    await refused('delete_task', { task: 'a', version: 99 }, 'changed since');
    const was = find('a')!;
    expect((await run('delete_task', { task: 'a', version: was.version })).data).toEqual({ deleted: [{ id: 'a', title: 'A' }] });
    expect(find('a')).toBeUndefined();
    expect(world.deleted[0].ids).toEqual(['a']);
    await world.deleted[0].undo();
    expect(find('a')).toMatchObject({ title: 'A', order: was.order });
    await run('delete_task', { task: 't1', version: 3 });
    expect(world.deleted[1].ids).toEqual(['t1']);
  });

  test('all finished tasks of one project', async () => {
    const { world, run, find } = await setup();
    expect((await run('delete_finished_tasks', { project: 'website' })).data.deleted.map((t: { id: string }) => t.id)).toEqual(['f', 'g']);
    expect(find('h')?.id).toBe('h');
    expect((await run('delete_finished_tasks', { project: 'website' })).data).toEqual({ deleted: [] });
    expect((await run('delete_finished_tasks', { project: 'team' })).data.deleted).toEqual([{ id: 't3', title: 't3' }]);
    expect(world.deleted.map(d => d.ids)).toEqual([['f', 'g'], ['t3']]);
  });
});

describe('permissions', () => {
  // Each call with everything it needs. The rest must not be enough.
  const calls: [string, object, Permission[]][] = [
    ['create_tasks', { project: 'website', tasks: [{ title: 'x', subtasks: ['y'] }] }, ['create_tasks']],
    ['update_task', { task: 'a', title: 'x' }, ['edit_tasks']],
    ['update_task', { task: 'a', column: 'done' }, ['move_tasks']],
    ['update_task', { task: 'a', title: 'x', position: 2 }, ['edit_tasks', 'move_tasks']],
    ['update_subtasks', { task: 'a', add: ['x'] }, ['change_subtasks']],
    ['update_subtasks', { task: 'a', remove: ['s1'] }, ['delete_tasks']],
    ['update_subtasks', { task: 'a', tick: ['s1'], remove: ['s2'] }, ['change_subtasks', 'delete_tasks']],
    ['delete_task', { task: 'a' }, ['delete_tasks']],
    ['delete_finished_tasks', { project: 'website' }, ['delete_tasks']],
  ];
  const forWhere = (input: object, where: string) => JSON.parse(JSON.stringify(input).replace('"website"', `"${where}"`).replace('"a"', where === 'team' ? '"t1"' : '"a"'));

  test('each one is needed, and those it needs are enough', async () => {
    for (const [name, input, needed] of calls) for (const where of ['website', 'team']) {
      const isVersioned = ['update_subtasks', 'delete_task'].includes(name) || 'title' in input;
      const args = (version: number) => ({ ...forWhere(input, where), ...(isVersioned ? { version } : {}) });
      for (const missing of needed) {
        const { world, refused, find } = await setup(permissions.filter(p => p !== missing));
        await refused(name, args(where === 'team' ? 3 : find('a')!.version), 'Data → Agents', 'Nothing was changed');
        expect(world.requests).toEqual([]);
      }
      const { run, find, world } = await setup(needed);
      if (where === 'team') world.team[0].subtasks = [{ id: 's1', title: 'One', done: false }, { id: 's2', title: 'Two', done: false }];
      expect(await run(name, args(where === 'team' ? 3 : find('a')!.version))).toMatchObject({ isError: false });
    }
  });

  test('a project can have its own', async () => {
    const { world, run, refused } = await setup([]);
    world.access.projects = [{ id: 'website', online: false, allowed: ['create_tasks'] }, { id: 'team', online: true }];
    expect((await run('list_projects', {})).data.projects.map((p: { allowed: string[] }) => p.allowed)).toEqual([['read', 'create_tasks'], ['read']]);
    expect((await run('create_tasks', { project: 'website', tasks: [{ title: 'x' }] })).isError).toBe(false);
    await refused('create_tasks', { project: 'team', tasks: [{ title: 'x' }] }, 'Create tasks');
    world.access.projects[0].allowed = [];
    await refused('create_tasks', { project: 'website', tasks: [{ title: 'x' }] }, 'Create tasks');
  });

  test('a change counts at once, also for a call that has started', async () => {
    const { world, refused } = await setup();
    world.before = () => { world.access = { ...world.access, allowed: [] }; };
    await refused('delete_finished_tasks', { project: 'website' }, 'Delete tasks');
    expect(world.deleted).toEqual([]);
  });
});

test('a full or failing storage is reported, and nothing is changed', async () => {
  const { storage, refused } = await setup();
  storage.limit = 0;
  await refused('create_tasks', { project: 'website', tasks: [{ title: 'x' }] }, 'Nothing was changed');
  storage.limit = Infinity; storage.broken = true;
  await refused('update_task', { task: 'a', column: 'done' }, 'Nothing was changed');
});

test('a change that takes too long is not called failed', () => {
  expect(tooLate('create_tasks').text).toContain('not certain');
  expect(tooLate('list_tasks').text).toContain('Try again');
});

describe('a damaged task', () => {
  test('can be moved and deleted, but not changed', async () => {
    const { world, run, refused } = await setup();
    world.team = world.team.map(t => t.id === 't1' ? { ...t, damaged: true } : t);
    expect((await run('get_task', { task: 't1' })).data.damaged).toBe(true);
    await refused('update_task', { task: 't1', version: 3, title: 'New' }, 'damaged');
    await refused('update_subtasks', { task: 't1', version: 3, add: ['New'] }, 'damaged');
    expect(world.requests).toEqual([]);
    expect((await run('update_task', { task: 't1', column: 'Done' })).data.finished).toBe(true);
    expect((await run('delete_task', { task: 't1', version: 4 })).isError).toBe(false);
  });
});
