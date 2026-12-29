import { forgetKey, forgetKeys } from '../encryption/keyStore';
import { local, removeEverything } from '../store';
import { forgetDevice, updateDevice } from '../store/device';
import { empty, rpc } from '../store/remote';
import { authState, forgetSignIn } from './auth';

// Deletes the account of whoever is signed in, and then what this browser knows
// about it. The tasks here stay, unless `clear` is true. Rejects if the account
// is still there. Returns false if only clearing this browser did not work.
export async function deleteAccount(clear: boolean): Promise<boolean> {
  const { userId } = authState();
  await rpc.deleteAccount(empty(), { timeoutMs: 60_000 });
  // From here on nothing may stop the rest. Without the sync state these tasks
  // can be synced with another account later.
  let cleared = true;
  if (clear) await removeEverything().catch(() => { cleared = false; });
  if (!clear || !cleared) await local.rewrite(({ projects, tasks, notes, sync }) => sync?.account === userId ? { projects, tasks, notes } : null).catch(() => undefined);
  await forgetSignIn();
  if (clear && cleared) { forgetDevice(); forgetKeys(); }
  else {
    updateDevice(({ account }) => ({ notices: undefined, ...(account === userId && { account: undefined }) }));
    forgetKey(userId);
  }
  return cleared;
}
