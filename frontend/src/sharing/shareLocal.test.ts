import { describe, expect, test } from 'bun:test';
import { Code, ConnectError } from '@connectrpc/connect';
import { ErrorInfo } from '../store/exhausted';
import { createMover, fingerprint, movedTo, MoveError, moveProblemOf, movesKey, type MoveProblem, type OnlineCopy } from './shareLocal';
import { newId } from '../store/edits';
import { createLocalStore } from '../store/local';
import { at, FakeStorage, fakeLocks } from '../store/testing';
import type { StoredProject } from '../domain/types';

type OnlineProject = StoredProject & { memberCount: number };
type Row = OnlineCopy<OnlineProject> & { requestId: string; gone?: 'deleted' | 'stopped' | 'forgotten' };

// Behaves like backend/moves.go.
class FakeServer {
  rows: Row[] = [];
  get live() { return this.rows.filter(r => !r.gone); }
  send(requestId: string, { project, tasks }: OnlineCopy) {
    const known = this.rows.find(r => r.requestId === requestId);
    if (known?.gone) throw new MoveError('taken-back');
    if (known) return structuredClone(known);
    const id = newId();
    const row: Row = { requestId, project: { ...project, id, memberCount: 0 }, tasks: tasks.map(t => ({ ...t, id: newId(), projectId: id, version: 1 })) };
    this.rows.push(row);
    return structuredClone(row);
  }
  remove(id: string) { const row = this.live.find(r => r.project.id === id); if (row) row.gone = 'deleted'; }
  stop(id: string) {
    const row = this.rows.find(r => r.project.id === id && (!r.gone || r.gone === 'stopped'));
    if (!row) throw new MoveError('gone');
    row.gone = 'stopped';
    return structuredClone(row);
  }
  forgetStopped(id: string) { const row = this.rows.find(r => r.project.id === id && r.gone === 'stopped'); if (row) row.gone = 'forgotten'; }
}

const lost = new MoveError('unreachable');
async function setup() {
  const storage = new FakeStorage(), server = new FakeServer(), locks = fakeLocks(), moveLocks = fakeLocks();
  let minute = 0, account = 'alice', owner = '', connected = true;
  const followed: [string, string][] = [], sentKeys: string[] = [];
  // Kept until a move is over, by project.
  const moving = new Map<string, string>(), known = new Set<string>();
  const hooks: Record<'flush' | 'beforeSend' | 'afterSend' | 'beforeStop' | 'afterStop' | 'beforeForget' | 'beforeRemove', () => unknown> = { flush: () => 0, beforeSend: () => 0, afterSend: () => 0, beforeStop: () => 0, afterStop: () => 0, beforeForget: () => 0, beforeRemove: () => 0 };
  // A new tab, or the same one after a reload.
  const open = () => {
    const store = createLocalStore({ storage: () => storage, locks, now: () => new Date(at(++minute)), settle: 0 });
    const mover = createMover<OnlineProject, OnlineCopy['tasks'][number]>({
      store, storage: () => storage, inTurn: job => moveLocks.request('moves', job as never) as never,
      account: () => account, owner: () => owner, isConnected: () => connected, problemOf: error => (error as MoveError).code ?? 'unknown',
      flush: async () => { await hooks.flush(); },
      keys: {
        create: async id => { moving.set(id, newId()); return `id of ${moving.get(id)}`; },
        keep: id => { if (!known.has(id)) throw new MoveError('locked'); moving.set(id, 'key'); },
        forget: id => { moving.delete(id); },
      },
      send: async (id, copy) => { await hooks.beforeSend(); expect(moving.has(copy.project.id)).toBe(true); sentKeys.push(moving.get(copy.project.id)!); const answer = server.send(id, copy); known.add(answer.project.id); await hooks.afterSend(); return answer; },
      fetch: async id => structuredClone(server.live.find(r => r.project.id === id) ?? null),
      remove: async id => { await hooks.beforeRemove(); server.remove(id); },
      stop: async id => { await hooks.beforeStop(); const answer = server.stop(id); await hooks.afterStop(); return answer; },
      forgetStopped: async id => { await hooks.beforeForget(); server.forgetStopped(id); },
      arrived: () => undefined, left: () => undefined, moved: (id, onlineId) => { followed.push([id, onlineId]); },
    });
    return { store, mover };
  };
  const tab = open();
  const project = await tab.store.createProject('Website');
  const task = await tab.store.createTask({ projectId: project.id, title: 'Draft', description: 'text', due: '2027-01-02', status: 'todo', subtasks: [{ id: 'one', title: 'Step', done: true }] });
  await tab.store.createTask({ projectId: 'workspace', title: 'Private', description: '', status: 'todo', subtasks: [] });
  return { ...tab, open, storage, server, hooks, followed, sentKeys, moving, known, project, task, setAccount: (id: string) => { account = id; }, setOwner: (id: string) => { owner = id; }, setConnected: (value: boolean) => { connected = value; } };
}
const fails = async (request: Promise<unknown>, code: MoveProblem, unfinished?: boolean) => {
  const error = await request.then(() => null, e => e);
  expect(error).toBeInstanceOf(MoveError);
  expect(error.code).toBe(code);
  if (unfinished !== undefined) expect(error.unfinished).toBe(unfinished);
};
// Confirmations are sent without anybody waiting for them.
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
const once = (run: () => unknown) => { let done = false; return () => { if (!done) { done = true; return run(); } return undefined; }; };
const titles = (s: Awaited<ReturnType<typeof setup>>['store']) => s.snapshot().data.tasks.map(t => t.title).sort();

describe('sharing', () => {
  test('moves the project and nothing else, in one write', async () => {
    const s = await setup();
    const revision = s.store.snapshot().data.revision;
    await s.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
    expect(s.server.live[0].tasks).toMatchObject([{ title: 'Draft', description: 'text', due: '2027-01-02', subtasks: [{ title: 'Step', done: true }] }]);
    expect(titles(s.store)).toEqual(['Private']);
    expect(s.store.snapshot().data.revision).toBe(revision + 1);
    expect(s.storage.getItem(movesKey)).toBeNull();
    expect(s.followed).toEqual([[s.project.id, s.server.live[0].project.id]]);
  });

  test('is written down before the request', async () => {
    const s = await setup();
    let during = '';
    s.hooks.beforeSend = () => { during = s.storage.getItem(movesKey) ?? ''; };
    await s.mover.share(s.project.id);
    expect(during).toContain('requestId');
  });

  test('a lost answer, then a retry or a reload, gives one online project', async () => {
    for (const again of ['share', 'resume'] as const) {
      const s = await setup();
      s.hooks.afterSend = once(() => { throw lost; });
      await fails(s.mover.share(s.project.id), 'unreachable', true);
      expect(titles(s.store)).toEqual(['Draft', 'Private']);
      const tab = s.open();
      await tab.mover[again](s.project.id);
      expect(s.server.live).toHaveLength(1);
      expect(titles(tab.store)).toEqual(['Private']);
      expect(tab.mover.pending()).toEqual([]);
    }
  });

  test('keeps the key it started with until it is over, and writes down only its ID', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable', true);
    const [key] = s.moving.values();
    expect(s.mover.pending()).toMatchObject([{ keyId: `id of ${key}` }]);
    expect(s.storage.getItem(movesKey)!.replace(`id of ${key}`, '')).not.toContain(key);
    // Edited, so that the online copy is replaced under a new request.
    await s.store.updateTask({ ...s.task, title: 'Edited later' });
    await s.open().mover.resume(s.project.id);
    expect(s.sentKeys.length).toBeGreaterThan(2);
    expect(new Set(s.sentKeys)).toEqual(new Set([key]));
    expect(s.moving.size).toBe(0);
  });

  test('a note from before shared projects were encrypted is ignored', async () => {
    const s = await setup();
    s.storage.setItem(movesKey, JSON.stringify([{ kind: 'share', projectId: s.project.id, account: 'alice', requestId: 'old', sent: [] }]));
    const tab = s.open();
    expect(tab.mover.pending()).toEqual([]);
    expect(titles(tab.store)).toEqual(['Draft', 'Private']);
    await tab.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
  });

  test('a note from when shared projects had a passcode goes on with its key', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable', true);
    const [{ keyId, ...note }] = JSON.parse(s.storage.getItem(movesKey)!);
    s.storage.setItem(movesKey, JSON.stringify([{ ...note, lock: { keyId, passcodeSalt: 'salt', sealedKey: 'sealed' } }]));
    const tab = s.open();
    expect(tab.mover.pending()).toEqual([{ ...note, keyId }]);
    await tab.mover.resume(s.project.id);
    expect(s.server.live).toHaveLength(1);
    expect(titles(tab.store)).toEqual(['Private']);
  });

  test('without the current encryption key nothing is shared, and nothing stays behind', async () => {
    const s = await setup();
    s.hooks.beforeSend = once(() => { throw new MoveError('key-needed'); });
    await fails(s.mover.share(s.project.id), 'key-needed', false);
    expect(titles(s.store)).toEqual(['Draft', 'Private']);
    expect([s.mover.pending().length, s.moving.size]).toEqual([0, 0]);
    await s.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
  });

  test('a request that never arrived is sent again', async () => {
    const s = await setup();
    s.hooks.beforeSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable', true);
    expect(s.server.live).toHaveLength(0);
    await s.open().mover.resume(s.project.id);
    expect(s.server.live).toHaveLength(1);
  });

  test('a removal that fails is finished later', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { const write = s.storage.setItem.bind(s.storage); s.storage.setItem = (key, value) => { if (key !== movesKey) throw new Error('disk error'); write(key, value); }; });
    await fails(s.mover.share(s.project.id), 'not-saved', true);
    delete (s.storage as Partial<FakeStorage>).setItem;
    const tab = s.open();
    expect(titles(tab.store)).toEqual(['Draft', 'Private']);
    await tab.mover.resume(s.project.id);
    expect(titles(tab.store)).toEqual(['Private']);
    expect(s.server.live).toHaveLength(1);
  });

  test('a crash after the removal only leaves the note to clear', async () => {
    const s = await setup();
    let note = '';
    s.hooks.afterSend = () => { note = s.storage.getItem(movesKey)!; };
    await s.mover.share(s.project.id);
    const [onlineId] = s.server.live.map(r => r.project.id);
    s.storage.setItem(movesKey, JSON.stringify([{ ...JSON.parse(note)[0], onlineId }]));
    s.followed.length = 0;
    const tab = s.open();
    expect(await tab.mover.resume(s.project.id)).toEqual({ onlineId });
    expect(s.followed).toEqual([[s.project.id, onlineId]]);
    expect(s.server.rows).toHaveLength(1);
    expect(s.storage.getItem(movesKey)).toBeNull();
  });

  test('an edit during the request ends up online, once', async () => {
    const s = await setup();
    const other = s.open();
    s.hooks.afterSend = once(() => other.store.updateTask({ ...s.task, title: 'Edited meanwhile' }));
    await s.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
    expect(s.server.live[0].tasks[0].title).toBe('Edited meanwhile');
    expect(titles(s.store)).toEqual(['Private']);
  });

  test('an edit after a lost answer ends up online, also if replacing the copy is interrupted', async () => {
    for (const step of ['beforeRemove', 'beforeSend', 'afterSend'] as const) {
      const s = await setup();
      s.hooks.afterSend = once(() => { throw lost; });
      await fails(s.mover.share(s.project.id), 'unreachable', true);
      const tab = s.open();
      await tab.store.updateTask({ ...s.task, title: 'Edited later' });
      let calls = 0;
      // The first request of the retry finds the outdated copy, the second replaces it.
      s.hooks[step] = () => { if (++calls === (step === 'beforeRemove' ? 1 : 2)) throw lost; };
      await fails(tab.mover.resume(s.project.id), 'unreachable', true);
      expect(titles(tab.store)).toContain('Edited later');
      await s.open().mover.resume(s.project.id);
      expect(s.server.live).toHaveLength(1);
      expect(s.server.live[0].tasks[0].title).toBe('Edited later');
    }
  });

  test('an outdated online copy that somebody changed or joined is kept', async () => {
    for (const change of ['edit', 'join'] as const) {
      const s = await setup();
      s.hooks.afterSend = once(() => { throw lost; });
      await fails(s.mover.share(s.project.id), 'unreachable', true);
      await s.store.updateTask({ ...s.task, title: 'Edited later' });
      s.hooks.beforeRemove = () => { throw lost; };
      await fails(s.mover.resume(s.project.id), 'unreachable', true);
      s.hooks.beforeRemove = () => 0;
      if (change === 'edit') s.server.live[0].tasks[0].title = 'Edited by a member'; else s.server.live[0].project.memberCount = 1;
      await fails(s.open().mover.resume(s.project.id), 'both', false);
      expect(s.server.live).toHaveLength(1);
      expect(titles(s.open().store)).toEqual(['Edited later', 'Private']);
      expect(s.open().mover.pending()).toEqual([]);
    }
  });

  test('two devices sharing the same project make two, and lose nothing', async () => {
    const s = await setup();
    const text = s.storage.getItem('soloboard-data')!;
    await s.mover.share(s.project.id);
    s.storage.setItem('soloboard-data', text);
    const second = s.open();
    await second.mover.share(s.project.id);
    expect(s.server.live.map(r => r.tasks[0].title)).toEqual(['Draft', 'Draft']);
    expect(titles(second.store)).toEqual(['Private']);
    expect(s.server.rows[0].requestId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  test('a project restored here after it was shared is shared as it is', async () => {
    for (const since of ['edited', 'deleted'] as const) {
      const s = await setup();
      const text = s.storage.getItem('soloboard-data')!;
      await s.mover.share(s.project.id);
      if (since === 'deleted') s.server.remove(s.server.live[0].project.id);
      else Object.assign(s.server.live[0].tasks[0], { title: 'Edited online', version: 2 });
      s.storage.setItem('soloboard-data', text);
      const tab = s.open();
      await tab.mover.share(s.project.id);
      expect(s.server.live.map(r => r.tasks[0].title)).toEqual(since === 'deleted' ? ['Draft'] : ['Edited online', 'Draft']);
      expect(titles(tab.store)).toEqual(['Private']);
    }
  });

  test('changes made only online are kept there', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable');
    s.server.live[0].tasks[0].title = 'Edited online';
    await s.mover.share(s.project.id);
    expect(s.server.live[0].tasks[0].title).toBe('Edited online');
    expect(titles(s.store)).toEqual(['Private']);
  });

  test('changes on both sides keep both', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable');
    s.server.live[0].tasks[0].title = 'Edited online';
    await s.store.updateTask({ ...s.task, title: 'Edited here' });
    await fails(s.mover.share(s.project.id), 'both', false);
    expect(s.server.live[0].tasks[0].title).toBe('Edited online');
    expect(titles(s.store)).toEqual(['Edited here', 'Private']);
    expect(s.mover.pending()).toEqual([]);
  });

  test('a refusal forgets the request, unless an earlier one may have arrived', async () => {
    const s = await setup();
    const refuse = once(() => { throw new MoveError('too-large'); });
    s.hooks.beforeSend = refuse;
    await fails(s.mover.share(s.project.id), 'too-large', false);
    expect(s.mover.pending()).toEqual([]);
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable', true);
    s.hooks.beforeSend = once(() => { throw new MoveError('busy'); });
    await fails(s.mover.share(s.project.id), 'busy', true);
    await s.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
  });

  test('a project that was taken back or deleted online stays here and can be shared again', async () => {
    const s = await setup();
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable');
    s.server.live[0].gone = 'deleted';
    await fails(s.mover.share(s.project.id), 'taken-back', false);
    expect(titles(s.store)).toEqual(['Draft', 'Private']);
    await s.mover.share(s.project.id);
    expect(s.server.live).toHaveLength(1);
  });

  test('sends synced changes first, and nothing if that fails', async () => {
    const s = await setup();
    s.hooks.flush = once(() => { throw new Error('offline'); });
    await fails(s.mover.share(s.project.id), 'sync', false);
    expect(s.server.rows).toHaveLength(0);
    // The flush can bring changes from another device, which have to go along.
    s.hooks.flush = once(() => s.store.updateTask({ ...s.task, title: 'From another device' }));
    await s.mover.share(s.project.id);
    expect(s.server.rows).toHaveLength(1);
    expect(s.server.live[0].tasks[0].title).toBe('From another device');
  });

  test('two tabs at once share it once', async () => {
    const s = await setup();
    const other = s.open();
    const results = await Promise.allSettled([s.mover.share(s.project.id), other.mover.share(s.project.id)]);
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(s.server.rows).toHaveLength(1);
  });

  test('never the Workspace, never offline, never with another account, never without a note', async () => {
    const s = await setup();
    await fails(s.mover.share('workspace'), 'invalid');
    s.setConnected(false);
    await fails(s.mover.share(s.project.id), 'offline');
    s.setConnected(true);
    s.storage.limit = [...s.storage.items].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 10;
    await fails(s.mover.share(s.project.id), 'not-stored');
    expect(s.server.rows).toHaveLength(0);
    s.storage.limit = Infinity;
    s.hooks.afterSend = once(() => { throw lost; });
    await fails(s.mover.share(s.project.id), 'unreachable');
    s.setAccount('bob');
    await fails(s.mover.share(s.project.id), 'other-account');
    expect(await s.mover.resume(s.project.id)).toBeNull();
    expect(s.server.rows).toHaveLength(1);
  });
});

describe('stopping', () => {
  const shared = async () => {
    const s = await setup();
    const answer = await s.mover.share(s.project.id) as OnlineCopy;
    return { ...s, online: answer.project };
  };

  test('brings the project back with everything in it', async () => {
    const s = await shared();
    await s.mover.stop(s.online.id, 'Website');
    expect(s.server.live).toHaveLength(0);
    const { data } = s.store.snapshot();
    expect(data.projects.find(p => p.id === s.online.id)?.name).toBe('Website');
    expect(data.tasks.find(t => t.title === 'Draft')).toMatchObject({ projectId: s.online.id, description: 'text', due: '2027-01-02', subtasks: [{ title: 'Step', done: true }] });
    expect(s.mover.pending()).toEqual([]);
  });

  test('without the key, the server is not asked', async () => {
    const s = await shared();
    s.known.clear();
    await fails(s.mover.stop(s.online.id, 'Website'), 'locked', false);
    expect(s.server.live).toHaveLength(1);
    expect(s.mover.pending()).toEqual([]);
  });

  test('a lost answer loses nothing, and repeating it adds nothing twice', async () => {
    const s = await shared();
    s.hooks.afterStop = once(() => { throw lost; });
    await fails(s.mover.stop(s.online.id, 'Website'), 'unreachable', true);
    const note = s.storage.getItem(movesKey)!;
    // As if the page had closed between saving it and clearing the note.
    s.hooks.beforeForget = once(() => { throw lost; });
    const tab = s.open();
    await tab.mover.resume(s.online.id);
    await settled();
    expect(titles(tab.store)).toEqual(['Draft', 'Private']);
    s.storage.setItem(movesKey, note);
    const next = s.open();
    await next.mover.resume(s.online.id);
    expect(titles(next.store)).toEqual(['Draft', 'Private']);
    await settled();
    expect(s.storage.getItem(movesKey)).toBeNull();
  });

  test('the server deletes its copy only after the project is saved here', async () => {
    const s = await shared();
    let saved = false, note: string | null = 'not asked';
    s.hooks.beforeForget = () => { saved = s.open().store.snapshot().data.projects.some(p => p.id === s.online.id); note = s.storage.getItem(movesKey); };
    await s.mover.stop(s.online.id, 'Website');
    expect(saved).toBe(true);
    expect(note).not.toContain('stop');
    await settled();
    expect(s.server.rows[0].gone).toBe('forgotten');
    expect(s.storage.getItem(movesKey)).toBeNull();
  });

  test('a lost confirmation is sent again later, also after sharing the project again', async () => {
    const s = await shared();
    s.hooks.beforeForget = once(() => { throw lost; });
    await s.mover.stop(s.online.id, 'Website');
    await settled();
    expect(titles(s.store)).toEqual(['Draft', 'Private']);
    // Not a move that is still to be finished.
    expect(s.mover.pending()).toEqual([]);
    expect(s.server.rows[0].gone).toBe('stopped');

    await s.mover.share(s.online.id);
    const tab = s.open();
    s.setAccount('bob');
    await tab.mover.confirmSaved();
    s.setAccount('alice');
    s.setConnected(false);
    await tab.mover.confirmSaved();
    expect(s.server.rows[0].gone).toBe('stopped');
    s.setConnected(true);
    await tab.mover.confirmSaved();
    expect(s.server.rows[0].gone).toBe('forgotten');
    expect(s.server.live).toHaveLength(1);
    expect(s.storage.getItem(movesKey)).toBeNull();
  });

  test('a full browser keeps the note until there is room', async () => {
    const s = await shared();
    s.hooks.beforeStop = once(() => { s.storage.limit = [...s.storage.items].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 20; });
    await fails(s.mover.stop(s.online.id, 'Website'), 'not-saved', true);
    expect(titles(s.store)).toEqual(['Private']);
    expect(s.mover.pending()).toHaveLength(1);
    expect(s.server.rows[0].gone).toBe('stopped');
    s.storage.limit = Infinity;
    await s.open().mover.resume(s.online.id);
    s.store.refresh();
    expect(titles(s.store)).toEqual(['Draft', 'Private']);
  });

  test('is not started if it cannot be written down, or the project is gone', async () => {
    const s = await shared();
    s.storage.limit = [...s.storage.items].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 10;
    await fails(s.mover.stop(s.online.id, 'Website'), 'not-stored');
    expect(s.server.live).toHaveLength(1);
    s.storage.limit = Infinity;
    s.server.live[0].gone = 'deleted';
    await fails(s.mover.stop(s.online.id, 'Website'), 'gone', false);
    expect(s.mover.pending()).toEqual([]);
  });

  test('a project that came back can be shared again', async () => {
    const s = await shared();
    await s.mover.stop(s.online.id, 'Website');
    await s.mover.share(s.online.id);
    expect(s.server.live).toHaveLength(1);
    expect(titles(s.store)).toEqual(['Private']);
  });
});

test('reads refusals', () => {
  const online = { connected: true, signedIn: true };
  expect(moveProblemOf(new ConnectError('gone', Code.FailedPrecondition), online)).toBe('taken-back');
  expect(moveProblemOf(new ConnectError('another key', Code.FailedPrecondition, undefined, [new ErrorInfo({ reason: 'WRONG_KEY', domain: 'soloboard' })]), online)).toBe('key-needed');
  expect(moveProblemOf(new ConnectError('HTTP 413', Code.Unknown), online)).toBe('too-large');
  expect(moveProblemOf(new ConnectError('grpc: received message larger than max', Code.ResourceExhausted), online)).toBe('too-large');
  expect(moveProblemOf(new ConnectError('too many requests', Code.ResourceExhausted, undefined, [new ErrorInfo({ reason: 'RATE_LIMITED', domain: 'soloboard' })]), online)).toBe('busy');
  expect(moveProblemOf(new TypeError('Failed to fetch'), online)).toBe('unreachable');
});

test('the fingerprint sees content and order, not ids', async () => {
  const s = await setup();
  const { data } = s.store.snapshot();
  const copy = { project: data.projects[1], tasks: data.tasks.filter(t => t.projectId === s.project.id) };
  expect(fingerprint({ project: { ...copy.project, id: 'x' }, tasks: copy.tasks.map(t => ({ ...t, id: 'y' })) })).toBe(fingerprint(copy));
  expect(fingerprint({ ...copy, tasks: copy.tasks.map(t => ({ ...t, status: 'done' as const })) })).not.toBe(fingerprint(copy));
});

test('a project does not come back into the tasks of another account', async () => {
  const s = await setup();
  await s.mover.share(s.project.id);
  const id = s.server.live[0].project.id;
  let calls = 0;
  s.hooks.beforeStop = () => { calls++; };
  s.setOwner('bob');
  await fails(s.mover.stop(id, 'Website'), 'not-yours', false);
  expect(s.mover.pending()).toEqual([]);
  // Also when it was interrupted before the tasks here became somebody else's.
  s.storage.setItem(movesKey, JSON.stringify([{ kind: 'stop', projectId: id, account: 'alice', name: 'Website', called: true }]));
  const tab = s.open();
  await fails(tab.mover.resume(id), 'not-yours', true);
  await fails(tab.mover.stop(id, 'Website'), 'not-yours', true);
  expect(calls).toBe(0);
  expect(tab.mover.pending()).toHaveLength(1);
  expect(titles(tab.store)).toEqual(['Private']);
  // Synced with another account.
  s.setOwner('');
  const { data } = tab.store.snapshot();
  s.storage.setItem('soloboard-data', JSON.stringify({ ...data, sync: { copyId: 'c', revision: 1, changed: {}, account: 'bob' } }));
  await fails(s.open().mover.resume(id), 'not-yours', true);
  expect(calls).toBe(0);
});

test('a project that left this browser is found online only if there is no doubt', () => {
  const online = (id: string, change = {}) => ({ id, name: 'Website', color: '#ABCDEF', columns: [], createdAt: '', updatedAt: '', location: 'online', owned: true, ...change });
  const was = { name: 'Website', color: '#abcdef' };
  expect(movedTo(was, [online('a'), online('b', { name: 'Other' }), online('c', { owned: false }), online('d', { location: 'local' })])?.id).toBe('a');
  expect(movedTo(was, [online('a'), online('b')])).toBeUndefined();
  expect(movedTo(was, [])).toBeUndefined();
});
