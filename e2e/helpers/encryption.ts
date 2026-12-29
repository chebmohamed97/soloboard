import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';
import { readSession, tokenSubject } from './auth';
import { users, type UserName } from './env';

// The latest encryption key of each account, as its owner would have written it down.
const keys = new Map<string, string>();
export const encryptionKey = (name: UserName) => {
  const key = keys.get(users[name].id);
  if (!key) throw new Error(`${name} has no encryption key yet.`);
  return key;
};
const accountOf = async (page: Page) => tokenSubject((await readSession(page))!.token!);

/** Goes through the dialogs for a new encryption key, and remembers it for the other devices. */
export async function createKey(page: Page) {
  const shown = page.getByRole('dialog', { name: 'Your encryption key', exact: true });
  const key = (await shown.getByLabel('Encryption key', { exact: true }).innerText()).trim();
  await shown.getByRole('button', { name: 'Continue' }).click();
  await expect(shown).toHaveCount(0);
  keys.set(await accountOf(page), key);
  return key;
}
/** Changes the key on the Data page, and remembers the new one for the other devices. */
export async function changeKey(page: Page, { signOutOthers = false } = {}) {
  await page.goto('/data');
  await page.getByRole('button', { name: 'Change the encryption key' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change your encryption key' });
  const key = (await dialog.getByLabel('Encryption key', { exact: true }).innerText()).trim();
  if (signOutOthers) await dialog.getByRole('checkbox', { name: 'Also sign out my other devices' }).check();
  await dialog.getByRole('button', { name: 'Change key' }).click();
  await expect(dialog).toHaveCount(0);
  keys.set(await accountOf(page), key);
  return key;
}
export async function enterKey(page: Page, key: string) {
  const dialog = page.getByRole('dialog', { name: /^Enter your (new )?encryption key$/ });
  await dialog.getByLabel('Encryption key', { exact: true }).fill(key);
  await dialog.getByRole('button', { name: 'Continue' }).click();
}
/** Gives a browser that has no key the one of its account: a new one, or the one from before. */
export async function setUpKey(page: Page) {
  const entering = page.getByRole('dialog', { name: /^Enter your (new )?encryption key$/ });
  await expect(entering.or(page.getByRole('dialog', { name: 'Your encryption key', exact: true }))).toBeVisible({ timeout: 20_000 });
  if (!await entering.isVisible()) { await createKey(page); return; }
  await enterKey(page, keys.get(await accountOf(page))!);
  await expect(entering).toHaveCount(0);
}

// The format of SPEC-encryption.md, written a second time so that a mistake in
// the app does not go unnoticed.
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', magic = Buffer.from('SBE1');
function documentKey(key: string) {
  const value = [...key.replaceAll('-', '').slice(0, 26)].reduce((sum, c) => sum * 32n + BigInt(alphabet.indexOf(c)), 0n);
  const secret = Buffer.from(value.toString(16).padStart(32, '0'), 'hex');
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'soloboard documents', 32));
}
export function sealBytes(bytes: Buffer, key: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', documentKey(key), iv).setAAD(magic);
  return Buffer.concat([magic, iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
export const seal = (content: unknown, key: string) => sealBytes(gzipSync(JSON.stringify(content)), key);
export function unseal(document: Buffer, key: string) {
  expect(document.subarray(0, 4)).toEqual(magic);
  const decipher = createDecipheriv('aes-256-gcm', documentKey(key), document.subarray(4, 16)).setAAD(magic).setAuthTag(document.subarray(-16));
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(document.subarray(16, -16)), decipher.final()])).toString());
}
