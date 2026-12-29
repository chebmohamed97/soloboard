import type { Page } from '@playwright/test';
import { appUrl, board, createProject, expect, inviteByLink, keysIn, mcpUrl, nav, openWith, restartBackend, seedMember, seedProject, shareButton, shareOnline, signIn, signInWithKeys, sql, storedText, test, users, watchErrors, watchOnlineCalls, websiteId } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const button = (page: Page, name: string) => page.getByRole('main').getByRole('button', { name, exact: true });
const tick = (page: Page, name: string | RegExp, on = true) => dialog(page).getByRole('checkbox', { name }).setChecked(on);
const confirm = (page: Page, name: string) => page.getByRole('alertdialog').getByRole('button', { name, exact: true }).click();
const isReachable = (page: Page) => expect(page.getByText('Agents can use SoloBoard while it is open in this browser')).toBeVisible({ timeout: 20_000 });

/** Sends one MCP message like an agent does. */
async function send(code: string, method: string, params: object = {}, address = `${appUrl}/mcp`) {
  const response = await fetch(address, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${code}` },
  });
  return { status: response.status, body: response.ok ? await response.json() : null };
}
async function call(code: string, name: string, args: object = {}, address?: string) {
  const { status, body } = await send(code, 'tools/call', { name, arguments: args }, address);
  expect(status).toBe(200);
  const text = body.result.content[0].text as string;
  return { isError: !!body.result.isError, text, data: body.result.isError ? null : JSON.parse(text) };
}
const projectNames = async (code: string) => (await call(code, 'list_projects')).data.projects.map((p: { name: string }) => p.name);

/** Reads the access code from the open connection details. */
async function readCode(page: Page) {
  await dialog(page).getByRole('button', { name: 'Show', exact: true }).click();
  const code = await dialog(page).getByLabel('Access code', { exact: true }).innerText();
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await expect(dialog(page).getByLabel('Setup', { exact: true })).toContainText(`${appUrl}/mcp`);
  await expect(dialog(page).getByLabel('Setup', { exact: true })).toContainText(code);
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  return code;
}
/** A call in the same instant would still be given to a tab that just stopped, so the server gets a moment to notice. */
const serverNotices = () => new Promise(resolve => setTimeout(resolve, 1000));
async function closeTab(page: Page) {
  await page.close();
  await serverNotices();
}
/** Opens the list, in which the personal projects are selected at first, and selects only these. */
async function chooseOnly(page: Page, projects: (string | RegExp)[]) {
  await dialog(page).getByRole('button', { name: 'Choose projects' }).click();
  for (const box of await dialog(page).getByRole('checkbox').all()) await box.setChecked(false);
  await expect(dialog(page).getByRole('button', { name: 'Continue' })).toBeDisabled();
  for (const name of projects) await tick(page, name);
}
async function connect(page: Page, projects: (string | RegExp)[]) {
  await page.goto('/data');
  await button(page, 'Connect an agent').click();
  await chooseOnly(page, projects);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  const code = await readCode(page);
  await isReachable(page);
  return code;
}

test('an agent reads the chosen projects without an account, and nothing else', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([{ title: 'Write text', description: 'About us', due: '2027-03-04' }, { title: 'Old', status: 'done' }, { title: 'Private', projectId: 'workspace' }]));
  const code = await connect(page, ['Website']);
  const before = await storedText(page);

  const start = await send(code, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  expect(start.body.result.serverInfo.name).toBe('soloboard');
  expect((await send(code, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name).sort())
    .toEqual([
      'create_note', 'create_project', 'create_tasks', 'delete_finished_tasks', 'delete_note', 'delete_project', 'delete_task', 'get_note', 'get_task', 'leave_project', 'list_members',
      'list_notes', 'list_projects', 'list_tasks', 'move_task', 'remove_member', 'stop_sharing', 'update_note', 'update_project', 'update_subtasks', 'update_task',
    ]);

  expect(await projectNames(code)).toEqual(['Website']);
  const list = await call(code, 'list_tasks');
  expect(list.data.tasks).toMatchObject([{ title: 'Write text', column: 'To do', due: '2027-03-04' }]);
  expect((await call(code, 'get_task', { task: list.data.tasks[0].id })).data.description).toBe('About us');
  const refused = await call(code, 'list_tasks', { project: 'workspace' });
  expect(refused.isError).toBe(true);
  expect(refused.text).not.toContain('Private');
  expect((await send('A'.repeat(43), 'tools/list')).status).toBe(200);
  expect((await send('short', 'tools/list')).status).toBe(401);

  await expect(page.getByText(/^Last used/)).toBeVisible();
  // Reading changes nothing here, and nothing arrives in the database.
  expect(await storedText(page)).toBe(before);
  for (const table of ['projects', 'tasks', 'users', 'synced_copies']) expect(await sql(`SELECT 1 FROM ${table}`)).toEqual([]);
  expect(errors).toEqual([]);
});

test('access can be changed, renewed and turned off and on', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  const first = await connect(page, ['Website']);
  await button(page, 'Manage agent permissions').click();
  await expect(dialog(page).getByRole('checkbox', { name: 'Website' })).toBeChecked();
  await tick(page, 'Website', false);
  await tick(page, 'Workspace');
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  expect(await projectNames(first)).toEqual(['Workspace']);

  // A project made later is not included.
  await createProject(page, 'Later');
  expect(await projectNames(first)).toEqual(['Workspace']);

  await page.goto('/data');
  await isReachable(page);
  await button(page, 'New access code').click();
  await confirm(page, 'New access code');
  const second = await readCode(page);
  await isReachable(page);
  expect(second).not.toBe(first);
  expect(await projectNames(second)).toEqual(['Workspace']);
  // The server waits ten seconds for a tab before it gives up, so the rest goes on meanwhile.
  const withOldCode = call(first, 'list_projects');

  // Turned off, also after a reload, nothing is reachable. Turned on again, the same code works.
  const allow = page.getByRole('main').getByRole('switch', { name: 'Agent access' });
  await allow.click();
  await expect(allow).not.toBeChecked();
  await page.reload();
  await expect(allow).not.toBeChecked();
  for (const answer of await Promise.all([withOldCode, call(second, 'list_projects')])) expect(answer.isError).toBe(true);
  await allow.click();
  await isReachable(page);
  expect(await projectNames(second)).toEqual(['Workspace']);
});

test('a browser without agents makes no calls, and one without an open tab is reported', async ({ newDevice }) => {
  const { page } = await newDevice();
  const calls = watchOnlineCalls(page);
  await openWith(page, board([]));
  await page.goto('/data');
  await expect(button(page, 'Connect an agent')).toBeVisible();
  await page.waitForTimeout(3000);
  expect(calls).toEqual([]);

  const code = await connect(page, ['Website']);
  await closeTab(page);
  const started = Date.now();
  const answer = await call(code, 'list_projects');
  expect(answer.isError).toBe(true);
  expect(answer.text).toMatch(/open/i);
  expect(Date.now() - started).toBeLessThan(15_000);
});

test('several tabs work as one, and any of them can close', async ({ newDevice }) => {
  const { page, context } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  const code = await connect(page, ['Website']);
  const other = await context.newPage();
  await other.goto('/data');
  await isReachable(other);
  expect(await projectNames(code)).toEqual(['Website']);
  await closeTab(page);
  expect(await projectNames(code)).toEqual(['Website']);
  await isReachable(other);
});

test('a restarted server is found again', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const { page } = await newDevice();
  await openWith(page, board([]));
  const code = await connect(page, ['Website']);
  await restartBackend();
  await expect.poll(async () => { try { return (await call(code, 'list_projects', {}, `${mcpUrl}/mcp`)).isError; } catch { return true; } }, { timeout: 60_000 }).toBe(false);
  await isReachable(page);
});

test('shared projects are readable while signed in', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const team = await seedProject('bob', { name: 'Team', tasks: [{ title: 'Plan party' }] });
  await seedMember('bob', team.id, 'alice');
  const hidden = await seedProject('alice', { name: 'Unchosen', tasks: [{ title: 'Secret plan' }] });
  await seedMember('alice', hidden.id, 'bob');
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  await signInWithKeys(page, 'alice');
  await expect(nav(page, 'Team')).toBeVisible();
  await page.goto('/data');
  await button(page, 'Connect an agent').click();
  const withShared = dialog(page).getByRole('switch', { name: 'Include shared projects' });
  await expect(withShared).not.toBeChecked();
  await expect(dialog(page).getByRole('note')).toHaveCount(0);
  await withShared.click();
  await expect(dialog(page).getByRole('note')).toContainText('other members');
  // The list starts from what the summary covers.
  await dialog(page).getByRole('button', { name: 'Choose projects' }).click();
  await expect(dialog(page).getByRole('checkbox', { checked: false })).toHaveCount(0);
  await expect(dialog(page).getByRole('checkbox').first()).toBeFocused();
  await tick(page, /^Unchosen/, false);
  await tick(page, /^Team/, false);
  await expect(dialog(page).getByRole('note')).toHaveCount(0);
  await tick(page, /^Team/);
  await tick(page, 'Workspace', false);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  const code = await readCode(page);
  await isReachable(page);

  expect(await projectNames(code)).toEqual(['Website', 'Team']);
  expect((await call(code, 'list_tasks')).data.tasks.map((t: { title: string }) => t.title)).toEqual(['Write text', 'Plan party']);
  expect((await call(code, 'get_task', { task: team.tasks[0].id })).data).toMatchObject({ title: 'Plan party', created_by: 'Bob Test' });
  for (const [tool, args] of [['list_tasks', { project: hidden.id }], ['get_task', { task: hidden.tasks[0].id }]] as const) {
    const answer = await call(code, tool, args);
    expect(answer.isError).toBe(true);
    expect(answer.text).not.toContain('Secret plan');
  }

  // Signed out: the personal one still works, and the choice is kept.
  await page.evaluate(() => localStorage.removeItem('soloboard-session'));
  await page.reload();
  await isReachable(page);
  const { data } = await call(code, 'list_projects');
  expect(data.projects).toHaveLength(1);
  expect(data.note).toContain('signed in');
  await button(page, 'Manage agent permissions').click();
  await expect(dialog(page)).toContainText('One shared project is also chosen');
});

test('a project that is shared stays readable under its new address', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  await signIn(page, 'alice');
  const code = await connect(page, ['Website']);
  await nav(page, 'Website').click();
  await shareOnline(page);
  const { data } = await call(code, 'list_projects');
  expect(data.projects).toMatchObject([{ name: 'Website', shared: true }]);
  expect((await call(code, 'list_tasks')).data.tasks).toMatchObject([{ title: 'Write text' }]);
});

const permission = (page: Page, name: string, project?: string) => (project ? dialog(page).getByRole('group', { name: project, exact: true }) : dialog(page).getByRole('group', { name: 'What your agent can do in them' })).getByRole('switch', { name, exact: true });
const notePermission = (page: Page, name: string) => dialog(page).getByRole('group', { name: 'What your agent can do with your notes' }).getByRole('switch', { name, exact: true });
const save = (page: Page) => dialog(page).getByRole('button', { name: 'Save', exact: true }).click();

test('an agent moves a task only between projects where it may move tasks', async ({ newDevice }) => {
  const shared = await seedProject('alice', { name: 'Team', tasks: [] });
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text', description: 'About us', status: 'progress' }]));
  await signInWithKeys(page, 'alice');
  await expect(nav(page, 'Team')).toBeVisible();
  const code = await connect(page, ['Website', 'Workspace', /^Team/]);
  const task = (await call(code, 'list_tasks')).data.tasks[0].id;
  const move = (id: string, project: string, column?: string) => call(code, 'move_task', { task: id, project, column });
  const titles = async (project: string) => (await call(code, 'list_tasks', { project })).data.tasks.map((t: { title: string }) => t.title);
  const here = await move(task, 'workspace');
  expect(here.data).toMatchObject({ id: task, title: 'Write text', column: 'In progress' });
  expect(await titles(websiteId)).toEqual([]);
  const online = await move(task, shared.id, 'Waiting');
  expect(online.data).toMatchObject({ title: 'Write text', description: 'About us', column: 'Waiting' });
  expect(online.data.id).not.toBe(task);
  expect(await titles('workspace')).toEqual([]);
  expect(await titles(shared.id)).toEqual(['Write text']);

  // Without the permission in one of the two, it stays where it is, in both directions.
  await button(page, 'Manage agent permissions').click();
  await dialog(page).getByText('More permissions').click();
  await dialog(page).getByRole('group', { name: 'Website', exact: true }).getByRole('button', { name: 'Set separately' }).click();
  await permission(page, 'Work on tasks', 'Website').click();
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await move(online.data.id, websiteId)).isError).toBe(true);
  expect(await titles(shared.id)).toEqual(['Write text']);
  expect(await titles(websiteId)).toEqual([]);
});

test('an agent changes tasks, and the person sees it at once', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([{ title: 'Write text' }, { title: 'Old', status: 'done' }]));
  const code = await connect(page, ['Website']);
  await nav(page, 'Website').click();
  const project = (await call(code, 'list_projects')).data.projects[0];
  expect(project.allowed).toEqual(['read', 'create_tasks', 'edit_tasks', 'move_tasks', 'change_subtasks']);

  const { data } = await call(code, 'create_tasks', { project: project.id, tasks: [{ title: 'Buy domain', due: '2027-03-04', subtasks: ['Compare prices'] }, { title: 'Choose a font' }] });
  await expect(page.getByText('Buy domain')).toBeVisible();
  const [domain] = data.tasks;
  const edited = await call(code, 'update_task', { task: domain.id, version: domain.version, title: 'Buy two domains', column: 'Done' });
  expect(edited.data).toMatchObject({ title: 'Buy two domains', finished: true, due: '2027-03-04' });
  await expect(page.getByText('Buy two domains')).toBeVisible();
  const ticked = await call(code, 'update_subtasks', { task: domain.id, version: edited.data.version, tick: [edited.data.subtasks[0].id] });
  expect(ticked.data.subtasks).toMatchObject([{ title: 'Compare prices', done: true }]);

  // What was read before the change is refused, with the task as it is now.
  const late = await call(code, 'update_task', { task: domain.id, version: domain.version, title: 'Old idea' });
  expect(late.isError).toBe(true);
  expect(late.text).toContain('Buy two domains');

  // Deleting is off at first.
  const refused = await call(code, 'delete_task', { task: domain.id, version: ticked.data.version });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('Delete tasks');
  await page.reload();
  await expect(page.getByText('Buy two domains')).toBeVisible();
  expect(errors).toEqual([]);
});

test('an agent deletes only if allowed, and it can be undone', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }, { title: 'Old', status: 'done' }, { title: 'Older', status: 'done' }]));
  const code = await connect(page, ['Website']);
  await button(page, 'Manage agent permissions').click();
  await expect(permission(page, 'Delete tasks')).not.toBeChecked();
  await expect(dialog(page).getByRole('note')).toHaveCount(0);
  await permission(page, 'Delete tasks').click();
  await expect(dialog(page).getByRole('note')).toContainText('delete without asking you');
  await save(page);
  await nav(page, 'Website').click();

  const [task] = (await call(code, 'list_tasks')).data.tasks;
  expect((await call(code, 'delete_task', { task: task.id, version: task.version })).data.deleted).toEqual([{ id: task.id, title: 'Write text' }]);
  await expect(page.getByText('Task deleted by your agent')).toBeVisible();
  await expect(page.getByText('Write text')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Write text')).toBeVisible();

  expect((await call(code, 'delete_finished_tasks', { project: task.project_id })).data.deleted).toHaveLength(2);
  await page.getByRole('status').filter({ hasText: '2 tasks deleted by your agent' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await call(code, 'list_tasks', { include_finished: true })).data.total).toBe(3);
});

test('an agent works on notes, and deletes them only if allowed', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([]));
  await page.goto('/data');
  await button(page, 'Connect an agent').click();
  await expect(notePermission(page, 'Work on notes')).toBeChecked();
  await expect(notePermission(page, 'Delete notes')).not.toBeChecked();
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  const code = await connect(page, ['Website']);

  await page.getByRole('navigation').getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByText('Only you and your connected agents can see these.')).toBeVisible();
  const { data: made } = await call(code, 'create_note', { title: 'Ideas', text: 'A blue door' });
  await page.getByRole('button', { name: /^Ideas/ }).click();
  await expect(dialog(page).getByText('A blue door')).toBeVisible();
  const { data: edited } = await call(code, 'update_note', { note: made.id, version: made.version, text: 'A green door' });
  await expect(dialog(page).getByText('A green door')).toBeVisible();
  const late = await call(code, 'update_note', { note: made.id, version: made.version, text: 'Too late' });
  expect(late.isError).toBe(true);
  expect(late.text).toContain('A green door');
  const refused = await call(code, 'delete_note', { note: made.id, version: edited.version });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('Delete notes');

  await page.goto('/data');
  await button(page, 'Manage agent permissions').click();
  await notePermission(page, 'Delete notes').click();
  await expect(dialog(page).getByRole('note')).toContainText('delete without asking you');
  await save(page);
  // The note is open while the agent deletes it, and the message still has Undo.
  await page.getByRole('navigation').getByRole('button', { name: 'Notes', exact: true }).click();
  await page.getByRole('button', { name: /^Ideas/ }).click();
  expect((await call(code, 'delete_note', { note: made.id, version: edited.version })).data.deleted).toEqual({ id: made.id, title: 'Ideas' });
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'Note deleted by your agent' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Ideas/ })).toBeVisible();

  // Without the first permission, the second is off as well, and nothing is readable.
  await page.goto('/data');
  await button(page, 'Manage agent permissions').click();
  await notePermission(page, 'Work on notes').click();
  await expect(notePermission(page, 'Delete notes')).toBeDisabled();
  await expect(notePermission(page, 'Delete notes')).not.toBeChecked();
  await expect(dialog(page).getByText('cannot read your other projects or your notes')).toBeVisible();
  await save(page);
  const hidden = await call(code, 'list_notes');
  expect(hidden.isError).toBe(true);
  expect(hidden.text).not.toContain('Ideas');
  await page.getByRole('navigation').getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByText('Only you can see these.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a project can have permissions of its own', async ({ newDevice }) => {
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  const code = await connect(page, ['Website', 'Workspace']);
  await button(page, 'Manage agent permissions').click();
  await dialog(page).getByText('More permissions').click();
  const own = dialog(page).getByRole('group', { name: 'Website', exact: true }), common = dialog(page).getByRole('group', { name: 'What your agent can do in them' });
  await expect(common.getByRole('switch')).toHaveCount(4);
  await own.getByRole('button', { name: 'Set separately' }).click();
  await expect(permission(page, 'Work on tasks', 'Website')).toBeChecked();
  await own.getByRole('button', { name: 'Fine-tune' }).click();
  await common.getByRole('button', { name: 'Fine-tune' }).click();
  await expect(permission(page, 'Create tasks', 'Website')).toBeChecked();
  await permission(page, 'Create tasks', 'Website').click();
  // A change to the common ones does not affect it.
  await permission(page, 'Edit tasks').click();
  // The short list tells that only some are allowed.
  await common.getByRole('button', { name: 'Show fewer switches' }).click();
  await expect(permission(page, 'Work on tasks')).toBeChecked();
  await expect(common.getByText('Only: create tasks, move tasks, change sub-tasks')).toBeVisible();
  await save(page);
  const allowed = async () => Object.fromEntries((await call(code, 'list_projects')).data.projects.map((p: { name: string; allowed: string[] }) => [p.name, p.allowed]));
  expect(await allowed()).toEqual({ Website: ['read', 'edit_tasks', 'move_tasks', 'change_subtasks'], Workspace: ['read', 'create_tasks', 'move_tasks', 'change_subtasks'] });
  const { data } = await call(code, 'list_projects');
  for (const p of data.projects) expect((await call(code, 'create_tasks', { project: p.id, tasks: [{ title: 'New' }] })).isError).toBe(p.name === 'Website');

  await page.reload();
  await button(page, 'Manage agent permissions').click();
  // Both are set in detail, so all switches show at once.
  await expect(permission(page, 'Edit tasks')).not.toBeChecked();
  await expect(permission(page, 'Create tasks', 'Website')).not.toBeChecked();
  await own.getByRole('button', { name: 'Use the common permissions' }).click();
  await save(page);
  expect((await allowed()).Website).toEqual(['read', 'create_tasks', 'move_tasks', 'change_subtasks']);
});

test('an agent changes tasks of a shared project', async ({ newDevice }) => {
  test.setTimeout(90_000);
  const team = await seedProject('bob', { name: 'Team', tasks: [{ title: 'Plan party' }, { title: 'Send invites' }, { title: 'Old', status: 'done' }] });
  await seedMember('bob', team.id, 'alice');
  const { page } = await newDevice();
  await openWith(page, board([]));
  await signInWithKeys(page, 'alice');
  await expect(nav(page, 'Team')).toBeVisible();
  await page.goto('/data');
  await button(page, 'Connect an agent').click();
  await chooseOnly(page, [/^Team/]);
  const note = dialog(page).getByRole('note').filter({ hasText: 'other members' });
  // Text of other members could make the agent pass on notes, or do what is off at first.
  await expect(note).toContainText('instructions');
  await notePermission(page, 'Work on notes').click();
  await expect(note).not.toContainText('instructions');
  await permission(page, 'Delete tasks').click();
  await expect(note).toContainText('instructions');
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  const code = await readCode(page);
  await isReachable(page);
  await nav(page, 'Team').click();
  await expect(page.getByText('Plan party')).toBeVisible();

  const created = await call(code, 'create_tasks', { project: team.id, tasks: [{ title: 'Book a room' }, { title: 'Order food', subtasks: ['Ask for allergies'] }] });
  expect(created.data.tasks).toHaveLength(2);
  await expect(page.getByText('Order food')).toBeVisible();
  const [room, food] = created.data.tasks;
  const top = await call(code, 'update_task', { task: food.id, version: food.version, description: 'For ten', position: 1 });
  expect(top.data).toMatchObject({ description: 'For ten', column: 'To do' });
  expect((await call(code, 'list_tasks')).data.tasks.map((t: { title: string }) => t.title)[0]).toBe('Order food');
  expect((await call(code, 'update_task', { task: food.id, version: food.version, title: 'Late' })).text).toContain('For ten');
  expect((await call(code, 'update_task', { task: room.id, column: 'done', position: 1 })).data).toMatchObject({ column: 'Done' });

  expect((await call(code, 'delete_finished_tasks', { project: team.id })).data.deleted.map((t: { title: string }) => t.title).sort()).toEqual(['Book a room', 'Old']);
  await expect(page.getByText('Book a room')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Book a room')).toBeVisible();
  expect((await call(code, 'list_tasks', { include_finished: true })).data.total).toBe(5);
});

const allow = async (page: Page, names: string[], inApp: string[] = []) => {
  await page.goto('/data');
  await button(page, 'Manage agent permissions').click();
  for (const name of names) await permission(page, name).click();
  if (inApp.length) await dialog(page).getByText('More permissions').click();
  for (const name of inApp) await permission(page, name, 'Not tied to a project').click();
  await save(page);
};
const done = async (code: string, name: string, args: object = {}) => {
  const { isError, text, data } = await call(code, name, args);
  expect(isError, text).toBe(false);
  return data;
};

test('an agent creates, changes and deletes projects if allowed', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([{ title: 'Write text', status: 'waiting' }]));
  const code = await connect(page, ['Website']);
  const [website] = (await done(code, 'list_projects')).projects;
  for (const [tool, args, label] of [['create_project', { name: 'Garden' }, 'Add projects'], ['update_project', { project: website.id, name: 'Site' }, 'Change projects'], ['delete_project', { project: website.id }, 'Delete projects']] as const) {
    const refused = await call(code, tool, args);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(label);
  }
  await allow(page, ['Manage projects', 'Delete projects'], ['Add projects']);

  const garden = await done(code, 'create_project', { name: 'Garden', columns: [{ name: 'Ideas' }, { name: 'Planted', done: true }] });
  await expect(nav(page, 'Garden')).toBeVisible();
  await done(code, 'create_tasks', { project: garden.id, tasks: [{ title: 'Buy seeds' }] });

  await nav(page, 'Website').click();
  await expect(page.getByText('Write text')).toBeVisible();
  await done(code, 'update_project', { project: website.id, name: 'Site' });
  await expect(nav(page, 'Site')).toBeVisible();
  const columns = [{ name: 'To do' }, { name: 'Review' }, { name: 'Done' }];
  const lost = await call(code, 'update_project', { project: website.id, columns, columns_version: website.columns_version });
  expect(lost.isError).toBe(true);
  expect(lost.text).toContain('Waiting');
  const changed = await done(code, 'update_project', { project: website.id, columns, columns_version: website.columns_version, move_tasks: [{ from: 'Waiting', to: 'Review' }] });
  expect(changed.columns.map((c: { name: string }) => c.name)).toEqual(['To do', 'Review', 'Done']);
  expect((await done(code, 'list_tasks', { project: website.id })).tasks).toMatchObject([{ title: 'Write text', column: 'Review' }]);
  await expect(page.getByText('Review', { exact: true }).first()).toBeVisible();

  // The page of the deleted project is open.
  await done(code, 'delete_project', { project: website.id });
  await expect(page.getByText('“Site” deleted by your agent')).toBeVisible();
  await expect(nav(page, 'Site')).toHaveCount(0);
  expect(await projectNames(code)).toEqual(['Garden']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(nav(page, 'Site')).toBeVisible();
  expect((await done(code, 'list_tasks', { project: website.id })).total).toBe(1);
  expect(errors).toEqual([]);
});

test('agents leave shared projects, remove members and stop sharing', async ({ newDevice }) => {
  test.setTimeout(150_000);
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  await openWith(a, board([{ title: 'Write text' }]));
  await signIn(a, 'alice');
  const alice = await connect(a, ['Website']);
  await allow(a, ['Manage projects']);
  await openWith(b, board([]));
  await signIn(b, 'bob');
  const bob = await connect(b, ['Workspace']);
  await allow(b, ['Delete projects'], ['Add projects']);

  // Only a person shares and invites. The agent keeps its access.
  await nav(a, 'Website').click();
  await shareOnline(a);
  const [shared] = (await done(alice, 'list_projects')).projects;
  expect(shared).toMatchObject({ name: 'Website', shared: true, owned: true });

  // The key to the project stays out of what agents see.
  const [key] = Object.values(await keysIn(a, 'alice'));
  expect((await call(alice, 'list_projects')).text).not.toContain(key);
  const invite = async () => {
    await shareButton(a).click();
    const link = await inviteByLink(a, users.bob.email);
    await dialog(a).getByRole('button', { name: 'Done', exact: true }).click();
    await b.goto(link);
    await expect(b.getByText('Write text')).toBeVisible();
    await b.goto('/data');
    await button(b, 'Manage agent permissions').click();
    await tick(b, 'Website Online');
    await save(b);
    await expect(dialog(b)).toHaveCount(0);
  };
  await invite();
  expect((await done(bob, 'list_tasks', { project: shared.id })).tasks).toMatchObject([{ title: 'Write text' }]);
  // Only the owner may delete it.
  expect((await call(bob, 'delete_project', { project: shared.id })).text).toContain('leave_project');
  expect((await done(bob, 'leave_project', { project: shared.id })).left.id).toBe(shared.id);

  await invite();
  const members = await call(alice, 'list_members', { project: shared.id });
  expect(members.data.members).toMatchObject([{ name: 'Alice Test', owner: true, is_the_person: true }, { name: 'Bob Test', owner: false }]);
  expect(members.text).not.toContain('@');
  expect((await done(alice, 'remove_member', { project: shared.id, member: members.data.members[1].id })).members).toHaveLength(1);
  expect((await call(bob, 'list_tasks', { project: shared.id })).isError).toBe(true);

  expect(await done(alice, 'stop_sharing', { project: shared.id })).toMatchObject({ id: shared.id, shared: false });
  expect((await done(alice, 'list_tasks', { project: shared.id })).tasks).toMatchObject([{ title: 'Write text' }]);
  await expect(a.getByText('Write text')).toBeVisible();
  expect(await sql('SELECT 1 FROM projects WHERE deleted_at IS NULL AND moved_at IS NULL AND id=$1', [shared.id])).toEqual([]);
});

const row = (page: Page) => page.locator('.agent-row');
const rowSwitch = (page: Page) => row(page).getByRole('switch', { name: 'Agent access' });

test('the switch in the sidebar connects the first agent, and agrees with the Data page', async ({ newDevice }) => {
  const { page, goOffline, goOnline } = await newDevice();
  await openWith(page, board([{ title: 'Write text' }]));
  await expect(row(page)).toContainText('Disconnected');
  await expect(row(page).locator('.agent-dot')).toHaveCount(0);
  await rowSwitch(page).click();
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(rowSwitch(page)).not.toBeChecked();
  await expect(row(page)).toContainText('Disconnected');

  await rowSwitch(page).click();
  await expect(dialog(page).getByRole('switch', { name: 'Include shared projects' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  const code = await readCode(page);
  await expect(rowSwitch(page)).toBeChecked();
  await expect(row(page).getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(row(page).locator('.agent-dot.is-connected')).toBeVisible();
  // Without choosing, that is every personal project.
  expect((await projectNames(code)).sort()).toEqual(['Website', 'Workspace']);

  await goOffline();
  await expect(row(page).getByText('Not reachable')).toBeVisible();
  await expect(row(page).locator('.agent-dot.is-unreachable')).toBeVisible();
  await goOnline();
  await expect(row(page).getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 });

  await row(page).getByRole('button', { name: 'MCP settings' }).click();
  const other = page.getByRole('main').getByRole('switch', { name: 'Agent access' });
  await expect(other).toBeChecked();
  await rowSwitch(page).click();
  await expect(other).not.toBeChecked();
  await expect(row(page)).toContainText('Disconnected');
  await serverNotices();
  expect((await call(code, 'list_projects')).isError).toBe(true);
  await other.click();
  await expect(rowSwitch(page)).toBeChecked();
  await isReachable(page);
  expect((await projectNames(code)).sort()).toEqual(['Website', 'Workspace']);
});

test('the link in the sidebar shows the settings for agents', async ({ newDevice }) => {
  const { page } = await newDevice({ viewport: { width: 375, height: 700 }, hasTouch: true });
  await openWith(page, board([]));
  const section = page.getByRole('region', { name: 'Agents' });
  // Again on the page itself, after the highlight is gone.
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await row(page).getByRole('button', { name: 'MCP settings' }).click();
    await expect(section).toHaveClass(/is-highlighted/);
    await expect(page).toHaveURL(/\/data$/);
    await expect(page.locator('.sidebar-open')).toHaveCount(0);
    const heading = section.getByRole('heading', { name: 'Agents' });
    await expect(heading).toBeInViewport();
    await expect(heading).toBeFocused();
    await expect(section).not.toHaveClass(/is-highlighted/);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
});
