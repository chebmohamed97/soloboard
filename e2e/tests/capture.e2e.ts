import type { Page } from '@playwright/test';
import { board, card, column, expect, openWith, storedData, test } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const search = (page: Page) => page.getByRole('combobox', { name: 'Search or add a task' });
const results = (page: Page) => page.getByRole('listbox', { name: 'Results' }).getByRole('option');

test('N opens a new task, but not while typing or in a dialog', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'First' }]));
  await card(page, 'First').waitFor();
  await page.keyboard.press('n');
  await expect(dialog(page).getByLabel('Project', { exact: true }).locator('option:checked')).toHaveText('Website');
  await expect(page.getByLabel('Task title')).toHaveValue('');
  await page.keyboard.type('new');
  await expect(page.getByLabel('Task title')).toHaveValue('new');
  await page.getByRole('button', { name: 'Create task' }).click();
  await expect(card(page, 'new')).toBeVisible();

  await search(page).click();
  await page.keyboard.press('n');
  await expect(search(page)).toHaveValue('n');
  await expect(dialog(page)).toHaveCount(0);
  await search(page).fill('');
  await search(page).blur();
  await page.keyboard.press('Control+n');
  await expect(dialog(page)).toHaveCount(0);
});

test('the search box finds projects and tasks, and adds what was typed', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }, { title: 'Done already', status: 'done' }]));
  await card(page, 'Write text').waitFor();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Buy milk');
  await expect(results(page)).toHaveText([/Add “Buy milk”\s*New task in Website/]);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Added to “Website”')).toBeVisible();
  await expect(column(page, 'todo')).toHaveText(['Write text', 'Buy milk']);
  // Ready for the next one.
  await expect(search(page)).toHaveValue('');
  await expect(search(page)).toBeFocused();

  // A match comes first, so Enter opens it instead of adding.
  await page.keyboard.type('write');
  await expect(results(page)).toHaveText([/Write text/, /Add “write”/]);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Task title')).toHaveValue('Write text');
  await page.keyboard.press('Escape');

  await search(page).fill('worksp');
  await expect(results(page).first()).toContainText('Tasks without a project');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Workspace' })).toBeVisible();
  expect((await storedData(page)).tasks).toHaveLength(3);
});

test('links in a description open, and the text around them can be edited', async ({ newDevice }) => {
  const { page } = await newDevice();
  const description = 'See https://example.com/a?b=1. Not javascript:alert(1)';
  await openWith(page, board([{ title: 'With link', description }, { title: 'Without', description: 'Only text' }]));
  await page.context().route('https://example.com/**', route => route.fulfill({ body: 'Elsewhere' }));
  await card(page, 'With link').click();
  const links = dialog(page).getByRole('link');
  await expect(links).toHaveText(['https://example.com/a?b=1']);
  await expect(links).toHaveAttribute('rel', 'noopener noreferrer');
  const [opened] = await Promise.all([page.waitForEvent('popup'), links.click()]);
  await expect(opened).toHaveURL('https://example.com/a?b=1');
  await opened.close();

  // Still the text to read, until it is edited.
  const text = dialog(page).getByRole('textbox', { name: 'Description' });
  await expect(text).toHaveCount(0);
  await dialog(page).getByRole('group', { name: /^Description/ }).focus();
  await page.keyboard.press('Enter');
  await expect(text).toBeFocused();
  await page.keyboard.type(' more');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await storedData(page)).tasks[0].description).toBe(`${description} more`);

  await card(page, 'With link').click();
  await dialog(page).getByText('Not javascript').click({ position: { x: 2, y: 5 } });
  await expect(text).toBeFocused();
  await page.keyboard.press('Escape');
  await card(page, 'Without').click();
  await expect(text).toHaveValue('Only text');
});
