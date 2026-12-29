import { expect, test } from 'bun:test';
import { Code, ConnectError } from '@connectrpc/connect';
import { ErrorInfo, exhaustedReason, inviteRefusal, isAccountKept, isSignedOut, isWrongKey } from './exhausted';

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
