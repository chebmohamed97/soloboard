import { expect, test } from 'bun:test';
import { seal, unseal } from './document';
import { encryptAgain, type Online } from './encryptAgain';
import { createEncryptionKey, keyIdOf } from './encryptionKey';

const newKey = async () => { const key = createEncryptionKey(); return { key, id: await keyIdOf(key) }; };
const [old, current, foreign] = [await newKey(), await newKey(), await newKey()];
const own = { ...current, older: [old] };

type Stored = { document: Uint8Array; keyId: string };
// Documents by id, the synced copy under an empty one.
function serverWith(documents: Record<string, Stored>) {
  const replaced: string[] = [];
  const online: Online = {
    syncedCopy: async () => documents[''] ?? null,
    backups: async () => Object.entries(documents).filter(([id]) => id).map(([id, { keyId }]) => ({ id, keyId })),
    backup: async id => documents[id] ?? null,
    replace: async (id, previous, next) => { if (documents[id]?.keyId === previous) { documents[id] = next; replaced.push(id); } },
  };
  return { online, replaced };
}
const nothing = () => undefined;

test('everything with an older key gets the new one, the synced copy first', async () => {
  const documents = { b1: await seal('one', old), '': await seal('copy', old), b2: await seal('two', current), b3: await seal('three', old), b4: await seal('four', foreign) };
  const { online, replaced } = serverWith(documents), steps: string[] = [];
  expect(await encryptAgain(online, own, ({ done, total }) => steps.push(`${done}/${total}`))).toBe(0);
  expect(replaced).toEqual(['', 'b1', 'b3']);
  expect(steps).toEqual(['0/2', '1/2']);
  for (const [id, text] of [['', 'copy'], ['b1', 'one'], ['b2', 'two'], ['b3', 'three']]) expect(await unseal(documents[id as keyof typeof documents], current)).toBe(text);
  expect(documents.b4.keyId).toBe(foreign.id);
});

test('a damaged document stays, is counted, and does not hold up the others', async () => {
  const damaged = { ...await seal('one', old), document: new Uint8Array(40) };
  const documents = { '': damaged, b1: damaged, b2: await seal('two', old) };
  const { online } = serverWith(documents);
  expect(await encryptAgain(online, own, nothing)).toBe(2);
  expect(documents.b1).toBe(damaged);
  expect(await unseal(documents.b2, current)).toBe('two');
});

test('goes on where it stopped', async () => {
  const documents = { b1: await seal('one', old), b2: await seal('two', old) };
  const { online, replaced } = serverWith(documents);
  let calls = 0;
  const failing = { ...online, backup: async (id: string) => { if (++calls === 2) throw new Error('offline'); return online.backup(id); } };
  expect(await encryptAgain(failing, own, nothing).catch(error => error.message)).toBe('offline');
  expect(await encryptAgain(online, own, nothing)).toBe(0);
  expect(replaced).toEqual(['b1', 'b2']);
});

test('a backup that was deleted or replaced in the meantime is left alone', async () => {
  const newer = await seal('newer', current), documents: Record<string, Stored> = { b1: await seal('one', old), b2: await seal('two', old) };
  const { online, replaced } = serverWith(documents);
  const backup = async (id: string) => { if (id === 'b1') { delete documents.b1; return null; } const found = documents.b2; documents.b2 = newer; return found; };
  expect(await encryptAgain({ ...online, backup }, own, nothing)).toBe(0);
  expect(replaced).toEqual([]);
  expect(documents.b2).toBe(newer);
});
