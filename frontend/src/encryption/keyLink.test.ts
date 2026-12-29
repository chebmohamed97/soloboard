import { expect, test } from 'bun:test';
import { encode } from 'uqr';
import { createEncryptionKey } from './encryptionKey';

(globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, location: { origin: 'https://example.test' } };
const { keyInLink } = await import('./keyLink');

test('a key is taken from its link only', () => {
  const key = createEncryptionKey();
  expect(keyInLink(`https://example.test/#key=${key}`)).toBe(key);
  expect(keyInLink(`https://example.test/data?view=list#key=${key.toLowerCase()}`)).toBe(key);
  expect(keyInLink(`https://example.test/#key=${key.slice(0, -1)}`)).toBe('');
  expect(keyInLink('https://example.test/#key=%E0')).toBe('');
  expect(keyInLink('https://example.test/')).toBeNull();
  expect(keyInLink(`https://example.test/?key=${key}`)).toBeNull();
  expect(keyInLink('https://example.test/#state=abc&code=def')).toBeNull();
});

test('the code stays small enough to scan from a screen', () => {
  expect(encode(`https://soloboard.example.test/#key=${createEncryptionKey()}`, { ecc: 'M', border: 0 }).size).toBeLessThanOrEqual(37);
});
