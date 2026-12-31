import { DamagedError } from '../backup/gzip';
import { KeyNeededError, type Sealed } from '../encryption/document';
import { newId } from '../store/edits';
import { StoreError, type LocalData, type LocalStore, type SyncState } from '../store/local';
import { workspaceId } from '../store/schema';
import type { Board } from '../domain/types';
import { changesSince, combine, combineSynced, inOrder, useOtherValue, type Clash } from './combine';
import { DocumentError, readDocument, withUpload, writeDocument, type Uploads } from './document';
import { TransportError, type RemoteCopy, type RemoteNews, type SyncTransport } from './transport';

const pushDelay = 2_000;
// A change after this much quiet is probably a single one, and is sent sooner.
const quiet = 5_000, singlePushDelay = 400;
const pollEvery = 20_000;
// Waiting for changes comes on top of polling, which it never delays. It ends
// after a few failures in a row, and begins at most once a second.
const waitEvery = 1_000;
const maxWaitFailures = 3;
// An answer without news before this is not what the server does.
const shortestWait = 5_000;
// After a download, waiting rests as long as the download takes at this rate, but
// not longer than until the next poll. So steady changes elsewhere bring a large
// copy hardly more often than polling does.
const waitBytesPerMs = 8;
const pollPausedEvery = 5 * 60_000;
const firstRetry = 5_000;
const longestRetry = 5 * 60_000;
// A server that refused for a reason that will not pass by itself is left alone this long.
const refusedRetry = 60_000;
const answerTimeout = 60_000;
// A tab that the browser froze can keep the lock forever. Taking it over is
// safe: every write checks for itself that nothing moved.
const lockTimeout = 90_000;
// The same as maxDocumentBytes in backend/limits.go.
const maxDocumentBytes = 4 * 1024 * 1024;
const maxRounds = 6;
const maxSending = 5;
const maxClashes = 50;

const pauseReasons = ['does-not-fit', 'storage', 'limit', 'newer', 'invalid', 'too-large', 'refused', 'key-needed', 'signed-out', 'other-account'] as const;
// does-not-fit: the synced tasks do not fit in this browser. storage: this browser refuses to save.
// limit: together, the two sides exceed a limit such as 1,000 tasks in a project.
// newer: the copy was written by a newer app version. invalid: the copy cannot be read.
// too-large: over the server's 4 MiB.
// refused: the server gave another reason, see the message.
export type PauseReason = typeof pauseReasons[number];
export type SyncErrorCode = PauseReason
  // offline: no answer. busy: too many requests, or others keep changing the copy. ended: the copy was deleted.
  | 'offline' | 'busy' | 'ended' | 'off' | 'stopped' | 'failed'
  // For enable(): sync is on already, there is a copy already, there is none, or this browser has tasks.
  | 'already-on' | 'exists' | 'missing' | 'not-empty';
export class SyncError extends Error {
  constructor(readonly code: SyncErrorCode, message = '') { super(message || code); }
}

export type SyncPhase = 'off' | 'idle' | 'syncing' | 'offline' | 'retrying' | 'paused';
export type SyncStatus = {
  // retrying: the last attempt failed and another follows. paused: needs attention, see `paused`.
  phase: SyncPhase;
  // Changes here have not been sent yet, and since when.
  waiting: boolean;
  waitingSince?: string;
  lastSyncedAt?: string;
  // The message says what is wrong in detail, but is not always written for the person.
  paused?: { reason: PauseReason; message: string };
  // Sync was turned off here because the copy was deleted. Until dismissed.
  ended: boolean;
  clashes: Clash[];
};

// create: this browser's tasks become the synced copy. download: into a browser without tasks.
// combine: keeps both sides. synced-only: replaces what is here. browser-only: replaces the copy, on every device.
export type EnableMode = 'create' | 'download' | 'combine' | 'synced-only' | 'browser-only';
export type CopyInfo = { exists: false } | { exists: true; projects: number; tasks: number; notes: number; updatedAt: string };

export type SyncSignal = 'online' | 'offline' | 'visible' | 'hidden' | 'focus';
export type SyncEnvironment = {
  signals: { online: () => boolean; visible: () => boolean; subscribe: (listener: (signal: SyncSignal) => void) => () => void };
  timers: { set: (run: () => void, ms: number) => unknown; clear: (timer: unknown) => void };
  now: () => Date;
  // Shared by all tabs. Without locks every tab syncs for itself, which is only wasteful.
  locks?: { request: (name: string, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, run: (lock: unknown) => Promise<void>) => Promise<unknown> };
  channel?: { post: (message: unknown) => void; listen: (listener: (message: unknown) => void) => () => void };
};
// What the person has not dismissed yet.
export type SyncNotices = { ended: boolean; clashes: Clash[] };
export type SyncOptions = SyncEnvironment & {
  // Keeps the notices of this account across reloads.
  notices?: { load: () => SyncNotices | undefined; save: (notices: SyncNotices) => void };
  // The id of the signed-in account. Data that is synced with another one is left alone.
  account: string;
  store: Pick<LocalStore, 'snapshot' | 'subscribe' | 'refresh' | 'change' | 'rewrite' | 'recover'>;
  transport: SyncTransport;
  // Encrypts what is sent, and opens what arrives. A KeyNeededError pauses sync.
  pack: (text: string) => Promise<Sealed>;
  unpack: (sealed: Sealed) => Promise<string>;
  // Whether this browser can open documents encrypted with this key.
  knowsKey: (keyId: string) => boolean;
  // For tests.
  random?: () => number;
  createId?: () => string;
};

export function browserEnvironment(name = 'soloboard-sync'): SyncEnvironment {
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(name);
  return {
    signals: {
      online: () => navigator.onLine,
      visible: () => !document.hidden,
      subscribe: listener => {
        const signal = (value: SyncSignal) => () => listener(value);
        const visibility = () => listener(document.hidden ? 'hidden' : 'visible');
        const events = [['online', signal('online')], ['offline', signal('offline')], ['focus', signal('focus')], ['pageshow', signal('focus')]] as const;
        events.forEach(([event, handler]) => window.addEventListener(event, handler));
        document.addEventListener('visibilitychange', visibility);
        return () => {
          events.forEach(([event, handler]) => window.removeEventListener(event, handler));
          document.removeEventListener('visibilitychange', visibility);
        };
      },
    },
    timers: { set: (run, ms) => window.setTimeout(run, ms), clear: timer => window.clearTimeout(timer as number) },
    now: () => new Date(),
    locks: navigator.locks as SyncEnvironment['locks'],
    channel: channel && {
      post: message => channel.postMessage(message),
      listen: listener => {
        const handler = (event: MessageEvent) => listener(event.data);
        channel.addEventListener('message', handler);
        return () => channel.removeEventListener('message', handler);
      },
    },
  };
}

type SyncedData = LocalData & { sync: SyncState };
type CurrentCopy = Extract<RemoteCopy, { state: 'current' }>;
// What the tabs tell each other.
type Shared = {
  // When any tab last asked the server, and when that last worked.
  checkedAt: number;
  lastSyncedAt?: string;
  problem: { code: SyncErrorCode; message: string } | null;
  // How often it failed in a row, and when to try again.
  failures: number;
  retryAt: number;
  ended: boolean;
  clashes: Clash[];
};
type Message = { type: 'status'; account: string; shared: Shared } | { type: 'hello'; account: string };

// Notices share the storage with the tasks. The latest are kept.
const maxStoredClashes = 60_000;
const toStore = ({ ended, clashes }: SyncNotices): SyncNotices => {
  let kept = clashes;
  while (JSON.stringify(kept).length > maxStoredClashes) kept = kept.slice(1);
  return { ended, clashes: kept };
};

const isPause = (code: SyncErrorCode): code is PauseReason => (pauseReasons as readonly string[]).includes(code);
const hasAny = (value: object | undefined) => !!value && Object.keys(value).length > 0;
const isDirty = (sync: SyncState) => hasAny(sync.changed);
const isEmpty = (board: Board) => !board.tasks.length && !board.notes.length && board.projects.every(p => p.id === workspaceId);

function asSyncError(error: unknown): SyncError {
  if (error instanceof SyncError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof TransportError) {
    const codes = { outdated: 'busy', replaced: 'ended', unauthenticated: 'signed-out', offline: 'offline', limited: 'busy', tooLarge: 'too-large', refused: 'refused', wrongKey: 'key-needed' } as const;
    return new SyncError(codes[error.code], message);
  }
  if (error instanceof StoreError) return new SyncError(error.code === 'full' ? 'does-not-fit' : error.code === 'invalid' ? 'limit' : error.code === 'newer' ? 'newer' : 'storage', message);
  if (error instanceof DocumentError) return new SyncError(error.reason, message);
  if (error instanceof KeyNeededError) return new SyncError('key-needed', message);
  if (error instanceof DamagedError) return new SyncError('invalid', message);
  return new SyncError('failed', message);
}

export function createSyncEngine(options: SyncOptions) {
  const { account, store, transport, signals, timers, now, locks, channel, random = Math.random, createId = newId, pack, unpack } = options;
  const time = () => now().getTime();
  // Goes up with every start and stop, so that work begun before one ends.
  let session = 0;
  let started = false, transferring = false;
  let shared: Shared = { checkedAt: 0, problem: null, failures: 0, retryAt: 0, ended: false, clashes: [], ...options.notices?.load() };

  // The data here if it is synced with this account.
  const own = (data: LocalData = store.snapshot().data): SyncedData | null => store.snapshot().mode === 'stored' && data.sync?.account === account ? data as SyncedData : null;
  const latestOwn = () => { store.refresh(); return own(); };

  const listeners = new Set<() => void>();
  const compute = (): SyncStatus => {
    const { mode, data: { sync } } = store.snapshot();
    const { problem, ended, clashes } = shared;
    const base = { waiting: false, ended, clashes };
    if (mode !== 'stored' || !sync) return { phase: 'off', ...base };
    if (sync.account !== account) return { phase: 'paused', ...base, paused: { reason: 'other-account', message: 'This browser is synced with another account.' } };
    const paused = problem && isPause(problem.code) ? { reason: problem.code, message: problem.message } : undefined;
    const lastSyncedAt = [shared.lastSyncedAt, sync.syncedAt].filter(at => at !== undefined).sort().pop();
    return {
      phase: transferring ? 'syncing' : paused ? 'paused' : !signals.online() ? 'offline' : problem ? 'retrying' : 'idle',
      ...base, waiting: isDirty(sync), ...(isDirty(sync) && sync.waitingSince ? { waitingSince: sync.waitingSince } : {}),
      ...(lastSyncedAt ? { lastSyncedAt } : {}), ...(paused ? { paused } : {}),
    };
  };
  let status = compute();
  const publish = () => {
    const next = compute();
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    listeners.forEach(listener => listener());
  };
  const post = (message: Message) => channel?.post(message);
  const share = (change: Partial<Shared>) => { shared = { ...shared, ...change }; publish(); post({ type: 'status', account, shared }); if (change.clashes || change.ended !== undefined) options.notices?.save(toStore(shared)); };
  const setTransferring = (value: boolean) => { if (transferring !== value) { transferring = value; publish(); } };
  const addClashes = (found: Clash[]) => {
    if (!found.length) return;
    const same = (a: Clash, b: Clash) => a.id === b.id && a.field === b.field && a.subtaskId === b.subtaskId;
    share({ clashes: [...shared.clashes.filter(old => !found.some(clash => same(old, clash))), ...found].slice(-maxClashes) });
  };

  const sleep = (ms: number) => new Promise<void>(resolve => { timers.set(resolve, ms); });
  const answer = <T>(request: Promise<T>) => new Promise<T>((resolve, reject) => {
    const timer = timers.set(() => reject(new TransportError('offline', 'The server did not answer.')), answerTimeout);
    request.then(resolve, error => reject(error instanceof TransportError ? error : new TransportError('offline', error instanceof Error ? error.message : ''))).finally(() => timers.clear(timer));
  });
  // For after everything that takes time.
  const during = async <T>(work: Promise<T>): Promise<T> => {
    const begun = session;
    const result = await work;
    if (begun !== session) throw new SyncError('stopped');
    return result;
  };

  // Runs a job while no other tab does. Returns false if one does and this tab should not wait.
  let blockedSince: number | null = null;
  const alone = async (work: () => Promise<void>, wait: boolean): Promise<boolean> => {
    const begun = session;
    const job = async () => { if (begun !== session) throw new SyncError('stopped'); await work(); };
    if (!locks) { await job(); return true; }
    for (;;) {
      let running: Promise<void> | undefined;
      const steal = blockedSince !== null && time() - blockedSince > lockTimeout;
      try {
        await locks.request('soloboard-sync', steal ? { steal: true } : { ifAvailable: true }, lock => {
          if (!lock) return Promise.resolve();
          running = job();
          return running;
        });
      } catch (error) {
        // Without a working lock, or after another tab took it over, the job still finishes.
        if (running) await running; else if (error instanceof SyncError) throw error; else { await job(); return true; }
      }
      if (running) { blockedSince = null; return true; }
      // Not the same for all tabs, so that they do not take it from each other.
      blockedSince ??= time() + random() * 15_000;
      if (!wait) return false;
      await during(sleep(250));
    }
  };

  // The state after matching a revision, with what is still to be sent.
  const matched = (sync: SyncState, revision: number, uploads: Uploads, changed: SyncState['changed']): SyncState => {
    const at = now().toISOString();
    return { copyId: sync.copyId, revision, changed, account, device: sync.device, uploads, syncedAt: at, ...(hasAny(changed) ? { waitingSince: sync.waitingSince ?? at } : {}) };
  };
  // Whether the data still stands where it did when `sync` was read.
  const unmoved = (data: LocalData, sync: SyncState): data is SyncedData => !!own(data) && data.sync!.copyId === sync.copyId && data.sync!.device === sync.device && data.sync!.revision === sync.revision;

  const prepare = async (board: Board, uploads: Uploads) => {
    const text = writeDocument(board, uploads, now());
    // Nothing may be sent that other devices would refuse.
    readDocument(text);
    const { document, keyId } = await during(pack(text));
    if (document.length > maxDocumentBytes) throw new SyncError('too-large', 'The tasks take up more than 4 MiB compressed.');
    return { document, keyId };
  };
  const open = async (copy: CurrentCopy) => readDocument(await during(unpack(copy)));

  // The copy is gone. The tasks stay, but nothing is sent any more.
  const end = async (sync: SyncState) => {
    await during(store.rewrite(data => data.sync?.copyId === sync.copyId && data.sync.device === sync.device ? { projects: data.projects, tasks: data.tasks, notes: data.notes } : null));
    share({ ended: true });
  };

  const receive = async (copy: CurrentCopy, sync: SyncState) => {
    setTransferring(true);
    const { board: remote, uploads } = await open(copy);
    let clashes: Clash[] = [];
    await during(store.rewrite(data => {
      clashes = [];
      if (!unmoved(data, sync)) return null;
      const upload = uploads.find(([device]) => device === sync.device)?.[1];
      // A lower revision means that the server went back to an older state.
      // What is missing there was not deleted by anyone.
      const combined = combineSynced(data, remote, { upload, fresh: copy.revision < sync.revision });
      clashes = combined.clashes;
      return { ...combined.board, sync: matched(data.sync, copy.revision, uploads, combined.changed) };
    }));
    addClashes(clashes);
  };

  const send = async (data: SyncedData): Promise<'sent' | 'outdated' | 'moved' | 'ended' | 'wrong-key'> => {
    setTransferring(true);
    const { sync } = data, sent = inOrder(data);
    // Repeating an upload without an answer, if nothing has changed since.
    const repeated = (sync.sending ?? []).filter(s => !hasAny(s.changed)).pop();
    const id = repeated?.id ?? createId(), uploads = withUpload(sync.uploads ?? [], sync.device!, id);
    const upload = await prepare(sent, uploads);
    if (!repeated) {
      // Written down first: if the answer is lost, the copy tells later whether this arrived.
      let ready = false;
      try {
        await during(store.rewrite(latest => {
          if (!unmoved(latest, sync)) return null;
          ready = true;
          const { projects, tasks, notes } = latest;
          return { projects, tasks, notes, sync: { ...latest.sync, sending: [...(latest.sync.sending ?? []), { id, changed: changesSince(sent, latest) }].slice(-maxSending) } };
        }));
      } catch (error) {
        // Sending makes room, so it must work with a full storage. A lost answer
        // then only means that the usual rules decide.
        if (!(error instanceof StoreError && error.code === 'full')) throw error;
        ready = true;
      }
      if (!ready) return 'moved';
    }
    let saved: { revision: number };
    try { saved = await during(answer(transport.put({ copyId: sync.copyId, baseRevision: sync.revision, ...upload }))); }
    catch (error) {
      if (error instanceof TransportError && error.code === 'outdated') return 'outdated';
      if (error instanceof TransportError && error.code === 'wrongKey') return 'wrong-key';
      if (error instanceof TransportError && error.code === 'replaced') { await end(sync); return 'ended'; }
      throw error;
    }
    // Whatever was changed since `sent` was read is still to be sent.
    await during(store.rewrite(latest => unmoved(latest, sync) ? { ...inOrder(latest), sync: matched({ ...latest.sync, waitingSince: undefined }, saved.revision, uploads, changesSince(sent, latest)) } : null));
    return 'sent';
  };

  // Brings this browser and the copy together. Everything changed before the call is sent when it returns.
  const exchange = async (check: boolean) => {
    let refused = false;
    for (let round = 0; round < maxRounds; round++) {
      const data = latestOwn();
      if (!data) return;
      const { sync } = data;
      if (check) {
        const copy = await during(answer(transport.get({ copyId: sync.copyId, knownRevision: sync.revision })));
        if (copy.state === 'none' || (copy.state === 'current' && copy.copyId !== sync.copyId)) return end(sync);
        if (copy.state === 'current') { restUntil = time() + Math.min(copy.document.length / waitBytesPerMs, pollEvery); await receive(copy, sync); }
        // The key was changed, which leaves the revision as it is.
        else if (!options.knowsKey(copy.keyId)) throw new KeyNeededError();
        check = false;
        continue;
      }
      if (!isDirty(sync)) return;
      const result = await send(data);
      if (result === 'sent' || result === 'ended') return;
      // The copy was deleted, or the key was changed: here a moment ago, or on
      // another device. Looking at the copy and trying once more tells which.
      if (result === 'wrong-key') { if (refused) throw new KeyNeededError(); refused = true; }
      check = result !== 'moved';
      if (check) await during(sleep(100 + random() * 400));
    }
    throw new SyncError('busy', 'Other devices keep changing the synced tasks.');
  };

  let retryTimer: unknown, pushTimer: unknown, pollTimer: unknown;
  const succeeded = () => {
    // The server works again.
    if (shared.problem) waitFailures = 0;
    share({ checkedAt: time(), lastSyncedAt: now().toISOString(), problem: null, failures: 0, retryAt: 0 });
    watch();
  };
  const failed = (error: SyncError) => {
    if (error.code === 'stopped') return;
    const { code, message } = error;
    const waits = { refused: refusedRetry, 'signed-out': refusedRetry } as Partial<Record<SyncErrorCode, number>>;
    const failures = isPause(code) ? 0 : shared.failures + 1;
    const delay = isPause(code) ? waits[code] ?? 0 : Math.min(firstRetry * 2 ** (failures - 1), longestRetry) * (0.75 + random() / 2);
    share({ checkedAt: time(), problem: { code, message }, failures, retryAt: time() + delay });
    timers.clear(retryTimer);
    if (!isPause(code)) retryTimer = timers.set(() => { const data = own(); if (data && (signals.visible() || isDirty(data.sync))) background(true); }, delay + 1);
  };

  // One job at a time in this tab.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const result = last.then(job);
    last = result.catch(() => undefined);
    return result;
  };
  // Reports how it went in the status. Returns whether this tab got to do it.
  const attempt = async (job: () => Promise<void>, wait: boolean): Promise<boolean> => {
    try {
      const done = await alone(job, wait);
      transferring = false;
      if (done) succeeded(); else publish();
      return done;
    } catch (caught) {
      const error = asSyncError(caught);
      transferring = false;
      failed(error);
      publish();
      throw error;
    }
  };

  let queued = false, queuedCheck = false;
  function background(check: boolean) {
    if (!started || !own() || !signals.online() || time() < shared.retryAt) return;
    queuedCheck ||= check;
    if (queued) return;
    queued = true;
    void inTurn(async () => {
      // While paused, looking first saves sending something that is refused anyway.
      const look = queuedCheck || shared.problem !== null;
      queued = queuedCheck = false;
      if (!started) return;
      if (!await attempt(() => exchange(look), false)) schedulePush();
    }).catch(() => undefined);
  }
  const schedulePush = (delay = pushDelay) => {
    timers.clear(pushTimer);
    pushTimer = timers.set(() => { const data = own(); if (data && isDirty(data.sync)) background(false); }, delay);
  };

  // One visible tab per browser waits for changes of other devices. All a wait can
  // do is start a check, so without it everything goes on as with polling alone.
  let waiting: AbortController | null = null, waitFailures = 0, restUntil = 0;
  const mayWait = () => started && signals.visible() && signals.online() && !shared.problem && waitFailures < maxWaitFailures && !!own();
  const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
    if (signal.aborted || ms <= 0) { resolve(); return; }
    const timer = timers.set(resolve, ms);
    signal.addEventListener('abort', () => { timers.clear(timer); resolve(); }, { once: true });
  });
  // Returns whether waiting works.
  const waitOnce = async (signal: AbortSignal): Promise<boolean> => {
    const begun = time(), { copyId, revision } = own()!.sync;
    let news: RemoteNews;
    try { news = await transport.wait({ copyId, knownRevision: revision }, signal); } catch { return false; }
    // What this browser is sending ends its own wait too.
    await last;
    const data = signal.aborted ? null : latestOwn();
    if (!data) return true;
    const { sync } = data;
    if (news.state === 'unchanged' && options.knowsKey(news.keyId)) return time() - begun >= shortestWait;
    if (news.state !== 'current' || news.copyId !== sync.copyId || news.revision !== sync.revision) {
      background(true);
      await last;
    }
    // Another tab may still be writing down what it sent.
    await pause(waitEvery, signal);
    const after = latestOwn()?.sync;
    return after?.copyId !== copyId || after.revision !== revision;
  };
  const unwatch = () => { waiting?.abort(); waiting = null; };
  function watch() {
    if (waiting || !mayWait()) return;
    const mine = waiting = new AbortController(), { signal } = mine;
    const loop = async () => {
      while (!signal.aborted && mayWait()) {
        const rest = restUntil - time();
        // Longer only if the clock was set back.
        if (rest > 0 && rest <= pollEvery) { await pause(rest, signal); continue; }
        const works = await waitOnce(signal);
        if (signal.aborted) return;
        // Not all browsers come back at the same moment after the server restarts.
        if (works) waitFailures = 0; else if (++waitFailures < maxWaitFailures) await pause(firstRetry * waitFailures * (0.5 + random()), signal);
      }
    };
    // Other visible tabs stand in line, and one of them takes over at once.
    void (locks ? locks.request('soloboard-sync-wait', { signal }, loop) : loop()).catch(() => undefined).then(() => { if (waiting === mine) waiting = null; });
  }

  const schedulePoll = () => {
    timers.clear(pollTimer);
    const due = () => shared.checkedAt + (shared.problem && isPause(shared.problem.code) ? pollPausedEvery : pollEvery) - time();
    pollTimer = timers.set(() => {
      if (signals.visible() && due() <= 0) background(true);
      watch();
      schedulePoll();
    }, Math.min(Math.max(due(), 1_000), pollEvery));
  };

  const onSignal = (signal: SyncSignal) => {
    if (signal === 'offline') { unwatch(); publish(); return; }
    if (signal === 'hidden') { unwatch(); const data = own(); if (data && isDirty(data.sync)) background(false); return; }
    // A wait from before may hang on a connection that is gone.
    if (signal === 'online') unwatch();
    // One more try, if waiting did not work.
    if (signal !== 'focus') waitFailures = Math.min(waitFailures, maxWaitFailures - 1);
    // The connection is back, or may be: no reason to wait any longer.
    if (signal === 'online' || shared.problem?.code === 'offline') shared = { ...shared, failures: 0, retryAt: 0 };
    publish();
    // Focus and visibility arrive together, and moving between windows is no reason to ask each time.
    if (signal === 'online' || time() - shared.checkedAt > 2_000) background(true);
    watch();
  };
  let seenRevision = -1, changedAt = -Infinity;
  const onStore = () => {
    const data = own();
    if (data && data.revision !== seenRevision && isDirty(data.sync)) {
      schedulePush(time() - changedAt >= quiet ? singlePushDelay : pushDelay);
      changedAt = time();
    }
    seenRevision = data?.revision ?? -1;
    publish();
  };
  const onMessage = (value: unknown) => {
    const message = value as Message;
    if (message?.account !== account) return;
    if (message.type === 'hello') { if (shared.checkedAt) post({ type: 'status', account, shared }); }
    else if (message.type === 'status') { blockedSince = null; shared = message.shared; publish(); watch(); }
  };

  let leave: (() => void)[] = [];
  const start = () => {
    if (started) return;
    started = true;
    session++;
    leave = [store.subscribe(onStore), signals.subscribe(onSignal), ...(channel ? [channel.listen(onMessage)] : [])];
    shared = { ...shared, problem: null, failures: 0, retryAt: 0 };
    seenRevision = own()?.revision ?? -1;
    post({ type: 'hello', account });
    publish();
    schedulePoll();
    background(true);
  };
  const stop = () => {
    if (!started) return;
    started = false;
    session++;
    transferring = false;
    unwatch();
    leave.forEach(run => run());
    [retryTimer, pushTimer, pollTimer].forEach(timers.clear);
    publish();
  };

  const assertReady = () => {
    if (!started) throw new SyncError('stopped');
    if (!signals.online()) throw new SyncError('offline', 'There is no connection.');
  };
  // For what the person asked for: waits for other tabs, and rejects if it does not work.
  const requested = <T>(job: () => Promise<T>) => inTurn(async () => {
    assertReady();
    let result: { value: T } | undefined;
    try { await alone(async () => { result = { value: await job() }; }, true); }
    catch (error) { throw asSyncError(error); }
    finally { setTransferring(false); }
    return result!.value;
  });

  // A copy created without an answer, so that trying again recognises it.
  let created: { device: string; id: string; sent: Board } | null = null;
  const turnOn = async (mode: EnableMode) => {
    store.refresh();
    const { mode: storage, data } = store.snapshot();
    if (storage !== 'stored') throw new SyncError('storage', 'This browser cannot keep synced tasks.');
    const assertOff = ({ sync }: LocalData) => { if (sync) throw new SyncError(sync.account === account ? 'already-on' : 'other-account'); };
    assertOff(data);
    setTransferring(true);
    const look = () => during(answer(transport.get({ copyId: '', knownRevision: 0 })));
    let copy = await look();
    let clashes: Clash[] = [];
    if (mode === 'create' && copy.state !== 'current') {
      const sent = inOrder(data), device = createId(), id = createId(), uploads = withUpload([], device, id);
      const upload = await prepare(sent, uploads);
      created = { device, id, sent };
      try {
        const { copyId, revision } = await during(answer(transport.put({ copyId: '', baseRevision: 0, ...upload })));
        await during(store.rewrite(latest => { assertOff(latest); return { ...inOrder(latest), sync: matched({ copyId, revision, changed: {}, device }, revision, uploads, changesSince(sent, latest)) }; }));
        created = null;
        return;
      } catch (error) {
        if (!(error instanceof TransportError && error.code === 'outdated')) throw error;
        copy = await look();
      }
    }
    if (copy.state !== 'current') throw new SyncError('missing', 'There are no synced tasks.');
    const { copyId, revision } = copy, { board: remote, uploads } = await open(copy);
    const mine = created && uploads.some(([device, id]) => device === created!.device && id === created!.id) ? created : null;
    if (mode === 'create' && !mine) throw new SyncError('exists', 'There are synced tasks already.');
    const device = mine?.device ?? createId();
    await during(store.rewrite(latest => {
      assertOff(latest);
      if (mode === 'download' && !isEmpty(latest)) throw new SyncError('not-empty', 'This browser has tasks by now.');
      const combined = mode === 'synced-only' ? { board: inOrder(remote), clashes: [] } : mode === 'browser-only' ? { board: inOrder(latest), clashes: [] } : combine(mine?.sent ?? null, latest, remote);
      clashes = combined.clashes;
      return { ...combined.board, sync: matched({ copyId, revision, changed: {}, device }, revision, uploads, changesSince(remote, combined.board)) };
    }));
    created = null;
    addClashes(clashes);
  };
  // The damaged tasks are only replaced once the copy has arrived and could be read.
  const recover = () => requested(async () => {
    setTransferring(true);
    const copy = await during(answer(transport.get({ copyId: '', knownRevision: 0 })));
    if (copy.state !== 'current') throw new SyncError('missing', 'There are no synced tasks.');
    const { board, uploads } = await open(copy);
    await during(store.recover({ ...inOrder(board), sync: matched({ copyId: copy.copyId, revision: copy.revision, changed: {}, device: createId() }, copy.revision, uploads, {}) }));
    share({ ended: false, clashes: [] });
    succeeded();
  });
  const enable = (mode: EnableMode) => requested(async () => {
    await turnOn(mode);
    share({ ended: false });
    succeeded();
    // It is on now. If sending the rest fails, that is tried again like any other change.
    try { await exchange(false); succeeded(); } catch (error) { failed(asSyncError(error)); }
  });

  const exchangeNow = async (check: boolean) => {
    assertReady();
    await attempt(() => exchange(check), true);
    if (!latestOwn()) throw new SyncError('ended', 'The synced tasks were deleted.');
  };
  const assertOwn = () => {
    const { data } = store.snapshot();
    if (data.sync && data.sync.account !== account) throw new SyncError('other-account');
  };

  return {
    start, stop,
    status: () => status,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    // What the account has online, for choosing how to turn sync on.
    inspect: (): Promise<CopyInfo> => requested(async () => {
      const copy = await during(answer(transport.get({ copyId: '', knownRevision: 0 })));
      if (copy.state !== 'current') return { exists: false };
      const { board } = await open(copy);
      return { exists: true, projects: board.projects.length, tasks: board.tasks.length, notes: board.notes.length, updatedAt: copy.updatedAt };
    }),
    enable, recover,
    // Also for data that is synced with another account.
    disable: async () => {
      await store.rewrite(({ projects, tasks, notes, sync }) => sync ? { projects, tasks, notes } : null);
      share({ problem: null, failures: 0, retryAt: 0, clashes: [], ended: false });
    },
    // Turns sync off on every device. Every browser keeps its tasks.
    deleteCopy: () => requested(async () => {
      await during(answer(transport.delete()));
      if (latestOwn()) await during(store.rewrite(data => own(data) ? { projects: data.projects, tasks: data.tasks, notes: data.notes } : null));
      share({ problem: null, failures: 0, retryAt: 0, clashes: [] });
    }),
    syncNow: () => inTurn(async () => {
      assertOwn();
      if (!latestOwn()) throw new SyncError('off');
      await exchangeNow(true);
    }),
    flush: () => inTurn(async () => {
      assertOwn();
      const data = latestOwn();
      if (!data) return;
      const unanswered = !!data.sync.sending?.length;
      if (isDirty(data.sync) || unanswered) await exchangeNow(unanswered);
    }),
    useOther: async (clash: Clash) => {
      await store.change((board, at) => useOtherValue(board, at, clash));
      share({ clashes: shared.clashes.filter(other => JSON.stringify(other) !== JSON.stringify(clash)) });
    },
    dismissClashes: () => share({ clashes: [] }),
    dismissEnded: () => share({ ended: false }),
    forgetNotices: () => share({ clashes: [], ended: false }),
  };
}
export type SyncEngine = ReturnType<typeof createSyncEngine>;
