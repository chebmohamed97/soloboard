import type { Page } from '@playwright/test';
import { board, card, expect, openWith, test, watchErrors, websiteId } from '../helpers/test';

const moving = (page: Page) => page.locator('.card-motion, .modal-leaving');
const now = new Date().toISOString();
const note = { id: 'plan', title: 'Plan', text: 'Paint the door', version: 1, createdAt: now, updatedAt: now };
// Stops everything that moves at a point in time, and says how wide the surface is there.
const widthAt = (page: Page, time: number) => page.evaluate(at => {
  for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = at; }
  return document.querySelector('.card-motion')?.getBoundingClientRect().width ?? 0;
}, time);
const finish = (page: Page) => page.evaluate(() => document.getAnimations().forEach(animation => animation.finish()));
// Opens or closes, and stops the animation before its first frame.
const clickAndHold = async (page: Page, selector: string) => page.evaluate(target => {
  document.querySelector<HTMLElement>(target)!.click();
  return new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(() => { document.getAnimations().forEach(a => a.pause()); resolve(); })));
}, selector);

for (const [name, path] of [['task', `/projects/${websiteId}`], ['note', '/notes']] as const) {
  test(`a ${name} grows out of its card and shrinks back into it`, async ({ newDevice }, info) => {
    const { page } = await newDevice({ reducedMotion: 'no-preference' });
    const errors = watchErrors(page);
    await openWith(page, board([{ title: 'First' }, { title: 'Second' }], { schemaVersion: 3, notes: [note] }), path);
    const small = (await page.locator('[data-card]').first().boundingBox())!.width;

    await clickAndHold(page, '.task-card, .task-row-main');
    await expect(moving(page)).toHaveCount(1);
    expect(await widthAt(page, 0)).toBeCloseTo(small, 0);
    await widthAt(page, 60);
    await page.screenshot({ path: info.outputPath('opening.png') });
    await finish(page);
    await expect(moving(page)).toHaveCount(0);
    const large = (await page.getByRole('dialog').boundingBox())!.width;
    await page.screenshot({ path: info.outputPath('open.png') });

    await clickAndHold(page, '.modal [aria-label="Close"]');
    // The dialog itself is gone at once.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await widthAt(page, 0)).toBeCloseTo(large, 0);
    await widthAt(page, 150);
    await page.screenshot({ path: info.outputPath('closing.png') });
    expect(await widthAt(page, 229.9)).toBeCloseTo(small, -1);
    await finish(page);
    await expect(moving(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('a deleted task fades out, and nothing moves when less motion is asked for', async ({ newDevice }) => {
  const { page } = await newDevice({ reducedMotion: 'no-preference' });
  await openWith(page, board([{ title: 'First' }]), `/projects/${websiteId}`);
  await card(page, 'First').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete task' }).click();
  await expect(page.getByText('Task deleted')).toBeVisible();
  await expect(moving(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'First')).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await clickAndHold(page, '.task-card, .task-row-main');
  expect(await moving(page).count()).toBe(0);
  await clickAndHold(page, '.modal [aria-label="Close"]');
  expect(await moving(page).count()).toBe(0);
});

test('a task that was moved to another column shrinks into its new place', async ({ newDevice }) => {
  const { page } = await newDevice({ reducedMotion: 'no-preference' });
  await openWith(page, board([{ title: 'First' }]), `/projects/${websiteId}`);
  await card(page, 'First').click();
  await page.getByRole('dialog').getByRole('radio', { name: 'In progress' }).check();
  await expect(moving(page)).toHaveCount(0);
  const target = page.evaluate(() => new Promise<number>(resolve => new MutationObserver((_, observer) => {
    const surface = document.querySelector('.modal-leaving .card-motion');
    if (!surface) return;
    observer.disconnect();
    resolve(parseFloat(String((surface.getAnimations()[0].effect as KeyframeEffect).getKeyframes()[0].left)));
  }).observe(document.body, { childList: true, subtree: true })));
  await page.getByRole('button', { name: 'Save changes' }).click();
  const left = await target;
  await expect(moving(page)).toHaveCount(0);
  const column = page.locator('.board-column').filter({ has: page.getByRole('heading', { name: 'In progress' }) });
  expect(left).toBeCloseTo((await column.locator('[data-card]').boundingBox())!.x, 0);
});
