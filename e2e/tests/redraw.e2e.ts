import type { Page } from '@playwright/test';
import { board, card, column, expect, giveSeededKeys, nav, openWith, seedProject, signIn, test, users, watchErrors, websiteId } from '../helpers/test';

// Cards and rows are only drawn again when they change. These tests are about
// that, and about what could stay on screen by mistake because of it.

const task = (page: Page, title: string) => page.locator('.task-card, .task-row', { hasText: title });
// React gives an element new props each time that what contains it is drawn.
const remember = (page: Page) => page.evaluate(() => {
  const seen = new Map([...document.querySelectorAll<HTMLElement>('[data-card]')].map(element => [element, Object.entries(element).find(([key]) => key.startsWith('__reactProps'))![1]]));
  Object.assign(window, { redrawn: () => [...document.querySelectorAll<HTMLElement>('[data-card]')].filter(element => Object.entries(element).find(([key]) => key.startsWith('__reactProps'))![1] !== seen.get(element)).map(element => element.querySelector('.task-title, .task-row-title')!.textContent) });
});
const redrawn = (page: Page) => page.evaluate(() => (window as unknown as { redrawn: () => string[] }).redrawn());
const day = (offset: number) => `2027-03-${String(10 + offset).padStart(2, '0')}`;

for (const [name, path] of [['the board', `/projects/${websiteId}`], ['the list', `/projects/${websiteId}?view=list`], ['My tasks', '/my-tasks']]) {
  test(`typing and small changes leave the other tasks of ${name} alone`, async ({ newDevice }) => {
    const { page, context } = await newDevice();
    await openWith(page, board([{ title: 'First', due: '2030-01-01' }, { title: 'Second' }, { title: 'Third' }]), path);
    await expect(task(page, 'First')).toBeVisible();
    await remember(page);
    await task(page, 'Second').locator('.task-title, .task-row-main').click();
    await page.getByLabel('Task title').press('End');
    await page.getByLabel('Task title').pressSequentially(' one');
    expect(await redrawn(page)).toEqual([]);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(task(page, 'Second one')).toBeVisible();
    expect(await redrawn(page)).toEqual(['Second one']);

    // Another tab writes everything again, and only one task differs.
    const other = await context.newPage();
    await other.goto(`/projects/${websiteId}`);
    await remember(page);
    await card(other, 'Third').click();
    await other.getByLabel('Task title').fill('Third elsewhere');
    await other.getByRole('button', { name: 'Save changes' }).click();
    await expect(task(page, 'Third elsewhere')).toBeVisible();
    expect(await redrawn(page)).toEqual(['Third elsewhere']);
    await task(page, 'Third elsewhere').locator('.task-title, .task-row-main').click();
    await expect(page.getByLabel('Task title')).toHaveValue('Third elsewhere');
  });
}

test('a card that was not drawn again acts on what is there now', async ({ newDevice }) => {
  const { page, context } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([{ title: 'A' }, { title: 'B', subtasks: [{ id: 's1', title: 'Step 1', done: false }, { id: 's2', title: 'Step 2', done: false }] }, { title: 'C' }]));
  await page.locator('.task-card').nth(2).dragTo(page.locator('.task-card').first(), { targetPosition: { x: 60, y: 4 } });
  await expect(column(page, 'todo')).toHaveText(['C', 'A', 'B']);
  // Its place in the column is the new one.
  await page.getByRole('button', { name: 'Task actions for A' }).click();
  await page.getByRole('button', { name: 'Move up' }).click();
  await expect(column(page, 'todo')).toHaveText(['A', 'C', 'B']);
  await page.getByRole('button', { name: 'Task actions for B' }).click();
  await expect(page.getByRole('button', { name: 'Move down' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.task-menu')).toHaveCount(0);

  // Quick ticks are all kept, in this tab and the other one.
  const other = await context.newPage();
  await other.goto(`/projects/${websiteId}`);
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('.card-steps input').forEach(box => box.click()));
  for (const tab of [page, other]) await expect(tab.locator('.card-steps input:checked')).toHaveCount(2);
  await other.getByRole('checkbox', { name: 'Step 1' }).uncheck();
  await expect(page.locator('.card-steps input:checked')).toHaveCount(1);

  // Undo puts a task back where it is now, not where it was at first.
  await page.getByRole('button', { name: 'Mark C as done' }).click();
  await expect(column(other, 'done')).toHaveText(['C']);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(column(page, 'todo')).toHaveText(['A', 'C', 'B']);
  expect(errors).toEqual([]);
});

test('due dates, notes and the greeting follow the day', async ({ newDevice }) => {
  const { page } = await newDevice({ timezoneId: 'America/New_York' });
  await page.clock.install({ time: new Date(`${day(0)}T23:58:00-05:00`) });
  const edited = new Date(`${day(0)}T21:30:00-05:00`).toISOString();
  await openWith(page, board([{ title: 'Late', due: day(0) }, { title: 'Soon', due: day(1) }, { title: 'Later', due: day(9) }], { schemaVersion: 3, notes: [{ id: 'n', title: 'Plan', text: '', version: 1, createdAt: edited, updatedAt: edited }] }), '/');
  const due = page.locator('.due');
  const pages: [string, string[], string[]][] = [
    ['Home', ['Today', 'Tomorrow'], ['Overdue · Mar 10', 'Today']],
    ['My tasks', ['Today', 'Tomorrow', 'Mar 19'], ['Overdue · Mar 10', 'Today', 'Mar 19']],
    ['Notes', ['Today, 21:30'], ['Yesterday']],
    ['Website', ['Today', 'Tomorrow', 'Mar 19'], ['Overdue · Mar 10', 'Today', 'Mar 19']],
  ];
  for (const [name, before, after] of pages) {
    await page.clock.setSystemTime(new Date(`${day(0)}T23:58:00-05:00`));
    // Opened again, because the clock of this test went back.
    await page.reload();
    await (name === 'Website' ? page.locator('.project-row .nav-item') : nav(page, name)).click();
    await expect(due).toHaveText(before);
    await page.clock.fastForward(180_000);
    await expect(due).toHaveText(after);
  }
  await nav(page, 'Home').click();
  await expect(page.getByRole('heading', { name: 'Good evening' })).toBeVisible();
  await expect(page.getByText('You have 1 overdue and 1 due today.')).toBeVisible();
  await page.clock.fastForward(5 * 60 * 60_000);
  await expect(page.getByRole('heading', { name: 'Good morning' })).toBeVisible();
});

test('holding a card on a touch screen opens its menu, and a tap opens the task', async ({ newDevice }) => {
  const { page, context } = await newDevice({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  await openWith(page, board([{ title: 'First' }, { title: 'Second' }]));
  await expect(page.locator('.task-card').first()).toHaveAttribute('draggable', 'false');
  const box = (await page.locator('.task-card').nth(1).boundingBox())!, touch = await context.newCDPSession(page);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await expect(page.locator('.task-menu')).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Move up' }).click();
  await expect(column(page, 'todo')).toHaveText(['Second', 'First']);
  await page.waitForTimeout(700);
  await page.locator('.task-card').first().tap();
  await expect(page.getByLabel('Task title')).toHaveValue('Second');
});

test('a refresh of a shared project draws only what others changed', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'First' }, { title: 'Second' }] });
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  for (const page of [a, b]) { await giveSeededKeys(page, users.alice.id); await signIn(page, 'alice'); await page.goto(`/projects/${project.id}`); await expect(card(page, 'Second')).toBeVisible(); }
  await remember(b);
  await card(a, 'Second').click();
  await a.getByLabel('Task title').fill('Second elsewhere');
  await a.getByRole('button', { name: 'Save changes' }).click();
  await expect(card(b, 'Second elsewhere')).toBeVisible({ timeout: 45_000 });
  expect(await redrawn(b)).toEqual(['Second elsewhere']);
});
