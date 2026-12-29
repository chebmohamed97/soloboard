import { describe, expect, test } from 'bun:test';
import { defaultColumns } from '../domain/columns';
import type { Board, Column, StoredTask } from '../domain/types';
import { columnOf, createTask, deleteProject, deleteTasks, EditError, moveBack, moveToProject, placeTask, restore, setStatus, updateColumns, updateSubtasks, updateTask } from './edits';
import { at, project, task } from './testing';

const later = at(30);
const board = (...tasks: StoredTask[]): Board => ({ projects: [project('workspace'), project('p')], tasks, notes: [] });
const three = () => board(task('a'), task('b', { order: 1 }), task('c', { order: 2 }));
const order = (b: Board, status: StoredTask['status'] = 'todo') => columnOf(b.tasks, 'workspace', status).map(t => t.id).join('');
const get = (b: Board, id: string) => b.tasks.find(t => t.id === id)!;

test('a task is added at the end of its column', () => {
  const next = createTask(board(task('a', { order: 7 }), task('b', { status: 'done', order: 9 })), later, { projectId: 'workspace', title: ' New ', description: '', due: '', status: 'todo', subtasks: [] });
  expect(next.result.order).toBe(8);
  expect(next.result.title).toBe('New');
  expect('due' in next.result).toBe(false);
});

test('editing changes updatedAt, moving changes only movedAt', () => {
  const edited = updateTask(three(), later, { id: 'a', title: 'New', description: '', status: 'todo', version: 1 }).result;
  expect([edited.updatedAt, edited.movedAt]).toEqual([later, undefined]);
  const moved = updateTask(three(), later, { id: 'a', title: 'Task a', description: '', status: 'done', version: 1 }).result;
  expect([moved.updatedAt, moved.movedAt]).toEqual([at(0), later]);
  const status = setStatus(three(), later, 'b', 'waiting').result;
  expect([status.updatedAt, status.movedAt, status.order]).toEqual([at(0), later, 0]);
  const steps = [{ id: 's', title: 'Step', done: false }];
  expect(updateSubtasks(three(), later, 'a', steps, 1).result.updatedAt).toBe(later);
});

test('clearing a due date removes it', () => {
  const next = updateTask(board(task('a', { due: '2026-06-01' })), later, { id: 'a', title: 'Task a', description: '', due: '', status: 'todo', version: 1 }).result;
  expect('due' in next).toBe(false);
  expect(next.updatedAt).toBe(later);
});

test('placing works everywhere in a column and marks only the moved card', () => {
  for (const [id, seen] of [['c', 'cab'], ['a', 'bca'], ['c', 'acb'], ['a', 'bac'], ['b', 'bac'], ['b', 'acb']]) {
    const next = placeTask(three(), later, id, 'todo', [...seen]);
    expect(order(next.board)).toBe(seen);
    expect(next.board.tasks.filter(t => t.movedAt).map(t => t.id)).toEqual([id]);
    expect(next.board.tasks.every(t => t.updatedAt === at(0) && t.order >= 0)).toBe(true);
  }
});

test('placing where the card already is changes nothing', () => {
  const before = three();
  expect(placeTask(before, later, 'b', 'todo', ['a', 'b', 'c']).board).toBe(before);
});

test('placing uses gaps, and repeated moves stay correct', () => {
  const spaced = board(task('a'), task('b', { order: 10 }), task('c', { order: 20 }));
  const next = placeTask(spaced, later, 'c', 'todo', ['a', 'c', 'b']).board;
  expect(get(next, 'b')).toBe(get(spaced, 'b'));
  let current = three();
  for (const seen of ['cab', 'bca', 'abc', 'cab', 'acb', 'bac']) {
    const now = order(current);
    const id = [...now].find(x => [...now].filter(y => y !== x).join('') === [...seen].filter(y => y !== x).join(''))!;
    current = placeTask(current, later, id, 'todo', [...seen]).board;
    expect(order(current)).toBe(seen);
  }
});

test('placing goes next to the neighbours that are still there', () => {
  const changed = board(task('x'), task('b', { order: 1 }), task('y', { order: 2 }), task('d', { order: 3, status: 'done' }));
  expect(order(placeTask(changed, later, 'd', 'todo', ['a', 'b', 'd', 'c']).board)).toBe('xbdy');
  expect(order(placeTask(changed, later, 'd', 'todo', ['d', 'b']).board)).toBe('xdby');
  expect(order(placeTask(changed, later, 'd', 'todo', ['gone', 'd']).board)).toBe('xbyd');
});

test('a task moves to the end of a column of another project, and back to its old place', () => {
  const start = board(...three().tasks, task('x', { projectId: 'p', order: 4 }));
  const moved = moveToProject(start, later, 'b', 'p', 'todo');
  expect(get(moved.board, 'b')).toMatchObject({ projectId: 'p', status: 'todo', order: 5, updatedAt: at(0), movedAt: later });
  expect(order(moved.board)).toBe('ac');
  // What was changed in the meantime is kept.
  const edited = updateTask(moved.board, later, { id: 'b', title: 'New', description: '', status: 'done', version: 1 }).board;
  const back = moveBack(edited, later, moved.result).board;
  expect(order(back)).toBe('abc');
  expect(get(back, 'b').title).toBe('New');
  expect(() => moveToProject(start, later, 'b', 'gone', 'todo')).toThrow();
  expect(() => moveToProject(start, later, 'b', 'p', 'gone')).toThrow();
});

test('the Workspace cannot be deleted', () => {
  const before = three();
  expect(deleteProject(before, 'workspace').board).toBe(before);
});

describe('columns', () => {
  const [todo, progress, waiting, done] = defaultColumns();
  const start = () => board(task('a'), task('b', { status: 'progress' }), task('c', { status: 'progress', order: 1 }), task('d', { projectId: 'p', status: 'progress' }));
  const edit = (b: Board, columns: Column[], moves: Record<string, string> = {}) => updateColumns(b, later, { id: 'workspace', before: b.projects[0].columns, columns, moves }).board;

  test('the tasks of a deleted column go to the end of the chosen one', () => {
    const next = edit(start(), [todo, waiting, done], { progress: 'todo' });
    expect(order(next)).toBe('abc');
    expect(get(next, 'b').movedAt).toBe(later);
    expect(get(next, 'd').status).toBe('progress');
    expect(next.projects[0].updatedAt).toBe(later);
  });
  test('nothing is lost if a column turns out not to be empty, or the list is outdated', () => {
    expect(() => edit(start(), [todo, waiting, done])).toThrow(/has tasks now/);
    expect(() => edit(start(), [todo], { progress: 'waiting' })).toThrow(/has tasks now/);
    expect(() => updateColumns(start(), later, { id: 'workspace', before: [todo, done], columns: [todo], moves: {} })).toThrow(/changed somewhere else/);
  });
  test('an invalid list is refused, and an unchanged one changes nothing', () => {
    for (const columns of [[], [done], [todo, { ...waiting, name: ' TO DO ' }], [{ ...todo, name: ' ' }], [todo, done, { ...waiting, done: true }]]) expect(() => edit(board(), columns)).toThrow();
    const same = start();
    expect(edit(same, defaultColumns())).toBe(same);
  });
  test('the number of finished tasks to show is saved, and is a change of its own', () => {
    const shown = (b: Board) => b.projects[0].columns.map(c => c.shown);
    const ten = edit(start(), [todo, progress, waiting, { ...done, shown: 10 }]);
    expect(shown(ten)).toEqual([undefined, undefined, undefined, 10]);
    expect(edit(ten, ten.projects[0].columns)).toBe(ten);
    expect(shown(edit(ten, defaultColumns()))).toEqual([undefined, undefined, undefined, undefined]);
  });
  test('no task can be put into a column that is gone', () => {
    const b = edit(board(task('a')), [todo, progress]);
    expect(() => setStatus(b, later, 'a', 'done')).toThrow(/column was deleted/);
    expect(() => placeTask(b, later, 'a', 'done', ['a'])).toThrow(/column was deleted/);
    expect(() => createTask(b, later, { projectId: 'workspace', title: 'x', description: '', status: 'done', subtasks: [] })).toThrow(/column was deleted/);
  });
  test('undoing a deletion finds a place for tasks whose column has gone', () => {
    const { board: without, result: removed } = deleteTasks(board(task('a'), task('b', { status: 'done' }), task('c', { status: 'waiting' })), t => t.id !== 'a');
    const shipped = { ...done, id: 'shipped' };
    const back = restore(edit(without, [todo, shipped]), removed).board;
    expect([get(back, 'b').status, get(back, 'c').status, get(back, 'c').order]).toEqual(['shipped', 'todo', 1]);
  });
});
