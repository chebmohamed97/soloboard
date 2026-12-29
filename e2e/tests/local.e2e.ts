import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { board, card, column, createProject, createTask, expect, nav, openWith, pickFile, saveState, storedData, storedText, storedTitles, test, watchErrors, watchOnlineCalls, websiteId } from '../helpers/test';

const file = (text: string) => ({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
const save = (page: Page) => page.getByRole('button', { name: 'Save changes' }).click();

async function exportFile(page: Page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^soloboard-backup-\d{4}-\d\d-\d\d\.json$/);
  return readFileSync(await download.path(), 'utf8');
}
async function clearBrowser(page: Page) {
  await page.getByRole('button', { name: 'Clear this browser' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear this browser' }).click();
  await expect(page.getByText('This browser was cleared')).toBeVisible();
}
async function replaceEverything(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Import a backup' });
  await dialog.getByRole('radio', { name: /^Replace everything/ }).check();
  await dialog.getByRole('button', { name: 'Replace everything' }).click();
}

test('a first visit needs no account and contacts neither Keycloak nor the API', async ({ newDevice }) => {
  const { page } = await newDevice();
  const calls = watchOnlineCalls(page), errors = watchErrors(page);
  await page.goto('/');
  await expect(page.getByText('Your tasks are saved in this browser.')).toBeVisible();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await createProject(page, 'Website');
  await createTask(page, 'First');
  await page.goto('/data');
  await expect(page.getByRole('button', { name: 'Turn on sync' })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(calls).toEqual([]);
  expect(errors).toEqual([]);
});

test('the sample project opens at once and is an ordinary project', async ({ newDevice }) => {
  const { page } = await newDevice();
  const calls = watchOnlineCalls(page), errors = watchErrors(page);
  await page.getByRole('button', { name: 'Try a sample project' }).click();
  await expect(page.getByRole('heading', { name: 'Sample: launch a side project' })).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f]{32}$/);
  await expect(column(page, 'todo')).toHaveText(['Drag this card to another column', 'Connect an AI agent', 'Write the launch post']);
  await expect(column(page, 'progress')).toHaveText(['Build the pricing page']);
  await expect(column(page, 'waiting')).toHaveText(['Get the logo from Sam']);
  await expect(column(page, 'done')).toHaveCount(2);
  await page.reload();
  await expect(card(page, 'Build the pricing page')).toBeVisible();

  await nav(page, 'Home').click();
  await expect(page.getByRole('heading', { name: 'Up next' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try a sample project' })).toHaveCount(0);
  expect((await storedData(page)).projects).toHaveLength(2);
  expect(calls).toEqual([]);
  expect(errors).toEqual([]);
});

test('the privacy page is reached from About and names nobody unless that is set', async ({ newDevice }) => {
  const { page } = await newDevice();
  await page.goto('/about');
  await page.getByRole('button', { name: 'Privacy' }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Privacy', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Privacy · SoloBoard');
  await expect(page.getByText('Contact whoever runs this server')).toBeVisible();
  await expect(page.getByText('SoloBoard is run by')).toHaveCount(0);
});

test('tasks are kept across a reload, with their order and details', async ({ newDevice }) => {
  const { page } = await newDevice();
  await createProject(page, 'Website');
  await page.getByRole('button', { name: 'Add task to To do' }).click();
  for (const title of ['Alpha', 'Beta', 'Gamma']) {
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
    await expect(card(page, title)).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByLabel('Task title').fill('Detailed');
  await page.getByLabel('Description').fill('Some detail');
  await page.getByText('Today', { exact: true }).click();
  await page.getByLabel('New sub-task').fill('one');
  await page.keyboard.press('Enter');
  await page.getByLabel('New sub-task').fill('two');
  await page.getByRole('button', { name: 'Create task' }).click();
  await expect(card(page, 'Detailed')).toBeVisible();

  await page.getByRole('button', { name: 'Task actions for Gamma' }).click();
  await page.getByRole('button', { name: 'Move up' }).click();
  await expect(column(page, 'todo')).toHaveText(['Alpha', 'Gamma', 'Beta', 'Detailed']);
  await page.locator('.task-card', { hasText: 'Alpha' }).dragTo(page.locator('[data-status=progress]'));
  await expect(column(page, 'progress')).toHaveText(['Alpha']);
  await page.getByRole('checkbox', { name: 'one' }).check();
  // Saving takes a few milliseconds, and a reload here can be faster.
  await expect.poll(async () => (await storedData(page)).tasks.find(t => t.title === 'Detailed')?.subtasks[0].done).toBe(true);

  await page.reload();
  await expect(column(page, 'todo')).toHaveText(['Gamma', 'Beta', 'Detailed']);
  await expect(column(page, 'progress')).toHaveText(['Alpha']);
  const task = (await storedData(page)).tasks.find(t => t.title === 'Detailed')!;
  expect(task).toMatchObject({ description: 'Some detail', due: expect.stringMatching(/^\d{4}-/) });
  expect(task.subtasks.map(step => [step.title, step.done])).toEqual([['one', true], ['two', false]]);
});

test('a task is deleted from its menu on the board, and can be brought back', async ({ newDevice }) => {
  const { page } = await newDevice();
  await createProject(page, 'Website');
  await createTask(page, 'Alpha');
  await createTask(page, 'Beta');
  const remove = async () => {
    await page.getByRole('button', { name: 'Task actions for Alpha' }).click();
    await page.locator('.task-menu').getByRole('button', { name: 'Delete' }).click();
  };
  await remove();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(column(page, 'todo')).toHaveText(['Alpha', 'Beta']);
  await remove();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete task' }).click();
  await expect(column(page, 'todo')).toHaveText(['Beta']);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(column(page, 'todo')).toHaveText(['Alpha', 'Beta']);
});

test('tasks typed quickly one after another are all kept, also when one cannot be saved', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([]));
  await page.getByRole('button', { name: 'Add task to To do' }).click();
  await page.keyboard.type('Alpha\nBeta\nGamma\n');
  await expect(column(page, 'todo')).toHaveText(['Alpha', 'Beta', 'Gamma']);

  const storage = (works: boolean) => page.evaluate(works => {
    const own = window as unknown as { setItem?: Storage['setItem'] };
    own.setItem ??= Storage.prototype.setItem;
    Storage.prototype.setItem = works ? own.setItem : () => { throw new DOMException('full', 'QuotaExceededError'); };
  }, works);
  const input = page.getByRole('textbox', { name: 'Add task to To do' });
  await storage(false);
  await page.keyboard.type('Delta\n');
  await expect(page.getByText('Could not be saved. Try again.')).toBeVisible();
  await expect(input).toHaveValue('Delta');
  await storage(true);
  await page.keyboard.type('\nEpsilon\n');
  await expect(column(page, 'todo')).toHaveText(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']);
  await expect(input).toHaveValue('');
});

test('a card dropped outside the columns stays where it was', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{}, {}, {}]));
  const dragged = page.locator('.task-card', { hasText: 'T1' }), preview = page.locator('.drop-preview');
  for (const cancel of [() => page.mouse.up(), () => page.keyboard.press('Escape')]) {
    await dragged.hover();
    await page.mouse.down();
    // The browser skips some movements, so the last one is a separate step.
    const target = (await page.locator('[data-status=progress]').boundingBox())!;
    await page.mouse.move(target.x + 50, target.y + 20, { steps: 5 });
    await page.mouse.move(target.x + 55, target.y + 25);
    await expect(preview).toBeVisible();
    await expect(dragged).toBeHidden();
    await page.mouse.move(5, 5, { steps: 5 });
    await cancel();
    await expect(preview).toHaveCount(0);
    await expect(dragged).toBeVisible();
    await expect(column(page, 'todo')).toHaveText(['T0', 'T1', 'T2']);
    await page.mouse.up();
  }
});

test('a card can be dropped anywhere below a column', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{}, {}, {}, { status: 'waiting' }]));
  const waiting = page.locator('[data-status=waiting]'), preview = page.locator('.drop-preview');
  const before = (await waiting.boundingBox())!;
  await page.locator('.task-card', { hasText: 'T1' }).hover();
  await page.mouse.down();
  const bottom = page.viewportSize()!.height - 5;
  await page.mouse.move(before.x + 50, bottom, { steps: 5 });
  await page.mouse.move(before.x + 55, bottom);
  await expect(waiting.locator('.drop-preview')).toBeVisible();
  // The column grows by the placeholder and the space above it.
  await expect.poll(async () => (await waiting.boundingBox())!.height - before.height).toBe(68);
  // Over the sidebar, nothing would happen.
  await page.mouse.move(20, bottom, { steps: 5 });
  await page.mouse.move(25, bottom);
  await expect(preview).toHaveCount(0);
  await page.mouse.move(before.x + 50, bottom, { steps: 5 });
  await page.mouse.move(before.x + 55, bottom);
  await expect(preview).toBeVisible();
  await page.mouse.up();
  await expect(column(page, 'waiting')).toHaveText(['T3', 'T1']);
  await expect(column(page, 'todo')).toHaveText(['T0', 'T2']);
  await expect(preview).toHaveCount(0);
});

test('a deleted task and a deleted project come back with Undo', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{}, {}]));
  await card(page, 'T0').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete task' }).click();
  await expect(column(page, 'todo')).toHaveText(['T1']);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(column(page, 'todo')).toHaveText(['T0', 'T1']);

  await page.locator('.project-row').hover();
  await page.getByRole('button', { name: 'Options for Website' }).click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByText('“Website” deleted')).toBeVisible();
  expect(await storedTitles(page)).toEqual([]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => storedTitles(page)).toEqual(['T0', 'T1']);
});

test('two tabs work on the same tasks', async ({ newDevice }) => {
  const { page: a, context } = await newDevice();
  await openWith(a, board([{}, {}]));
  const b = await context.newPage();
  await b.goto(`/projects/${websiteId}`);
  // Another tab's change is merged into an open task, and typing goes on.
  await card(b, 'T0').click();
  await b.getByLabel('Description').fill('typing here');
  await card(a, 'T0').click();
  await a.getByLabel('Task title').fill('T0 renamed');
  await save(a);
  await expect(b.getByLabel('Task title')).toHaveValue('T0 renamed');
  await expect(b.getByLabel('Description')).toHaveValue('typing here');
  await expect(b.getByLabel('Description')).toBeFocused();
  // Both changed the title: the person decides.
  await b.getByLabel('Task title').fill('mine');
  await card(a, 'T0 renamed').click();
  await a.getByLabel('Task title').fill('theirs');
  await save(a);
  await expect(b.getByText(/You changed the title in another tab/)).toBeVisible();
  await expect(b.getByLabel('Task title')).toHaveValue('mine');
  await save(b);
  await expect(card(a, 'mine')).toBeVisible();
  // Nothing is lost when both write at once.
  const titles = ['T1', 'mine'];
  for (let round = 0; round < 10; round++) {
    for (const [tab, page] of [a, b].entries()) {
      await page.getByRole('button', { name: 'New task' }).click();
      await page.getByLabel('Task title').fill(`s${tab}-${round}`);
      titles.push(`s${tab}-${round}`);
    }
    const at = Date.now() + 100;
    await Promise.all([a, b].map(page => page.getByRole('button', { name: 'Create task' }).evaluate((button: HTMLElement, at) => {
      while (Date.now() < at);
      button.click();
    }, at)));
    for (const page of [a, b]) await page.getByRole('dialog').waitFor({ state: 'detached' });
  }
  await expect.poll(() => storedTitles(a)).toEqual(titles.sort());
});

test('export, remove, import and undo give back exactly the same tasks', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ description: 'Ünïcödé 日本 🎈', subtasks: [{ id: 'a', title: 'step', done: true }] }, { status: 'done' }]), '/data');
  const { projects, tasks } = await storedData(page);
  const text = await exportFile(page);
  await expect(page.getByText(/^Exported/)).toBeVisible();
  await clearBrowser(page);
  expect(await storedTitles(page)).toEqual([]);

  await pickFile(page, file(text));
  await replaceEverything(page);
  await expect(page.getByText('Imported 1 project and 2 tasks')).toBeVisible();
  const after = await storedData(page);
  expect({ projects: after.projects, tasks: after.tasks }).toEqual({ projects, tasks });
  await page.getByRole('button', { name: 'Undo import' }).click();
  await expect.poll(() => storedTitles(page)).toEqual([]);

  await pickFile(page, file(text));
  await page.getByRole('dialog').getByRole('button', { name: 'Add to my tasks' }).click();
  await expect.poll(() => storedTitles(page)).toEqual(['T0', 'T1']);
  await pickFile(page, file(text));
  await expect(page.getByText('Everything in this backup is already here.')).toBeVisible();
});

test('bad files are refused and change nothing', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{}, {}]), '/data');
  const good = JSON.parse(await exportFile(page)), [task] = good.data.tasks;
  const website = good.data.projects.find((p: { id: string }) => p.id === websiteId);
  const before = await storedText(page);
  const bad = {
    'not JSON': '{oops',
    'another kind of file': '{"a":1}',
    'a newer version': JSON.stringify({ ...good, schemaVersion: 9 }),
    'a repeated task': JSON.stringify({ ...good, data: { ...good.data, tasks: [task, task] } }),
    'a wrong colour': JSON.stringify({ ...good, data: { tasks: [], projects: [{ ...website, color: 'red' }] } }),
    'a task without its project': JSON.stringify({ ...good, data: { projects: [], tasks: [task] } }),
    'too large': ' '.repeat(10 * 1024 * 1024 + 1),
  };
  for (const [name, text] of Object.entries(bad)) await test.step(name, async () => {
    await pickFile(page, file(text));
    const refusal = page.getByRole('alertdialog', { name: 'This file cannot be imported' });
    await expect(refusal).toContainText('Your tasks have not been changed.');
    await refusal.getByRole('button', { name: 'Close' }).click();
    expect(await storedText(page)).toBe(before);
  });
});

test('full storage keeps what was typed and offers ways to make room', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{}, { status: 'done', title: 'Finished', description: 'x'.repeat(19_000) }]));
  await page.evaluate(() => {
    let text = '';
    for (let size = 1 << 21; size >= 1;) try { localStorage.setItem('fill', text + 'x'.repeat(size)); text += 'x'.repeat(size); } catch { size >>= 1; }
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Storage is almost full' })).toBeVisible();
  await card(page, 'T0').click();
  await page.getByLabel('Description').fill('important '.repeat(20));
  await save(page);
  const notice = page.locator('.modal-notice', { hasText: 'Not saved' });
  await expect(notice).toBeVisible();
  await expect(page.getByLabel('Description')).toHaveValue(/^important/);
  await expect(saveState(page)).toHaveText('Not saved');
  await notice.getByRole('button', { name: 'Delete finished tasks' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete finished tasks' }).click();
  await expect(page.getByText('1 finished task deleted')).toBeVisible();
  await save(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await storedData(page)).tasks.map(t => t.description)).toEqual([expect.stringMatching(/^important/)]);
});

test('damaged data is never overwritten and can be recovered from', async ({ newDevice }) => {
  const { page } = await newDevice();
  const damaged = '{"schemaVersion":1,"revision":4,"tasks":[{"title":"Lost';
  await openWith(page, board([{ title: 'Rescued' }]), '/data');
  const backup = await exportFile(page);
  await openWith(page, damaged, '/');
  await expect(page.getByRole('heading', { name: 'Your tasks could not be read' })).toBeVisible();
  expect(await storedText(page)).toBe(damaged);
  const [raw] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  expect(readFileSync(await raw.path(), 'utf8')).toBe(damaged);
  await pickFile(page, file(backup));
  await page.getByRole('button', { name: 'Use this backup' }).click();
  await expect(page.getByText(/^Imported/)).toBeVisible();
  expect(await storedTitles(page)).toEqual(['Rescued']);

  await openWith(page, 'nope', '/');
  await page.getByRole('button', { name: 'Start empty' }).click();
  await page.getByRole('button', { name: 'Delete and start empty' }).click();
  await expect(page.getByRole('heading', { name: 'A private project board your AI agent can use' })).toBeVisible();
});

test('tasks from a newer version can be read but not changed', async ({ newDevice }) => {
  const { page } = await newDevice();
  const newer = board([{}], { schemaVersion: 99, notes: [] });
  await openWith(page, newer);
  await expect(page.getByText('saved by a newer version')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New task' })).toBeDisabled();
  await card(page, 'T0').click();
  await expect(page.getByLabel('Task title')).toBeDisabled();
  await page.goto('/data');
  await expect(page.getByRole('button', { name: 'Turn on sync' })).toBeDisabled();
  expect(await storedText(page)).toBe(newer);
});

test('everything works offline', async ({ newDevice }) => {
  const { page, goOffline, goOnline } = await newDevice();
  await openWith(page, board([{}]));
  await expect(card(page, 'T0')).toBeVisible();
  await goOffline();
  await expect(saveState(page)).toHaveText('Offline, saved here');
  await createTask(page, 'Offline task');
  await card(page, 'T0').click();
  await page.getByLabel('Task title').fill('Edited offline');
  await save(page);
  await expect(card(page, 'Edited offline')).toBeVisible();
  expect(await storedTitles(page)).toEqual(['Edited offline', 'Offline task']);
  await goOnline();
  await expect(saveState(page)).toHaveText('Saved in this browser');
});

test('the first task asks the browser to keep the data', async ({ newDevice }) => {
  const { page } = await newDevice();
  await page.addInitScript(() => {
    navigator.storage.persist = () => { const w = window as { asked?: number }; w.asked = (w.asked ?? 0) + 1; return Promise.resolve(true); };
  });
  await page.reload();
  const asked = () => page.evaluate(() => (window as { asked?: number }).asked ?? 0);
  await createProject(page, 'Trip');
  expect(await asked()).toBe(0);
  await createTask(page, 'Task 0');
  expect(await asked()).toBe(1);
  await createTask(page, 'Task 1');
  expect(await asked()).toBe(1);
});

test('a reminder to back up stays on every page until it is answered', async ({ newDevice }) => {
  const { page } = await newDevice();
  const days = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
  const setDevice = async (settings: object) => { await page.evaluate(value => localStorage.setItem('soloboard-device', value), JSON.stringify(settings)); await page.reload(); };
  const reminder = page.locator('.notice-bar', { hasText: 'only in this browser' });
  await openWith(page, board(Array.from({ length: 12 }, () => ({}))).replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, `"${days(40)}"`), '/');
  await expect(reminder).toContainText('You have never backed up your 12 tasks.');
  await expect(reminder).toHaveClass(/is-new/);
  await nav(page, 'Website').click();
  await expect(reminder).toBeVisible();
  await page.goto('/data');
  await expect(reminder).toBeVisible();
  await expect(reminder).not.toHaveClass(/is-new/);

  await reminder.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('dialog', { name: 'Sync', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  await reminder.getByRole('button', { name: 'Dismiss reminder' }).click();
  await expect(reminder).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(reminder).toHaveCount(0);

  await setDevice({ lastExportAt: days(130), reminderDismissedAt: days(31) });
  await expect(reminder).toContainText('Your last backup was 4 months ago, and 12 tasks have changed since.');
  const download = page.waitForEvent('download');
  await reminder.getByRole('button', { name: 'Export backup' }).click();
  await download;
  await expect(reminder).toHaveCount(0);

  // Nothing has changed since that export.
  await setDevice({ lastExportAt: days(35) });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(reminder).toHaveCount(0);
});

test('a browser that stores nothing says so, and still works', async ({ newDevice }) => {
  const { page } = await newDevice();
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error('denied'); }; });
  await page.reload();
  await expect(page.getByText('This browser does not let SoloBoard store anything')).toBeVisible();
  await createProject(page, 'Trip');
  await createTask(page, 'Only here');
  await expect(card(page, 'Only here')).toBeVisible();
});

test('on a phone, the page behind the task dialog does not scroll', async ({ newDevice }) => {
  const { context, page } = await newDevice({ viewport: { width: 390, height: 500 }, isMobile: true, hasTouch: true });
  await openWith(page, board(['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(title => ({ title }))));
  await page.getByText('Three', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Task details' });
  await expect(dialog).toBeVisible();

  const touch = await context.newCDPSession(page);
  const dragUp = async (y: number) => {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y }] });
    for (let moved = 10; moved <= 120; moved += 10) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: y - moved }] });
      await page.waitForTimeout(16);
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200);
  };
  const scrolled = () => page.evaluate(() => scrollY);
  await page.evaluate(() => scrollTo(0, 100));
  // The buttons, the fields twice so that they reach their end, and the page above the dialog.
  for (const y of [475, 250, 250, 20]) await dragUp(y);
  expect(await scrolled()).toBe(100);

  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(dialog).toHaveCount(0);
  await dragUp(300);
  expect(await scrolled()).toBeGreaterThan(100);
});

test('a task takes 100 sub-tasks, and another one after one is removed', async ({ newDevice }) => {
  const { page } = await newDevice();
  const subtasks = Array.from({ length: 99 }, (_, i) => ({ id: `s${i}`, title: `Step ${i}`, done: false }));
  await openWith(page, board([{ title: 'Long', subtasks }]));
  await card(page, 'Long').click();
  const field = page.getByLabel('New sub-task'), limit = page.getByText('This task has 100 sub-tasks'), stored = async () => (await storedData(page)).tasks[0].subtasks;
  await field.fill('Last');
  await field.press('Enter');
  await expect(limit).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect.poll(async () => (await stored()).length).toBe(100);
  await page.getByLabel('Done: Step 0', { exact: true }).check();
  await expect.poll(async () => (await stored())[0].done).toBe(true);
  await page.getByRole('button', { name: 'Remove Step 5', exact: true }).click();
  await expect(limit).toHaveCount(0);
  await field.fill('Instead');
  await field.press('Enter');
  await expect.poll(async () => (await stored()).at(-1)?.title).toBe('Instead');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the browser asks before a page with unsaved edits goes away', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'One' }]));
  await card(page, 'One').click();
  const asked: string[] = [];
  let leave = false;
  page.on('dialog', dialog => { asked.push(dialog.type()); void (leave ? dialog.accept() : dialog.dismiss()); });
  const description = page.getByLabel('Description');
  const tryToLeave = () => page.evaluate(() => { setTimeout(() => window.location.reload()); });
  await description.fill('typed');
  await tryToLeave();
  await expect.poll(() => asked).toEqual(['beforeunload']);
  await expect(description).toHaveValue('typed');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await storedData(page)).tasks[0].description).toBe('typed');
  // Nothing is unsaved any more, neither on the board nor in an untouched dialog.
  await page.reload();
  await card(page, 'One').click();
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByLabel('Task title').fill('Half');
  leave = true;
  await page.reload();
  expect(asked).toHaveLength(2);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
