import { expect, type Page, type Route } from '@playwright/test';
import { completeSignIn } from './auth';
import { saveState } from './board';
import { setUpKey } from './encryption';
import type { UserName } from './env';

/** Turns sync on from the Data page, in a browser without an encryption key. Signs in on the way if a name is given. */
export async function turnOnSync(page: Page, name?: UserName) {
  await page.goto('/data');
  if (name) await page.getByRole('button', { name: 'Turn on sync' }).click();
  else await page.getByRole('switch', { name: 'Sync this device with your account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(Sign in|Continue with|Turn on sync)/ }).click();
  if (name) await completeSignIn(page, name);
  await setUpKey(page);
}
export const syncSwitch = (page: Page) => page.getByRole('switch', { name: 'Sync this device with your account' });
export const expectSynced = (page: Page, timeout = 25_000) => expect(saveState(page)).toHaveText('Synced', { timeout });

/**
 * Waits for something that happened elsewhere, while returning to the window again and again.
 * The app then looks for news at once. Without this it does so every 20 seconds, which two tests wait for on purpose.
 */
export async function refreshing(page: Page, check: () => Promise<unknown>) {
  const look = () => void page.evaluate(() => window.dispatchEvent(new Event('focus'))).catch(() => undefined);
  look();
  const timer = setInterval(look, 1000);
  try { await check(); } finally { clearInterval(timer); }
}

/** Decides what happens to calls of one method: pass on, lose the request, or lose the answer. */
export async function interfere(page: Page, method: string, fate: () => 'pass' | 'request' | 'answer') {
  await page.context().route(`**/soloboard.v1.SoloBoard/${method}`, async (route: Route) => {
    const what = fate();
    if (what === 'pass') return route.continue();
    if (what === 'answer') await route.fetch();
    await route.abort();
  });
}
