import { inflate, inflateInit2 } from 'pako/lib/zlib/inflate.js';

// Online documents are gzipped before they are encrypted. One can hold more than
// the server accepts compressed, but never comes close to this unpacked.
export const maxUnpackedBytes = 32 * 1024 * 1024;

// Unpacking longer ones without a stream saves little, and many of them at once
// would hold up the page.
const smallBytes = 16 * 1024;
// From zlib.h. Adding 16 to the window size accepts nothing but gzip.
const gzipOnly = 15 + 16, finish = 4, streamEnd = 1;
// How long small documents may keep the page busy before it gets a turn.
const turnMs = 8;

export class DamagedError extends Error {}

export async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}

// Making a stream takes far longer than unpacking a task, and a board opens hundreds
// of them at once. Returns undefined for anything large, damaged or unusual, so that
// the stream alone decides about it.
export function unpackSmall(bytes: Uint8Array, maxBytes: number): string | undefined {
  if (bytes.length < 18 || bytes.length > smallBytes) return undefined;
  // Browsers write no optional fields, and a small text as one block. Many blocks
  // would take long to unpack.
  if (bytes[3] !== 0 || !(bytes[10] & 1)) return undefined;
  try {
    // A gzip ends with its unpacked size. That may be a lie, so no more than this is unpacked.
    const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    if (size > Math.min(maxBytes, smallBytes)) return undefined;
    const output = new Uint8Array(size + 1);
    const stream = { input: bytes, next_in: 0, avail_in: bytes.length, output, next_out: 0, avail_out: output.length, state: null };
    inflateInit2(stream, gzipOnly);
    // The end is only reached if the checksum and the size are right. Nothing may follow it.
    if (inflate(stream, finish) !== streamEnd || stream.avail_in) return undefined;
    return new TextDecoder('utf-8', { fatal: true }).decode(output.subarray(0, stream.next_out));
  } catch { return undefined; }
}

// A message, because timers are slowed down in a tab that is not visible.
let turnEnds = 0, nextTurn: Promise<void> | undefined;
const waitForTurn = () => nextTurn ??= new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); nextTurn = undefined; turnEnds = performance.now() + turnMs; resolve(); };
  port2.postMessage(null);
});

// Stops as soon as more than maxBytes come out, because a small download can
// unpack to an enormous one.
export async function gunzip(bytes: Uint8Array, maxBytes = maxUnpackedBytes): Promise<string> {
  // Many may have waited for the same turn, so each looks at the time right before
  // it is unpacked.
  if (bytes.length <= smallBytes) while (performance.now() >= turnEnds) await waitForTurn();
  const small = unpackSmall(bytes, maxBytes);
  if (small !== undefined) return small;
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) throw new DamagedError('The compressed data is too large.');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error instanceof DamagedError ? error : new DamagedError('The compressed data is damaged.');
  }
}
