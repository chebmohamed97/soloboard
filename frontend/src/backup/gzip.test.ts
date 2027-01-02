import { describe, expect, test } from 'bun:test';
import { gunzip, gzip, unpackSmall, DamagedError } from './gzip';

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

// Small documents are unpacked without a stream, which has to make no difference.
describe('unpacking without a stream', () => {
  const byStream = (bytes: Uint8Array<ArrayBuffer>) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    .then(unpacked => new TextDecoder('utf-8', { fatal: true }).decode(unpacked), () => undefined).catch(() => undefined);
  const joined = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap(part => [...part]));
  const pack = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  // The same every time, so that a failure can be repeated.
  let seed = 1;
  const random = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
  const letters = [...'etaoin shrdlu,"üß日🗑'];
  const text = (length: number) => Array.from({ length }, () => letters[Math.min(random(letters.length), random(letters.length))]).join('');
  const stating = (bytes: Uint8Array, size: number) => { const copy = new Uint8Array(bytes); new DataView(copy.buffer).setUint32(copy.length - 4, size, true); return copy; };

  test('opens every small document', async () => {
    for (const length of [0, 1, 2, 10, 100, 500, 3000, 10_000]) for (let i = 0; i < 10; i++) {
      const document = text(length), bytes = await gzip(document);
      expect(unpackSmall(bytes, 1_000_000)).toBe(document);
      // Also as a part of a larger buffer.
      expect(unpackSmall(joined(new Uint8Array(3), bytes, new Uint8Array(3)).subarray(3, 3 + bytes.length), 1_000_000)).toBe(document);
    }
  });
  test('leaves large documents to the stream', async () => {
    const bytes = await gzip('0'.repeat(16 * 1024 + 1));
    expect(unpackSmall(bytes, 1_000_000)).toBe(undefined);
    expect((await gunzip(bytes)).length).toBe(16 * 1024 + 1);
    const small = await gzip('0'.repeat(1000));
    expect(unpackSmall(small, 1000)).toBe('0'.repeat(1000));
    expect(unpackSmall(small, 999)).toBe(undefined);
    expect(await failure(gunzip(small, 999))).toMatch(/too large/);
  });
  test('leaves what no browser writes to the stream', async () => {
    const bytes = await gzip('Buy milk'), empty = [0, 0, 0, 255, 255];
    const blocks = joined(bytes.slice(0, 10), new Uint8Array(empty), bytes.slice(10));
    const named = joined(bytes.slice(0, 10), new Uint8Array([97, 0]), bytes.slice(10));
    named[3] = 8;
    for (const document of [blocks, named]) {
      expect(unpackSmall(document, 1_000_000)).toBe(undefined);
      expect(await gunzip(document)).toBe('Buy milk');
    }
  });
  test('uses the stream when anything fails', async () => {
    const bytes = await gzip('Buy milk'), damaged = bytes.slice(0, -1);
    const { decode } = TextDecoder.prototype;
    let failures = 0;
    TextDecoder.prototype.decode = function () { failures++; TextDecoder.prototype.decode = decode; throw new Error('Unexpected'); };
    try { expect(await gunzip(bytes)).toBe('Buy milk'); } finally { TextDecoder.prototype.decode = decode; }
    expect(failures).toBe(1);
    expect(await failure(gunzip(damaged))).toMatch(/damaged/);
  });
  test('lets the page go on while it unpacks many', async () => {
    const bytes = await gzip(text(10_000));
    let turns = 0, done = false;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { turns++; if (done) port1.close(); else port2.postMessage(null); };
    port2.postMessage(null);
    const all = await Promise.all(Array.from({ length: 2000 }, () => gunzip(bytes)));
    done = true;
    expect(new Set(all).size).toBe(1);
    expect(turns > 3).toBe(true);
  });
  test('never opens what the stream refuses', async () => {
    let opened = 0;
    const check = async (bytes: Uint8Array<ArrayBuffer>) => {
      const unpacked = unpackSmall(bytes, 1_000_000);
      if (unpacked !== undefined) { opened++; expect(await byStream(bytes)).toBe(unpacked); }
    };
    for (const length of [0, 5, 60, 300]) for (let i = 0; i < 4; i++) {
      const bytes = await gzip(text(length));
      for (let bit = 0; bit < bytes.length * 8; bit++) { const copy = bytes.slice(); copy[bit >> 3] ^= 1 << (bit & 7); await check(copy); }
      for (let j = 0; j < 500; j++) { const copy = bytes.slice(); for (let k = 0; k < 3; k++) copy[random(copy.length)] = random(256); await check(copy); }
    }
    // Some bits of the header mean nothing, so this does compare something.
    expect(opened > 100).toBe(true);
  });
  test('refuses what is cut off, followed by something, or states a wrong size or checksum', async () => {
    const bytes = await gzip(text(300)), wrongChecksum = bytes.slice();
    wrongChecksum[bytes.length - 8] ^= 1;
    const size = new DataView(bytes.buffer).getUint32(bytes.length - 4, true);
    const damaged = [
      ...Array.from({ length: bytes.length }, (_, i) => bytes.slice(0, i)),
      ...[1, 8, 18, 40].flatMap(length => [joined(bytes, new Uint8Array(length)), joined(bytes, new Uint8Array(length).fill(7)), joined(bytes.slice(0, -8), new Uint8Array(length), bytes.slice(-8))]),
      joined(bytes, bytes), joined(bytes, await gzip('')), wrongChecksum,
      ...[0, 1, size - 1, size + 1, 16_000].map(wrong => stating(bytes, wrong)),
      stating(await gzip('0'.repeat(5_000_000)), 1000),
      await pack(new Uint8Array([0x61, 0xff, 0x62])), new Uint8Array(100), crypto.getRandomValues(new Uint8Array(100)),
    ];
    for (const document of damaged) expect(unpackSmall(document, 1_000_000)).toBe(undefined);
    // The stream then says the same as before.
    for (const document of damaged) if (await byStream(document) === undefined) expect(await failure(gunzip(document))).toMatch(/damaged/);
  });
});
