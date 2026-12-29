import { columnById, columnColors, columnsProblem, defaultColumns, maxColumns, shownChoices, shownIn } from '../domain/columns';
import type { Board, Column, Note, StoredProject, StoredTask, Subtask } from '../domain/types';

export const schemaVersion = 3;
export const workspaceId = 'workspace';

// The same limits as backend/limits.go.
export const limits = { projectName: 200, taskTitle: 500, description: 20000, subtasks: 100, projects: 100, tasksPerProject: 1000 };
// Notes never reach the server in readable form. Their total keeps them from
// filling the storage that tasks need. It counts UTF-16 units, as storage does.
export const noteLimits = { title: 500, text: 20000, notes: 500, total: 1_000_000 };
export const notesSize = (notes: Pick<Note, 'title' | 'text'>[]) => notes.reduce((size, note) => size + note.title.length + note.text.length, 0);

// Fixed, so that a Workspace nobody has touched is the same on every device.
const epoch = '2026-01-01T00:00:00.000Z';
export const newWorkspace = (): StoredProject => ({ id: workspaceId, name: 'Workspace', color: '#7c79c9', columns: defaultColumns(), createdAt: epoch, updatedAt: epoch });
export const emptyBoard = (): Board => ({ projects: [newWorkspace()], tasks: [], notes: [] });
export const withWorkspace = (board: Board): Board => board.projects.some(p => p.id === workspaceId) ? board : { ...board, projects: [newWorkspace(), ...board.projects] };

// The message is written for the person using the app.
export class InvalidData extends Error {}
export class NewerSchema extends Error {}

// Project ids that would collide with page names, or with what the app used to call an online Workspace.
const reservedProjectIds = new Set(['home', 'my-tasks', 'data', 'install', 'about', 'privacy', 'notes', 'online-workspace']);

const fail = (message: string): never => { throw new InvalidData(message); };
type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, max: number, what: string): string {
  if (typeof value !== 'string') return fail(`${what} is missing or is not text.`);
  // Counts characters like the server does; the first check avoids splitting something huge.
  if (value.length > max && (value.length > max * 2 || [...value].length > max)) fail(`${what} is longer than ${max.toLocaleString('en-US')} characters.`);
  return value;
}
function filledText(value: unknown, max: number, what: string) {
  const checked = text(value, max, what);
  return checked.trim() ? checked : fail(`${what} is empty.`);
}
function identifier(value: unknown, what: string): string {
  // The pattern allows __proto__, which cannot safely be used as an object key.
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value) || value === '__proto__') return fail(`${what} has an invalid ID.`);
  return value;
}
export function timestamp(value: unknown, what: string): string {
  const time = typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) return fail(`${what} has an invalid date.`);
  const iso = new Date(time).toISOString();
  // An offset can push the edges of the range into years with a sign.
  return iso.length === 24 ? iso : fail(`${what} has an invalid date.`);
}
export function isCalendarDay(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}
function count(value: unknown, min: number, what: string): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value < Number.MAX_SAFE_INTEGER ? value : fail(`${what} has an invalid number.`);
}
function list(value: unknown, max: number, what: string, tooMany: string): unknown[] {
  if (!Array.isArray(value)) return fail(`The list of ${what} is missing.`);
  return value.length > max ? fail(tooMany) : value;
}
const nameOf = (kind: string, title: unknown, index: number) => {
  const shown = typeof title === 'string' ? title.trim() : '';
  return shown ? `${kind} “${shown.length > 40 ? `${shown.slice(0, 40)}…` : shown}”` : `${kind} number ${index + 1}`;
};

function readColumns(value: unknown, what: string): Column[] {
  const seen = new Set<string>();
  const columns = list(value, maxColumns, `columns of ${what}`, `${what} has more than ${maxColumns} columns.`).map((item): Column => {
    if (!isObject(item) || typeof item.name !== 'string' || typeof item.done !== 'boolean') return fail(`${what} has an invalid column.`);
    const id = identifier(item.id, `A column of ${what}`), color = columnColors.find(c => c === item.color);
    if (seen.has(id)) fail(`${what} has two columns with the same ID.`);
    seen.add(id);
    // An unknown number only changes how much is shown, so it is no reason to refuse the data.
    const shown = item.done ? shownChoices.find(n => n === item.shown) : undefined;
    return { id, name: item.name, color: color ?? fail(`A column of ${what} has an invalid colour.`), done: item.done, ...(shown && shown !== 5 ? { shown } : {}) };
  });
  const problem = columnsProblem(columns);
  return problem ? fail(`The columns of ${what} are not valid. ${problem}`) : columns;
}

function readProject(value: unknown, index: number): StoredProject {
  if (!isObject(value)) return fail(`Project number ${index + 1} is not valid.`);
  const what = nameOf('Project', value.name, index);
  const id = identifier(value.id, what);
  if (reservedProjectIds.has(id)) fail(`${what} has an ID that SoloBoard uses itself.`);
  const color = value.color;
  return {
    id, name: filledText(value.name, limits.projectName, `The name of project number ${index + 1}`),
    color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : fail(`${what} has an invalid colour.`),
    columns: readColumns(value.columns, what),
    createdAt: timestamp(value.createdAt, what), updatedAt: timestamp(value.updatedAt, what),
  };
}

function readSubtasks(value: unknown, what: string): Subtask[] {
  const seen = new Set<string>();
  return list(value, limits.subtasks, `sub-tasks of ${what}`, `${what} has more than ${limits.subtasks} sub-tasks.`).map(item => {
    if (!isObject(item)) return fail(`${what} has an invalid sub-task.`);
    const id = identifier(item.id, `A sub-task of ${what}`);
    if (seen.has(id)) fail(`${what} has two sub-tasks with the same ID.`);
    seen.add(id);
    return { id, title: filledText(item.title, limits.taskTitle, `A sub-task title in ${what}`), done: typeof item.done === 'boolean' ? item.done : fail(`${what} has an invalid sub-task.`) };
  });
}

// What people write in a task.
export type TaskContent = Pick<StoredTask, 'title' | 'description' | 'due' | 'subtasks'>;
function readContent(value: Fields, index: number): TaskContent {
  const what = nameOf('Task', value.title, index), { due } = value;
  return {
    title: filledText(value.title, limits.taskTitle, `The title of task number ${index + 1}`),
    description: text(value.description, limits.description, `The description of ${what}`),
    subtasks: readSubtasks(value.subtasks, what),
    ...(due !== undefined && due !== null && due !== '' ? { due: typeof due === 'string' && isCalendarDay(due) ? due : fail(`${what} has an invalid due date.`) } : {}),
  };
}

function readTask(value: unknown, index: number): StoredTask {
  if (!isObject(value)) return fail(`Task number ${index + 1} is not valid.`);
  const what = nameOf('Task', value.title, index);
  const { status, movedAt } = value;
  const task: StoredTask = {
    id: identifier(value.id, what), projectId: identifier(value.projectId, `The project of ${what}`),
    ...readContent(value, index),
    status: identifier(status, `The column of ${what}`),
    order: count(value.order, 0, what), version: count(value.version, 1, what),
    createdAt: timestamp(value.createdAt, what), updatedAt: timestamp(value.updatedAt, what),
  };
  if (movedAt !== undefined && movedAt !== null) task.movedAt = timestamp(movedAt, what);
  return task;
}

function readNote(value: unknown, index: number): Note {
  if (!isObject(value)) return fail(`Note number ${index + 1} is not valid.`);
  const what = nameOf('Note', value.title, index);
  return {
    id: identifier(value.id, what), title: filledText(value.title, noteLimits.title, `The title of note number ${index + 1}`),
    text: text(value.text, noteLimits.text, `The text of ${what}`), version: count(value.version, 1, what),
    createdAt: timestamp(value.createdAt, what), updatedAt: timestamp(value.updatedAt, what),
  };
}

// Reads a single project, task or note, told apart by the project a task belongs to and the text of a note.
export const readItem = (value: unknown): StoredProject | StoredTask | Note =>
  isObject(value) && 'projectId' in value ? readTask(value, 0) : isObject(value) && 'text' in value ? readNote(value, 0) : readProject(value, 0);

// What is encrypted in a shared project: one document per task, and one for the
// project with its name, those of its columns, and how many finished tasks are shown. The server knows the rest.
export const taskDocument = ({ title, description, due, subtasks }: TaskContent) => JSON.stringify({ title, description, ...(due ? { due } : {}), subtasks });
export function readTaskDocument(document: string): TaskContent {
  const value = parse(document);
  return isObject(value) ? readContent(value, 0) : fail('The task is not valid.');
}
export const projectDocument = (name: string, columns: Column[]) => {
  const shown = shownIn({ columns });
  return JSON.stringify({ name, columns: Object.fromEntries(columns.map(c => [c.id, c.name])), ...(shown !== 5 ? { shown } : {}) });
};
export function readProjectDocument(document: string, columns: Column[]): Pick<StoredProject, 'name' | 'columns'> {
  const value = parse(document);
  if (!isObject(value) || !isObject(value.columns)) return fail('The project is not valid.');
  const names = value.columns;
  return { name: filledText(value.name, limits.projectName, 'The name of the project'), columns: readColumns(columns.map(c => ({ ...c, name: Object.hasOwn(names, c.id) ? names[c.id] : undefined, shown: value.shown })), 'the project') };
}
function parse(document: string): unknown {
  try { return JSON.parse(document); } catch { return fail('It is not readable.'); }
}

// Checks projects, tasks and notes from any source and returns a clean copy that holds
// only known fields. Throws InvalidData with the first problem found.
export function readBoard(value: unknown): Board {
  if (!isObject(value)) return fail('There are no projects and tasks in it.');
  const tooManyProjects = `There are more than ${limits.projects} projects.`;
  const rawProjects = list(value.projects, limits.projects, 'projects', tooManyProjects);
  const rawTasks = list(value.tasks, limits.projects * limits.tasksPerProject, 'tasks', 'There are too many tasks.');
  const rawNotes = list(value.notes, noteLimits.notes, 'notes', `There are more than ${noteLimits.notes} notes.`);
  const board = withWorkspace({ projects: rawProjects.map(readProject), tasks: rawTasks.map(readTask), notes: rawNotes.map(readNote) });
  if (board.projects.length > limits.projects) fail(tooManyProjects);
  const ids = new Set<string>();
  const perProject = new Map<string, number>(), projects = new Map(board.projects.map(p => [p.id, p]));
  for (const project of board.projects) {
    if (ids.has(project.id)) fail(`Two projects have the same ID (${project.id}).`);
    ids.add(project.id);
    perProject.set(project.id, 0);
  }
  board.tasks.forEach((task, index) => {
    const what = nameOf('Task', task.title, index);
    if (ids.has(task.id)) fail(`${what} has the same ID as something else (${task.id}).`);
    ids.add(task.id);
    const tasks = perProject.get(task.projectId);
    if (tasks === undefined) return fail(`${what} belongs to a project that does not exist.`);
    if (tasks >= limits.tasksPerProject) fail(`A project has more than ${limits.tasksPerProject.toLocaleString('en-US')} tasks.`);
    if (!columnById(projects.get(task.projectId)!, task.status)) fail(`${what} is in a column that does not exist.`);
    perProject.set(task.projectId, tasks + 1);
  });
  board.notes.forEach((note, index) => {
    if (ids.has(note.id)) fail(`${nameOf('Note', note.title, index)} has the same ID as something else (${note.id}).`);
    ids.add(note.id);
  });
  if (notesSize(board.notes) > noteLimits.total) fail(`All notes together are longer than ${noteLimits.total.toLocaleString('en-US')} characters.`);
  return board;
}

// Steps that turn a document of one schema version into the next. Add an entry
// here whenever schemaVersion goes up.
const upgrades: Record<number, (document: Fields) => Fields> = {
  // Projects got their own columns. The ids of the default ones are the old statuses, so tasks stay as they are.
  1: document => {
    const addColumns = (item: unknown) => isObject(item) && !('projectId' in item) ? { ...item, columns: defaultColumns() } : item;
    const inBoard = (board: unknown) => isObject(board) && Array.isArray(board.projects) ? { ...board, projects: board.projects.map(addColumns) } : board;
    const inOriginals = (holder: unknown) => isObject(holder) && isObject(holder.changed) ? { ...holder, changed: Object.fromEntries(Object.entries(holder.changed).map(([id, item]) => [id, addColumns(item)])) } : holder;
    const { data, sync } = document;
    return {
      ...inBoard(document) as Fields, ...(data !== undefined ? { data: inBoard(data) } : {}),
      ...(isObject(sync) ? { sync: { ...inOriginals(sync) as Fields, ...(Array.isArray(sync.sending) ? { sending: sync.sending.map(inOriginals) } : {}) } } : {}),
    };
  },
  // Notes were added. A browser's document holds them at the top, a backup in "data".
  2: document => {
    const addNotes = (board: unknown) => isObject(board) && Array.isArray(board.projects) ? { ...board, notes: [] } : board;
    return { ...addNotes(document) as Fields, ...(document.data !== undefined ? { data: addNotes(document.data) } : {}) };
  },
};

// Brings an older document up to the current version, for this browser's data and backups alike.
export function upgradeDocument(value: unknown): Fields {
  if (!isObject(value)) return fail('It is not a SoloBoard document.');
  const version = value.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return fail('Its version is missing or not valid.');
  if (version > schemaVersion) throw new NewerSchema('It was made by a newer version of SoloBoard.');
  let document: Fields = value;
  for (let step = version; step < schemaVersion; step++) document = upgrades[step](document);
  return document;
}
