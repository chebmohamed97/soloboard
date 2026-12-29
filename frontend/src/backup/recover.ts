import { local } from '../store';
import type { Board } from '../domain/types';

// Replaces tasks that cannot be read, after the person has decided to.
export async function replaceUnreadable(board: Board) {
  await local.recover(board);
}
