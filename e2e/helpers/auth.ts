import { expect, type Page } from '@playwright/test';
import { appUrl, keycloakUrl, testPassword, users, type UserName } from './env';

const signInButton = /^(sign in\b|continue with google|log in\b)/i;

type Session = { token?: string; refreshToken?: string };

/** The session the app keeps in localStorage, or undefined when signed out. */
export async function readSession(page: Page): Promise<Session | undefined> {
  if (!page.url().startsWith(appUrl)) return undefined;
  // The page can navigate at any moment during a sign-in.
  const stored = await page.evaluate(() => localStorage.getItem('soloboard-session')).catch(() => null);
  return stored ? JSON.parse(stored) as Session : undefined;
}

export function tokenSubject(token: string): string {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
}

/** Fills in the Keycloak form. Use it after starting a sign-in from a specific place in the app. */
export async function completeSignIn(page: Page, name: UserName) {
  await page.waitForURL(url => url.href.startsWith(keycloakUrl));
  await page.locator('#username').fill(users[name].username);
  await page.locator('#password').fill(testPassword);
  await page.locator('#kc-login').click();
  await expectSignedIn(page, name);
}

export async function expectSignedIn(page: Page, name: UserName) {
  await expect.poll(async () => {
    const token = (await readSession(page))?.token;
    return token && tokenSubject(token);
  }, { message: `${name} should be signed in`, timeout: 20_000 }).toBe(users[name].id);
}

/**
 * Signs in from wherever the app offers it: the current page first, then /data.
 * A sign-in button may open an explanation with another one, so this keeps
 * selecting the last visible one, which is the one in the topmost dialog.
 */
export async function signIn(page: Page, name: UserName) {
  if (!page.url().startsWith(appUrl)) await page.goto('/');
  const buttons = page.getByRole('button', { name: signInButton }).or(page.getByRole('link', { name: signInButton })).filter({ visible: true });
  const atKeycloak = () => page.url().startsWith(keycloakUrl);
  for (const path of ['', '/data']) {
    if (path) await page.goto(path);
    // The current page is loaded already, and most pages have no such button.
    if (!await buttons.first().waitFor({ timeout: path ? 10_000 : 1_000 }).then(() => true, () => false)) continue;
    for (let step = 0; step < 3 && !atKeycloak(); step++) {
      await buttons.last().click({ timeout: 5000 }).catch(error => { if (!atKeycloak()) throw error; });
      await page.waitForURL(url => url.href.startsWith(keycloakUrl), { timeout: 5000 }).catch(() => undefined);
    }
    if (atKeycloak()) return completeSignIn(page, name);
  }
  throw new Error('The app offers no way to sign in on this page or on /data.');
}
