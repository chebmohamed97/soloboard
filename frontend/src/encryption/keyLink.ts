import { useSyncExternalStore } from 'react';
import { readEncryptionKey } from './encryptionKey';

// The link in the QR code for another device: https://<site>/#key=<encryption key>.
// The part after # is never sent to a server.
export const keyLink = (key: string) => `${window.location.origin}/#key=${key}`;

// null: there was no link. '': its key is incomplete.
export function keyInLink(address: string): string | null {
  const { hash } = new URL(address);
  return hash.startsWith('#key=') ? readEncryptionKey(hash.slice('#key='.length)) ?? '' : null;
}

let opened: string | null = null;
const listeners = new Set<() => void>();
const set = (next: string | null) => { opened = next; listeners.forEach(listener => listener()); };

// Takes the key out of the address. This has to happen before anything reads
// the address, above all the sign-in, which tells the server where to return to.
function read() {
  const key = keyInLink(window.location.href);
  if (key === null) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  set(key);
}
export function readKeyLink() {
  read();
  // The link was opened in a tab that shows SoloBoard already.
  window.addEventListener('hashchange', read);
}
export const dropKeyLink = () => set(null);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useOpenedKey = () => useSyncExternalStore(subscribe, () => opened);
