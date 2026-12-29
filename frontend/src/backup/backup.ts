import type { Board, Note, StoredProject, StoredTask } from '../domain/types';
import { columnById, columnFor } from '../domain/columns';
import { byOrder } from '../store/edits';
import { InvalidData, NewerSchema, readBoard, schemaVersion, timestamp, upgradeDocument } from '../store/schema';

// The document in export files, online backups and synced copies.
export type BackupDocument = { format: 'soloboard-backup'; schemaVersion: number; exportedAt: string; data: Board };

const format = 'soloboard-backup';
export const maxFileSize = 10 * 1000 * 1000;
// Far beyond real use, but leaves room for counting up from an imported value.
const maxNumber = 1e9;

export function buildBackup({ projects, tasks, notes }: Board, now = new Date()): BackupDocument {
  return { format, schemaVersion, exportedAt: now.toISOString(), data: { projects, tasks, notes } };
}
export const backupFileName = (day: string) => `soloboard-backup-${day}.json`;

// The message explains to the person why the document was refused.
export class BackupError extends Error {}

// Checks a backup from any source. Returns clean data, always with a Workspace,
// or throws BackupError and never accepts part of a document.
export function parseBackup(document: unknown): { exportedAt: string; board: Board } {
  const isBackup = typeof document === 'object' && document !== null && !Array.isArray(document) && (document as BackupDocument).format === format;
  if (!isBackup) throw new BackupError('This is not a SoloBoard backup.');
  try {
    const { exportedAt, data } = upgradeDocument(document);
    const board = readBoard(data);
    if (board.tasks.some(t => t.order > maxNumber || t.version > maxNumber)) throw new InvalidData('A task has an invalid number.');
    if (board.notes.some(n => n.version > maxNumber)) throw new InvalidData('A note has an invalid number.');
    return { exportedAt: timestamp(exportedAt, 'The backup'), board };
  } catch (error) {
    if (error instanceof NewerSchema) throw new BackupError('This backup was made by a newer version of SoloBoard. Reload this page to update, then try again.');
    if (error instanceof InvalidData) throw new BackupError(`This backup cannot be used. ${error.message}`);
    throw error;
  }
}

export function parseBackupText(text: string) {
  let document: unknown;
  try { document = JSON.parse(text); } catch { throw new BackupError('This file is not a SoloBoard backup, or it is damaged. It does not contain valid JSON.'); }
  return parseBackup(document);
}

export async function readBackupFile(file: Blob) {
  if (file.size > maxFileSize) throw new BackupError('This file is larger than 10 MB, which is more than a SoloBoard backup can be.');
  let text: string;
  try { text = await file.text(); } catch { throw new BackupError('This file could not be read. Choose it again.'); }
  return parseBackupText(text);
}

// Moving a task counts as an edit here, because it also changes its status.
export const lastEdited = (item: StoredProject | StoredTask | Note) => 'movedAt' in item && item.movedAt && item.movedAt > item.updatedAt ? item.movedAt : item.updatedAt;

function combine<T extends StoredProject | StoredTask | Note>(current: T[], incoming: T[]) {
  const additions = new Map(incoming.map(item => [item.id, item]));
  const changed = new Set<string>();
  const items = current.map(item => {
    const other = additions.get(item.id);
    additions.delete(item.id);
    if (!other || lastEdited(other) <= lastEdited(item)) return item;
    changed.add(item.id);
    return other;
  });
  return { items: [...items, ...additions.values()], added: additions, changed };
}

export type MergeResult = { board: Board; newProjects: number; newTasks: number; newNotes: number; updated: number };

// Adds a backup to what is here. Nothing is removed, and of an item in both the
// more recently edited one is kept.
export function mergeBoards(current: Board, incoming: Board): MergeResult {
  const projects = combine(current.projects, incoming.projects);
  const tasks = combine(current.tasks, incoming.tasks);
  const notes = combine(current.notes, incoming.notes);
  // A task can be in a column that the other version of its project does not have. It goes to the end of another one.
  const byId = new Map(projects.items.map(p => [p.id, p])), everyProject = [...current.projects, ...incoming.projects];
  const homeless = new Set<string>();
  const board: Board = { projects: projects.items, notes: notes.items, tasks: tasks.items.map(t => {
    const project = byId.get(t.projectId)!;
    if (columnById(project, t.status)) return t;
    const status = columnFor(project, t.status, everyProject.filter(p => p.id === project.id).map(p => p.columns));
    homeless.add(t.id);
    return { ...t, status, order: Number.MAX_SAFE_INTEGER };
  }) };
  const updated = projects.changed.size + tasks.changed.size + notes.changed.size;
  if (!projects.added.size && !tasks.added.size && !notes.added.size && !updated) return { board: current, newProjects: 0, newTasks: 0, newNotes: 0, updated: 0 };
  // Renumbers the columns that received something. Tasks that were here come first among equals.
  const columnKey = (t: StoredTask) => `${t.projectId} ${t.status}`;
  const isNew = (t: StoredTask) => tasks.added.has(t.id) || tasks.changed.has(t.id) || homeless.has(t.id) ? 1 : 0;
  const touched = new Set(board.tasks.filter(isNew).map(columnKey));
  const columns = new Map<string, StoredTask[]>();
  for (const task of board.tasks) {
    const key = columnKey(task);
    if (!touched.has(key)) continue;
    const column = columns.get(key);
    if (column) column.push(task); else columns.set(key, [task]);
  }
  const orders = new Map<string, number>();
  for (const column of columns.values()) column.sort((a, b) => a.order - b.order || isNew(a) - isNew(b) || byOrder(a, b)).forEach((t, order) => orders.set(t.id, order));
  board.tasks = board.tasks.map(t => { const order = orders.get(t.id); return order === undefined || order === t.order ? t : { ...t, order }; });
  return { board, newProjects: projects.added.size, newTasks: tasks.added.size, newNotes: notes.added.size, updated };
}
