import { useSyncExternalStore } from 'react';
import { Code, ConnectError } from '@connectrpc/connect';
import { authState, subscribeAuth } from '../account/auth';
import { SyncedCopyState } from '../gen/soloboard/v1/soloboard_pb';
import { exhaustedReason, isWrongKey } from '../store/exhausted';
import { empty, rpc } from '../store/remote';
import { checkKey } from './accountKey';
import { encryptAgain, type Online, type Report } from './encryptAgain';
import { dropOlderKeys, keyFor, subscribeKeys } from './keyStore';
import { knownKey, type OwnKey } from './ownKey';
import { openCopy, sealCopy } from './projectKey';

// After the key was changed, encrypts what is online with the new one. Every
// device that has both keys does this, and goes on where it stopped.

const patience = { timeoutMs: 60000 };
const limitedWait = 5000, retryAfter = 60000;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// The server accepts about one upload a second, and an account can have many backups.
async function patiently<T>(request: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await request(); }
    catch (error) { if (!(error instanceof ConnectError && exhaustedReason(error) === 'RATE_LIMITED')) throw error; }
    await sleep(limitedWait);
  }
}
const server: Online = {
  syncedCopy: async () => {
    if (!(await patiently(() => rpc.getEncryption(empty(), patience))).syncedCopyOutdated) return null;
    const copy = await patiently(() => rpc.getSyncedCopy({ copyId: '', knownRevision: 0n }, patience));
    return copy.state === SyncedCopyState.CURRENT ? copy : null;
  },
  backups: async () => (await patiently(() => rpc.listBackups(empty(), patience))).backups,
  backup: async backupId => {
    try { const { document, info } = await patiently(() => rpc.getBackup({ backupId }, patience)); return { document, keyId: info?.keyId ?? '' }; }
    catch (error) { if (error instanceof ConnectError && error.code === Code.NotFound) return null; throw error; }
  },
  replace: async (backupId, previousKeyId, { document, keyId }) => { await patiently(() => rpc.replaceDocument({ backupId, previousKeyId, keyId, document }, patience)); },
};

// The copies of the keys of shared projects.
async function renewCopies(own: OwnKey) {
  const { projects } = await patiently(() => rpc.listProjects(empty(), patience));
  for (const { id: projectId, keyId, ownKeyId, ownSealedKey } of projects) {
    const old = ownKeyId !== own.id && knownKey(own, ownKeyId), key = old && await openCopy(ownSealedKey, keyId, old.key);
    if (!key) continue;
    const sealedKey = await sealCopy(key, own.key);
    try { await patiently(() => rpc.saveProjectKey({ projectId, accountKeyId: own.id, sealedKey }, patience)); }
    catch (error) { if (!(error instanceof ConnectError && error.code === Code.NotFound)) throw error; }
  }
}

// waiting: it stopped, and goes on by itself later.
export type KeyChange = { state: 'idle' | 'running' | 'waiting' } & Report;
const idle: KeyChange = { state: 'idle', done: 0, total: 0, damaged: 0 };
let progress = idle;
const listeners = new Set<() => void>();
const show = (next: KeyChange) => { progress = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useKeyChange = () => useSyncExternalStore(subscribe, () => progress);

const person = () => { const { status, userId } = authState(); return status === 'signed-in' ? userId : ''; };

async function finish(owner: string) {
  // Another tab may have finished it while this one waited.
  if (person() !== owner || !(keyFor(owner)?.next || keyFor(owner)?.older)) return;
  const { state } = await checkKey();
  const own = keyFor(owner);
  // Without the account's key there is nothing to do here until it is entered.
  if (state !== 'ready' || !own?.older) { show(idle); return; }
  show({ ...idle, state: 'running' });
  await renewCopies(own);
  const damaged = await encryptAgain(server, own, report => show({ state: 'running', ...report }));
  dropOlderKeys(owner, own);
  show({ ...idle, damaged });
}

let running = false, retry: ReturnType<typeof setTimeout> | undefined;
async function go() {
  const owner = person(), own = keyFor(owner);
  if (running || !navigator.onLine || !(own?.next || own?.older)) return;
  running = true;
  clearTimeout(retry);
  let wait = 0;
  try { await (navigator.locks ? navigator.locks.request('soloboard-key-change', () => finish(owner)) : finish(owner)); }
  catch (error) {
    show({ ...progress, state: keyFor(owner)?.older ? 'waiting' : 'idle' });
    // Changed once more in the meantime, so it starts again with the newest key.
    wait = error instanceof ConnectError && isWrongKey(error) ? limitedWait : retryAfter;
  }
  running = false;
  if (wait) retry = setTimeout(() => void go(), wait);
  else if (person() === owner && keyFor(owner)?.older && keyFor(owner)?.id !== own?.id) void go();
}

export function startKeyChanges() {
  const start = () => void go();
  // Only a new key is a reason to start, and not every answer about it.
  let known: string | undefined;
  subscribeKeys(() => { const id = keyFor(person())?.id; if (id !== known) { known = id; start(); } });
  subscribeAuth(() => { known = keyFor(person())?.id; if (!person()) show(idle); start(); });
  window.addEventListener('online', start);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
}
