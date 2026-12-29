import { Code, ConnectError } from '@connectrpc/connect';
import { KeyNeededError } from '../encryption/document';
import { exhaustedReason, isWrongKey } from '../store/exhausted';

export type ProblemCode = 'offline' | 'signed-out' | 'too-large' | 'full' | 'busy' | 'gone' | 'unreachable' | 'key-needed' | 'unknown';

// Reasons, written to follow what did not work.
export const problemText: Record<ProblemCode, string> = {
  offline: 'You are offline.',
  'signed-out': 'Your sign-in has ended. Sign in again to continue.',
  'too-large': 'Your tasks take up more than 4 MB compressed, which is the most an online backup can hold. Export a backup file instead, or delete tasks you no longer need.',
  full: 'There is no more room for this in your account.',
  busy: 'There were too many requests. Try again in a minute.',
  gone: 'This backup no longer exists.',
  unreachable: 'The server cannot be reached right now.',
  'key-needed': 'Your encryption key was changed on another device. Enter the new one under Encryption key.',
  unknown: 'The server could not do this. Try again later.',
};

export function problemOf(error: unknown, { connected, signedIn }: { connected: boolean; signedIn: boolean }): ProblemCode {
  if (error instanceof KeyNeededError) return 'key-needed';
  if (!connected) return 'offline';
  if (!signedIn) return 'signed-out';
  // Not an answer from the server: the request failed, or the token could not be renewed.
  if (!(error instanceof ConnectError) || error.cause instanceof Error) return 'unreachable';
  const { code, rawMessage: message } = error;
  if (code === Code.Unauthenticated) return 'signed-out';
  if (code === Code.NotFound) return 'gone';
  if (code === Code.Unavailable || code === Code.DeadlineExceeded || code === Code.Canceled) return 'unreachable';
  if (isWrongKey(error)) return 'key-needed';
  const reason = exhaustedReason(error);
  if (reason) return reason === 'RATE_LIMITED' ? 'busy' : reason === 'TOO_LARGE' ? 'too-large' : 'full';
  // Answered by the web server in front, which does not speak gRPC.
  if (/\bHTTP 5\d\d\b/.test(message)) return 'unreachable';
  return 'unknown';
}
