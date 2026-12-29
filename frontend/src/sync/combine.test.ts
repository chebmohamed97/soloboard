import { describe, expect, test } from 'bun:test';
import { defaultColumns } from '../domain/columns';
import { columnOf, deleteTasks, placeTask, setStatus } from '../store/edits';
import { sameBoard, type SyncState } from '../store/local';
import { emptyBoard, readBoard } from '../store/schema';
import { at, note, project, task } from '../store/testing';
import type { Board, Column, Note, StoredProject, StoredTask } from '../domain/types';
import { changesSince, combine, combineSynced, inOrder, useOtherValue, withOriginals, type Clash } from './combine';
import { content, randomFrom } from './testing';

const [workspace] = emptyBoard().projects;
const board = (tasks: StoredTask[] = [], projects: StoredProject[] = []): Board => ({ projects: [workspace, ...projects], tasks, notes: [] });
const step = (id: string, title = `Step ${id}`, done = false) => ({ id, title, done });
const ids = (items: { id: string }[]) => items.map(item => item.id);
const column = (b: Board, status: StoredTask['status'] = 'todo', projectId = 'workspace') => ids(columnOf(b.tasks, projectId, status));
const reported = (clashes: Clash[]) => clashes.map(c => [c.kind, c.id, c.field, c.chosen, c.other]);

// Combines both ways round, which must give the same.
function both(base: Board | null, a: Board, b: Board) {
  const one = combine(base, a, b), two = combine(base, b, a);
  expect(content(two.board)).toBe(content(one.board));
  const sorted = (clashes: Clash[]) => clashes.map(c => JSON.stringify(c)).sort();
  expect(sorted(two.clashes)).toEqual(sorted(one.clashes));
  readBoard(one.board);
  return one;
}
const only = (base: Board | null, a: StoredTask, b: StoredTask) => { const { board: result, clashes } = both(base, board([a]), board([b])); return { task: result.tasks[0], clashes }; };

describe('each row of the table', () => {
  const start = board([task('a', { subtasks: [step('1'), step('2')] }), task('b', { order: 1 })], [project('p')]);
  const change = (id: string, edit: Partial<StoredTask>): Board => ({ ...start, tasks: start.tasks.map(t => t.id === id ? { ...t, ...edit } : t) });

  test('different tasks: both changes', () => {
    const { board: result, clashes } = both(start, change('a', { title: 'A', updatedAt: at(1) }), change('b', { title: 'B', updatedAt: at(2) }));
    expect(result.tasks.map(t => t.title)).toEqual(['A', 'B']);
    expect(clashes).toEqual([]);
  });
  test('different fields of one task: both changes', () => {
    const { board: result, clashes } = both(start, change('a', { title: 'A', updatedAt: at(1) }), change('a', { description: 'More', due: '2026-07-01', updatedAt: at(2) }));
    expect([result.tasks[0].title, result.tasks[0].description, result.tasks[0].due, result.tasks[0].updatedAt]).toEqual(['A', 'More', '2026-07-01', at(2)]);
    expect(clashes).toEqual([]);
  });
  test('sub-tasks of one task: one by one', () => {
    const { board: result, clashes } = both(start,
      change('a', { subtasks: [step('1', 'Renamed'), step('2'), step('3')], updatedAt: at(1) }),
      change('a', { subtasks: [step('1', 'Step 1', true), step('4')], updatedAt: at(2) }));
    const [one, ...rest] = result.tasks[0].subtasks;
    expect(one).toEqual(step('1', 'Renamed', true));
    expect(ids(rest).sort()).toEqual(['3', '4']);
    expect(clashes).toEqual([]);
  });
  test('the same field: the later edit, and the other is reported', () => {
    for (const [field, early, late] of [['title', 'Early', 'Late'], ['description', 'Early', 'Late'], ['due', '2026-07-01', '2026-06-01']] as const) {
      const { board: result, clashes } = both(start, change('a', { [field]: early, updatedAt: at(1) }), change('a', { [field]: late, updatedAt: at(2) }));
      expect(result.tasks[0][field]).toBe(late);
      expect(reported(clashes)).toEqual([['task', 'a', field, late, early]]);
    }
  });
  test('the same due date, removed on one side', () => {
    const dated = board([task('a', { due: '2026-07-01' })]), { due: _, ...without } = dated.tasks[0];
    const { board: result, clashes } = both(dated, board([{ ...without, updatedAt: at(2) }]), board([task('a', { due: '2026-08-01', updatedAt: at(1) })]));
    expect(Object.hasOwn(result.tasks[0], 'due')).toBe(false);
    expect(reported(clashes)).toEqual([['task', 'a', 'due', '', '2026-08-01']]);
  });
  test('the same sub-task title, and the same project name', () => {
    const { board: result, clashes } = both(start, change('a', { subtasks: [step('1', 'X'), step('2')], updatedAt: at(1) }), change('a', { subtasks: [step('1', 'Y'), step('2')], updatedAt: at(2) }));
    expect(result.tasks[0].subtasks[0].title).toBe('Y');
    expect(clashes).toEqual([{ kind: 'task', id: 'a', title: 'Task a', field: 'subtask', subtaskId: '1', chosen: 'Y', other: 'X' }]);
    const names = both(start, board(start.tasks, [project('p', { name: 'X', updatedAt: at(3) })]), board(start.tasks, [project('p', { name: 'Y', updatedAt: at(2) })]));
    expect(names.board.projects[1].name).toBe('X');
    expect(reported(names.clashes)).toEqual([['project', 'p', 'name', 'X', 'Y']]);
  });
  test('the same change on both sides is no clash', () => {
    const { task: result, clashes } = only(start, { ...start.tasks[0], title: 'Same', updatedAt: at(1) }, { ...start.tasks[0], title: 'Same', updatedAt: at(2) });
    expect([result.title, result.updatedAt]).toEqual(['Same', at(2)]);
    expect(clashes).toEqual([]);
  });
  test('equal times: every device picks the same side', () => {
    const { clashes } = both(start, change('a', { title: 'X', updatedAt: at(1) }), change('a', { title: 'Y', updatedAt: at(1) }));
    expect(clashes.length).toBe(1);
  });
  test('deleted on one, unchanged on the other: deleted', () => {
    expect(ids(both(start, board([start.tasks[1]], [project('p')]), start).board.tasks)).toEqual(['b']);
    expect(ids(both(start, board(start.tasks), start).board.projects)).toEqual(['workspace']);
  });
  test('deleted on one, edited on the other: kept', () => {
    expect(ids(both(start, board([start.tasks[1]], [project('p')]), change('a', { title: 'A', updatedAt: at(1) })).board.tasks)).toEqual(['a', 'b']);
    expect(ids(both(start, board([start.tasks[1]], [project('p')]), setStatus(start, at(1), 'a', 'done').board).board.tasks)).toEqual(['a', 'b']);
  });
  test('deleted on one, renumbered on the other: deleted', () => {
    expect(ids(both(start, board([start.tasks[0]], [project('p')]), change('b', { order: 5 })).board.tasks)).toEqual(['a']);
  });
  test('an edited task brings its project back, but not the unchanged ones', () => {
    const full = board([task('x', { projectId: 'p' }), task('y', { projectId: 'p', order: 1 })], [project('p')]);
    const edited = { ...full, tasks: [{ ...full.tasks[0], title: 'X', updatedAt: at(1) }, full.tasks[1]] };
    const { board: result } = both(full, board(), edited);
    expect(ids(result.projects)).toEqual(['workspace', 'p']);
    expect(ids(result.tasks)).toEqual(['x']);
  });
  test('a task created in a project deleted elsewhere brings it back', () => {
    const { board: result } = both(start, board(start.tasks), board([...start.tasks, task('n', { projectId: 'p' })], [project('p')]));
    expect(ids(result.projects)).toEqual(['workspace', 'p']);
    expect(ids(result.tasks).includes('n')).toBe(true);
  });
  test('a renamed project stays although it was deleted elsewhere', () => {
    expect(both(start, board(start.tasks), board(start.tasks, [project('p', { name: 'New', updatedAt: at(1) })])).board.projects[1].name).toBe('New');
  });
  test('created on both: both kept', () => {
    const { board: result } = both(start, board([...start.tasks, task('m', { order: 2, createdAt: at(1) })], [project('p')]), board([...start.tasks, task('n', { order: 2, createdAt: at(2) })], [project('p')]));
    expect(column(result)).toEqual(['a', 'b', 'm', 'n']);
  });
});

describe('moving cards', () => {
  const four = board(['a', 'b', 'c', 'd'].map((id, order) => task(id, { order })));
  const place = (from: Board, minute: number, id: string, seen: string[], status: StoredTask['status'] = 'todo') => placeTask(from, at(minute), id, status, seen).board;

  test('different cards of a column: both moves', () => {
    const { board: result } = both(four, place(four, 1, 'd', ['d', 'a', 'b', 'c']), place(four, 2, 'a', ['b', 'a', 'c', 'd']));
    expect(column(result).indexOf('d')).toBe(0);
    expect(column(result).indexOf('b') < column(result).indexOf('a')).toBe(true);
    expect(column(result).length).toBe(4);
  });
  test('the same card: the later move', () => {
    expect(column(both(four, place(four, 2, 'd', ['d', 'a', 'b', 'c']), place(four, 1, 'd', ['a', 'd', 'b', 'c'])).board)).toEqual(['d', 'a', 'b', 'c']);
  });
  test('two statuses: the later one, and the other is reported', () => {
    const { board: result, clashes } = both(four, setStatus(four, at(1), 'a', 'done').board, setStatus(four, at(2), 'a', 'progress').board);
    expect(result.tasks[0].status).toBe('progress');
    expect(reported(clashes)).toEqual([['task', 'a', 'status', 'progress', 'done']]);
  });
  test('a new column wins over a later move within the old one', () => {
    const { board: result, clashes } = both(four, setStatus(four, at(1), 'a', 'done').board, place(four, 2, 'a', ['b', 'c', 'd', 'a']));
    expect([column(result), column(result, 'done')]).toEqual([['b', 'c', 'd'], ['a']]);
    expect(clashes).toEqual([]);
  });
  test('a move and an edit of one card: both', () => {
    const { board: result } = both(four, place(four, 1, 'd', ['d', 'a', 'b', 'c']), { ...four, tasks: four.tasks.map(t => t.id === 'd' ? { ...t, title: 'D', updatedAt: at(2) } : t) });
    expect(column(result)[0]).toBe('d');
    expect(result.tasks.find(t => t.id === 'd')!.title).toBe('D');
  });
  test('a column with equal numbers is renumbered', () => {
    const one = place(four, 1, 'c', ['a', 'c', 'b', 'd']), two = place(four, 2, 'd', ['a', 'd', 'b', 'c']);
    const { board: result } = both(four, one, two);
    expect(new Set(result.tasks.map(t => t.order)).size).toBe(4);
    expect(column(result)[0]).toBe('a');
    expect(column(result)[3]).toBe('b');
  });
  test('a move on one side only gives exactly that side', () => {
    const moved = place(four, 1, 'c', ['c', 'a', 'b', 'd']);
    expect(content(both(four, moved, four).board)).toBe(content(moved));
  });
});

test('a move on one side only counts even if that clock is behind', () => {
  const start = board(['a', 'b', 'c'].map((id, order) => task(id, { order, movedAt: at(30) })));
  const moved = placeTask(start, at(1), 'c', 'todo', ['c', 'a', 'b']).board;
  expect(column(both(start, moved, start).board)).toEqual(['c', 'a', 'b']);
  const { board: result } = both(start, moved, { ...start, tasks: start.tasks.map(t => t.id === 'c' ? { ...t, title: 'C', updatedAt: at(40) } : t) });
  expect(column(result)).toEqual(['c', 'a', 'b']);
});

test('random changes combine the same way round either way', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const random = randomFrom(seed), below = (n: number) => Math.floor(random() * n);
    const change = (from: Board, side: string) => {
      let result = from;
      for (let n = 1 + below(6); n > 0; n--) {
        const now = at(below(8)), target = result.tasks[below(result.tasks.length)], status = (['todo', 'done'] as const)[below(2)];
        if (!target || below(5) === 0) result = { ...result, tasks: [...result.tasks, task(`${side}${n}`, { order: below(6), createdAt: now, updatedAt: now })] };
        else if (below(6) === 0) result = deleteTasks(result, t => t === target).board;
        else {
          const seen = column(result, status).filter(id => id !== target.id);
          seen.splice(below(seen.length + 1), 0, target.id);
          result = placeTask(result, now, target.id, status, seen).board;
        }
      }
      return result;
    };
    const start = board(Array.from({ length: 5 }, (_, i) => task(`s${i}`, { order: i })));
    const one = change(start, 'm'), two = change(start, 'n');
    try {
      const { board: result } = both(start, one, two);
      // Combining the result again with either side changes nothing more.
      expect(content(both(one, one, result).board)).toBe(content(result));
    } catch (error) { console.error(`Failed with seed ${seed}.`); throw error; }
  }
});

describe('without a common start', () => {
  test('nothing is deleted, and the later edit of a shared item stays', () => {
    const { board: result, clashes } = both(null, board([task('a', { title: 'Mine', updatedAt: at(2) }), task('m')], [project('p')]), board([task('a', { title: 'Theirs', updatedAt: at(1) }), task('n')], [project('q')]));
    expect(ids(result.projects)).toEqual(['workspace', 'p', 'q']);
    expect(ids(result.tasks)).toEqual(['a', 'm', 'n']);
    expect(result.tasks[0].title).toBe('Mine');
    expect(reported(clashes)).toEqual([['task', 'a', 'title', 'Mine', 'Theirs']]);
  });
  test('sub-tasks of a shared task are all kept', () => {
    expect(ids(only(null, task('a', { subtasks: [step('1'), step('2')] }), task('a', { subtasks: [step('2'), step('3')] })).task.subtasks).sort()).toEqual(['1', '2', '3']);
  });
  test('the same board twice stays as it is', () => {
    const same = board([task('a'), task('b', { order: 1 })], [project('p')]);
    expect(content(both(null, same, same).board)).toBe(content(same));
  });
});

test('the same id created on both sides is one task', () => {
  const { board: result, clashes } = both(board(), board([task('a', { title: 'X', updatedAt: at(1) })]), board([task('a', { title: 'Y', updatedAt: at(2) })]));
  expect(result.tasks.map(t => t.title)).toEqual(['Y']);
  expect(clashes.length).toBe(1);
});

test('too much together is combined in full, and validation refuses it instead of anything being dropped', () => {
  const many = (prefix: string) => board(Array.from({ length: 600 }, (_, order) => task(`${prefix}${order}`, { order })));
  const { board: result } = combine(board(), many('m'), many('n'));
  expect(result.tasks.length).toBe(1200);
  expect(() => readBoard(result)).toThrow();
});

describe('with the record of changes', () => {
  const sync = (changed: SyncState['changed'], more: Partial<SyncState> = {}): SyncState => ({ copyId: 'c', revision: 1, changed, ...more });
  const start = board([task('a'), task('b', { order: 1 })], [project('p')]);

  test('originals give back the earlier board', () => {
    const after = board([task('a', { title: 'A', updatedAt: at(1) }), task('n', { order: 2 })]);
    const changed = changesSince(start, after);
    expect(changed).toEqual({ a: task('a'), b: task('b', { order: 1 }), n: null, p: project('p') });
    expect(sameBoard(withOriginals(after, changed), start)).toBe(true);
  });
  test('what is still to be sent is relative to the downloaded copy', () => {
    const local = board([task('a', { title: 'A', updatedAt: at(1) }), start.tasks[1]], [project('p')]);
    const remote = board([task('a'), task('b', { order: 1, title: 'B', updatedAt: at(2) })], [project('p')]);
    const { board: result, changed } = combineSynced({ ...local, sync: sync({ a: task('a') }) }, remote);
    expect(result.tasks.map(t => t.title)).toEqual(['A', 'B']);
    expect(changed).toEqual({ a: task('a') });
  });
  test('an upload that arrived without an answer is the common start', () => {
    // Created and sent; deleted here before the answer got lost.
    const remote = board([...start.tasks, task('n', { order: 2 })], [project('p')]);
    const local = { ...start, sync: sync({}, { sending: [{ id: 'u', changed: { n: task('n', { order: 2 }) } }] }) };
    expect(ids(combineSynced(local, remote, { upload: 'u' }).board.tasks)).toEqual(['a', 'b']);
    // Without having arrived it is somebody else's new task.
    expect(ids(combineSynced(local, remote).board.tasks)).toEqual(['a', 'b', 'n']);
  });
  test('an older copy deletes nothing', () => {
    const { board: result, changed } = combineSynced({ ...start, sync: sync({}) }, board([task('a')]), { fresh: true });
    expect(ids(result.tasks)).toEqual(['a', 'b']);
    expect(Object.keys(changed).sort()).toEqual(['b', 'p']);
  });
});

describe('notes', () => {
  const withNotes = (...notes: Note[]): Board => ({ ...board(), notes });
  const start = withNotes(note('a', { text: 'Old' }), note('b'));
  const edit = (change: Partial<Note>) => withNotes({ ...start.notes[0], ...change }, start.notes[1]);
  const shown = (b: Board) => b.notes.map(n => [n.title, n.text]).sort();

  test('different fields of one note: both changes', () => {
    const { board: result, clashes } = both(start, edit({ title: 'New', updatedAt: at(1) }), edit({ text: 'New text', updatedAt: at(2) }));
    expect([shown(result), clashes]).toEqual([[['New', 'New text'], ['Note b', '']], []]);
  });
  test('the same field: both versions are kept, the later under its own id', () => {
    const { board: result, clashes } = both(start, edit({ text: 'Early', updatedAt: at(1) }), edit({ text: 'Late', updatedAt: at(2) }));
    expect(shown(result)).toEqual([['Note a', 'Early'], ['Note a', 'Late'], ['Note b', '']]);
    expect(result.notes.find(n => n.id === 'a')!.text).toBe('Late');
    expect(clashes).toEqual([]);
    // The device that already has both adds nothing more.
    expect(shown(both(edit({ text: 'Early', updatedAt: at(1) }), edit({ text: 'Early', updatedAt: at(1) }), result).board)).toEqual(shown(result));
  });
  test('the same change on both sides makes no copy', () => {
    expect(both(start, edit({ text: 'New', updatedAt: at(1) }), edit({ text: 'New', updatedAt: at(2) })).board.notes.length).toBe(2);
  });
  test('deleted on one side: gone if unchanged on the other, kept if edited', () => {
    const without = withNotes(start.notes[1]);
    expect(ids(both(start, without, start).board.notes)).toEqual(['b']);
    expect(shown(both(start, without, edit({ text: 'New', updatedAt: at(1) })).board)).toEqual([['Note a', 'New'], ['Note b', '']]);
  });
  test('without a common start nothing is lost', () => {
    expect(shown(both(null, withNotes(note('a', { text: 'One' }), note('c')), withNotes(note('a', { text: 'Two', updatedAt: at(1) }))).board)).toEqual([['Note a', 'One'], ['Note a', 'Two'], ['Note c', '']]);
  });
  test('originals give back the earlier notes', () => {
    const later = withNotes(note('a', { text: 'New', updatedAt: at(1) }), note('c'));
    expect(content(withOriginals(later, changesSince(start, later)))).toBe(content(start));
  });
});

describe('using the other version', () => {
  const clash = (field: Clash['field'], chosen: string, other: string, more: Partial<Clash> = {}): Clash => ({ kind: 'task', id: 'a', title: 'Task a', field, chosen, other, ...more });
  const start = board([task('a', { title: 'Late', due: '2026-07-01', subtasks: [step('1', 'X')] })], [project('p', { name: 'X' })]);
  test('for every field', () => {
    const use = (c: Clash) => useOtherValue(start, at(9), c).board;
    expect(use(clash('title', 'Late', 'Early')).tasks[0]).toEqual({ ...start.tasks[0], title: 'Early', updatedAt: at(9) });
    expect(use(clash('description', '', 'Text')).tasks[0].description).toBe('Text');
    expect(Object.hasOwn(use(clash('due', '2026-07-01', '')).tasks[0], 'due')).toBe(false);
    expect(use(clash('due', '2026-07-01', '2026-08-01')).tasks[0].due).toBe('2026-08-01');
    expect(use(clash('status', 'todo', 'done')).tasks[0].status).toBe('done');
    expect(use(clash('subtask', 'X', 'Y', { subtaskId: '1' })).tasks[0].subtasks[0].title).toBe('Y');
    expect(use(clash('name', 'X', 'Y', { kind: 'project', id: 'p' })).projects[1].name).toBe('Y');
  });
  test('not after another change or a deletion', () => {
    expect(() => useOtherValue(start, at(9), clash('title', 'Something', 'Early'))).toThrow(/changed again/);
    expect(() => useOtherValue(board(), at(9), clash('title', 'Late', 'Early'))).toThrow(/deleted/);
  });
});

describe('columns', () => {
  const [todo, progress, waiting, done] = defaultColumns();
  const p = (columns: Column[], updatedAt = at(0), name = 'P') => project('p', { columns, updatedAt, name });
  const inP = (id: string, change: Partial<StoredTask> = {}) => task(id, { projectId: 'p', ...change });
  const start = board([inP('a'), inP('b', { status: 'waiting' }), inP('c', { status: 'done' })], [p(defaultColumns())]);
  const names = (b: Board) => b.projects[1].columns.map(c => c.name);

  test('changed on one side only, next to a new name on the other', () => {
    const { board: result, clashes } = both(start, { ...start, projects: [workspace, p([todo, waiting, done], at(1))] }, { ...start, projects: [workspace, p(defaultColumns(), at(2), 'New')] });
    expect([names(result), result.projects[1].name, clashes]).toEqual([['To do', 'Waiting', 'Done'], 'New', []]);
  });
  test('changed on both sides: the later list, the other on offer, and no task is lost', () => {
    const own = { ...progress, id: 'own', name: 'Own' }, shipped = { ...done, id: 'shipped', name: 'Shipped' };
    const { board: result, clashes } = both(start, { ...start, projects: [workspace, p([todo, shipped], at(5))], tasks: [inP('a')] },
      { projects: [workspace, p([...defaultColumns(), own], at(3))], tasks: [...start.tasks.map(t => t.id === 'a' ? t : { ...t, title: 'New' }), inP('d', { status: 'own', createdAt: at(4) })], notes: [] });
    expect(names(result)).toEqual(['To do', 'Shipped']);
    expect([column(result, 'todo', 'p'), column(result, 'shipped', 'p')]).toEqual([['a', 'b', 'd'], ['c']]);
    expect(clashes.map(c => c.field)).toEqual(['columns']);
    const used = useOtherValue(result, at(9), clashes[0]).board;
    readBoard(used);
    expect(names(used)).toEqual(['To do', 'In progress', 'Waiting', 'Done', 'Own']);
    expect(column(used, 'done', 'p')).toEqual(['c']);
    expect(() => useOtherValue(used, at(10), clashes[0])).toThrow(/changed again/);
  });
  test('a move into a column that was deleted meanwhile', () => {
    const { board: result, clashes } = both(start, { ...start, projects: [workspace, p([todo, done], at(1))], tasks: start.tasks.map(t => t.id === 'b' ? { ...t, status: 'todo', order: 1, movedAt: at(1) } : t) },
      { ...start, tasks: start.tasks.map(t => t.id === 'b' ? { ...t, status: 'progress', movedAt: at(2) } : t) });
    expect(column(result, 'todo', 'p')).toEqual(['a', 'b']);
    expect(clashes).toEqual([]);
  });
});

test('the stored order does not depend on where it came from', () => {
  const items = board([task('b', { createdAt: at(2) }), task('a', { createdAt: at(2) }), task('c', { createdAt: at(1) })], [project('p', { createdAt: '2020-01-01T00:00:00.000Z' })]);
  expect(ids(inOrder(items).tasks)).toEqual(['c', 'a', 'b']);
  expect(ids(inOrder({ ...items, projects: [...items.projects].reverse() }).projects)).toEqual(['workspace', 'p']);
});
