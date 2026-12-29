import { DamagedError } from '../backup/gzip';
import { reseal, type Sealed } from './document';
import { knownKey, type OwnKey } from './ownKey';

type Stored = { document: Uint8Array; keyId: string };
export type Online = {
  // null if there is none, or it has the new key already.
  syncedCopy: () => Promise<Stored | null>;
  backups: () => Promise<{ id: string; keyId: string }[]>;
  // null if it was deleted in the meantime.
  backup: (id: string) => Promise<Stored | null>;
  // Does nothing if the document no longer has the previous key. An empty id means the synced copy.
  replace: (backupId: string, previousKeyId: string, next: Sealed) => Promise<void>;
};
export type Report = { done: number; total: number; damaged: number };

// Returns how many documents are damaged. They stay as they are.
export async function encryptAgain(online: Online, own: OwnKey, report: (progress: Report) => void): Promise<number> {
  const isOld = (keyId: string) => keyId !== own.id && !!knownKey(own, keyId);
  let done = 0, damaged = 0;
  const replace = async (id: string, stored: Stored | null) => {
    if (!stored || !isOld(stored.keyId)) return;
    let next: Sealed;
    try { next = await reseal(stored, own); }
    catch (error) { if (!(error instanceof DamagedError)) throw error; damaged++; return; }
    await online.replace(id, stored.keyId, next);
  };
  // First, because the other devices wait for it.
  await replace('', await online.syncedCopy());
  const old = (await online.backups()).filter(({ keyId }) => isOld(keyId));
  for (const { id } of old) {
    report({ done: done++, total: old.length, damaged });
    await replace(id, await online.backup(id));
  }
  return damaged;
}
