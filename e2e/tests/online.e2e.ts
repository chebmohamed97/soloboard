import { api, card, changeOnlineTask, column, completeSignIn, createProject, createTask, expect, nav, keyOf, onlineTasks, projectKeyId, readSession, refreshing, sealContent, seedMember, seedProject, seedSharedProjects, signIn, signInWithKeys, sql, startBackend, stopBackend, storedText, storedTitles, test, users, watchErrors } from '../helpers/test';

test('local tasks and online projects side by side, with edits and refresh', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const old = await seedSharedProjects('alice', 'bob');
  const { page: a } = await newDevice(), { page: b } = await newDevice();
  const errors = watchErrors(a);
  await createProject(a, 'Local one');
  await createTask(a, 'Local task');

  await signInWithKeys(a, 'alice');
  await expect(nav(a, 'Old shared project')).toBeVisible();
  await expect(nav(a, 'Local one')).toBeVisible();
  await expect(nav(a, 'Workspace')).toHaveCount(1);
  const before = await storedTitles(a);
  expect(before).toContain('Local task');

  await signInWithKeys(b, 'bob');
  await nav(b, 'Old shared project').click();
  await expect(b.getByText('Shared by')).toBeVisible();
  await nav(a, 'Old shared project').click();
  await card(a, 'Old shared task').click();
  await a.getByLabel('Task title').fill('Renamed by Alice');
  await a.getByRole('button', { name: 'Save changes' }).click();
  await expect(card(a, 'Renamed by Alice')).toBeVisible();
  await expect(card(b, 'Renamed by Alice')).toBeVisible({ timeout: 25_000 });

  // A change by someone else is merged into the open dialog.
  await card(b, 'Renamed by Alice').click();
  await b.getByLabel('Description').fill('bob writes');
  const task = (await onlineTasks(old.shared.id)).find(t => t.title === 'Renamed by Alice')!;
  await changeOnlineTask(old.shared.id, task.id, { title: 'Renamed twice' });
  await refreshing(b, () => expect(b.getByLabel('Task title')).toHaveValue('Renamed twice', { timeout: 25_000 }));
  await expect(b.getByLabel('Description')).toHaveValue('bob writes');
  await b.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await onlineTasks(old.shared.id)).find(t => t.id === task.id)).toMatchObject({ title: 'Renamed twice', description: 'bob writes' });

  // Create, delete, undo and drag, all on the server.
  await createTask(a, 'Quick online');
  const quick = async () => (await onlineTasks(old.shared.id)).find(t => t.title === 'Quick online');
  await expect.poll(async () => (await quick())?.column).toBe('todo');
  await card(a, 'Quick online').click();
  await a.getByRole('button', { name: 'Delete', exact: true }).click();
  await a.getByRole('button', { name: 'Delete task' }).click();
  await a.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(card(a, 'Quick online')).toBeVisible();
  await expect.poll(async () => (await quick())?.deleted).toBe(false);
  await a.locator('.task-card', { hasText: 'Quick online' }).dragTo(a.locator('[data-status=waiting]'));
  await expect.poll(async () => (await quick())?.column).toBe('waiting');

  // Nothing of a shared project ends up in the browser.
  expect(await storedTitles(a)).toEqual(before);
  expect(errors).toEqual([]);
});

test('a card can be dragged into a column that was changed elsewhere', async ({ newDevice }) => {
  const project = await seedProject('alice', { name: 'Team', tasks: [{ title: 'First' }, { title: 'Second' }, { title: 'Dragged', status: 'progress' }] });
  await seedMember('alice', project.id, 'bob');
  const { page } = await newDevice();
  await signInWithKeys(page, 'alice');
  await nav(page, 'Team').click();
  await expect(card(page, 'Dragged')).toBeVisible();
  const key = await keyOf(project.id), content = sealContent({ title: 'Added elsewhere', description: '', subtasks: [] }, key, 'task');
  await api(page).createTask({ projectId: project.id, content: new Uint8Array(content), keyId: projectKeyId(key), columnId: 'todo' });
  await page.locator('.task-card', { hasText: 'Dragged' }).dragTo(page.locator('.task-card', { hasText: 'First' }), { targetPosition: { x: 60, y: 4 } });
  // Both the new column and the place in it are saved, and the other task shows up.
  await expect(column(page, 'todo')).toHaveText(['Dragged', 'First', 'Second', 'Added elsewhere']);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const stored = (await onlineTasks(project.id)).filter(t => t.column === 'todo');
  expect(stored.map(t => t.title)).toEqual(['Dragged', 'First', 'Second', 'Added elsewhere']);
});

test('invite link, members, removing, leaving and signing out', async ({ newDevice }) => {
  test.setTimeout(120_000);
  const old = await seedSharedProjects('alice', 'bob');
  const { page: a } = await newDevice(), { page: b } = await newDevice(), { page: c } = await newDevice();
  await signInWithKeys(a, 'alice');
  await nav(a, 'Old invited project').click();
  await a.locator('.page-actions').getByRole('button', { name: /Share/ }).click();
  await expect(a.locator('.member-list')).toContainText(users.carol.email);
  await a.getByRole('button', { name: `Cancel the invite for ${users.carol.email}` }).click();
  await expect(a.locator('.member-list')).not.toContainText(users.carol.email);
  await a.getByLabel('Invite by email address').fill(users.carol.email.toUpperCase());
  await a.getByRole('button', { name: 'Create link' }).click();
  const link = await a.getByLabel('Invite link').inputValue();

  await c.goto(link);
  await expect(c.getByRole('dialog')).toContainText('invited');
  expect(c.url()).not.toMatch(/invite=|project-key/);
  await c.getByRole('dialog').getByRole('button', { name: /^(Sign in|Continue)/ }).click();
  await completeSignIn(c, 'carol');
  await expect(c.getByRole('heading', { name: 'Old invited project' })).toBeVisible();
  await expect(card(c, 'Old invited task')).toBeVisible();
  // Accepting an invite turns nothing else on.
  await c.goto('/data');
  await expect(c.getByRole('switch', { name: 'Sync this device with your account' })).toHaveAttribute('aria-checked', 'false');
  expect(await sql('SELECT 1 FROM synced_copies WHERE owner_id=$1', [users.carol.id])).toEqual([]);
  await nav(c, 'Old invited project').click();

  await signInWithKeys(b, 'bob');
  await b.goto(link);
  await expect(b.getByText('invalid or has expired')).toBeVisible();

  await a.reload();
  await a.locator('.page-actions').getByRole('button', { name: /Share/ }).click();
  await a.locator('.member-list').getByRole('button', { name: 'Remove Carol Test' }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: /^Remove/ }).click();
  await refreshing(c, () => expect(card(c, 'Old invited task')).toBeHidden({ timeout: 25_000 }));

  await nav(b, 'Old shared project').click();
  await b.getByRole('button', { name: /Members/ }).click();
  await b.getByRole('button', { name: 'Leave project' }).click();
  await b.getByRole('alertdialog').getByRole('button', { name: /^Leave/ }).click();
  await expect(nav(b, 'Old shared project')).toHaveCount(0);
  expect(await sql('SELECT user_id FROM project_members WHERE project_id=$1', [old.shared.id])).toEqual([]);

  await b.goto('/data');
  await b.getByRole('button', { name: 'Sign out' }).click();
  await b.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => readSession(b)).toBeUndefined();
  await expect(nav(b, 'Workspace')).toHaveCount(1);
});

test('the backend goes away and comes back', async ({ newDevice }) => {
  test.setTimeout(120_000);
  await seedSharedProjects('alice', 'bob');
  const { page } = await newDevice();
  await signInWithKeys(page, 'alice');
  await nav(page, 'Old shared project').click();
  await expect(card(page, 'Old shared task')).toBeVisible();
  await stopBackend();
  await refreshing(page, () => expect(page.getByText('This project is online')).toBeVisible({ timeout: 45_000 }));
  await nav(page, 'Workspace').click();
  await createTask(page, 'Local while away');
  await expect(card(page, 'Local while away')).toBeVisible();
  await startBackend();
  await nav(page, 'Old shared project').click();
  await refreshing(page, () => expect(card(page, 'Old shared task')).toBeVisible({ timeout: 45_000 }));
});

test('a session that ended shows as signed out, with local work unaffected', async ({ newDevice }) => {
  const { page } = await newDevice();
  await createProject(page, 'Local one');
  await createTask(page, 'Local task');
  const before = await storedText(page);
  await signIn(page, 'dave');
  // The access token has expired, and Keycloak refuses to renew it: it did not
  // issue this refresh token.
  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('soloboard-session')!);
    const [head, body] = session.refreshToken.split('.');
    localStorage.setItem('soloboard-session', JSON.stringify({ ...session, refreshToken: `${head}.${body}.AAAA`, timeSkew: session.timeSkew - 3600 }));
  });
  await page.goto('/data');
  await expect(page.getByRole('button', { name: 'Turn on sync' })).toBeVisible();
  expect(await storedText(page)).toBe(before);
  await page.getByRole('button', { name: 'Sign in only' }).click();
  await completeSignIn(page, 'dave');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(await storedText(page)).toBe(before);
});

test('a refresh lists only the tasks of projects that changed', async ({ newDevice }) => {
  const garden = await seedProject('alice', { name: 'Garden', tasks: [{ title: 'Rake' }] }), house = await seedProject('alice', { name: 'House', tasks: [{ title: 'Paint' }] });
  const { page } = await newDevice();
  let calls: string[] = [];
  page.on('request', r => { const method = r.url().match(/SoloBoard\/(List(?:Projects|Tasks))$/)?.[1]; if (method) calls.push(method); });
  await signInWithKeys(page, 'alice');
  await nav(page, 'Garden').click();
  await expect(card(page, 'Rake')).toBeVisible();
  const refresh = async () => {
    await page.waitForLoadState('networkidle');
    calls = [];
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => calls.length).toBeGreaterThan(0);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    return calls;
  };
  await refresh();
  expect(await refresh()).toEqual(['ListProjects']);
  await expect(card(page, 'Rake')).toBeVisible();

  await changeOnlineTask(house.id, (await onlineTasks(house.id))[0].id, { title: 'Paint the door' });
  expect(await refresh()).toEqual(['ListProjects', 'ListTasks']);
  await nav(page, 'House').click();
  await expect(card(page, 'Paint the door')).toBeVisible();
  await nav(page, 'Garden').click();
  await expect(card(page, 'Rake')).toBeVisible();
});

// Safari's engine does not let a test answer requests while a service worker runs.
test('a change that a refresh could not see shows up a few minutes later', async ({ newDevice }) => {
  const garden = await seedProject('alice', { name: 'Garden', tasks: [{ title: 'Rake' }] });
  const { page } = await newDevice({ serviceWorkers: 'block' });
  await page.clock.install();
  await signInWithKeys(page, 'alice');
  await nav(page, 'Garden').click();
  await expect(card(page, 'Rake')).toBeVisible();

  // From here on, the server says that nothing changed.
  let same: { body: Buffer; headers: Record<string, string> } | undefined, lists = 0;
  await page.route('**/soloboard.v1.SoloBoard/ListProjects', async route => {
    if (!same) { const answer = await route.fetch(); same = { body: await answer.body(), headers: answer.headers() }; }
    await route.fulfill(same);
  });
  page.on('request', r => { if (r.url().endsWith('/ListTasks')) lists++; });
  const refresh = async () => { const answer = page.waitForResponse('**/soloboard.v1.SoloBoard/ListProjects'); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await answer; };
  await refresh();
  await page.waitForLoadState('networkidle');
  await changeOnlineTask(garden.id, (await onlineTasks(garden.id))[0].id, { title: 'Rake the leaves' });
  lists = 0;
  await refresh();
  await page.waitForTimeout(500);
  expect(lists).toBe(0);
  await expect(card(page, 'Rake the leaves')).toHaveCount(0);

  await page.clock.fastForward('05:00');
  await expect(card(page, 'Rake the leaves')).toBeVisible();
  expect(lists).toBe(1);
});

test('a refresh that is never answered does not stop the later ones', async ({ newDevice }) => {
  const garden = await seedProject('alice', { name: 'Garden', tasks: [{ title: 'Rake' }] });
  const { page } = await newDevice({ serviceWorkers: 'block' });
  await page.clock.install();
  await signInWithKeys(page, 'alice');
  await nav(page, 'Garden').click();
  await expect(card(page, 'Rake')).toBeVisible();
  await changeOnlineTask(garden.id, (await onlineTasks(garden.id))[0].id, { title: 'Rake the leaves' });

  let unanswered = 0;
  await page.route('**/soloboard.v1.SoloBoard/ListTasks', () => { unanswered++; }, { times: 1 });
  await page.clock.fastForward('00:21');
  await expect.poll(() => unanswered).toBe(1);
  // Within the limit, the app keeps waiting.
  await page.clock.fastForward('01:30');
  await page.waitForTimeout(500);
  await expect(card(page, 'Rake')).toBeVisible();
  await page.clock.fastForward('00:31');
  await page.waitForTimeout(500);
  await page.clock.fastForward('00:21');
  await expect(card(page, 'Rake the leaves')).toBeVisible();
});
