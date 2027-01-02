import type { Task } from '../domain/types';

// Lists the tasks of a project only if they changed since the last time.
export function createTaskLists(list: (projectId: string, timeoutMs?: number) => Promise<Task[]>) {
  let lists = new Map<string, { digest: string; tasks: Task[] }>();
  return {
    // The digest must be from before this call. The tasks can then be newer than it,
    // which only means listing them once more, but never older.
    async read(projectId: string, digest: string, timeoutMs?: number): Promise<Task[]> {
      const known = lists.get(projectId), current = lists;
      if (digest && known?.digest === digest) return known.tasks;
      const tasks = await list(projectId, timeoutMs);
      // Not in the lists of whoever has signed in since.
      if (digest) current.set(projectId, { digest, tasks });
      return tasks;
    },
    forget() { lists = new Map(); },
  };
}
