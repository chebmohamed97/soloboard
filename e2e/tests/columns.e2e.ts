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

test('the sub-tasks of a finished task open and close on its card', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  const step = (id: string, title: string) => ({ id, title, done: false });
  await openWith(page, board([{ title: 'Open', subtasks: [step('a', 'Open step')] }, { title: 'Finished', status: 'done', subtasks: [step('b', 'First step'), step('c', 'Second step')] }]));
  const steps = page.locator('[data-status=done] .card-steps'), toggle = page.getByRole('button', { name: /sub-tasks done$/ });
  // Only finished tasks have the button. The others always show the list.
  await expect(page.getByRole('checkbox', { name: 'Open step' })).toBeVisible();
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveText('0/2');
  await expect(steps).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('checkbox', { name: 'First step' }).click();
  await expect(toggle).toHaveText('1/2');
  await expect(page.getByRole('checkbox', { name: 'First step' })).toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toggle.press('Enter');
  await expect(steps).toHaveCount(0);

  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveText('1/2');
  await expect(steps).toHaveCount(0);

  await page.getByRole('button', { name: 'Move Finished back to To do' }).click();
  await expect(page.getByRole('checkbox', { name: 'Second step' })).toBeVisible();
  await expect(toggle).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the done column shows the newest tasks, and the rest in a pile', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  const pile = page.getByRole('button', { name: /older tasks$/ }), stored = async () => (await storedData(page)).tasks.filter(t => t.status === 'done').sort((a, b) => a.order - b.order).map(t => t.title).join(' ');
  await openWith(page, board([{ title: 'New' }, ...[1, 2, 3, 4, 5, 6].map(n => ({ title: `D${n}`, status: 'done', order: n }))]));
  // One older task is no pile.
  await expect(pile).toHaveCount(0);
  await expect(column(page, 'done')).toHaveText(['D6', 'D5', 'D4', 'D3', 'D2', 'D1']);

  await page.getByRole('button', { name: 'Mark New as done' }).click();
  await expect(column(page, 'done')).toHaveText(['New', 'D6', 'D5', 'D4', 'D3']);
  await expect(pile).toHaveText('2 older tasks');
  await expect(page.locator('[data-status=done] .count')).toHaveText('7');
  await pile.click();
  await expect(column(page, 'done')).toHaveText(['New', 'D6', 'D5', 'D4', 'D3', 'D2', 'D1']);

  // Up and down are as on the screen, also across the edge of the pile.
  await page.getByRole('button', { name: 'Task actions for D2', exact: true }).click();
  await page.getByRole('button', { name: 'Move up' }).click();
  await expect(column(page, 'done')).toHaveText(['New', 'D6', 'D5', 'D4', 'D2', 'D3', 'D1']);
  const task = (title: string) => page.locator('.task-card', { hasText: title });
  await task('D1').dragTo(task('New'), { targetPosition: { x: 60, y: 4 } });
  await expect(column(page, 'done')).toHaveText(['D1', 'New', 'D6', 'D5', 'D4', 'D2', 'D3']);
  expect(await stored()).toBe('D3 D2 D4 D5 D6 New D1');

  // Dropped on the closed pile, a card is the first one in it.
  await pile.click();
  await expect(column(page, 'done')).toHaveText(['D1', 'New', 'D6', 'D5', 'D4']);
  await createTask(page, 'Other');
  await task('Other').dragTo(pile);
  await expect(pile).toHaveText('3 older tasks');
  expect(await stored()).toBe('D3 D2 Other D4 D5 D6 New D1');

  // The list has the same order, with a line instead of the pile. It starts closed.
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const rows = page.locator('.task-rows .task-row-title');
  await expect(rows).toHaveText(['D1', 'New', 'D6', 'D5', 'D4']);
  await pile.click();
  await expect(rows).toHaveText(['D1', 'New', 'D6', 'D5', 'D4', 'Other', 'D2', 'D3']);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(pile).toHaveAttribute('aria-expanded', 'false');

  // The number belongs to the project, and is kept.
  await editColumns(page);
  await expect(page.getByLabel('Finished tasks to show')).toHaveValue('5');
  await page.getByLabel('Finished tasks to show').selectOption({ label: 'All' });
  await save(page);
  await expect(pile).toHaveCount(0);
  await expect(column(page, 'done')).toHaveCount(8);
  await page.reload();
  await expect(column(page, 'done')).toHaveCount(8);
  expect((await website(page)).columns.find(c => c.done)?.shown).toBe('all');
  await editColumns(page);
  await page.getByLabel('Done column').selectOption({ label: 'None' });
  await expect(page.getByLabel('Finished tasks to show')).toHaveCount(0);
  expect(errors).toEqual([]);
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
  await a.getByLabel('Finished tasks to show').selectOption({ label: '10 newest' });
  await save(a);
  await expect(headings(a)).toHaveText(['Ideas', 'Doing', 'Done']);
  await expect(column(a, 'todo')).toHaveText(['A', 'B']);
  await refreshing(b, () => expect(headings(b)).toHaveText(['Ideas', 'Doing', 'Done'], { timeout: 25_000 }));
  // The number is kept online.
  await a.reload();
  await editColumns(a);
  await expect(a.getByLabel('Finished tasks to show')).toHaveValue('10');
  await editor(a).getByRole('button', { name: 'Cancel' }).click();
  await b.locator('.task-card', { hasText: 'B' }).dragTo(b.locator('[data-status=progress]'));
  await expect.poll(async () => (await onlineTasks(shared.id)).find(t => t.title === 'B')?.column).toBe('progress');
});
