import { columnById, columnFor, columnsKey, columnsProblem, defaultColumns, sameColumns, shownIn, withShown } from '../domain/columns';
import type { Board, Column, Note, Status, StoredProject, StoredTask, Subtask } from '../domain/types';
import { workspaceId } from './schema';

// Every change to local data, as plain functions from one board to the next.
// They leave the items they do not change as the same objects.

export type Edit<T> = { board: Board; result: T };
export class EditError extends Error {
  constructor(readonly code: 'conflict' | 'gone', message: string) { super(message); }
}

const colors = ['#d58a57', '#7c79c9', '#62a786', '#d16c7b', '#5e9db5', '#b28a5a'];

// 32 hex characters, like the ids the server creates. randomUUID needs HTTPS, this does not.
export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');

export const byOrder = (a: StoredTask, b: StoredTask) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const columnOf = <T extends StoredTask>(tasks: T[], projectId: string, status: Status) => tasks.filter(t => t.projectId === projectId && t.status === status).sort(byOrder);
const endOfColumn = (tasks: StoredTask[], projectId: string, status: Status) => tasks.reduce((end, t) => t.projectId === projectId && t.status === status ? Math.max(end, t.order + 1) : end, 0);

const findTask = (board: Board, id: string) => board.tasks.find(t => t.id === id) ?? (() => { throw new EditError('gone', 'This task was deleted.'); })();
export const checkVersion = (board: Board, id: string, version: number) => {
  const task = findTask(board, id);
  if (task.version !== version) throw new EditError('conflict', 'This task was changed somewhere else.');
  return task;
};
// The column can have been deleted since it was on screen.
const checkColumn = (board: Board, projectId: string, status: Status) => {
  const project = board.projects.find(p => p.id === projectId);
  if (!project) throw new EditError('gone', 'This project was deleted.');
  if (!columnById(project, status)) throw new EditError('conflict', 'This column was deleted.');
};
const putTask = (board: Board, task: StoredTask): Edit<StoredTask> => ({ board: { ...board, tasks: board.tasks.map(t => t.id === task.id ? task : t) }, result: task });
const sameSteps = (a: Subtask[], b: Subtask[]) => JSON.stringify(a.map(s => [s.id, s.title, s.done])) === JSON.stringify(b.map(s => [s.id, s.title, s.done]));

const cleanColumns = (columns: Column[]) => {
  const clean = withShown(columns.map(({ id, name, color, done, shown }): Column => ({ id, name: name.trim(), color, done, shown })), shownIn({ columns }));
  const problem = columnsProblem(clean);
  if (problem) throw new EditError('conflict', problem);
  return clean;
};

export function createProject(board: Board, now: string, name: string, columns = defaultColumns()): Edit<StoredProject> {
  const project = { id: newId(), name: name.trim(), color: colors[board.projects.length % colors.length], columns: cleanColumns(columns), createdAt: now, updatedAt: now };
  return { board: { ...board, projects: [...board.projects, project] }, result: project };
}

export function renameProject(board: Board, now: string, id: string, name: string): Edit<StoredProject> {
  const project = board.projects.find(p => p.id === id);
  if (!project) throw new EditError('gone', 'This project was deleted.');
  if (project.name === name.trim()) return { board, result: project };
  const renamed = { ...project, name: name.trim(), updatedAt: now };
  return { board: { ...board, projects: board.projects.map(p => p.id === id ? renamed : p) }, result: renamed };
}

// `before` is the list the person started from. `moves` says where the tasks of
// each deleted column go: from its id to that of a remaining column.
export type ColumnsEdit = { id: string; before: Column[]; columns: Column[]; moves: Record<string, string> };
export function updateColumns(board: Board, now: string, { id, before, columns, moves }: ColumnsEdit): Edit<StoredProject> {
  const project = board.projects.find(p => p.id === id);
  if (!project) throw new EditError('gone', 'This project was deleted.');
  if (!sameColumns(project.columns, before)) throw new EditError('conflict', 'The columns were changed somewhere else.');
  const changed = { ...project, columns: cleanColumns(columns), updatedAt: now };
  if (columnsKey(changed.columns) === columnsKey(project.columns)) return { board, result: project };
  const orders = new Map<string, { status: Status; order: number }>(), ends = new Map<Status, number>();
  for (const { id: from } of project.columns) {
    if (columnById(changed, from)) continue;
    for (const task of columnOf(board.tasks, id, from)) {
      const to = Object.hasOwn(moves, from) ? moves[from] : '';
      // A task can have arrived in a column that was empty.
      if (!columnById(changed, to)) throw new EditError('conflict', 'A column you deleted has tasks now.');
      const order = ends.get(to) ?? endOfColumn(board.tasks, id, to);
      orders.set(task.id, { status: to, order });
      ends.set(to, order + 1);
    }
  }
  return {
    board: { ...board, projects: board.projects.map(p => p === project ? changed : p), tasks: orders.size ? board.tasks.map(t => orders.has(t.id) ? { ...t, ...orders.get(t.id)!, movedAt: now } : t) : board.tasks },
    result: changed,
  };
}

const nothing: Board = { projects: [], tasks: [], notes: [] };
// The result of a deletion is what was removed, which restore() can put back.
export function deleteProject(board: Board, id: string): Edit<Board> {
  if (id === workspaceId) return { board, result: nothing };
  return {
    board: { ...board, projects: board.projects.filter(p => p.id !== id), tasks: board.tasks.filter(t => t.projectId !== id) },
    result: { ...nothing, projects: board.projects.filter(p => p.id === id), tasks: board.tasks.filter(t => t.projectId === id) },
  };
}

export type NewTask = { projectId: string; title: string; description: string; due?: string; status: Status; subtasks: Subtask[] };
export function createTask(board: Board, now: string, input: NewTask): Edit<StoredTask> {
  checkColumn(board, input.projectId, input.status);
  const task: StoredTask = {
    id: newId(), projectId: input.projectId, title: input.title.trim(), description: input.description, ...(input.due ? { due: input.due } : {}),
    status: input.status, order: endOfColumn(board.tasks, input.projectId, input.status), subtasks: input.subtasks, version: 1, createdAt: now, updatedAt: now,
  };
  return { board: { ...board, tasks: [...board.tasks, task] }, result: task };
}

export type TaskEdit = { id: string; title: string; description: string; due?: string; status: Status; version: number };
export function updateTask(board: Board, now: string, edit: TaskEdit): Edit<StoredTask> {
  const task = checkVersion(board, edit.id, edit.version);
  checkColumn(board, task.projectId, edit.status);
  const title = edit.title.trim(), due = edit.due || undefined;
  let next = task;
  if (title !== task.title || edit.description !== task.description || due !== task.due) {
    const { due: _, ...rest } = task;
    next = { ...rest, title, description: edit.description, ...(due ? { due } : {}), updatedAt: now };
  }
  if (edit.status !== task.status) next = { ...next, status: edit.status, order: endOfColumn(board.tasks, task.projectId, edit.status), movedAt: now };
  return next === task ? { board, result: task } : putTask(board, next);
}

export function updateSubtasks(board: Board, now: string, id: string, subtasks: Subtask[], version: number): Edit<StoredTask> {
  const task = checkVersion(board, id, version);
  return sameSteps(task.subtasks, subtasks) ? { board, result: task } : putTask(board, { ...task, subtasks, updatedAt: now });
}

export function setStatus(board: Board, now: string, id: string, status: Status): Edit<StoredTask> {
  const task = findTask(board, id);
  if (task.status === status) return { board, result: task };
  checkColumn(board, task.projectId, status);
  return putTask(board, { ...task, status, order: endOfColumn(board.tasks, task.projectId, status), movedAt: now });
}

// The result is the task as it was, which moveBack() needs.
export function moveToProject(board: Board, now: string, id: string, projectId: string, status: Status): Edit<StoredTask> {
  const task = findTask(board, id);
  if (task.projectId === projectId) return { board: setStatus(board, now, id, status).board, result: task };
  checkColumn(board, projectId, status);
  return { board: putTask(board, { ...task, projectId, status, order: endOfColumn(board.tasks, projectId, status), movedAt: now }).board, result: task };
}
// Only the place goes back, so that edits made since are kept.
export function moveBack(board: Board, now: string, { id, projectId, status, order }: StoredTask): Edit<void> {
  const task = findTask(board, id);
  checkColumn(board, projectId, status);
  return { board: putTask(board, { ...task, projectId, status, order, movedAt: now }).board, result: undefined };
}

// Puts a task into a column. seenIds is the column as it should look, in the
// order the person saw it. The column may have changed since, so the task goes
// next to the neighbours that are still there.
export function placeTask(board: Board, now: string, id: string, status: Status, seenIds: string[]): Edit<StoredTask> {
  const task = findTask(board, id);
  checkColumn(board, task.projectId, status);
  const column = columnOf(board.tasks, task.projectId, status);
  const others = column.filter(t => t.id !== id);
  const indexOf = new Map(others.map((t, index) => [t.id, index]));
  const at = seenIds.indexOf(id);
  const before = seenIds.slice(0, Math.max(at, 0)).reverse().find(other => indexOf.has(other));
  const after = seenIds.slice(at + 1).find(other => indexOf.has(other));
  const index = before !== undefined ? indexOf.get(before)! + 1 : after !== undefined ? indexOf.get(after)! : others.length;
  if (task.status === status && column.indexOf(task) === index) return { board, result: task };
  // Uses a free number between the neighbours if there is one, so that the other tasks stay untouched.
  const low = index > 0 ? others[index - 1].order : -1, high = index < others.length ? others[index].order : low + 2;
  const moved = { ...task, status, movedAt: now };
  if (high - low > 1) return putTask(board, { ...moved, order: index < others.length && index === 0 ? high - 1 : low + 1 });
  const orders = new Map([...others.slice(0, index), task, ...others.slice(index)].map((t, order) => [t.id, order]));
  const result = { ...moved, order: orders.get(id)! };
  return { board: { ...board, tasks: board.tasks.map(t => t.id === id ? result : orders.has(t.id) && orders.get(t.id) !== t.order ? { ...t, order: orders.get(t.id)! } : t) }, result };
}

export function deleteTasks(board: Board, remove: (task: StoredTask) => boolean): Edit<Board> {
  const tasks = board.tasks.filter(remove);
  if (!tasks.length) return { board, result: nothing };
  const projects = new Set(tasks.map(t => t.projectId));
  return { board: { ...board, tasks: board.tasks.filter(t => !remove(t)) }, result: { ...nothing, projects: board.projects.filter(p => projects.has(p.id)), tasks } };
}

export type NewNote = Pick<Note, 'title' | 'text'>;
export function createNote(board: Board, now: string, { title, text }: NewNote): Edit<Note> {
  const note: Note = { id: newId(), title: title.trim(), text, version: 1, createdAt: now, updatedAt: now };
  return { board: { ...board, notes: [...board.notes, note] }, result: note };
}

export type NoteEdit = NewNote & Pick<Note, 'id' | 'version'>;
export function updateNote(board: Board, now: string, edit: NoteEdit): Edit<Note> {
  const note = board.notes.find(n => n.id === edit.id), title = edit.title.trim();
  if (!note) throw new EditError('gone', 'This note was deleted.');
  if (note.version !== edit.version) throw new EditError('conflict', 'This note was changed somewhere else.');
  if (title === note.title && edit.text === note.text) return { board, result: note };
  const next = { ...note, title, text: edit.text, updatedAt: now };
  return { board: { ...board, notes: board.notes.map(n => n === note ? next : n) }, result: next };
}

export function deleteNote(board: Board, id: string): Edit<Board> {
  const notes = board.notes.filter(n => n.id === id);
  return notes.length ? { board: { ...board, notes: board.notes.filter(n => n.id !== id) }, result: { ...nothing, notes } } : { board, result: nothing };
}

// Puts deleted items back, with their project if that is gone too. Anything
// that exists again by now is left as it is.
export function restore(board: Board, removed: Board): Edit<void> {
  const present = new Set([...board.projects, ...board.tasks, ...board.notes].map(item => item.id));
  const projects = [...board.projects, ...removed.projects.filter(p => !present.has(p.id))];
  const tasks = [...board.tasks], notes = [...board.notes, ...removed.notes.filter(n => !present.has(n.id))];
  for (const task of removed.tasks) {
    if (present.has(task.id)) continue;
    const project = projects.find(p => p.id === task.projectId);
    if (!project) continue;
    // Its column can have been deleted since.
    const status = columnFor(project, task.status, removed.projects.filter(p => p.id === project.id).map(p => p.columns));
    tasks.push(status === task.status ? task : { ...task, status, order: endOfColumn(tasks, project.id, status) });
  }
  const added = tasks.length > board.tasks.length || projects.length > board.projects.length || notes.length > board.notes.length;
  return { board: added ? { projects, tasks, notes } : board, result: undefined };
}
