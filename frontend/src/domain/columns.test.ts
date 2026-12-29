import { expect, test } from 'bun:test';
import { columnInProject, defaultColumns } from './columns';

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
