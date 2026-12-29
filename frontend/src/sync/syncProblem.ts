import { problemText } from '../backup/backupProblem';
import { SyncError, type SyncErrorCode } from '.';
import { StoreError } from '../store/local';

// Reasons in plain words with what to do, written to follow what did not work.
const texts: Record<SyncErrorCode, string> = {
  'does-not-fit': 'The synced tasks do not fit in this browser. Delete finished tasks here or on another device to make room.',
  storage: 'This browser refuses to store the synced tasks. Check that it allows this site to keep data.',
  limit: 'Together, the tasks from your devices are over a limit, for example 1,000 tasks in one project. Delete tasks you no longer need.',
  newer: 'Another device uses a newer version of SoloBoard. Reload this page to update.',
  invalid: 'The synced tasks are damaged and cannot be read. Export a backup file here, use Delete online data, which also deletes your online backups, then turn sync and backup on again.',
  'too-large': 'Your tasks take up more than 4 MB compressed, which is the most that can be synced. Delete tasks you no longer need.',
  refused: 'The server did not accept the tasks from this device. Reload this page, and try again later.',
  'key-needed': 'Your encryption key was changed on another device. Enter the new one under Encryption key. Your tasks stay.',
  'signed-out': problemText['signed-out'],
  'other-account': 'The tasks in this browser are synced with another account.',
  offline: 'The server cannot be reached right now.',
  busy: 'The server is busy. Try again in a minute.',
  ended: 'The synced copy was deleted on another device. Your tasks are still in this browser.',
  off: 'Sync is off.',
  stopped: 'Your sign-in changed. Try again.',
  failed: 'Something went wrong. Try again.',
  'already-on': 'Sync is already on.',
  exists: 'Another device just turned sync on. Try again.',
  missing: 'The synced copy was deleted. Try again.',
  'not-empty': 'Tasks were added in this browser in the meantime. Try again.',
};
export const syncProblemText = (code: SyncErrorCode, message = '') => code === 'refused' && message.includes('clock') ? 'The date on this device is wrong. Correct it, then try again.' : texts[code];
export const explainSync = (error: unknown) => error instanceof SyncError ? syncProblemText(error.code, error.message) : error instanceof StoreError ? error.message : texts.failed;
