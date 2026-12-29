// Moves a task between two places that cannot be changed together: this browser
// and the server, or two shared projects, which have different keys. A dropped
// connection can leave the task in both places, but never in none.

export type Undo = () => Promise<void>;

// The task may be in both projects now.
export class TwoCopies extends Error {}

type Steps<T> = {
  copy: () => Promise<T>;
  // Fails if the task was changed since it was copied.
  removeOriginal: () => Promise<Undo>;
  // Fails if the copy was changed since it was made.
  removeCopy: (copy: T) => Promise<unknown>;
  // Whether a failure means for certain that nothing was removed.
  isRefused: (error: unknown) => boolean;
};

export async function transfer<T>({ copy, removeOriginal, removeCopy, isRefused }: Steps<T>): Promise<{ task: T; undo: Undo }> {
  const task = await copy();
  let restore: Undo;
  try { restore = await removeOriginal(); } catch (error) {
    if (!isRefused(error)) throw new TwoCopies();
    try { await removeCopy(task); } catch { throw new TwoCopies(); }
    throw error;
  }
  return { task, undo: async () => {
    await restore();
    try { await removeCopy(task); } catch { throw new TwoCopies(); }
  } };
}
