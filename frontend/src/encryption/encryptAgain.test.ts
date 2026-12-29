import { expect, test } from 'bun:test';
import { seal, unseal } from './document';
import { encryptAgain, type Online } from './encryptAgain';
import { createEncryptionKey, keyIdOf } from './encryptionKey';

const newKey = async () => { const key = createEncryptionKey(); return { key, id: await keyIdOf(key) }; };
const [old, current, foreign] = [await newKey(), await newKey(), await newKey()];
const own = { ...current, older: [old] };

type Stored = { document: Uint8Array; keyId: string };
function serverWith(copy: Stored | null) {
  const server = { copy, replaced: 0 };
  const online: Online = {
    syncedCopy: async () => server.copy,
    replace: async (previous, next) => { if (server.copy?.keyId === previous) { server.copy = next; server.replaced++; } },
  };
  return { server, online };
}

test('a synced copy with an older key gets the new one', async () => {
  const { server, online } = serverWith(await seal('copy', old));
  expect(await encryptAgain(online, own)).toBe(true);
  expect(await unseal(server.copy!, current)).toBe('copy');
});

test('nothing is replaced without a copy, or if it has the new key or an unknown one', async () => {
  for (const copy of [null, await seal('copy', current), await seal('copy', foreign)]) {
    const { server, online } = serverWith(copy);
    expect(await encryptAgain(online, own)).toBe(true);
    expect([server.copy, server.replaced]).toEqual([copy, 0]);
  }
});

test('a damaged copy stays as it is', async () => {
  const damaged = { ...await seal('copy', old), document: new Uint8Array(40) };
  const { server, online } = serverWith(damaged);
  expect(await encryptAgain(online, own)).toBe(false);
  expect(server.copy).toBe(damaged);
});
