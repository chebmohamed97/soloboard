import { describe, expect, test } from 'bun:test';
import { InvalidData, projectDocument, readItem, readProjectDocument, readTaskDocument, taskDocument } from './schema';
import type { Column } from '../domain/types';

const columns: Column[] = [{ id: 'a', name: 'To do', color: 'gray', done: false }, { id: 'b', name: 'Done', color: 'green', done: true }];

describe('the documents of shared projects', () => {
  test('a task comes back as it was', () => {
    const task = { title: 'Dig', description: 'deep', due: '2027-01-02', subtasks: [{ id: 's', title: 'Spade', done: true }] };
    expect(readTaskDocument(taskDocument(task))).toEqual(task);
    const bare = { title: 'Dig', description: '', subtasks: [] };
    expect(readTaskDocument(taskDocument({ ...bare, due: '' }))).toEqual(bare);
    // Only the content, whatever else the object has.
    expect(taskDocument({ ...bare, id: 'secret' } as never)).not.toContain('secret');
  });

  test('a task goes through the checks of an imported file', () => {
    for (const wrong of ['', '[]', '{}', '{"title":"","description":"","subtasks":[]}', '{"title":"x","description":"","due":"soon","subtasks":[]}', JSON.stringify({ title: 'x'.repeat(501), description: '', subtasks: [] })])
      { let error: unknown; try { readTaskDocument(wrong); } catch (e) { error = e; } expect(error).toBeInstanceOf(InvalidData); }
  });

  test('a project gives its columns their names', () => {
    expect(readProjectDocument(projectDocument('Garden', columns), columns.map(c => ({ ...c, name: '' })))).toEqual({ name: 'Garden', columns });
  });

  test('the number of finished tasks to show is encrypted with the names', () => {
    const bare = columns.map(c => ({ ...c, name: '' })), all = columns.map(c => c.done ? { ...c, shown: 'all' as const } : c);
    expect(readProjectDocument(projectDocument('Garden', all), bare).columns).toEqual(all);
    // Without a done column there is nothing to show.
    expect(readProjectDocument(projectDocument('Garden', all), bare.map(c => ({ ...c, done: false }))).columns.some(c => 'shown' in c)).toBe(false);
  });
});

test('stored columns keep a known number of finished tasks to show', () => {
  const read = (shown: unknown) => { const item = readItem({ id: 'p', name: 'P', color: '#123456', columns: columns.map(c => ({ ...c, shown })), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }); return 'columns' in item ? item.columns.map(c => c.shown) : []; };
  expect(read(20)).toEqual([undefined, 20]);
  for (const unusable of [undefined, 5, 7, '10']) expect(read(unusable)).toEqual([undefined, undefined]);
});
