import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { card, createTask, expect, expectSignedIn, saveState, signIn, test } from '../helpers/test';

/** Waits until the browser has saved the app, and nothing of an earlier version. */
const appSaved = (page: Page) => expect.poll(() => page.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration?.active?.state === 'activated' && !registration.installing && !registration.waiting && (await caches.keys()).length;
})).toBe(1);

test('after one visit, the app opens and reloads without a connection', async ({ newDevice }) => {
  const { page, context, goOffline, goOnline } = await newDevice();
  await createTask(page, 'Written online');
  await appSaved(page);
  await goOffline();

  await page.reload();
  await expect(saveState(page)).toHaveText('Offline, saved here');
  await page.goto('/projects/workspace?view=board');
  await expect(page.getByText('Written online')).toBeVisible();
  await page.goto('/projects/workspace');
  await createTask(page, 'Written offline');
  expect(await page.evaluate(async () => (await document.fonts.load('16px "Source Sans 3 Variable"')).length)).toBeGreaterThan(0);

  const tab = await context.newPage();
  await tab.goto('/projects/workspace');
  await expect(card(tab, 'Written offline')).toBeVisible();

  await goOnline();
  await expect(saveState(tab)).toHaveText('Saved in this browser');
  await tab.reload();
  await expect(card(tab, 'Written offline')).toBeVisible();
});

test('a sign-in survives opening the app without a connection', async ({ newDevice }) => {
  const { page, goOffline, goOnline } = await newDevice();
  await signIn(page, 'alice');
  await appSaved(page);
  await goOffline();
  await page.goto('/data');
  await expect(saveState(page)).toContainText('Offline');
  await goOnline();
  await expectSignedIn(page, 'alice');
});

test('only the files of the app are saved', async ({ newDevice }) => {
  const { page } = await newDevice();
  await signIn(page, 'alice');
  await appSaved(page);
  await page.reload();
  const paths = await page.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).map(request => new URL(request.url).pathname));
  expect(paths).toContain('/');
  expect(paths.filter(path => !path.startsWith('/assets/')).sort()).toEqual(['/', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/manifest.json', '/soloboard-mark.svg']);
});

/** Serves a copy of the build that can be changed, which stands for a deploy. */
async function ownSite() {
  const directory = mkdtempSync(join(tmpdir(), 'soloboard-site-'));
  cpSync(fileURLToPath(new URL('../.generated/app', import.meta.url)), directory, { recursive: true });
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
  let failing = false;
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost');
    if (failing) { response.writeHead(502, { 'Content-Type': 'text/html' }).end('Bad gateway'); return; }
    if (pathname.startsWith('/auth') || pathname === '/mcp') { response.writeHead(200, { 'Content-Type': 'text/html' }).end(`Not the app: ${pathname}`); return; }
    const file = extname(pathname) ? pathname : '/index.html';
    try {
      const body = readFileSync(join(directory, file));
      response.writeHead(200, { 'Content-Type': types[extname(file)], 'Cache-Control': 'no-cache' }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const edit = (file: string, change: (text: string) => string) => writeFileSync(join(directory, file), change(readFileSync(join(directory, file), 'utf8')));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    fail: (value: boolean) => { failing = value; },
    deploy(name: string) {
      edit('index.html', text => text.replace('<html lang="en"', `<html lang="en" data-version="${name}"`));
      edit('sw.js', text => text.replace(/VERSION = '.*?'/, `VERSION = '${name}'`));
    },
    close() { server.closeAllConnections(); server.close(); rmSync(directory, { recursive: true }); },
  };
}

test('a new version opens at once, and is then the one that opens offline', async ({ newDevice }) => {
  const { page, goOffline } = await newDevice();
  const site = await ownSite();
  try {
    await page.goto(site.url);
    await appSaved(page);
    site.deploy('second');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-version', 'second');
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(['soloboard-second']);
    await appSaved(page);
    await goOffline();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-version', 'second');
    await expect(page.locator('.app-shell')).toBeVisible();
  } finally { site.close(); }
});

test('the app opens while its server is down, but never in place of the sign-in page', async ({ newDevice }) => {
  const { page } = await newDevice();
  const site = await ownSite();
  try {
    await page.goto(site.url);
    await appSaved(page);
    await page.goto(`${site.url}/auth/realms/soloboard`);
    await expect(page.locator('body')).toHaveText('Not the app: /auth/realms/soloboard');
    site.fail(true);
    await page.goto(`${site.url}/my-tasks`);
    await expect(page.locator('.app-shell')).toBeVisible();
    await page.goto(`${site.url}/auth/realms/soloboard`);
    await expect(page.locator('body')).toHaveText('Bad gateway');
  } finally { site.close(); }
});
