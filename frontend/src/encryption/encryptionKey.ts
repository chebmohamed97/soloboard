// The encryption key: 128 random bits, written down as 26 characters and 2 of
// checksum. The written form is also how the app keeps it.

// Crockford's base 32 has no I, L, O or U, which are easily misread.
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const keyBytes = 16, keyCharacters = 26, checksumCharacters = 2;

const encode = (value: bigint, length: number) => Array.from({ length }, (_, i) => alphabet[Number((value >> BigInt(5 * (length - 1 - i))) & 31n)]).join('');
const decode = (text: string) => [...text].reduce((value, character) => (value << 5n) | BigInt(alphabet.indexOf(character)), 0n);
// A prime just below 32², so that any single wrong character and any two
// neighbours in the wrong order give another remainder.
const checksum = (value: bigint) => encode(value % 1021n, checksumCharacters);

const write = (value: bigint) => (encode(value, keyCharacters) + checksum(value)).match(/.{4}/g)!.join('-');

export function createEncryptionKey(): string {
  return write(crypto.getRandomValues(new Uint8Array(keyBytes)).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n));
}

const normalize = (text: string) => text.toUpperCase().replace(/[\s\u2010-\u2015-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');

// Returns the key as createEncryptionKey writes it, or null if it is incomplete
// or mistyped.
export function readEncryptionKey(text: string): string | null {
  const typed = normalize(text);
  if (!/^[0-9A-HJKMNP-TV-Z]{28}$/.test(typed)) return null;
  const value = decode(typed.slice(0, keyCharacters));
  return value >> BigInt(8 * keyBytes) === 0n && typed.endsWith(checksum(value)) ? write(value) : null;
}

// The file that Save as a file writes, or a key that was typed into one.
export const encryptionKeyFile = (key: string) => `SoloBoard encryption key\n\n${key}\n\nYou need this key to open your synced tasks and shared projects on another device.\nKeep it private. Nobody can recover it for you.\n`;
export function findEncryptionKey(text: string): string | null {
  for (const line of text.split('\n')) { const key = readEncryptionKey(line); if (key) return key; }
  return readEncryptionKey(text);
}

async function derive(key: string) {
  const value = decode(normalize(key).slice(0, keyCharacters));
  const bytes = Uint8Array.from({ length: keyBytes }, (_, i) => Number((value >> BigInt(8 * (keyBytes - 1 - i))) & 255n));
  const secret = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const settings = (use: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode(`soloboard ${use}`) });
  return { secret, settings };
}
// Names the key without revealing it, so that the server can tell keys apart.
export async function keyIdOf(key: string): Promise<string> {
  const { secret, settings } = await derive(key);
  const id = new Uint8Array(await crypto.subtle.deriveBits(settings('key id'), secret, 64));
  return Array.from(id, byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function documentKeyOf(key: string): Promise<CryptoKey> {
  const { secret, settings } = await derive(key);
  return crypto.subtle.deriveKey(settings('documents'), secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
