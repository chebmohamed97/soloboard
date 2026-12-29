import { authState, type AuthState } from './auth';
import { deviceSettings, updateDevice } from '../store/device';

// The tasks in this browser belong to nobody until someone syncs them. From
// then on this browser remembers the account, so that signing in with another
// one never sends them there without asking.

// unknown: nobody is signed in, or it is still being checked.
export type Ownership = 'none' | 'ours' | 'other' | 'unknown';
export function ownershipOf(account: string | undefined, { status, userId }: Pick<AuthState, 'status' | 'userId'>): Ownership {
  if (!account) return 'none';
  if (status !== 'signed-in') return 'unknown';
  return account === userId ? 'ours' : 'other';
}
export const ownership = () => ownershipOf(deviceSettings().account, authState());

// Only call this after the person has said that these tasks belong in the
// account.
export function bindAccount() {
  const { status, userId } = authState();
  if (status !== 'signed-in' || !userId) throw new Error('Nobody is signed in.');
  if (deviceSettings().account !== userId) updateDevice({ account: userId });
}
