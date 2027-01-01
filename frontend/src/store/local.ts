import { columnsKey, isFinished } from '../domain/columns';
import type { Board, Column, Note, StoredProject, StoredTask } from '../domain/types';
import * as edits from './edits';
import { emptyBoard, InvalidData, NewerSchema, readBoard, readItem, schemaVersion, timestamp, upgradeDocument, withWorkspace } from './schema';

export const dataKey = 'soloboard-data';

// Items that differ from an earlier state, as they were then. null = created since.
type Item = StoredProject | StoredTask | Note;
export type Originals = Record<string, Item | null>;
export type SyncState = {
  // Which synced copy; changes if it is deleted and recreated.
  copyId: string;
  // The revision this browser last matched.
  revision: number;
  // What was changed here since then.
  changed: Originals;
  // The account the copy belongs to, and a random id for this browser's use of it.
  account?: string;
  device?: string;
  // Uploads that may have arrived although no answer did, each with what was changed here since.
  sending?: { id: string; changed: Originals }[];
  // The latest upload of each device up to `revision`, as [device, upload].
  uploads?: [string, string][];
  // When this browser last matched the copy, and since when it has had changes to send.
  syncedAt?: string;
  waitingSince?: string;
};
export type LocalData = Board & { schemaVersion: typeof schemaVersion; revision: number; updatedAt: string; sync?: SyncState };
export type NewContent = Board & { sync?: SyncState };

// stored: normal. memory: this browser does not let us store anything.
// newer: written by a newer version of the app, so read-only. unreadable: needs recovery.
export type StorageMode = 'stored' | 'memory' | 'newer' | 'unreadable';
export type LocalState = {
  mode: StorageMode;
  data: LocalData;
  // Why the document is unreadable.
  reason: string;
  // Why the latest write failed, until one succeeds.
  failure: 'full' | 'failed' | null;
  used: number;
};

export type StoreErrorCode = 'full' | 'failed' | 'newer' | 'unreadable' | 'invalid' | 'conflict' | 'gone' | 'project-full';
export class StoreError extends Error {
  constructor(readonly code: StoreErrorCode, message: string) { super(message); }
}

// Chromium and Firefox allow 5 Mi UTF-16 units per site, measured at 5,242,880
// in Chromium including the keys. WebKit allows 5 MiB, and stores text with any
// character beyond Latin-1 at two bytes each, so there such text counts double.
// Finding the real limit would mean filling the storage, which could make
// another tab's write fail.
export const storageLimit = 5 * 1024 * 1024;
export const isAlmostFull = ({ mode, used }: Pick<LocalState, 'mode' | 'used'>) => mode === 'stored' && used >= storageLimit * .8;
const countsBytes = () => typeof navigator !== 'undefined' && /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent);
export const sizeOf = (value: string, bytes = countsBytes()) => bytes && /[^\0-\xff]/.test(value) ? value.length * 2 : value.length;

// With sync on, deleting something keeps its original until the next upload, which
// takes a little more room than before. So the document then ends in spaces, which
// JSON ignores. Only what has to fit gives them up: a deletion, or sync itself.
const reserveOf = ({ sync, projects, tasks, notes }: LocalData) => sync ? ' '.repeat(1000 + 50 * (projects.length + tasks.length + notes.length)) : '';

// Chromium sends each tab's writes to the others separately from granting a
// lock, so the next tab to get it could still read the old document. Keeping
// the lock this long after a write prevents that: without it, three tabs
// writing nonstop lost up to 13% of the changes, and none from 4 ms up.
const settleTime = 50;
const longestHold = 1000;

const itemsOf = (board: Board) => [...board.projects, ...board.tasks, ...board.notes];
const keys = ['name', 'color', 'projectId', 'title', 'description', 'text', 'due', 'status', 'createdAt', 'updatedAt'] as const;
const sameEdit = (a: Item, b: Item) => {
  const [left, right] = [a, b] as Record<string, unknown>[];
  return keys.every(key => left[key] === right[key]) && JSON.stringify(left.subtasks) === JSON.stringify(right.subtasks)
    && (left.columns === right.columns || (!!left.columns && !!right.columns && columnsKey(left.columns as Column[]) === columnsKey(right.columns as Column[])));
};
// The version is left out: it only orders edits within this browser.
export const sameItem = (a: Item, b: Item) => a === b || (sameEdit(a, b) && (a as StoredTask).order === (b as StoredTask).order && (a as StoredTask).movedAt === (b as StoredTask).movedAt);

const differences = (before: Board, after: Board) => {
  const old = new Map(itemsOf(before).map(item => [item.id, item]));
  const current = new Map(itemsOf(after).map(item => [item.id, item]));
  return [...new Set([...old.keys(), ...current.keys()])]
    .map(id => ({ id, was: old.get(id) ?? null, is: current.get(id) ?? null }))
    .filter(({ was, is }) => !(was === is || (was && is && sameItem(was, is))));
};
export const sameBoard = (a: Board, b: Board) => differences(a, b).length === 0;

// Records the original of everything that differs between two boards, unless
// an earlier change already did. An item that is back to its original, or was
// created and deleted again, no longer counts as changed.
export function trackChanges(sync: SyncState, before: Board, after: Board): SyncState {
  const found = differences(before, after);
  const track = (originals: Originals) => {
    const changed = { ...originals };
    for (const { id, was, is } of found) {
      const original = Object.hasOwn(changed, id) ? changed[id] : was;
      if (original === is || (original && is && sameItem(original, is))) delete changed[id];
      else changed[id] = original;
    }
    return changed;
  };
  return { ...sync, changed: track(sync.changed), ...(sync.sending ? { sending: sync.sending.map(s => ({ ...s, changed: track(s.changed) })) } : {}) };
}

// The version of a task or note only ever goes up while it exists, whatever replaces it, so
// that a dialog open on the old content notices.
function raiseVersions<T extends StoredTask | Note>(before: T[], after: T[]): T[] {
  const old = new Map(before.map(item => [item.id, item]));
  return after.map(item => {
    const was = old.get(item.id);
    if (!was || was === item) return item;
    const version = sameEdit(was, item) ? Math.max(was.version, item.version) : Math.max(was.version + 1, item.version);
    return version === item.version ? item : { ...item, version };
  });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const readOriginals = (value: unknown): Originals => {
  if (!isObject(value)) throw new InvalidData('Its sync state is damaged.');
  return Object.fromEntries(Object.entries(value).map(([id, item]) => [id, item === null ? null : readItem(item)]));
};
// Without its sync state a device starts again as new and combines, which loses nothing.
function readSync(value: unknown): SyncState | undefined {
  if (!isObject(value)) return undefined;
  const { copyId, revision, account, device, sending, uploads, syncedAt, waitingSince } = value as SyncState;
  if (typeof copyId !== 'string' || !Number.isSafeInteger(revision)) return undefined;
  const texts = Object.entries({ account, device, syncedAt, waitingSince }).filter(([, text]) => text !== undefined);
  if (texts.some(([, text]) => typeof text !== 'string')) return undefined;
  if (uploads !== undefined && !(Array.isArray(uploads) && uploads.every(u => Array.isArray(u) && u.length === 2 && u.every(id => typeof id === 'string')))) return undefined;
  if (sending !== undefined && !(Array.isArray(sending) && sending.every(s => isObject(s) && typeof s.id === 'string'))) return undefined;
  try {
    return {
      copyId, revision, changed: readOriginals(value.changed), ...Object.fromEntries(texts),
      ...(sending ? { sending: sending.map(s => ({ id: s.id, changed: readOriginals(s.changed) })) } : {}), ...(uploads ? { uploads } : {}),
    };
  } catch { return undefined; }
}

function readDocument(raw: string): LocalData {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new InvalidData('It is not complete, or not in the right format.'); }
  const document = upgradeDocument(parsed);
  const { revision, updatedAt, sync } = document;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new InvalidData('Its revision number is not valid.');
  const board = readBoard(document), syncState = readSync(sync);
  return { schemaVersion, revision, updatedAt: timestamp(updatedAt, 'The document'), ...board, ...(syncState ? { sync: syncState } : {}) };
}

const isQuotaError = (error: unknown) => {
  const { name, code } = (error ?? {}) as { name?: string; code?: number };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22;
};

type Environment = { storage: () => Storage; locks?: Pick<LockManager, 'request'>; now?: () => Date; settle?: number };

export function createLocalStore({ storage, locks, now = () => new Date(), settle = settleTime }: Environment) {
  const fresh = (): LocalData => ({ schemaVersion, revision: 0, updatedAt: now().toISOString(), ...emptyBoard() });
  // The stored text that `state` was made from.
  let raw: string | null = null;
  let state: LocalState = { mode: 'stored', data: fresh(), reason: '', failure: null, used: 0 };
  const listeners = new Set<() => void>();
  const set = (change: Partial<LocalState>) => { state = { ...state, ...change }; listeners.forEach(listener => listener()); };

  const measure = () => {
    if (state.mode === 'memory') return 0;
    try {
      const store = storage();
      let used = 0;
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)!;
        used += sizeOf(key) + sizeOf((key === dataKey ? raw : store.getItem(key)) ?? '');
      }
      return used;
    } catch { return state.used; }
  };

  // Brings `state` up to date with what is stored now.
  const load = (force = false) => {
    if (state.mode === 'memory') return;
    let stored: string | null;
    try { stored = storage().getItem(dataKey); } catch { set({ mode: 'memory', used: 0 }); return; }
    if (stored === raw && !force) return;
    raw = stored;
    if (stored === null) { set({ mode: 'stored', data: fresh(), reason: '', used: measure() }); return; }
    try { set({ mode: 'stored', data: readDocument(stored), reason: '', used: measure() }); }
    catch (error) {
      if (!(error instanceof NewerSchema)) { set({ mode: 'unreadable', data: fresh(), reason: error instanceof InvalidData ? error.message : 'It could not be read.', used: measure() }); return; }
      // Shows what this version understands of it, if anything.
      let board = emptyBoard();
      try { board = readBoard(JSON.parse(stored)); } catch { /* shown as empty, behind the prompt to reload */ }
      set({ mode: 'newer', data: { ...fresh(), ...board }, reason: '', used: measure() });
    }
  };

  const start = () => {
    try {
      const store = storage();
      try { store.setItem(`${dataKey}-check`, '1'); store.removeItem(`${dataKey}-check`); }
      // Storage that refuses a first tiny value never works. Otherwise it is only full.
      catch (error) { if (!isQuotaError(error) || store.length === 0) throw error; }
    } catch { state = { ...state, mode: 'memory' }; return; }
    load(true);
  };

  let lastWrite = 0;
  // `quiet` leaves reporting a failure to the caller. `must`: see reserveOf.
  const save = (wanted: LocalData, { quiet = false, must = false, failure = null }: { quiet?: boolean; must?: boolean; failure?: LocalState['failure'] } = {}) => {
    let document = wanted;
    if (state.mode === 'memory') { set({ data: document, failure }); return; }
    let text = JSON.stringify(document);
    try {
      try { text += reserveOf(document); storage().setItem(dataKey, text); }
      catch (error) {
        if (!must || !document.sync || !isQuotaError(error)) throw error;
        try { text = JSON.stringify(document); storage().setItem(dataKey, text); }
        catch (again) {
          // Without the notes on unanswered uploads, sync treats a lost answer by its usual rules.
          if (quiet || !document.sync.sending || !isQuotaError(again)) throw again;
          const { sending: _, ...sync } = document.sync;
          document = { ...document, sync };
          text = JSON.stringify(document);
          storage().setItem(dataKey, text);
        }
      }
    }
    catch (error) {
      const problem = isQuotaError(error) ? 'full' : 'failed';
      if (!quiet) set({ failure: problem });
      throw new StoreError(problem, problem === 'full' ? 'This browser’s storage is full.' : 'This browser refused to save.');
    }
    lastWrite = performance.now();
    raw = text;
    set({ mode: 'stored', data: document, reason: '', failure, used: measure() });
  };

  // Checks new content and writes it as the next revision. A write that changes
  // only the sync state keeps the revision, because no project, task or note did.
  const commit = (before: LocalData, next: NewContent, by: 'person' | 'sync', must = by === 'sync' || itemsOf(next).length < itemsOf(before).length) => {
    const content = withWorkspace({ projects: next.projects, tasks: next.tasks, notes: next.notes });
    let checked: Board;
    try { checked = readBoard(content); } catch (error) { throw error instanceof InvalidData ? new StoreError('invalid', error.message) : error; }
    // Unchanged items stay the same objects, which makes comparing them cheap.
    const kept = new Set<unknown>(itemsOf(before));
    const keep = <T,>(items: T[], given: T[]) => items.map((item, i) => kept.has(given[i]) ? given[i] : item);
    const board: Board = {
      projects: keep(checked.projects, content.projects),
      tasks: raiseVersions(before.tasks, keep(checked.tasks, content.tasks)),
      notes: raiseVersions(before.notes, keep(checked.notes, content.notes)),
    };
    const at = now().toISOString();
    let sync = by === 'person' ? before.sync : next.sync;
    if (by === 'person' && sync) {
      const { waitingSince = at, ...tracked } = trackChanges(sync, before, board);
      sync = Object.keys(tracked.changed).length ? { ...tracked, waitingSince } : tracked;
    }
    const same = by === 'sync' && sameBoard(before, board);
    save({ schemaVersion, revision: same ? before.revision : before.revision + 1, updatedAt: same ? before.updatedAt : at, ...board, ...(sync ? { sync } : {}) },
      { quiet: by === 'sync', must, failure: same ? state.failure : null });
  };

  // Changes run one at a time across all tabs. While this tab has the lock, more
  // of its changes run at once instead of queueing behind the settle time.
  const queue: (() => void)[] = [];
  let accepting = false, pumping = false;
  const drain = () => { for (let job = queue.shift(); job; job = queue.shift()) job(); };
  // Timers are slowed down in background tabs, messages are not.
  const pause = () => new Promise<void>(resolve => {
    if (typeof document === 'undefined' || !document.hidden) { setTimeout(resolve, 5); return; }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
  const pump = async () => {
    pumping = true;
    try {
      if (!locks || state.mode === 'memory') drain();
      else await locks.request(dataKey, async () => {
        const until = performance.now() + longestHold;
        accepting = true;
        drain();
        while (performance.now() - lastWrite < settle) {
          if (performance.now() > until) accepting = false;
          await pause();
        }
        accepting = false;
      });
    } catch { accepting = false; drain(); }
    pumping = false;
    if (queue.length) void pump();
  };
  const inTurn = <T>(job: () => T) => new Promise<T>((resolve, reject) => {
    const run = () => { try { resolve(job()); } catch (error) { reject(error); } };
    if (accepting) { run(); return; }
    queue.push(run);
    if (!pumping) void pump();
  });

  const assertWritable = () => {
    if (state.mode === 'newer') throw new StoreError('newer', 'SoloBoard was updated in another tab. Reload this page to make changes.');
    if (state.mode === 'unreadable') throw new StoreError('unreadable', 'The tasks saved in this browser could not be read.');
  };

  // The one way to change projects, tasks and notes: applies a plain function to the
  // latest data and writes the result once. Nothing is written if it returns the
  // same board or throws.
  const change = <T>(apply: (data: LocalData, now: string) => edits.Edit<T>, must?: boolean): Promise<T> => inTurn(() => {
    load();
    assertWritable();
    const before = state.data;
    try {
      const { board, result } = apply(before, now().toISOString());
      if (board !== before) commit(before, board, 'person', must);
      return result;
    } catch (error) { throw error instanceof edits.EditError ? new StoreError(error.code, error.message) : error; }
  });

  // Replaces projects, tasks, notes and sync state together, for sync itself: the given
  // sync state is stored as it is, and leaving it out turns sync off. Return null
  // to leave everything unchanged. The function gets the latest data, which may be
  // newer than what was last sent.
  const rewrite = (apply: (data: LocalData) => NewContent | null): Promise<LocalData> => inTurn(() => {
    load();
    assertWritable();
    const next = apply(state.data);
    if (next) commit(state.data, next, 'sync');
    return state.data;
  });

  // Replaces a document that cannot be read, after the person has decided to.
  // With a sync state, what replaces them is the synced copy.
  const recover = (next: NewContent): Promise<void> => inTurn(() => {
    load();
    if (state.mode !== 'unreadable') throw new StoreError('conflict', 'Your tasks were already recovered in another tab.');
    commit(fresh(), next, next.sync ? 'sync' : 'person');
  });

  // The task returned by an edit may since have been given a new version.
  const editTask = (apply: (board: Board, now: string) => edits.Edit<StoredTask>) => change(apply).then(task => state.data.tasks.find(t => t.id === task.id) ?? task);
  const deletion = (apply: (board: Board) => edits.Edit<Board>) => change(apply).then(removed => ({
    count: removed.tasks.length,
    undo: () => change(board => edits.restore(board, removed), true),
  }));

  start();
  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    // For storage events, and for a page that was frozen while others changed things.
    refresh: () => load(),
    raw: () => raw,
    dismissFailure: () => { if (state.failure) set({ failure: null }); },
    change, rewrite, recover,
    createProject: (name: string, columns?: Column[]) => change((board, at) => edits.createProject(board, at, name, columns)),
    renameProject: (id: string, name: string) => change((board, at) => edits.renameProject(board, at, id, name)),
    updateColumns: (edit: edits.ColumnsEdit) => change((board, at) => edits.updateColumns(board, at, edit)),
    deleteProject: (id: string) => deletion(board => edits.deleteProject(board, id)),
    createTask: (task: edits.NewTask) => editTask((board, at) => edits.createTask(board, at, task)),
    updateTask: (edit: edits.TaskEdit) => editTask((board, at) => edits.updateTask(board, at, edit)),
    updateSubtasks: (id: string, subtasks: StoredTask['subtasks'], version: number) => editTask((board, at) => edits.updateSubtasks(board, at, id, subtasks, version)),
    setStatus: (id: string, status: StoredTask['status']) => editTask((board, at) => edits.setStatus(board, at, id, status)),
    placeTask: (id: string, status: StoredTask['status'], seenIds: string[]) => editTask((board, at) => edits.placeTask(board, at, id, status, seenIds)),
    moveToProject: (id: string, projectId: string, status: StoredTask['status']) => change((board, at) => edits.moveToProject(board, at, id, projectId, status)).then(before => ({
      task: state.data.tasks.find(t => t.id === id) ?? before,
      undo: () => change((board, at) => edits.moveBack(board, at, before)),
    })),
    // With a version, only if the task was not changed since.
    deleteTask: (id: string, version?: number) => deletion(board => {
      if (version !== undefined) edits.checkVersion(board, id, version);
      return edits.deleteTasks(board, t => t.id === id);
    }),
    // `keep` is a task that is open at the moment.
    deleteFinishedTasks: (keep?: string) => deletion(board => {
      const projects = new Map(board.projects.map(p => [p.id, p]));
      return edits.deleteTasks(board, t => isFinished(projects.get(t.projectId)!, t.status) && t.id !== keep);
    }),
    // The room that is left goes to tasks. Notes that exist can still be edited.
    createNote: (note: edits.NewNote) => change((board, at) => {
      if (isAlmostFull(state)) throw new StoreError('invalid', 'This browser’s storage is almost full, so the room that is left is kept for tasks. Delete notes or finished tasks to add a new note.');
      return edits.createNote(board, at, note);
    }),
    updateNote: (edit: edits.NoteEdit) => change((board, at) => edits.updateNote(board, at, edit)),
    deleteNote: (id: string) => deletion(board => edits.deleteNote(board, id)),
  };
}
export type LocalStore = ReturnType<typeof createLocalStore>;
