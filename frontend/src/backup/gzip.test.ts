import { describe, expect, test } from 'bun:test';
import { gunzip, gzip, DamagedError } from './gzip';

const failure = (promise: Promise<unknown>) => promise.then(() => 'none', error => error instanceof DamagedError ? error.message : String(error));

describe('gzip', () => {
  test('returns the same text, also beyond Latin-1 and empty', async () => {
    for (const text of ['', 'Buy milk', 'Müll 🗑️ 日本語'.repeat(5000)]) expect(await gunzip(await gzip(text))).toBe(text);
  });
  test('stops unpacking at the limit', async () => {
    const bomb = await gzip('0'.repeat(5_000_000));
    expect(bomb.length < 50_000).toBe(true);
    expect(await failure(gunzip(bomb, 1_000_000))).toMatch(/too large/);
    expect((await gunzip(bomb, 5_000_000)).length).toBe(5_000_000);
  });
  test('refuses damaged data', async () => {
    const bytes = await gzip('Something to save'.repeat(20));
    expect(await failure(gunzip(bytes.slice(0, 20)))).toMatch(/damaged/);
    expect(await failure(gunzip(new Uint8Array([1, 2, 3])))).toMatch(/damaged/);
  });
});
