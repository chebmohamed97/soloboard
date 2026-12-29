import { Empty } from '@bufbuild/protobuf';
import { Code, ConnectError, type PromiseClient } from '@connectrpc/connect';
import { exhaustedReason, isWrongKey } from '../store/exhausted';
import type { SoloBoard } from '../gen/soloboard/v1/soloboard_connect';
import { SyncedCopyState } from '../gen/soloboard/v1/soloboard_pb';
import { TransportError, type SyncTransport, type TransportErrorCode } from '.';

// Connects the sync engine to the server.

function codeOf(error: unknown): TransportErrorCode {
  // Not an answer from the server: the request failed, or the token could not be renewed.
  if (!(error instanceof ConnectError) || error.cause instanceof Error) return 'offline';
  const reason = exhaustedReason(error);
  if (reason) return reason === 'TOO_LARGE' ? 'tooLarge' : 'limited';
  if (isWrongKey(error)) return 'wrongKey';
  switch (error.code) {
    case Code.Aborted: return 'outdated';
    case Code.FailedPrecondition: return 'replaced';
    case Code.Unauthenticated: return 'unauthenticated';
    case Code.InvalidArgument: return 'refused';
    default: return 'offline';
  }
}
export const transportErrorOf = (error: unknown) => new TransportError(codeOf(error), error instanceof ConnectError ? error.rawMessage : error instanceof Error ? error.message : '');

const answer = async <T>(request: Promise<T>) => { try { return await request; } catch (error) { throw transportErrorOf(error); } };

export type SyncRpc = Pick<PromiseClient<typeof SoloBoard>, 'getSyncedCopy' | 'putSyncedCopy' | 'deleteOnlineData'>;
const patience = { timeoutMs: 55000 };

export function createSyncTransport(rpc: SyncRpc): SyncTransport {
  return {
    async get({ copyId, knownRevision }) {
      const copy = await answer(rpc.getSyncedCopy({ copyId, knownRevision: BigInt(knownRevision) }, patience));
      switch (copy.state) {
        case SyncedCopyState.NONE: return { state: 'none' };
        case SyncedCopyState.UNCHANGED: return { state: 'unchanged', keyId: copy.keyId };
        case SyncedCopyState.CURRENT: return { state: 'current', copyId: copy.copyId, revision: Number(copy.revision), updatedAt: copy.updatedAt, document: copy.document, keyId: copy.keyId };
        // Guessing here could turn sync off or delete something.
        default: throw new TransportError('offline', 'The server gave an unknown answer.');
      }
    },
    async put({ copyId, baseRevision, day, projectCount, taskCount, document, keyId }) {
      // The Workspace is always there and is not counted, as in other backups.
      const saved = await answer(rpc.putSyncedCopy({ copyId, baseRevision: BigInt(baseRevision), day, projectCount: Math.max(0, projectCount - 1), taskCount, document, keyId }, patience));
      return { copyId: saved.copyId, revision: Number(saved.revision), updatedAt: saved.updatedAt };
    },
    async deleteAll() { await answer(rpc.deleteOnlineData(new Empty(), patience)); },
  };
}
