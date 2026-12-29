import type { Page } from '@playwright/test';
import { board, card, expect, expectSynced, nav, openWith, refreshing, storedData, test, turnOnSync } from '../helpers/test';

type StoredNote = { id: string; title: string; text: string };
const notesIn = async (page: Page) => ((await storedData(page) as unknown as { notes: StoredNote[] }).notes);
const now = new Date().toISOString();
const note = (title: string, text = '') => ({ id: title.toLowerCase(), title, text, version: 1, createdAt: now, updatedAt: now });
const start = (...notes: ReturnType<typeof note>[]) => board([{ title: 'First' }], { schemaVersion: 3, notes });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Note' });
const expanded = (page: Page) => page.getByRole('region', { name: 'Note' });
const unsaved = (page: Page) => page.getByRole('alertdialog', { name: 'Unsaved changes' });
const row = (page: Page, title: string) => page.getByRole('main').getByRole('listitem').filter({ hasText: title });
const text = (page: Page) => page.getByRole('textbox', { name: 'Text' });

test('a note is written, found, edited and deleted without an account', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'First' }]), '/notes');
  await expect(page).toHaveTitle('Notes · SoloBoard');
  await expect(page.getByRole('heading', { name: 'No notes yet' })).toBeVisible();
  await page.getByRole('button', { name: 'New note' }).click();
  await expect(page.getByLabel('Note title')).toBeFocused();
  await page.keyboard.type('Ideas');
  await page.keyboard.press('Enter');
  await page.keyboard.type('See https://example.com/a');
  await page.getByRole('button', { name: 'Create note' }).click();
  await expect(row(page, 'Ideas')).toContainText(/See https:\/\/example.com\/a.*Today, \d\d:\d\d/);

  await page.reload();
  await row(page, 'Ideas').click();
  await expect(page.getByRole('link', { name: 'https://example.com/a' })).toHaveAttribute('rel', 'noopener noreferrer');
  await page.getByLabel('Note title').fill('Good ideas');
  await page.getByRole('button', { name: 'Undo edits' }).click();
  await expect(page.getByLabel('Note title')).toHaveValue('Ideas');
  await page.getByLabel('Note title').fill('Good ideas');
  await page.keyboard.press('Control+Enter');
  await expect(row(page, 'Good ideas')).toBeVisible();

  await nav(page, 'Website').click();
  await page.getByRole('combobox').fill('example.com');
  await page.getByRole('option', { name: 'Good ideas' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete note' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await notesIn(page)).toEqual([]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await notesIn(page)).map(n => n.title)).toEqual(['Good ideas']);
});

test('an expanded note leaves the rest of the app usable and loses nothing that was typed', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, start(note('Plan', 'Old'), note('Other')), '/notes');
  await row(page, 'Plan').click();
  await text(page).fill('Typed');
  await page.getByRole('button', { name: 'Expand' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(text(page)).toHaveValue('Typed');
  await expect(page.getByRole('button', { name: 'Make smaller' })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Notes' })).toBeHidden();
  expect((await notesIn(page))[0].text).toBe('Old');

  // N is a letter here, and a new task goes on top.
  await text(page).press('End');
  await page.keyboard.type(' n');
  await expect(text(page)).toHaveValue('Typed n');
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByLabel('Task title').fill('From the note');
  await page.getByRole('button', { name: 'Create task' }).click();
  await expect(text(page)).toHaveValue('Typed n');

  // Leaving asks first, in every way.
  await nav(page, 'Website').click();
  await unsaved(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await page.getByRole('combobox').fill('other');
  await page.getByRole('option', { name: 'Other Note' }).click();
  await expect(unsaved(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(unsaved(page)).toHaveCount(0);
  await expect(text(page)).toHaveValue('Typed n');
  await text(page).press('Escape');
  await expect(unsaved(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await nav(page, 'Website').click();
  await unsaved(page).getByRole('button', { name: 'Save' }).click();
  await expect(card(page, 'First')).toBeVisible();
  await expect(expanded(page)).toHaveCount(0);
  expect((await notesIn(page))[0].text).toBe('Typed n');

  // Every note opens small, and Escape closes an expanded one without edits.
  await page.goBack();
  await row(page, 'Plan').click();
  await dialog(page).getByRole('button', { name: 'Expand' }).click();
  await page.keyboard.press('Escape');
  await expect(expanded(page)).toHaveCount(0);
  await expect(row(page, 'Plan')).toBeVisible();
  await nav(page, 'Website').click();
  await nav(page, 'Notes').click();
  await row(page, 'Plan').click();
  await page.getByRole('button', { name: 'Expand' }).click();
  await page.goBack();
  await expect(card(page, 'First')).toBeVisible();
  await expect(expanded(page)).toHaveCount(0);
});

test('an open note takes over a change from another tab', async ({ newDevice }) => {
  const { page, context } = await newDevice();
  await openWith(page, start(note('Plan', 'Old')), '/notes');
  await row(page, 'Plan').click();
  await text(page).fill('Mine');
  const other = await context.newPage();
  await other.goto('/notes');
  await row(other, 'Plan').click();
  await other.getByLabel('Note title').fill('New plan');
  await other.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('Note title')).toHaveValue('New plan');
  await expect(text(page)).toHaveValue('Mine');
  await row(other, 'New plan').click();
  await text(other).fill('Theirs');
  await other.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('You changed the text in another tab');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await notesIn(page))[0]).toMatchObject({ title: 'New plan', text: 'Mine' });
});

test('notes sync, and one edited on two devices is kept twice', async ({ newDevice }) => {
  const one = await newDevice(), two = await newDevice();
  await openWith(one.page, start(note('Plan', 'Old')), '/notes');
  await turnOnSync(one.page, 'alice');
  await expectSynced(one.page);
  await turnOnSync(two.page, 'alice');
  await expectSynced(two.page);
  await two.page.goto('/notes');
  await expect(row(two.page, 'Plan')).toBeVisible();
  await one.page.goto('/notes');
  await one.goOffline();
  for (const [device, typed] of [[one, 'From one'], [two, 'From two']] as const) {
    await row(device.page, 'Plan').click();
    await text(device.page).fill(typed);
    await device.page.getByRole('button', { name: 'Save changes' }).click();
    await expect(row(device.page, typed)).toBeVisible();
  }
  await one.goOnline();
  for (const { page } of [one, two]) {
    await refreshing(page, () => expect(row(page, 'Plan')).toHaveCount(2));
    expect((await notesIn(page)).map(n => n.text).sort()).toEqual(['From one', 'From two']);
  }
});
