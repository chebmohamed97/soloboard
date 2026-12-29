import { bindAccount, ownership } from '../account/account';
import { local } from '../store';
import type { Board } from '../domain/types';

// Replaces tasks that cannot be read, after the person has decided to.
export async function replaceUnreadable(board: Board, isOnlineBackup = false) {
  await local.recover(board);
  // Nothing of another account is left here, so what comes from this one belongs to it.
  if (isOnlineBackup && ownership() === 'other') bindAccount();
}
