import { expect, test } from 'bun:test';
import { nextColor } from '../domain/columns';
import * as edits from '../store/edits';
import { readBoard, workspaceId } from '../store/schema';
import type { Board, StoredTask, Subtask } from '../domain/types';
import { content, randomFrom, settle, World, type Device, type Tab } from './testing';
import { TransportError } from './transport';

// Several devices do random things to the same tasks over a bad connection.
// Afterwards all of them must agree, and only the documented rules may have
// dropped anything. To look for rarer problems, or to repeat a failed run:
//   SYNC_SEEDS=100000 bun test src/sync/simulation.test.ts
//   SYNC_FIRST=1234 SYNC_SEEDS=1 bun test src/sync/simulation.test.ts
declare const process: { env: Record<string, string | undefined> };
const seeds = Number(process.env.SYNC_SEEDS ?? 2000), first = Number(process.env.SYNC_FIRST ?? 1);

const second = 1000;

// What was done to one field. Every value is used once, so it stands for its edit.
type Field = { by: Set<Device>; last: string; edits: Map<string, { from: string }>; reused: boolean };
type Facts = { deletedBy: Set<Device>; seenAtDeletion: Set<string>; undone: boolean; editedBy: Set<Device>; fields: Map<string, Field>; steps: Set<string>; deletedSteps: Set<string> };

async function simulate(seed: number) {
  const world = new World(seed), random = randomFrom(seed * 7919 + 13);
  const below = (n: number) => Math.floor(random() * n), chance = (p: number) => random() < p;
  const pick = <T>(items: T[]): T | undefined => items[below(items.length)];
  // Often the same few, so that devices get in each other's way.
  const target = (tasks: StoredTask[]) => chance(0.5) ? tasks[below(Math.min(2, tasks.length))] : pick(tasks);
  // In some runs a device turns sync off and on again, which forgets what was deleted.
  const rejoins = chance(0.2);
  // In some runs one device alone creates and moves, and none deletes, so that its columns must win exactly.
  const oneMover = !rejoins && chance(0.2);
  // In some runs columns are edited too, which can move tasks that nobody else touched.
  const editsColumns = !oneMover && chance(0.3);
  const reloads = chance(0.5);
  const badness = random() * 0.35;
  // Some have a server on which browsers cannot wait for changes.
  if (chance(0.2)) world.server.canWait = false;
  const facts = new Map<string, Facts>(), reported = new Set<string>();
  let count = 0, kills = 0;
  const unique = () => `v${++count}`;
  const factsOf = (id: string) => {
    if (!facts.has(id)) facts.set(id, { deletedBy: new Set(), seenAtDeletion: new Set(), undone: false, editedBy: new Set(), fields: new Map(), steps: new Set(), deletedSteps: new Set() });
    return facts.get(id)!;
  };
  const edited = (device: Device, id: string, field: string, from: string, to: string, reused = false) => {
    const { fields, editedBy } = factsOf(id);
    if (!fields.has(field)) fields.set(field, { by: new Set(), last: '', edits: new Map(), reused: false });
    const entry = fields.get(field)!;
    entry.by.add(device); entry.last = to; entry.edits.set(to, { from }); entry.reused ||= reused;
    editedBy.add(device);
  };

  // Some have a browser without locks, where their tabs get in each other's way.
  const unlocked = new Set<Device>();
  const open = (device: Device) => {
    const tab = device.open(unlocked.has(device) ? { locks: undefined } : {});
    tab.engine.subscribe(() => tab.engine.status().clashes.forEach(c => reported.add(`${c.id} ${c.subtaskId ?? c.field} ${c.other}`)));
    tab.engine.start();
    return tab;
  };
  const devices = Array.from({ length: pick([2, 2, 3, 4])! }, () => world.device(chance(0.3) ? below(600) * second - 300 * second : below(2000) - 1000));

  devices.forEach(device => { if (chance(0.2)) unlocked.add(device); });

  const undos: { device: Device; removed: Board }[] = [];
  const act = async (tab: Tab) => {
    const { device } = tab, moves = !oneMover || device === devices[0];
    const change = (apply: (board: Board, now: string) => Board) => tab.store.change((board, now) => ({ board: apply(board, now), result: undefined }));
    const swap = (board: Board, task: StoredTask, next: StoredTask) => ({ ...board, tasks: board.tasks.map(t => t === task ? next : t) });
    const remove = (board: Board, removed: Board) => {
      for (const item of [...removed.projects, ...removed.tasks].filter(item => !board.projects.some(p => p === item))) {
        const known = factsOf(item.id);
        known.deletedBy.add(device);
        known.seenAtDeletion.add('title' in item ? item.title : item.name);
      }
      undos.push({ device, removed });
      return board;
    };
    const kind = below(100);
    if (editsColumns && chance(0.12)) await change((board, now) => {
      const project = pick(board.projects)!, { columns } = project, one = pick(columns)!, what = below(5);
      let next = columns;
      if (what === 0) next = columns.map(c => c === one ? { ...c, name: unique() } : c);
      else if (what === 1 && columns.length < 12) next = [...columns, { id: world.createId(), name: unique(), color: nextColor(columns), done: false }];
      else if (what === 2) next = [...columns.filter(c => c !== one), one];
      else if (what === 3) next = columns.map(c => ({ ...c, done: c === one && !c.done }));
      else next = columns.filter(c => c !== one);
      if (!next.some(c => !c.done)) return board;
      const to = pick(next)!.id;
      board.tasks.forEach(t => { if (t.projectId === project.id && t.status === one.id) factsOf(t.id).editedBy.add(device); });
      return edits.updateColumns(board, now, { id: project.id, before: columns, columns: next, moves: { [one.id]: to } }).board;
    });
    else if (kind < 14 && moves) await change((board, now) => {
      const project = pick(board.projects)!;
      const { board: next, result } = edits.createTask(board, now, { projectId: project.id, title: unique(), description: '', status: pick(project.columns)!.id, subtasks: [] });
      const id = world.createId();
      factsOf(id).fields.set('title', { by: new Set([device]), last: result.title, edits: new Map([[result.title, { from: '' }]]), reused: false });
      return swap(next, result, { ...result, id });
    });
    else if (kind < 19 && moves) await change((board, now) => {
      const { board: next, result } = edits.createProject(board, now, unique()), id = world.createId();
      factsOf(id).fields.set('name', { by: new Set([device]), last: result.name, edits: new Map([[result.name, { from: '' }]]), reused: false });
      return { ...next, projects: next.projects.map(p => p === result ? { ...p, id } : p) };
    });
    else if (kind < 22) await change((board, now) => {
      const project = pick(board.projects.filter(p => p.id !== workspaceId)), name = unique();
      if (!project) return board;
      edited(device, project.id, 'name', project.name, name);
      return edits.renameProject(board, now, project.id, name).board;
    });
    else if (kind < 25 && !oneMover) await change(board => {
      const project = pick(board.projects.filter(p => p.id !== workspaceId));
      if (!project) return board;
      const { board: next, result } = edits.deleteProject(board, project.id);
      return remove(next, result);
    });
    else if (kind < 45) await change((board, now) => {
      const task = target(board.tasks);
      if (!task) return board;
      const field = pick(['title', 'title', 'description', 'due'] as const)!;
      const value = field === 'due' ? new Date(Date.UTC(2030, 0, ++count)).toISOString().slice(0, 10) : unique();
      edited(device, task.id, field, task[field] ?? '', value);
      return edits.updateTask(board, now, { id: task.id, title: task.title, description: task.description, due: task.due, status: task.status, version: task.version, [field]: value }).board;
    });
    else if (kind < 60) await change((board, now) => {
      const task = target(board.tasks);
      if (!task) return board;
      const known = factsOf(task.id), step = pick(task.subtasks), what = below(4);
      let subtasks: Subtask[];
      if (!step || what === 0) {
        const added = { id: world.createId(), title: unique(), done: false };
        known.steps.add(added.id);
        subtasks = [...task.subtasks, added];
      } else if (what === 1) {
        const title = unique();
        edited(device, task.id, step.id, step.title, title);
        subtasks = task.subtasks.map(s => s === step ? { ...s, title } : s);
      } else if (what === 2) {
        subtasks = task.subtasks.map(s => s === step ? { ...s, done: !s.done } : s);
        edited(device, task.id, `${step.id} done`, String(step.done), String(!step.done), true);
      } else {
        known.deletedSteps.add(step.id);
        subtasks = task.subtasks.filter(s => s !== step);
      }
      known.editedBy.add(device);
      return edits.updateSubtasks(board, now, task.id, subtasks, task.version).board;
    });
    else if (kind < 80 && moves) await change((board, now) => {
      const task = target(board.tasks);
      if (!task) return board;
      const status = chance(0.6) ? task.status : pick(board.projects.find(p => p.id === task.projectId)!.columns)!.id;
      const seen = edits.columnOf(board.tasks, task.projectId, status).map(t => t.id).filter(id => id !== task.id);
      seen.splice(below(seen.length + 1), 0, task.id);
      if (status !== task.status) edited(device, task.id, 'status', task.status, status, true);
      factsOf(task.id).editedBy.add(device);
      return edits.placeTask(board, now, task.id, status, seen).board;
    });
    else if (kind < 88 && !oneMover) await change(board => {
      const task = target(board.tasks);
      if (!task) return board;
      const { board: next, result } = edits.deleteTasks(board, t => t === task);
      return remove(next, result);
    });
    else if (kind < 91) {
      const undo = undos[undos.length - 1];
      if (undo?.device !== device) return;
      undos.pop();
      await change(board => {
        [...undo.removed.projects, ...undo.removed.tasks].forEach(item => { if (item.id !== workspaceId) factsOf(item.id).undone = true; });
        return edits.restore(board, undo.removed).board;
      });
    } else if (kind < 95) {
      const clash = pick(tab.engine.status().clashes);
      if (!clash || (clash.field === 'status' && !moves)) return;
      await tab.engine.useOther(clash).then(() => clash.field === 'columns' ? undefined : edited(device, clash.id, clash.subtaskId ?? clash.field, clash.chosen, clash.other, true), () => undefined);
    } else if (rejoins && kind < 98 && tab.store.snapshot().data.sync) {
      await tab.engine.disable();
      tab.engine.enable('combine').catch(() => undefined);
    }
  };

  // Turning sync on, some with tasks of their own.
  for (const [i, device] of devices.entries()) {
    const tab = open(device);
    if (!oneMover || i === 0) for (let n = below(6); n > 0; n--) { await act(tab); world.clock.time += below(5000); }
    void tab.engine.enable(i === 0 ? 'create' : 'combine').catch(error => { throw error; });
    await world.clock.advance(second);
    if (tab.engine.status().phase === 'off') throw new Error('sync was not turned on');
    if (chance(unlocked.has(device) ? 0.7 : 0.2)) open(device);
  }

  world.fate = () => {
    const slow = chance(0.05) ? 70 * second : chance(0.3) ? 3 * second : 200;
    const fate = { there: below(slow), back: below(slow) };
    if (!chance(badness)) return fate;
    return pick([{ ...fate, lost: 'request' as const }, { ...fate, lost: 'answer' as const }, { ...fate, lost: 'answer' as const }, { ...fate, error: new TransportError('limited') }])!;
  };
  world.packTime = () => chance(0.5) ? below(300) : 0;
  for (let n = 8 + below(24); n > 0; n--) {
    const device = pick(devices)!, tab = pick(device.tabs)!, what = below(100);
    if (what < 72) await act(tab);
    else if (what < 82) device.setOnline(!device.online);
    else if (what < 87 && reloads) { kills++; tab.kill(); open(device); }
    else if (what < 91) tab.setVisible(!tab.visible);
    else tab.signal('focus');
    await settle();
    // Often short, to meet requests half way.
    await world.clock.advance(below(pick([50, 300, 3 * second, 30 * second])!));
  }

  // Everything works again. In between, late requests still arrive.
  world.fate = () => ({ there: 20, back: 20 });
  const order = (board: Board) => JSON.stringify(board.projects.flatMap(p => p.columns.map(({ id: status }) => [p.id, status, ...edits.columnOf(board.tasks, p.id, status).map(t => t.id)])).filter(c => c.length > 2).sort());
  const moverOrder = order(devices[0].data());
  for (const device of devices) for (const tab of device.tabs) {
    device.online = true; tab.visible = true;
    tab.signal('online');
    if (rejoins && !device.data().sync) tab.engine.enable('combine').catch(() => undefined);
  }
  await world.clock.advance(110 * second);

  const { server } = world, final = server.board();
  for (const device of devices) {
    expect(content(device.data())).toBe(content(final));
    readBoard(device.data());
    expect(device.data().sync?.changed).toEqual({});
    expect(device.data().sync?.revision).toBe(server.copy!.revision);
    for (const tab of device.tabs) {
      expect([tab.engine.status().phase, tab.engine.status().waiting]).toEqual(['idle', false]);
      expect(content(tab.store.snapshot().data)).toBe(content(final));
    }
  }
  if (oneMover) expect(order(final)).toBe(moverOrder);

  const items = new Map([...final.projects, ...final.tasks].map(item => [item.id, item]));
  for (const id of items.keys()) if (id !== workspaceId && !facts.has(id)) throw new Error(`${id} came from nowhere`);
  for (const [id, known] of facts) {
    const item = items.get(id), { deletedBy, undone, fields } = known;
    const says = (what: string) => new Error(`${id}: ${what}`);
    if (!item && !deletedBy.size) throw says('was lost, and nobody deleted it');
    if (rejoins) continue;
    const text = fields.get('title') ?? fields.get('name')!;
    const isParent = (field: Field, value: string) => [...field.edits.values()].some(e => e.from === value);
    if (!item) {
      // Somebody must have deleted it knowing the latest text, unless that text
      // lost to another edit before, which was then said.
      const latest = [...text.edits.keys()].filter(value => !isParent(text, value));
      if (!undone && !text.reused && !latest.some(value => known.seenAtDeletion.has(value) || reported.has(`${id} ${text === fields.get('title') ? 'title' : 'name'} ${value}`))) throw says('was deleted although it was edited elsewhere');
      continue;
    }
    if (deletedBy.size) {
      const [deleter] = deletedBy;
      if (!editsColumns && !undone && 'title' in item && deletedBy.size === 1 && [...known.editedBy].every(device => device === deleter)) throw says('came back although only its deleter ever changed it');
      continue;
    }
    const task = 'title' in item ? item : null;
    if (task) {
      const expected = [...known.steps].filter(step => !known.deletedSteps.has(step)).sort();
      expect(task.subtasks.map(s => s.id).sort()).toEqual(expected);
    }
    for (const [name, field] of fields) {
      const [stepId, done] = name.split(' '), step = task?.subtasks.find(s => s.id === stepId);
      if (stepId.startsWith('id-') && !step) continue;
      if (name === 'status' && editsColumns) continue;
      const value = step ? done ? String(step.done) : step.title : String((item as unknown as Record<string, unknown>)[name] ?? '');
      if (field.by.size === 1 && value !== field.last) throw says(`${name} is ${value}, but its only editor left it at ${field.last}`);
      if (field.reused) continue;
      if (isParent(field, value)) throw says(`${name} went back to ${value}, which was replaced knowingly`);
      if (!field.edits.has(value)) throw says(`${name} is ${value}, which nobody wrote`);
      for (const other of field.edits.keys()) {
        if (other !== value && !isParent(field, other) && !kills && !reported.has(`${id} ${name} ${other}`)) throw says(`${name} lost ${other} without saying so`);
      }
    }
  }
  return { puts: server.puts, reported: reported.size, kept: items.size };
}

// In parts, because a single test may only take a few seconds.
const part = 250;
for (let from = first; from < first + seeds; from += part) {
  const to = Math.min(from + part, first + seeds);
  test(`random runs ${from} to ${to - 1}`, async () => {
    const total = { puts: 0, reported: 0, kept: 0 };
    for (let seed = from; seed < to; seed++) {
      try {
        const result = await simulate(seed);
        total.puts += result.puts; total.reported += result.reported; total.kept += result.kept;
      } catch (error) {
        console.error(`Failed with seed ${seed}. Repeat it with: SYNC_FIRST=${seed} SYNC_SEEDS=1 bun test src/sync/simulation.test.ts`);
        throw error;
      }
    }
    // Makes sure that enough happens for this to mean something.
    if (to - from === part) for (const [what, atLeast] of [[total.puts, 3], [total.reported, 0.1], [total.kept, 2]]) expect(what).toBeGreaterThan(atLeast * part);
  });
}
