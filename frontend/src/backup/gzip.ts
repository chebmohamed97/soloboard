// Online documents are gzipped before they are encrypted. One can hold more than
// the server accepts compressed, but never comes close to this unpacked.
export const maxUnpackedBytes = 32 * 1024 * 1024;

export class DamagedError extends Error {}

export async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}

// Stops as soon as more than maxBytes come out, because a small download can
// unpack to an enormous one.
export async function gunzip(bytes: Uint8Array, maxBytes = maxUnpackedBytes): Promise<string> {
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
