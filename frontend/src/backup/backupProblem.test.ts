import { expect, test } from 'bun:test';
import { Code, ConnectError } from '@connectrpc/connect';
import { ErrorInfo, type ExhaustedReason } from '../store/exhausted';
import { problemOf } from './backupProblem';

const usual = { connected: true, signedIn: true };
const of = (message: string, code: Code) => problemOf(new ConnectError(message, code), usual);
const exhausted = (reason: ExhaustedReason) => problemOf(new ConnectError('refused', Code.ResourceExhausted, undefined, [new ErrorInfo({ reason, domain: 'soloboard' })]), usual);

test('answers of the server become reasons a person understands', () => {
  expect(exhausted('TOO_LARGE')).toBe('too-large');
  expect(exhausted('PROJECT_LIMIT')).toBe('full');
  expect(exhausted('RATE_LIMITED')).toBe('busy');
  expect(of('grpc: received message larger than max (5 vs. 4)', Code.ResourceExhausted)).toBe('too-large');
  expect(of('backup not found', Code.NotFound)).toBe('gone');
  expect(of('', Code.Unauthenticated)).toBe('signed-out');
  expect(problemOf(new ConnectError('', Code.FailedPrecondition, undefined, [new ErrorInfo({ reason: 'WRONG_KEY', domain: 'soloboard' })]), usual)).toBe('key-needed');
  expect(of('internal error', Code.Internal)).toBe('unknown');
});

test('failures on the way to the server have their own reasons', () => {
  expect(of('HTTP 413', Code.Unknown)).toBe('too-large');
  expect(of('HTTP 502', Code.Unavailable)).toBe('unreachable');
  expect(of('HTTP 500', Code.Unknown)).toBe('unreachable');
  expect(of('', Code.DeadlineExceeded)).toBe('unreachable');
  expect(problemOf(ConnectError.from(new TypeError('Failed to fetch')), usual)).toBe('unreachable');
  expect(problemOf(new TypeError('Failed to fetch'), { connected: false, signedIn: true })).toBe('offline');
  expect(problemOf(new Error('You are signed out.'), { connected: true, signedIn: false })).toBe('signed-out');
});
