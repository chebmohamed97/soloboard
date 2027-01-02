// What the engine needs from the server, mirroring GetSyncedCopy, AwaitSyncedCopy,
// PutSyncedCopy and DeleteSyncedCopy.
export type RemoteCopy =
  | { state: 'none' }
  | { state: 'unchanged'; keyId: string }
  | { state: 'current'; copyId: string; revision: number; updatedAt: string; document: Uint8Array<ArrayBuffer>; keyId: string };
export type RemoteNews = Exclude<RemoteCopy, { state: 'current' }> | { state: 'current'; copyId: string; revision: number };
export type Upload = { copyId: string; baseRevision: number; document: Uint8Array<ArrayBuffer>; keyId: string };

export type TransportErrorCode =
  // ABORTED: someone else wrote first, or a copy exists already.
  | 'outdated'
  // FAILED_PRECONDITION: the copy was deleted or replaced.
  | 'replaced'
  // FAILED_PRECONDITION with a reason: the account has another key.
  | 'wrongKey'
  | 'unauthenticated'
  // No answer, or none that says what happened. The upload may have arrived.
  | 'offline'
  // RESOURCE_EXHAUSTED, which has two meanings: too many requests, or a document that is too large.
  | 'limited' | 'tooLarge'
  // INVALID_ARGUMENT: the server does not accept the document.
  | 'refused';
export class TransportError extends Error {
  constructor(readonly code: TransportErrorCode, message = '') { super(message || code); }
}

export interface SyncTransport {
  // An empty copyId asks for whatever copy the account has.
  get(request: { copyId: string; knownRevision: number }): Promise<RemoteCopy>;
  // Like get without the document, but answers only once there is something else
  // than what is known, or after 18 seconds (copyWait in backend/limits.go).
  wait(request: { copyId: string; knownRevision: number }, signal: AbortSignal): Promise<RemoteNews>;
  // An empty copyId creates the copy.
  put(upload: Upload): Promise<{ copyId: string; revision: number; updatedAt: string }>;
  delete(): Promise<void>;
}
