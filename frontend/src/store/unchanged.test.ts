import { expect, test } from 'bun:test';
import { keepUnchanged } from './unchanged';
import { task } from './testing';

const read = <T,>(items: T[]) => structuredClone(items);
const before = [task('a', { subtasks: [{ id: 's', title: 'Step', done: false }] }), task('b', { due: '2027-01-01' }), task('c')];

test('reading the same again changes nothing', () => {
  expect(keepUnchanged(before, read(before))).toBe(before);
});

test('only what changed is a new object', () => {
  const next = read(before);
  next[1].title = 'Other';
  const kept = keepUnchanged(before, next);
  expect(kept).toEqual(next);
  expect(kept.map((item, i) => item === before[i])).toEqual([true, false, true]);
});

test('a change inside a sub-task, and a field that comes or goes, are changes', () => {
  const next = read(before);
  next[0].subtasks[0].done = true;
  delete next[1].due;
  next[2].due = '2027-01-02';
  const kept = keepUnchanged(before, next);
  expect(kept).toEqual(next);
  expect(kept.some(item => before.includes(item))).toBe(false);
});

test('items that were added, removed or moved are followed', () => {
  const [a, b, c] = before;
  expect(keepUnchanged(before, read([c, a]))).toEqual([c, a]);
  expect(keepUnchanged(before, read([c, a]))[0]).toBe(c);
  expect(keepUnchanged(before, read([a, b, c, task('d')]))).toHaveLength(4);
  expect(keepUnchanged([], before)).toEqual(before);
});
