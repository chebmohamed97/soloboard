import type { Page } from '@playwright/test';
import { board, oldBoard, card, column, columnNames, createProject, createTask, expect, expectSynced, keyOf, nav, onlineTasks, openWith, refreshing, sealContent, seedMember, seedProject, seedUser, signInWithKeys, sql, storedData, test, turnOnSync, watchErrors, websiteId } from '../helpers/test';

const headings = (page: Page) => page.locator('.board-columns [data-status] h2');
const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit columns' });
const nameOf = (page: Page, position: number) => page.getByLabel(`Name of column ${position}`);
const save = (page: Page) => editor(page).getByRole('button', { name: 'Save' }).click();
const editColumns = (page: Page) => page.getByRole('button', { name: 'Edit columns' }).click();
const website = async (page: Page) => (await storedData(page)).projects.find(p => p.id === websiteId)!;
const statuses = async (page: Page) => Object.fromEntries((await storedData(page)).tasks.map(t => [t.title, t.status]));

test('a project is created with its own columns, using the keyboard', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await page.getByRole('button', { name: 'Add project' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Book');
  await dialog.getByRole('button', { name: 'Customize' }).click();
  await nameOf(page, 1).fill('Ideas');
  await dialog.getByRole('button', { name: 'Delete Waiting' }).click();
  await nameOf(page, 3).fill('Published');
  await page.keyboard.press('Enter');
  await expect(nameOf(page, 4)).toBeFocused();
  await page.keyboard.type('Dropped');
  await dialog.getByRole('button', { name: 'Move Dropped up' }).press('Enter');
  await expect(dialog.getByRole('button', { name: 'Move Dropped up' })).toBeFocused();
  // Two columns with one name are refused.
  await nameOf(page, 2).fill('ideas');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Two columns have the same name.');
  await nameOf(page, 2).fill('Drafts');
  await dialog.getByRole('button', { name: 'Create project' }).click();

  await expect(headings(page)).toHaveText(['Ideas', 'Drafts', 'Dropped', 'Published']);
  await createTask(page, 'Chapter');
  await page.getByRole('button', { name: 'Mark Chapter as done' }).click();
  await expect(page.locator('[data-status=done] .task-title')).toHaveText(['Chapter']);
  await page.reload();
  await expect(headings(page)).toHaveText(['Ideas', 'Drafts', 'Dropped', 'Published']);

  // The default board takes no extra steps.
  await createProject(page, 'Plain');
  await expect(headings(page)).toHaveText(['To do', 'In progress', 'Waiting', 'Done']);
  expect(errors).toEqual([]);
});

test('columns are edited together, and tasks of a deleted one move', async ({ newDevice }) => {
  const { page } = await newDevice();
  // Stored by the previous version of the app.
  await openWith(page, oldBoard([{ title: 'A' }, { title: 'B', status: 'waiting' }, { title: 'C', status: 'waiting' }, { title: 'D', status: 'done' }]));
  await editColumns(page);
  await expect(page.getByLabel('Done column')).toHaveValue('done');
  await editor(page).getByRole('button', { name: 'Delete Waiting' }).click();
  await editor(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(column(page, 'waiting')).toHaveText(['B', 'C']);

  await editColumns(page);
  await editor(page).getByRole('button', { name: 'Delete Waiting' }).click();
  await editor(page).getByRole('button', { name: 'Delete In progress' }).click();
  await editor(page).getByLabel('Move 2 tasks from “Waiting” to').selectOption({ label: 'To do' });
  await editor(page).getByRole('button', { name: 'Move Done up' }).click();
  await save(page);
  await expect(editor(page)).toHaveCount(0);
  await expect(headings(page)).toHaveText(['Done', 'To do']);
  await expect(column(page, 'todo')).toHaveText(['A', 'B', 'C']);
  await page.reload();
  await expect(column(page, 'todo')).toHaveText(['A', 'B', 'C']);
  expect((await website(page)).columns.map(c => c.id)).toEqual(['done', 'todo']);
});

test('a board without a done column has no checkboxes, down to one column', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'A' }, { title: 'D', status: 'done' }]));
  await expect(page.getByRole('button', { name: 'Mark A as done' })).toBeVisible();
  await editColumns(page);
  await page.getByLabel('Done column').selectOption({ label: 'None' });
  await expect(editor(page)).toContainText('1 task will be open again');
  for (const name of ['Done', 'Waiting', 'In progress']) await editor(page).getByRole('button', { name: `Delete ${name}` }).click();
  await expect(editor(page).getByRole('button', { name: 'Delete To do' })).toBeDisabled();
  await save(page);
  await expect(headings(page)).toHaveText(['To do']);
  await expect(column(page, 'todo')).toHaveText(['A', 'D']);
  await expect(page.getByRole('button', { name: /^Mark/ })).toHaveCount(0);
});

test('on a phone the columns are stacked and can be edited', async ({ newDevice }) => {
  const { page } = await newDevice({ viewport: { width: 375, height: 700 }, hasTouch: true });
  await openWith(page, board([{ title: 'A' }]));
  await editColumns(page);
  await editor(page).getByRole('button', { name: 'Add column' }).click();
  await nameOf(page, 5).fill('Later');
  await save(page);
  await expect(headings(page)).toHaveText(['To do', 'In progress', 'Waiting', 'Done', 'Later']);
  const boxes = await Promise.all((await page.locator('.board-columns [data-status]').all()).map(c => c.boundingBox()));
  for (const [i, box] of boxes.entries()) {
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    if (i) expect(box!.y).toBeGreaterThan(boxes[i - 1]!.y);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('columns reach a synced device', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await openWith(a, board([{ title: 'A', status: 'waiting' }]));
  await turnOnSync(a, 'alice');
  await expectSynced(a);
  await turnOnSync(b, 'alice');
  await expectSynced(b);
  await b.goto(`/projects/${websiteId}`);
  await expect(column(b, 'waiting')).toHaveText(['A']);
  await a.goto(`/projects/${websiteId}`);
  await editColumns(a);
  await nameOf(a, 1).fill('Ideas');
  await editor(a).getByRole('button', { name: 'Delete Waiting' }).click();
  await save(a);
  await refreshing(b, () => expect(headings(b)).toHaveText(['Ideas', 'In progress', 'Done'], { timeout: 25_000 }));
  await expect.poll(() => statuses(b)).toEqual(await statuses(a));
});

test('the owner of a shared project edits its columns, a member only uses them', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const shared = await seedProject('alice', { name: 'Team', tasks: [{ title: 'A' }, { title: 'B', status: 'waiting' }] });
  await seedUser('bob');
  await seedMember('alice', shared.id, 'bob');
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await signInWithKeys(a, 'alice');
  await signInWithKeys(b, 'bob');
  await nav(a, 'Team').click();
  await nav(b, 'Team').click();
  await expect(card(b, 'B')).toBeVisible();
  await expect(b.getByRole('button', { name: 'Edit columns' })).toHaveCount(0);

  await editColumns(a);
  await nameOf(a, 1).fill('Ideas');
  await editor(a).getByRole('button', { name: 'Delete Waiting' }).click();
  await editor(a).getByLabel('Move 1 task from “Waiting” to').selectOption({ label: 'Ideas' });
  // A change from another device cannot be overwritten by an edit that did not know about it.
  const renamed = sealContent({ name: 'Team', columns: { ...columnNames, progress: 'Doing' } }, await keyOf(shared.id), 'project');
  await sql('UPDATE projects SET content=$2,version=version+1 WHERE id=$1', [shared.id, renamed]);
  await save(a);
  await expect(editor(a).getByRole('alert')).toBeVisible();
  await expect(nameOf(a, 2)).toHaveValue('Doing');
  await nameOf(a, 1).fill('Ideas');
  await editor(a).getByRole('button', { name: 'Delete Waiting' }).click();
  await editor(a).getByLabel('Move 1 task from “Waiting” to').selectOption({ label: 'Ideas' });
  await save(a);
  await expect(headings(a)).toHaveText(['Ideas', 'Doing', 'Done']);
  await expect(column(a, 'todo')).toHaveText(['A', 'B']);
  await refreshing(b, () => expect(headings(b)).toHaveText(['Ideas', 'Doing', 'Done'], { timeout: 25_000 }));
  await b.locator('.task-card', { hasText: 'B' }).dragTo(b.locator('[data-status=progress]'));
  await expect.poll(async () => (await onlineTasks(shared.id)).find(t => t.title === 'B')?.column).toBe('progress');
});
