import { describe, expect, test } from 'bun:test';
import { buildBackup } from '../backup/backup';
import { createLocalStore, dataKey, type SyncState } from '../store/local';
import type { SyncNotices, SyncStatus } from './engine';
import { content, encode, World, type Device, type Fate, type Tab } from './testing';
import { TransportError, type RemoteNews, type TransportErrorCode } from './transport';

const second = 1000, minute = 60 * second;
const titles = (tab: Tab) => tab.store.snapshot().data.tasks.map(t => t.title);
const create = (tab: Tab, title: string) => tab.store.createTask({ projectId: 'workspace', title, description: '', status: 'todo', subtasks: [] });
const taskOf = (tab: Tab, title: string) => tab.store.snapshot().data.tasks.find(t => t.title === title)!;
const retitle = (tab: Tab, from: string, title: string) => { const t = taskOf(tab, from); return tab.store.updateTask({ id: t.id, title, description: t.description, due: t.due, status: t.status, version: t.version }); };
const syncOf = (tab: Tab) => tab.store.snapshot().data.sync as SyncState;

// Runs the clock until a promise is done.
async function finish<T>(world: World, promise: Promise<T>): Promise<T> {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 2000 && !done; i++) await world.clock.advance(100);
  if (!done) throw new Error('It never finished.');
  return promise;
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'no error', error => (error as { code?: string }).code ?? String(error));
const fails = (code: TransportErrorCode, message = ''): Fate => ({ there: 50, back: 50, error: new TransportError(code, message) });
const works: Fate = { there: 50, back: 50 };

// Counts what a tab downloads from now on.
const count = (tab: Tab) => {
  const { server } = tab.device.world, get = server.get.bind(server);
  let downloads = 0;
  server.get = request => { const copy = get(request); if (copy.state === 'current' && server.asking === tab) downloads++; return copy; };
  return () => downloads;
};

// A first device whose task is the synced copy, and optionally others with the same.
async function synced(world: World, count = 1) {
  const tabs: Tab[] = [];
  for (let i = 0; i < count; i++) {
    const tab = world.device().open();
    tab.engine.start();
    if (i === 0) await create(tab, 'First');
    await finish(world, tab.engine.enable(i === 0 ? 'create' : 'download'));
    tabs.push(tab);
  }
  return tabs;
}

describe('turning sync on', () => {
  test('creates a copy, which an empty browser then downloads', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    expect(titles(b)).toEqual(['First']);
    expect(content(b.device.data())).toBe(content(a.device.data()));
    expect([a.engine.status().phase, a.engine.status().waiting]).toEqual(['idle', false]);
    expect(world.server.puts).toBe(1);
  });
  test('says what the account has online', async () => {
    const world = new World(), tab = world.device().open();
    tab.engine.start();
    expect(await finish(world, tab.engine.inspect())).toEqual({ exists: false });
    await create(tab, 'First');
    await finish(world, tab.engine.enable('create'));
    const info = await finish(world, tab.engine.inspect());
    expect(info).toEqual({ exists: true, projects: 1, tasks: 1, notes: 0, updatedAt: world.server.copy!.updatedAt });
  });
  test('refuses what does not fit the situation', async () => {
    const world = new World(), [a] = await synced(world), b = world.device().open();
    b.engine.start();
    await create(b, 'Mine');
    expect(await codeOf(finish(world, b.engine.enable('create')))).toBe('exists');
    expect(await codeOf(finish(world, b.engine.enable('download')))).toBe('not-empty');
    expect(await codeOf(finish(world, a.engine.enable('combine')))).toBe('already-on');
    world.server.delete();
    expect(await codeOf(finish(world, b.engine.enable('combine')))).toBe('missing');
    expect(titles(b)).toEqual(['Mine']);
    expect(b.engine.status().phase).toBe('off');
  });
  test('combine keeps both sides, everywhere', async () => {
    const world = new World(), [a] = await synced(world), b = world.device().open();
    b.engine.start();
    await create(b, 'Mine');
    await finish(world, b.engine.enable('combine'));
    await world.clock.advance(25 * second);
    expect(titles(a).sort()).toEqual(['First', 'Mine']);
    expect(content(a.device.data())).toBe(content(b.device.data()));
  });
  test('synced only replaces what is here, and sends nothing', async () => {
    const world = new World();
    await synced(world);
    const b = world.device().open();
    b.engine.start();
    await create(b, 'Mine');
    await finish(world, b.engine.enable('synced-only'));
    await world.clock.advance(minute);
    expect(titles(b)).toEqual(['First']);
    expect(world.server.puts).toBe(1);
  });
  test('a lost answer: trying again recognises the copy, with changes made since', async () => {
    const world = new World(), a = world.device().open();
    a.engine.start();
    await create(a, 'First');
    await create(a, 'Second');
    world.fate = kind => kind === 'put' ? { ...works, lost: 'answer' } : works;
    expect(await codeOf(finish(world, a.engine.enable('create')))).toBe('offline');
    world.fate = () => works;
    await a.store.deleteTask(taskOf(a, 'Second').id);
    await finish(world, a.engine.enable('create'));
    expect(titles(a)).toEqual(['First']);
    expect(world.server.board().tasks.map(t => t.title)).toEqual(['First']);
  });
  test('changes made meanwhile are not lost', async () => {
    const world = new World(), a = world.device().open();
    a.engine.start();
    await create(a, 'First');
    const enabling = a.engine.enable('create');
    await world.clock.advance(120);
    await create(a, 'Second');
    await finish(world, enabling);
    expect(world.server.board().tasks.map(t => t.title)).toEqual(['First', 'Second']);
  });
});

describe('when it runs', () => {
  test('sends a single change soon, and two seconds after the last one when more follow', async () => {
    const world = new World(), [a] = await synced(world);
    await world.clock.advance(10 * second);
    await create(a, 'Second');
    await world.clock.advance(500);
    expect([world.server.puts, a.engine.status().waiting]).toEqual([2, false]);
    // Within two seconds of each other, the first one just after the last upload.
    await create(a, 'Third');
    await world.clock.advance(1500);
    await create(a, 'Fourth');
    await world.clock.advance(1900);
    expect([world.server.puts, a.engine.status().waiting]).toEqual([2, true]);
    await world.clock.advance(400);
    expect([world.server.puts, a.engine.status().waiting]).toEqual([3, false]);
    expect(a.engine.status().waitingSince).toBeUndefined();
    // More changes before the first one is sent.
    await world.clock.advance(10 * second);
    await create(a, 'Fifth');
    await world.clock.advance(300);
    await create(a, 'Sixth');
    await world.clock.advance(1900);
    expect(world.server.puts).toBe(3);
    await world.clock.advance(400);
    expect(world.server.puts).toBe(4);
    expect(world.server.board().tasks.length).toBe(6);
  });
  for (const every of [300, 1_000, 1_900, 2_100, 3_000, 4_900]) test(`a change every ${every} ms, from two tabs, costs at most one upload more than waiting for two quiet seconds`, async () => {
    const world = new World(), [a] = await synced(world), b = a.device.open();
    b.engine.start();
    await world.clock.advance(10 * second);
    const { puts } = world.server;
    for (let i = 0; i < 40; i++) { await create(i % 3 ? a : b, `t${i}`); await world.clock.advance(every); }
    await world.clock.advance(3 * second);
    // The check every 20 seconds sends what is there too.
    expect(world.server.puts - puts).toBeLessThanOrEqual(1 + (every > 2_000 ? 40 : 1 + Math.floor(40 * every / (20 * second))));
    expect(world.server.board().tasks.length).toBe(41);
  });
  test('a clock that was set back does not hold up changes', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    await world.clock.advance(second);
    (a.device as { skew: number }).skew = -60 * minute;
    await create(a, 'Third');
    await world.clock.advance(3 * second);
    expect(world.server.board().tasks.length).toBe(3);
  });
  for (const canWait of [true, false]) test(`checks every 20 seconds while visible, and on return, with a server that can${canWait ? '' : 'not'} wait`, async () => {
    const world = new World();
    world.server.canWait = canWait;
    const [a] = await synced(world);
    await world.clock.advance(minute);
    const gets = world.server.gets;
    await world.clock.advance(minute);
    expect(world.server.gets - gets).toBe(3);
    a.setVisible(false);
    await world.clock.advance(5 * minute);
    expect(world.server.gets - gets).toBe(3);
    a.setVisible(true);
    a.signal('focus');
    await world.clock.advance(second);
    expect(world.server.gets - gets).toBe(4);
  });
  test('checks at the start and sends what waited through a reload', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    a.device.setOnline(false);
    await create(a, 'Offline');
    await world.clock.advance(minute);
    expect(a.engine.status().phase).toBe('offline');
    expect(a.engine.status().waiting).toBe(true);
    a.kill();
    const again = a.device.open();
    again.engine.start();
    await world.clock.advance(second);
    a.device.setOnline(true);
    await world.clock.advance(second);
    expect(again.engine.status().waiting).toBe(false);
    await world.clock.advance(20 * second);
    expect(titles(b)).toEqual(['First', 'Offline']);
  });
  test('sends at once when hidden', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    a.setVisible(false);
    await world.clock.advance(300);
    expect(world.server.puts).toBe(2);
  });
  test('does nothing after stop, even with a request under way', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.server.canWait = false;
    await world.clock.advance(18 * second);
    await create(b, 'Second');
    await world.clock.advance(second);
    a.signal('online');
    await world.clock.advance(20);
    a.engine.stop();
    const { gets } = world.server;
    await world.clock.advance(5 * minute);
    expect(titles(a)).toEqual(['First']);
    b.engine.stop();
    expect(world.server.gets > gets).toBe(true);
    a.engine.start();
    await world.clock.advance(second);
    expect(titles(a)).toEqual(['First', 'Second']);
  });
});

describe('waiting for other devices', () => {
  test('a change appears at once, and costs one download', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await world.clock.advance(minute);
    const { waits } = world.server;
    await world.clock.advance(minute);
    expect(world.server.waits - waits).toBeLessThanOrEqual(8);
    const downloads = count(b);
    for (const title of ['Second', 'Third']) {
      await create(a, title);
      await world.clock.advance(2 * second + 500);
      expect(titles(b)).toContain(title);
      await world.clock.advance(3 * second);
    }
    expect(downloads()).toBe(2);
    expect(count(a)()).toBe(0);
  });
  test('a hidden tab does not wait, and another visible one takes over', async () => {
    const world = new World(), [a, other] = await synced(world, 2), b = a.device.open();
    b.engine.start();
    await world.clock.advance(minute);
    const { waits } = world.server;
    await world.clock.advance(minute);
    expect(world.server.waits - waits).toBeLessThanOrEqual(8);
    for (const leave of [() => a.setVisible(false), () => { a.setVisible(true); b.setVisible(false); }, () => b.kill()]) {
      leave();
      await world.clock.advance(100);
      const title = `t${world.server.puts}`;
      await create(other, title);
      await world.clock.advance(3 * second);
      expect(titles(a)).toContain(title);
    }
    a.setVisible(false);
    other.setVisible(false);
    const then = world.server.waits;
    await world.clock.advance(10 * minute);
    expect(world.server.waits).toBe(then);
  });
  test('stops with sync, and when it is turned off', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    a.engine.stop();
    await b.engine.disable();
    await world.clock.advance(20 * second);
    const { waits } = world.server;
    await world.clock.advance(5 * minute);
    expect(world.server.waits).toBe(waits);
    a.engine.start();
    await world.clock.advance(second);
    expect(world.server.waits).toBe(waits + 1);
  });
  test('a dead connection is noticed, and the changes arrive by polling', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.fate = kind => kind === 'wait' ? { ...works, lost: 'answer' } : works;
    b.signal('online');
    await create(a, 'Second');
    await world.clock.advance(21 * second);
    expect(titles(b)).toContain('Second');
    world.fate = () => works;
    await world.clock.advance(20 * second);
    await create(a, 'Third');
    await world.clock.advance(3 * second);
    expect(titles(b)).toContain('Third');
  });
  test('a new connection does not wait for the old one', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.fate = kind => kind === 'wait' ? { ...works, lost: 'answer' } : works;
    await world.clock.advance(20 * second);
    b.device.setOnline(false);
    await create(a, 'Second');
    await world.clock.advance(second);
    world.fate = () => works;
    b.device.setOnline(true);
    await world.clock.advance(second);
    await create(a, 'Third');
    await world.clock.advance(3 * second);
    expect(titles(b)).toEqual(['First', 'Second', 'Third']);
  });
  test('browsers do not all come back at the same moment', async () => {
    const world = new World(), tabs = await synced(world, 12);
    await world.clock.advance(minute);
    world.fate = kind => kind === 'wait' ? fails('offline') : works;
    world.server.announce();
    // Their next wait fails, as if the server had just restarted.
    await world.clock.advance(200);
    const back = new Set<Tab>(), times: number[] = [];
    world.fate = (kind, tab) => { if (kind === 'wait' && !back.has(tab)) { back.add(tab); times.push(world.clock.time); } return works; };
    await world.clock.advance(8 * second);
    expect(back.size).toBe(tabs.length);
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(2 * second);
    tabs.forEach(tab => expect(tab.engine.status().phase).toBe('idle'));
  });
  test('ends after three failures in a row, until the tab is shown again or the server is back', async () => {
    const world = new World(), [a] = await synced(world);
    let broken = true;
    world.fate = kind => broken && kind === 'wait' ? fails('offline') : works;
    a.signal('online');
    await world.clock.advance(minute);
    const { waits } = world.server;
    let tried = 0;
    world.fate = kind => { if (kind === 'wait') tried++; return broken && kind === 'wait' ? fails('offline') : works; };
    await world.clock.advance(60 * minute);
    a.signal('focus');
    await world.clock.advance(minute);
    expect(tried).toBe(0);
    a.setVisible(false);
    a.setVisible(true);
    await world.clock.advance(10 * minute);
    expect(tried).toBe(1);
    expect(world.server.waits).toBe(waits);
    // The whole server is away for a while.
    world.fate = () => fails('offline');
    await world.clock.advance(minute);
    broken = false;
    world.fate = () => works;
    await world.clock.advance(3 * minute);
    expect(world.server.waits).toBeGreaterThan(waits + 3);
  });
  test('answers that come at once do not become a storm', async () => {
    const lies: ((asked: { copyId: string; knownRevision: number }) => RemoteNews)[] = [
      ({ copyId, knownRevision }) => ({ state: 'current', copyId, revision: knownRevision + 1 }),
      () => ({ state: 'unchanged', keyId: 'key-1' }), () => ({ state: 'none' }),
      () => ({ state: 'unchanged', keyId: 'unknown' }), ({ copyId }) => ({ state: 'current', copyId, revision: NaN }),
    ];
    for (const lie of lies) {
      const world = new World(), [a] = await synced(world);
      await world.clock.advance(minute);
      let waits = 0;
      world.server.wait = (request, answer) => { waits++; answer(lie(request)); };
      const { gets } = world.server;
      world.server.announce();
      await world.clock.advance(10 * minute);
      expect(waits).toBe(3);
      expect(world.server.gets - gets).toBeLessThanOrEqual(33);
      expect([a.engine.status().phase, titles(a)]).toEqual(['idle', ['First']]);
    }
  });
  test('two visible tabs that edit in turn do not take each other for a failure', async () => {
    const world = new World(), [a, other] = await synced(world, 2), b = a.device.open();
    b.engine.start();
    await world.clock.advance(10 * second);
    for (let i = 0; i < 10; i++) { await create(i % 2 ? a : b, `t${i}`); await world.clock.advance(5 * second); }
    await create(other, 'Elsewhere');
    await world.clock.advance(3 * second);
    expect([titles(a).includes('Elsewhere'), titles(b).includes('Elsewhere')]).toEqual([true, true]);
  });
  test('steady changes elsewhere bring a large copy hardly more often than polling does', async () => {
    const run = async (canWait: boolean, size: number) => {
      const world = new World();
      world.server.canWait = canWait;
      const [a, b] = await synced(world, 2);
      const text = Array.from({ length: size }, () => String.fromCharCode(97 + Math.floor(world.random() * 26))).join('');
      for (let i = 0; i < 20; i++) await a.store.createTask({ projectId: 'workspace', title: `t${i}`, description: text, status: 'todo', subtasks: [] });
      await world.clock.advance(minute);
      const downloads = count(b);
      await create(a, 'one');
      await world.clock.advance(3 * second);
      expect(titles(b).includes('one')).toBe(canWait);
      for (let i = 0; i < 100; i++) { await create(a, `u${i}`); await world.clock.advance(3 * second); }
      await world.clock.advance(20 * second);
      expect(titles(b)).toEqual(titles(a));
      return downloads();
    };
    // More than 160 KB, for which waiting rests as long as polling does.
    expect(await run(true, 9000)).toBeLessThanOrEqual(await run(false, 9000) + 2);
    expect(await run(true, 10)).toBeGreaterThan(90);
  });
  test('a deleted copy and a new key are noticed at once', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await world.clock.advance(5 * second);
    world.server.copy = { ...world.server.copy!, keyId: 'key-2' };
    b.device.olderKeyIds = ['key-2'];
    world.server.announce();
    await world.clock.advance(second);
    expect([a.engine.status().paused?.reason, b.engine.status().phase]).toEqual(['key-needed', 'idle']);
    world.server.delete();
    await world.clock.advance(second);
    expect([b.engine.status().phase, b.engine.status().ended]).toEqual(['off', true]);
    expect(titles(b)).toEqual(['First']);
  });
});

describe('exchanging', () => {
  test('two devices with offline changes end up the same', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    a.device.setOnline(false); b.device.setOnline(false);
    await create(a, 'From a'); await create(b, 'From b');
    await world.clock.advance(minute);
    a.device.setOnline(true); b.device.setOnline(true);
    await world.clock.advance(minute);
    expect(titles(a).sort()).toEqual(['First', 'From a', 'From b']);
    expect(content(a.device.data())).toBe(content(b.device.data()));
  });
  test('offers the other version of a field both changed', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    a.device.setOnline(false); b.device.setOnline(false);
    await retitle(a, 'First', 'Early');
    await world.clock.advance(second);
    await retitle(b, 'First', 'Late');
    a.device.setOnline(true);
    await world.clock.advance(5 * second);
    b.device.setOnline(true);
    await world.clock.advance(30 * second);
    expect([titles(a), titles(b)]).toEqual([['Late'], ['Late']]);
    const [clash] = b.engine.status().clashes;
    expect([clash.field, clash.chosen, clash.other]).toEqual(['title', 'Late', 'Early']);
    await b.engine.useOther(clash);
    await world.clock.advance(30 * second);
    expect(titles(a)).toEqual(['Early']);
    expect(b.engine.status().clashes).toEqual([]);
  });
  test('a change during an upload is still to be sent', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    await world.clock.advance(2 * second + 60);
    expect(world.server.puts).toBe(2);
    await retitle(a, 'Second', 'Changed');
    await world.clock.advance(100);
    expect(a.engine.status().waiting).toBe(true);
    expect(Object.values(syncOf(a).changed).map(item => item && 'title' in item && item.title)).toEqual(['Second']);
    await world.clock.advance(5 * second);
    expect(world.server.board().tasks.map(t => t.title)).toEqual(['First', 'Changed']);
  });
  test('a lost answer neither duplicates nor brings back anything', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    let lose = true;
    world.fate = (kind, tab) => kind === 'put' && tab === a && lose ? { ...works, lost: 'answer' } : works;
    await create(a, 'Short-lived');
    await world.clock.advance(3 * second);
    expect(world.server.board().tasks.length).toBe(2);
    await a.store.deleteTask(taskOf(a, 'Short-lived').id);
    lose = false;
    await world.clock.advance(3 * minute);
    expect([titles(a), titles(b)]).toEqual([['First'], ['First']]);
    expect(a.engine.status().phase).toBe('idle');
    expect(syncOf(a).sending).toBeUndefined();
    expect(a.engine.status().clashes).toEqual([]);
  });
  test('undoing an import still works after it was sent', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    const { revision } = a.device.data();
    await world.clock.advance(5 * second);
    expect(a.engine.status().waiting).toBe(false);
    expect(a.device.data().revision).toBe(revision);
  });
  test('a server that went back to an older state loses nothing', async () => {
    const world = new World(), [a] = await synced(world), old = world.server.copy!;
    await create(a, 'Second');
    await world.clock.advance(3 * second);
    await create(a, 'Third');
    await world.clock.advance(3 * second);
    world.server.copy = old;
    await world.clock.advance(30 * second);
    expect(world.server.board().tasks.length).toBe(3);
    expect(titles(a).length).toBe(3);
  });
});

describe('tasks that were damaged', () => {
  // The tab has to be opened again to notice.
  async function damaged(world: World) {
    const [a, b] = await synced(world, 2), { device } = a;
    await create(b, 'Second');
    await world.clock.advance(minute);
    a.kill();
    device.storage.setItem(dataKey, '{"schemaVersion":');
    const tab = device.open();
    tab.engine.start();
    await world.clock.advance(second);
    expect(tab.store.snapshot().mode).toBe('unreadable');
    return { tab, b };
  }
  const board = (tab: Tab) => content(tab.store.snapshot().data);

  test('are replaced by the synced copy, and sync goes on', async () => {
    const world = new World(), { tab, b } = await damaged(world);
    const found = await finish(world, tab.engine.inspect());
    expect(found).toMatchObject({ exists: true, tasks: 2 });
    await finish(world, tab.engine.recover());
    expect(board(tab)).toBe(board(b));
    expect(tab.engine.status()).toMatchObject({ phase: 'idle', waiting: false });
    await create(tab, 'Third');
    await world.clock.advance(minute);
    expect(titles(b).length).toBe(3);
  });
  test('stay as they are if there is no copy, or it does not arrive', async () => {
    const world = new World(), { tab } = await damaged(world), { copy } = world.server;
    world.server.copy = null;
    expect(await codeOf(finish(world, tab.engine.recover()))).toBe('missing');
    world.server.copy = copy;
    tab.device.setOnline(false);
    expect(await codeOf(finish(world, tab.engine.recover()))).toBe('offline');
    expect(tab.store.raw()).toBe('{"schemaVersion":');
    expect(tab.store.snapshot().mode).toBe('unreadable');
  });
  test('can be replaced by a backup that then replaces the copy on every device', async () => {
    const world = new World(), { tab, b } = await damaged(world), { data } = b.store.snapshot();
    await tab.store.recover({ projects: data.projects, notes: [], tasks: [{ ...data.tasks[0], id: 'from-the-backup', title: 'From the backup' }] });
    await finish(world, tab.engine.enable('browser-only'));
    await world.clock.advance(minute);
    expect(titles(tab)).toEqual(['From the backup']);
    expect(board(b)).toBe(board(tab));
    expect(content(world.server.board())).toBe(board(tab));
  });
});

describe('ending', () => {
  test('deleting the copy turns sync off everywhere and keeps the tasks', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await finish(world, a.engine.deleteCopy());
    await world.clock.advance(30 * second);
    expect(world.server.copy).toBeNull();
    expect([titles(a), titles(b)]).toEqual([['First'], ['First']]);
    expect([a.engine.status().phase, b.engine.status().phase]).toEqual(['off', 'off']);
    expect([a.engine.status().ended, b.engine.status().ended]).toEqual([false, true]);
    b.engine.dismissEnded();
    expect(b.engine.status().ended).toBe(false);
    await create(b, 'Later');
    await world.clock.advance(minute);
    expect(world.server.copy).toBeNull();
  });
  test('a copy that was deleted and created again is not touched', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    b.device.setOnline(false);
    await finish(world, a.engine.deleteCopy());
    await finish(world, a.engine.enable('create'));
    const { copy } = world.server;
    await create(b, 'Offline');
    // Sends before it looks.
    b.setVisible(false);
    b.device.setOnline(true);
    await world.clock.advance(minute);
    expect(world.server.copy).toBe(copy);
    expect(b.engine.status().phase).toBe('off');
    expect(b.engine.status().ended).toBe(true);
    expect(titles(b)).toEqual(['First', 'Offline']);
  });
  test('turning it off here leaves the copy and the others alone', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await a.engine.disable();
    await create(a, 'Only here');
    await world.clock.advance(minute);
    expect(a.engine.status().phase).toBe('off');
    expect([titles(b), world.server.puts]).toEqual([['First'], 1]);
  });
  test('turning it off during a request stays off', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    await world.clock.advance(2 * second + 20);
    await a.engine.disable();
    await world.clock.advance(minute);
    expect(a.device.data().sync).toBeUndefined();
    expect(titles(a)).toEqual(['First', 'Second']);
  });
});

describe('when the data moved on during a request', () => {
  test('a download that was overtaken is not applied', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.server.canWait = false;
    await world.clock.advance(18 * second);
    await create(b, 'Second');
    await world.clock.advance(second);
    world.packTime = () => 1000;
    a.signal('online');
    await world.clock.advance(500);
    await a.engine.disable();
    await world.clock.advance(5 * second);
    expect(titles(a)).toEqual(['First']);
    expect(a.engine.status().phase).toBe('off');
  });
  // Two tabs without locks, of which the first gets slow answers.
  const racing = async (slow: 'get' | 'put') => {
    const world = new World(), device = world.device(), a = device.open({ locks: undefined }), b = device.open({ locks: undefined }), far = world.device().open();
    [a, b, far].forEach(tab => tab.engine.start());
    await create(a, 'First');
    await finish(world, a.engine.enable('create'));
    await finish(world, far.engine.enable('download'));
    world.fate = (kind, tab) => kind === slow && tab === a ? { there: 20, back: 5 * second } : works;
    // The revision here must never go down again.
    const watch = async () => {
      let highest = 0;
      for (let i = 0; i < 100; i++) {
        await world.clock.advance(100);
        const { revision } = device.data().sync!;
        expect(revision < highest).toBe(false);
        highest = revision;
      }
      expect(content(device.data())).toBe(content(world.server.board()));
    };
    return { world, a, b, far, watch };
  };
  test('an older download does not replace a newer one', async () => {
    const { world, a, b, far, watch } = await racing('get');
    await create(far, 'Second');
    await finish(world, far.engine.flush());
    const late = a.engine.syncNow();
    await world.clock.advance(100);
    await far.store.deleteTask(taskOf(far, 'Second').id);
    await finish(world, far.engine.flush());
    await finish(world, b.engine.syncNow());
    await watch();
    await late;
    expect(titles(b)).toEqual(['First']);
  });
  test('an answer to an earlier upload does not undo a later exchange', async () => {
    const { world, a, b, far, watch } = await racing('put');
    await create(a, 'Second');
    const late = a.engine.flush();
    await world.clock.advance(100);
    await finish(world, b.engine.syncNow());
    await finish(world, far.engine.syncNow());
    await far.store.deleteTask(taskOf(far, 'Second').id);
    await finish(world, far.engine.flush());
    await finish(world, b.engine.syncNow());
    expect(titles(b)).toEqual(['First']);
    await watch();
    await late;
    expect(titles(b)).toEqual(['First']);
  });
});

describe('failures', () => {
  test('waits longer each time, up to five minutes', async () => {
    const world = new World(), [a] = await synced(world);
    a.setVisible(false);
    const times: number[] = [];
    world.fate = () => { times.push(world.clock.time); return fails('limited', 'too many requests'); };
    await create(a, 'Second');
    await world.clock.advance(40 * minute);
    expect(a.engine.status().phase).toBe('retrying');
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps[0]).toBeLessThanOrEqual(7 * second);
    expect(gaps[0]).toBeGreaterThan(3 * second);
    expect(gaps[4]).toBeGreaterThan(55 * second);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(6.5 * minute);
    expect(times.length).toBeLessThanOrEqual(20);
    world.fate = () => works;
    await world.clock.advance(7 * minute);
    expect([a.engine.status().phase, a.engine.status().waiting]).toEqual(['idle', false]);
  });
  test('polling does not get around the waiting', async () => {
    const world = new World(), [a] = await synced(world);
    let requests = 0;
    world.fate = () => { requests++; return fails('limited'); };
    await world.clock.advance(30 * minute);
    expect(requests).toBeLessThanOrEqual(16);
    expect(a.engine.status().phase).toBe('retrying');
  });
  test('a server that never answers counts as offline', async () => {
    const world = new World(), [a] = await synced(world);
    world.fate = () => ({ ...works, lost: 'request' });
    await create(a, 'Second');
    await world.clock.advance(70 * second);
    expect(a.engine.status().phase).toBe('retrying');
    world.fate = () => works;
    await world.clock.advance(minute);
    expect(a.engine.status().waiting).toBe(false);
  });
  for (const [code, reason] of [['tooLarge', 'too-large'], ['refused', 'refused'], ['unauthenticated', 'signed-out']] as const) {
    test(`pauses for ${reason}, and goes on once it works`, async () => {
      const world = new World(), [a] = await synced(world);
      world.fate = kind => kind === 'put' ? fails(code, 'Because.') : works;
      await create(a, 'Second');
      await world.clock.advance(5 * second);
      expect(a.engine.status().phase).toBe('paused');
      expect(a.engine.status().paused).toEqual({ reason, message: 'Because.' });
      expect(titles(a)).toEqual(['First', 'Second']);
      const { gets } = world.server;
      await world.clock.advance(20 * minute);
      expect(world.server.gets - gets).toBeLessThanOrEqual(5);
      world.fate = () => works;
      await world.clock.advance(6 * minute);
      expect([a.engine.status().phase, a.engine.status().waiting]).toEqual(['idle', false]);
    });
  }
  const damaged: [string, string, string][] = [
    ['newer', 'a newer app version', JSON.stringify({ schemaVersion: 99 })],
    ['invalid', 'something that is not JSON', '{'],
    ['invalid', 'an invalid document', JSON.stringify({ ...buildBackup({ projects: [], tasks: [], notes: [] }), data: { projects: [], tasks: [{ id: 'x' }], notes: [] } })],
  ];
  for (const [reason, what, text] of damaged) {
    test(`pauses for ${what}, and sends nothing over it`, async () => {
      const world = new World(), [a] = await synced(world);
      const good = world.server.copy!;
      world.server.copy = { ...good, revision: 5, document: encode(text) };
      await create(a, 'Second');
      await world.clock.advance(10 * minute);
      expect(a.engine.status().paused?.reason).toBe(reason);
      expect(titles(a)).toEqual(['First', 'Second']);
      expect(world.server.copy.revision).toBe(5);
      world.server.copy = { ...good, revision: 6 };
      await world.clock.advance(6 * minute);
      expect(world.server.board().tasks.length).toBe(2);
    });
  }
  test('pauses if the copy does not fit in this browser, which keeps working', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    b.device.storage.limit = 5000;
    await a.store.createTask({ projectId: 'workspace', title: 'Big', description: 'x'.repeat(8000), status: 'todo', subtasks: [] });
    await world.clock.advance(30 * second);
    expect(b.engine.status().paused?.reason).toBe('does-not-fit');
    expect(b.store.snapshot().failure).toBeNull();
    await create(b, 'Small');
    expect(titles(b)).toEqual(['First', 'Small']);
    b.device.storage.limit = Infinity;
    await world.clock.advance(6 * minute);
    expect(titles(b)).toEqual(['First', 'Big', 'Small']);
    expect(content(a.device.data())).toBe(content(b.device.data()));
  });
  test('pauses if both sides together exceed a limit, until there is room', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    b.device.setOnline(false);
    const fill = (tab: Tab, count: number) => Promise.all(Array.from({ length: count }, (_, i) => create(tab, `${tab === a ? 'a' : 'b'}${i}`)));
    await fill(a, 600); await fill(b, 600);
    await world.clock.advance(3 * second);
    b.device.setOnline(true);
    await world.clock.advance(3 * second);
    expect(b.engine.status().paused?.reason).toBe('limit');
    expect(titles(b).length).toBe(601);
    expect(world.server.board().tasks.length).toBe(601);
    await b.store.change(board => ({ board: { ...board, tasks: board.tasks.filter(t => !/^b[1-4]/.test(t.title)) }, result: undefined }));
    await world.clock.advance(minute);
    expect(b.engine.status().phase).toBe('idle');
    expect(content(a.device.data())).toBe(content(b.device.data()));
  });
  test('pauses if the synced copy has another key, and sends nothing over it', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.server.keyId = 'key-2';
    world.server.copy = { ...world.server.copy!, revision: 5, keyId: 'key-2' };
    await create(a, 'Second');
    await world.clock.advance(minute);
    expect(a.engine.status().paused?.reason).toBe('key-needed');
    expect(titles(a)).toEqual(['First', 'Second']);
    expect(world.server.copy.revision).toBe(5);
    a.device.keyId = b.device.keyId = 'key-2';
    await world.clock.advance(10 * minute);
    expect(a.engine.status().phase).toBe('idle');
    expect(titles(b)).toEqual(['First', 'Second']);
  });
  test('goes on by itself if this browser gets the new key while it sends', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    world.server.keyId = 'key-2';
    const { get } = world.server;
    world.server.get = (...args) => { a.device.keyId = 'key-2'; a.device.olderKeyIds = ['key-1']; return get.apply(world.server, args); };
    await create(a, 'Second');
    await world.clock.advance(5_000);
    expect(a.engine.status().phase).toBe('idle');
    // The other device pauses, and keeps what it has not sent.
    await create(b, 'Third');
    await world.clock.advance(minute);
    expect(b.engine.status().paused?.reason).toBe('key-needed');
    expect(titles(b)).toEqual(['First', 'Third']);
    b.device.keyId = 'key-2';
    await finish(world, b.engine.syncNow());
    await world.clock.advance(minute);
    for (const tab of [a, b]) expect(titles(tab)).toEqual(['First', 'Second', 'Third']);
  });
  test('pauses if only the key of the synced copy has changed', async () => {
    const world = new World(), [a] = await synced(world);
    world.server.copy = { ...world.server.copy!, keyId: 'key-2' };
    await world.clock.advance(minute);
    expect(a.engine.status().paused?.reason).toBe('key-needed');
  });
  test('pauses if the copy still has the old key but the server wants another', async () => {
    const world = new World(), [a] = await synced(world);
    world.server.keyId = 'key-2';
    await create(a, 'Second');
    await world.clock.advance(minute);
    expect(a.engine.status().paused?.reason).toBe('key-needed');
    expect(titles(a)).toEqual(['First', 'Second']);
  });
  test('turns off if another device started over with a new key', async () => {
    const world = new World(), [a] = await synced(world);
    world.server.keyId = 'key-2';
    world.server.copy = null;
    await create(a, 'Second');
    await world.clock.advance(minute);
    expect([a.engine.status().phase, a.engine.status().ended]).toEqual(['off', true]);
    expect(titles(a)).toEqual(['First', 'Second']);
  });
  test('pauses if the tasks are too large to send', async () => {
    const world = new World(), tab = world.device().open({ pack: async () => ({ document: new Uint8Array(4 * 1024 * 1024 + 1), keyId: 'key-1' }) });
    tab.engine.start();
    expect(await codeOf(finish(world, tab.engine.enable('create')))).toBe('too-large');
    expect(world.server.copy).toBeNull();
  });
  test('a full storage does not stop sending', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await create(a, 'Second');
    a.device.storage.limit = [...a.device.storage.items].reduce((sum, [k, v]) => sum + k.length + v.length, 0) + 5;
    await world.clock.advance(30 * second);
    expect(titles(b)).toEqual(['First', 'Second']);
  });
});

describe('flushing', () => {
  test('sends at once, and does nothing without changes or sync', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    await finish(world, a.engine.flush());
    expect(world.server.puts).toBe(2);
    await finish(world, a.engine.flush());
    expect(world.server.puts).toBe(2);
    const off = world.device().open();
    off.engine.start();
    await finish(world, off.engine.flush());
  });
  test('rejects if it cannot finish', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    a.device.setOnline(false);
    expect(await codeOf(finish(world, a.engine.flush()))).toBe('offline');
    a.device.setOnline(true);
    world.fate = () => fails('limited');
    expect(await codeOf(finish(world, a.engine.flush()))).toBe('busy');
    world.fate = () => works;
    world.server.delete();
    expect(await codeOf(finish(world, a.engine.flush()))).toBe('ended');
    a.engine.stop();
  });
  test('waits for another tab that is sending', async () => {
    const world = new World(), [a] = await synced(world), other = a.device.open();
    other.engine.start();
    await world.clock.advance(second);
    world.fate = () => ({ there: 1000, back: 1000 });
    await create(a, 'Second');
    await world.clock.advance(2 * second + 200);
    await finish(world, other.engine.flush());
    expect(world.server.board().tasks.length).toBe(2);
    expect(world.server.puts).toBe(2);
  });
  test('a sync asked for reports how it went', async () => {
    const world = new World(), [a, b] = await synced(world, 2);
    await create(a, 'Second');
    await finish(world, a.engine.syncNow());
    await finish(world, b.engine.syncNow());
    expect(titles(b)).toEqual(['First', 'Second']);
    const off = world.device().open();
    off.engine.start();
    expect(await codeOf(finish(world, off.engine.syncNow()))).toBe('off');
  });
});

describe('accounts', () => {
  test('data synced with another account is left alone', async () => {
    const world = new World(), [a] = await synced(world);
    await create(a, 'Second');
    a.kill();
    const { gets, puts } = world.server;
    const other = a.device.open({ account: 'account-2' });
    other.engine.start();
    await world.clock.advance(5 * minute);
    expect([world.server.gets, world.server.puts]).toEqual([gets, puts]);
    expect(other.engine.status().paused?.reason).toBe('other-account');
    for (const run of [other.engine.syncNow, other.engine.flush, () => other.engine.enable('combine')]) expect(await codeOf(finish(world, run()))).toBe('other-account');
    await other.engine.disable();
    expect(other.engine.status().phase).toBe('off');
    expect(titles(other)).toEqual(['First', 'Second']);
  });
  test('the account is not part of what is sent', async () => {
    const world = new World();
    await synced(world);
    expect(new TextDecoder().decode(world.server.copy!.document).includes('account-1')).toBe(false);
  });
});

describe('several tabs', () => {
  const withTabs = async (count: number) => {
    const world = new World(), [a] = await synced(world);
    const tabs = [a, ...Array.from({ length: count - 1 }, () => a.device.open())];
    tabs.slice(1).forEach(tab => tab.engine.start());
    await world.clock.advance(second);
    return { world, tabs, device: a.device as Device };
  };
  test('one sends, and all know', async () => {
    const { world, tabs } = await withTabs(3);
    const { gets } = world.server;
    await create(tabs[1], 'Second');
    await world.clock.advance(5 * second);
    expect(world.server.puts).toBe(2);
    const seen: SyncStatus[] = tabs.map(tab => tab.engine.status());
    seen.forEach(status => { expect(status.phase).toBe('idle'); expect(status.waiting).toBe(false); expect(status.lastSyncedAt).toBe(seen[0].lastSyncedAt); });
    await world.clock.advance(minute);
    expect(world.server.gets - gets).toBeLessThanOrEqual(5);
  });
  test('all see a problem', async () => {
    const { world, tabs } = await withTabs(2);
    world.fate = kind => kind === 'put' ? fails('refused', 'No.') : works;
    await create(tabs[0], 'Second');
    await world.clock.advance(5 * second);
    tabs.forEach(tab => expect(tab.engine.status().paused?.reason).toBe('refused'));
  });
  test('another takes over when one closes while sending', async () => {
    const { world, tabs: [a, b], device } = await withTabs(2);
    await create(a, 'Second');
    await world.clock.advance(2 * second + 20);
    device.lock.holder?.tab?.kill();
    const left = a.alive ? a : b;
    await world.clock.advance(25 * second);
    expect(left.engine.status().waiting).toBe(false);
    expect(world.server.board().tasks.length).toBe(2);
  });
  test('a frozen tab does not block the others for long', async () => {
    const { world, tabs: [, b], device } = await withTabs(2);
    void device.lock.request(null, { steal: true }, () => new Promise(() => undefined)).catch(() => undefined);
    await create(b, 'Second');
    await world.clock.advance(minute);
    expect(world.server.puts).toBe(1);
    await world.clock.advance(2 * minute);
    expect(world.server.puts).toBe(2);
    expect(b.engine.status().phase).toBe('idle');
  });
});

test('works without locks and channels', async () => {
  const world = new World(), a = world.device().open({ locks: undefined, channel: undefined });
  a.engine.start();
  await create(a, 'First');
  await finish(world, a.engine.enable('create'));
  expect(world.server.board().tasks.length).toBe(1);
});

test('a store that was reloaded has the same sync state', async () => {
  const world = new World(), [a] = await synced(world);
  await create(a, 'Second');
  expect(createLocalStore({ storage: () => a.device.storage }).snapshot().data.sync).toEqual(syncOf(a));
});

test('notices are kept across reloads until they are dismissed, within a limit', async () => {
  const world = new World(), [a] = await synced(world), device = world.device();
  let kept: SyncNotices | undefined;
  const notices = { load: () => kept, save: (next: SyncNotices) => { kept = structuredClone(next); } };
  const b = device.open({ notices });
  b.engine.start();
  await finish(world, b.engine.enable('download'));
  device.setOnline(false);
  const long = 'x'.repeat(19_000);
  const describeTask = (tab: Tab, text: string) => { const t = taskOf(tab, 'First'); return tab.store.updateTask({ ...t, description: text }); };
  await describeTask(a, `a${long}`);
  await world.clock.advance(minute);
  await describeTask(b, `b${long}`);
  device.setOnline(true);
  await finish(world, b.engine.syncNow());
  expect(b.engine.status().clashes).toHaveLength(1);
  b.engine.stop();
  const again = device.open({ notices });
  expect(again.engine.status().clashes).toEqual(b.engine.status().clashes);
  again.engine.dismissClashes();
  expect(kept).toEqual({ ended: false, clashes: [] });
  expect(device.open({ notices }).engine.status().clashes).toEqual([]);
  kept = { ended: true, clashes: [] };
  expect(device.open({ notices }).engine.status().ended).toBe(true);
  const [clash] = b.engine.status().clashes;
  kept = { ended: true, clashes: ['one', 'two', 'three'].map(id => ({ ...clash, id })) };
  device.open({ notices }).engine.dismissEnded();
  expect(kept.clashes.map(c => c.id)).toEqual(['three']);
});
