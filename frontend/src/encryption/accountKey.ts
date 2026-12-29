import { authState } from '../account/auth';
import { problemOf, problemText } from '../backup/backupProblem';
import { empty, rpc } from '../store/remote';
import { followKey, keepNextKey, keyFor, saveKey } from './keyStore';
import { keyIdOf } from './encryptionKey';

// The key of the signed-in account, compared with what the server knows of it.

const patience = { timeoutMs: 20000 };

// ready: this browser has the account's key. create: the account has none yet.
// enter: it has one that this browser does not have. `current` is its id.
export type KeyState = { state: 'ready' } | { state: 'create' } | { state: 'enter'; current: string };

const account = () => {
  const { status, userId } = authState();
  if (status !== 'signed-in' || !userId) throw new Error('Nobody is signed in.');
  return userId;
};

// One at a time over all tabs, so that an answer from before a change does not
// bring back the old key.
const inTurn = <T>(run: () => Promise<T>): Promise<T> => navigator.locks ? navigator.locks.request('soloboard-key', run) : run();

async function look(owner: string): Promise<KeyState> {
  const own = keyFor(owner);
  let { keyId } = await rpc.getEncryption(empty(), patience);
  // The server was restored to a time before there was a key. It has nothing
  // online then, so the key that this person already knows applies again.
  if (!keyId && own) ({ keyId } = await rpc.setEncryptionKey({ keyId: own.id }, patience));
  if (!keyId) return { state: 'create' };
  return followKey(owner, keyId) ? { state: 'ready' } : { state: 'enter', current: keyId };
}
export const checkKey = () => inTurn(() => look(account()));

// Makes this the account's key. With `replacing`, the id of its current one,
// that deletes everything encrypted with it. Returns the id of the key that the
// account has instead if another device was faster, and keeps nothing then.
export const registerKey = (key: string, replacing = ''): Promise<string | null> => inTurn(async () => {
  const owner = account(), id = await keyIdOf(key);
  const { keyId } = replacing ? await rpc.resetEncryption({ currentKeyId: replacing, keyId: id }, patience) : await rpc.setEncryptionKey({ keyId: id }, patience);
  if (keyId === id) await saveKey(owner, key);
  return followKey(owner, keyId) ? null : keyId;
});

// Replaces the account's key and keeps what is online, see rotation.ts for that.
// Returns the same as registerKey. If it fails, the key may have been changed
// all the same, so it is kept, and checkKey finds out.
export const changeKey = (key: string, signOutOthers: boolean): Promise<string | null> => inTurn(async () => {
  const owner = account(), id = await keyIdOf(key), now = await look(owner);
  const own = keyFor(owner);
  if (now.state !== 'ready' || !own) return now.state === 'enter' ? now.current : '';
  if (own.id !== id && !keepNextKey(owner, { key, id })) throw new NotStoredError();
  const { keyId } = await rpc.setEncryptionKey({ keyId: id, currentKeyId: own.id, signOutOthers }, patience);
  followKey(owner, keyId);
  return keyId === id ? null : keyId;
});
export class NotStoredError extends Error {}

// Keeps a key that the person has entered. Returns false if it is not the account's.
export const acceptKey = (key: string): Promise<boolean> => inTurn(async () => {
  const owner = account(), [id, { keyId }] = await Promise.all([keyIdOf(key), rpc.getEncryption(empty(), patience)]);
  if (id === keyId) await saveKey(owner, key);
  followKey(owner, keyId);
  return id === keyId;
});

export const explainKeyProblem = (error: unknown) => problemText[problemOf(error, { connected: navigator.onLine, signedIn: authState().status === 'signed-in' })];
