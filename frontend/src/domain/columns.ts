import type { Column, Status } from './types';

// The columns of a project: the rules every part of the app shares.

// The same limits as backend/internal/domain/column.go.
export const maxColumns = 12, maxColumnName = 50;
// Palette names rather than colours, so that each theme can have its own shades.
export const columnColors = ['gray', 'orange', 'purple', 'green', 'blue', 'pink', 'teal', 'yellow'] as const;

export const defaultColumns = (): Column[] => [
  { id: 'todo', name: 'To do', color: 'gray', done: false },
  { id: 'progress', name: 'In progress', color: 'orange', done: false },
  { id: 'waiting', name: 'Waiting', color: 'purple', done: false },
  { id: 'done', name: 'Done', color: 'green', done: true },
];

type Columns = { columns: Column[] };
export const doneColumn = ({ columns }: Columns) => columns.find(c => c.done);
// Where new and unticked tasks go. Every board has one.
export const firstOpen = ({ columns }: Columns) => columns.find(c => !c.done)!;
export const columnById = ({ columns }: Columns, id: Status) => columns.find(c => c.id === id);
export const isFinished = (project: Columns, status: Status) => !!columnById(project, status)?.done;
// For many tasks of several projects at once.
export function finishedIn(projects: (Columns & { id: string })[]) {
  const done = new Map(projects.map(p => [p.id, doneColumn(p)?.id]));
  return (task: { projectId: string; status: Status }) => done.get(task.projectId) === task.status;
}
export const sameColumns = (a: Column[], b: Column[]) => a === b || columnsKey(a) === columnsKey(b);
export const columnsKey = (columns: Column[]) => JSON.stringify(columns.map(c => [c.id, c.name, c.color, c.done, ...(c.shown ? [c.shown] : [])]));

// How many finished tasks the done column shows. The others are in a pile below them.
export const shownChoices = [5, 10, 20, 'all'] as const;
export type Shown = typeof shownChoices[number];
export const shownIn = (project: Columns): Shown => doneColumn(project)?.shown ?? 5;
// Only the done column has the number, and only if it is not the usual one.
export const withShown = (columns: Column[], shown: Shown): Column[] => columns.map(({ shown: _, ...column }) => column.done && shown !== 5 ? { ...column, shown } : column);

// The done column is shown from its end, so that the task finished last is on top.
// Turns the stored order into the shown one, and back.
export const asShown = <T>(project: Columns, status: Status, column: T[]) => isFinished(project, status) ? [...column].reverse() : column;
// `shown` is a column as asShown() returns it. A pile of one would take as much room as its card.
export function splitPile<T>(project: Columns, status: Status, shown: T[]): { top: T[]; older: T[] } {
  const limit = shownIn(project);
  if (!isFinished(project, status) || limit === 'all' || shown.length <= limit + 1) return { top: shown, older: [] };
  return { top: shown.slice(0, limit), older: shown.slice(limit) };
}

// Where a task goes whose column may be gone. `known` are the lists it can have come from.
export function columnFor(project: Columns, status: Status, known: Column[][]): Status {
  if (columnById(project, status)) return status;
  const finished = known.some(columns => isFinished({ columns }, status));
  return (finished && doneColumn(project) || firstOpen(project)).id;
}

// Where a task goes that moves to another project.
export function columnInProject(from: Columns, to: Columns, status: Status): Status {
  const name = nameKey(columnById(from, status)?.name ?? '');
  const same = to.columns.find(c => nameKey(c.name) === name);
  return (same ?? (isFinished(from, status) && doneColumn(to) || firstOpen(to))).id;
}

// The first colour that the fewest columns use.
export function nextColor(columns: Column[]) {
  const uses = (color: Column['color']) => columns.filter(c => c.color === color).length;
  return columnColors.reduce((best, color) => uses(color) < uses(best) ? color : best);
}

export const nameKey = (name: string) => name.trim().toLowerCase();
// What is wrong with a list, or null.
export function columnsProblem(columns: Column[]): string | null {
  if (!columns.length) return 'A board needs at least one column.';
  if (columns.length > maxColumns) return `A board can have up to ${maxColumns} columns.`;
  if (columns.some(c => !c.name.trim())) return 'Every column needs a name.';
  if (columns.some(c => [...c.name.trim()].length > maxColumnName)) return `A column name can have up to ${maxColumnName} characters.`;
  if (new Set(columns.map(c => nameKey(c.name))).size < columns.length) return 'Two columns have the same name.';
  if (columns.filter(c => c.done).length > 1) return 'Only one column can be the done column.';
  if (!columns.some(c => !c.done)) return 'At least one column must be for open tasks.';
  return null;
}
