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

test('the Workspace is a list to write tasks down in, and to move them to projects from', async ({ newDevice }) => {
  const { page } = await newDevice();
  const errors = watchErrors(page);
  await openWith(page, board([]), '/projects/workspace');
  await expect(page.getByRole('heading', { name: 'Nothing here' })).toBeVisible();
  const field = page.getByRole('textbox', { name: 'Add task to To do' });
  await field.fill('One');
  await field.press('Enter');
  await expect(card(page, 'One')).toBeVisible();
  // Still there for the next one.
  await expect(field).toBeFocused();
  await field.fill('Two');
  await field.press('Enter');
  await expect(card(page, 'Two')).toBeVisible();

  const move = page.getByRole('button', { name: 'Move One to a project' });
  await move.click();
  const menu = page.locator('.move-menu');
  await expect(menu.getByRole('button')).toHaveText(['Website']);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await move.click();
  await menu.getByRole('button', { name: 'Website' }).click();
  await expect(page.getByText('Moved to “Website”')).toBeVisible();
  await expect(card(page, 'One')).toHaveCount(0);
  expect((await storedData(page)).tasks.find(t => t.title === 'One')).toMatchObject({ projectId: websiteId, status: 'todo' });
  await undo(page);
  await expect(card(page, 'One')).toBeVisible();

  // Only the symbol on a phone.
  await expect(move).toHaveText('Move to project');
  await expect(move.locator('span')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(move.locator('span')).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });

  // Neither the list of the Workspace nor its board is taken along to a project, or back.
  await nav(page, 'Website').click();
  await expect(page.locator('.board-columns')).toBeVisible();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await nav(page, 'Workspace').click();
  await expect(page).toHaveURL(/workspace$/);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(column(page, 'todo')).toHaveText(['One', 'Two']);
  await page.reload();
  await expect(page.locator('.board-columns')).toBeVisible();
  expect(errors).toEqual([]);
});

test('moving a task from the Workspace to a shared project is confirmed first', async ({ newDevice }) => {
  const { shared } = await seedSharedProjects('alice', 'bob');
  const { page } = await newDevice();
  await openWith(page, board([{ title: 'Private', projectId: 'workspace' }]));
  await signInWithKeys(page, 'alice');
  await nav(page, 'Workspace').click();
  const choose = async () => {
    await page.getByRole('button', { name: 'Move Private to a project' }).click();
    await page.locator('.move-menu').getByRole('button', { name: 'Old shared project' }).click();
  };
  const question = page.getByRole('alertdialog');
  await choose();
  await expect(question).toContainText('Everyone in “Old shared project” will be able to read this task.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect((await storedData(page)).tasks).toHaveLength(1);
  await choose();
  await question.getByRole('button', { name: 'Move task' }).click();
  await expect(page.getByText('Moved to “Old shared project”')).toBeVisible();
  expect((await storedData(page)).tasks).toEqual([]);
  expect((await live(page, shared.id)).map(t => t.title)).toContain('Private');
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
