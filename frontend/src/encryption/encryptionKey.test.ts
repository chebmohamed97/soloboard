import { expect, test } from 'bun:test';
import { createEncryptionKey, findEncryptionKey, keyIdOf, readEncryptionKey, encryptionKeyFile } from './encryptionKey';

const characters = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

test('a key is written in seven groups of four, and every one is different', () => {
  const keys = Array.from({ length: 200 }, createEncryptionKey);
  for (const key of keys) {
    expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){6}$/);
    expect(readEncryptionKey(key)).toBe(key);
  }
  expect(new Set(keys).size).toBe(200);
});

test('typing it differently gives the same key', () => {
  for (let i = 0; i < 50; i++) {
    const key = createEncryptionKey();
    expect(readEncryptionKey(` ${key.toLowerCase().replaceAll('-', ' ')}\n`)).toBe(key);
    expect(readEncryptionKey(key.replaceAll('-', '–'))).toBe(key);
    expect(readEncryptionKey(key.replaceAll('1', 'l').replaceAll('0', 'o'))).toBe(key);
    expect(readEncryptionKey(key.replaceAll('1', 'I'))).toBe(key);
  }
});

test('every wrong character and every two swapped neighbours are noticed', () => {
  for (let round = 0; round < 5; round++) {
    const key = createEncryptionKey(), plain = key.replaceAll('-', '');
    for (let i = 0; i < plain.length; i++) {
      for (const other of characters) if (other !== plain[i]) expect(readEncryptionKey(plain.slice(0, i) + other + plain.slice(i + 1))).toBeNull();
      if (i && plain[i] !== plain[i - 1]) expect(readEncryptionKey(plain.slice(0, i - 1) + plain[i] + plain[i - 1] + plain.slice(i + 1))).toBeNull();
    }
    expect(readEncryptionKey(plain.slice(1))).toBeNull();
    expect(readEncryptionKey(`${plain}0`)).toBeNull();
  }
  expect(readEncryptionKey('')).toBeNull();
  expect(readEncryptionKey('not a key')).toBeNull();
});

test('the saved file can be opened again', () => {
  const key = createEncryptionKey();
  expect(findEncryptionKey(encryptionKeyFile(key))).toBe(key);
  expect(findEncryptionKey(encryptionKeyFile(key).replaceAll('\n', '\r\n'))).toBe(key);
  expect(findEncryptionKey('something else')).toBeNull();
});

test('the id of a key stays the same from version to version', async () => {
  // The bytes 0 to 15, worked out with another implementation. Browsers and the server have stored it. If this fails, nobody can open their tasks.
  expect(readEncryptionKey('0004-1061-050R-3GG2-8A1C-60T3-GF5E')).toBe('0004-1061-050R-3GG2-8A1C-60T3-GF5E');
  expect(await keyIdOf('0004-1061-050R-3GG2-8A1C-60T3-GF5E')).toBe('2d135b4882da7b72');
});
