import { proto3, type Message } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { StoreError } from './local';

// ResourceExhausted has several meanings. The server says which one in the
// standard google.rpc.ErrorInfo detail, see exhausted() in backend/limits.go.
export type ExhaustedReason = 'RATE_LIMITED' | 'TOO_LARGE' | 'PROJECT_LIMIT' | 'TASK_LIMIT' | 'INVITE_LIMIT';

interface ErrorInfo extends Message<ErrorInfo> { reason: string; domain: string }
export const ErrorInfo = proto3.makeMessageType<ErrorInfo>('google.rpc.ErrorInfo', [
  { no: 1, name: 'reason', kind: 'scalar', T: 9 },
  { no: 2, name: 'domain', kind: 'scalar', T: 9 },
]);

const domain = 'soloboard';

const infoOf = (error: ConnectError) => error.findDetails(ErrorInfo).find(detail => detail.domain === domain);

// The account has another encryption key, see wrongKey() in backend/encryption.go.
export const isWrongKey = (error: ConnectError) => error.code === Code.FailedPrecondition && infoOf(error)?.reason === 'WRONG_KEY';

// Why an invite cannot be made or used, see backend/limits.go.
const inviteRefusals = ['WRONG_ACCOUNT', 'OWN_ADDRESS'] as const;
export const inviteRefusal = (error: unknown) => error instanceof ConnectError && error.code === Code.FailedPrecondition ? inviteRefusals.find(reason => infoOf(error)?.reason === reason) : undefined;

// Another device has ended this sign-in, see signedOut() in backend/encryption.go.
export const isSignedOut = (error: unknown) => error instanceof ConnectError && error.code === Code.Unauthenticated && infoOf(error)?.reason === 'SIGNED_OUT';

// Everything online was deleted, but the account itself is still there, see DeleteAccount() in backend/account.go.
export const isAccountKept = (error: unknown) => error instanceof ConnectError && error.code === Code.Unavailable && infoOf(error)?.reason === 'ACCOUNT_KEPT';

// Returns null for any other error. gRPC itself refuses a message above its
// limit, and the web server in front a larger request, without giving a reason.
export function exhaustedReason(error: ConnectError): ExhaustedReason | null {
  if (/\bHTTP 413\b/.test(error.rawMessage)) return 'TOO_LARGE';
  if (error.code !== Code.ResourceExhausted) return null;
  const info = infoOf(error);
  return info ? info.reason as ExhaustedReason : 'TOO_LARGE';
}

// The content of a task did not fit in its project, see checkProjectSize() in backend/main.go.
export const isProjectFull = (error: unknown) => error instanceof StoreError ? error.code === 'project-full' : error instanceof ConnectError && exhaustedReason(error) === 'TOO_LARGE';
export const projectFull = (name = 'This project') => new StoreError('project-full', `${name} is full. Delete tasks you no longer need, or shorten long descriptions.`);
