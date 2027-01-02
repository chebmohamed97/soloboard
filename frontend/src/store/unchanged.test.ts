import { expect, test } from 'bun:test';
import { keepUnchanged } from './unchanged';
import { project, task } from './testing';

const read = <T,>(items: T[]) => structuredClone(items);
const before = [task('a', { subtasks: [{ id: 's', title: 'Step', done: false }] }), task('b', { due: '2027-01-01' }), task('c')];

test('reading the same again changes nothing', () => {
  const kept = keepUnchanged(before, read(before));
  expect(kept).not.toBe(before);
  expect(kept.every((item, i) => item === before[i])).toBe(true);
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

test('another field, as many as before, is a change', () => {
  const [was, next] = [{ id: 'a', due: undefined }, { id: 'a', extra: undefined }];
  expect(keepUnchanged<{ id: string }>([was], [next])[0]).toBe(next);
});

test('items that were added, removed or moved are followed', () => {
  const [a, b, c] = before;
  expect(keepUnchanged(before, read([c, a]))).toEqual([c, a]);
  expect(keepUnchanged(before, read([c, a]))[0]).toBe(c);
  expect(keepUnchanged(before, read([a, b, c, task('d')]))).toHaveLength(4);
  expect(keepUnchanged([], before)).toEqual(before);
});

test('no change of any field is missed', () => {
  const full = {
    ...task('a', { due: '2027-01-01', subtasks: [{ id: 's', title: 'Step', done: false }, { id: 't', title: 'Other', done: true }] }),
    createdBy: 'Alice', completedAt: '2027-01-01T10:00:00.000Z', location: 'online', extra: [{ deep: { list: [1, null, 'x'] } }],
  };
  const team = { ...project('p'), location: 'online', owned: true, memberCount: 2, viewOnly: false };
  // Every value inside, with the path that leads to it.
  const paths = (value: unknown): string[][] => value && typeof value === 'object'
    ? [[], ...Object.entries(value).flatMap(([key, inner]) => paths(inner).map(path => [key, ...path]))] : [[]];
  let checked = 0;
  for (const item of [full, team]) for (const path of paths(item).filter(path => path.length && path[0] !== 'id')) for (const how of ['other', 'gone', 'null'] as const) {
    const [next] = read([item]);
    const parent = path.slice(0, -1).reduce((at: any, key) => at[key], next), last = path.at(-1)!;
    if (how === 'null' && parent[last] === null) continue;
    if (how === 'gone') { if (Array.isArray(parent)) parent.splice(Number(last), 1); else delete parent[last]; }
    else parent[last] = how === 'null' ? null : typeof parent[last] === 'boolean' ? !parent[last] : `${JSON.stringify(parent[last])} other`;
    expect([path.join('.'), how, keepUnchanged([item], [next])[0] === next]).toEqual([path.join('.'), how, true]);
    checked++;
  }
  expect(checked).toBeGreaterThan(100);
});
