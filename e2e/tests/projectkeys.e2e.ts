import type { Page } from '@playwright/test';
import { board, card, changeKey, completeSignIn, createKey, enterKey, expect, inviteByLink, inviteField, keyOf, keysIn, moveOnline, nav, newTaskProjects, onlineTasks, openWith, encryptionKey, refreshing, seedMember, seedProject, seedSharedProjects, shareButton, shareOnline, signIn, signInWithKeys, sql, test, turnOnSync, users } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const heading = (page: Page, name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
const copies = () => sql<{ user_id: string; key_id: string }>('SELECT user_id,key_id FROM project_keys');
const createNotice = (page: Page) => page.locator('.notice-bar', { hasText: 'Create an encryption key to keep access to your shared projects.' });
const changedNotice = (page: Page) => page.locator('.notice-bar', { hasText: 'Your encryption key was changed on another device.' });
/** Shares the project of a new browser, which gets an encryption key on the way. */
async function shareAs(page: Page) {
  await openWith(page, board([{ title: 'First' }]));
  await signIn(page, 'alice');
  await nav(page, 'Website').click();
  await shareOnline(page);
}

/** Everything the page sends: addresses, headers and bodies. */
function watchRequests(page: Page) {
  const sent: Buffer[] = [];
  page.on('request', request => { sent.push(Buffer.from(request.url() + JSON.stringify(request.headers())), request.postDataBuffer() ?? Buffer.alloc(0)); });
  return (secret: string | Buffer) => sent.some(part => part.includes(secret));
}

test('the server and the sign-in never get the content or a key', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  const fromOwner = watchRequests(a), fromMember = watchRequests(b);
  await openWith(a, board([{ title: 'Secret title', description: 'Secret description', due: '2027-03-04', subtasks: [{ id: 'a'.repeat(32), title: 'Secret step', done: false }] }]));
  await signIn(a, 'alice');
  await nav(a, 'Website').click();
  await shareButton(a).click();
  await moveOnline(a);
  await expect(inviteField(a)).toBeVisible({ timeout: 20_000 });
  const link = await inviteByLink(a, users.bob.email);
  const own = encryptionKey('alice');
  const [[id, key]] = Object.entries(await keysIn(a, 'alice'));
  expect(link).toContain(`#project-key=${key}`);

  await b.goto(link);
  await expect.poll(() => b.url()).not.toMatch(/invite=|project-key/);
  await dialog(b).getByRole('button', { name: /^(Sign in|Continue)/ }).click();
  await b.waitForURL(/\/auth\//);
  expect(b.url()).not.toContain(key);
  await completeSignIn(b, 'bob');
  await expect(b.getByRole('heading', { name: 'Website' })).toBeVisible();
  await expect(card(b, 'Secret title')).toBeVisible();
  await b.reload();
  await expect(card(b, 'Secret title')).toBeVisible();

  const raw = Buffer.from(key, 'base64url');
  for (const seen of [fromOwner, fromMember]) for (const secret of [own, own.replaceAll('-', ''), key, raw, 'Secret']) expect(seen(secret)).toBe(false);
  const tables = await sql<{ name: string }>(`SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname='public'`);
  for (const { name } of tables) {
    const stored = JSON.stringify(await sql(`SELECT t::text AS row FROM ${name} t`));
    for (const secret of [own, own.replaceAll('-', ''), key, raw.toString('hex'), 'Secret', 'Website', 'In progress', '2027-03-04']) expect(stored, name).not.toContain(secret);
  }
  expect(await onlineTasks(id, a)).toMatchObject([{ title: 'Secret title', due: '2027-03-04' }]);
});

test('a browser of a member without the key takes a new link from the owner, which changes nothing else', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  await seedMember('alice', project.id, 'bob', 'viewer');
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await signIn(b, 'bob');
  await nav(b, 'Locked project').click();
  await heading(b, 'Open your invite link again');
  await expect(b.getByText('If you do not have the link any more, ask Alice Test for a new one.')).toBeVisible();
  for (const hidden of ['Plan party', 'Team']) await expect(b.getByText(hidden, { exact: true })).toHaveCount(0);
  expect(await newTaskProjects(b)).toEqual(['Workspace']);

  await signInWithKeys(a, 'alice');
  await nav(a, 'Team').click();
  await shareButton(a).click();
  await expect(dialog(a)).toContainText('enter their address again to get a new link for them');
  const link = await inviteByLink(a, users.bob.email);
  await expect(dialog(a)).toContainText(`New link for ${users.bob.email}`);
  await expect(dialog(a)).toContainText('Bob Test is a member already.');
  await b.goto(link);
  await expect(card(b, 'Plan party')).toBeVisible();
  await expect(b.getByText('View only')).toBeVisible();
  await b.reload();
  await expect(card(b, 'Plan party')).toBeVisible();
  expect(await sql('SELECT user_id,role FROM project_members WHERE project_id=$1', [project.id])).toEqual([{ user_id: users.bob.id, role: 'viewer' }]);
});

test('a link opens the project again for the member only, and one without the right key says so', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const old = await seedSharedProjects('alice', 'bob');
  const { page: first } = await newDevice(), { page: second } = await newDevice(), { page: other } = await newDevice(), { page: broken } = await newDevice();
  await signIn(first, 'carol');
  await first.goto(old.invite.link);
  await expect(card(first, 'Old invited task')).toBeVisible();

  await sql(`UPDATE project_invites SET expires_at=now()-interval '1 day'`);
  await signIn(second, 'carol');
  await second.goto(old.invite.link);
  await expect(card(second, 'Old invited task')).toBeVisible();

  await signIn(other, 'dave');
  await other.goto(old.invite.link);
  await expect(other.getByText('invalid or has expired')).toBeVisible();
  expect(await keysIn(other, 'dave')).toEqual({});

  await signIn(broken, 'carol');
  for (const end of ['', `#project-key=${await keyOf(old.shared.id)}`]) {
    await broken.goto('/data');
    await broken.goto(`/?invite=${old.invite.token}${end}`);
    await heading(broken, 'This invite link is incomplete');
    expect(await keysIn(broken, 'carol')).toEqual({});
  }
  await broken.goto(old.invite.link);
  await expect(card(broken, 'Old invited task')).toBeVisible();
});

test('the encryption key opens a project in another browser of the owner, also after it was changed', async ({ newDevice }) => {
  test.setTimeout(180_000);
  const { page: a } = await newDevice(), { page: fresh } = await newDevice(), { page: later } = await newDevice();
  await shareAs(a);
  // Sharing sets up the key, and nothing else.
  expect(await sql('SELECT 1 FROM synced_copies UNION ALL SELECT 1 FROM backups')).toEqual([]);
  const [before] = await copies(), old = encryptionKey('alice');
  expect(before.user_id).toBe(users.alice.id);

  await signIn(fresh, 'alice');
  await nav(fresh, 'Locked project').click();
  await heading(fresh, 'Enter your encryption key');
  await fresh.locator('.page-actions').getByRole('button', { name: /Members/ }).click();
  await expect(dialog(fresh).getByText('Alice Test')).toBeVisible();
  for (const name of ['Stop sharing', 'Create link']) await expect(dialog(fresh).getByRole('button', { name, exact: true })).toHaveCount(0);
  await dialog(fresh).getByRole('button', { name: 'Done', exact: true }).click();
  await fresh.getByRole('button', { name: 'Enter encryption key' }).click();
  await enterKey(fresh, old);
  await expect(card(fresh, 'First')).toBeVisible();

  await changeKey(a);
  await expect.poll(async () => (await copies())[0].key_id, { timeout: 30_000 }).not.toBe(before.key_id);
  await signIn(later, 'alice');
  await nav(later, 'Locked project').click();
  await later.getByRole('button', { name: 'Enter encryption key' }).click();
  await enterKey(later, old);
  await expect(dialog(later).getByRole('alert')).toBeVisible();
  expect(await keysIn(later, 'alice')).toEqual({});
  await enterKey(later, encryptionKey('alice'));
  await expect(card(later, 'First')).toBeVisible();
  expect(await copies()).toHaveLength(1);
});

test('after starting over, a project opens again once a browser that still has it gets the new key', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { page: a } = await newDevice(), { page: lost } = await newDevice();
  await shareAs(a);
  await signIn(lost, 'alice');
  await nav(lost, 'Locked project').click();
  await lost.getByRole('button', { name: 'Enter encryption key' }).click();
  await dialog(lost).getByRole('button', { name: 'I have lost it' }).click();
  await expect(dialog(lost)).toContainText('The new key does not open your shared projects.');
  await dialog(lost).getByRole('textbox').fill('delete');
  await dialog(lost).getByRole('button', { name: 'Create a new key' }).click();
  await createKey(lost);
  await heading(lost, 'Your encryption key does not open this project');
  expect(await copies()).toEqual([]);

  // Nothing is synced there, so only the project shows that the key is out of date.
  await refreshing(a, () => expect(changedNotice(a)).toBeVisible({ timeout: 25_000 }));
  await expect(card(a, 'First')).toBeVisible();
  await changedNotice(a).getByRole('button', { name: 'Enter the new key' }).click();
  await enterKey(a, encryptionKey('alice'));
  await expect(changedNotice(a)).toHaveCount(0);
  await expect.poll(async () => (await copies()).length, { timeout: 20_000 }).toBe(1);
  await refreshing(lost, () => expect(card(lost, 'First')).toBeVisible({ timeout: 25_000 }));
});

test('an owner from before is asked to create a key, and then has the project elsewhere', async ({ newDevice }) => {
  test.setTimeout(120_000);
  await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  const { page: a } = await newDevice(), { page: fresh } = await newDevice();
  await signInWithKeys(a, 'alice');
  await expect(createNotice(a)).toBeVisible();
  await a.goto('/data');
  await a.getByRole('button', { name: 'Clear this browser' }).click();
  await expect(a.getByRole('alertdialog')).toContainText('Create an encryption key first to keep access to your shared projects.');
  await a.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await createNotice(a).getByRole('button', { name: 'Create key' }).click();
  await createKey(a);
  await expect(createNotice(a)).toHaveCount(0);
  await expect.poll(async () => (await copies()).length, { timeout: 20_000 }).toBe(1);

  await signIn(fresh, 'alice');
  await expect(createNotice(fresh)).toHaveCount(0);
  await nav(fresh, 'Locked project').click();
  await fresh.getByRole('button', { name: 'Enter encryption key' }).click();
  await enterKey(fresh, encryptionKey('alice'));
  await expect(card(fresh, 'Plan party')).toBeVisible();
});

test('clearing the browser tells a member that they need their invite link', async ({ newDevice }) => {
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  await seedMember('alice', project.id, 'bob');
  const { page } = await newDevice();
  await signInWithKeys(page, 'bob');
  await expect(nav(page, 'Team')).toBeVisible();
  await expect(createNotice(page)).toHaveCount(0);
  await page.goto('/data');
  await page.getByRole('button', { name: 'Clear this browser' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('The key to “Team” is removed from this browser too. To open the project here again, you need your invite link, or a new one from Alice Test.');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear this browser' }).click();
  await expect.poll(() => keysIn(page, 'bob')).toEqual({});
  await page.goto(`/projects/${project.id}`);
  await heading(page, 'Open your invite link again');
});

test('somebody who sets up an encryption key later gets their projects back with it', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  await seedMember('alice', project.id, 'bob', 'viewer');
  const { page: first } = await newDevice(), { page: second } = await newDevice();
  await signInWithKeys(first, 'bob');
  await expect(nav(first, 'Team')).toBeVisible();
  await turnOnSync(first);
  await refreshing(first, () => expect.poll(async () => (await copies()).map(c => c.user_id), { timeout: 25_000 }).toEqual([users.bob.id]));

  await turnOnSync(second, 'bob');
  await nav(second, 'Team').click();
  await expect(card(second, 'Plan party')).toBeVisible();
  await expect(second.getByText('View only')).toBeVisible();
});
