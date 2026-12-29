import { DamagedError } from '../backup/gzip';
import { reseal, type Sealed } from './document';
import { knownKey, type OwnKey } from './ownKey';

export type Online = {
  // null if there is none, or it has the new key already.
  syncedCopy: () => Promise<{ document: Uint8Array; keyId: string } | null>;
  // Does nothing if the synced copy no longer has the previous key.
  replace: (previousKeyId: string, next: Sealed) => Promise<void>;
};

// Returns false if the synced copy is damaged. It stays as it is then.
export async function encryptAgain(online: Online, own: OwnKey): Promise<boolean> {
  const stored = await online.syncedCopy();
  if (!stored || stored.keyId === own.id || !knownKey(own, stored.keyId)) return true;
  let next: Sealed;
  try { next = await reseal(stored, own); }
  catch (error) { if (error instanceof DamagedError) return false; throw error; }
  await online.replace(stored.keyId, next);
  return true;
}
