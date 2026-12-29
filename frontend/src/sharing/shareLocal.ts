import { Code, ConnectError } from '@connectrpc/connect';
import { isWrongKey } from '../store/exhausted';
import { problemOf } from '../store/serverProblem';
import { columnsKey } from '../domain/columns';
import { byOrder, deleteProject, newId, restore } from '../store/edits';
import { shortHash } from '../store/hash';
import { sizeOf, storageLimit, StoreError, type LocalStore } from '../store/local';
import { workspaceId } from '../store/schema';
import type { Board, StoredProject, StoredTask } from '../domain/types';

// Moving a project from this browser to the server to share it, and back.
//
// The answer to a request can be lost, and the page can close at any moment. So
// what is being moved is written down before the first request, and removed only
// when both sides are right. Until then, share(), stop() and resume() pick up
// where it was left, and the server recognises a request it has seen before.

export type PendingShare = {
  kind: 'share'; projectId: string; account: string; requestId: string;
  // Names the key that the project is sent with. The key itself is in encryption/projectKeys.ts.
  keyId: string;
  // Fingerprints of every content sent with this request id. The server keeps the first that arrives.
  sent: string[];
  // Set once the server has answered.
  onlineId?: string;
  // An online copy made before the latest changes here, to be deleted before sending again.
  replaces?: string;
  // The fingerprint of that copy, to notice when somebody has changed it since.
  landed?: string;
};
export type PendingStop = { kind: 'stop'; projectId: string; account: string; name: string; called: boolean };
export type Move = PendingShare | PendingStop;
// A stopped project that is saved here. The server keeps its copy until it hears that.
type Saved = { kind: 'saved'; projectId: string; account: string };

export type OnlineCopy<P extends StoredProject = StoredProject, T extends StoredTask = StoredTask> = { project: P; tasks: T[] };
export type MoveProblem = 'offline' | 'signed-out' | 'unreachable' | 'busy' | 'too-large' | 'full' | 'invalid' | 'unknown'
  | 'sync' | 'gone' | 'taken-back' | 'both' | 'editing' | 'other-account' | 'not-yours' | 'locked' | 'no-room' | 'no-storage' | 'not-stored' | 'not-saved'
  // The account has no encryption key, or this browser does not have the current one.
  | 'key-needed';
export class MoveError extends Error {
  // unfinished: it is still written down, and goes on by itself or on request.
  constructor(readonly code: MoveProblem, readonly unfinished = false, readonly reason?: unknown) { super(code); }
}

export function moveProblemOf(error: unknown, state: { connected: boolean; signedIn: boolean }): MoveProblem {
  if (error instanceof ConnectError && !(error.cause instanceof Error)) {
    if (isWrongKey(error)) return 'key-needed';
    if (error.code === Code.FailedPrecondition) return 'taken-back';
    if (error.code === Code.InvalidArgument) return 'invalid';
  }
  return problemOf(error, state);
}
// The server, or this browser, turned the request down, so that it changed nothing.
const isRefusal = (code: MoveProblem) => ['signed-out', 'busy', 'too-large', 'full', 'invalid', 'key-needed'].includes(code);

const inBoardOrder = ({ columns }: StoredProject) => {
  const index = new Map(columns.map((c, i) => [c.id, i]));
  return (a: StoredTask, b: StoredTask) => (index.get(a.status) ?? -1) - (index.get(b.status) ?? -1) || byOrder(a, b);
};
export function copyOf(board: Board, projectId: string): OnlineCopy | null {
  const project = board.projects.find(p => p.id === projectId);
  return project ? { project, tasks: board.tasks.filter(t => t.projectId === projectId).sort(inBoardOrder(project)) } : null;
}

// Covers what a person can see and what the server keeps, but no ids or times.
export function fingerprint({ project, tasks }: OnlineCopy) {
  const text = JSON.stringify([project.name.trim(), project.color.toLowerCase(), columnsKey(project.columns),
    [...tasks].sort(inBoardOrder(project))
      .map(t => [t.title.trim(), t.description, t.due ?? '', t.status, t.subtasks.map(s => [s.title.trim(), s.done])])]);
  return shortHash(text);
}

// Where a project that has just left this browser is online now. Only the device
// that moved it knows for sure, so this one only trusts a single match.
export function movedTo<P extends StoredProject & { location: string; owned: boolean }>(project: Pick<StoredProject, 'name' | 'color'>, projects: P[]) {
  const matches = projects.filter(p => p.location === 'online' && p.owned && p.name.trim() === project.name.trim() && p.color.toLowerCase() === project.color.toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}

// What came back from the server, as this browser stores it.
export function returnedBoard({ project, tasks }: OnlineCopy): Board {
  const { id, name, color, columns, createdAt, updatedAt } = project;
  return {
    projects: [{ id, name, color, columns, createdAt, updatedAt }],
    tasks: tasks.map(t => ({
      id: t.id, projectId: id, title: t.title, description: t.description, ...(t.due ? { due: t.due } : {}), status: t.status, order: t.order,
      subtasks: t.subtasks, version: t.version, createdAt: t.createdAt, updatedAt: t.updatedAt,
    })),
    notes: [],
  };
}

export const movesKey = 'soloboard-moves';
const isMove = (value: unknown): value is Move | Saved => {
  const move = value as Move | Saved | null;
  if (!move || typeof move !== 'object' || typeof move.projectId !== 'string' || typeof move.account !== 'string') return false;
  if (move.kind === 'saved') return true;
  return move.kind === 'stop' ? typeof move.name === 'string' : move.kind === 'share' && typeof move.requestId === 'string' && Array.isArray(move.sent)
    && typeof move.keyId === 'string';
};
// Notes from when shared projects had a passcode have the ID of the key inside a lock.
function withoutLock(note: unknown): unknown {
  if (!note || typeof note !== 'object' || !('lock' in note)) return note;
  const { lock, ...rest } = note as { lock?: { keyId?: unknown } | null };
  return { ...rest, keyId: lock?.keyId };
}

export type MoveEnvironment<P extends StoredProject, T extends StoredTask> = {
  store: Pick<LocalStore, 'snapshot' | 'refresh' | 'change'>;
  storage: () => Storage;
  // One at a time across all tabs.
  inTurn: <R>(job: () => Promise<R>) => Promise<R>;
  // Who is signed in, or ''.
  account: () => string;
  // The account that the tasks in this browser belong to, if any.
  owner?: () => string | undefined;
  isConnected: () => boolean;
  problemOf: (error: unknown) => MoveProblem;
  // Sends waiting changes to the synced copy. Does nothing while sync is off.
  flush: () => Promise<void>;
  send: (requestId: string, copy: OnlineCopy) => Promise<OnlineCopy<P, T>>;
  keys: {
    // Makes a new key and keeps it until the move is over. Returns its ID.
    create: (projectId: string) => Promise<string>;
    // Keeps the key of an online project until the move is over. Without the key, the project could not be read when it comes back.
    keep: (projectId: string) => void;
    forget: (projectId: string) => void;
  };
  // An online project as it is now, or null if it is gone.
  fetch: (projectId: string) => Promise<OnlineCopy<P, T> | null>;
  // Deletes an online project. One that is already gone is fine.
  remove: (projectId: string) => Promise<void>;
  stop: (projectId: string) => Promise<OnlineCopy<P, T>>;
  // Lets the server delete what it kept of a stopped project.
  forgetStopped: (projectId: string) => Promise<unknown>;
  // The online list learns of a project just before it leaves this browser, or after it came back.
  arrived: (copy: OnlineCopy<P, T>) => void;
  left: (projectId: string) => void;
  // A project has left this browser, and has another id online.
  moved?: (projectId: string, onlineId: string) => void;
};

export function createMover<P extends StoredProject & { memberCount: number }, T extends StoredTask>(env: MoveEnvironment<P, T>) {
  const { store } = env;
  const read = (): (Move | Saved)[] => {
    try { const list = JSON.parse(env.storage().getItem(movesKey) ?? '[]'); return Array.isArray(list) ? list.map(withoutLock).filter(isMove) : []; } catch { return []; }
  };
  const unfinished = (list: (Move | Saved)[]) => list.filter((m): m is Move => m.kind !== 'saved');
  let notes = read(), moves = unfinished(notes);
  const listeners = new Set<() => void>();
  const set = (next: (Move | Saved)[]) => { notes = next; moves = unfinished(next); listeners.forEach(listener => listener()); };
  const refresh = () => {
    // Without storage there is only this tab, and its memory.
    if (store.snapshot().mode === 'memory') return;
    const next = read();
    if (JSON.stringify(next) !== JSON.stringify(notes)) set(next);
  };
  const write = (next: (Move | Saved)[]) => {
    if (store.snapshot().mode !== 'memory') {
      try { if (next.length) env.storage().setItem(movesKey, JSON.stringify(next)); else env.storage().removeItem(movesKey); }
      catch (error) { throw new MoveError('not-stored', false, error); }
    }
    set(next);
  };
  const others = (move: Move) => notes.filter(m => m.kind === 'saved' || m.projectId !== move.projectId);
  const put = <M extends Move>(move: M) => { write([...others(move), move]); return move; };
  const drop = (move: Move) => { write(others(move)); env.keys.forget(move.projectId); };

  const signedIn = () => {
    const account = env.account();
    if (!account) throw new MoveError('signed-out');
    if (!env.isConnected()) throw new MoveError('offline');
    return account;
  };
  // A project must not come back into the tasks of somebody else.
  const refuseOthers = (unfinished: boolean) => {
    const account = env.account();
    if ([env.owner?.(), store.snapshot().data.sync?.account].some(owner => owner && owner !== account)) throw new MoveError('not-yours', unfinished);
  };
  const begin = async <K extends Move['kind']>(kind: K, projectId: string, create: (account: string) => Promise<Extract<Move, { kind: K }>>) => {
    const account = signedIn();
    refresh();
    const move = moves.find(m => m.projectId === projectId && m.kind === kind) as Extract<Move, { kind: K }> | undefined;
    if (move && move.account !== account) throw new MoveError('other-account');
    return move ?? put(await create(account));
  };

  async function runShare(start: PendingShare): Promise<OnlineCopy<P, T> | { onlineId: string }> {
    let move = start;
    const localCopy = () => { store.refresh(); return copyOf(store.snapshot().data, move.projectId); };
    for (let attempt = 0; attempt < 4; attempt++) {
      // An earlier request may have arrived, so that this one being refused does not mean there is nothing online.
      const uncertain = move.sent.length > 0 || !!move.replaces;
      const fail = (code: MoveProblem, reason: unknown) => {
        const finished = !uncertain && (isRefusal(code) || code === 'sync');
        if (finished) drop(move);
        return new MoveError(code, !finished, reason);
      };
      if (!localCopy()) {
        if (move.onlineId) env.moved?.(move.projectId, move.onlineId);
        drop(move);
        if (move.onlineId) return { onlineId: move.onlineId };
        throw new MoveError('gone');
      }
      try { await env.flush(); } catch (error) { throw fail('sync', error); }
      if (move.replaces) {
        let online: OnlineCopy<P, T> | null;
        try { online = await env.fetch(move.replaces); } catch (error) { throw fail(env.problemOf(error), error); }
        if (online && (online.project.memberCount || fingerprint(online) !== move.landed)) { drop(move); throw new MoveError('both'); }
        try { if (online) await env.remove(move.replaces); } catch (error) { throw fail(env.problemOf(error), error); }
        env.left(move.replaces);
        move = put({ ...move, replaces: undefined, landed: undefined });
      }
      const copy = localCopy();
      if (!copy) continue;
      move = put({ ...move, sent: [...new Set([...move.sent, fingerprint(copy)])] });
      let answer: OnlineCopy<P, T>;
      try { answer = await env.send(move.requestId, copy); }
      catch (error) {
        const code = env.problemOf(error);
        if (code === 'taken-back') { drop(move); throw new MoveError(code, false, error); }
        throw fail(code, error);
      }
      const landed = fingerprint(answer);
      move = put({ ...move, onlineId: answer.project.id });
      const { sent } = move;
      const untouchedOnline = sent.includes(landed) && !answer.project.memberCount;
      env.arrived(answer);
      let outcome: 'moved' | 'changed' | 'both';
      try {
        // Compares and removes in one write, so that no change here can slip in between.
        outcome = await store.change(board => {
          const now = copyOf(board, move.projectId);
          if (!now) return { board, result: 'moved' as const };
          const mark = fingerprint(now);
          const nothingNew = mark === landed || (!sent.includes(landed) && sent.length === 1 && mark === sent[0]);
          return nothingNew ? { board: deleteProject(board, move.projectId).board, result: 'moved' as const }
            : { board, result: untouchedOnline ? 'changed' as const : 'both' as const };
        });
      } catch (error) { throw new MoveError('not-saved', true, error); }
      if (outcome === 'moved') { env.moved?.(move.projectId, answer.project.id); drop(move); return answer; }
      // Changed on both sides. Keeping both loses nothing.
      if (outcome === 'both') { drop(move); throw new MoveError('both'); }
      // Changed here only: the online copy is out of date before anyone has seen it.
      move = put({ kind: 'share', projectId: move.projectId, account: move.account, keyId: move.keyId, requestId: newId(), sent: [], replaces: answer.project.id, landed });
    }
    throw new MoveError('editing', true);
  }

  async function runStop(start: PendingStop): Promise<OnlineCopy<P, T>> {
    refuseOthers(true);
    const uncertain = start.called;
    const move = put({ ...start, called: true });
    let answer: OnlineCopy<P, T>;
    try { answer = await env.stop(move.projectId); }
    catch (error) {
      const code = env.problemOf(error);
      const finished = code === 'gone' || code === 'taken-back' || code === 'locked' && !uncertain || (!uncertain && isRefusal(code));
      if (finished) drop(move);
      throw new MoveError(code, !finished, error);
    }
    const returned = returnedBoard(answer);
    try {
      // The project is written with all its tasks at once, so if it is here, all of it is.
      await store.change(board => board.projects.some(p => p.id === move.projectId) ? { board, result: undefined } : restore(board, returned));
    } catch (error) { env.left(move.projectId); throw new MoveError('not-saved', true, error); }
    env.left(move.projectId);
    // In one write, so that the project is never asked for again after the server was told.
    write([...others(move), { kind: 'saved', projectId: move.projectId, account: move.account }]);
    env.keys.forget(move.projectId);
    void confirmSaved();
    return answer;
  }

  // Tells the server which stopped projects are saved here. What does not arrive
  // stays written down for the next time.
  async function confirmSaved() {
    const account = env.account();
    if (!account || !env.isConnected()) return;
    refresh();
    try {
      for (const saved of notes.filter(m => m.kind === 'saved' && m.account === account)) {
        await env.forgetStopped(saved.projectId);
        await env.inTurn(async () => { refresh(); write(notes.filter(m => m.kind !== 'saved' || m.projectId !== saved.projectId)); });
      }
    } catch { /* Tried again on the next connection. */ }
  }

  return {
    pending: () => moves,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh,
    confirmSaved,
    // An interrupted move goes on with the key it was started with.
    share: (projectId: string) => env.inTurn(async () => {
      if (projectId === workspaceId) throw new MoveError('invalid');
      store.refresh();
      const { mode, data } = store.snapshot();
      if (mode === 'newer' || mode === 'unreadable') throw new MoveError('not-stored');
      if (!moves.some(m => m.projectId === projectId) && !copyOf(data, projectId)) throw new MoveError('gone');
      return runShare(await begin('share', projectId, async account => ({ kind: 'share', projectId, account, requestId: newId(), sent: [], keyId: await env.keys.create(projectId) })));
    }),
    // `known` is the project as last seen, to notice early that it would not fit.
    stop: (projectId: string, name: string, known?: OnlineCopy) => env.inTurn(async () => {
      store.refresh();
      const { mode, used, data } = store.snapshot();
      if (mode === 'memory') throw new MoveError('no-storage');
      if (mode !== 'stored') throw new MoveError('not-stored');
      signedIn();
      const isNew = !unfinished(read()).some(m => m.projectId === projectId);
      refuseOthers(!isNew);
      if (isNew && known && (used + sizeOf(JSON.stringify(returnedBoard(known))) + 1000 > storageLimit || data.projects.length >= 100)) throw new MoveError('no-room');
      if (isNew) env.keys.keep(projectId);
      return runStop(await begin('stop', projectId, async account => ({ kind: 'stop', projectId, account, name, called: false })));
    }),
    // Goes on with a move that was interrupted. Returns null if another tab has finished it.
    resume: (projectId: string) => env.inTurn(async () => {
      const account = signedIn();
      refresh();
      const move = moves.find(m => m.projectId === projectId && m.account === account);
      if (!move) return null;
      return move.kind === 'share' ? runShare(move) : runStop(move);
    }),
  };
}

export const isStoreFull = (error: unknown) => error instanceof MoveError && error.reason instanceof StoreError && error.reason.code === 'full';
