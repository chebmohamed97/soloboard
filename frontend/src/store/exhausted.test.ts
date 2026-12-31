import { expect, test } from 'bun:test';
import { Code, ConnectError } from '@connectrpc/connect';
import { ErrorInfo, exhaustedReason, inviteRefusal, isAccountKept, isProjectFull, isSignedOut, isWrongKey, projectFull } from './exhausted';
import { StoreError } from './local';

const refused = (code: Code, reason: string, domain = 'soloboard') => new ConnectError('refused', code, undefined, [new ErrorInfo({ reason, domain })]);

test('only the server itself can say that another device ended the sign-in', () => {
  expect(isSignedOut(refused(Code.Unauthenticated, 'SIGNED_OUT'))).toBe(true);
  // A token that merely expired must not end the session.
  expect(isSignedOut(new ConnectError('', Code.Unauthenticated))).toBe(false);
  expect(isSignedOut(refused(Code.Unauthenticated, 'SIGNED_OUT', 'elsewhere'))).toBe(false);
  expect(isSignedOut(new Error('offline'))).toBe(false);
});

test('a changed key is told apart from other refusals', () => {
  expect(isWrongKey(refused(Code.FailedPrecondition, 'WRONG_KEY'))).toBe(true);
  expect(isWrongKey(new ConnectError('', Code.FailedPrecondition))).toBe(false);
});

test('the reasons why an invite cannot be made or used', () => {
  expect(inviteRefusal(refused(Code.FailedPrecondition, 'WRONG_ACCOUNT'))).toBe('WRONG_ACCOUNT');
  expect(inviteRefusal(refused(Code.FailedPrecondition, 'WRONG_KEY'))).toBeUndefined();
  expect(inviteRefusal(refused(Code.NotFound, 'WRONG_ACCOUNT'))).toBeUndefined();
  expect(exhaustedReason(refused(Code.ResourceExhausted, 'INVITE_LIMIT'))).toBe('INVITE_LIMIT');
});

test('an account that is only partly deleted is told apart from a server that cannot be reached', () => {
  expect(isAccountKept(refused(Code.Unavailable, 'ACCOUNT_KEPT'))).toBe(true);
  expect(isAccountKept(new ConnectError('', Code.Unavailable))).toBe(false);
});

test('a task that does not fit in its project is explained', () => {
  expect(isProjectFull(refused(Code.ResourceExhausted, 'TOO_LARGE'))).toBe(true);
  expect(isProjectFull(refused(Code.ResourceExhausted, 'RATE_LIMITED'))).toBe(false);
  expect(isProjectFull(refused(Code.ResourceExhausted, 'TASK_LIMIT'))).toBe(false);
  expect(isProjectFull(new Error('offline'))).toBe(false);
  expect(isProjectFull(projectFull())).toBe(true);
  const message = 'This project is full. Delete tasks you no longer need, or shorten long descriptions.';
  expect(projectFull().message).toBe(message);
  expect(projectFull('“Garden”').message).toMatch(/^“Garden” is full\./);
  // The storage of this browser is something else.
  expect(isProjectFull(new StoreError('full', ''))).toBe(false);
});
