import { useSyncExternalStore } from 'react';
import type { AgentAccess } from '../agents/secret';
import type { SyncNotices } from '../sync/engine';

// Settings of this browser. They are not part of backups.
export type DeviceSettings = {
  lastExportAt?: string;
  lastImportAt?: string;
  // The reminder to export a backup, see backup/reminder.ts.
  reminderDismissedAt?: string;
  reminderShownAt?: string;
  // The account that this browser's tasks belong to, see account.ts.
  account?: string;
  // A backup was imported because the tasks here were damaged, and when it was exported. The next time
  // sync is turned on, it replaces the synced tasks. Until sync is on.
  recoveredFrom?: string;
  // Sync was turned off here because this browser had no encryption key, see setUpKey.ts.
  setUpKey?: 'sync';
  // What sync has to tell the person of this account, until it is dismissed.
  notices?: SyncNotices & { account: string };
  // What agents may use, see agents/access.ts, and when one last did.
  agents?: AgentAccess;
  agentsUsedAt?: string;
};

const deviceKey = 'soloboard-device';
const listeners = new Set<() => void>();

function read(): DeviceSettings {
  try {
    const value = JSON.parse(localStorage.getItem(deviceKey) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
let settings = read();
// The latest change could not be stored, so what is stored is out of date.
let unsaved = false;
const set = (next: DeviceSettings) => { settings = next; listeners.forEach(listener => listener()); };

export const deviceSettings = () => settings;
// A function gets the settings as they are now, also if another tab has just changed them.
export function updateDevice(change: Partial<DeviceSettings> | ((current: DeviceSettings) => Partial<DeviceSettings>)) {
  const current = unsaved ? settings : read();
  const next = { ...current, ...(typeof change === 'function' ? change(current) : change) };
  // If it cannot be stored, it still applies until the page is closed.
  try { localStorage.setItem(deviceKey, JSON.stringify(next)); unsaved = false; } catch { unsaved = true; }
  set(next);
}
export function forgetDevice() {
  try { localStorage.removeItem(deviceKey); } catch { /* nothing was stored */ }
  unsaved = false;
  set({});
}
export const subscribeDevice = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useDevice = () => useSyncExternalStore(subscribeDevice, deviceSettings);

window.addEventListener('storage', event => { if (event.key === deviceKey || event.key === null) { unsaved = false; set(read()); } });
