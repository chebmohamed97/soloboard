// The only part of pako that the app uses. It is zlib, translated to JavaScript.
declare module 'pako/lib/zlib/inflate.js' {
  export type Stream = { input: Uint8Array; next_in: number; avail_in: number; output: Uint8Array; next_out: number; avail_out: number; state: unknown };
  export function inflateInit2(stream: Stream, windowBits: number): number;
  export function inflate(stream: Stream, flush: number): number;
}
