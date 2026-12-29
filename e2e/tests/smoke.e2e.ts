import { Code, ConnectError } from '@connectrpc/connect';
import { api, expect, keyOf, openTask, seedSharedProjects, signIn, sql, startBackend, stopBackend, test, users } from '../helpers/test';

const codeOf = (request: Promise<unknown>) => request.then(() => undefined, error => ConnectError.from(error).code);

test('a user signs in and the app and the API accept the session', async ({ newDevice }) => {
  const { page } = await newDevice();
  expect(await codeOf(api(page, { signedIn: false }).listProjects({}))).toBe(Code.Unauthenticated);

  // The app's own first call after signing in, whichever it is.
  const appCall = page.waitForResponse(response => response.url().includes('/soloboard.v1.SoloBoard/') && Boolean(response.request().headers().authorization));
  await signIn(page, 'alice');
  expect((await appCall).status()).toBe(200);
  await expect(page.locator('#root')).not.toBeEmpty();

  await api(page).listProjects({});
  expect(await sql('SELECT name,email FROM users WHERE id=$1', [users.alice.id])).toEqual([{ name: users.alice.name, email: users.alice.email }]);

  await page.reload();
  await api(page).listProjects({});
});

test('seeded accounts are visible to the right people only', async ({ newDevice }) => {
  const old = await seedSharedProjects('alice', 'bob');
  const alice = await newDevice();
  const bob = await newDevice();
  const carol = await newDevice();
  await signIn(alice.page, 'alice');
  await signIn(bob.page, 'bob');
  await signIn(carol.page, 'carol');

  const ids = async (page: typeof alice.page) => (await api(page).listProjects({})).projects.map(p => p.id);
  expect(await ids(alice.page)).toEqual(expect.arrayContaining([old.shared.id, old.invited.id]));
  expect(await ids(bob.page)).toContain(old.shared.id);
  expect(await ids(bob.page)).not.toContain(old.invited.id);
  expect(await codeOf(api(carol.page).listTasks({ projectId: old.shared.id }))).toBe(Code.NotFound);
  const key = await keyOf(old.shared.id);
  expect((await api(bob.page).listTasks({ projectId: old.shared.id })).tasks.map(t => openTask(t.content, key).title)).toEqual(old.shared.tasks.map(t => t.title));

  expect(await codeOf(api(bob.page).acceptInvite({ token: old.invite.token }))).toBe(Code.FailedPrecondition);
  expect((await api(carol.page).acceptInvite({ token: old.invite.token })).id).toBe(old.invited.id);
});

test('the network and the backend can be taken away and given back', async ({ newDevice }) => {
  const device = await newDevice();
  await signIn(device.page, 'dave');
  await api(device.page).listProjects({});

  await device.goOffline();
  await expect(api(device.page).listProjects({})).rejects.toThrow();
  await device.goOnline();
  await api(device.page).listProjects({});

  await stopBackend();
  expect(await codeOf(api(device.page).listProjects({}))).toBe(Code.Unavailable);
  await startBackend();
  await api(device.page).listProjects({});
});
