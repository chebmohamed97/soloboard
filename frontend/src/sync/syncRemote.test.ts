import { expect, test } from 'bun:test';
import { Code, ConnectError } from '@connectrpc/connect';
import { ErrorInfo } from '../store/exhausted';
import { PutSyncedCopyResponse, SyncedCopy, SyncedCopyState } from '../gen/soloboard/v1/soloboard_pb';
import { TransportError } from '.';
import { createSyncTransport, transportErrorOf, type SyncRpc } from './syncRemote';

const codeOf = (message: string, code: Code) => transportErrorOf(new ConnectError(message, code)).code;
const exhausted = (reason: string, domain = 'soloboard') => transportErrorOf(new ConnectError('refused', Code.ResourceExhausted, undefined, [new ErrorInfo({ reason, domain })])).code;

test('answers of the server become the errors the engine knows', () => {
  expect(codeOf('', Code.Aborted)).toBe('outdated');
  expect(codeOf('', Code.FailedPrecondition)).toBe('replaced');
  expect(transportErrorOf(new ConnectError('', Code.FailedPrecondition, undefined, [new ErrorInfo({ reason: 'WRONG_KEY', domain: 'soloboard' })])).code).toBe('wrongKey');
  expect(codeOf('', Code.Unauthenticated)).toBe('unauthenticated');
  expect(codeOf('', Code.InvalidArgument)).toBe('refused');
  expect(exhausted('RATE_LIMITED')).toBe('limited');
  expect(exhausted('TOO_LARGE')).toBe('tooLarge');
  expect(codeOf('grpc: received message larger than max', Code.ResourceExhausted)).toBe('tooLarge');
});

test('anything that may have arrived counts as offline', () => {
  for (const code of [Code.Unavailable, Code.DeadlineExceeded, Code.Canceled, Code.Internal, Code.Unknown]) expect(codeOf('', code)).toBe('offline');
  expect(codeOf('HTTP 502', Code.Unavailable)).toBe('offline');
  expect(codeOf('HTTP 413', Code.Unknown)).toBe('tooLarge');
  expect(transportErrorOf(new TypeError('Failed to fetch')).code).toBe('offline');
  // The token could not be renewed, which is no answer to the request itself.
  expect(transportErrorOf(ConnectError.from(new Error('signed out'))).code).toBe('offline');
});

test('requests and answers are converted', async () => {
  const seen: unknown[] = [], waited: unknown[] = [], { signal } = new AbortController();
  const wait = () => transport.wait({ copyId: 'c', knownRevision: 6 }, signal);
  let state = SyncedCopyState.CURRENT;
  const transport = createSyncTransport({
    getSyncedCopy: async (request: unknown) => { seen.push(request); return new SyncedCopy({ state, copyId: 'c', revision: 7n, updatedAt: 'now', document: new Uint8Array([1]), keyId: 'k' }); },
    awaitSyncedCopy: async (request: unknown, options: unknown) => { waited.push(request, options); return new SyncedCopy({ state, copyId: 'c', revision: 7n, keyId: 'k' }); },
    putSyncedCopy: async (request: unknown) => { seen.push(request); return new PutSyncedCopyResponse({ copyId: 'c', revision: 8n, updatedAt: 'now' }); },
    deleteSyncedCopy: async () => { throw new ConnectError('', Code.Unavailable); },
  } as unknown as SyncRpc);
  expect(await transport.get({ copyId: 'c', knownRevision: 6 })).toEqual({ state: 'current', copyId: 'c', revision: 7, updatedAt: 'now', document: new Uint8Array([1]), keyId: 'k' });
  expect(await wait()).toEqual({ state: 'current', copyId: 'c', revision: 7 });
  expect(waited).toMatchObject([{ copyId: 'c', knownRevision: 6n }, { signal }]);
  state = SyncedCopyState.UNCHANGED;
  expect(await wait()).toEqual({ state: 'unchanged', keyId: 'k' });
  expect(await transport.get({ copyId: 'c', knownRevision: 7 })).toEqual({ state: 'unchanged', keyId: 'k' });
  state = SyncedCopyState.NONE;
  expect(await wait()).toEqual({ state: 'none' });
  expect(await transport.get({ copyId: '', knownRevision: 0 })).toEqual({ state: 'none' });
  state = SyncedCopyState.UNSPECIFIED;
  expect(await wait().catch(e => e instanceof TransportError && e.code)).toBe('offline');
  expect(await transport.get({ copyId: '', knownRevision: 0 }).catch(e => e instanceof TransportError && e.code)).toBe('offline');
  expect(await transport.put({ copyId: 'c', baseRevision: 7, document: new Uint8Array([1]), keyId: 'k' })).toEqual({ copyId: 'c', revision: 8, updatedAt: 'now' });
  expect(seen[0]).toMatchObject({ copyId: 'c', knownRevision: 6n });
  expect(seen[4]).toMatchObject({ baseRevision: 7n, keyId: 'k' });
  expect(await transport.delete().catch(e => e.code)).toBe('offline');
});
