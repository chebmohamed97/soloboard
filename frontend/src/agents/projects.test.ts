import { describe, expect, test } from 'bun:test';
import type { Project, Task } from '../domain/types';
import { limits } from '../store/schema';
import { openTabs, project, task } from '../store/testing';
import type { Undo } from './places';
import { appPermissions, permissions, type AppPermission, type Permission } from './permissions';
import type { Problem } from './problems';
import { newSecret, type AgentAccess } from './secret';
import { noProjectChanges } from './testing';
import { runTool, type ToolSources } from './tools';

class ServerError extends Error { constructor(readonly problem: Problem) { super('Hidden plan'); } }
const online = (id: string, name: string, owned: boolean): Project => ({ ...project(id, { name }), location: 'online', owned, memberCount: 1, ownerName: 'Bob' });

// Website is in this browser. On the server, Team belongs to the person and Club to Bob. All are chosen, the Hidden ones are not.
async function setup({ allowed = [...permissions], app = [...appPermissions] }: { allowed?: Permission[]; app?: AppPermission[] } = {}) {
  const { tabs: [local] } = openTabs(1);
  await local.change(() => ({
    board: {
      notes: [],
      projects: [project('workspace', { name: 'Workspace' }), project('website', { name: 'Website' }), project('hidden', { name: 'Hidden plan' })],
      tasks: [task('a', { projectId: 'website', title: 'A' }), task('b', { projectId: 'website', title: 'B', status: 'waiting' }), task('c', { projectId: 'website', title: 'C', status: 'waiting', order: 1 }), task('h', { projectId: 'hidden', title: 'Hidden task' })],
    }, result: undefined,
  }));
  const world = {
    access: { secret: newSecret(), projects: [{ id: 'workspace', online: false }, { id: 'website', online: false }, { id: 'team', online: true }, { id: 'club', online: true }], allowed, app } as AgentAccess,
    online: true, projects: [online('team', 'Team', true), online('club', 'Club', false), online('other', 'Hidden team', false)],
    tasks: [{ ...task('t', { projectId: 'team', title: 'T', status: 'waiting' }), createdBy: 'Bob' }] as Task[],
    requests: [] as string[], problems: {} as Record<string, Problem>, before: () => {}, deleted: [] as { ids: string[]; undo: Undo; name?: string }[],
  };
  const request = (name: string, ...rest: string[]) => {
    world.requests.push([name, ...rest].join(' '));
    if (world.problems[name]) throw new ServerError(world.problems[name]);
  };
  const never = async () => { throw new Error('no task may be changed here'); };
  const drop = (id: string) => { world.projects = world.projects.filter(p => p.id !== id); };
  const sources: ToolSources = {
    access: () => world.access, local: () => local.snapshot(), isOnline: () => world.online,
    change: async (apply, must) => { world.before(); return local.change(apply, must); },
    shared: {
      listProjects: async () => world.projects, listTasks: async id => world.tasks.filter(t => t.projectId === id),
      createTask: never, updateTask: never, moveTask: never, placeTask: never, moveToProject: never, deleteTask: never, deleteFinishedTasks: never,
      renameProject: async (project, name) => { request('rename', project.id, name); return { ...project, name }; },
      updateColumns: async (project, edit) => { request('columns', project.id, JSON.stringify(edit.moves)); return { ...project, columns: edit.columns }; },
      deleteProject: async id => { request('delete', id); drop(id); return async () => { request('undo'); }; },
      leaveProject: async id => { request('leave', id); drop(id); },
      listMembers: async () => { request('members'); return [{ userId: 'me', name: 'Ann', email: 'ann@example.com', owner: true, you: true, role: 'viewer' as const }, { userId: 'bob', name: 'Bob', email: 'bob@example.com', owner: false, you: false, role: 'editor' as const }]; },
      removeMember: async (id, userId) => { request('remove', id, userId); },
    },
    move: {
      ready: async () => { request('ready'); },
      stop: async id => { request('stop', id); await local.change(board => ({ board: { ...board, projects: [...board.projects, project(id, { name: 'Team' })] }, result: undefined })); drop(id); },
    },
    choose: (id, isOnline) => { world.access = { ...world.access, projects: [...world.access.projects, { id, online: isOnline }] }; },
    problemOf: error => error instanceof ServerError ? error.problem : 'uncertain',
    deleted: (ids, undo, deleted) => { world.deleted.push({ ids, undo, name: deleted?.name }); },
    noteDeleted: noProjectChanges.noteDeleted,
  };
  const run = async (name: string, input: unknown = {}) => {
    const { text, isError } = await runTool(sources, name, JSON.stringify(input));
    expect(text).not.toContain('Hidden');
    return { isError, text, data: isError ? null : JSON.parse(text) };
  };
  const state = () => JSON.stringify([local.snapshot().data, world.projects, world.access]);
  const refused = async (name: string, input: unknown, ...expected: string[]) => {
    const before = state(), { isError, text } = await run(name, input);
    expect(isError).toBe(true);
    for (const part of expected) expect(text).toContain(part);
    expect(state()).toBe(before);
  };
  const version = async (id: string) => (await run('list_projects')).data.projects.find((p: { id: string }) => p.id === id).columns_version as string;
  const here = (id: string) => local.snapshot().data.projects.find(p => p.id === id);
  const columnOfTask = (id: string) => local.snapshot().data.tasks.find(t => t.id === id)?.status;
  return { local, world, run, refused, version, here, columnOfTask };
}

describe('permissions', () => {
  const calls: [string, object, Permission | AppPermission, string][] = [
    ['create_project', { name: 'New' }, 'add_projects', 'Add projects'],
    ['update_project', { project: 'website', name: 'New' }, 'change_project', 'Change projects'],
    ['update_project', { project: 'team', name: 'New' }, 'change_project', 'Change projects'],
    ['delete_project', { project: 'website' }, 'delete_project', 'Delete projects'],
    ['delete_project', { project: 'team' }, 'delete_project', 'Delete projects'],
    ['leave_project', { project: 'club' }, 'delete_project', 'Delete projects'],
    ['stop_sharing', { project: 'team' }, 'share_project', 'Share projects'],
    ['remove_member', { project: 'team', member: 'bob' }, 'share_project', 'Share projects'],
  ];

  test('each change needs its own, and nothing else', async () => {
    for (const [name, input, permission, label] of calls) {
      const without = await setup({ allowed: permissions.filter(p => p !== permission), app: appPermissions.filter(p => p !== permission) });
      await without.refused(name, input, label, 'Data → Agents');
      expect(without.world.requests).toEqual([]);
      const only = await setup({ allowed: permissions.filter(p => p === permission), app: appPermissions.filter(p => p === permission) });
      expect((await only.run(name, input)).isError).toBe(false);
    }
  });

  test('one that is turned off during the call counts', async () => {
    for (const [name, input] of [['create_project', { name: 'New' }], ['update_project', { project: 'website', name: 'New' }], ['delete_project', { project: 'website' }]] as const) {
      const { world, run, local } = await setup();
      const before = local.snapshot().data;
      world.before = () => { world.access = { ...world.access, allowed: [], app: [] }; };
      expect((await run(name, input)).text).toContain('not allowed');
      expect(local.snapshot().data).toBe(before);
    }
  });

  test('a project that was not chosen looks like one that does not exist', async () => {
    const { run, world } = await setup();
    for (const [name, input] of calls) {
      if (!('project' in input)) continue;
      for (const id of ['hidden', 'other']) expect(await run(name, { ...input, project: id })).toEqual(await run(name, { ...input, project: 'nowhere' }));
    }
    for (const id of ['hidden', 'other']) expect(await run('list_members', { project: id })).toEqual(await run('list_members', { project: 'nowhere' }));
    expect(world.requests).toEqual([]);
  });

  test('list_projects shows them', async () => {
    const { run } = await setup({ allowed: ['share_project'] });
    const { data } = await run('list_projects');
    expect(data.allowed_in_app).toEqual(['work_on_notes', 'delete_notes', 'add_projects']);
    expect(data.projects.map((p: { name: string; owned: boolean; allowed: string[] }) => [p.name, p.owned, p.allowed.join()])).toEqual([
      ['Workspace', true, 'read,share_project'], ['Website', true, 'read,share_project'], ['Team', true, 'read,share_project'], ['Club', false, 'read,share_project'],
    ]);
  });
});

describe('create_project', () => {
  test('creates one that can be used at once', async () => {
    const { run, here } = await setup();
    const { data } = await run('create_project', { name: ' Garden ' });
    expect(data).toMatchObject({ name: 'Garden', shared: false, owned: true, done_column: 'done' });
    expect(here(data.id)!.columns).toHaveLength(4);
    expect((await run('create_tasks', { project: data.id, tasks: [{ title: 'Dig' }] })).isError).toBe(false);
  });

  test('takes columns', async () => {
    const { run, here } = await setup();
    const { data } = await run('create_project', { name: 'Garden', columns: [{ name: 'Ideas' }, { name: 'Planted', done: true }] });
    expect(data.columns.map((c: { name: string }) => c.name)).toEqual(['Ideas', 'Planted']);
    expect(here(data.id)!.columns.map(c => c.done)).toEqual([false, true]);
    expect(new Set(here(data.id)!.columns.map(c => c.color)).size).toBe(2);
  });

  test('refuses what the app does not allow', async () => {
    const { refused, local } = await setup();
    await refused('create_project', { name: ' ' }, 'name is empty');
    await refused('create_project', { name: 'x'.repeat(201) }, '200');
    await refused('create_project', { name: 'New', columns: [{ name: 'A' }, { name: ' a ' }] }, 'same name');
    await refused('create_project', { name: 'New', columns: [{ name: 'A', done: true }] }, 'open tasks');
    await local.change(board => ({ board: { ...board, projects: [...board.projects, ...Array.from({ length: limits.projects - 3 }, (_, i) => project(`p${i}`))] }, result: undefined }));
    await refused('create_project', { name: 'New' }, `up to ${limits.projects}`);
  });
});

describe('update_project', () => {
  test('renames, here and on the server', async () => {
    const { run, here, world } = await setup();
    expect((await run('update_project', { project: 'website', name: ' Site ' })).data.name).toBe('Site');
    expect(here('website')!.name).toBe('Site');
    expect((await run('update_project', { project: 'team', name: 'Crew' })).data.name).toBe('Crew');
    expect(world.requests).toEqual(['rename team Crew']);
  });

  test('changes the columns: order, names, new ones and removed ones', async () => {
    const { run, here, version, columnOfTask } = await setup();
    const columns = [{ name: 'done' }, { id: 'todo', name: 'Next' }, { name: 'Review' }, { name: 'In progress' }];
    const { data } = await run('update_project', { project: 'website', columns, columns_version: await version('website'), move_tasks: [{ from: 'Waiting', to: 'Review' }] });
    const saved = here('website')!.columns, review = saved[2];
    expect(saved.map(c => [c.id, c.name, c.done])).toEqual([['done', 'done', true], ['todo', 'Next', false], [review.id, 'Review', false], ['progress', 'In progress', false]]);
    expect(saved.map(c => c.color)).toEqual(['green', 'gray', 'blue', 'orange']);
    expect([columnOfTask('a'), columnOfTask('b'), columnOfTask('c')]).toEqual(['todo', review.id, review.id]);
    expect(data.columns_version).toBe(await version('website'));
  });

  test('a renamed column does not take the name of another one', async () => {
    const { run, here, version } = await setup();
    const columns = [{ name: 'To do' }, { id: 'todo', name: 'Later' }, { id: 'progress', name: 'In progress' }, { id: 'waiting', name: 'Waiting' }, { id: 'done', name: 'Done' }];
    await run('update_project', { project: 'website', columns, columns_version: await version('website') });
    const saved = here('website')!.columns;
    expect(saved[1]).toMatchObject({ id: 'todo', name: 'Later' });
    expect(saved[0].id === 'todo').toBe(false);
  });

  test('refuses columns it has not seen, and lost tasks', async () => {
    const { refused, version, run } = await setup();
    const seen = await version('website'), base = { project: 'website', columns_version: seen };
    const kept = [{ name: 'To do' }, { name: 'In progress' }, { name: 'Done' }];
    await refused('update_project', { ...base, columns: kept }, 'Waiting', '2 tasks', 'move_tasks');
    await refused('update_project', { ...base, columns: kept, move_tasks: [{ from: 'Waiting', to: 'Nope' }] }, 'Nope');
    await refused('update_project', { ...base, columns: kept, move_tasks: [{ from: 'To do', to: 'Done' }] }, 'not removed');
    await refused('update_project', { ...base, columns: kept, move_tasks: [{ from: 'Waiting', to: 'Waiting' }] }, 'new list');
    await refused('update_project', { ...base, columns: [{ id: 'nope', name: 'A' }] }, 'nope');
    await refused('update_project', { ...base, columns: [{ id: 'todo', name: 'A' }, { id: 'todo', name: 'B' }] }, 'twice');
    await refused('update_project', { ...base, columns: [...kept, { name: 'Waiting', done: true }] }, 'done column');
    await refused('update_project', { ...base, columns: [] }, 'at least 1');
    await refused('update_project', { project: 'website', columns: kept }, 'columns_version is missing');
    await refused('update_project', { ...base, columns: kept, name: 'New' }, 'not both');
    await refused('update_project', { project: 'website' }, 'either');
    await refused('update_project', { ...base, name: 'New' }, 'only for');
    await run('update_project', { ...base, columns: [...kept, { name: 'Blocked' }], move_tasks: [{ from: 'waiting', to: 'Blocked' }] });
    await refused('update_project', { ...base, columns: kept }, 'changed since', 'Blocked');
  });

  test('keeps the number of finished tasks to show, also with another done column', async () => {
    const { run, version, here, local } = await setup();
    await local.change(data => ({ board: { ...data, projects: data.projects.map(p => p.id === 'website' ? { ...p, columns: p.columns.map(c => c.done ? { ...c, shown: 20 as const } : c) } : p) }, result: undefined }));
    const columns = [{ name: 'To do' }, { name: 'In progress' }, { name: 'Waiting', done: true }, { name: 'Done', done: false }];
    await run('update_project', { project: 'website', columns, columns_version: await version('website') });
    expect(here('website')!.columns.map(c => c.shown)).toEqual([undefined, undefined, 20, undefined]);
  });

  test('changes the columns on the server', async () => {
    const { run, refused, version, world } = await setup();
    const columns = [{ name: 'To do' }, { name: 'Done' }], columnsVersion = await version('team');
    await refused('update_project', { project: 'team', columns, columns_version: columnsVersion }, '1 task');
    const input = { project: 'team', columns, columns_version: columnsVersion, move_tasks: [{ from: 'waiting', to: 'Done' }] };
    expect((await run('update_project', input)).data.columns).toHaveLength(2);
    expect(world.requests).toEqual(['columns team {"waiting":"done"}']);
    world.problems.columns = 'conflict';
    await refused('update_project', input, 'in the meantime');
  });

  test('only the owner can, and the Workspace keeps its name', async () => {
    const { refused, run, version } = await setup();
    await refused('update_project', { project: 'club', name: 'New' }, 'Only the owner');
    await refused('update_project', { project: 'workspace', name: 'New' }, 'cannot be renamed');
    const columns = [{ name: 'To do' }, { name: 'Done' }];
    expect((await run('update_project', { project: 'workspace', columns, columns_version: await version('workspace') })).data.columns).toHaveLength(2);
  });
});

describe('delete_project and leave_project', () => {
  test('a deleted project can be undone', async () => {
    const { run, here, world, columnOfTask } = await setup();
    expect((await run('delete_project', { project: 'website' })).data).toEqual({ deleted: { id: 'website', name: 'Website' } });
    expect(here('website')).toBeUndefined();
    expect(world.deleted).toMatchObject([{ ids: ['a', 'b', 'c'], name: 'Website' }]);
    await world.deleted[0].undo();
    expect(columnOfTask('b')).toBe('waiting');
    expect((await run('list_tasks', { project: 'website' })).isError).toBe(false);

    await run('delete_project', { project: 'team' });
    expect(world.deleted[1].name).toBe('Team');
    await world.deleted[1].undo();
    expect(world.requests).toEqual(['delete team', 'undo']);
  });

  test('each is only for the projects it fits', async () => {
    const { run, refused, world } = await setup();
    await refused('delete_project', { project: 'workspace' }, 'cannot be deleted');
    await refused('delete_project', { project: 'club' }, 'leave_project');
    await refused('leave_project', { project: 'team' }, 'delete_project');
    await refused('leave_project', { project: 'website' }, 'delete_project');
    expect((await run('leave_project', { project: 'club' })).data).toEqual({ left: { id: 'club', name: 'Club' } });
    expect(world.deleted).toEqual([]);
  });

  test('an answer that got lost is not called saved', async () => {
    const { refused, world } = await setup();
    world.problems.delete = 'uncertain';
    await refused('delete_project', { project: 'team' }, 'not certain', 'list_projects');
    expect(world.deleted).toEqual([]);
  });
});

describe('sharing', () => {
  test('and inviting are only for the person', async () => {
    const { refused } = await setup();
    for (const tool of ['share_project', 'create_invite_link', 'join_project']) await refused(tool, { project: 'website' }, 'does not have this tool');
  });

  test('a project comes back under the same id', async () => {
    const { run, refused, here } = await setup();
    await refused('stop_sharing', { project: 'club' }, 'Only the owner');
    await refused('stop_sharing', { project: 'website' }, 'not shared');
    expect((await run('stop_sharing', { project: 'team' })).data).toMatchObject({ id: 'team', shared: false });
    expect(here('team')!.name).toBe('Team');
  });

  test('members', async () => {
    const { run, refused, world } = await setup();
    const { text, data } = await run('list_members', { project: 'team' });
    expect(data.members).toEqual([{ id: 'me', name: 'Ann', owner: true, role: 'owner', is_the_person: true }, { id: 'bob', name: 'Bob', owner: false, role: 'editor', is_the_person: false }]);
    expect(text).not.toContain('@');
    expect((await run('list_members', { project: 'website' })).data.members).toEqual([]);
    await refused('remove_member', { project: 'team', member: 'me' }, 'owner cannot');
    await refused('remove_member', { project: 'team', member: 'nobody' }, 'list_members');
    await refused('remove_member', { project: 'club', member: 'bob' }, 'Only the owner');
    expect((await run('remove_member', { project: 'team', member: 'bob' })).data.members).toHaveLength(1);
    await refused('remove_member', { project: 'website', member: 'bob' }, 'not shared', 'The person can share it');
    expect(world.requests.filter(r => r !== 'members')).toEqual(['remove team bob']);
  });
});

describe('a project that the person can only view', () => {
  test('can be read and left, but not changed', async () => {
    const { run, refused, world } = await setup();
    world.projects = world.projects.map(p => p.id === 'club' ? { ...p, viewOnly: true } : p);
    world.tasks = [{ ...task('v', { projectId: 'club', title: 'V' }), createdBy: 'Bob' }];
    const { data } = await run('list_projects');
    expect(data.projects.map((p: { role: string }) => p.role)).toEqual(['owner', 'owner', 'owner', 'viewer']);
    expect(data.projects[3].allowed).toEqual(['read', 'change_project', 'delete_project', 'share_project']);
    expect((await run('get_task', { task: 'v' })).data.title).toBe('V');
    for (const [name, input] of [
      ['create_tasks', { project: 'club', tasks: [{ title: 'New' }] }], ['update_task', { task: 'v', column: 'Done' }],
      ['delete_task', { task: 'v', version: 1 }], ['delete_finished_tasks', { project: 'club' }],
    ] as const) await refused(name, input, 'only view');
    expect(world.requests).toEqual([]);
    expect((await run('leave_project', { project: 'club' })).isError).toBe(false);
  });
});

describe('a locked project', () => {
  test('is listed without its name, and nothing can be done in it', async () => {
    const { run, refused, world } = await setup();
    world.projects = world.projects.map(p => p.id === 'team' ? { ...p, name: 'Hidden name', locked: true } : p);
    const { data } = await run('list_projects');
    const listed = data.projects.find((p: { id: string }) => p.id === 'team');
    expect(listed).toMatchObject({ locked: true, shared: true, owned: true });
    expect(Object.keys(listed).filter(key => ['name', 'columns', 'columns_version'].includes(key))).toEqual([]);
    for (const [name, input] of [
      ['list_tasks', {}], ['update_project', { name: 'New' }], ['delete_project', {}], ['list_members', {}], ['remove_member', { member: 'bob' }],
      ['stop_sharing', {}], ['create_tasks', { tasks: [{ title: 'New' }] }], ['delete_finished_tasks', {}],
    ] as const) await refused(name, { project: 'team', ...input }, 'locked in this browser', 'shows how to unlock it');
    expect(world.requests).toEqual([]);
    const all = await run('list_tasks');
    expect(all.data.tasks).toHaveLength(3);
    expect(all.data.note).toContain('locked');
    await refused('get_task', { task: 't' }, 'locked');
  });
});
