import { test as base, type BrowserContext, type BrowserContextOptions, type Page, type Request } from '@playwright/test';
import { resetDatabase } from './database';
import { appUrl } from './env';
import { ensureBackend } from './stack';

export type Device = { context: BrowserContext; page: Page; goOffline(): Promise<void>; goOnline(): Promise<void> };

type Fixtures = {
  cleanState: void;
  /** Opens a new browser with empty storage and no sign-in, at the app's home page. */
  newDevice: (options?: BrowserContextOptions) => Promise<Device>;
};

export const test = base.extend<Fixtures>({
  cleanState: [async ({}, use) => {
    await resetDatabase();
    await use();
    await ensureBackend();
  }, { auto: true }],

  // Depends on cleanState so that every page is closed before the database is emptied again.
  newDevice: async ({ browser, cleanState: _ }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async options => {
      // A dialog that is closing would otherwise be on the page for a moment longer.
      const context = await browser.newContext({ baseURL: appUrl, reducedMotion: 'reduce', ...options });
      contexts.push(context);
      const page = await context.newPage();
      // Chromium drops running requests when the network of this machine changes,
      // which leaves the page blank. Only that is worth another try.
      let dropped = false;
      const watch = (request: Request) => { dropped ||= request.failure()?.errorText === 'net::ERR_NETWORK_CHANGED'; };
      page.on('requestfailed', watch);
      for (let attempt = 0; attempt < 5; attempt++) {
        dropped = false;
        await page.goto('/').catch(error => { if (!dropped) throw error; });
        if (!dropped) break;
      }
      page.off('requestfailed', watch);
      return { context, page, goOffline: () => context.setOffline(true), goOnline: () => context.setOffline(false) };
    });
    for (const context of contexts) await context.close();
  },
});

export { expect } from '@playwright/test';
export { api } from './api';
export { completeSignIn, expectSignedIn, readSession, signIn } from './auth';
export * from './board';
export * from './database';
export * from './encryption';
export * from './env';
export { linkFromEmail } from './mail';
export { giveSeededKeys, inviteByLink, inviteField, keyOf, keysIn, moveOnline, openProject, openTask, projectKeyId, sealContent, shareButton, shareOnline, signInWithKeys } from './shared';
export * from './sync';
export { restartBackend, startBackend, stopBackend } from './stack';
