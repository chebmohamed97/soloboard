import type { Page } from '@playwright/test';
import { board, card, changeOnlineTask, column, expect, giveSeededKeys, openWith, seedMember, seedProject, signIn, signInWithKeys, sql, test, users, watchErrors, websiteId } from '../helpers/test';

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

test('after a day has passed, the next change shows every due date anew', async ({ newDevice }) => {
  const { page, context } = await newDevice({ timezoneId: 'America/New_York' });
  await context.clock.setFixedTime(new Date(`${day(0)}T23:58:00-05:00`));
  for (const path of [`/projects/${websiteId}`, `/projects/${websiteId}?view=list`, '/my-tasks', '/']) {
    await context.clock.setFixedTime(new Date(`${day(0)}T23:58:00-05:00`));
    await openWith(page, board([{ title: 'Late', due: day(0) }, { title: 'Soon', due: day(1) }]), path);
    await expect(page.locator('.due')).toHaveText(['Today', 'Tomorrow']);
    await context.clock.setFixedTime(new Date(`${day(1)}T00:02:00-05:00`));
    await page.keyboard.press('n');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('.due')).toHaveText(['Overdue · Mar 10', 'Today']);
  }
});

// What the cards and rows of the page show, whatever the order in which the attributes were set. The
// attribute of a checkbox says how it was drawn first, not how it is now.
const shown = (page: Page) => page.evaluate(() => {
  const read = (element: Element): string => [element.tagName, ...[...element.attributes].filter(a => a.name !== 'checked').map(a => `${a.name}=${a.value}`).sort(),
    ...(element instanceof HTMLInputElement ? [element.checked] : []), ...[...element.childNodes].map(node => node instanceof SVGElement ? 'icon' : node instanceof Element ? `(${read(node)})` : node.textContent)].join(' ');
  return [...document.querySelectorAll('[data-card]')].map(read);
});
/** A page that was just opened has drawn everything from what is there now, so this one has to show the same. */
async function expectAsIfOpened(page: Page, fresh: Page, what: string) {
  await fresh.goto(page.url());
  await expect(fresh.locator('.page-head').first()).toBeVisible();
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(await shown(page), what).toEqual(await shown(fresh));
  }).toPass({ timeout: 15_000, intervals: [50, 100, 300, 1000] });
}
/** The same numbers from 0 to 1 for the same seed, so that a failure can be repeated. */
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

// SEEDS=20 bun run test redraw   runs more of them.
for (let seed = 1; seed <= Number(process.env.SEEDS ?? 3); seed++) {
  test(`a random series of changes leaves nothing old on screen (${seed})`, async ({ newDevice }) => {
    test.setTimeout(120_000);
    const { page, context } = await newDevice({ timezoneId: 'America/New_York' });
    const errors = watchErrors(page), next = random(seed * 7919), pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
    let today = 0, count = 0;
    await context.clock.setFixedTime(new Date(`${day(0)}T12:00:00-05:00`));
    await openWith(page, board(Array.from({ length: 14 }, (_, i) => ({
      title: `Task ${i}`, status: pick(['todo', 'todo', 'progress', 'waiting', 'done']), order: i, ...(next() < 0.6 ? { due: day(Math.floor(next() * 6)) } : {}),
      subtasks: next() < 0.4 ? [{ id: `s${i}`, title: `Step ${i}`, done: next() < 0.5 }] : [],
    }))));
    const fresh = await context.newPage();
    const cards = (on: Page) => on.locator('[data-card]:visible');
    const anyCard = async (on: Page) => cards(on).nth(Math.floor(next() * await cards(on).count()));
    const edit = async (on: Page) => {
      await (await anyCard(on)).locator('.task-title, .task-row-main').click();
      await on.getByLabel('Task title').fill(`Edited ${++count}`);
      if (next() < 0.5) await on.getByLabel('Due date').fill(day(Math.floor(next() * 9)));
      await on.getByRole('button', { name: 'Save changes' }).click();
      await expect(on.getByRole('dialog')).toHaveCount(0);
    };
    const actions: Record<string, (on: Page) => Promise<unknown>> = {
      edit,
      tick: async on => { const ticks = on.locator('[data-card]:visible .done-toggle'); if (await ticks.count()) await ticks.nth(Math.floor(next() * await ticks.count())).click(); },
      delete: async on => {
        await (await anyCard(on)).locator('.task-title, .task-row-main').click();
        await on.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
        await on.getByRole('alertdialog').getByRole('button', { name: /^Delete/ }).click();
        if (next() < 0.6) await on.getByRole('button', { name: 'Undo' }).click();
      },
      step: async on => { const steps = on.locator('.card-steps input'); if (await steps.count()) await steps.nth(Math.floor(next() * await steps.count())).click(); },
      add: async on => { const add = on.locator('.quick-add-btn'); if (!await add.count()) return; await add.first().click(); await on.locator('.quick-add input').fill(`Added ${++count}`); await on.keyboard.press('Enter'); await on.keyboard.press('Escape'); },
      drag: async on => {
        if (!await on.locator('.task-card').count()) return;
        await on.locator('.task-card').nth(Math.floor(next() * await on.locator('.task-card').count())).dragTo(on.locator('.board-column').nth(Math.floor(next() * 4)), { targetPosition: { x: 60, y: 60 + Math.floor(next() * 200) }, force: true });
      },
      move: async on => { const more = on.locator('.task-more'); if (!await more.count()) return; await more.nth(Math.floor(next() * await more.count())).click(); await on.locator('.task-menu button:enabled:not(.danger-text)').nth(Math.floor(next() * 3)).click(); },
      // Everything in the project that a card or row shows.
      column: async on => {
        const button = on.getByRole('button', { name: 'Edit columns' });
        if (!await button.count()) return;
        await button.click();
        const dialog = on.getByRole('dialog');
        if (next() < 0.5) await dialog.getByRole('textbox').nth(Math.floor(next() * 4)).fill(`Column ${++count}`); else await dialog.getByLabel('Done column').selectOption({ index: pick([0, 1, 4, 4]) });
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toHaveCount(0);
      },
      // The due dates follow with the next change.
      day: async on => { await context.clock.setFixedTime(new Date(`${day(++today)}T12:00:00-05:00`)); await edit(on); },
      theme: on => on.locator('.light-btn').click(),
      size: on => on.setViewportSize(next() < 0.5 ? { width: 390, height: 800 } : { width: 1280, height: 800 }),
      view: async on => { await on.goto(pick([`/projects/${websiteId}`, `/projects/${websiteId}`, `/projects/${websiteId}?view=list`, '/my-tasks', '/'])); await expect(cards(on).first()).toBeVisible(); },
    };
    const names = Object.keys(actions).flatMap(name => Array<string>(['edit', 'tick', 'step', 'drag', 'move'].includes(name) ? 3 : 1).fill(name)), done: string[] = [];
    for (let step = 0; step < 25; step++) {
      // Sometimes it is another tab, which has the same page open, that makes the change.
      const name = pick(names), elsewhere = step > 0 && !['theme', 'size', 'view'].includes(name) && next() < 0.35;
      done.push(`${name}${elsewhere ? ' in another tab' : ''}`);
      await actions[name](elsewhere ? fresh : page);
      await expectAsIfOpened(page, fresh, done.join(', '));
    }
    expect(errors).toEqual([]);
  });
}

test('changes and roles from others leave nothing old on the screen of a member', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [
    { title: 'First', due: '2030-01-01', subtasks: [{ id: 's1', title: 'Step', done: false }] }, { title: 'Second', createdBy: 'bob' }, { title: 'Third', status: 'done' }, { title: 'Fourth', status: 'progress' },
  ] });
  await seedMember('alice', project.id, 'bob');
  const { page, context } = await newDevice();
  await signInWithKeys(page, 'bob');
  const role = (name: string) => sql('UPDATE project_members SET role=$1 WHERE project_id=$2', [name, project.id]);
  const [first, , third, fourth] = project.tasks;
  const fresh = await context.newPage();
  for (const path of [`/projects/${project.id}`, `/projects/${project.id}?view=list`]) {
    await page.goto(path);
    await expect(task(page, 'Second')).toBeVisible();
    await expectAsIfOpened(page, fresh, 'the start');
    await expect(task(page, 'Second').locator('.done-toggle:enabled')).toHaveCount(1);
    const changes: [string, () => Promise<unknown>][] = [
      ['only viewing', () => role('viewer')],
      ['an edit while viewing', () => changeOnlineTask(project.id, first.id, { description: `From ${path}`, due: '2030-02-02' })],
      ['editing again', () => role('editor')],
      ['sub-tasks', () => changeOnlineTask(project.id, first.id, { subtasks: [{ id: 's1', title: 'Step', done: true }, { id: 's2', title: path, done: false }] })],
      ['another column', () => sql(`UPDATE tasks SET column_id=CASE column_id WHEN 'waiting' THEN 'done' ELSE 'waiting' END, version=version+1 WHERE id=$1`, [third.id])],
      ['a tick of the member', () => task(page, 'Second').locator('.done-toggle').click()],
      ['another tick', () => task(page, 'Second').locator('.done-toggle').click()],
      ['no column for finished tasks', () => sql(`UPDATE projects SET version=version+1, columns=replace(columns::text,'true','false')::jsonb WHERE id=$1`, [project.id])],
      ['such a column again', () => sql(`UPDATE projects SET version=version+1, columns=jsonb_set(columns::jsonb,'{3,done}','true') WHERE id=$1`, [project.id])],
      ['a deleted task and back', () => sql('UPDATE tasks SET deleted_at=CASE WHEN deleted_at IS NULL THEN now() END, version=version+1 WHERE id=$1', [fourth.id])],
    ];
    for (const [what, change] of changes) {
      await change();
      await expectAsIfOpened(page, fresh, what);
      if (what === 'only viewing') await expect(page.locator('[data-card] .done-toggle:enabled')).toHaveCount(0);
      if (what === 'editing again') await expect(task(page, 'Second').locator('.done-toggle:enabled')).toHaveCount(1);
    }
  }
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
