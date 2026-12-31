import { Code, ConnectError } from '@connectrpc/connect';
import { exhaustedReason, isProjectFull } from '../store/exhausted';
import { StoreError } from '../store/local';
import { LockedError } from '../store/remote';
import { TwoCopies } from '../store/transfer';

// What went wrong with a request to the server, for the agent that caused it.
// Only `uncertain` and `two-copies` can mean that something was saved after all.
export type Problem = 'gone' | 'conflict' | 'full' | 'too-large' | 'busy' | 'signed-out' | 'refused' | 'locked' | 'two-copies' | 'uncertain';

export function problemOf(error: unknown): Problem {
  if (error instanceof LockedError) return 'locked';
  if (error instanceof TwoCopies) return 'two-copies';
  if (error instanceof StoreError && (error.code === 'gone' || error.code === 'conflict')) return error.code;
  if (isProjectFull(error)) return 'too-large';
  if (!(error instanceof ConnectError)) return 'uncertain';
  if (error.code === Code.NotFound) return 'gone';
  if (error.code === Code.Aborted) return 'conflict';
  if (error.code === Code.Unauthenticated) return 'signed-out';
  if (error.code === Code.InvalidArgument || error.code === Code.FailedPrecondition || error.code === Code.PermissionDenied) return 'refused';
  const reason = exhaustedReason(error);
  return reason === 'TASK_LIMIT' ? 'full' : reason === 'RATE_LIMITED' ? 'busy' : reason ? 'refused' : 'uncertain';
}
