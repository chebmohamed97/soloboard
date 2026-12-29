import { columnById, columnFor, columnsKey, sameColumns } from '../domain/columns';
import { mergeSteps } from '../domain/merge';
import type { Board, Column, Note, StoredProject, StoredTask, Subtask } from '../domain/types';
import { byOrder, EditError, setStatus, updateColumns, type Edit } from '../store/edits';
import { shortHash } from '../store/hash';
import { sameItem, trackChanges, type Originals, type SyncState } from '../store/local';
import { workspaceId } from '../store/schema';

// Combines two boards that both started from the same one. The result does not
// depend on which of the two is called local, except for task versions.

// A field that was changed to different values on both sides. The later edit was
// chosen, and the person can be offered the other value.
export type Clash = {
  kind: 'task' | 'project';
  id: string;
  // What the task or project is called now.
  title: string;
  field: 'name' | 'columns' | 'title' | 'description' | 'due' | 'status' | 'subtask';
  // For a sub-task title.
  subtaskId?: string;
  // An empty due date means none. Columns are JSON.
  chosen: string;
  other: string;
};

type Item = StoredProject | StoredTask | Note;
const isTask = (item: Item): item is StoredTask => 'projectId' in item;
const isNote = (item: Item): item is Note => 'text' in item;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byCreation = (a: Item, b: Item) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id);

// The one order in which items are stored once a board is synced: the order in
// which they were created, with the Workspace first.
export const inOrder = ({ projects, tasks, notes }: Board): Board => ({
  projects: [...projects].sort((a, b) => Number(b.id === workspaceId) - Number(a.id === workspaceId) || byCreation(a, b)),
  tasks: [...tasks].sort(byCreation),
  notes: [...notes].sort(byCreation),
});

// The board as it was before the recorded changes.
export function withOriginals({ projects, tasks, notes }: Board, originals: Originals): Board {
  const items = Object.values(originals).filter(item => item !== null);
  return {
    projects: [...projects.filter(p => !Object.hasOwn(originals, p.id)), ...items.filter((item): item is StoredProject => !isTask(item) && !isNote(item))],
    tasks: [...tasks.filter(t => !Object.hasOwn(originals, t.id)), ...items.filter(isTask)],
    notes: [...notes.filter(n => !Object.hasOwn(originals, n.id)), ...items.filter(isNote)],
  };
}
export const changesSince = (before: Board, after: Board): Originals => trackChanges({ copyId: '', revision: 0, changed: {} } satisfies SyncState, before, after).changed;

// Whether the local side has the later change. For equal times the content
// decides, so that every device picks the same side.
const localIsLater = (local: string, remote: string, localContent: unknown, remoteContent: unknown) =>
  (compare(local, remote) || compare(JSON.stringify(localContent), JSON.stringify(remoteContent))) >= 0;

type Three<T> = { base: T | undefined; local: T; remote: T };
type Report = (field: Clash['field'], chosen: string, other: string, subtaskId?: string) => void;

function pickField<T, K extends keyof T>({ base, local, remote }: Three<T>, key: K, preferLocal: boolean, clash?: (chosen: T[K], other: T[K]) => void): T[K] {
  if (local[key] === remote[key] || (base && remote[key] === base[key])) return local[key];
  if (base && local[key] === base[key]) return remote[key];
  const [chosen, other] = preferLocal ? [local[key], remote[key]] : [remote[key], local[key]];
  clash?.(chosen, other);
  return chosen;
}
const latest = <T, K extends keyof T>(three: Three<T>, key: K) => pickField(three, key, String(three.local[key] ?? '') > String(three.remote[key] ?? ''));

function combineProject(three: Three<StoredProject>, report: Report): StoredProject {
  const { local, remote } = three;
  const preferLocal = localIsLater(local.updatedAt, remote.updatedAt, [local.name, local.color, columnsKey(local.columns)], [remote.name, remote.color, columnsKey(remote.columns)]);
  // The list counts as one value.
  const listOf = (project: StoredProject) => ({ columns: columnsKey(project.columns) });
  const columns = pickField({ base: three.base && listOf(three.base), local: listOf(local), remote: listOf(remote) }, 'columns', preferLocal,
    () => { const [chosen, other] = preferLocal ? [local, remote] : [remote, local]; report('columns', JSON.stringify(chosen.columns), JSON.stringify(other.columns)); });
  return {
    id: local.id, name: pickField(three, 'name', preferLocal, (chosen, other) => report('name', chosen, other)), color: pickField(three, 'color', preferLocal),
    columns: columns === columnsKey(local.columns) ? local.columns : remote.columns,
    createdAt: latest(three, 'createdAt'), updatedAt: latest(three, 'updatedAt'),
  };
}

const sameSteps = (a: Subtask[], b: Subtask[]) => a.length === b.length && a.every((s, i) => s.id === b[i].id && s.title === b[i].title && s.done === b[i].done);
function combineSteps({ base, local, remote }: Three<Subtask[]>, preferLocal: boolean, report: Report): Subtask[] {
  if (sameSteps(local, remote) || (base && sameSteps(base, remote))) return local;
  if (base && sameSteps(base, local)) return remote;
  const [later, earlier] = preferLocal ? [local, remote] : [remote, local];
  const before = new Map((base ?? []).map(s => [s.id, s.title])), others = new Map(earlier.map(s => [s.id, s.title])), own = new Map(later.map(s => [s.id, s.title]));
  const steps = mergeSteps(base ?? [], later, earlier);
  for (const step of steps) {
    const mine = own.get(step.id), other = others.get(step.id), was = before.get(step.id);
    if (mine !== undefined && other !== undefined && mine !== other && mine !== was && other !== was) report('subtask', mine, other, step.id);
  }
  return steps;
}

const columnKey = (t: StoredTask) => `${t.projectId} ${t.status}`;
// The same place on both sides, apart from making room for other cards.
const samePlace = (a: StoredTask, b: StoredTask) => columnKey(a) === columnKey(b) && a.movedAt === b.movedAt;
const placedAt = (t: StoredTask) => t.movedAt ?? t.createdAt;

// Which side says where a card is, or null if they agree. A card given another
// column on one side only goes there, even if the other side moved it later
// within its old column.
function placeFrom({ base, local, remote }: Three<StoredTask>): 'local' | 'remote' | null {
  if (samePlace(local, remote)) return null;
  if (base) {
    if (samePlace(base, remote)) return 'local';
    if (samePlace(base, local)) return 'remote';
    const localStayed = columnKey(base) === columnKey(local), remoteStayed = columnKey(base) === columnKey(remote);
    if (localStayed !== remoteStayed) return localStayed ? 'remote' : 'local';
  }
  const place = (t: StoredTask) => [t.projectId, t.status, t.order];
  return localIsLater(placedAt(local), placedAt(remote), place(local), place(remote)) ? 'local' : 'remote';
}

function combineTask(three: Three<StoredTask>, from: 'local' | 'remote' | null, report: Report): StoredTask {
  const { base, local, remote } = three;
  const content = (t: StoredTask) => [t.title, t.description, t.due ?? '', t.subtasks.map(s => [s.id, s.title, s.done])];
  const preferLocal = localIsLater(local.updatedAt, remote.updatedAt, content(local), content(remote));
  const place = from === 'remote' ? remote : local, elsewhere = from === 'remote' ? local : remote;
  if (place.status !== elsewhere.status && base?.status !== place.status && base?.status !== elsewhere.status) report('status', place.status, elsewhere.status);
  const due = pickField(three, 'due', preferLocal, (chosen, other) => report('due', chosen ?? '', other ?? ''));
  const movedAt = latest(three, 'movedAt');
  return {
    id: local.id, projectId: place.projectId,
    title: pickField(three, 'title', preferLocal, (chosen, other) => report('title', chosen, other)),
    description: pickField(three, 'description', preferLocal, (chosen, other) => report('description', chosen, other)),
    status: place.status, order: place.order,
    subtasks: combineSteps({ base: base?.subtasks, local: local.subtasks, remote: remote.subtasks }, preferLocal, report),
    version: local.version, createdAt: latest(three, 'createdAt'), updatedAt: latest(three, 'updatedAt'),
    ...(due ? { due } : {}), ...(movedAt ? { movedAt } : {}),
  };
}

// If the same field was changed on both sides, the later version stays and the
// other one is kept as a second note, so nothing has to be chosen. Its id comes
// from its content, so that every device adds the same note.
function combineNote(three: Three<Note>): [Note] | [Note, Note] {
  const { local, remote } = three;
  const preferLocal = localIsLater(local.updatedAt, remote.updatedAt, [local.title, local.text], [remote.title, remote.text]);
  let clashed = false;
  const clash = () => { clashed = true; };
  const note: Note = {
    id: local.id, title: pickField(three, 'title', preferLocal, clash), text: pickField(three, 'text', preferLocal, clash),
    version: local.version, createdAt: latest(three, 'createdAt'), updatedAt: latest(three, 'updatedAt'),
  };
  if (!clashed) return [note];
  const { title, text, createdAt, updatedAt } = preferLocal ? remote : local;
  return [note, { id: shortHash(JSON.stringify([local.id, title, text])), title, text, version: 1, createdAt, updatedAt }];
}

function combineNotes(base: Note[], local: Note[], remote: Note[]): Note[] {
  const was = byId(base), here = byId(local), there = byId(remote);
  const notes = new Map<string, Note>(), copies: Note[] = [];
  for (const id of new Set([...here.keys(), ...there.keys()])) {
    const original = was.get(id), mine = here.get(id), theirs = there.get(id);
    if (mine && theirs) {
      const [note, copy] = combineNote({ base: original, local: mine, remote: theirs });
      notes.set(id, sameItem(note, mine) ? mine : note);
      if (copy) copies.push(copy);
    } else {
      const kept = (mine ?? theirs)!;
      if (!original || !sameItem(original, kept)) notes.set(id, kept);
    }
  }
  for (const copy of copies) if (!notes.has(copy.id)) notes.set(copy.id, copy);
  return [...notes.values()];
}

type Placement = { task: StoredTask; from: 'local' | 'remote' | null; local?: StoredTask; remote?: StoredTask; base?: StoredTask };

function columnsOf(tasks: StoredTask[]) {
  const columns = new Map<string, StoredTask[]>();
  for (const task of tasks) {
    const column = columns.get(columnKey(task));
    if (column) column.push(task); else columns.set(columnKey(task), [task]);
  }
  for (const column of columns.values()) column.sort(byOrder);
  return columns;
}

// Orders one column. Cards that neither side moved keep their order. The others
// are then placed one after the other, by the time they were moved or created,
// next to the neighbours they had on the side that did it.
function orderColumn(cards: Placement[], sides: { local: StoredTask[]; remote: StoredTask[] }): Map<string, number> {
  const still = cards.filter(c => c.from === null);
  const shifted = (side: 'local' | 'remote') => still.some(c => c[side]!.order !== (c.base ?? (c.local!.order === c.remote!.order ? c.local : undefined))?.order);
  // If both sides made room for something, the larger number still increases along the column.
  const only = !shifted('remote') ? 'local' : !shifted('local') ? 'remote' : null;
  const order = new Map(cards.map(c => [c.task.id, c.from !== null ? c.task.order : only ? c[only]!.order : Math.max(c.local!.order, c.remote!.order)]));
  const numbered = (task: StoredTask) => ({ ...task, order: order.get(task.id)! });

  const sequence = still.map(c => numbered(c.task)).sort(byOrder).map(t => t.id);
  const fromOf = new Map(still.map(c => [c.task.id, c.from]));
  const indexes = { local: new Map(sides.local.map((t, i) => [t.id, i])), remote: new Map(sides.remote.map((t, i) => [t.id, i])) };
  const moved = cards.filter(c => c.from !== null).sort((a, b) => compare(placedAt(a.task), placedAt(b.task)) || compare(a.task.id, b.task.id));
  for (const { task, from } of moved) {
    const column = sides[from!], index = indexes[from!].get(task.id)!;
    // Only cards already placed that are still where this side saw them.
    const near = (t: StoredTask) => fromOf.has(t.id) && (fromOf.get(t.id) === null || fromOf.get(t.id) === from);
    let after = index + 1, before = index - 1;
    while (after < column.length && !near(column[after])) after++;
    while (before >= 0 && !near(column[before])) before--;
    if (after === column.length) sequence.push(task.id);
    else if (before >= 0) sequence.splice(sequence.indexOf(column[before].id) + 1, 0, task.id);
    else sequence.splice(sequence.indexOf(column[after].id), 0, task.id);
    fromOf.set(task.id, from);
  }
  // Keeps the numbers if they already say the same, and renumbers the column otherwise.
  const byNumber = cards.map(c => numbered(c.task)).sort(byOrder);
  return byNumber.every((t, i) => t.id === sequence[i]) ? order : new Map(sequence.map((id, i) => [id, i]));
}

const byId = <T extends Item>(items: T[]) => new Map(items.map(item => [item.id, item]));

// Three-way: `base` is what both sides started from. Without one nothing counts
// as deleted, and of an item on both sides the later edit is kept.
export function combine(base: Board | null, local: Board, remote: Board): { board: Board; clashes: Clash[] } {
  const clashes: Clash[] = [];
  const was = { projects: byId(base?.projects ?? []), tasks: byId(base?.tasks ?? []) };
  const here = { projects: byId(local.projects), tasks: byId(local.tasks) };
  const there = { projects: byId(remote.projects), tasks: byId(remote.tasks) };
  const reportFor = (kind: Clash['kind'], id: string, found: Clash[]): Report => (field, chosen, other, subtaskId) => { found.push({ kind, id, title: '', field, chosen, other, ...(subtaskId ? { subtaskId } : {}) }); };
  const add = (title: string, found: Clash[]) => { clashes.push(...found.map(clash => ({ ...clash, title }))); };

  const projects = new Map<string, StoredProject>();
  for (const id of new Set([...here.projects.keys(), ...there.projects.keys()])) {
    const original = was.projects.get(id), mine = here.projects.get(id), theirs = there.projects.get(id);
    if (mine && theirs) {
      const found: Clash[] = [];
      const project = combineProject({ base: original, local: mine, remote: theirs }, reportFor('project', id, found));
      add(project.name, found);
      projects.set(id, sameItem(project, mine) ? mine : project);
    } else {
      const kept = (mine ?? theirs)!;
      if (!original || !sameItem(original, kept)) projects.set(id, kept);
    }
  }

  const placements: Placement[] = [];
  for (const id of new Set([...here.tasks.keys(), ...there.tasks.keys()])) {
    const original = was.tasks.get(id), mine = here.tasks.get(id), theirs = there.tasks.get(id);
    if (mine && theirs) {
      const found: Clash[] = [];
      const three = { base: original, local: mine, remote: theirs }, from = placeFrom(three);
      const task = combineTask(three, from, reportFor('task', id, found));
      add(task.title, found);
      placements.push({ task, from, local: mine, remote: theirs, base: original });
    } else {
      const kept = (mine ?? theirs)!;
      // Deleted on the other side. Only making room for other cards is no edit.
      if (original && sameItem({ ...kept, order: original.order }, original)) continue;
      placements.push({ task: kept, from: mine ? 'local' : 'remote', local: mine, remote: theirs, base: original });
    }
    const { projectId } = placements[placements.length - 1].task;
    // A task that is kept brings its deleted project back.
    if (!projects.has(projectId)) projects.set(projectId, (here.projects.get(projectId) ?? there.projects.get(projectId))!);
  }

  // Tasks whose column did not make it into the combined list go to the end of another one.
  const homeless: Placement[] = [];
  const settled = placements.filter(placement => {
    const { task } = placement, project = projects.get(task.projectId)!;
    if (columnById(project, task.status)) return true;
    const known = [here, there, was].flatMap(side => side.projects.get(project.id)?.columns ?? []);
    homeless.push({ ...placement, task: { ...task, status: columnFor(project, task.status, known.map(column => [column])) } });
    return false;
  });
  const inColumns = (clash: Clash) => {
    if (clash.field !== 'status') return true;
    const project = projects.get((here.tasks.get(clash.id) ?? there.tasks.get(clash.id))!.projectId)!;
    return !!columnById(project, clash.chosen) && !!columnById(project, clash.other);
  };

  const columns = { local: columnsOf(local.tasks), remote: columnsOf(remote.tasks) };
  const cards = new Map<string, Placement[]>();
  for (const placement of settled) {
    const key = columnKey(placement.task), column = cards.get(key);
    if (column) column.push(placement); else cards.set(key, [placement]);
  }
  const tasks: StoredTask[] = [];
  // Untouched items stay the same objects, which makes comparing and storing them cheap.
  const put = (placed: StoredTask, mine?: StoredTask, theirs?: StoredTask) => { tasks.push(mine && sameItem(placed, mine) ? mine : !mine && theirs && sameItem(placed, theirs) ? theirs : placed); };
  const ends = new Map<string, number>();
  for (const [key, column] of cards) {
    const order = orderColumn(column, { local: columns.local.get(key) ?? [], remote: columns.remote.get(key) ?? [] });
    for (const { task, local: mine, remote: theirs } of column) {
      const placed = { ...task, order: order.get(task.id)! };
      ends.set(key, Math.max(ends.get(key) ?? 0, placed.order + 1));
      put(placed, mine, theirs);
    }
  }
  homeless.sort((a, b) => compare(placedAt(a.task), placedAt(b.task)) || compare(a.task.id, b.task.id));
  for (const { task, local: mine, remote: theirs } of homeless) {
    const key = columnKey(task), order = ends.get(key) ?? 0;
    ends.set(key, order + 1);
    put({ ...task, order }, mine, theirs);
  }
  return { board: inOrder({ projects: [...projects.values()], tasks, notes: combineNotes(base?.notes ?? [], local.notes, remote.notes) }), clashes: clashes.filter(inColumns) };
}

// Combines this browser's data with a newer synced copy. `upload` is the latest
// upload of this browser that the copy includes, which matters if its answer was
// lost: what was sent is then the common start, not the older revision.
// `changed` is what the new board still has to send.
export function combineSynced(local: Board & { sync?: SyncState }, remote: Board, { upload, fresh = false }: { upload?: string; fresh?: boolean } = {}): { board: Board; changed: Originals; clashes: Clash[] } {
  const { sync } = local;
  const arrived = sync?.sending?.find(s => s.id === upload);
  const base = arrived ? withOriginals(local, arrived.changed) : sync && !fresh ? withOriginals(local, sync.changed) : null;
  const { board, clashes } = combine(base, local, remote);
  return { board, changed: changesSince(remote, board), clashes };
}

// Uses the other value of a clash after all, unless the field was changed since.
export function useOtherValue(board: Board, now: string, clash: Clash): Edit<void> {
  const changedSince = () => new EditError('conflict', 'This was changed again since, so the other version can no longer be used.');
  const gone = () => new EditError('gone', clash.kind === 'task' ? 'This task was deleted.' : 'This project was deleted.');
  const { id, field, chosen, other } = clash;
  if (clash.kind === 'project') {
    const project = board.projects.find(p => p.id === id);
    if (!project) throw gone();
    if (field === 'columns') {
      const columns = JSON.parse(other) as Column[];
      if (!sameColumns(project.columns, JSON.parse(chosen))) throw changedSince();
      const moves = Object.fromEntries(project.columns.map(c => [c.id, columnFor({ columns }, c.id, [project.columns])]));
      return { board: updateColumns(board, now, { id, before: project.columns, columns, moves }).board, result: undefined };
    }
    if (project.name !== chosen) throw changedSince();
    return { board: { ...board, projects: board.projects.map(p => p === project ? { ...p, name: other, updatedAt: now } : p) }, result: undefined };
  }
  const task = board.tasks.find(t => t.id === id);
  if (!task) throw gone();
  const put = (next: StoredTask): Edit<void> => ({ board: { ...board, tasks: board.tasks.map(t => t === task ? next : t) }, result: undefined });
  if (field === 'subtask') {
    if (task.subtasks.find(s => s.id === clash.subtaskId)?.title !== chosen) throw changedSince();
    return put({ ...task, subtasks: task.subtasks.map(s => s.id === clash.subtaskId ? { ...s, title: other } : s), updatedAt: now });
  }
  if ((task[field as 'title'] ?? '') !== chosen) throw changedSince();
  if (field === 'status') return { board: setStatus(board, now, id, other as StoredTask['status']).board, result: undefined };
  const { due, ...rest } = task;
  if (field === 'due') return put({ ...rest, ...(other ? { due: other } : {}), updatedAt: now });
  return put({ ...rest, ...(due ? { due } : {}), [field]: other, updatedAt: now });
}
