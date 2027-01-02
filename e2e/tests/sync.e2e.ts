import { board, card, column, createProject, createTask, expect, expectSynced, interfere, nav, pickFile, refreshing, saveState, setUpKey, signIn, sql, startBackend, stopBackend, storedTitles, syncSwitch, test, turnOnSync, users, watchErrors } from '../helpers/test';
import type { Page } from '@playwright/test';

const copies = () => sql('SELECT owner_id FROM synced_copies');
async function rename(page: Page, from: string, to: string) {
  await card(page, from).click();
  await page.getByLabel('Task title').fill(to);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(card(page, to)).toBeVisible();
}
/** Two devices of alice that sync, both showing the project "Trip" with a task "Pack". */
async function twoDevices(newDevice: Parameters<Parameters<typeof test>[2]>[0]['newDevice']) {
  const first = await newDevice(), second = await newDevice();
  await createProject(first.page, 'Trip');
  await createTask(first.page, 'Pack');
  await turnOnSync(first.page, 'alice');
  await expectSynced(first.page);
  await turnOnSync(second.page, 'alice');
  await expectSynced(second.page);
  for (const { page } of [first, second]) { await nav(page, 'Trip').click(); await expect(card(page, 'Pack')).toBeVisible(); }
  return { first, second };
}

test('a change on one device appears on the other at once', async ({ newDevice }) => {
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  const errors = [watchErrors(a), watchErrors(b)];
  for (const [from, to, title] of [[a, b, 'Book train'], [b, a, 'Buy map']] as const) {
    await createTask(from, title);
    await expect(card(to, title)).toBeVisible({ timeout: 8_000 });
  }
  expect(errors).toEqual([[], []]);
});

test('without waiting for changes, one appears on the other device within 20 seconds', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  // As with a server that does not have this call. The reload ends the wait that has begun.
  for (const page of [a, b]) { await interfere(page, 'AwaitSyncedCopy', () => 'request'); await page.reload(); await expect(card(page, 'Pack')).toBeVisible(); await expectSynced(page); }
  await createTask(a, 'Book train');
  await expect(card(b, 'Book train')).toBeVisible({ timeout: 23_000 });
  await b.locator('.task-card', { hasText: 'Book train' }).dragTo(b.locator('[data-status=waiting]'));
  await expect(column(a, 'waiting')).toHaveText(['Book train'], { timeout: 23_000 });
  await a.goto('/data');
  await expect(syncSwitch(a)).toHaveAttribute('aria-checked', 'true');
});

test('offline edits on both devices converge, and a clash offers the other version', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { first, second } = await twoDevices(newDevice), a = first.page, b = second.page;
  await first.goOffline(); await second.goOffline();
  await createTask(a, 'From A');
  await createTask(b, 'From B');
  await rename(a, 'Pack', 'Pack early');
  await b.waitForTimeout(50);
  await rename(b, 'Pack', 'Pack late');
  await expect(saveState(a)).toHaveText('Offline, saved here');
  await first.goOnline();
  await expectSynced(a);
  await second.goOnline();
  await expectSynced(b);
  const notice = b.locator('.notice-bar', { hasText: 'changed on two devices' });
  await expect(notice).toContainText('Pack early');
  await b.reload();
  await expect(notice).toContainText('Pack early');
  await refreshing(a, () => expect.poll(() => storedTitles(a), { timeout: 25_000 }).toEqual(['From A', 'From B', 'Pack late']));
  await notice.getByRole('button', { name: 'Use the other version' }).click();
  await expect(notice).toHaveCount(0);
  for (const page of [a, b]) await refreshing(page, () => expect.poll(() => storedTitles(page), { timeout: 25_000 }).toEqual(['From A', 'From B', 'Pack early']));
});

test('lost requests, lost answers and a reload neither lose nor repeat a task', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  const fates = ['answer', 'request', 'answer'] as const;
  let calls = 0;
  await interfere(a, 'PutSyncedCopy', () => fates[calls++] ?? 'pass');
  await createTask(a, 'Once');
  await expect.poll(() => calls, { timeout: 20_000 }).toBeGreaterThan(0);
  await a.reload();
  await createTask(a, 'Twice');
  await refreshing(b, () => expect.poll(() => storedTitles(b), { timeout: 90_000 }).toEqual(['Once', 'Pack', 'Twice']));
  await expectSynced(a, 60_000);
  expect(await storedTitles(a)).toEqual(['Once', 'Pack', 'Twice']);
});

test('without the backend everything keeps working, and is sent when it is back', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  await stopBackend();
  await createTask(a, 'While away');
  await expect(saveState(a)).toHaveText('Uploading changes');
  await a.reload();
  await expect(card(a, 'While away')).toBeVisible();
  await startBackend();
  await refreshing(b, () => expect(card(b, 'While away')).toBeVisible({ timeout: 90_000 }));
});

test('clearing one browser, and turning sync off, leave the other device alone', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  await b.goto('/data');
  await b.getByRole('button', { name: 'Clear this browser' }).click();
  await expect(b.getByRole('alertdialog')).toContainText('your other devices');
  await b.getByRole('alertdialog').getByRole('button', { name: 'Clear this browser' }).click();
  await expect.poll(() => storedTitles(b)).toEqual([]);
  await a.reload();
  await expect(card(a, 'Pack')).toBeVisible();
  await expect(syncSwitch(b)).toHaveAttribute('aria-checked', 'false');

  // Starting again brings everything back.
  await turnOnSync(b);
  await expect.poll(() => storedTitles(b)).toEqual(['Pack']);
  await syncSwitch(b).click();
  await b.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(syncSwitch(b)).toHaveAttribute('aria-checked', 'false');
  await createTask(a, 'Only on A');
  await expectSynced(a);
  await b.waitForTimeout(3000);
  expect(await storedTitles(b)).toEqual(['Pack']);
});

test('deleting the synced copy leaves nothing in the account and every task in the browsers', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { first: { page: a }, second: { page: b } } = await twoDevices(newDevice);
  await a.goto('/data');
  await a.getByRole('button', { name: 'Delete synced copy' }).click();
  const dialog = a.getByRole('alertdialog', { name: 'Delete your synced copy?' });
  await dialog.getByRole('button', { name: 'Export a backup first' }).click();
  await expect(dialog.getByRole('status')).toHaveText(/^Exported soloboard-backup-/);
  await dialog.getByRole('button', { name: 'Delete synced copy' }).click();
  await expect(a.getByText('Your synced copy was deleted')).toBeVisible();
  await expect(syncSwitch(a)).toHaveAttribute('aria-checked', 'false');
  expect(await copies()).toEqual([]);
  await b.goto('/data');
  await refreshing(b, () => expect(b.getByText('the synced copy was deleted on another device')).toBeVisible({ timeout: 25_000 }));
  await expect(syncSwitch(b)).toHaveAttribute('aria-checked', 'false');
  await b.reload();
  await expect(b.getByText('the synced copy was deleted on another device')).toBeVisible();
  for (const page of [a, b]) expect(await storedTitles(page)).toEqual(['Pack']);
  expect(await copies()).toEqual([]);
  await b.locator('.notice-bar').getByRole('button', { name: 'Dismiss' }).click();
  await expect(b.locator('.notice-bar')).toHaveCount(0);
});

test('an open task that another device changes is not overwritten, and importing and signing out warn about sync', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { first, second: { page: b } } = await twoDevices(newDevice), a = first.page;
  await card(b, 'Pack').click();
  await b.getByLabel('Task title').fill('Pack typed here');
  await rename(a, 'Pack', 'Pack from A');
  await refreshing(b, () => expect(b.getByText('in another tab or on another device while you were editing')).toBeVisible({ timeout: 25_000 }));
  await expect(b.getByLabel('Task title')).toHaveValue('Pack typed here');
  await b.getByRole('button', { name: 'Save changes' }).click();
  await refreshing(a, () => expect.poll(() => storedTitles(a), { timeout: 25_000 }).toEqual(['Pack typed here']));

  await a.goto('/data');
  const now = new Date().toISOString();
  const data = JSON.parse(board([{ title: 'Imported' }]));
  await pickFile(a, { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'soloboard-backup', schemaVersion: 2, exportedAt: now, data: { projects: data.projects, tasks: data.tasks } })) });
  await expect(a.getByText('Sync is on, so the result reaches every device you sync.')).toBeVisible();
  await a.getByRole('button', { name: 'Cancel' }).click();

  await first.goOffline();
  await nav(a, 'Trip').click();
  await createTask(a, 'Not uploaded');
  await a.locator('.status-row').click();
  await a.getByRole('button', { name: 'Sign out' }).click();
  await expect(a.getByRole('alertdialog')).toContainText('your other devices do not have them yet');
});

test('a browser with its own tasks chooses between combining and replacing', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { first: { page: a } } = await twoDevices(newDevice);
  const { page: c } = await newDevice(), { page: d } = await newDevice();
  for (const page of [c, d]) { await nav(page, 'Workspace').click(); await createTask(page, 'Mine'); await turnOnSync(page, 'alice'); }
  const choice = d.getByRole('dialog', { name: 'Your account already has synced tasks' });
  await expect(choice).toContainText('1 project and 1 task');
  await expect(choice.getByRole('radio', { name: /Combine both/ })).toBeChecked();
  await choice.getByRole('radio', { name: /Use the synced tasks only/ }).check();
  await choice.getByRole('button', { name: 'Use the synced tasks only' }).click();
  await d.getByRole('alertdialog').getByRole('button', { name: 'Replace tasks' }).click();
  await expect.poll(() => storedTitles(d)).toEqual(['Pack']);
  await c.getByRole('dialog').getByRole('button', { name: 'Combine both' }).click();
  for (const page of [a, c, d]) await refreshing(page, () => expect.poll(() => storedTitles(page), { timeout: 25_000 }).toEqual(['Mine', 'Pack']));
});

test('another account never gets the tasks without asking', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page } = await newDevice();
  await createProject(page, 'Trip');
  await createTask(page, 'Pack');
  await turnOnSync(page, 'alice');
  await expectSynced(page);
  await createTaskOffline(page);
  await page.goto('/data');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
  await expect(saveState(page)).toHaveText('Saved in this browser');
  await page.goto('/data');
  await expect(page.getByText('You are signed out, so sync is paused')).toBeVisible();

  await signIn(page, 'carol');
  await page.goto('/data');
  await expect(page.getByText('synced with another account')).toBeVisible();
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await page.waitForTimeout(3000);
  expect(await sql('SELECT 1 FROM synced_copies WHERE owner_id=$1', [users.carol.id])).toEqual([]);

  await page.getByRole('button', { name: 'Sync them with this account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on sync' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Use this account' }).click();
  await setUpKey(page);
  await expect(syncSwitch(page)).toHaveAttribute('aria-checked', 'true');
  expect(await copies()).toHaveLength(2);
  expect(await storedTitles(page)).toContain('Pack');
});
async function createTaskOffline(page: Page) {
  await page.context().setOffline(true);
  await nav(page, 'Trip').click();
  await createTask(page, 'Not uploaded');
  await nav(page, 'Home').click();
  await page.locator('.status-row').click();
  await page.context().setOffline(false);
  await expectSynced(page);
}
