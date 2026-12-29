import type { Page } from '@playwright/test';
import { api, card, completeSignIn, createProject, createTask, expect, expectSynced, inviteByLink, inviteField, keyOf, moveOnline, nav, onlineTasks, openProject, openWith, board, refreshing, seedSharedProjects, shareButton, signIn, signInWithKeys, sql, storedData, storedTitles, test, turnOnSync, users, watchErrors, websiteId } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const liveProjects = () => sql<{ id: string; content: Buffer }>('SELECT id,content FROM projects WHERE deleted_at IS NULL AND moved_at IS NULL');
const liveTasks = async (page: Page, projectId: string) => (await onlineTasks(projectId, page)).filter(t => !t.deleted).map(t => t.title);
const names = async (page: Page) => (await storedData(page)).projects.map(p => p.name).sort();
const pendingMoves = (page: Page) => page.evaluate(() => localStorage.getItem('soloboard-moves'));

const tasks = [
  { title: 'First', description: 'Line one\nLine two', due: '2027-03-04', subtasks: [{ id: 'a'.repeat(32), title: 'Step', done: true }] },
  { title: 'Second' }, { title: 'Doing', status: 'progress' }, { title: 'Finished', status: 'done' },
];

async function shareNow(page: Page) {
  await shareButton(page).click();
  await moveOnline(page);
  await expect(inviteField(page)).toBeVisible({ timeout: 20_000 });
}
async function join(page: Page, link: string, name: 'bob' | 'carol') {
  await page.goto(link);
  await dialog(page).getByRole('button', { name: /^(Sign in|Continue)/ }).click();
  await completeSignIn(page, name);
  await expect(page.getByRole('heading', { name: 'Website' })).toBeVisible();
}
/** What one shared project and an otherwise empty browser look like. */
async function expectMoved(page: Page) {
  const live = await liveProjects();
  expect(live).toHaveLength(1);
  expect(openProject(live[0].content, await keyOf(live[0].id, page)).name).toBe('Website');
  expect(await liveTasks(page, live[0].id)).toEqual(['First', 'Second', 'Doing', 'Finished']);
  await expect(nav(page, 'Website')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/projects/${live[0].id}$`));
  expect(await names(page)).toEqual(['Workspace']);
  expect(await pendingMoves(page)).toBeNull();
  return live[0].id;
}
const stopSharing = async (page: Page) => {
  await dialog(page).getByRole('button', { name: 'Stop sharing' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop sharing' }).click();
};

test('sharing starts with the explanation and survives signing in; a member joins and edits', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await openWith(a, board(tasks));
  await nav(a, 'Workspace').click();
  await expect(shareButton(a)).toHaveCount(0);
  await createTask(a, 'Private');
  await nav(a, 'Website').click();
  await shareButton(a).click();
  await expect(dialog(a)).toContainText('Only while you are signed in and connected');
  await expect(dialog(a)).toContainText('Your encryption key opens it on your other devices.');
  await dialog(a).getByRole('button', { name: /^(Sign in|Continue)/ }).click();
  await completeSignIn(a, 'alice');
  // The first time, it takes an encryption key. Nothing moves before there is one.
  await dialog(a).getByRole('button', { name: 'Move online and share' }).click();
  const newKey = a.getByRole('dialog', { name: 'Your encryption key', exact: true });
  await expect(newKey).toContainText('Sync stays off.');
  await newKey.getByRole('button', { name: 'Cancel' }).click();
  expect(await liveProjects()).toEqual([]);
  expect(await sql("SELECT 1 FROM accounts WHERE key_id<>''")).toEqual([]);
  await shareNow(a);
  const id = await expectMoved(a);
  expect(await storedTitles(a)).toEqual(['Private']);
  // Only the project went online, and nothing else was turned on.
  expect(await sql('SELECT 1 FROM synced_copies')).toEqual([]);
  const [first] = await onlineTasks(id, a);
  expect(first).toMatchObject({ description: 'Line one\nLine two', due: '2027-03-04', subtasks: [{ title: 'Step', done: true }] });

  await join(b, await inviteByLink(a, users.bob.email), 'bob');
  await dialog(a).getByRole('button', { name: 'Done', exact: true }).click();
  await card(b, 'Second').click();
  await b.getByLabel('Task title').fill('Second by Bob');
  await b.getByRole('button', { name: 'Save changes' }).click();
  await refreshing(a, () => expect(card(a, 'Second by Bob')).toBeVisible({ timeout: 25_000 }));

  // Both have it open. The later one is told, and overwrites nothing silently.
  await card(a, 'Doing').click();
  await card(b, 'Doing').click();
  await a.getByLabel('Task title').fill('Doing by Alice');
  await b.getByLabel('Task title').fill('Doing by Bob');
  await a.getByRole('button', { name: 'Save changes' }).click();
  await expect(card(a, 'Doing by Alice')).toBeVisible();
  await b.getByRole('button', { name: 'Save changes' }).click();
  await expect(b.getByText('Someone else changed the title')).toBeVisible();
  await expect(b.getByLabel('Task title')).toHaveValue('Doing by Bob');
  expect(await liveTasks(a, id)).toContain('Doing by Alice');
});

test('a lost answer leads to one online project', async ({ newDevice }) => {
  const { page } = await newDevice();
  await signIn(page, 'alice');
  await openWith(page, board(tasks));
  let lost = 0;
  await page.route('**/ShareLocalProject', async route => { if (lost++) return route.continue(); await route.fetch(); await route.abort(); });
  await shareButton(page).click();
  await moveOnline(page);
  await expect(dialog(page).getByRole('alert')).toContainText('did not answer', { timeout: 20_000 });
  expect(await names(page)).toEqual(['Website', 'Workspace']);
  await dialog(page).getByRole('button', { name: 'Try again' }).click();
  await expect(inviteField(page)).toBeVisible({ timeout: 20_000 });
  await expectMoved(page);
});

test('a reload in the middle, and an edit made meanwhile, lose nothing', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const { page, context } = await newDevice();
  await signIn(page, 'alice');
  await openWith(page, board(tasks));
  // The server has the project, but this page never hears of it.
  let arrived = () => {};
  const received = new Promise<void>(resolve => { arrived = resolve; });
  await page.route('**/ShareLocalProject', async route => { await route.fetch(); arrived(); });
  await shareButton(page).click();
  await moveOnline(page);
  await received;
  await expect(dialog(page).getByRole('button', { name: 'Moving online…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  // The page goes away, and the project is changed before the move goes on.
  await page.goto('about:blank');
  const other = await context.newPage();
  await other.route('**/*Project*', route => route.request().url().includes('soloboard.v1') ? route.abort() : route.continue());
  await other.goto(`/projects/${websiteId}`);
  await createTask(other, 'Added meanwhile');
  await expect.poll(() => storedTitles(other)).toContain('Added meanwhile');
  await other.unrouteAll({ behavior: 'ignoreErrors' });
  await other.goto(`/projects/${websiteId}`);
  await expect(inviteField(other)).toBeVisible({ timeout: 30_000 });
  const live = await liveProjects();
  expect(live).toHaveLength(1);
  expect((await liveTasks(other, live[0].id)).sort()).toEqual(['Added meanwhile', 'Doing', 'Finished', 'First', 'Second']);
  expect(await names(other)).toEqual(['Workspace']);
  expect(await pendingMoves(other)).toBeNull();
});

test('stop sharing with a member present, with a lost answer, and sharing again', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await signIn(a, 'alice');
  await openWith(a, board(tasks));
  await shareNow(a);
  const firstKey = await keyOf((await liveProjects())[0].id, a);
  await join(b, await inviteByLink(a, users.bob.email), 'bob');
  await a.reload();
  await shareButton(a).click();
  const unused = await inviteByLink(a, users.carol.email);
  let lost = 0;
  await a.route('**/StopSharing', async route => { if (lost++) return route.continue(); await route.fetch(); await route.abort(); });
  // The server does not hear at first that the project is saved.
  await a.route('**/ForgetStoppedProject', route => route.abort());
  await dialog(a).getByRole('button', { name: 'Stop sharing' }).click();
  await expect(a.getByRole('alertdialog')).toContainText('1 other person will lose access. Pending invites stop working');
  await a.getByRole('alertdialog').getByRole('button', { name: 'Stop sharing' }).click();
  // It goes on by itself, because the server answers again.
  await expect(a.getByText('“Website” is back in this browser')).toBeVisible();
  expect(lost).toBe(2);
  expect(await names(a)).toEqual(['Website', 'Workspace']);
  expect(await storedTitles(a)).toEqual(['Doing', 'Finished', 'First', 'Second']);
  expect(await liveProjects()).toEqual([]);
  expect(await sql('SELECT id FROM tasks')).not.toEqual([]);
  expect(await pendingMoves(a)).toContain('saved');
  // It is told on the next visit, and then has nothing left of it.
  await a.unroute('**/ForgetStoppedProject');
  await a.reload();
  await expect.poll(() => sql('SELECT id FROM tasks')).toEqual([]);
  expect(await sql("SELECT id FROM projects WHERE content<>''")).toEqual([]);
  await expect.poll(() => pendingMoves(a)).toBeNull();
  await expect(nav(a, 'Website')).toHaveCount(1);
  await expect(card(a, 'First')).toBeVisible();

  await refreshing(b, () => expect(b.getByText('no longer available to you')).toBeVisible({ timeout: 25_000 }));
  await expect(b).toHaveURL(/\/$/);
  await expect(nav(b, 'Website')).toHaveCount(0);
  await b.goto(unused);
  await expect(b.getByText('invalid or has expired')).toBeVisible();

  // It is an ordinary project again.
  await createTask(a, 'Personal again');
  await shareNow(a);
  const live = await liveProjects();
  expect(live).toHaveLength(1);
  expect(await liveTasks(a, live[0].id)).toContain('Personal again');
  expect(await keyOf(live[0].id, a)).not.toBe(firstKey);
  expect(await names(a)).toEqual(['Workspace']);
});

test('a full browser keeps the project shared, and a failed write can be repeated', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const { page } = await newDevice();
  await signIn(page, 'alice');
  await openWith(page, board(tasks));
  await shareNow(page);
  // This browser refuses to store the returned project.
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    const w = window as unknown as { restoreStorage: () => void };
    w.restoreStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'soloboard-data') throw new DOMException('full', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  let stops = 0;
  page.on('requestfinished', request => { if (request.url().endsWith('/StopSharing')) stops++; });
  await stopSharing(page);
  await expect(page.locator('.notice-bar', { hasText: 'is not finished' })).toContainText('storage is full');
  // It tries once more by itself, then waits for the person.
  await expect.poll(() => stops).toBe(2);
  expect(await pendingMoves(page)).toContain('stop');
  await page.evaluate(() => (window as unknown as { restoreStorage: () => void }).restoreStorage());
  await page.locator('.notice-bar', { hasText: 'is not finished' }).getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, 'First')).toBeVisible();
  expect(await names(page)).toEqual(['Website', 'Workspace']);

  // Too little room is noticed before anything changes.
  await shareNow(page);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const { projects } = await storedData(page);
  // Leaves about 1000 characters of the 5 MiB, which the sign-in and settings share.
  const others = await page.evaluate(() => Object.keys(localStorage).reduce((sum, key) => sum + key.length + (key === 'soloboard-data' ? 0 : localStorage.getItem(key)!.length), 0));
  const count = 265, workspace = { projects: projects.filter(p => p.id === 'workspace') };
  const filled = (size: number) => board(Array.from({ length: count }, (_, i) => ({ title: `Filler ${i}`, projectId: 'workspace', description: 'x'.repeat(size) })), workspace);
  const size = Math.floor((5 * 1024 * 1024 - 1000 - others - filled(0).length) / count);
  await openWith(page, filled(size), new URL(page.url()).pathname);
  await shareButton(page).click();
  await stopSharing(page);
  await expect(page.getByRole('alertdialog').getByRole('alert')).toContainText('not enough room');
  expect(await liveProjects()).toHaveLength(1);
});

test('offline and signed out, shared projects wait while personal ones work', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const { page, goOffline, goOnline } = await newDevice();
  await signIn(page, 'alice');
  await openWith(page, board(tasks));
  await createProject(page, 'Personal');
  await nav(page, 'Website').click();
  await shareNow(page);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await goOffline();
  await expect(page.getByText('This project is online')).toBeVisible();
  await expect(shareButton(page)).toHaveCount(0);
  await nav(page, 'Personal').click();
  await createTask(page, 'Written offline');
  await expect(card(page, 'Written offline')).toBeVisible();
  await shareButton(page).click();
  await moveOnline(page);
  await expect(dialog(page).getByRole('alert')).toContainText('You are offline');
  await dialog(page).getByRole('button', { name: 'Close' }).last().click();
  await goOnline();
  await nav(page, 'Website').click();
  await refreshing(page, () => expect(card(page, 'First')).toBeVisible({ timeout: 25_000 }));
  // The attempt made offline left nothing behind that goes on by itself.
  expect(await names(page)).toContain('Personal');

  await page.goto('/data');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
  await expect(nav(page, 'Website')).toHaveCount(0);
  await nav(page, 'Personal').click();
  await createTask(page, 'Written signed out');
  await expect(card(page, 'Written signed out')).toBeVisible();
});

test('projects that were shared before keep their owner actions and sub-tasks', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const old = await seedSharedProjects('alice', 'bob');
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  const errors = watchErrors(a);
  await signInWithKeys(a, 'alice');
  await signInWithKeys(b, 'bob');
  await nav(b, 'Old shared project').click();
  await nav(a, 'Old shared project').click();
  await card(a, 'Old shared task').click();
  await a.getByLabel('New sub-task').fill('Online step');
  await a.keyboard.press('Enter');
  await expect.poll(async () => (await onlineTasks(old.shared.id)).find(t => t.title === 'Old shared task')?.subtasks).toMatchObject([{ title: 'Online step' }]);
  await a.keyboard.press('Escape');

  await b.getByRole('button', { name: 'Options for Old shared project' }).click();
  await expect(b.getByRole('button', { name: 'Members', exact: true })).toBeVisible();
  await expect(b.getByRole('button', { name: 'Rename', exact: true })).toHaveCount(0);
  await b.keyboard.press('Escape');

  await a.getByRole('button', { name: 'Options for Old shared project' }).click();
  await a.getByRole('button', { name: 'Rename', exact: true }).click();
  await dialog(a).getByLabel('Name').fill('Renamed project');
  await a.keyboard.press('Enter');
  await refreshing(b, () => expect(b.getByRole('heading', { name: 'Renamed project' })).toBeVisible({ timeout: 25_000 }));

  await a.getByRole('button', { name: 'Options for Renamed project' }).click();
  await a.getByRole('button', { name: 'Delete project' }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Delete project' }).click();
  await expect(a.getByText('“Renamed project” deleted')).toBeVisible();
  await refreshing(b, () => expect(nav(b, 'Renamed project')).toHaveCount(0, { timeout: 25_000 }));
  await expect(b.getByText('no longer available to you')).toBeVisible();
  expect(await sql('SELECT user_id FROM project_members WHERE project_id=$1 AND user_id<>$2', [old.shared.id, users.bob.id])).toEqual([]);
  expect((await api(b).listProjects({})).projects.map(p => p.id)).not.toContain(old.shared.id);
  // It was never stored here.
  expect(await names(a)).not.toContain('Renamed project');
  expect(errors).toEqual([]);
});

test('with sync on, the project leaves the synced copy and comes back to it', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await openWith(a, board(tasks));
  await turnOnSync(a, 'alice');
  await expectSynced(a);
  await turnOnSync(b, 'alice');
  await expectSynced(b);
  expect(await names(b)).toEqual(['Website', 'Workspace']);
  await nav(b, 'Website').click();
  await nav(a, 'Website').click();

  // A change that was not synced yet moves along.
  await createTask(a, 'Just added');
  await shareButton(a).click();
  await expect(dialog(a)).toContainText('and your synced devices');
  await moveOnline(a);
  await expect(inviteField(a)).toBeVisible({ timeout: 20_000 });
  await refreshing(b, () => expect.poll(() => names(b), { timeout: 30_000 }).toEqual(['Workspace']));
  // The page that was open there follows the project.
  await refreshing(b, async () => expect(b).toHaveURL(new RegExp(`/projects/${(await liveProjects())[0].id}$`), { timeout: 15_000 }));
  await b.reload();
  await expect(nav(b, 'Website')).toHaveCount(1);
  await expect(card(b, 'Just added')).toBeVisible();
  expect(await liveProjects()).toHaveLength(1);

  await stopSharing(a);
  await expect(a.getByText('“Website” is back in this browser')).toBeVisible();
  await refreshing(b, () => expect.poll(() => names(b), { timeout: 30_000 }).toEqual(['Website', 'Workspace']));
  expect(await storedTitles(b)).toEqual(['Doing', 'Finished', 'First', 'Just added', 'Second']);
  await refreshing(b, () => expect(nav(b, 'Website')).toHaveCount(1, { timeout: 25_000 }));
  expect(await liveProjects()).toEqual([]);
});
