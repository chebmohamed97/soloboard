import { describe, expect, test } from 'bun:test';
import type { SyncSignal } from '../sync/engine';
import { Clock, settle } from '../sync/testing';
import { createConnection, settledAfter, type AgentCall } from './connection';

type Waiting = { secret: string; resolve: (call?: AgentCall) => void; reject: (error: Error) => void };

// A browser with tabs that share a secret and a lock, and a server that keeps them waiting.
function setup() {
  const clock = new Clock();
  const world = {
    clock, secret: 'one' as string | undefined, online: true, down: false, quick: false,
    waiting: [] as Waiting[], attempts: 0, answers: [] as [string, string, string][],
    handling: async (call: AgentCall) => ({ text: `did ${call.tool}`, isError: false }),
  };
  const secretListeners = new Set<() => void>(), signalListeners = new Set<(signal: SyncSignal) => void>(), channels = new Set<(message: unknown) => void>();
  let turn: Promise<unknown> = Promise.resolve();
  const open = () => {
    let hear: (message: unknown) => void = () => {};
    const connection = createConnection({
      secret: () => world.secret, onSecret: listener => { secretListeners.add(listener); },
      alone: (signal, run) => { const mine = turn.then(() => signal.aborted ? undefined : run()); turn = mine.catch(() => undefined); return mine; },
      transport: {
        wait: (secret, signal) => new Promise((resolve, reject) => {
          world.attempts++;
          if (world.down) { reject(new Error('unreachable')); return; }
          if (world.quick) { resolve(undefined); return; }
          const entry: Waiting = { secret, resolve, reject };
          world.waiting.push(entry);
          const leave = () => { world.waiting = world.waiting.filter(w => w !== entry); clock.clear(timer); };
          const timer = clock.set(() => { leave(); resolve(undefined); }, 25_000);
          entry.resolve = call => { leave(); resolve(call); };
          signal.addEventListener('abort', () => { leave(); reject(new Error('aborted')); });
        }),
        answer: async (secret, id, { text }) => { world.answers.push([secret, id, text]); },
      },
      run: call => world.handling(call),
      signals: { online: () => world.online, visible: () => true, subscribe: listener => { signalListeners.add(listener); return () => {}; } },
      timers: clock, now: () => new Date(clock.time),
      channel: { post: message => channels.forEach(listener => { if (listener !== hear) listener(message); }), listen: listener => { hear = listener; channels.add(listener); return () => {}; } },
    });
    connection.start();
    return connection;
  };
  return {
    world, clock, open,
    change: (secret?: string) => { world.secret = secret; secretListeners.forEach(listener => listener()); return settle(); },
    signal: (signal: SyncSignal) => { signalListeners.forEach(listener => listener(signal)); return settle(); },
  };
}
const call = (id: string): AgentCall => ({ id, tool: 'list_tasks', arguments: '{}' });

describe('the connection', () => {
  test('asks nothing while no agent is connected', async () => {
    const { world, clock, open, change } = setup();
    world.secret = undefined;
    open();
    await clock.advance(120_000);
    expect(world.attempts).toBe(0);
    await change('one');
    expect(world.waiting).toMatchObject([{ secret: 'one' }]);
  });

  test('answers calls one after the other, and keeps waiting', async () => {
    const { world, clock, open } = setup();
    const tab = open();
    await settle();
    for (const id of ['a', 'b']) { world.waiting[0].resolve(call(id)); await settle(); }
    expect(world.answers).toEqual([['one', 'a', 'did list_tasks'], ['one', 'b', 'did list_tasks']]);
    expect(tab.state()).toBe('connected');
    const { attempts } = world;
    await clock.advance(50_000);
    expect(world.waiting).toHaveLength(1);
    expect(world.attempts).toBe(attempts + 2);
  });

  test('waits longer after each failure, and tries at once when the tab is shown', async () => {
    const { world, clock, open, signal } = setup();
    world.down = true;
    const tab = open();
    await clock.advance(0);
    expect(tab.state()).toBe('unreachable');
    await clock.advance(7_000);
    expect(world.attempts).toBe(4);
    await clock.advance(600_000);
    const { attempts } = world;
    expect(attempts).toBeLessThanOrEqual(20);
    world.down = false;
    await signal('visible');
    expect(world.attempts).toBe(attempts + 1);
    await clock.advance(settledAfter);
    expect(tab.state()).toBe('connected');
  });

  test('stops while offline, and goes on afterwards', async () => {
    const { world, clock, open, signal } = setup();
    const tab = open();
    await clock.advance(settledAfter);
    world.online = false;
    await signal('offline');
    expect(tab.state()).toBe('unreachable');
    const { attempts } = world;
    await clock.advance(300_000);
    expect(world.attempts).toBe(attempts);
    world.online = true;
    await signal('online');
    expect(world.waiting).toHaveLength(1);
  });

  test('does not fight with another browser that has the same secret', async () => {
    const { world, clock, open } = setup();
    world.quick = true;
    open();
    await clock.advance(60_000);
    expect(world.attempts).toBeLessThanOrEqual(7);
  });

  test('a new access code or disconnecting ends the old one at once', async () => {
    const { world, clock, open, change } = setup();
    open();
    await settle();
    let finish = () => {};
    world.handling = () => new Promise(resolve => { finish = () => resolve({ text: 'secret', isError: false }); });
    world.waiting[0].resolve(call('a'));
    await settle();
    await change('two');
    finish();
    await settle();
    expect(world.answers).toEqual([]);
    expect(world.waiting).toMatchObject([{ secret: 'two' }]);
    await change(undefined);
    await clock.advance(120_000);
    expect(world.waiting).toEqual([]);
  });

  test('a tool that hangs does not block the next call', async () => {
    const { world, clock, open } = setup();
    open();
    await settle();
    world.handling = () => new Promise(() => {});
    world.waiting[0].resolve(call('a'));
    await clock.advance(25_000);
    expect(world.answers[0][2]).toContain('in time');
    expect(world.waiting).toHaveLength(1);
  });

  test('one tab waits, and the others show the same state', async () => {
    const { world, clock, open } = setup();
    const first = open(), second = open();
    await clock.advance(settledAfter);
    const third = open();
    expect(world.waiting).toHaveLength(1);
    expect([first, second, third].map(tab => tab.state())).toEqual(['connected', 'connected', 'connected']);
  });
});
