import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';
import { signIn } from './auth';
import { setUpKey } from './encryption';
import { users, type UserName } from './env';

// The format of SPEC-shared-encryption.md, written a second time so that a
// mistake in the app does not go unnoticed.

export type TaskText = { title: string; description: string; due?: string; subtasks: { id: string; title: string; done: boolean }[] };
export type ProjectText = { name: string; columns: Record<string, string> };
type Kind = 'project' | 'task';

const magic = Buffer.from('SBE1');
const derive = (key: string, use: string, length: number) => Buffer.from(hkdfSync('sha256', Buffer.from(key, 'base64url'), Buffer.alloc(0), `soloboard shared project ${use}`, length));
export const projectKeyId = (key: string) => derive(key, 'key id', 8).toString('hex');
export const newProjectKey = () => randomBytes(32).toString('base64url');

function encrypt(content: Buffer, key: Buffer, kind: Kind) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(`SBE1${kind}`));
  return Buffer.concat([magic, iv, cipher.update(content), cipher.final(), cipher.getAuthTag()]);
}
function decrypt(document: Buffer, key: Buffer, kind: Kind) {
  if (!document.subarray(0, 4).equals(magic)) throw new Error('The document is not encrypted.');
  const decipher = createDecipheriv('aes-256-gcm', key, document.subarray(4, 16)).setAAD(Buffer.from(`SBE1${kind}`)).setAuthTag(document.subarray(-16));
  return Buffer.concat([decipher.update(document.subarray(16, -16)), decipher.final()]);
}
export const sealContent = (content: ProjectText | TaskText, key: string, kind: Kind) => encrypt(gzipSync(JSON.stringify(content)), derive(key, 'content', 32), kind);
export const openTask = (content: Uint8Array, key: string): TaskText => JSON.parse(gunzipSync(decrypt(Buffer.from(content), derive(key, 'content', 32), 'task')).toString());
export const openProject = (content: Uint8Array, key: string): ProjectText => JSON.parse(gunzipSync(decrypt(Buffer.from(content), derive(key, 'content', 32), 'project')).toString());

// The keys of the projects that the current test put in the database.
const seeded = new Map<string, string>();
export const rememberSeededKey = (projectId: string, key: string) => void seeded.set(projectId, key);
export const forgetSeededKeys = () => seeded.clear();

const storageKey = 'soloboard-project-keys';
/** The keys of shared projects that this browser has for somebody. */
export const keysIn = (page: Page, name: UserName): Promise<Record<string, string>> =>
  page.evaluate(([key, account]) => JSON.parse(localStorage.getItem(key) ?? '{}')[account] ?? {}, [storageKey, users[name].id]);
/** Gives an account the keys of the seeded projects, as if this browser had opened them before. */
export const giveSeededKeys = (page: Page, account: string) =>
  page.evaluate(([key, id, keys]) => localStorage.setItem(key, JSON.stringify({ [id]: JSON.parse(keys) })), [storageKey, account, JSON.stringify(Object.fromEntries(seeded))]);
/** Signs in with a browser that opened the seeded projects before, so that they are not locked. */
export async function signInWithKeys(page: Page, name: UserName) {
  await giveSeededKeys(page, users[name].id);
  await signIn(page, name);
}
/** The key of a project that a test made, or that this page has. */
export async function keyOf(projectId: string, page?: Page, name: UserName = 'alice') {
  const key = seeded.get(projectId) ?? (page && (await keysIn(page, name))[projectId]);
  if (!key) throw new Error('The key of this project is not known.');
  return key;
}

export const shareButton = (page: Page) => page.locator('.page-actions').getByRole('button', { name: /Share/ });
export const inviteField = (page: Page) => page.getByLabel('Invite by email address');
/** Confirms the open dialog, and creates or enters the encryption key if this browser does not have it. */
export async function moveOnline(page: Page) {
  const hasKey = await page.evaluate(() => localStorage.getItem('soloboard-key') !== null);
  await page.getByRole('dialog').getByRole('button', { name: 'Move online and share' }).click();
  if (!hasKey) await setUpKey(page);
}
/** Moves the project that is open online, and closes the dialog that then opens. */
export async function shareOnline(page: Page) {
  await shareButton(page).click();
  await moveOnline(page);
  await expect(inviteField(page)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click();
}
/** Creates a link in the open Share dialog. */
export async function inviteByLink(page: Page, email: string, role: 'Can edit' | 'Can view' = 'Can edit') {
  await inviteField(page).fill(email);
  await page.getByLabel('What they can do').selectOption({ label: role });
  await page.getByRole('button', { name: 'Create link' }).click();
  return page.getByLabel('Invite link').inputValue();
}
