import { isFinished, nextColor, shownIn, withShown, type Shown } from '../domain/columns';
import type { Column, Status } from '../domain/types';

// Columns being edited, before they are saved. `moves` says where the tasks of
// each deleted column go: from its id to that of a remaining column.
export type ColumnsDraft = { columns: Column[]; moves: Record<string, string> };

export const draftOf = (columns: Column[]): ColumnsDraft => ({ columns, moves: {} });
export const addColumn = ({ columns, moves }: ColumnsDraft, id: string): ColumnsDraft => ({ columns: [...columns, { id, name: '', color: nextColor(columns), done: false }], moves });
export const renameColumn = ({ columns, moves }: ColumnsDraft, id: string, name: string): ColumnsDraft => ({ columns: columns.map(c => c.id === id ? { ...c, name } : c), moves });
// An empty id means that the board has no done column.
export const chooseDone = ({ columns, moves }: ColumnsDraft, id: string): ColumnsDraft => ({ columns: withShown(columns.map(c => ({ ...c, done: c.id === id })), shownIn({ columns })), moves });
export const chooseShown = ({ columns, moves }: ColumnsDraft, shown: Shown): ColumnsDraft => ({ columns: withShown(columns, shown), moves });
export const sendTasksTo = ({ columns, moves }: ColumnsDraft, from: string, to: string): ColumnsDraft => ({ columns, moves: { ...moves, [from]: to } });

export function shiftColumn({ columns, moves }: ColumnsDraft, id: string, by: 1 | -1): ColumnsDraft {
  const from = columns.findIndex(c => c.id === id), to = from + by;
  if (from < 0 || to < 0 || to >= columns.length) return { columns, moves };
  const next = [...columns];
  [next[from], next[to]] = [next[to], next[from]];
  return { columns: next, moves };
}

// Suggests the neighbouring column for the tasks, also for those that were on
// their way to the deleted one.
export function removeColumn({ columns, moves }: ColumnsDraft, id: string): ColumnsDraft {
  const index = columns.findIndex(c => c.id === id);
  if (index < 0 || columns.length === 1) return { columns, moves };
  const neighbour = (columns[index - 1] ?? columns[index + 1]).id;
  const next = Object.fromEntries(Object.entries(moves).map(([from, to]) => [from, to === id ? neighbour : to]));
  return { columns: columns.filter(c => c.id !== id), moves: { ...next, [id]: neighbour } };
}

// How many tasks saving would finish or open again. `statuses` has one entry per task.
export function doneChange(before: Column[], { columns, moves }: ColumnsDraft, statuses: Status[]) {
  let finished = 0, opened = 0;
  for (const status of statuses) {
    const was = isFinished({ columns: before }, status), is = isFinished({ columns }, moves[status] ?? status);
    if (is && !was) finished++;
    if (was && !is) opened++;
  }
  return { finished, opened };
}
