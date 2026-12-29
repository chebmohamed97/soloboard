import { expect, test } from 'bun:test';
import { asShown, columnInProject, columnsKey, defaultColumns, shownIn, splitPile, withShown } from './columns';

test('a task that moves to another project keeps the column of the same name', () => {
  const from = { columns: [...defaultColumns(), { id: 'c1', name: 'Review', color: 'blue' as const, done: false }] };
  const to = { columns: [
    { id: 'n1', name: 'Ideas', color: 'gray' as const, done: false }, { id: 'n2', name: 'review ', color: 'blue' as const, done: false },
    { id: 'n3', name: 'Printed', color: 'green' as const, done: true },
  ] };
  expect(columnInProject(from, to, 'c1')).toBe('n2');
  expect(columnInProject(from, to, 'progress')).toBe('n1');
  expect(columnInProject(from, to, 'done')).toBe('n3');
  // Without a done column, a finished task becomes an open one.
  expect(columnInProject(from, { columns: to.columns.slice(0, 2) }, 'done')).toBe('n1');
});

test('the done column is shown from its end, with all but the newest in a pile', () => {
  const usual = { columns: defaultColumns() }, tasks = [1, 2, 3, 4, 5, 6, 7];
  const split = (shown: Parameters<typeof withShown>[1], count = 7) => { const project = { columns: withShown(usual.columns, shown) }; return splitPile(project, 'done', asShown(project, 'done', tasks.slice(0, count))); };
  expect(split(5)).toEqual({ top: [7, 6, 5, 4, 3], older: [2, 1] });
  // A single older task is shown like the others.
  expect(split(5, 6)).toEqual({ top: [6, 5, 4, 3, 2, 1], older: [] });
  expect(split(10).older).toEqual([]);
  expect(split('all')).toEqual({ top: [7, 6, 5, 4, 3, 2, 1], older: [] });
  expect(splitPile(usual, 'todo', asShown(usual, 'todo', tasks))).toEqual({ top: tasks, older: [] });
  expect(asShown(usual, 'done', asShown(usual, 'done', tasks))).toEqual(tasks);
});

test('only an unusual number is kept, with the done column', () => {
  const usual = defaultColumns(), ten = withShown(usual, 10);
  expect(ten.map(c => c.shown)).toEqual([undefined, undefined, undefined, 10]);
  expect(shownIn({ columns: ten })).toBe(10);
  expect(columnsKey(ten)).not.toBe(columnsKey(usual));
  expect(withShown(ten, 5)).toEqual(usual);
  expect(withShown(ten.map(c => ({ ...c, done: false })), 10).some(c => 'shown' in c)).toBe(false);
});
