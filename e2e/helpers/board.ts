import type { Locator, Page } from '@playwright/test';

export type LocalTask = { id: string; projectId: string; title: string; description: string; status: string; order: number; subtasks: { id: string; title: string; done: boolean }[]; version: number; due?: string };
export type LocalColumn = { id: string; name: string; color: string; done: boolean; shown?: number | 'all' };
export type LocalProject = { id: string; name: string; color: string; columns: LocalColumn[] };
export type LocalData = { schemaVersion: number; revision: number; projects: LocalProject[]; tasks: LocalTask[] };

const dataKey = 'soloboard-data';
export const storedText = (page: Page) => page.evaluate(key => localStorage.getItem(key), dataKey);
export const storedData = async (page: Page) => JSON.parse(await storedText(page) ?? '{"projects":[],"tasks":[]}') as LocalData;
export const storedTitles = async (page: Page) => (await storedData(page)).tasks.map(task => task.title).sort();

export const nav = (page: Page, name: string | RegExp): Locator => page.locator('.sidebar .nav-item').filter({ hasText: name });
export const card = (page: Page, title: string) => page.getByRole('button', { name: title, exact: true });
export const column = (page: Page, status: string) => page.locator(`[data-status=${status}] .task-title`);
export const saveState = (page: Page) => page.locator('.status-row .status-text');

const localId = (n: number) => n.toString(16).padStart(32, '0');
export const websiteId = localId(1);
const columns: LocalColumn[] = [
  { id: 'todo', name: 'To do', color: 'gray', done: false }, { id: 'progress', name: 'In progress', color: 'orange', done: false },
  { id: 'waiting', name: 'Waiting', color: 'purple', done: false }, { id: 'done', name: 'Done', color: 'green', done: true },
];
/** What a browser holds that has a project "Website" with these tasks. */
export function board(tasks: Partial<LocalTask>[], change: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return JSON.stringify({
    schemaVersion: 2, revision: 3, updatedAt: now,
    projects: [{ id: 'workspace', name: 'Workspace', color: '#6b7280', columns, createdAt: now, updatedAt: now }, { id: websiteId, name: 'Website', color: '#7c6fc4', columns, createdAt: now, updatedAt: now }],
    tasks: tasks.map((task, i) => ({ id: localId(100 + i), projectId: websiteId, title: `T${i}`, description: '', status: 'todo', order: i, subtasks: [], version: 1, createdAt: now, updatedAt: now, ...task })),
    ...change,
  });
}

/** The same, from before projects had their own columns. */
export function oldBoard(tasks: Partial<LocalTask>[]) {
  const data = JSON.parse(board(tasks)) as LocalData;
  return JSON.stringify({ ...data, schemaVersion: 1, projects: data.projects.map(({ columns: _, ...project }) => project) });
}

/** Stores this text as the tasks of the browser and opens the path. */
export async function openWith(page: Page, text: string, path = `/projects/${websiteId}`) {
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [dataKey, text]);
  await page.goto(path);
}

export async function createProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(name);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name }).waitFor();
}
/** The projects that a new task can go to. */
export async function newTaskProjects(page: Page) {
  await page.getByRole('button', { name: 'New task' }).click();
  const names = await page.getByRole('dialog').getByLabel('Project', { exact: true }).locator('option').allInnerTexts();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  return names;
}
/** Adds a task to the project or list that is open. */
export async function createTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByLabel('Task title').fill(title);
  await page.getByRole('button', { name: 'Create task' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}

export async function pickFile(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import a backup' }).click()]);
  await chooser.setFiles(file);
}

/** Collects everything the page reports as an error. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return errors;
}
/** Collects the addresses that need an account: Keycloak and the API. */
export function watchOnlineCalls(page: Page) {
  const calls: string[] = [];
  page.on('request', request => { if (/\/auth\/|\/soloboard\.v1\./.test(new URL(request.url()).pathname)) calls.push(request.url()); });
  return calls;
}
