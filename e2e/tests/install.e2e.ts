import type { Page } from '@playwright/test';
import { board, completeSignIn, createTask, expect, expectSynced, nav, openWith, setUpKey, storedTitles, test } from '../helpers/test';

const apple = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const chromeOnPhone = { userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${apple} CriOS/150.0.0.0 Mobile/15E148 Safari/604.1`, viewport: { width: 390, height: 844 } };
const safariOnMac = { userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${apple} Version/26.0 Safari/605.1.15` };
const firefoxOnLinux = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0' };
const headings = (page: Page) => page.locator('main h2');
const section = (page: Page, name: string) => page.getByRole('region', { name });

test('on an iPhone, the page recommends sync first, and the app then gets the tasks', async ({ newDevice }) => {
  const { page } = await newDevice(chromeOnPhone);
  await createTask(page, 'Written in the browser');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await nav(page, 'Install the app').click();
  await expect(page).toHaveURL(/\/install$/);
  await expect(headings(page)).toHaveText(['1. Sign in and sync', '2. Add it to your home screen', '3. Get your tasks in the app']);
  await expect(section(page, '2. Add it to your home screen')).toContainText('at the right of the address');

  await page.getByRole('button', { name: 'Sign in and turn on sync' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Sign in/ }).click();
  await completeSignIn(page, 'alice');
  await setUpKey(page);
  await expect(page).toHaveURL(/\/install$/);
  await expect(section(page, '1. Sign in and sync')).toContainText('Sync is on.');
  await expectSynced(page);

  // The installed app has its own storage, like another device. These are the steps on the page.
  const { page: app } = await newDevice(chromeOnPhone);
  await app.getByRole('button', { name: 'Sign in to get my tasks' }).click();
  await completeSignIn(app, 'alice');
  await app.getByRole('button', { name: 'Sync and back up' }).click();
  await app.getByRole('dialog').getByRole('button', { name: 'Turn on sync and backup' }).click();
  await setUpKey(app);
  await expect.poll(() => storedTitles(app)).toContain('Written in the browser');
});

test('each other browser gets its own steps', async ({ newDevice }) => {
  const { page: mac } = await newDevice(safariOnMac);
  await mac.goto('/install');
  await expect(headings(mac)).toHaveText(['1. Sign in and sync', '2. Add it to your Dock', '3. Get your tasks in the app']);
  await expect(section(mac, '2. Add it to your Dock')).toContainText('Add to Dock');

  const { page: firefox } = await newDevice(firefoxOnLinux);
  await firefox.goto('/install');
  await expect(section(firefox, '2. Use another browser')).toContainText('Chrome or Edge');
});

test('where the browser offers it, a button installs the app', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'First' }]));
  await page.goto('/install');
  await expect(headings(page)).toHaveText(['Install', 'Sign in and sync']);
  const offer = (outcome: string) => page.evaluate(result => window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), { prompt: async () => ({ outcome: result }) })), outcome);
  const button = page.getByRole('button', { name: 'Install', exact: true });
  await offer('dismissed');
  await button.click();
  await expect(button).toHaveCount(0);
  await expect(section(page, 'Install')).toContainText('Install page as app');
  await offer('accepted');
  await button.click();
  await expect(section(page, 'Install')).toContainText('SoloBoard is installed.');
});

test('the installed app does not offer to install it', async ({ newDevice }) => {
  const { page, context } = await newDevice();
  await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.goto('/install');
  await expect(page.getByText('You are using the app now.')).toBeVisible();
  await expect(nav(page, 'About SoloBoard')).toHaveCount(1);
  await expect(nav(page, 'Install the app')).toHaveCount(0);
});
