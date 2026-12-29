import { useSyncExternalStore } from 'react';
import type { LocalState } from '../store/local';
import type { SyncStatus } from '../sync';

// announce is what a screen reader says when it changes. It leaves out the
// states that come and go with every edit. With a signal, the row shows that in
// place of the text. unchecked: nothing was heard from the server for a while.
export type SyncSignal = 'synced' | 'uploading' | 'unchecked';
export type SaveStatus = { text: string; announce: string; tone: 'ok' | 'problem'; signal?: SyncSignal };

const minute = 60 * 1000, hour = 60 * minute, day = 24 * hour;
export function timeAgo(iso: string, now = Date.now()) {
  const passed = now - Date.parse(iso);
  if (passed < minute) return 'just now';
  if (passed < hour) return `${Math.floor(passed / minute)} min ago`;
  if (passed < day) { const hours = Math.floor(passed / hour); return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`; }
  const days = Math.floor(passed / day);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

// The status row in the sidebar, most pressing state first.
export function saveStatus({ mode, failure, online, sync, setUpKey, now = Date.now() }: Pick<LocalState, 'mode' | 'failure'> & { online: boolean; sync?: SyncStatus; setUpKey?: string; now?: number }): SaveStatus {
  const problem = (text: string): SaveStatus => ({ text, announce: text, tone: 'problem' });
  if (failure || mode === 'memory') return problem('Not saved');
  if (mode !== 'stored' || setUpKey) return problem('Needs attention');
  const syncs = !!sync && sync.phase !== 'off';
  // Being signed out is no problem, however it came about. The row says that sync is paused.
  const isSignedOut = sync?.paused?.reason === 'signed-out';
  if (syncs && !isSignedOut && (sync.phase === 'paused' || (sync.waitingSince && now - Date.parse(sync.waitingSince) >= day))) return problem('Needs attention');
  if (!online || sync?.phase === 'offline') return { text: 'Offline, saved here', announce: 'Offline, saved here', tone: 'ok' };
  const saved = { announce: 'Saved in this browser', tone: 'ok' } as const;
  if (!syncs || isSignedOut) return { ...saved, text: 'Saved in this browser' };
  if (sync.waiting && sync.waitingSince && now - Date.parse(sync.waitingSince) < minute) return { ...saved, text: 'Uploading changes', signal: 'uploading' };
  if (sync.waiting || !sync.lastSyncedAt) return { ...saved, text: 'Saved here, waiting to upload' };
  if (now - Date.parse(sync.lastSyncedAt) >= 2 * minute) return { ...saved, text: 'Not checked for changes recently', signal: 'unchecked' };
  return { ...saved, text: 'Synced', signal: 'synced' };
}

const subscribe = (listener: () => void) => {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => { window.removeEventListener('online', listener); window.removeEventListener('offline', listener); };
};
export const useConnected = () => useSyncExternalStore(subscribe, () => navigator.onLine);
