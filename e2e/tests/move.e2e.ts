import type { Page } from '@playwright/test';
import { board, card, column, expect, nav, onlineTasks, openWith, seedMember, seedProject, seedSharedProjects, signInWithKeys, storedData, test, watchErrors, websiteId } from '../helpers/test';

const dialog = (page: Page) => page.getByRole('dialog');
const project = (page: Page) => dialog(page).getByLabel('Project', { exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save changes' }).click();
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).click();
const live = async (page: Page, id: string) => (await onlineTasks(id, page)).filter(t => !t.deleted);

test('a task moves to another project of this browser, with its edits, and back', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([{ title: 'Moving', status: 'progress', description: 'Text', due: '2027-03-04' }, { title: 'Staying' }]));
  await card(page, 'Moving').click();
  await project(page).selectOption('Workspace');
  // The column with the same name is chosen.
  await expect(dialog(page).getByRole('radio', { name: 'In progress' })).toBeChecked();
  // Going back to where it is leaves nothing to save.
  await project(page).selectOption('Website');
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await project(page).selectOption('Workspace');
  await page.getByLabel('Task title').fill('Moved');
  await save(page);
  await expect(page.getByText('Moved to “Workspace”')).toBeVisible();
  await expect(card(page, 'Moved')).toHaveCount(0);
  const moved = (await storedData(page)).tasks.find(t => t.title === 'Moved');
  expect(moved).toMatchObject({ projectId: 'workspace', status: 'progress', description: 'Text', due: '2027-03-04' });

  await undo(page);
  await expect(column(page, 'progress')).toHaveText(['Moved']);
  expect((await storedData(page)).tasks.map(t => t.projectId)).toEqual([websiteId, websiteId]);
  expect(errors).toEqual([]);
});

test('a task moves into a shared project and out of it, and nothing is left behind', async ({ newDevice }) => {
  const { shared } = await seedSharedProjects('alice', 'bob');
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Private', description: 'Secret', subtasks: [{ id: 'a'.repeat(32), title: 'Step', done: true }] }]));
  await signInWithKeys(page, 'alice');
  await nav(page, 'Website').click();
  await card(page, 'Private').click();
  await project(page).selectOption('Old shared project');
  await expect(dialog(page).getByRole('alert')).toHaveText('Everyone in “Old shared project” will be able to read this task.');
  await save(page);
  await expect(page.getByText('Moved to “Old shared project”')).toBeVisible();
  expect((await storedData(page)).tasks).toEqual([]);
  const task = (await live(page, shared.id)).find(t => t.title === 'Private');
  expect(task).toMatchObject({ description: 'Secret', subtasks: [{ title: 'Step', done: true }] });

  await undo(page);
  await expect(card(page, 'Private')).toBeVisible();
  await expect.poll(async () => (await live(page, shared.id)).map(t => t.title)).not.toContain('Private');

  await nav(page, 'Old shared project').click();
  await card(page, 'Old shared task').click();
  await project(page).selectOption('Website');
  await save(page);
  await expect(page.getByText('Moved to “Website”')).toBeVisible();
  expect((await storedData(page)).tasks.map(t => t.title).sort()).toEqual(['Old shared task', 'Private']);
  expect((await live(page, shared.id)).map(t => t.title)).toEqual(['Old shared task by the member']);
});

test('a project that can only be viewed gives and takes no tasks', async ({ newDevice }) => {
  const viewed = await seedProject('alice', { name: 'Only viewed', tasks: [{ title: 'Theirs' }] });
  await seedMember('alice', viewed.id, 'bob', 'viewer');
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Mine' }]));
  await signInWithKeys(page, 'bob');
  await nav(page, 'Website').click();
  await card(page, 'Mine').click();
  await expect(project(page).locator('option')).toHaveText(['Workspace', 'Website']);
  await page.keyboard.press('Escape');
  await nav(page, 'Only viewed').click();
  await card(page, 'Theirs').click();
  await expect(dialog(page)).toBeVisible();
  await expect(project(page)).toHaveCount(0);
});
