import { expect, test } from 'bun:test';
import type { Note } from '../domain/types';
import { storageLimit } from '../store/local';
import { noteLimits } from '../store/schema';
import { openTabs, project } from '../store/testing';
import { notesPerPage } from './notes';
import type { AppPermission } from './permissions';
import type { Undo } from './places';
import { newSecret, readAccess } from './secret';
import { noProjectChanges } from './testing';
import { runTool, type ToolSources } from './tools';

const note = (id: string, change: Partial<Note> = {}): Note => ({ id, title: id, text: '', version: 1, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...change });
const never = async () => { throw new Error('no task may be changed here'); };

async function setup(app: AppPermission[] = ['work_on_notes', 'delete_notes'], notes = [note('old', { title: 'Garden', text: '\n Plant a tree\nWater it' }), note('new', { title: 'Trees', updatedAt: '2026-12-02T10:00:00.000Z' })]) {
  const { tabs: [local, other] } = openTabs(2);
  await local.change(() => ({ board: { projects: [project('workspace', { name: 'Workspace' })], tasks: [], notes }, result: undefined }));
  const world = { access: { secret: newSecret(), projects: [], allowed: [], app }, used: 0, before: () => {}, deleted: [] as { id: string; undo: Undo }[] };
  const sources: ToolSources = {
    access: () => world.access, isOnline: () => false,
    local: () => { local.refresh(); return { ...local.snapshot(), mode: 'stored', used: world.used }; },
    change: async (apply, must) => { world.before(); return local.change(apply, must); },
    ...noProjectChanges,
    shared: { ...noProjectChanges.shared, listProjects: never, listTasks: never, createTask: never, updateTask: never, moveTask: never, placeTask: never, moveToProject: never, deleteTask: never, deleteFinishedTasks: never },
    problemOf: () => 'uncertain', deleted: () => { throw new Error('no task may be deleted here'); },
    noteDeleted: (id, undo) => { world.deleted.push({ id, undo }); },
  };
  const run = async (name: string, input: unknown = {}) => {
    const { text, isError } = await runTool(sources, name, JSON.stringify(input));
    return { isError, text, data: isError ? null : JSON.parse(text) };
  };
  const all = () => { local.refresh(); return local.snapshot().data.notes; };
  const refused = async (name: string, input: unknown, ...expected: string[]) => {
    const before = JSON.stringify(all()), { isError, text } = await run(name, input);
    expect(isError).toBe(true);
    for (const part of expected) expect(text).toContain(part);
    expect(JSON.stringify(all())).toBe(before);
    return text;
  };
  return { world, other, run, refused, all };
}
const version = async (run: Awaited<ReturnType<typeof setup>>['run'], id: string): Promise<number> => (await run('get_note', { note: id })).data.version;

test('notes are listed, found and read', async () => {
  const { run, refused } = await setup();
  const { data } = await run('list_notes');
  expect(data).toMatchObject({ total: 2, notes: [{ id: 'new', title: 'Trees', preview: '' }, { id: 'old', title: 'Garden', preview: 'Plant a tree' }] });
  expect(data.notes[1].text).toBeUndefined();
  expect((await run('list_notes', { search: ' WATER ' })).data.notes.map((n: Note) => n.id)).toEqual(['old']);
  expect((await run('get_note', { note: 'old' })).data).toMatchObject({ title: 'Garden', text: '\n Plant a tree\nWater it' });
  await refused('get_note', { note: 'gone' }, 'no note with this id');
});

test('a long list comes in pages', async () => {
  const { run } = await setup(undefined, Array.from({ length: notesPerPage + 1 }, (_, i) => note(`n${i}`)));
  const { data } = await run('list_notes');
  expect(data).toMatchObject({ total: notesPerPage + 1, next_offset: notesPerPage });
  const rest = (await run('list_notes', { offset: data.next_offset })).data;
  expect(rest.notes).toHaveLength(1);
  expect(rest.next_offset).toBeUndefined();
});

test('a note is created and changed, and what is not given stays', async () => {
  const { run, refused, all } = await setup(['work_on_notes']);
  const { data: made } = await run('create_note', { title: ' Books ' });
  expect(made).toMatchObject({ title: 'Books', text: '' });
  const { data: written } = await run('update_note', { note: made.id, version: made.version, text: 'Dune' });
  expect(written).toMatchObject({ title: 'Books', text: 'Dune' });
  expect(written.version).toBeGreaterThan(made.version);
  expect((await run('update_note', { note: made.id, version: written.version, title: 'Reading' })).data).toMatchObject({ title: 'Reading', text: 'Dune' });
  expect(all()).toHaveLength(3);
  await refused('create_note', { title: '  ' }, 'title is empty');
  await refused('update_note', { note: made.id, version: 1 }, 'Say what to change');
  await refused('create_note', { title: 'x'.repeat(noteLimits.title + 1) });
});

test('an edit the agent has not seen is not overwritten or deleted', async () => {
  const { run, refused, world, other } = await setup(), seen = await version(run, 'old');
  await other.updateNote({ id: 'old', title: 'Garden', text: 'Plant two trees', version: seen });
  await refused('update_note', { note: 'old', version: seen, text: 'Mine' }, 'changed since', 'Plant two trees');
  await refused('delete_note', { note: 'old', version: seen }, 'changed since', 'Plant two trees');
  expect(world.deleted).toEqual([]);
});

test('a deleted note can be put back', async () => {
  const { run, world, all } = await setup();
  expect((await run('delete_note', { note: 'old', version: await version(run, 'old') })).data).toEqual({ deleted: { id: 'old', title: 'Garden' } });
  expect(all().map(n => n.id)).toEqual(['new']);
  expect(world.deleted.map(d => d.id)).toEqual(['old']);
  await world.deleted[0].undo();
  expect(all().map(n => n.id).sort()).toEqual(['new', 'old']);
});

const calls: [string, object][] = [['list_notes', {}], ['get_note', { note: 'old' }], ['create_note', { title: 'X' }], ['update_note', { note: 'old', version: 1, text: 'X' }], ['delete_note', { note: 'old', version: 99 }]];
test('without the permission nothing is read, changed or given away', async () => {
  for (const app of [[], ['add_projects'], ['delete_notes']] as AppPermission[][]) {
    const { refused } = await setup(app);
    for (const [name, input] of calls) {
      expect(await refused(name, input, 'Work on notes', 'Data → Agents')).not.toContain('Garden');
      // A note that does not exist gets the same answer.
      if ('note' in input) expect(await refused(name, { ...input, note: 'gone' })).toBe(await refused(name, input));
    }
  }
});

test('deleting needs a permission of its own', async () => {
  const { run, refused } = await setup(['work_on_notes']);
  await refused('delete_note', { note: 'old', version: await version(run, 'old') }, 'Delete notes');
});

test('permissions taken away right before the write count', async () => {
  const { run, refused, world } = await setup(), seen = await version(run, 'old');
  world.before = () => { world.access = { ...world.access, app: [] }; };
  for (const [name, input] of calls.slice(2)) {
    world.access = { ...world.access, app: ['work_on_notes', 'delete_notes'] };
    await refused(name, 'version' in input ? { ...input, version: seen } : input, 'Work on notes');
  }
});

test('the limits are kept, and named', async () => {
  const many = await setup(undefined, Array.from({ length: noteLimits.notes }, (_, i) => note(`n${i}`)));
  await many.refused('create_note', { title: 'One more' }, 'up to 500 notes');
  const long = await setup(undefined, Array.from({ length: 50 }, (_, i) => note(`n${i}`, { title: 'x', text: 'x'.repeat(noteLimits.text - 1) })));
  await long.refused('create_note', { title: 'One more' }, '1,000,000 characters');
  await long.refused('update_note', { note: 'n0', version: await version(long.run, 'n0'), title: 'xx' }, '1,000,000 characters');
});

test('when storage is almost full, notes can be edited but not added', async () => {
  const { run, refused, world } = await setup();
  world.used = storageLimit * .9;
  await refused('create_note', { title: 'X' }, 'almost full');
  expect((await run('update_note', { note: 'old', version: await version(run, 'old'), text: 'Short' })).isError).toBe(false);
});

test('a connection from before has no access to notes', () => {
  expect(readAccess({ secret: newSecret(), projects: [], allowed: ['edit_tasks'], app: ['add_projects'] })!.app).toEqual(['add_projects']);
});
