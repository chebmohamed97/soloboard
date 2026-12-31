import { createLocalStore, dataKey, type LocalData, type LocalStore } from '../store/local';
import { FakeStorage, fakeLocks } from '../store/testing';
import { KeyNeededError } from '../encryption/document';
import type { Board } from '../domain/types';
import { inOrder } from './combine';
import { readDocument } from './document';
import { createSyncEngine, type SyncEngine, type SyncOptions, type SyncSignal } from './engine';
import { TransportError, type RemoteCopy, type RemoteNews, type SyncTransport, type Upload } from './transport';

// A world for testing sync: devices with tabs, a server, and a clock that only
// moves when told to.

export const encode = (text: string) => new TextEncoder().encode(text);
export const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
export const account = 'account-1';

// The same numbers for the same seed.
export function randomFrom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lets everything run that does not wait for the clock.
declare const setImmediate: (run: () => void) => void;
export const settle = () => new Promise<void>(resolve => { setImmediate(resolve); });

export class Clock {
  time = Date.UTC(2026, 5, 1, 10);
  private last = 0;
  private timers = new Map<number, { at: number; run: () => void }>();
  set = (run: () => void, ms: number) => { const id = ++this.last; this.timers.set(id, { at: this.time + Math.max(0, ms), run }); return id; };
  clear = (id: unknown) => { this.timers.delete(id as number); };
  async advance(ms: number) {
    const end = this.time + ms;
    await settle();
    for (;;) {
      let next: number | null = null;
      for (const [id, timer] of this.timers) if (timer.at <= end && (next === null || timer.at < this.timers.get(next)!.at)) next = id;
      if (next === null) break;
      const { at, run } = this.timers.get(next)!;
      this.timers.delete(next);
      this.time = Math.max(this.time, at);
      run();
      await settle();
    }
    this.time = end;
  }
}

// Behaves like backend/syncedcopy.go.
export class FakeServer {
  copy: { copyId: string; revision: number; updatedAt: string; document: Uint8Array<ArrayBuffer>; keyId: string } | null = null;
  // The account's encryption key, by its id.
  keyId = 'key-1';
  gets = 0;
  puts = 0;
  // Calls to wait so far. An older server does not have that call.
  waits = 0;
  canWait = true;
  // The tab whose request is being answered.
  asking: Tab | null = null;
  private waiting = new Set<() => void>();
  accepted: Board[] = [];
  private copies = 0;
  constructor(readonly clock: Clock) {}
  board() { return readDocument(decode(this.copy!.document)).board; }
  get({ copyId, knownRevision }: { copyId: string; knownRevision: number }): RemoteCopy {
    this.gets++;
    if (!this.copy) return { state: 'none' };
    return this.copy.copyId === copyId && this.copy.revision === knownRevision ? { state: 'unchanged', keyId: this.copy.keyId } : { state: 'current', ...this.copy };
  }
  put({ copyId, baseRevision, document, keyId }: Upload) {
    this.puts++;
    if (keyId !== this.keyId) throw new TransportError('wrongKey');
    if (!copyId && this.copy) throw new TransportError('outdated');
    if (copyId && copyId !== this.copy?.copyId) throw new TransportError('replaced');
    if (copyId && baseRevision !== this.copy!.revision) throw new TransportError('outdated');
    // Throws if a device sends something that others would refuse.
    const { board } = readDocument(decode(document));
    this.accepted.push(board);
    this.copy = { copyId: copyId || `copy-${++this.copies}`, revision: baseRevision + 1, updatedAt: new Date(this.clock.time).toISOString(), document, keyId };
    this.announce();
    return { copyId: this.copy.copyId, revision: this.copy.revision, updatedAt: this.copy.updatedAt };
  }
  delete() { this.copy = null; this.announce(); }
  wait(request: { copyId: string; knownRevision: number }, answer: (news: RemoteNews) => void) {
    this.waits++;
    if (!this.canWait) throw new TransportError('offline');
    const look = (): RemoteNews => {
      const { copy } = this;
      if (!copy) return { state: 'none' };
      return copy.copyId === request.copyId && copy.revision === request.knownRevision ? { state: 'unchanged', keyId: copy.keyId } : { state: 'current', copyId: copy.copyId, revision: copy.revision };
    };
    if (look().state !== 'unchanged') { answer(look()); return; }
    const end = () => { this.clock.clear(timer); this.waiting.delete(end); answer(look()); };
    const timer = this.clock.set(end, 18_000);
    this.waiting.add(end);
  }
  announce() { [...this.waiting].forEach(end => end()); }
}

// Like the Web Locks API for one name, for all tabs of a device.
export class FakeWebLock {
  holder: { tab: Tab | null; release: (error?: Error) => void } | null = null;
  private line: { tab: Tab | null; enter: () => void }[] = [];
  request(tab: Tab | null, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, run: (lock: unknown) => Promise<void>): Promise<unknown> {
    if (this.holder && !options.steal && !options.ifAvailable) return new Promise((resolve, reject) => {
      const place = { tab, enter: () => { this.request(tab, {}, run).then(resolve, reject); } };
      this.line.push(place);
      options.signal?.addEventListener('abort', () => { if (this.line.includes(place)) { this.line = this.line.filter(p => p !== place); reject(options.signal!.reason); } });
    });
    if (this.holder && !options.steal) return run(null);
    this.holder?.release(new DOMException('stolen', 'AbortError'));
    return new Promise<void>((resolve, reject) => {
      const mine = { tab, release: (error?: Error) => { if (this.holder === mine) this.next(); if (error) reject(error); else resolve(); } };
      this.holder = mine;
      run({}).then(() => mine.release(), error => mine.release(error));
    });
  }
  private next() { this.holder = null; this.line.shift()?.enter(); }
  // For a tab that is closed.
  drop(tab: Tab) {
    this.line = this.line.filter(p => p.tab !== tab);
    if (this.holder?.tab === tab) this.next();
  }
}

export class Device {
  storage = new FakeStorage();
  storeLocks = fakeLocks();
  lock = new FakeWebLock();
  waitLock = new FakeWebLock();
  tabs: Tab[] = [];
  online = true;
  keyId = 'key-1';
  olderKeyIds: string[] = [];
  knowsKey = (id: string) => id === this.keyId || this.olderKeyIds.includes(id);
  constructor(readonly world: World, readonly skew = 0) {}
  open(options: Partial<SyncOptions> = {}) { const tab = new Tab(this, options); this.tabs.push(tab); return tab; }
  setOnline(online: boolean) { if (this.online !== online) { this.online = online; this.tabs.forEach(tab => tab.signal(online ? 'online' : 'offline')); } }
  data() { return JSON.parse(this.storage.getItem(dataKey)!) as LocalData; }
}

export class Tab {
  alive = true;
  visible = true;
  store: LocalStore;
  engine: SyncEngine;
  private timers = new Set<unknown>();
  private signals = new Set<(signal: SyncSignal) => void>();
  private messages = new Set<(message: unknown) => void>();
  constructor(readonly device: Device, options: Partial<SyncOptions>) {
    const { world } = device, { clock } = world;
    const now = () => new Date(clock.time + device.skew);
    // The browser tells other tabs about writes a moment later.
    const storage = new Proxy(device.storage, { get: (target, key) => {
      if (!this.alive) throw new Error('this tab is closed');
      if (key === 'setItem') return (name: string, value: string) => {
        target.setItem(name, value);
        const others = device.tabs.filter(tab => tab !== this);
        if (others.length) clock.set(() => others.forEach(tab => { if (tab.alive) tab.store.refresh(); }), 1);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    this.store = createLocalStore({ storage: () => storage, locks: device.storeLocks, now, settle: 0 });
    const timers = {
      set: (run: () => void, ms: number) => { const id = clock.set(() => { this.timers.delete(id); run(); }, ms); this.timers.add(id); return id; },
      clear: (id: unknown) => { this.timers.delete(id); clock.clear(id); },
    };
    this.engine = createSyncEngine({
      account, store: this.store, transport: world.connect(this), now, timers, random: world.random, createId: world.createId, 
      // Real encryption would run outside this world's clock. It has its own tests.
      pack: text => this.later(() => ({ document: encode(text), keyId: device.keyId })),
      unpack: ({ document, keyId }) => this.later(() => { if (!device.knowsKey(keyId)) throw new KeyNeededError(); return decode(document); }),
      knowsKey: device.knowsKey,
      signals: { online: () => device.online, visible: () => this.visible, subscribe: listener => { this.signals.add(listener); return () => { this.signals.delete(listener); }; } },
      locks: { request: (name, how, run) => (name === 'soloboard-sync-wait' ? device.waitLock : device.lock).request(this, how, run) },
      channel: {
        post: message => { const copy = structuredClone(message); for (const tab of device.tabs) if (tab !== this) clock.set(() => { if (tab.alive) tab.messages.forEach(listener => listener(copy)); }, 1); },
        listen: listener => { this.messages.add(listener); return () => { this.messages.delete(listener); }; },
      },
      ...options,
    });
  }
  // Compressing takes a moment, during which other things happen.
  private later<T>(make: () => T): Promise<T> {
    const ms = this.device.world.packTime();
    return new Promise((resolve, reject) => {
      const run = () => { try { resolve(make()); } catch (error) { reject(error); } };
      if (ms) this.device.world.clock.set(() => { if (this.alive) run(); }, ms); else run();
    });
  }
  signal(signal: SyncSignal) { this.signals.forEach(listener => listener(signal)); }
  setVisible(visible: boolean) { if (this.visible !== visible) { this.visible = visible; this.signal(visible ? 'visible' : 'hidden'); } }
  // Like closing the tab or losing power: nothing of it runs any more.
  kill() {
    this.alive = false;
    this.timers.forEach(this.device.world.clock.clear);
    this.signals.clear();
    this.messages.clear();
    this.device.tabs = this.device.tabs.filter(tab => tab !== this);
    this.device.lock.drop(this);
    this.device.waitLock.drop(this);
  }
}

// What happens to one request.
export type Fate = {
  // Milliseconds until it reaches the server, and until the answer is back.
  there: number;
  back: number;
  lost?: 'request' | 'answer';
  error?: TransportError;
};

type Request = 'get' | 'wait' | 'put' | 'delete';

export class World {
  clock = new Clock();
  server = new FakeServer(this.clock);
  devices: Device[] = [];
  random: () => number;
  // Decides what happens to requests. By default they all work and take 100 ms.
  fate: (kind: Request, tab: Tab) => Fate = () => ({ there: 50, back: 50 });
  packTime = () => 0;
  private ids = 0;
  createId = () => `id-${++this.ids}`;
  constructor(seed = 1) { this.random = randomFrom(seed); }
  device(skew = 0) { const device = new Device(this, skew); this.devices.push(device); return device; }

  connect(tab: Tab): SyncTransport {
    const call = <T>(kind: Request, handle: (answer: (result: T) => void) => void) => new Promise<T>((resolve, reject) => {
      const { there, back, lost, error } = this.fate(kind, tab);
      const answer = (deliver: () => void) => this.clock.set(() => { if (tab.alive && lost !== 'answer') deliver(); }, back);
      if (!tab.device.online) { this.clock.set(() => { if (tab.alive) reject(new TransportError('offline')); }, 1); return; }
      this.clock.set(() => {
        if (lost === 'request') return;
        if (error) { answer(() => reject(error)); return; }
        this.server.asking = tab;
        try { handle(result => answer(() => resolve(result))); } catch (failure) { answer(() => reject(failure)); }
      }, there);
    });
    const send = <T>(kind: Request, handle: () => T) => call<T>(kind, answer => answer(handle()));
    // Gives up after 25 seconds, like syncRemote.ts.
    const wait: SyncTransport['wait'] = (request, signal) => new Promise((resolve, reject) => {
      const timer = this.clock.set(() => { if (tab.alive) reject(new TransportError('offline')); }, 25_000);
      signal.addEventListener('abort', () => reject(new TransportError('offline')));
      call<RemoteNews>('wait', answer => this.server.wait(request, answer)).then(resolve, reject).finally(() => this.clock.clear(timer));
    });
    return { wait, get: request => send('get', () => this.server.get(request)), put: upload => send('put', () => this.server.put(upload)), delete: () => send('delete', () => this.server.delete()) };
  }
}

// A board without what may differ between devices: versions and the order of keys.
export const content = (board: Board) => {
  const { projects, tasks } = inOrder(board);
  return JSON.stringify([projects.map(p => [p.id, p.name, p.color, p.columns, p.createdAt, p.updatedAt]), tasks.map(t => [t.id, t.projectId, t.title, t.description, t.due ?? '', t.status, t.order, t.subtasks.map(s => [s.id, s.title, s.done]), t.createdAt, t.updatedAt, t.movedAt ?? ''])], null, 1);
};
