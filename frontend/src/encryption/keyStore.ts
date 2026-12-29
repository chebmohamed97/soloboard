import { useSyncExternalStore } from 'react';
import { useAuth } from '../account/auth';
import { useDevice } from '../store/device';
import { knownKey, withCurrent, withoutOlder, type OwnKey, type StoredKey } from './ownKey';
import { forgetProjectKeys } from './projectKeys';
import { keyIdOf } from './encryptionKey';

// The encryption keys this browser knows, by account. They lie next to the tasks,
// which are not encrypted here either.
type Keys = Record<string, OwnKey>;

const storageKey = 'soloboard-key';
const listeners = new Set<() => void>();

function read(): Keys {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
let keys = read();
// The latest change could not be stored, so what is stored is out of date.
let unsaved = false;
const set = (next: Keys) => { keys = next; listeners.forEach(listener => listener()); };

export const keyFor = (account = ''): OwnKey | undefined => Object.hasOwn(keys, account) ? keys[account] : undefined;
function write(account: string, change: (own: OwnKey | undefined) => OwnKey | undefined) {
  const stored = unsaved ? keys : read(), own = change(stored[account]);
  if (!own) return;
  const next = { ...stored, [account]: own };
  // If it cannot be stored, it still applies until the page is closed.
  try { localStorage.setItem(storageKey, JSON.stringify(next)); unsaved = false; } catch { unsaved = true; }
  set(next);
}
const makeCurrent = (account: string, key: StoredKey) => write(account, own => withCurrent(own, key));
export const saveKey = async (account: string, key: string) => makeCurrent(account, { key, id: await keyIdOf(key) });
// The account's key according to the server, when it was last asked.
let latest = { account: '', id: '' };
const isReplaced = (account: string) => { const own = keyFor(account); return !!own && latest.account === account && latest.id !== own.id; };
// Goes by what the server says. Returns false if this browser does not have that key.
export function followKey(account: string, id: string): boolean {
  latest = { account, id };
  const own = keyFor(account), known = own?.next?.id === id ? own.next : knownKey(own, id);
  if (known) makeCurrent(account, known);
  listeners.forEach(listener => listener());
  return !!known;
}
// Returns false if it could not be stored.
export function keepNextKey(account: string, next: StoredKey): boolean {
  write(account, own => own && { ...own, next });
  return !unsaved;
}
// Nothing online is encrypted with the older keys in `done` any more.
export const dropOlderKeys = (account: string, done: OwnKey) => write(account, own => own && withoutOlder(own, done));
export function forgetKey(account: string) {
  const { [account]: _, ...others } = unsaved ? keys : read();
  try { localStorage.setItem(storageKey, JSON.stringify(others)); unsaved = false; } catch { unsaved = true; }
  set(others);
  forgetProjectKeys(account);
}
// All of them, with the keys of shared projects.
export function forgetKeys() {
  forgetProjectKeys();
  try { localStorage.removeItem(storageKey); } catch { /* nothing was stored */ }
  unsaved = false;
  set({});
}

export const subscribeKeys = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
// The key of whoever is signed in, or else of the account that the tasks here belong to.
export function useOwnKey() {
  const { status, userId } = useAuth(), { account } = useDevice();
  return useSyncExternalStore(subscribeKeys, () => keyFor(status === 'signed-in' ? userId : account));
}

// Whether another device has changed the key, and this browser does not have the new one yet.
export function useKeyReplaced() {
  const { status, userId } = useAuth();
  return useSyncExternalStore(subscribeKeys, () => status === 'signed-in' && isReplaced(userId));
}

window.addEventListener('storage', event => { if (event.key === storageKey || event.key === null) { unsaved = false; set(read()); } });
