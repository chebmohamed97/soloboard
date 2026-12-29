import type { Page } from '@playwright/test';
import { addGoogle, googlePassword, removeGoogle } from '../helpers/google';
import { appUrl, card, createKey, createProject, createTask, expect, expectSynced, keycloakUrl, linkFromEmail, newId, partsOf, readSession, seedInvite, giveSeededKeys, seedMember, seedProject, signIn, signInWithKeys, sql, storedTitles, syncSwitch, test } from '../helpers/test';
import { tokenSubject } from '../helpers/auth';

const password = 'a long enough password';
const newAddress = (name: string) => `${name}-${newId().slice(0, 8)}@example.test`;
const signInButton = (page: Page) => page.getByRole('button', { name: 'Sign in or create account' });

async function openSignIn(page: Page) {
  await page.goto('/data');
  await page.getByRole('button', { name: /^Sign in/ }).last().click();
  await page.waitForURL(url => url.href.startsWith(keycloakUrl));
}
async function register(page: Page, email: string) {
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('#email').fill(email);
  await page.locator('#firstName').fill('Nora');
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Check your email for a link to choose your password.')).toBeVisible();
}
async function choosePassword(page: Page, email: string, secret = password) {
  await page.goto(await linkFromEmail(email, /^Choose your SoloBoard password$/));
  await page.locator('#password-new').fill(secret);
  await page.locator('#password-confirm').fill(secret);
  await page.getByRole('button', { name: 'Submit' }).click();
}
async function forgotPassword(page: Page, email: string) {
  await page.getByRole('link', { name: /forgot password/i }).click();
  await page.locator('#username').fill(email);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByText('Check your email for a link to choose your password.')).toBeVisible();
}
async function logIn(page: Page, email: string, secret: string) {
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(secret);
  await page.locator('#kc-login').click();
}
async function userId(page: Page) {
  await expect.poll(async () => Boolean((await readSession(page))?.token), { message: 'should be signed in', timeout: 20_000 }).toBe(true);
  return tokenSubject((await readSession(page))!.token!);
}
async function logInWithGoogle(page: Page, email: string) {
  await page.locator('#social-google').click();
  await page.waitForURL(/stand-in-google/);
  await logIn(page, email, googlePassword);
}

test('an invited person creates an account from the emailed link and joins', async ({ newDevice }) => {
  const project = await seedProject('alice', { name: 'Website', tasks: [{ title: 'Shared task' }] });
  const email = newAddress('nora');
  const { link } = await seedInvite('alice', project.id, email);
  const { page, context } = await newDevice();
  await page.goto(link);
  await signInButton(page).click();
  await register(page, email);
  expect(await sql('SELECT id FROM users WHERE email=$1', [email])).toEqual([]);

  // The link in the email opens another tab.
  const tab = await context.newPage();
  await choosePassword(tab, email, 'short');
  await expect(tab.getByText(/minimum length 10/i)).toBeVisible();
  await tab.locator('#password-new').fill(password);
  await tab.locator('#password-confirm').fill(password);
  await tab.getByRole('button', { name: 'Submit' }).click();
  await expect(tab.getByRole('heading', { name: 'Website' })).toBeVisible({ timeout: 20_000 });
  await expect(tab.getByText('Shared task')).toBeVisible();
  expect(tab.url().startsWith(appUrl)).toBe(true);
  expect(await sql('SELECT name FROM users WHERE email=$1', [email])).toEqual([{ name: 'Nora' }]);
  expect(await tab.evaluate(() => localStorage.getItem('soloboard-invite-sign-in'))).toBeNull();
});

test('a forgotten password is replaced by email', async ({ newDevice }) => {
  const email = newAddress('paul');
  const { page } = await newDevice();
  await openSignIn(page);
  await register(page, email);
  // Opened on another device, where nobody started to sign in.
  const { page: phone } = await newDevice();
  await choosePassword(phone, email);
  await expect(phone.getByText('Your password is saved. You can sign in now.').first()).toBeVisible();
  await phone.getByRole('link', { name: 'Open SoloBoard' }).click();
  // Keycloak knows one address of the app, which is that of the first runner.
  await phone.waitForURL(url => url.href.startsWith(partsOf(0).appUrl));
  await phone.goto(appUrl);
  await openSignIn(phone);
  await logIn(phone, email, password);
  const id = await userId(phone);

  const { page: other } = await newDevice();
  await openSignIn(other);
  await forgotPassword(other, email);
  await choosePassword(other, email, 'another long password');
  expect(await userId(other)).toBe(id);

  const { page: third } = await newDevice();
  await openSignIn(third);
  await logIn(third, email, password);
  await expect(third.getByText('Invalid username or password.')).toBeVisible();
  await logIn(third, email, 'another long password');
  expect(await userId(third)).toBe(id);
});

test('whoever registers an address first cannot get into the account of its owner', async ({ newDevice }) => {
  const email = newAddress('victim');
  const { page: attacker } = await newDevice();
  await openSignIn(attacker);
  await register(attacker, email);
  await linkFromEmail(email, /password/);

  const { page: owner } = await newDevice();
  await openSignIn(owner);
  await forgotPassword(owner, email);
  await choosePassword(owner, email);
  await userId(owner);

  // Neither the page the attacker left open nor the pages before it let them in.
  await attacker.reload();
  await expect(attacker.locator('#kc-login')).toBeVisible();
  await attacker.goBack();
  await attacker.goto('/data');
  await expect(attacker.getByRole('button', { name: /^Sign in/ }).last()).toBeVisible();
  await attacker.getByRole('button', { name: /^Sign in/ }).last().click();
  await expect(attacker.locator('#kc-login')).toBeVisible();
});

/** A new account with a synced task, a project that alice is a member of, and a membership in a project of alice. */
async function accountWithEverything(page: Page, email: string) {
  await createProject(page, 'Trip');
  await createTask(page, 'Pack');
  await openSignIn(page);
  await register(page, email);
  await choosePassword(page, email);
  const id = await userId(page);
  await page.goto('/data');
  await syncSwitch(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on sync' }).click();
  await createKey(page);
  await expectSynced(page);
  const theirs = await seedProject('alice', { name: 'Website', tasks: [{ title: 'Stays' }] });
  await sql("INSERT INTO project_members(owner_id,project_id,user_id,role) SELECT owner_id,id,$2,'editor' FROM projects WHERE id=$1", [theirs.id, id]);
  const own = await seedProject(id, { name: 'Garden house' });
  await seedMember(id, own.id, 'alice');
  await giveSeededKeys(page, id);
  await page.goto(`/projects/${own.id}`);
  await expect(page.getByRole('heading', { name: 'Garden house' })).toBeVisible();
  return id;
}
const deleteDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Delete your account?' });

test('deleting an account removes it everywhere and keeps the tasks in the browser', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const email = newAddress('dora');
  const { page } = await newDevice(), { page: other } = await newDevice(), { page: member } = await newDevice();
  const id = await accountWithEverything(page, email);
  await openSignIn(other);
  await logIn(other, email, password);
  await userId(other);
  await signInWithKeys(member, 'alice');
  await expect(member.getByText('Garden house').first()).toBeVisible();

  await page.goto('/data');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = deleteDialog(page), confirm = dialog.getByRole('button', { name: 'Delete account' });
  await expect(dialog).toContainText('1 project you share is deleted for everyone: Garden house (1 member).');
  await expect(dialog).toContainText('You leave projects that others share with you.');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/^Type “delete”/).fill('Delete');
  await confirm.click();
  await expect(page.getByText('Your account was deleted')).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // Signed out without a word about another device, and with every task.
  await expect(page.getByRole('button', { name: 'Turn on sync' })).toBeVisible();
  await expect(page.getByText('from another device')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete account' })).toHaveCount(0);
  expect(await storedTitles(page)).toEqual(['Pack']);
  expect(await page.evaluate(() => [localStorage.getItem('soloboard-session'), localStorage.getItem('soloboard-key'), JSON.parse(localStorage.getItem('soloboard-data')!).sync])).toEqual([null, '{}', undefined]);

  for (const query of ['SELECT 1 FROM users WHERE id=$1', 'SELECT 1 FROM projects WHERE owner_id=$1', 'SELECT 1 FROM project_members WHERE user_id=$1', 'SELECT 1 FROM synced_copies WHERE owner_id=$1']) expect(await sql(query, [id]), query).toEqual([]);
  await member.reload();
  await expect(member.getByText('Website').first()).toBeVisible();
  await expect(member.getByText('Garden house')).toHaveCount(0);

  // The other device is signed out, and nobody can sign in with the address.
  await other.goto('/data');
  await expect(other.getByRole('button', { name: /^Sign in/ }).last()).toBeVisible({ timeout: 25_000 });
  await openSignIn(other);
  await logIn(other, email, password);
  await expect(other.getByText('Invalid username or password.')).toBeVisible();

  // The address is free again, for an account that starts empty.
  await openSignIn(page);
  await register(page, email);
  await choosePassword(page, email);
  expect(await userId(page)).not.toBe(id);
});

test('an account can be deleted together with the tasks in the browser, and stays if the server does not answer', async ({ newDevice }) => {
  const email = newAddress('emil');
  const { page } = await newDevice();
  await createProject(page, 'Trip');
  await createTask(page, 'Pack');
  await openSignIn(page);
  await register(page, email);
  await choosePassword(page, email);
  await userId(page);
  await page.goto('/data');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = deleteDialog(page), confirm = dialog.getByRole('button', { name: 'Delete account' });
  await dialog.getByRole('checkbox', { name: /^Also clear this browser/ }).check();
  await dialog.getByLabel(/^Type “delete”/).fill('delete');
  const address = '**/soloboard.v1.SoloBoard/DeleteAccount';
  await page.route(address, route => route.abort());
  await confirm.click();
  await expect(dialog.getByRole('alert')).toHaveText('Your account was not deleted. The server cannot be reached right now.');
  expect(await storedTitles(page)).toEqual(['Pack']);
  await page.unroute(address);
  await confirm.click();
  await expect(page.getByText('Your account was deleted')).toBeVisible();
  expect(await storedTitles(page)).toEqual([]);
  await page.goto('/');
  await expect(card(page, 'Pack')).toHaveCount(0);
});

test.describe('with Google', () => {
  const both = newAddress('gina'), only = newAddress('googler');
  test.beforeAll(() => addGoogle([both, only]));
  test.afterAll(removeGoogle);

  test('signing in needs no email, and a password account becomes the same account', async ({ newDevice }) => {
    const { page: googler } = await newDevice();
    await openSignIn(googler);
    await logInWithGoogle(googler, only);
    await userId(googler);

    const { page } = await newDevice();
    await openSignIn(page);
    await register(page, both);
    await choosePassword(page, both);
    const id = await userId(page);

    const { page: other } = await newDevice();
    await openSignIn(other);
    await logInWithGoogle(other, both);
    await other.locator('#linkAccount').click();
    await other.goto(await linkFromEmail(both, /link/i));
    expect(await userId(other)).toBe(id);
  });
});

test('opening pages keeps the sign-in, also when each one is left at once', async ({ newDevice }) => {
  const { page } = await newDevice();
  await signIn(page, 'alice');
  const isSignedIn = () => expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.goto('/data');
  await isSignedIn();
  let renewals = 0;
  page.on('request', request => { if (request.url().endsWith('/openid-connect/token')) renewals++; });
  const before = await readSession(page);
  for (const ms of [0, 15, 25, 30, 35, 40, 60, 100]) {
    await page.reload({ waitUntil: 'commit' });
    await page.waitForTimeout(ms);
  }
  await page.goto('/data');
  await isSignedIn();
  expect(renewals).toBe(0);
  expect(await readSession(page)).toEqual(before);

  // A token that has expired is renewed when the app opens.
  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('soloboard-session')!);
    localStorage.setItem('soloboard-session', JSON.stringify({ ...session, timeSkew: session.timeSkew - 3600 }));
  });
  await page.reload();
  await isSignedIn();
  await expect.poll(async () => (await readSession(page))?.refreshToken).not.toBe(before!.refreshToken);
  expect(renewals).toBe(1);
});
