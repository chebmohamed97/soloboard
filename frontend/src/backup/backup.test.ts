import { describe, expect, test } from 'bun:test';
import type { Board } from '../domain/types';
import { BackupError, buildBackup, lastEdited, mergeBoards, parseBackup, parseBackupText, readBackupFile } from './backup';
import { defaultColumns } from '../domain/columns';
import { columnOf } from '../store/edits';
import { newWorkspace, readBoard } from '../store/schema';
import { at, note, project, task } from '../store/testing';

const board = (change: Partial<Board> = {}): Board => ({ projects: [project('workspace'), project('p')], tasks: [task('a', { projectId: 'p' })], notes: [], ...change });
const document = (change: Partial<Board> = {}, rest: object = {}) => ({ ...buildBackup(board(change)), ...rest });
const refusal = (value: unknown) => { try { parseBackup(value); return ''; } catch (error) { if (!(error instanceof BackupError)) throw error; return error.message; } };
const withTask = (change: object) => document({ tasks: [{ ...task('a', { projectId: 'p' }), ...change } as never] });
const withProject = (change: object) => document({ projects: [{ ...project('p'), ...change } as never] });

describe('reading a backup', () => {
  test('a written backup reads back the same', () => {
    const full = board({ tasks: [task('a', { projectId: 'p', due: '2026-02-28', description: 'Zeile\n“é” 🚀', movedAt: at(3), subtasks: [{ id: 's', title: 'Step', done: true }], order: 3, version: 9 })] });
    expect(parseBackupText(JSON.stringify(buildBackup(full, new Date(at(1)))))).toEqual({ exportedAt: at(1), board: full });
  });

  test('a backup from before custom columns gets the default ones', () => {
    const { columns: _, ...old } = project('p');
    const { board: read } = parseBackup({ ...document(), schemaVersion: 1, data: { projects: [old], tasks: [task('a', { projectId: 'p', status: 'waiting' })] } });
    expect(read.projects.map(p => p.columns)).toEqual([defaultColumns(), defaultColumns()]);
    expect(read.tasks[0].status).toBe('waiting');
  });

  test('one from before notes has none, and a current one must have the list', () => {
    const data = { projects: [project('p')], tasks: [task('a', { projectId: 'p' })] };
    const { board: read } = parseBackup({ ...document(), schemaVersion: 2, data });
    expect([read.tasks.length, read.notes]).toEqual([1, []]);
    expect(() => parseBackup({ ...document(), data })).toThrow(/list of notes is missing/);
  });

  test('gives notes back as they were', () => {
    const notes = [note('n', { text: 'First\nhttps://example.com' })];
    expect(parseBackupText(JSON.stringify(buildBackup(board({ notes })))).board.notes).toEqual(notes);
  });

  test('never contains sync state', () => {
    expect(Object.keys(buildBackup({ ...board(), sync: {} } as Board).data)).toEqual(['projects', 'tasks', 'notes']);
  });

  test('always has a Workspace', () => {
    expect(parseBackup(document({ projects: [project('p')] })).board.projects.map(p => p.id)).toEqual(['workspace', 'p']);
  });

  test('drops unknown fields everywhere', () => {
    const { board: read } = parseBackup({ ...withTask({ evil: 1, subtasks: [{ id: 's', title: 'x', done: false, extra: 1 }] }), more: 1 });
    expect('evil' in read.tasks[0]).toBe(false);
    expect(Object.keys(read.tasks[0].subtasks[0])).toEqual(['id', 'title', 'done']);
  });

  test('does not touch prototypes', () => {
    const text = JSON.stringify(document()).replace('"projects":[', '"__proto__":{"polluted":1},"projects":[').replace('"title":', '"__proto__":{"polluted":1},"title":');
    const { board: read } = parseBackupText(text);
    expect((read.tasks[0] as unknown as { polluted?: number }).polluted).toBeUndefined();
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
    expect(refusal(withTask({ id: '__proto__' }))).toMatch('invalid ID');
  });

  const cases: [string, unknown, RegExp][] = [
    ['not an object', 5, /not a SoloBoard backup/], ['null', null, /not a SoloBoard backup/], ['a list', [], /not a SoloBoard backup/],
    ['another format', { format: 'trello' }, /not a SoloBoard backup/],
    ['a newer version', document({}, { schemaVersion: 4 }), /newer version/],
    ['a bad version', document({}, { schemaVersion: '1' }), /version/],
    ['no data', document({}, { data: undefined }), /no projects and tasks/],
    ['a bad export date', document({}, { exportedAt: 'yesterday' }), /invalid date/],
    ['projects that are not a list', document({ projects: {} as never }), /list of projects/],
    ['too many projects', document({ projects: Array.from({ length: 101 }, (_, i) => project(`p${i}`)) }), /more than 100 projects/],
    ['too many tasks', document({ tasks: Array.from({ length: 1001 }, (_, i) => task(`t${i}`, { projectId: 'p' })) }), /more than 1,000 tasks/],
    ['a huge list', document({ tasks: Array(100001).fill(0) }), /too many tasks/],
    ['duplicate tasks', document({ tasks: [task('a'), task('a')] }), /same ID/],
    ['duplicate projects', document({ projects: [project('p'), project('p')] }), /same ID/],
    ['a task with a project’s ID', document({ tasks: [task('p')] }), /same ID/],
    ['a task without a project', withTask({ projectId: 'missing' }), /project that does not exist/],
    ['a bad ID', withTask({ id: 'a b' }), /invalid ID/], ['a long ID', withTask({ id: 'a'.repeat(65) }), /invalid ID/], ['a numeric ID', withTask({ id: 5 }), /invalid ID/],
    ['a page name as project ID', withProject({ id: 'data' }), /uses itself/],
    ['a bad colour', withProject({ color: 'red' }), /colour/], ['a script colour', withProject({ color: '#12345g' }), /colour/],
    ['a long project name', withProject({ name: 'x'.repeat(201) }), /longer than 200/],
    ['an empty title', withTask({ title: '  ' }), /empty/], ['a long title', withTask({ title: 'x'.repeat(501) }), /longer than 500/], ['a title that is a list', withTask({ title: ['x'] }), /not text/],
    ['a long description', withTask({ description: 'x'.repeat(20001) }), /longer than 20,000/],
    ['a column that does not exist', withTask({ status: 'constructor' }), /column that does not exist/], ['a task without a column', withTask({ status: undefined }), /invalid ID/],
    ['no columns', withProject({ columns: [] }), /at least one column/], ['missing columns', withProject({ columns: undefined }), /list of columns/],
    ['too many columns', withProject({ columns: Array.from({ length: 13 }, (_, i) => ({ id: `c${i}`, name: `${i}`, color: 'gray', done: false })) }), /more than 12 columns/],
    ['two columns with one name', withProject({ columns: [{ id: 'a', name: 'Doing', color: 'gray', done: false }, { id: 'b', name: ' doing', color: 'gray', done: false }] }), /same name/],
    ['only a done column', withProject({ columns: [{ id: 'a', name: 'Doing', color: 'gray', done: true }] }), /open tasks/],
    ['a column colour that does not exist', withProject({ columns: [{ id: 'a', name: 'Doing', color: '#fff', done: false }] }), /colour/],
    ['an impossible day', withTask({ due: '2026-02-30' }), /due date/], ['a due time', withTask({ due: '2026-02-03T00:00' }), /due date/],
    ['a bad time', withTask({ updatedAt: '2026-13-01T00:00:00Z' }), /invalid date/], ['a number as time', withTask({ createdAt: 1 }), /invalid date/],
    ['no order', withTask({ order: null }), /invalid number/], ['a negative order', withTask({ order: -1 }), /invalid number/], ['half an order', withTask({ order: 0.5 }), /invalid number/], ['NaN', withTask({ order: NaN }), /invalid number/], ['a huge order', withTask({ order: 1e300 }), /invalid number/], ['a large order', withTask({ order: 2e9 }), /invalid number/], ['version 0', withTask({ version: 0 }), /invalid number/],
    ['too many sub-tasks', withTask({ subtasks: Array.from({ length: 101 }, (_, i) => ({ id: `s${i}`, title: 'x', done: false })) }), /more than 100 sub-tasks/],
    ['a bad sub-task', withTask({ subtasks: [{ id: 's', title: 'x', done: 'yes' }] }), /invalid sub-task/], ['duplicate sub-tasks', withTask({ subtasks: [{ id: 's', title: 'x', done: true }, { id: 's', title: 'y', done: true }] }), /same ID/],
  ];
  for (const [name, value, reason] of cases) test(`refuses ${name}`, () => expect(refusal(value)).toMatch(reason));

  test('names the item in the reason', () => expect(refusal(withTask({ color: 1, due: 'x' }))).toMatch('Task “Task a”'));

  test('refuses files that are too large or not JSON', async () => {
    const reason = (file: Blob) => readBackupFile(file).then(() => '', error => error.message);
    expect(await reason(new Blob(['x'.repeat(10_000_001)]))).toMatch(/larger than 10 MB/);
    expect(await reason(new Blob(['PK\u0003']))).toMatch(/not contain valid JSON/);
    expect(await reason(new Blob([JSON.stringify(document())]))).toBe('');
  });
});

describe('adding a backup', () => {
  test('adds what is missing and removes nothing', () => {
    const merged = mergeBoards(board(), { projects: [newWorkspace(), project('q')], tasks: [task('b', { projectId: 'q' })], notes: [] });
    expect([merged.newProjects, merged.newTasks, merged.updated]).toEqual([1, 1, 0]);
    expect(merged.board.tasks.map(t => t.id)).toEqual(['a', 'b']);
  });

  test('brings back a deleted project with its tasks', () => {
    const merged = mergeBoards({ projects: [newWorkspace()], tasks: [], notes: [] }, board());
    expect(merged.board.projects.map(p => p.id)).toEqual(['workspace', 'p']);
    expect(merged.board.tasks[0].projectId).toBe('p');
  });

  test('keeps the more recently edited of two, and the one here if they are equal', () => {
    const here = board({ tasks: [task('new', { title: 'here', updatedAt: at(5) }), task('old', { title: 'here', updatedAt: at(1) }), task('same', { title: 'here' })] });
    const merged = mergeBoards(here, board({ tasks: ['new', 'old', 'same'].map(id => task(id, { title: 'file', updatedAt: id === 'same' ? at(0) : at(3) })) }));
    expect(Object.fromEntries(merged.board.tasks.map(t => [t.id, t.title]))).toEqual({ new: 'here', old: 'file', same: 'here' });
    expect(merged.updated).toBe(1);
  });

  test('adds missing notes, and keeps the later of two', () => {
    const here = board({ notes: [note('new', { title: 'here', updatedAt: at(5) }), note('old', { title: 'here' })] });
    const merged = mergeBoards(here, board({ notes: [note('new', { title: 'file' }), note('old', { title: 'file', updatedAt: at(3) }), note('gone')] }));
    expect(merged.board.notes.map(n => n.title)).toEqual(['here', 'file', 'Note gone']);
    expect([merged.newNotes, merged.newTasks, merged.updated]).toEqual([1, 0, 1]);
  });

  test('a later move counts as an edit', () => {
    expect(lastEdited(task('a', { movedAt: at(9) }))).toBe(at(9));
    const merged = mergeBoards({ projects: [newWorkspace()], tasks: [task('a')], notes: [] }, { projects: [newWorkspace()], tasks: [task('a', { status: 'done', movedAt: at(2) })], notes: [] });
    expect(merged.board.tasks[0].status).toBe('done');
  });

  test('numbers the columns it changed and leaves others alone', () => {
    const here = board({ tasks: [task('a'), task('b', { order: 1 }), task('x', { status: 'done', order: 40 })] });
    const { board: merged } = mergeBoards(here, board({ tasks: [task('c'), task('d', { order: 1 })] }));
    const column = columnOf(merged.tasks, 'workspace', 'todo');
    expect(column.map(t => [t.id, t.order])).toEqual([['a', 0], ['c', 1], ['b', 2], ['d', 3]]);
    expect(merged.tasks.find(t => t.id === 'x')).toBe(here.tasks[2]);
  });

  test('keeps tasks whose column the newer project no longer has', () => {
    const [todo, , , done] = defaultColumns();
    const here = board({ tasks: [task('a', { projectId: 'p' }), task('b', { projectId: 'p', status: 'waiting' })] });
    const renamed = { ...done, id: 'shipped' };
    const { board: merged } = mergeBoards(here, board({ projects: [project('p', { columns: [todo, renamed], updatedAt: at(5) })], tasks: [task('c', { projectId: 'p', status: 'shipped' })] }));
    expect(columnOf(merged.tasks, 'p', 'todo').map(t => [t.id, t.order])).toEqual([['a', 0], ['b', 1]]);
    expect(columnOf(merged.tasks, 'p', 'shipped').map(t => t.id)).toEqual(['c']);
    readBoard(merged);
  });

  test('of the same tasks changes nothing', () => {
    const here = board();
    expect(mergeBoards(here, parseBackup(buildBackup(here)).board).board).toBe(here);
  });
});
