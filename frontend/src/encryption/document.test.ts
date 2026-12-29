import { expect, test } from 'bun:test';
import { DamagedError, gzip } from '../backup/gzip';
import { KeyNeededError, reseal, seal, unseal } from './document';
import { createEncryptionKey, keyIdOf } from './encryptionKey';

const newKey = async () => { const key = createEncryptionKey(); return { key, id: await keyIdOf(key) }; };
const text = JSON.stringify({ title: 'Call the dentist', more: 'ü'.repeat(1000) });
const errorOf = (work: Promise<unknown>) => work.then(() => null, error => error.constructor);

test('a document opens with its key only', async () => {
  const own = await newKey(), other = await newKey();
  const sealed = await seal(text, own);
  expect(sealed.keyId).toBe(own.id);
  expect(new TextDecoder().decode(sealed.document.subarray(0, 4))).toBe('SBE1');
  expect(await unseal(sealed, own)).toBe(text);
  expect(await errorOf(unseal(sealed, other))).toBe(KeyNeededError);
  expect(await errorOf(unseal(sealed, undefined))).toBe(KeyNeededError);
  expect(await errorOf(seal(text, undefined))).toBe(KeyNeededError);
  // The right name does not help without the right key.
  expect(await errorOf(unseal(sealed, { ...other, id: own.id }))).toBe(DamagedError);
});

test('encrypting the same tasks twice gives nothing in common', async () => {
  const own = await newKey(), [a, b] = [await seal(text, own), await seal(text, own)];
  expect(a.document.subarray(4, 16)).not.toEqual(b.document.subarray(4, 16));
  expect(a.document.subarray(16)).not.toEqual(b.document.subarray(16));
  expect(a.document.length).toBe((await gzip(text)).length + 32);
});

test('a changed, shortened or unencrypted document is refused', async () => {
  const own = await newKey(), { document, keyId } = await seal(text, own);
  const open = (bytes: Uint8Array) => errorOf(unseal({ document: bytes, keyId }, own));
  for (const i of [0, 3, 4, 15, 16, document.length - 1]) expect(await open(document.map((byte, j) => j === i ? byte ^ 1 : byte))).toBe(DamagedError);
  for (const length of [0, 4, 31, document.length - 1]) expect(await open(document.slice(0, length))).toBe(DamagedError);
  expect(await open(await gzip(text))).toBe(DamagedError);
  expect(await open(new TextEncoder().encode(text))).toBe(DamagedError);
});

test('after the key was changed, older documents open and get the new key without growing', async () => {
  const old = await newKey(), own = { ...await newKey(), older: [old] };
  const sealed = await seal(text, old), next = await reseal(sealed, own);
  expect(await unseal(sealed, own)).toBe(text);
  expect(next.keyId).toBe(own.id);
  expect(next.document.length).toBe(sealed.document.length);
  expect(await unseal(next, { key: own.key, id: own.id })).toBe(text);
  expect((await seal(text, own)).keyId).toBe(own.id);
  // Neither a key that is only about to be used, nor a wrong one.
  expect(await errorOf(unseal(sealed, { ...await newKey(), next: old }))).toBe(KeyNeededError);
  expect(await errorOf(reseal({ ...sealed, document: sealed.document.slice(0, -1) }, own))).toBe(DamagedError);
});
