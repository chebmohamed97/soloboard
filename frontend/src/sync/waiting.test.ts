import { expect, test } from 'bun:test';
import { content, randomFrom, World, type Tab } from './testing';
import { TransportError, type RemoteNews } from './transport';

// Whatever goes wrong with waiting for changes, polling must go on as if there
// were no waiting. Here only that call misbehaves, in random ways.
//   SYNC_FIRST=1234 SYNC_SEEDS=1 bun test src/sync/waiting.test.ts
declare const process: { env: Record<string, string | undefined> };
const seeds = Number(process.env.SYNC_SEEDS ?? 200), first = Number(process.env.SYNC_FIRST ?? 1);
const second = 1000;

async function run(seed: number) {
  const world = new World(seed), random = randomFrom(seed * 104729 + 7);
  const below = (n: number) => Math.floor(random() * n), chance = (p: number) => random() < p;
  const create = (tab: Tab, title: string) => tab.store.createTask({ projectId: 'workspace', title, description: '', status: 'todo', subtasks: [] });
  // Some have a browser without locks, or several tabs.
  const open = () => { const tab = world.device().open(chance(0.2) ? { locks: undefined } : {}); tab.engine.start(); return tab; };
  const writer = open(), reader = open();
  const others = chance(0.3) ? [reader.device.open()] : [];
  others.forEach(tab => tab.engine.start());
  await create(writer, 'First');
  void writer.engine.enable('create');
  await world.clock.advance(second);
  void reader.engine.enable('download');
  await world.clock.advance(second);

  // Usually one fault for a whole run, because then failures follow each other.
  const kinds = 9, usual = below(kinds), mixed = chance(0.3);
  const honest = world.server.wait.bind(world.server);
  world.fate = kind => {
    const fault = mixed ? below(kinds) : usual;
    if (kind !== 'wait') return { there: 50, back: 50 };
    return { there: 50, back: fault === 1 ? below(40) * second : 50, ...(fault === 2 ? { lost: 'request' as const } : fault === 3 ? { lost: 'answer' as const } : fault === 4 ? { error: new TransportError('limited') } : {}) };
  };
  world.server.wait = (request, answer) => {
    const fault = mixed ? below(kinds) : usual;
    const lies: RemoteNews[] = [
      { state: 'none' }, { state: 'unchanged', keyId: 'key-1' }, { state: 'unchanged', keyId: '' },
      { state: 'current', copyId: request.copyId, revision: below(1000) }, { state: 'current', copyId: 'other', revision: NaN },
    ];
    // Says something wrong, at once or later.
    if (fault === 5) answer(lies[below(lies.length)]);
    else if (fault === 6) world.clock.set(() => answer(lies[below(lies.length)]), below(24) * second);
    // Something in between cuts the connection.
    else if (fault === 7) {
      const cut = Promise.reject(new TransportError('offline'));
      cut.catch(() => undefined);
      world.clock.set(() => answer(cut as unknown as RemoteNews), below(15) * second);
    }
    // Never tells what changed.
    else if (fault === 8) world.clock.set(() => answer({ state: 'unchanged', keyId: 'key-1' }), 18 * second);
    else honest(request, answer);
  };

  const checks: number[] = [world.clock.time], get = world.server.get.bind(world.server);
  world.server.get = request => { if (world.server.asking!.device === reader.device) checks.push(world.clock.time); return get(request); };
  const begun = world.clock.time;
  for (let i = 0; i < 15; i++) {
    const title = `t${i}`;
    await create(writer, title);
    if (chance(0.2)) { reader.setVisible(false); reader.setVisible(true); }
    let waited = 0;
    while (!reader.store.snapshot().data.tasks.some(t => t.title === title)) {
      await world.clock.advance(second);
      // Two seconds before sending, twenty until the next poll, and the requests.
      if (++waited > 24) throw new Error(`${title} took too long to arrive`);
    }
    await world.clock.advance(below(30) * second);
  }
  await world.clock.advance(25 * second);
  checks.push(world.clock.time);
  const longest = Math.max(...checks.slice(1).map((at, i) => at - checks[i]));
  if (longest > 21.5 * second) throw new Error(`${longest / 1000} seconds without a check`);
  // Three a minute from polling, and a few for each change and each time waiting is tried again.
  const minutes = (world.clock.time - begun) / 60_000;
  if (checks.length > minutes * 6 + 15 * 4) throw new Error(`${checks.length} checks in ${minutes} minutes`);
  expect(content(reader.device.data())).toBe(content(writer.device.data()));
  expect([reader.engine.status().phase, writer.engine.status().phase]).toEqual(['idle', 'idle']);
}

// In parts, because a single test may only take a few seconds.
const part = 50;
for (let from = first; from < first + seeds; from += part) {
  const to = Math.min(from + part, first + seeds);
  test(`broken waits never delay polling, runs ${from} to ${to - 1}`, async () => {
    for (let seed = from; seed < to; seed++) {
      try { await run(seed); }
      catch (error) { console.error(`Failed with seed ${seed}.`); throw error; }
    }
  });
}
