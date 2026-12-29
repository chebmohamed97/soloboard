import { describe, expect, test } from 'bun:test';
import type { Board } from '../domain/types';
import { createLocalStore, dataKey, sizeOf, StoreError, trackChanges, type LocalData, type LocalStore } from './local';
import { defaultColumns } from '../domain/columns';
import { noteLimits } from './schema';
import { at, fakeLocks, FakeStorage, note, openTabs, project, task } from './testing';

const stored = (storage: FakeStorage) => JSON.parse(storage.getItem(dataKey)!) as LocalData;
const titles = (store: LocalStore) => store.snapshot().data.tasks.map(t => t.title);
const add = (store: LocalStore, title: string, projectId = 'workspace') => store.createTask({ projectId, title, description: '', status: 'todo', subtasks: [] });
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'none', error => error instanceof StoreError ? error.code : String(error));
const open = (document: unknown) => {
  const storage = new FakeStorage();
  storage.items.set(dataKey, typeof document === 'string' ? document : JSON.stringify(document));
  return { storage, tab: openTabs(1, storage).tabs[0] };
};
const document = (board: Partial<Board> = {}, rest: object = {}) => ({ schemaVersion: 3, revision: 4, updatedAt: at(0), projects: [project('workspace')], tasks: [], notes: [], ...board, ...rest });

describe('reading and writing', () => {
  test('a first visit has a Workspace and writes nothing', () => {
    const { storage, tabs: [tab] } = openTabs(1);
    expect(tab.snapshot().data.projects.map(p => p.id)).toEqual(['workspace']);
    expect(storage.length).toBe(0);
  });

  test('data from before custom columns is upgraded, with what sync remembers', () => {
    const { columns: _, ...old } = project('p'), was = { ...old, name: 'Before' }, moved = task('a', { projectId: 'p' });
    const { tab } = open(document({ projects: [old as never], tasks: [{ ...moved, status: 'done' }] }, { schemaVersion: 1, sync: { copyId: 'c', revision: 3, changed: { p: was, a: moved, n: null }, sending: [{ id: 'u', changed: { p: was } }] } }));
    const { mode, data } = tab.snapshot();
    expect(mode).toBe('stored');
    expect(data.projects.map(p => p.columns)).toEqual([defaultColumns(), defaultColumns()]);
    const original = { ...was, columns: defaultColumns() };
    expect(data.sync).toEqual({ copyId: 'c', revision: 3, changed: { p: original, a: moved, n: null }, sending: [{ id: 'u', changed: { p: original } }] });
  });

  test('data from before notes keeps its projects, tasks and sync', async () => {
    const { notes: _, ...old } = document({ projects: [project('workspace'), project('p')], tasks: [task('a', { projectId: 'p' })] }, { schemaVersion: 2, sync: { copyId: 'c', revision: 3, changed: { a: null } } });
    const { storage, tab } = open(old);
    const { mode, data } = tab.snapshot();
    expect([mode, data.projects, data.tasks, data.notes]).toEqual(['stored', old.projects, old.tasks, []]);
    expect(data.sync).toEqual({ copyId: 'c', revision: 3, changed: { a: null } });
    await tab.createNote({ title: 'One', text: '' });
    expect([stored(storage).tasks, stored(storage).notes.map(n => n.title)]).toEqual([old.tasks, ['One']]);
  });

  test('finished tasks are those in each project’s done column', async () => {
    const [todo, , , done] = defaultColumns(), shipped = { ...done, id: 'shipped' };
    const { tab } = open(document({ projects: [project('workspace'), project('p', { columns: [{ ...todo, id: 'done' }, shipped] }), project('q', { columns: [{ ...done, done: false }] })],
      tasks: [task('a', { status: 'done' }), task('b', { projectId: 'p', status: 'done' }), task('c', { projectId: 'p', status: 'shipped' }), task('d', { projectId: 'q', status: 'done' })] }));
    expect((await tab.deleteFinishedTasks()).count).toBe(2);
    expect(tab.snapshot().data.tasks.map(t => t.id)).toEqual(['b', 'd']);
  });

  test('each change is one write with the next revision, and survives a reload', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    const before = storage.writes;
    const created = await add(tab, '  Buy milk ');
    expect(created.id).toMatch(/^[0-9a-f]{32}$/);
    expect(storage.writes - before).toBe(1);
    await tab.setStatus(created.id, 'done');
    expect(stored(storage).revision).toBe(2);
    const reopened = openTabs(1, storage).tabs[0].snapshot();
    expect(reopened.mode).toBe('stored');
    expect(reopened.data).toEqual(tab.snapshot().data);
    expect(reopened.data.tasks[0].title).toBe('Buy milk');
  });

  test('a change that changes nothing is not written', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    const { id } = await add(tab, 'One');
    const writes = storage.writes;
    await tab.setStatus(id, 'todo');
    await tab.renameProject('workspace', 'Workspace');
    expect(storage.writes).toBe(writes);
  });

  test('several changes at once are all kept, in order', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await Promise.all(Array.from({ length: 20 }, (_, i) => add(tab, `T${i}`)));
    expect(stored(storage).tasks.map(t => t.order)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  test('works without Web Locks', async () => {
    const storage = new FakeStorage();
    const tab = createLocalStore({ storage: () => storage });
    await Promise.all([add(tab, 'A'), add(tab, 'B')]);
    expect(stored(storage).tasks.length).toBe(2);
  });

  test('still saves if a lock cannot be had', async () => {
    const storage = new FakeStorage();
    const tab = createLocalStore({ storage: () => storage, locks: { request: (() => Promise.reject(new Error('no'))) as LockManager['request'] } });
    await add(tab, 'A');
    expect(stored(storage).tasks.length).toBe(1);
  });

  test('refuses content over the limits and keeps what is there', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await add(tab, 'Kept');
    expect(await codeOf(add(tab, 'x'.repeat(501)))).toBe('invalid');
    expect(stored(storage).tasks.map(t => t.title)).toEqual(['Kept']);
    expect(tab.snapshot().failure).toBeNull();
  });

  test('an error in a change does not stop later ones', async () => {
    const { tabs: [tab] } = openTabs(1);
    expect(await codeOf(tab.change(() => { throw new Error('bug'); }))).toBe('Error: bug');
    await add(tab, 'After');
    expect(titles(tab)).toEqual(['After']);
  });
});

describe('several tabs', () => {
  test('neither of two simultaneous changes is lost', async () => {
    const { storage, tabs: [a, b, c] } = openTabs(3);
    await Promise.all([a, b, c].flatMap((tab, t) => Array.from({ length: 10 }, (_, i) => add(tab, `${t}-${i}`))));
    expect(stored(storage).tasks.length).toBe(30);
    expect(stored(storage).revision).toBe(30);
  });

  test('a stale tab applies its change to the latest data', async () => {
    const { tabs: [a, b] } = openTabs(2);
    await add(a, 'From a');
    expect(titles(b)).toEqual([]);
    await add(b, 'From b');
    expect(titles(b)).toEqual(['From a', 'From b']);
    a.refresh();
    expect(titles(a)).toEqual(titles(b));
  });

  test('an edit based on an older version is refused', async () => {
    const { tabs: [a, b] } = openTabs(2);
    const created = await add(a, 'One');
    const edit = { id: created.id, description: '', status: 'todo' as const, version: created.version };
    const saved = await a.updateTask({ ...edit, title: 'From a' });
    expect(saved.version).toBe(created.version + 1);
    expect(await codeOf(b.updateTask({ ...edit, title: 'From b' }))).toBe('conflict');
    expect(titles(b)).toEqual(['From a']);
  });

  test('editing something another tab deleted says so', async () => {
    const { tabs: [a, b] } = openTabs(2);
    const created = await add(a, 'One');
    b.refresh();
    await a.deleteTask(created.id);
    expect(await codeOf(b.setStatus(created.id, 'done'))).toBe('gone');
  });

  test('data cleared elsewhere leaves an empty board', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await add(tab, 'One');
    storage.clear();
    tab.refresh();
    expect(titles(tab)).toEqual([]);
    expect(tab.snapshot().mode).toBe('stored');
  });
});

describe('undo', () => {
  test('puts a project back with its tasks and keeps later changes', async () => {
    const { tabs: [a, b] } = openTabs(2);
    const p = await a.createProject('Trip');
    await add(a, 'Pack', p.id);
    const other = await add(a, 'Other');
    const deletion = await a.deleteProject(p.id);
    expect(deletion.count).toBe(1);
    await b.setStatus(other.id, 'done');
    await add(b, 'Later');
    await deletion.undo();
    expect(titles(a).sort()).toEqual(['Later', 'Other', 'Pack']);
    expect(a.snapshot().data.projects.map(x => x.name)).toEqual(['Workspace', 'Trip']);
    expect(a.snapshot().data.tasks.find(t => t.id === other.id)?.status).toBe('done');
  });

  test('brings a task’s project back if that was deleted since', async () => {
    const { tabs: [a, b] } = openTabs(2);
    const p = await a.createProject('Trip');
    const pack = await add(a, 'Pack', p.id);
    const deletion = await a.deleteTask(pack.id);
    await b.deleteProject(p.id);
    await deletion.undo();
    expect(a.snapshot().data.projects.length).toBe(2);
    expect(titles(a)).toEqual(['Pack']);
  });

  test('twice does nothing more', async () => {
    const { tabs: [tab] } = openTabs(1);
    const deletion = await tab.deleteTask((await add(tab, 'One')).id);
    await deletion.undo();
    await deletion.undo();
    expect(titles(tab)).toEqual(['One']);
  });
});

describe('storage failures', () => {
  test('a full storage refuses the change, keeps the old data and still allows deleting', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await add(tab, 'Small');
    const big = await tab.createTask({ projectId: 'workspace', title: 'Big', description: 'x'.repeat(500), status: 'done', subtasks: [] });
    storage.limit = storage.getItem(dataKey)!.length + dataKey.length + 50;
    const before = storage.getItem(dataKey);
    expect(await codeOf(add(tab, 'One too many'))).toBe('full');
    expect(storage.getItem(dataKey)).toBe(before);
    expect(tab.snapshot().failure).toBe('full');
    expect(titles(tab)).toEqual(['Small', 'Big']);
    expect((await tab.deleteFinishedTasks()).count).toBe(1);
    expect(tab.snapshot().failure).toBeNull();
    await add(tab, 'Fits again');
    expect(titles(tab)).toEqual(['Small', 'Fits again']);
    expect(big.status).toBe('done');
  });

  test('a write that fails for another reason is reported as failed', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    storage.broken = true;
    expect(await codeOf(add(tab, 'One'))).toBe('failed');
    tab.dismissFailure();
    expect(tab.snapshot().failure).toBeNull();
  });

  test('works in memory if there is no storage', async () => {
    const tab = createLocalStore({ storage: () => { throw new DOMException('denied', 'SecurityError'); }, locks: fakeLocks() });
    expect(tab.snapshot().mode).toBe('memory');
    await add(tab, 'One');
    expect(titles(tab)).toEqual(['One']);
  });

  test('a storage that takes nothing at all counts as unavailable, a full one does not', () => {
    const none = new FakeStorage();
    none.limit = 0;
    expect(openTabs(1, none).tabs[0].snapshot().mode).toBe('memory');
    const full = new FakeStorage();
    full.items.set(dataKey, JSON.stringify(document({ tasks: [task('a')] })));
    full.limit = full.getItem(dataKey)!.length + dataKey.length;
    const tab = openTabs(1, full).tabs[0];
    expect(tab.snapshot().mode).toBe('stored');
    expect(titles(tab)).toEqual(['Task a']);
  });

  for (const [name, text] of Object.entries({
    'cut off': JSON.stringify(document()).slice(0, -10), 'null': 'null', 'empty text': '', 'a number': '7', 'a list': '[]', 'no version': '{"projects":[],"tasks":[]}',
    'a bad revision': JSON.stringify(document({}, { revision: 'x' })), 'a stray task': JSON.stringify(document({ tasks: [task('a', { projectId: 'nowhere' })] })),
  })) test(`an unreadable document is never overwritten: ${name}`, async () => {
    const { storage, tab } = open(text);
    expect(tab.snapshot().mode).toBe('unreadable');
    expect(tab.snapshot().reason).toMatch(/\.$/);
    expect(await codeOf(add(tab, 'One'))).toBe('unreadable');
    expect(await codeOf(tab.rewrite(data => data))).toBe('unreadable');
    expect(storage.getItem(dataKey)).toBe(text);
    expect(tab.raw()).toBe(text);
    await tab.recover({ projects: [], tasks: [task('a')], notes: [] });
    expect(tab.snapshot().mode).toBe('stored');
    expect(titles(tab)).toEqual(['Task a']);
    expect(await codeOf(tab.recover({ projects: [], tasks: [], notes: [] }))).toBe('conflict');
  });

  test('a newer document is shown if possible and never written', async () => {
    const { storage, tab } = open(document({ tasks: [task('a')] }, { schemaVersion: 4, extra: true }));
    const before = storage.getItem(dataKey);
    expect(tab.snapshot().mode).toBe('newer');
    expect(titles(tab)).toEqual(['Task a']);
    expect(await codeOf(tab.setStatus('a', 'done'))).toBe('newer');
    expect(await codeOf(tab.recover({ projects: [], tasks: [], notes: [] }))).toBe('conflict');
    expect(storage.getItem(dataKey)).toBe(before);
    const strange = open({ schemaVersion: 9, boards: [] }).tab;
    expect(strange.snapshot().mode).toBe('newer');
  });

  test('a tab notices a newer version when it saves', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await add(tab, 'One');
    storage.items.set(dataKey, JSON.stringify({ ...stored(storage), schemaVersion: 4 }));
    expect(await codeOf(add(tab, 'Two'))).toBe('newer');
    expect(stored(storage).tasks.length).toBe(1);
  });

  test('measures the space used by everything on the site', async () => {
    const storage = new FakeStorage();
    storage.items.set('other', 'x'.repeat(100));
    const { tabs: [tab] } = openTabs(1, storage);
    await add(tab, 'One');
    expect(tab.snapshot().used).toBe(105 + dataKey.length + storage.getItem(dataKey)!.length);
    expect(sizeOf('aé', true)).toBe(2);
    expect(sizeOf('a—', true)).toBe(4);
    expect(sizeOf('a—', false)).toBe(2);
  });
});

describe('sync state', () => {
  const sync = { copyId: 'copy', revision: 7, changed: {} };
  const synced = (board: Partial<Board>) => open(document(board, { sync }));
  const changed = (storage: FakeStorage) => stored(storage).sync!.changed;

  test('is not there unless sync is on', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    await add(tab, 'One');
    expect('sync' in stored(storage)).toBe(false);
  });

  test('keeps the original of the first change only', async () => {
    const original = task('a');
    const { storage, tab } = synced({ tasks: [original, task('b', { order: 1 })] });
    await tab.setStatus('a', 'done');
    await tab.updateTask({ id: 'a', title: 'New', description: '', status: 'done', version: 2 });
    expect(changed(storage)).toEqual({ a: original });
    expect(stored(storage).sync!.revision).toBe(7);
  });

  test('records creations as null, deletions with their original, and forgets created then deleted', async () => {
    const original = task('a');
    const { storage, tab } = synced({ projects: [project('workspace'), project('p')], tasks: [original, task('b', { projectId: 'p' })] });
    const created = await add(tab, 'New');
    expect(changed(storage)).toEqual({ [created.id]: null });
    await tab.deleteTask(created.id);
    expect(changed(storage)).toEqual({});
    await tab.deleteTask('a');
    const deletion = await tab.deleteProject('p');
    expect(changed(storage)).toEqual({ a: original, p: project('p'), b: task('b', { projectId: 'p' }) });
    await deletion.undo();
    expect(changed(storage)).toEqual({ a: original });
  });

  test('includes tasks that only shifted, so the originals give the exact earlier board', async () => {
    const tasks = [task('a'), task('b', { order: 1 }), task('c', { order: 2 })];
    const { storage, tab } = synced({ tasks });
    await tab.placeTask('c', 'todo', ['a', 'c', 'b']);
    const now = stored(storage);
    const back = now.tasks.map(t => (now.sync!.changed[t.id] ?? t));
    expect(back).toEqual(tasks);
    expect(now.tasks.filter(t => t.movedAt).map(t => t.id)).toEqual(['c']);
  });

  test('survives import and is replaced or removed by rewrite', async () => {
    const { storage, tab } = synced({ tasks: [task('a')] });
    await tab.change(data => ({ board: { projects: data.projects, tasks: [...data.tasks, task('b')], notes: [] }, result: undefined }));
    expect(changed(storage)).toEqual({ b: null });
    const revision = stored(storage).revision;
    await tab.rewrite(data => ({ projects: data.projects, tasks: [task('z')], notes: [], sync: { copyId: 'copy', revision: 8, changed: {} } }));
    expect(stored(storage).sync).toEqual({ copyId: 'copy', revision: 8, changed: {} });
    expect(stored(storage).revision).toBe(revision + 1);
    expect(titles(tab)).toEqual(['Task z']);
    await tab.rewrite(() => null);
    expect(stored(storage).revision).toBe(revision + 1);
    await tab.rewrite(({ projects, tasks }) => ({ projects, tasks, notes: [] }));
    expect('sync' in stored(storage)).toBe(false);
  });

  test('a write that changes only the sync state keeps the revision', async () => {
    const { storage, tab } = synced({ tasks: [task('a')] });
    const before = stored(storage);
    await tab.rewrite(({ projects, tasks }) => ({ projects, tasks, notes: [], sync: { ...sync, revision: 8 } }));
    expect([stored(storage).revision, stored(storage).updatedAt, stored(storage).sync!.revision]).toEqual([before.revision, before.updatedAt, 8]);
    await tab.rewrite(({ projects }) => ({ projects, tasks: [], notes: [], sync }));
    expect(stored(storage).revision).toBe(before.revision + 1);
  });

  test('a download that does not fit is reported to the caller only', async () => {
    const { storage, tab } = synced({ tasks: [task('a')] });
    storage.limit = 1500;
    expect(await tab.rewrite(({ projects }) => ({ projects, tasks: [task('b', { description: 'x'.repeat(2000) })], notes: [], sync })).then(() => '', error => (error as StoreError).code)).toBe('full');
    expect(tab.snapshot().failure).toBeNull();
    expect(stored(storage).tasks[0].id).toBe('a');
  });

  test('tracks what changed since each upload without an answer', async () => {
    const original = task('a'), before = { ...original, title: 'Before' };
    const { storage, tab } = open(document({ tasks: [original] }, { sync: { ...sync, changed: { a: before }, sending: [{ id: 'u', changed: {} }] } }));
    await tab.setStatus('a', 'done');
    expect(stored(storage).sync!.changed).toEqual({ a: before });
    expect(stored(storage).sync!.sending).toEqual([{ id: 'u', changed: { a: original } }]);
  });

  test('knows since when changes wait', async () => {
    const { storage, tab } = synced({ tasks: [task('a')] });
    await tab.setStatus('a', 'done');
    const { waitingSince } = stored(storage).sync!;
    expect(waitingSince).toBe(stored(storage).updatedAt);
    const { id } = await tab.createTask({ projectId: 'workspace', title: 'New', description: '', status: 'todo', subtasks: [] });
    expect(stored(storage).sync!.waitingSince).toBe(waitingSince);
    await tab.rewrite(({ projects, tasks }) => ({ projects, tasks, notes: [], sync }));
    const { undo } = await tab.deleteTask(id);
    await undo();
    // Back to what was sent.
    expect(stored(storage).sync!.waitingSince).toBeUndefined();
  });

  test('a failed write records nothing', async () => {
    const { storage, tab } = synced({ tasks: [task('a')] });
    storage.limit = 0;
    expect(await codeOf(tab.setStatus('a', 'done'))).toBe('full');
    expect(changed(storage)).toEqual({});
    expect(tab.snapshot().data.sync!.changed).toEqual({});
  });

  test('is dropped alone if it is damaged', () => {
    for (const bad of [null, 5, {}, { ...sync, revision: '7' }, { ...sync, changed: { a: 5 } }, { ...sync, account: 5 }, { ...sync, uploads: [['x']] }, { ...sync, sending: [{ id: 'u' }] }]) {
      const { tab } = open(document({ tasks: [task('a')] }, { sync: bad }));
      expect(tab.snapshot().mode).toBe('stored');
      expect(tab.snapshot().data.sync).toBeUndefined();
    }
  });

  test('a change back to the original no longer counts', () => {
    const before: Board = { projects: [project('p')], tasks: [], notes: [] };
    const renamed: Board = { projects: [project('p', { name: 'Other' })], tasks: [], notes: [] };
    const once = trackChanges(sync, before, renamed);
    expect(once.changed).toEqual({ p: project('p') });
    expect(trackChanges(once, renamed, before).changed).toEqual({});
    expect(sync.changed).toEqual({});
  });
});

test('a version never goes down when content is replaced', async () => {
  const { tab } = open(document({ tasks: [task('a', { version: 5 })] }));
  await tab.rewrite(data => ({ projects: data.projects, tasks: [task('a', { title: 'Other', version: 2 })], notes: [] }));
  expect(tab.snapshot().data.tasks[0].version).toBe(6);
});

describe('deleting with a full storage while sync is on', () => {
  const state = { copyId: 'copy', revision: 1, changed: {} };
  const many = () => Array.from({ length: 300 }, (_, i) => task(`task-number-${i}`, { status: 'done' }));
  const fill = async (tab: ReturnType<typeof open>['tab']) => {
    for (let i = 0; ; i++) { try { await tab.createTask({ projectId: 'workspace', title: `Filler ${i}`, description: 'x'.repeat(200), status: 'todo', subtasks: [] }); } catch (error) { return (error as { code: string }).code; } }
  };

  test('all finished tasks can go, and be brought back', async () => {
    const { storage, tab } = open(document({ tasks: many() }, { sync: state }));
    storage.limit = storage.getItem(dataKey)!.length + 30_000;
    expect(await fill(tab)).toBe('full');
    const { count, undo } = await tab.deleteFinishedTasks();
    expect(count).toBe(300);
    expect(Object.values(tab.snapshot().data.sync!.changed).filter(Boolean)).toHaveLength(300);
    await undo();
    expect(tab.snapshot().data.tasks.filter(t => t.status === 'done')).toHaveLength(300);
  });

  test('gives up the notes on unanswered uploads if it has to', async () => {
    const { storage, tab } = open(document({ tasks: many() }, { sync: { ...state, sending: [{ id: 'u', changed: {} }] } }));
    storage.limit = storage.getItem(dataKey)!.length + 30_000;
    expect(await fill(tab)).toBe('full');
    await tab.deleteFinishedTasks();
    expect(tab.snapshot().data.sync!.sending).toBeUndefined();
    expect(readSame(storage, tab)).toBe(true);
  });
  const readSame = (storage: { getItem(key: string): string | null }, tab: { snapshot(): { data: unknown } }) => storage.getItem(dataKey)!.trimEnd() === JSON.stringify(tab.snapshot().data);
});

describe('notes', () => {
  const text = (length: number) => 'x'.repeat(length);

  test('are added, edited, deleted and brought back', async () => {
    const { storage, tabs: [tab, other] } = openTabs(2);
    const { id } = await tab.createNote({ title: ' Ideas ', text: 'One' });
    expect(stored(storage).notes).toMatchObject([{ id, title: 'Ideas', text: 'One', version: 1 }]);
    await other.updateNote({ id, version: 1, title: 'Ideas', text: 'Two' });
    expect(await codeOf(tab.updateNote({ id, version: 1, title: 'Ideas', text: 'Three' }))).toBe('conflict');
    const { undo } = await tab.deleteNote(id);
    expect(stored(storage).notes).toEqual([]);
    expect(await codeOf(tab.updateNote({ id, version: 2, title: 'Ideas', text: 'Three' }))).toBe('gone');
    await undo();
    expect(stored(storage).notes.map(n => n.text)).toEqual(['Two']);
  });

  test('saving one unchanged writes nothing', async () => {
    const { storage, tabs: [tab] } = openTabs(1);
    const { id } = await tab.createNote({ title: 'Ideas', text: '' }), { writes } = storage;
    await tab.updateNote({ id, version: 1, title: 'Ideas ', text: '' });
    expect(storage.writes).toBe(writes);
  });

  test('have limits for each, their number and all together', async () => {
    const { tabs: [tab] } = openTabs(1);
    expect(await codeOf(tab.createNote({ title: ' ', text: '' }))).toBe('invalid');
    expect(await codeOf(tab.createNote({ title: text(501), text: '' }))).toBe('invalid');
    expect(await codeOf(tab.createNote({ title: 'A', text: text(20_001) }))).toBe('invalid');
    const many = open(document({ notes: Array.from({ length: noteLimits.notes }, (_, i) => note(`n${i}`)) })).tab;
    expect(await codeOf(many.createNote({ title: 'A', text: '' }))).toBe('invalid');
    const long = open(document({ notes: Array.from({ length: 50 }, (_, i) => note(`n${i}`, { title: 'A', text: text(19_999) })) })).tab;
    expect(long.snapshot().data.notes.length).toBe(50);
    expect(await codeOf(long.createNote({ title: 'A', text: '' }))).toBe('invalid');
    expect(long.snapshot().data.notes.length).toBe(50);
  });

  test('leave the last room to tasks', async () => {
    const { tab } = open(document({ tasks: Array.from({ length: 240 }, (_, i) => task(`t${i}`, { description: text(20_000) })) }));
    expect(await codeOf(tab.createNote({ title: 'A', text: '' }))).toBe('invalid');
    expect(await codeOf(add(tab, 'Task'))).toBe('none');
  });

  test('are recorded for sync like tasks', async () => {
    const { tab } = open(document({ notes: [note('a'), note('b')] }, { sync: { copyId: 'c', revision: 1, changed: {} } }));
    const { id } = await tab.createNote({ title: 'New', text: '' });
    await tab.updateNote({ id: 'a', version: 1, title: 'Other', text: '' });
    await tab.deleteNote('b');
    expect(tab.snapshot().data.sync!.changed).toEqual({ [id]: null, a: note('a'), b: note('b') });
  });
});
