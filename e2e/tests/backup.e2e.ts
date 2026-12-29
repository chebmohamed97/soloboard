import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { board, completeSignIn, createProject, createTask, expect, expectSignedIn, expectSynced, keycloakUrl, openWith, readSession, encryptionKey, saveState, seal, sealBytes, setUpKey, signIn, sql, startBackend, stopBackend, storedText, storedTitles, syncSwitch, test, turnOnSync, unseal, users, watchErrors, watchOnlineCalls, type UserName } from '../helpers/test';

type Row = { id: string; owner_id: string; project_count: number; task_count: number; document: Buffer };
const rows = () => sql<Row>('SELECT * FROM backups ORDER BY day');
const contentOf = (row: Row) => unseal(row.document, encryptionKey((Object.keys(users) as UserName[]).find(name => users[name].id === row.owner_id)!));
const titlesIn = (row: Row): string[] => contentOf(row).data.tasks.map((t: { title: string }) => t.title).sort();
const isOn = (page: Page) => expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'true');
const restoreButtons = (page: Page) => page.getByRole('button', { name: /^Restore the backup of/ });
/** Makes the backup of today look like the one of yesterday. */
const ageBackup = () => sql("UPDATE backups SET day=day-1,updated_at=updated_at-interval '1 day'");

/** A device with one project and one task, synced and so backed up. */
async function backedUp(page: Page, name: UserName, title: string) {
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

test('turning on sync and backup carries on after signing in, and makes a backup', async ({ newDevice }) => {
  const { page } = await newDevice(), errors = watchErrors(page);
  await createProject(page, 'Trip');
  await createTask(page, 'Pack bags');
  await page.goto('/data');
  await page.getByRole('button', { name: 'Sync and back up' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sync and backup' });
  await expect(dialog).toContainText('Only your devices can read it.');
  await expect(dialog).toContainText('the last seven days');
  await dialog.getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await completeSignIn(page, 'alice');
  await setUpKey(page);

  await expect(page.getByText('Sync and backup are on', { exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/data');
  await isOn(page);
  await expect(saveState(page)).toHaveText('Synced');
  await expect(restoreButtons(page)).toHaveCount(1);
  await expect(page.locator('.backup-list')).toContainText('1 task');
  const [row, ...others] = await rows();
  expect(others).toEqual([]);
  expect(row).toMatchObject({ owner_id: users.alice.id, task_count: 1 });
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
  await page.getByRole('button', { name: 'Sync and back up' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await page.waitForURL(url => url.href.startsWith(keycloakUrl));
  await page.goto('/data');
  await expect(page.getByRole('button', { name: 'Sync and back up' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in only' }).click();
  await completeSignIn(page, 'alice');
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('There are no backups in this account yet.')).toBeVisible();
  expect(await rows()).toEqual([]);
});

test('each day keeps one backup, and an earlier one brings back what was deleted', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await backedUp(a, 'alice', 'Kept');
  await ageBackup();
  await createTask(a, 'Second');
  await expect.poll(async () => (await rows()).map(titlesIn)).toEqual([['Kept'], ['Kept', 'Second']]);
  await createTask(a, 'Third');
  await expect.poll(async () => (await rows()).map(titlesIn)).toEqual([['Kept'], ['Kept', 'Second', 'Third']]);

  // The other device only signs in, and restores without syncing.
  await signIn(b, 'alice');
  await b.goto('/data');
  await b.getByRole('button', { name: 'Show 1 older' }).click();
  await expect(restoreButtons(b)).toHaveCount(2);
  await restoreButtons(b).last().click();
  await setUpKey(b);
  await b.getByRole('dialog', { name: 'Restore a backup' }).getByRole('button', { name: 'Add to my tasks' }).click();
  await expect.poll(() => storedTitles(b)).toEqual(['Kept']);
  await expect(syncSwitch(b)).toHaveAttribute('aria-checked', 'false');
  expect(await storedTitles(a)).toEqual(['Kept', 'Second', 'Third']);
  await b.getByRole('button', { name: 'Undo import' }).click();
  await expect.poll(() => storedTitles(b)).toEqual([]);

  // Where sync is on, the result is uploaded.
  await a.goto('/data');
  await a.getByRole('button', { name: 'Show 1 older' }).click();
  await restoreButtons(a).last().click();
  await a.getByRole('radio').nth(1).check();
  await a.getByRole('dialog').getByRole('button', { name: 'Replace everything' }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Replace everything' }).click();
  await expect.poll(() => storedTitles(a)).toEqual(['Kept']);
  await expect.poll(async () => (await rows()).map(titlesIn)).toEqual([['Kept'], ['Kept']]);
});

test('turning it off keeps the backups', async ({ newDevice }) => {
  const { page } = await newDevice();
  await backedUp(page, 'alice', 'Kept');
  await syncSwitch(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(page.getByText('Sync and backup are off on this device')).toBeVisible();
  await expect(restoreButtons(page)).toHaveCount(1);
  expect((await rows()).map(titlesIn)).toEqual([['Kept']]);
  await createTask(page, 'Only here');
  await page.waitForTimeout(3000);
  expect((await rows()).map(titlesIn)).toEqual([['Kept']]);
  expect(await storedTitles(page)).toEqual(['Kept', 'Only here']);
});

test('signing out keeps the tasks, or removes them after a warning', async ({ newDevice }) => {
  const device = await newDevice(), { page } = device;
  await backedUp(page, 'alice', 'Kept');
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
  await expect(page.getByText('Welcome to SoloBoard')).toBeVisible();
  expect(await storedTitles(page)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('soloboard-device'))).toBeNull();
  expect((await rows()).map(titlesIn)).toEqual([['Kept', 'Not uploaded']]);
});

test('signing out works offline and when the sign-in service does not answer', async ({ newDevice }) => {
  const device = await newDevice(), { page } = device;
  await backedUp(page, 'alice', 'Kept');
  await device.goOffline();
  await expect(saveState(page)).toHaveText('Offline, saved here');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOutHere(page);
  await expect(page.getByText('sync and backup are paused')).toBeVisible();
  expect(await storedTitles(page)).toEqual(['Kept']);
  await device.goOnline();

  await page.getByRole('button', { name: /^(Sign in|Continue with)/ }).click();
  await completeSignIn(page, 'alice');
  await isOn(page);
  await page.route(`${keycloakUrl}/**`, () => undefined);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOutHere(page);
  await expect(page.getByText('sync and backup are paused')).toBeVisible({ timeout: 15_000 });
});

test('changes wait while the backend is down and are uploaded when it is back', async ({ newDevice }) => {
  test.setTimeout(120_000);
  // The clock moves on by 26 hours below, and the server only takes a day that is
  // at most one off from its own. Here that holds whatever time the test runs at.
  const { page } = await newDevice({ timezoneId: 'Etc/GMT+12' });
  await page.clock.install();
  await backedUp(page, 'alice', 'Before');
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

test('nothing personal is sent while sync and backup are off', async ({ newDevice }) => {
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
  await expect(page.getByText('There are no backups in this account yet.')).toBeVisible();
  await createTask(page, 'More private words');
  await page.clock.fastForward(10 * 60_000);
  await page.waitForTimeout(500);
  expect(sent.some(text => /private/i.test(decodeURIComponent(text.replace(/%(?![\da-f]{2})/gi, '%25'))))).toBe(false);
  expect(calls.filter(url => url.includes('PutSyncedCopy'))).toEqual([]);
  expect(await rows()).toEqual([]);
});

test('a backup that was tampered with is refused and changes nothing', async ({ newDevice }) => {
  const { page } = await newDevice();
  await backedUp(page, 'alice', 'Mine');
  await expect(saveState(page)).toHaveText('Synced');
  const before = await storedText(page);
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
  for (const [name, document] of Object.entries(bad)) await test.step(name, async () => {
    await sql('UPDATE backups SET document=$1 WHERE id=$2', [document, row.id]);
    await page.getByRole('button', { name: /^Restore the backup/ }).click();
    const refusal = page.getByRole('alertdialog', { name: 'This backup cannot be opened' });
    await expect(refusal).toContainText('Your tasks have not been changed.');
    await refusal.getByRole('button', { name: 'Close' }).click();
    expect(await storedText(page)).toBe(before);
  });
});

test('downloading and deleting backups', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'One' }]), '/data');
  await turnOnSync(page, 'alice');
  await expectSynced(page);
  await sql("INSERT INTO backups(id,owner_id,day,updated_at,project_count,task_count,document,key_id) SELECT md5(id::text)::uuid,owner_id,day-1,updated_at-interval '1 day',project_count,task_count,document,key_id FROM backups");
  await page.reload();
  const list = page.locator('.backup-list');
  await list.getByRole('button', { name: 'Show 1 older' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);

  const [file] = await Promise.all([page.waitForEvent('download'), list.getByRole('button', { name: /^Download/ }).first().click()]);
  expect(file.suggestedFilename()).toMatch(/^soloboard-backup-\d{4}-\d\d-\d\d\.json$/);

  await list.getByRole('button', { name: /^Delete the backup/ }).last().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete backup' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  expect(await rows()).toHaveLength(1);

  await page.getByRole('button', { name: 'Delete all backups' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete all backups' }).click();
  await expect(page.getByText('There are no backups in this account yet.')).toBeVisible();
  expect(await rows()).toEqual([]);
  await isOn(page);
  expect(await storedTitles(page)).toEqual(['One']);
  await expectSignedIn(page, 'alice');
});

test('damaged tasks are replaced by an online backup only when that is confirmed', async ({ newDevice }) => {
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await backedUp(a, 'alice', 'Safe online');

  await openWith(b, 'damaged', '/');
  await b.getByRole('listitem').getByRole('button', { name: 'Sign in' }).click();
  await completeSignIn(b, 'alice');
  await expect(b.getByRole('heading', { name: 'Your tasks could not be read' })).toBeVisible();
  await expect(b.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  await restoreButtons(b).click();
  await setUpKey(b);
  await expect(b.getByRole('button', { name: 'Use this backup' })).toBeVisible();
  expect(await storedText(b)).toBe('damaged');
  await b.getByRole('button', { name: 'Use this backup' }).click();
  await expect(b.getByText(/^Restored/)).toBeVisible();
  expect(await storedTitles(b)).toEqual(['Safe online']);

  // Starting empty where the backup came from does not overwrite it either.
  await openWith(a, 'damaged', '/');
  await a.getByRole('button', { name: 'Start empty' }).click();
  await a.getByRole('button', { name: 'Delete and start empty' }).click();
  await createProject(a, 'New start');
  await createTask(a, 'After the damage');
  await a.waitForTimeout(3000);
  expect((await rows()).map(titlesIn)).toEqual([['Safe online']]);
});

test('another account sees no backups, and none is restored into the tasks of another one', async ({ newDevice }) => {
  const { page } = await newDevice(), { page: other } = await newDevice();
  await backedUp(page, 'alice', 'Belongs to Alice');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signOut(page);
  await signIn(page, 'bob');
  await page.goto('/data');
  await expect(page.getByText('There are no backups in this account yet.')).toBeVisible();

  await backedUp(other, 'bob', 'Belongs to Bob');
  await page.reload();
  await restoreButtons(page).click();
  await expect(page.getByRole('alertdialog', { name: 'This backup cannot be opened' })).toContainText('belong to another account');
  expect(await storedTitles(page)).toEqual(['Belongs to Alice']);
});

test('the welcome leads to the online backups', async ({ newDevice }) => {
  const { page } = await newDevice();
  await signIn(page, 'alice');
  await page.goto('/');
  await page.getByRole('button', { name: 'Restore an online backup' }).click();
  await expect(page).toHaveURL(/\/data$/);
  await expect(page.getByRole('heading', { name: 'Your online backups' })).toBeVisible();
});
