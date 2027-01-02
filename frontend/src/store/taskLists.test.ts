import { expect, test } from 'bun:test';
import type { Task } from '../domain/types';
import { createTaskLists } from './taskLists';

const task = (title: string) => ({ id: title, title }) as Task;

// A server with one project. `during` runs while the tasks are on their way.
function world() {
  const server = { digest: '1', tasks: [task('First')], calls: 0, during: async () => {} };
  const lists = createTaskLists(async () => { server.calls++; await server.during(); return [...server.tasks]; });
  const change = (digest: string, ...titles: string[]) => { server.digest = digest; server.tasks = titles.map(task); };
  return { server, lists, change, refresh: () => lists.read('p', server.digest) };
}

test('tasks are listed again only when the digest changes', async () => {
  const { server, change, refresh } = world();
  const first = await refresh();
  expect(await refresh()).toBe(first);
  expect(server.calls).toBe(1);
  change('2', 'Second');
  expect(await refresh()).toEqual([task('Second')]);
  expect(server.calls).toBe(2);
});

test('an older server sends no digest, so everything is listed', async () => {
  const { server, change, refresh } = world();
  change('', 'First');
  await refresh();
  change('', 'Second');
  expect(await refresh()).toEqual([task('Second')]);
  expect(server.calls).toBe(2);
});

test('a change between listing projects and listing tasks is not missed', async () => {
  const { server, lists, change, refresh } = world();
  const before = server.digest;
  change('2', 'Second');
  expect(await lists.read('p', before)).toEqual([task('Second')]);
  change('3', 'Third');
  expect(await refresh()).toEqual([task('Third')]);
});

test('an answer that arrives late does not hide a newer one', async () => {
  const { server, lists, change, refresh } = world();
  let arrive = () => {};
  const list = server.tasks;
  server.during = () => new Promise(resolve => { arrive = () => { server.tasks = list; resolve(); }; });
  const late = lists.read('p', '1');
  server.during = async () => {};
  change('2', 'Second');
  await refresh();
  arrive();
  expect(await late).toEqual([task('First')]);
  change('2', 'Second');
  expect(await refresh()).toEqual([task('Second')]);
});

test('a failed request is tried again', async () => {
  const { server, refresh } = world();
  server.during = () => Promise.reject(new Error('offline'));
  expect(await refresh().catch((e: Error) => e.message)).toBe('offline');
  server.during = async () => {};
  expect(await refresh()).toEqual([task('First')]);
});

test('nothing is kept for the next person', async () => {
  const { server, lists, refresh } = world();
  let arrive = () => {};
  server.during = () => new Promise(resolve => { arrive = resolve; });
  const late = refresh();
  lists.forget();
  arrive();
  await late;
  server.during = async () => {};
  await refresh();
  expect(server.calls).toBe(2);
  lists.forget();
  await refresh();
  expect(server.calls).toBe(3);
});
