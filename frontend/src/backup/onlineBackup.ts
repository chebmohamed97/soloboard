import { useEffect, useState } from 'react';
import { authState } from '../account/auth';
import { BackupError, parseBackup } from './backup';
import { problemOf, problemText } from './backupProblem';
import type { BackupInfo } from '../gen/soloboard/v1/soloboard_pb';
import { KeyNeededError, unseal } from '../encryption/document';
import { keyFor } from '../encryption/keyStore';
import { knownKey } from '../encryption/ownKey';
import { DamagedError } from './gzip';
import { empty, rpc } from '../store/remote';

// The backups in the account. The server makes them itself, one a day, from
// what sync uploads.

export type { BackupInfo };

const patience = { timeoutMs: 60000 };

const codeOf = (error: unknown) => problemOf(error, { connected: navigator.onLine, signedIn: authState().status === 'signed-in' });
export const explainProblem = (error: unknown) => error instanceof BackupError ? error.message : problemText[codeOf(error)];

export const listBackups = async () => (await rpc.listBackups(empty(), patience)).backups;

// Treats what the server returns like a file from a stranger.
export async function openBackup(info: BackupInfo) {
  const own = keyFor(authState().userId);
  if (!own) throw new KeyNeededError();
  // The list can be from before the backup was encrypted with a new key.
  const { document, info: { keyId } = info } = await rpc.getBackup({ backupId: info.id }, patience);
  if (!knownKey(own, keyId)) throw new BackupError('This backup still uses your previous encryption key. Open SoloBoard on the device where you changed the key, so that it can finish.');
  let content: unknown;
  try { content = JSON.parse(await unseal({ document, keyId }, own)); }
  catch (error) { if (error instanceof DamagedError || error instanceof SyntaxError) throw new BackupError('This backup is damaged and cannot be used.'); throw error; }
  return parseBackup(content);
}

export async function deleteBackup(info: BackupInfo) {
  try { await rpc.deleteBackup({ backupId: info.id }, patience); }
  // Already deleted from another device, which is what was asked for.
  catch (error) { if (codeOf(error) !== 'gone') throw error; }
}
export const deleteAllBackups = async () => { await rpc.deleteAllBackups(empty(), patience); };

export function useNow(interval = 20000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), interval); return () => clearInterval(timer); }, [interval]);
  return now;
}
