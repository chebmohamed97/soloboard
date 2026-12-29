import type { Page } from '@playwright/test';
import { Code, ConnectError } from '@connectrpc/connect';
import { api, card, completeSignIn, createProject, expect, inviteByLink, keyOf, keysIn, nav, newTaskProjects, onlineTasks, projectKeyId, refreshing, sealContent, seedMember, seedProject, seedSharedProjects, shareButton, signIn, signInWithKeys, sql, test, users } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const codeOf = (request: Promise<unknown>) => request.then(() => undefined, error => ConnectError.from(error).code);

test('an invite is only for its address, and waits while somebody switches accounts', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const old = await seedSharedProjects('alice', 'bob');
  const { page } = await newDevice();
  await signIn(page, 'dave');
  await createProject(page, 'Own project');
  await page.goto(old.invite.link);
  const wrong = dialog(page).filter({ hasText: 'This invite is for another email address' });
  await expect(wrong).toContainText(users.dave.email);
  // Neither the screen nor the browser has anything of the project.
  await expect(page.getByText(/Old invited|Locked project|carol/)).toHaveCount(0);
  expect(await keysIn(page, 'dave')).toEqual({});
  const answer = await api(page).acceptInvite({ token: old.invite.token }).catch(error => ConnectError.from(error));
  expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${old.invited.id}|${users.carol.email}`));
  expect(await sql('SELECT 1 FROM project_members WHERE project_id=$1', [old.invited.id])).toEqual([]);

  await wrong.getByRole('button', { name: 'Use another account' }).click();
  await expect(dialog(page)).toContainText('invited to a shared project', { timeout: 20_000 });
  await dialog(page).getByRole('button', { name: /^Sign in/ }).click();
  await completeSignIn(page, 'carol');
  await expect(page.getByRole('heading', { name: 'Old invited project' })).toBeVisible();
  await expect(card(page, 'Old invited task')).toBeVisible();
  // Signing in as somebody else keeps the tasks of this browser.
  await expect(nav(page, 'Own project')).toBeVisible();
});

test('invites for two people are independent, and one can be cancelled', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  const { page: a } = await newDevice(), { page: b } = await newDevice(), { page: c } = await newDevice();
  await signInWithKeys(a, 'alice');
  await nav(a, 'Team').click();
  await shareButton(a).click();
  const forBob = await inviteByLink(a, ` ${users.bob.email.toUpperCase()} `);
  await dialog(a).getByRole('button', { name: 'Invite someone else' }).click();
  const forCarol = await inviteByLink(a, users.carol.email, 'Can view');
  await dialog(a).getByRole('button', { name: 'Invite someone else' }).click();
  await a.getByLabel('Invite by email address').fill(users.alice.email);
  await a.getByRole('button', { name: 'Create link' }).click();
  await expect(dialog(a).getByRole('alert')).toHaveText('This is your own address.');
  await dialog(a).getByRole('button', { name: `Cancel the invite for ${users.bob.email}` }).click();
  await expect(dialog(a).getByText(users.bob.email)).toHaveCount(0);

  await signIn(b, 'bob');
  await b.goto(forBob);
  await expect(b.getByText('invalid or has expired')).toBeVisible();
  await signIn(c, 'carol');
  await c.goto(forCarol);
  await expect(card(c, 'Plan party')).toBeVisible();
  expect(await sql('SELECT user_id,role FROM project_members WHERE project_id=$1', [project.id])).toEqual([{ user_id: users.carol.id, role: 'viewer' }]);
});

test('a viewer reads everything and changes nothing, until the owner lets them', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'Plan party', description: 'With cake', subtasks: [{ id: 'a'.repeat(32), title: 'Buy cake', done: false }] }, { title: 'Old', status: 'done' }] });
  await seedMember('alice', project.id, 'bob', 'viewer');
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await signInWithKeys(a, 'alice');
  await signInWithKeys(b, 'bob');
  await nav(b, 'Team').click();
  await expect(b.getByText('View only')).toBeVisible();
  expect(await newTaskProjects(b)).toEqual(['Workspace']);
  await card(b, 'Plan party').click();
  await expect(dialog(b).getByLabel('Sub-task', { exact: true })).toHaveValue('Buy cake');
  await expect(dialog(b).getByLabel('Sub-task', { exact: true })).toBeDisabled();
  await expect(dialog(b).getByRole('button', { name: /^(Save changes|Delete)$/ })).toHaveCount(0);
  await b.keyboard.press('Escape');
  await expect(b.locator('.task-card', { hasText: 'Plan party' })).toHaveAttribute('draggable', 'false');

  const key = await keyOf(project.id), keyId = projectKeyId(key), content = new Uint8Array(sealContent({ title: 'Mine', description: '', subtasks: [] }, key, 'task'));
  const [task] = project.tasks;
  const refused = [
    () => api(b).createTask({ projectId: project.id, content, keyId, columnId: 'todo' }), () => api(b).updateTask({ taskId: task.id, content, keyId, version: 1 }),
    () => api(b).moveTask({ taskId: task.id, columnId: 'done' }), () => api(b).deleteTask({ taskId: task.id }), () => api(b).deleteFinishedTasks({ projectId: project.id }),
  ];
  for (const request of refused) expect(await codeOf(request())).toBe(Code.PermissionDenied);
  expect((await onlineTasks(project.id)).map(t => [t.title, t.column, t.deleted])).toEqual([['Plan party', 'todo', false], ['Old', 'done', false]]);

  await nav(a, 'Team').click();
  await shareButton(a).click();
  const role = dialog(a).getByLabel('What Bob Test can do');
  await expect(role).toHaveValue('viewer');
  await role.selectOption({ label: 'Can edit' });
  await expect.poll(async () => (await sql('SELECT role FROM project_members WHERE project_id=$1', [project.id]))[0].role).toBe('editor');
  await refreshing(b, () => expect(b.getByText('View only')).toHaveCount(0, { timeout: 25_000 }));
  expect(await newTaskProjects(b)).toContain('Team');

  // The right goes away while an edit is open. The text can still be copied.
  await card(b, 'Plan party').click();
  await b.getByLabel('Task title').fill('Plan a big party');
  await role.selectOption({ label: 'Can view' });
  await expect.poll(async () => (await sql('SELECT role FROM project_members WHERE project_id=$1', [project.id]))[0].role).toBe('viewer');
  await refreshing(b, () => expect(b.getByText('View only')).toBeVisible({ timeout: 25_000 }));
  await expect(b.getByLabel('Task title')).toHaveValue('Plan a big party');
  expect((await onlineTasks(project.id))[0].title).toBe('Plan party');
});
