import { useSyncExternalStore } from 'react';
import { authState, subscribeAuth } from '../account/auth';
import { checkKey } from '../encryption/accountKey';
import { seal, unseal } from '../encryption/document';
import { keyFor, subscribeKeys } from '../encryption/keyStore';
import { knownKey } from '../encryption/ownKey';
import { turnOffWithoutKey } from '../encryption/setUpKey';
import { deviceSettings, updateDevice } from '../store/device';
import { local } from '../store';
import { rpc } from '../store/remote';
import { browserEnvironment, createSyncEngine, SyncError, type SyncEngine, type SyncNotices, type SyncStatus } from '.';
import { createSyncTransport } from './syncRemote';

// Runs the sync engine of whoever is signed in.

let engine: SyncEngine | null = null;
let person = '';
let environment: ReturnType<typeof browserEnvironment> | undefined;
let leave = () => {};

const nothing = { waiting: false, ended: false, clashes: [] };
// Without an engine, the data here can still say that it is synced.
function compute(): SyncStatus {
  if (engine) return engine.status();
  const { mode, data: { sync } } = local.snapshot();
  if (mode !== 'stored' || !sync) return { phase: 'off', ...nothing };
  const waiting = Object.keys(sync.changed).length > 0;
  const base = { ...nothing, waiting, waitingSince: waiting ? sync.waitingSince : undefined, lastSyncedAt: sync.syncedAt };
  const { status } = authState();
  if (status === 'signed-out') return { phase: 'paused', ...base, paused: { reason: 'signed-out', message: '' } };
  return { phase: !navigator.onLine ? 'offline' : status === 'unavailable' ? 'retrying' : 'syncing', ...base };
}

let status = compute();
const listeners = new Set<() => void>();
const publish = () => {
  const next = compute();
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  const needsKey = next.paused?.reason === 'key-needed' && status.paused?.reason !== 'key-needed';
  status = next;
  // Finds out whether the key was changed, or this browser only missed the answer.
  if (needsKey) void checkKey().catch(() => undefined);
  listeners.forEach(listener => listener());
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const syncStatus = () => status;
export const useSyncStatus = () => useSyncExternalStore(subscribe, syncStatus);

const noticesOf = (account: string) => ({
  load: () => {
    const { notices } = deviceSettings();
    if (!notices) return undefined;
    if (notices.account === account && Array.isArray(notices.clashes)) return { ended: notices.ended === true, clashes: notices.clashes };
    updateDevice({ notices: undefined });
    return undefined;
  },
  save: ({ ended, clashes }: SyncNotices) => {
    if (ended || clashes.length) updateDevice({ notices: { account, ended, clashes } });
    else if (deviceSettings().notices) updateDevice({ notices: undefined });
  },
});

function follow() {
  const { status: auth, userId } = authState();
  const next = auth === 'signed-in' ? userId : '';
  if (next !== person) {
    leave();
    engine?.stop();
    person = next;
    keyId = next ? keyFor(next)?.id : undefined;
    engine = next ? createSyncEngine({ ...environment!, account: next, store: local, notices: noticesOf(next), transport: createSyncTransport(rpc), pack: text => seal(text, keyFor(next)), unpack: sealed => unseal(sealed, keyFor(next)), knowsKey: id => !!knownKey(keyFor(next), id) }) : null;
    leave = engine?.subscribe(publish) ?? (() => {});
    engine?.start();
  }
  publish();
}

// Goes on once this browser has the new key.
let keyId: string | undefined;
function onKey() {
  const next = person ? keyFor(person)?.id : undefined;
  if (next === keyId) return;
  keyId = next;
  if (next && status.paused?.reason === 'key-needed') void engine?.syncNow().catch(() => undefined);
}

export function startSync() {
  environment = browserEnvironment();
  local.subscribe(publish);
  subscribeKeys(onKey);
  window.addEventListener('online', publish);
  window.addEventListener('offline', publish);
  void turnOffWithoutKey().finally(() => { subscribeAuth(follow); follow(); });
}

// The engine of whoever is signed in. Throws a SyncError if nobody is.
export function syncEngine(): SyncEngine {
  if (!engine) throw new SyncError('signed-out');
  return engine;
}

// For after everything was removed from this browser.
export const forgetNotices = () => engine?.forgetNotices();

// Resolves once everything changed before the call is on the server. Resolves
// at once if sync is off, and rejects if something cannot be uploaded.
export async function flushSync(): Promise<void> {
  if (local.snapshot().data.sync) await syncEngine().flush();
}
