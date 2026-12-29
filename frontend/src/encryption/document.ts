import { DamagedError, gunzip, gzip } from '../backup/gzip';
import { knownKey, type OwnKey, type StoredKey } from './ownKey';
import { documentKeyOf } from './encryptionKey';

// What the server stores: SBE1, a random IV, and the encrypted gzip. The key id
// travels next to it.
export type Sealed = { document: Uint8Array<ArrayBuffer>; keyId: string };

const header = new TextEncoder().encode('SBE1');
const ivBytes = 12, tagBytes = 16;
const start = header.length + ivBytes;
const additional = (kind: string) => new TextEncoder().encode(`SBE1${kind}`);

// This browser does not have the key that is needed.
export class KeyNeededError extends Error {
  constructor() { super('The encryption key is needed.'); }
}

// The encrypted form alone. `kind` tells documents with the same key apart, so
// that one cannot stand in for another.
export async function encryptBytes(content: BufferSource, key: CryptoKey, kind = ''): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additional(kind) }, key, content));
  const document = new Uint8Array(start + encrypted.length);
  document.set(header);
  document.set(iv, header.length);
  document.set(encrypted, start);
  return document;
}
// Never accepts a document that is not encrypted, or the server could hand out
// tasks of its own.
export async function decryptBytes(document: Uint8Array, key: CryptoKey, kind = ''): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(document);
  if (bytes.length < start + tagBytes || header.some((byte, i) => bytes[i] !== byte)) throw new DamagedError('The document is not encrypted.');
  try { return await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(header.length, start), additionalData: additional(kind) }, key, bytes.subarray(start)); }
  catch { throw new DamagedError('The document does not open.'); }
}

export async function seal(text: string, own: StoredKey | undefined): Promise<Sealed> {
  if (!own) throw new KeyNeededError();
  return encrypt(await gzip(text), own);
}
const encrypt = async (content: BufferSource, own: StoredKey): Promise<Sealed> => ({ document: await encryptBytes(content, await documentKeyOf(own.key)), keyId: own.id });

type Received = { document: Uint8Array; keyId: string };
async function decrypt({ document, keyId }: Received, own: OwnKey | undefined): Promise<ArrayBuffer> {
  const known = knownKey(own, keyId);
  if (!known) throw new KeyNeededError();
  return decryptBytes(document, await documentKeyOf(known.key));
}
export const unseal = async (sealed: Received, own: OwnKey | undefined) => gunzip(new Uint8Array(await decrypt(sealed, own)));
// The same content under the current key. It is not unpacked, so its size stays.
export const reseal = async (sealed: Received, own: OwnKey) => encrypt(await decrypt(sealed, own), own);
