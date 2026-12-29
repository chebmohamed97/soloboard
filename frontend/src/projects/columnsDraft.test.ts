import { describe, expect, test } from 'bun:test';
import { defaultColumns } from '../domain/columns';
import { addColumn, chooseDone, chooseShown, doneChange, draftOf, removeColumn, shiftColumn } from './columnsDraft';

const draft = () => draftOf(defaultColumns());
const ids = ({ columns }: { columns: { id: string }[] }) => columns.map(c => c.id);

describe('editing columns', () => {
  test('a new column goes to the end with a colour of its own', () => {
    const { columns } = addColumn(draft(), 'new');
    expect(columns[4]).toEqual({ id: 'new', name: '', color: 'blue', done: false });
  });
  test('columns move one place and stop at the ends', () => {
    expect(ids(shiftColumn(draft(), 'waiting', -1))).toEqual(['todo', 'waiting', 'progress', 'done']);
    expect(ids(shiftColumn(draft(), 'todo', -1))).toEqual(ids(draft()));
    expect(ids(shiftColumn(draft(), 'done', 1))).toEqual(ids(draft()));
  });
  test('tasks of a deleted column are sent to its neighbour, also when that is deleted next', () => {
    const one = removeColumn(draft(), 'waiting');
    expect(one.moves).toEqual({ waiting: 'progress' });
    expect(removeColumn(one, 'progress').moves).toEqual({ waiting: 'todo', progress: 'todo' });
    expect(removeColumn(draft(), 'todo').moves).toEqual({ todo: 'progress' });
  });
  test('the last column stays', () => {
    const last = ['progress', 'waiting', 'done'].reduce(removeColumn, draft());
    expect(ids(removeColumn(last, 'todo'))).toEqual(['todo']);
  });
  test('the number of finished tasks to show follows the done column', () => {
    const shown = (d: ReturnType<typeof draft>) => d.columns.map(c => c.shown);
    const ten = chooseShown(draft(), 10);
    expect(shown(ten)).toEqual([undefined, undefined, undefined, 10]);
    expect(shown(chooseDone(ten, 'waiting'))).toEqual([undefined, undefined, 10, undefined]);
    expect(shown(chooseDone(ten, ''))).toEqual([undefined, undefined, undefined, undefined]);
  });
  test('counts the tasks that become finished or open', () => {
    const statuses = ['todo', 'waiting', 'waiting', 'done'], before = defaultColumns();
    expect(doneChange(before, chooseDone(draft(), 'waiting'), statuses)).toEqual({ finished: 2, opened: 1 });
    expect(doneChange(before, chooseDone(draft(), ''), statuses)).toEqual({ finished: 0, opened: 1 });
    expect(doneChange(before, removeColumn(draft(), 'done'), statuses)).toEqual({ finished: 0, opened: 1 });
    expect(doneChange(before, draft(), statuses)).toEqual({ finished: 0, opened: 0 });
  });
});
