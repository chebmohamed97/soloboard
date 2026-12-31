import { expect, test } from 'bun:test';
import type { Subtask, Task } from '../domain/types';
import { createStepSaver, withPending } from './steps';
import { task } from './testing';

const step = (id: string, done = false): Subtask => ({ id, title: id, done });
const base: Task = { ...task('a', { subtasks: [step('x')] }), createdBy: '' };

function server() {
  let current = base, failing = false;
  const saver = createStepSaver({
    update: async (sent, subtasks) => {
      if (failing) throw new Error('offline');
      if (sent.version !== current.version) throw 'conflict';
      return current = { ...current, subtasks, version: current.version + 1 };
    },
    latest: async () => current,
    isConflict: error => error === 'conflict',
  });
  return { saver, get current() { return current; }, change: (subtasks: Subtask[]) => { current = { ...current, subtasks, version: current.version + 1 }; }, fail: (value: boolean) => { failing = value; } };
}

test('quick successive edits end with the last one saved', async () => {
  const s = server();
  await Promise.all([s.saver.save(base, [step('x', true)]), s.saver.save(base, [step('x', true), step('y')])]);
  expect(s.current.subtasks).toEqual([step('x', true), step('y')]);
  expect(s.saver.snapshot().size).toBe(0);
});

test('an edit is combined with one made elsewhere', async () => {
  const s = server();
  s.change([step('x'), step('theirs')]);
  await s.saver.save(base, [step('x', true)]);
  expect(s.current.subtasks).toEqual([step('x', true), step('theirs')]);
});

test('a failed edit stays on screen and can be sent again', async () => {
  const s = server();
  s.fail(true);
  expect(await s.saver.save(base, [step('x', true)]).catch(e => e.message)).toBe('offline');
  expect(s.saver.snapshot().get('a')?.failed).toBe(true);
  expect((s.saver.snapshot().get('a')?.error as Error).message).toBe('offline');
  const newer = { ...base, version: 2, subtasks: [step('x'), step('theirs')] };
  expect(withPending([newer], s.saver.snapshot())[0].subtasks).toEqual([step('x', true), step('theirs')]);
  s.fail(false);
  await s.saver.send('a');
  expect(s.current.subtasks).toEqual([step('x', true)]);
  expect(s.saver.snapshot().size).toBe(0);
});
