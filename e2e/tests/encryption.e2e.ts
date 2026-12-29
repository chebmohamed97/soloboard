import type { Page } from '@playwright/test';
import { appUrl, card, changeKey, completeSignIn, createKey, createProject, createTask, enterKey, expect, expectSynced, interfere, nav, readSession, encryptionKey, refreshing, setUpKey, signIn, sql, storedTitles, syncSwitch, test, turnOnSync, unseal, users, watchErrors } from '../helpers/test';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const storedKey = (page: Page) => page.evaluate(() => localStorage.getItem('soloboard-key'));
const accountKeyId = async () => (await sql('SELECT key_id FROM accounts WHERE id=$1', [users.alice.id]))[0]?.key_id as string | undefined;
const setUpNotice = (page: Page) => page.locator('.notice-bar', { hasText: 'Set up your encryption key' });
async function askForSync(page: Page) {
  await page.goto('/data');
  await syncSwitch(page).click();
  await dialog(page, 'Sync and backup').getByRole('button', { name: 'Turn on sync and backup' }).click();
}
async function synced(page: Page, title: string) {
  await createProject(page, 'Trip');
  await createTask(page, title);
  await turnOnSync(page, 'alice');
  await expectSynced(page);
}
/** Everything a page sends anywhere, with addresses, headers and bodies. */
function watchSent(page: Page) {
  const sent: string[] = [];
  page.context().on('request', request => sent.push(request.url(), JSON.stringify(request.headers()), request.postDataBuffer()?.toString('latin1') ?? ''));
  return sent;
}
const variants = (key: string) => [key, key.replaceAll('-', '')];

test('a new key is shown before anything is set up, and neither the key nor the tasks reach the server', async ({ newDevice }) => {
  const { page } = await newDevice(), errors = watchErrors(page), sent = watchSent(page);
  await createProject(page, 'Secret project');
  await createTask(page, 'Secret words');
  await signIn(page, 'alice');
  await askForSync(page);

  const shown = dialog(page, 'Your encryption key');
  const key = (await shown.getByLabel('Encryption key', { exact: true }).innerText()).trim();
  expect(key).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
  const [file] = await Promise.all([page.waitForEvent('download'), shown.getByRole('button', { name: 'Save as a file' }).click()]);
  expect(file.suggestedFilename()).toBe('soloboard-encryption-key.txt');
  await shown.getByRole('button', { name: 'Close' }).click();
  // Leaving halfway changes nothing.
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'false');
  expect(await accountKeyId()).toBeFalsy();
  expect(await storedKey(page)).toBeNull();

  await askForSync(page);
  const kept = await createKey(page);
  expect(kept).not.toBe(key);
  await expectSynced(page);
  await expect.poll(async () => (await sql('SELECT 1 FROM backups')).length).toBe(1);
  for (const table of ['synced_copies', 'backups']) {
    const [row] = await sql<{ document: Buffer; key_id: string }>(`SELECT document,key_id FROM ${table}`);
    expect(row.key_id).toBe(await accountKeyId());
    expect(row.document.toString('latin1')).not.toMatch(/secret/i);
    expect(JSON.stringify(unseal(row.document, kept))).toContain('Secret words');
  }
  const everything = sent.join('\n');
  expect(everything).toContain('PutSyncedCopy');
  for (const word of [...variants(key), ...variants(kept), 'Secret']) expect(everything).not.toContain(word);

  // It can be looked up again, and is hidden until then.
  await page.goto('/data');
  await expect(page.getByText(kept)).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the encryption key' }).click();
  await expect(page.getByLabel('Encryption key', { exact: true })).toHaveText(kept);
  expect(errors).toEqual([]);
});

test('a second device refuses a mistyped and a foreign key, and takes the saved file', async ({ newDevice }) => {
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  await b.goto('/data');
  await b.getByRole('button', { name: 'Sync and back up' }).click();
  await b.getByRole('dialog').getByRole('button', { name: 'Sign in' }).click();
  await completeSignIn(b, 'alice');
  const entering = dialog(b, 'Enter your encryption key'), key = encryptionKey('alice');
  await enterKey(b, (key[0] === '2' ? '3' : '2') + key.slice(1));
  await expect(entering.getByRole('alert')).toContainText('not a complete encryption key');
  await enterKey(b, '0004-1061-050R-3GG2-8A1C-60T3-GF5E');
  await expect(entering.getByRole('alert')).toContainText('belongs to another account');
  expect(await storedKey(b)).toBeNull();
  expect(await storedTitles(b)).toEqual([]);

  await a.goto('/data');
  await a.getByRole('button', { name: 'Show the encryption key' }).click();
  const [file] = await Promise.all([a.waitForEvent('download'), a.getByRole('button', { name: 'Save as a file' }).click()]);
  await entering.locator('input[type=file]').setInputFiles(await file.path());
  await expect(entering).toHaveCount(0);
  await expect.poll(() => storedTitles(b)).toEqual(['Pack']);
});

test('a code adds a device, without its key in the address or in a request', async ({ newDevice }) => {
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  await a.goto('/data');
  await a.getByRole('button', { name: 'Add a device' }).click();
  await expect(a.locator('.qr-code')).toHaveCount(0);
  await a.getByRole('button', { name: 'Show code' }).click();
  await expect(a.locator('.qr-code')).toBeVisible();

  const key = encryptionKey('alice'), sent = watchSent(b);
  await b.goto('about:blank');
  await b.goto(`/#key=${key}`);
  const prompt = dialog(b, 'Add this device');
  await expect(prompt).toBeVisible();
  expect(b.url()).toBe(`${appUrl}/`);
  await prompt.getByRole('button', { name: 'Sign in' }).click();
  await completeSignIn(b, 'alice');
  await expect.poll(() => storedTitles(b), { timeout: 20_000 }).toEqual(['Pack']);
  for (const word of variants(key)) expect(sent.join('\n')).not.toContain(word);
  expect(b.url()).not.toContain('key=');
});

test('a code from somebody else never becomes the key of an account', async ({ newDevice }) => {
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  // Bob has no key yet, and a stranger must not be able to give him one.
  await signIn(b, 'bob');
  await b.goto('about:blank');
  await b.goto(`/#key=${encryptionKey('alice')}`);
  await expect(b.getByText('This code belongs to another account, or to an older key.')).toBeVisible();
  expect(await storedKey(b)).toBeNull();
  expect(await sql(`SELECT 1 FROM accounts WHERE id=$1 AND key_id<>''`, [users.bob.id])).toEqual([]);
  await b.goto('about:blank');
  await b.goto('/#key=nonsense');
  await expect(b.getByText('The link of this code is incomplete.')).toBeVisible();
});

test('starting over without the key deletes what is online and keeps the tasks everywhere', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'On A');
  const oldKey = encryptionKey('alice'), oldId = await accountKeyId();
  await nav(b, 'Workspace').click();
  await createTask(b, 'On B');
  await signIn(b, 'alice');
  await askForSync(b);
  await dialog(b, 'Enter your encryption key').getByRole('button', { name: 'I have lost it' }).click();
  const warning = dialog(b, 'Start over without your key?'), confirm = warning.getByRole('button', { name: 'Create a new key' });
  await expect(warning).toContainText('Look for another device first.');
  await expect(confirm).toBeDisabled();
  await warning.getByRole('textbox').fill('delete');
  await confirm.click();
  // Not before the new key was kept.
  await expect(dialog(b, 'Your encryption key')).toBeVisible();
  expect(await accountKeyId()).toBe(oldId);
  expect(await createKey(b)).not.toBe(oldKey);
  await expectSynced(b);
  expect(await accountKeyId()).not.toBe(oldId);
  for (const { key_id } of await sql('SELECT key_id FROM backups UNION ALL SELECT key_id FROM synced_copies')) expect(key_id).toBe(await accountKeyId());
  expect(await storedTitles(b)).toEqual(['On B']);

  // The other device stops, keeps its tasks and can join again with the new key.
  await a.goto('/data');
  await refreshing(a, () => expect(syncSwitch(a)).toHaveAttribute('aria-checked', 'false', { timeout: 25_000 }));
  expect(await storedTitles(a)).toEqual(['On A']);
  await turnOnSync(a);
  await a.getByRole('dialog').getByRole('button', { name: 'Combine both' }).click();
  for (const page of [a, b]) await refreshing(page, () => expect.poll(() => storedTitles(page), { timeout: 25_000 }).toEqual(['On A', 'On B']));
});

test('a browser that synced before there were keys keeps its tasks and offers to go on', async ({ newDevice }) => {
  const { page } = await newDevice();
  await synced(page, 'Pack');
  // Every load renews the sign-in, and one that is interrupted by the next load ends it.
  const load = async (open: () => Promise<unknown>) => {
    const before = token;
    await open();
    await expect.poll(async () => token = (await readSession(page))?.token).not.toBe(before);
  };
  let token = (await readSession(page))?.token;
  // As the migration leaves it.
  await page.goto('about:blank');
  await sql('DELETE FROM synced_copies');
  await sql('DELETE FROM backups');
  await sql(`UPDATE accounts SET key_id=''`);
  // Gone before the app starts, which would otherwise register the key again.
  await page.addInitScript(() => { if (!sessionStorage.getItem('updated')) { sessionStorage.setItem('updated', '1'); localStorage.removeItem('soloboard-key'); } });
  await load(() => page.goto('/'));
  await expect(setUpNotice(page)).toBeVisible();
  expect(await storedTitles(page)).toEqual(['Pack']);
  await load(() => page.reload());
  await setUpNotice(page).getByRole('button', { name: 'Set up' }).click();
  await dialog(page, 'Sync and backup').getByRole('button', { name: 'Turn on sync and backup' }).click();
  await setUpKey(page);
  await expectSynced(page);
  await expect(setUpNotice(page)).toHaveCount(0);
  expect(await storedTitles(page)).toEqual(['Pack']);
  expect(await sql('SELECT 1 FROM synced_copies')).toHaveLength(1);
});

test('an answer that was lost while setting up the key does no harm', async ({ newDevice }) => {
  const { page } = await newDevice();
  await signIn(page, 'alice');
  let calls = 0;
  await interfere(page, 'SetEncryptionKey', () => calls++ ? 'pass' : 'answer');
  await askForSync(page);
  const shown = dialog(page, 'Your encryption key');
  const key = (await shown.getByLabel('Encryption key', { exact: true }).innerText()).trim();
  await shown.getByRole('button', { name: 'Continue' }).click();
  await expect(shown.getByRole('alert')).toContainText('Your key was not set up.');
  // The same key is still shown, so one that was saved already stays right.
  await expect(shown.getByLabel('Encryption key', { exact: true })).toHaveText(key);
  await shown.getByRole('button', { name: 'Continue' }).click();
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'true');
});

test('clearing the browser shows the key once more and then forgets it', async ({ newDevice }) => {
  const { page } = await newDevice();
  await synced(page, 'Pack');
  await page.goto('/data');
  await page.getByRole('button', { name: 'Clear this browser' }).click();
  const warning = page.getByRole('alertdialog');
  await warning.getByRole('button', { name: 'Show my encryption key' }).click();
  await expect(warning.getByLabel('Encryption key', { exact: true })).toHaveText(encryptionKey('alice'));
  await warning.getByRole('button', { name: 'Clear this browser' }).click();
  await expect.poll(() => storedKey(page)).toBeNull();
  await turnOnSync(page);
  await expect.poll(() => storedTitles(page)).toEqual(['Pack']);
  await expect(card(page, 'Pack')).toHaveCount(0);
});

const documents = () => sql<{ document: Buffer; key_id: string }>('SELECT document,key_id FROM synced_copies UNION ALL SELECT document,key_id FROM backups');
/** Adds copies of today's backup for the days before. */
const addBackups = (count: number) => sql(`INSERT INTO backups(id,owner_id,day,updated_at,project_count,task_count,document,key_id)
  SELECT md5(b.id||n),owner_id,day-n,updated_at-make_interval(days=>n),project_count,task_count,document,key_id FROM backups b, generate_series(1,$1::int) n`, [count]);
async function withBackups(page: Page, title: string, count: number) {
  await synced(page, title);
  await expect.poll(async () => (await sql('SELECT 1 FROM backups')).length).toBe(1);
  await addBackups(count);
}
async function expectAllUnder(key: string, title: string) {
  const id = await accountKeyId();
  await expect.poll(async () => (await documents()).filter(d => d.key_id !== id).length, { timeout: 30_000 }).toBe(0);
  for (const { document } of await documents()) expect(JSON.stringify(unseal(document, key))).toContain(title);
}
const keysHere = async (page: Page) => Object.values(JSON.parse(await storedKey(page) ?? '{}'))[0] as { key: string; older?: unknown[]; next?: unknown };
const replacedNotice = (page: Page) => page.locator('.notice-bar', { hasText: 'Your encryption key was changed on another device.' });
/** A second device of alice that syncs. */
async function join(page: Page, title: string) {
  await turnOnSync(page, 'alice');
  await expectSynced(page);
  await expect.poll(() => storedTitles(page)).toEqual([title]);
}

test('changing the key encrypts everything online again, and the old key opens nothing', async ({ newDevice }) => {
  const { page } = await newDevice(), errors = watchErrors(page);
  await withBackups(page, 'Pack', 2);
  const oldKey = encryptionKey('alice'), oldId = await accountKeyId(), sent = watchSent(page);
  const key = await changeKey(page);
  expect(key).not.toBe(oldKey);
  await expect(page.getByText('Your encryption key was changed', { exact: true })).toBeVisible();
  expect(await accountKeyId()).not.toBe(oldId);
  await expectAllUnder(key, 'Pack');
  expect(await documents()).toHaveLength(4);
  for (const { document } of await documents()) expect(() => unseal(document, oldKey)).toThrow();
  await expect.poll(async () => (await keysHere(page)).older).toBeUndefined();
  for (const word of [...variants(oldKey), ...variants(key), 'Pack']) expect(sent.join('\n')).not.toContain(word);
  // Work goes on without a question.
  await page.goto('/');
  await nav(page, 'Trip').click();
  await createTask(page, 'Later');
  await expectSynced(page);
  await expect.poll(async () => JSON.stringify(unseal((await sql<{ document: Buffer }>('SELECT document FROM synced_copies'))[0].document, key))).toContain('Later');
  expect(errors).toEqual([]);
});

test('another device pauses, takes the new key and carries on with what it had not sent', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), second = await newDevice(), b = second.page;
  await synced(a, 'Pack');
  await join(b, 'Pack');
  await nav(b, 'Trip').click();
  await second.goOffline();
  await createTask(b, 'Unsent');
  const oldKey = encryptionKey('alice'), key = await changeKey(a);
  await expectAllUnder(key, 'Pack');
  await second.goOnline();
  await refreshing(b, () => expect(replacedNotice(b)).toBeVisible({ timeout: 40_000 }));
  expect((await storedTitles(b)).sort()).toEqual(['Pack', 'Unsent']);
  expect(await storedTitles(a)).toEqual(['Pack']);
  await replacedNotice(b).getByRole('button', { name: 'Enter the new key' }).click();
  await enterKey(b, oldKey);
  await expect(dialog(b, 'Enter your new encryption key').getByRole('alert')).toContainText('replaced by a newer one');
  await enterKey(b, key);
  await expect(b.getByRole('dialog')).toHaveCount(0);
  await expect(replacedNotice(b)).toHaveCount(0);
  await expectSynced(b);
  for (const page of [a, b]) await refreshing(page, () => expect.poll(async () => (await storedTitles(page)).sort(), { timeout: 30_000 }).toEqual(['Pack', 'Unsent']));
  await expect.poll(async () => (await keysHere(b)).older).toBeUndefined();
});

test('an answer that was lost while changing the key does no harm', async ({ newDevice }) => {
  const { page } = await newDevice();
  await withBackups(page, 'Pack', 1);
  let calls = 0;
  await interfere(page, 'SetEncryptionKey', () => calls++ ? 'pass' : 'answer');
  await page.goto('/data');
  await page.getByRole('button', { name: 'Change the encryption key' }).click();
  const changing = dialog(page, 'Change your encryption key');
  const key = (await changing.getByLabel('Encryption key', { exact: true }).innerText()).trim();
  await changing.getByRole('button', { name: 'Change key' }).click();
  await expect(changing.getByRole('alert')).toContainText('It is not certain that your key was changed.');
  await expect(changing.getByLabel('Encryption key', { exact: true })).toHaveText(key);
  // Even without another try, the browser finds out which key counts.
  await page.reload();
  await expect.poll(async () => (await keysHere(page)).key).toBe(key);
  await expectAllUnder(key, 'Pack');
  await expectSynced(page);
});

test('encrypting again goes on after an interruption, and a damaged backup does not stop it', async ({ newDevice }) => {
  const { page } = await newDevice();
  await withBackups(page, 'Pack', 3);
  await sql(`UPDATE backups SET document=set_byte(document,30,get_byte(document,30)#1) WHERE day=(SELECT min(day) FROM backups)`);
  let calls = 0, broken = true;
  await interfere(page, 'ReplaceDocument', () => broken && calls++ >= 2 ? 'request' : 'pass');
  const oldId = await accountKeyId(), key = await changeKey(page);
  await expect(page.getByText('Your online backups are not all encrypted with the new key yet.')).toBeVisible({ timeout: 20_000 });
  expect((await documents()).filter(d => d.key_id === oldId).length).toBeGreaterThan(1);
  expect((await keysHere(page)).older).toHaveLength(1);
  broken = false;
  await page.reload();
  await expect(page.getByText('One online document is damaged and could not be encrypted with the new key.')).toBeVisible({ timeout: 30_000 });
  const left = (await documents()).filter(d => d.key_id === oldId);
  expect(left).toHaveLength(1);
  for (const { document, key_id } of await documents()) if (key_id !== oldId) expect(JSON.stringify(unseal(document, key))).toContain('Pack');
});

test('other devices can be signed out with the change, and can sign in again', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  await join(b, 'Pack');
  const key = await changeKey(a, { signOutOthers: true });
  await refreshing(b, () => expect.poll(() => b.evaluate(() => localStorage.getItem('soloboard-session')), { timeout: 40_000 }).toBeNull());
  expect(await storedTitles(b)).toEqual(['Pack']);
  await b.goto('/data');
  await expect(b.getByText('This device was signed out from another device.').first()).toBeVisible();
  // Sign-in times are in whole seconds, so the server refuses one from the second of the sign-out too.
  await expect.poll(async () => (await sql(`SELECT date_trunc('second',clock_timestamp())>signed_out_at AS over FROM accounts WHERE id=$1`, [users.alice.id]))[0].over).toBe(true);
  // The password is asked for, although the browser was signed in at Keycloak.
  await signIn(b, 'alice');
  await refreshing(b, () => expect(replacedNotice(b)).toBeVisible({ timeout: 30_000 }));
  await replacedNotice(b).getByRole('button', { name: 'Enter the new key' }).click();
  await enterKey(b, key);
  await expect(replacedNotice(b)).toHaveCount(0);
  await expectSynced(b);
  // The one that made the change stays signed in.
  await a.reload();
  await expectSynced(a);
});

test('a scanned code replaces an old key only after asking', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  await join(b, 'Pack');
  const key = await changeKey(a), before = (await keysHere(b)).key;
  const scan = async (code: string) => { await b.goto('about:blank'); await b.goto(`/#key=${code}`); };
  await scan('0004-1061-050R-3GG2-8A1C-60T3-GF5E');
  await expect(b.getByText('This browser already has another encryption key')).toBeVisible();
  await scan(key);
  const asking = b.getByRole('alertdialog');
  await expect(asking).toContainText('Use the new encryption key?');
  expect((await keysHere(b)).key).toBe(before);
  await asking.getByRole('button', { name: 'Use the new key' }).click();
  await expect.poll(async () => (await keysHere(b)).key).toBe(key);
  await expect(replacedNotice(b)).toHaveCount(0);
  await expectSynced(b);
});

test('when two devices change the key at once, one of them wins', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'Pack');
  await join(b, 'Pack');
  await b.goto('/data');
  await b.getByRole('button', { name: 'Change the encryption key' }).click();
  const key = await changeKey(a), id = await accountKeyId();
  await dialog(b, 'Change your encryption key').getByRole('button', { name: 'Change key' }).click();
  const entering = dialog(b, 'Enter your new encryption key');
  await expect(entering).toContainText('Another device changed the encryption key at the same time.');
  expect(await accountKeyId()).toBe(id);
  await enterKey(b, key);
  await expect(entering).toHaveCount(0);
  await expectSynced(b);
  await expectAllUnder(key, 'Pack');
});
