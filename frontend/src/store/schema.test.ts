import { describe, expect, test } from 'bun:test';
import { InvalidData, projectDocument, readProjectDocument, readTaskDocument, taskDocument } from './schema';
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
});
