import { bytesFrom, textFrom } from '../backup/base64';
import { DamagedError, gunzip, gzip } from '../backup/gzip';
import { decryptBytes, encryptBytes } from './document';
import { documentKeyOf } from './encryptionKey';

// The key of a shared project: 256 random bits, written as 43 characters that
// can be part of a link. It never changes. Invite links carry it, and each
// person's encryption key opens a copy of it.

const keyBytes = 32;

const write = (bytes: Uint8Array) => textFrom(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytesOf = (key: string) => bytesFrom(key.replace(/-/g, '+').replace(/_/g, '/'));

export const createProjectKey = () => write(crypto.getRandomValues(new Uint8Array(keyBytes)));
// The key if the text is one, or ''.
export const readProjectKey = (text: string) => /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(text) ? text : '';

type Derived = { id: string; content: CryptoKey };
async function derive(key: string): Promise<Derived> {
  const secret = await crypto.subtle.importKey('raw', bytesOf(key), 'HKDF', false, ['deriveKey', 'deriveBits']);
  const settings = (use: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode(`soloboard shared project ${use}`) });
  const id = new Uint8Array(await crypto.subtle.deriveBits(settings('key id'), secret, 64));
  return {
    id: Array.from(id, byte => byte.toString(16).padStart(2, '0')).join(''),
    content: await crypto.subtle.deriveKey(settings('content'), secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}
// Every task needs it, and a browser knows only a few keys.
let derived = new Map<string, Promise<Derived>>();
function derivedFrom(key: string) {
  const known = derived.get(key) ?? derive(key);
  derived.set(key, known);
  return known;
}
export const forgetDerived = () => { derived = new Map(); };

// Names the key without revealing it, so that the server can tell keys apart.
export const projectKeyId = async (key: string) => (await derivedFrom(key)).id;

export type ContentKind = 'project' | 'task';
export const sealContent = async (text: string, key: string, kind: ContentKind) => encryptBytes(await gzip(text), (await derivedFrom(key)).content, kind);
// Throws DamagedError. The server accepts far less than a megabyte per document.
export const openContent = async (content: Uint8Array, key: string, kind: ContentKind) => gunzip(new Uint8Array(await decryptBytes(content, (await derivedFrom(key)).content, kind)), 4 * 1024 * 1024);

// The copy for the other devices of one person, encrypted with their encryption key.
export const sealCopy = async (key: string, encryptionKey: string) => encryptBytes(bytesOf(key), await documentKeyOf(encryptionKey), 'key');
export const openCopy = async (sealedKey: Uint8Array, keyId: string, encryptionKey: string) => openKey(sealedKey, keyId, await documentKeyOf(encryptionKey));

async function openKey(sealedKey: Uint8Array, keyId: string, secret: CryptoKey): Promise<string | null> {
  try {
    const key = write(new Uint8Array(await decryptBytes(sealedKey, secret, 'key')));
    return readProjectKey(key) && await projectKeyId(key) === keyId ? key : null;
  } catch (error) { if (error instanceof DamagedError) return null; throw error; }
}
