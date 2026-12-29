import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { board, completeSignIn, createProject, createTask, expect, expectSynced, keycloakUrl, openWith, pickFile, readSession, refreshing, encryptionKey, saveState, seal, sealBytes, setUpKey, signIn, sql, startBackend, stopBackend, storedText, storedTitles, syncSwitch, test, turnOnSync, unseal, users, watchErrors, watchOnlineCalls, type UserName } from '../helpers/test';

type Row = { owner_id: string; document: Buffer };
const rows = () => sql<Row>('SELECT owner_id,document FROM synced_copies');
const contentOf = (row: Row) => unseal(row.document, encryptionKey((Object.keys(users) as UserName[]).find(name => users[name].id === row.owner_id)!));
const titlesIn = (row: Row): string[] => contentOf(row).data.tasks.map((t: { title: string }) => t.title).sort();
const isOn = (page: Page) => expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'true');
const isOff = (page: Page) => expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'false');

/** A device with one project and one task that syncs. */
async function synced(page: Page, name: UserName, title: string) {
  await createProject(page, `${title} project`);
  await createTask(page, title);
  await turnOnSync(page, name);
  await isOn(page);
  await expectSynced(page);
}
async function signOut(page: Page, button = 'Sign out') {
  await page.getByRole('alertdialog').getByRole('button', { name: button, exact: true }).click();
  // Keycloak ends its session too, and returns to the home page.
  await page.waitForURL('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
}
/** Without Keycloak, only the session of this browser can be ended. */
async function signOutHere(page: Page) {
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => readSession(page)).toBeUndefined();
}

test('turning on sync carries on after signing in', async ({ newDevice }) => {
  const { page } = await newDevice(), errors = watchErrors(page);
  await createProject(page, 'Trip');
  await createTask(page, 'Pack bags');
  await page.goto('/data');
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sync', exact: true });
  await expect(dialog).toContainText('Only your devices can read it.');
  await expect(dialog).toContainText('the latest version only');
  await dialog.getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await completeSignIn(page, 'alice');
  await setUpKey(page);

  await expect(page.getByText('Sync is on', { exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/data');
  await isOn(page);
  await expect(saveState(page)).toHaveText('Synced');
  const [row, ...others] = await rows();
  expect(others).toEqual([]);
  expect(row).toMatchObject({ owner_id: users.alice.id });
  expect(titlesIn(row)).toEqual(['Pack bags']);
  // What only concerns this browser stays out of the document.
  const text = JSON.stringify(contentOf(row));
  for (const secret of [users.alice.id, users.alice.email]) expect(text).not.toContain(secret);
  expect(await storedTitles(page)).toEqual(['Pack bags']);

  // The step is not repeated by a reload.
  await page.reload();
  await isOn(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('leaving the sign-in page cancels turning it on', async ({ newDevice }) => {
  const { page } = await newDevice();
  await createProject(page, 'Trip');
  await page.goto('/data');
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await page.waitForURL(url => url.href.startsWith(keycloakUrl));
  await page.goto('/data');
  await expect(page.getByRole('button', { name: 'Turn on sync' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in only' }).click();
  await completeSignIn(page, 'alice');
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'false');
  expect(await rows()).toEqual([]);
});

test('turning it off keeps the synced copy', async ({ newDevice }) => {
  const { page } = await newDevice();
  await synced(page, 'alice', 'Kept');
  await syncSwitch(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(page.getByText('Sync is off on this device')).toBeVisible();
  expect((await rows()).map(titlesIn)).toEqual([['Kept']]);
  await createTask(page, 'Only here');
  await page.waitForTimeout(3000);
  expect((await rows()).map(titlesIn)).toEqual([['Kept']]);
  expect(await storedTitles(page)).toEqual(['Kept', 'Only here']);
});

test('signing out keeps the tasks, or removes them after a warning', async ({ newDevice }) => {
  const device = await newDevice(), { page } = device;
  await synced(page, 'alice', 'Kept');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOut(page);
  expect(await readSession(page)).toBeUndefined();
  expect(await storedTitles(page)).toEqual(['Kept']);

  await page.goto('/data');
  await page.getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await completeSignIn(page, 'alice');
  await isOn(page);
  await expectSynced(page);
  await device.goOffline();
  await createTask(page, 'Not uploaded');
  await page.getByRole('button', { name: 'Sign out' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('checkbox', { name: /Also remove my tasks/ }).check();
  await expect(dialog.getByRole('alert')).toContainText('your latest changes have not been uploaded');
  await device.goOnline();
  await expect(dialog).toContainText('All of it is synced with your account');
  await signOut(page, 'Remove tasks and sign out');
  await expect(page.getByRole('heading', { name: 'A private project board your AI agent can use' })).toBeVisible();
  expect(await storedTitles(page)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('soloboard-device'))).toBeNull();
  expect((await rows()).map(titlesIn)).toEqual([['Kept', 'Not uploaded']]);
});

test('signing out works offline and when the sign-in service does not answer', async ({ newDevice }) => {
  const device = await newDevice(), { page } = device;
  await synced(page, 'alice', 'Kept');
  await device.goOffline();
  await expect(saveState(page)).toHaveText('Offline, saved here');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOutHere(page);
  await expect(page.getByText('You are signed out, so sync is paused.')).toBeVisible();
  expect(await storedTitles(page)).toEqual(['Kept']);
  await device.goOnline();

  await page.getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await completeSignIn(page, 'alice');
  await isOn(page);
  await page.route(`${keycloakUrl}/**`, () => undefined);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOutHere(page);
  await expect(page.getByText('You are signed out, so sync is paused.')).toBeVisible({ timeout: 15_000 });
});

test('changes wait while the backend is down and are uploaded when it is back', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page } = await newDevice();
  await page.clock.install();
  await synced(page, 'alice', 'Before');
  await stopBackend();
  await createTask(page, 'While down');
  await page.clock.fastForward(60_000);
  await expect(page.locator('#sync-device-status')).toContainText('The server cannot be reached right now.');
  await expect(saveState(page)).toHaveText('Saved here, waiting to upload');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('.error-banner')).toContainText('Sync did not work.');
  // Editing goes on, and the change is still waiting after a reload.
  await createTask(page, 'Also while down');
  await page.reload();
  await expect(saveState(page)).toHaveText('Saved here, waiting to upload');
  await page.clock.fastForward(25 * 60 * 60_000);
  await expect(saveState(page)).toHaveText('Needs attention');
  await startBackend();
  await page.clock.fastForward(60 * 60_000);
  await expect.poll(async () => (await rows()).map(titlesIn).at(-1), { timeout: 30_000 }).toEqual(['Also while down', 'Before', 'While down']);
  await expect(saveState(page)).toHaveText('Synced');
});

test('nothing personal is sent while sync is off', async ({ newDevice }) => {
  const { page } = await newDevice();
  await page.clock.install();
  const calls = watchOnlineCalls(page);
  const sent: string[] = [];
  page.on('request', request => sent.push(request.url(), request.postDataBuffer()?.toString('latin1') ?? ''));
  await createProject(page, 'Private project');
  await createTask(page, 'Private words');
  await page.clock.fastForward(10 * 60_000);
  await page.waitForTimeout(500);
  expect(calls).toEqual([]);

  await signIn(page, 'alice');
  await page.goto('/data');
  await createTask(page, 'More private words');
  await page.clock.fastForward(10 * 60_000);
  await page.waitForTimeout(500);
  expect(sent.some(text => /private/i.test(decodeURIComponent(text.replace(/%(?![\da-f]{2})/gi, '%25'))))).toBe(false);
  expect(calls.filter(url => url.includes('PutSyncedCopy'))).toEqual([]);
  expect(await rows()).toEqual([]);
});

/** Opens the app with damaged tasks, and signs in from the screen that says so. */
async function openDamaged(page: Page, name: UserName) {
  await openWith(page, 'damaged', '/');
  await page.getByRole('listitem').getByRole('button', { name: 'Sign in' }).click();
  await completeSignIn(page, name);
  await expect(page.getByRole('heading', { name: 'Your tasks could not be read' })).toBeVisible();
}
const exported = (title: string, exportedAt: string) => ({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'soloboard-backup', schemaVersion: 2, exportedAt, data: JSON.parse(board([{ title }])) })) });
async function importWhileDamaged(page: Page, title: string, exportedAt: string) {
  await openWith(page, 'damaged', '/');
  await pickFile(page, exported(title, exportedAt));
  const dialog = page.getByRole('dialog', { name: 'Import a backup' });
  await expect(dialog).toContainText('this backup also replaces the tasks in your account once you turn sync on again here');
  await dialog.getByRole('button', { name: 'Use this backup' }).click();
  await expect(page.getByText(/^Imported/)).toBeVisible();
}
const askForSync = async (page: Page) => {
  await page.goto('/data');
  await syncSwitch(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on sync' }).click();
};

test('damaged tasks are replaced by the synced ones only when that is confirmed', async ({ newDevice }) => {
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'alice', 'Safe online');

  await openDamaged(b, 'alice');
  await expect(b.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await expect(b.getByText('Enter your encryption key to open them.')).toBeVisible();
  await b.getByRole('button', { name: 'Enter key' }).click();
  await setUpKey(b);
  await expect(b.getByText(/^The latest version in your account, from today at .*: 1 project and 1 task\.$/)).toBeVisible();
  await b.getByRole('button', { name: 'Use synced tasks' }).click();
  expect(await storedText(b)).toBe('damaged');
  await b.getByRole('alertdialog', { name: 'Use your synced tasks?' }).getByRole('button', { name: 'Replace and continue' }).click();
  await expect(b.getByText('Continued with your synced tasks')).toBeVisible();
  expect(await storedTitles(b)).toEqual(['Safe online']);
  // Sync goes on from there, in both directions.
  await createTask(b, 'After the damage');
  await expectSynced(b);
  await refreshing(a, () => expect.poll(() => storedTitles(a), { timeout: 25_000 }).toEqual(['After the damage', 'Safe online']));

  // Starting empty leaves the account alone.
  await openWith(a, 'damaged', '/');
  await a.getByRole('button', { name: 'Start empty' }).click();
  await a.getByRole('button', { name: 'Delete and start empty' }).click();
  await createProject(a, 'New start');
  await createTask(a, 'Only here');
  await a.waitForTimeout(3000);
  expect((await rows()).map(titlesIn)).toEqual([['After the damage', 'Safe online']]);
});

test('damaged tasks in an account without synced ones', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openDamaged(page, 'bob');
  await expect(page.getByText('There are no synced tasks in this account.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use synced tasks' })).toHaveCount(0);
  expect(await storedText(page)).toBe('damaged');
});

test('a synced copy that was tampered with is refused and changes nothing', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page } = await newDevice();
  await synced(page, 'alice', 'Mine');
  const [row] = await rows(), good = contentOf(row);
  const key = encryptionKey('alice'), zip = (value: unknown) => seal(value, key);
  const flipped = Buffer.from(row.document);
  flipped[40] ^= 1;
  const bad = {
    'not encrypted': gzipSync(JSON.stringify(good)),
    'one changed bit': flipped,
    'not gzip': sealBytes(Buffer.from('hello'), key),
    'not JSON': sealBytes(gzipSync('{oops'), key),
    'a wrong colour': zip({ ...good, data: { ...good.data, projects: good.data.projects.map((p: object) => ({ ...p, color: 'red;background:url(//x)' })) } }),
    'a repeated task': zip({ ...good, data: { ...good.data, tasks: [...good.data.tasks, ...good.data.tasks] } }),
    'far too large': sealBytes(gzipSync(Buffer.alloc(60 * 1024 * 1024, 32)), key),
  };
  const setCopy = (document: Buffer) => sql('UPDATE synced_copies SET document=$1', [document]);
  await openWith(page, 'damaged', '/');
  const refusal = page.getByText('The synced tasks in your account are damaged too.');
  for (const [name, document] of Object.entries(bad)) await test.step(name, async () => {
    await setCopy(document);
    await page.reload();
    await expect(refusal).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use synced tasks' })).toHaveCount(0);
    expect(await storedText(page)).toBe('damaged');
  });
});

test('a backup imported after damage replaces the account and the other devices once sync is on', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await synced(a, 'alice', 'Newer online');
  await turnOnSync(b, 'alice');
  await expectSynced(b);

  await importWhileDamaged(a, 'From the backup', '2026-01-05T10:00:00.000Z');
  // Nothing is sent before sync is turned on, also after a reload. The button
  // shows that the sign-in was restored.
  await a.goto('/data');
  await expect(a.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect((await rows()).map(titlesIn)).toEqual([['Newer online']]);
  await askForSync(a);
  const dialog = a.getByRole('alertdialog', { name: 'Replace the tasks in your account?' });
  await expect(dialog).toContainText('Jan 5, 2026');
  await expect(dialog.getByRole('note')).toContainText('Those changes will be lost.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await isOff(a);
  await askForSync(a);
  await dialog.getByRole('button', { name: 'Replace and sync' }).click();
  await isOn(a);
  await expectSynced(a);
  expect((await rows()).map(titlesIn)).toEqual([['From the backup']]);
  await refreshing(b, () => expect.poll(() => storedTitles(b), { timeout: 25_000 }).toEqual(['From the backup']));
  expect(await storedTitles(a)).toEqual(['From the backup']);

  // It counts once. The next time, both can be combined as usual.
  await syncSwitch(a).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Turn off', exact: true }).click();
  await isOff(a);
  await askForSync(a);
  await expect(a.getByRole('dialog', { name: 'Your account already has synced tasks' })).toBeVisible();
});

test('after such an import, the tasks can be combined instead', async ({ newDevice }) => {
  const { page } = await newDevice();
  await synced(page, 'alice', 'Online');
  await importWhileDamaged(page, 'From the backup', new Date(Date.now() + 60_000).toISOString());
  await askForSync(page);
  const dialog = page.getByRole('alertdialog', { name: 'Replace the tasks in your account?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('note')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Other options' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Combine both' }).click();
  await expectSynced(page);
  expect(await storedTitles(page)).toEqual(['From the backup', 'Online']);
});
