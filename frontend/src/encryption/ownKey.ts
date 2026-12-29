// What a browser keeps of the encryption key of an account.
export type StoredKey = { key: string; id: string };
export type OwnKey = StoredKey & {
  // Keys from before a change, until nothing online is encrypted with them.
  older?: StoredKey[];
  // A new key that is about to replace this one. It is kept before the server is
  // asked, because the answer can get lost.
  next?: StoredKey;
};

// The key with this id, if it opens documents of the account.
export const knownKey = (own: OwnKey | undefined, id: string): StoredKey | undefined => own && [own, ...own.older ?? []].find(key => key.id === id);

// After the account got this key. The one it replaces still opens documents.
export function withCurrent(own: OwnKey | undefined, { key, id }: StoredKey): OwnKey {
  if (!own) return { key, id };
  if (own.id === id) return own;
  return { key, id, older: [{ key: own.key, id: own.id }, ...own.older ?? []].filter(old => old.id !== id) };
}

// After nothing online is encrypted with the older keys of `done` any more.
export function withoutOlder(own: OwnKey, done: OwnKey): OwnKey {
  // The key was changed again, and the one from then may be needed.
  if (own.id !== done.id) return own;
  const { older = [], ...rest } = own, left = older.filter(key => !done.older?.some(old => old.id === key.id));
  return left.length ? { ...rest, older: left } : rest;
}
