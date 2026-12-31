import type { Board } from '../domain/types';
import type { Edit } from '../store/edits';
import { StoreError } from '../store/local';
import { limits } from '../store/schema';
import { Refusal, refuse } from './arguments';
import { locked, unreachable, type ToolSources } from './places';
import type { Problem } from './problems';

// Saving for an agent, which is told in words what went wrong.

// The same words as in backend/agents.go.
export const uncertain = 'It is not certain whether this was saved. Check with list_projects, list_tasks or list_notes before trying again.';
export const tooMany = `A project can have up to ${limits.tasksPerProject} tasks.`;
const reasons: Record<Problem, string> = {
  gone: 'The project or task is no longer there.', conflict: 'The project was changed in the meantime, so this was not saved. Read it again first.',
  full: tooMany, 'too-large': 'The project is full, so this was not saved. Delete tasks that are no longer needed, or shorten long descriptions.', busy: 'Too many changes at once. Wait a moment, and try again.', 'signed-out': unreachable,
  refused: 'The server did not accept this, so it was not saved. Read the project again first.', locked, uncertain,
  'two-copies': 'The task was copied to the other project, but it is not certain whether it was removed from the old one. Check both with list_tasks.',
};
// The other messages can name projects that were not chosen.
const refuseUnstored = (error: unknown) => { if (error instanceof StoreError && ['full', 'failed', 'newer', 'unreadable'].includes(error.code)) refuse(`${error.message} Nothing was changed.`); };
export async function save<T>(sources: ToolSources, request: () => Promise<T>, onConflict?: () => Promise<never>, gone = reasons.gone): Promise<T> {
  try { return await request(); }
  catch (error) {
    if (error instanceof Refusal) throw error;
    refuseUnstored(error);
    const problem = sources.problemOf(error);
    return problem === 'conflict' && onConflict ? onConflict() : refuse(problem === 'gone' ? gone : reasons[problem]);
  }
}
export async function saveHere<T>(sources: ToolSources, apply: (data: Board, now: string) => Edit<T>) {
  try { return await sources.change(apply); }
  catch (error) {
    refuseUnstored(error);
    throw error;
  }
}

export const textOf = (text: string, name: string) => text.trim() || refuse(`${name} is empty.`);
