import { useSyncExternalStore } from 'react';
import { mergeSteps } from '../domain/merge';
import type { Subtask, Task } from '../domain/types';

// Sub-task edits are saved as soon as they are made. Until that has worked they
// are kept here and shown on top of the saved tasks.

type Entry = {
  // The task the edit started from.
  base: Task;
  steps: Subtask[];
  sending: boolean;
  failed: boolean;
  // Why, if it failed.
  error?: unknown;
};
export type PendingSteps = ReadonlyMap<string, Entry>;

type Backend = {
  update: (task: Task, steps: Subtask[]) => Promise<Task>;
  latest: (task: Task) => Promise<Task | undefined>;
  isConflict: (error: unknown) => boolean;
};

export const withPending = (tasks: Task[], pending: PendingSteps) => pending.size ? tasks.map(task => {
  const entry = pending.get(task.id);
  if (!entry) return task;
  // Someone else changed the task in the meantime: my edit goes on top of theirs.
  const steps = !entry.sending && task.version > entry.base.version ? mergeSteps(entry.base.subtasks, entry.steps, task.subtasks) : entry.steps;
  return { ...task, subtasks: steps };
}) : tasks;

export function createStepSaver({ update, latest, isConflict }: Backend) {
  let pending: PendingSteps = new Map();
  const listeners = new Set<() => void>();
  const put = (id: string, entry: Entry | null) => {
    const next = new Map(pending);
    if (entry) next.set(id, entry); else next.delete(id);
    pending = next;
    listeners.forEach(listener => listener());
  };
  const patch = (id: string, change: Partial<Entry>) => { const entry = pending.get(id); if (entry) put(id, { ...entry, ...change }); };

  // Requests run one at a time so quick successive ticks are saved in order.
  let queue: Promise<unknown> = Promise.resolve();
  const send = (taskId: string): Promise<Task | undefined> => {
    patch(taskId, { failed: false, error: undefined });
    const run = queue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        const entry = pending.get(taskId);
        if (!entry) return undefined;
        const { base, steps } = entry;
        patch(taskId, { sending: true });
        try {
          const saved = await update(base, steps);
          if (pending.get(taskId)?.steps === steps) put(taskId, null); else patch(taskId, { base: saved, sending: false });
          return saved;
        } catch (error) {
          if (!isConflict(error) || attempt >= 3) { patch(taskId, { sending: false, failed: true, error }); throw error; }
          // Someone else saved first: re-apply my changes to their version.
          const newer = await latest(base).catch(failure => { patch(taskId, { sending: false, failed: true, error: failure }); throw failure; });
          if (!newer) { put(taskId, null); throw error; }
          patch(taskId, { base: newer, steps: mergeSteps(base.subtasks, pending.get(taskId)?.steps ?? steps, newer.subtasks), sending: false });
        }
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    snapshot: () => pending,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    send,
    save: (task: Task, steps: Subtask[]) => {
      const entry = pending.get(task.id);
      put(task.id, entry ? { ...entry, steps } : { base: task, steps, sending: false, failed: false });
      return send(task.id);
    },
    forget: (taskId: string) => { if (pending.has(taskId)) put(taskId, null); },
  };
}
export type StepSaver = ReturnType<typeof createStepSaver>;
export const usePending = (saver: StepSaver) => useSyncExternalStore(saver.subscribe, saver.snapshot);
