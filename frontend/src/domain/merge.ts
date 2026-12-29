import type { Note, Subtask, Task, TaskForm } from './types';

// Three-way merge of sub-task lists: `base` is what my edit started from, `mine`
// is my edit and `theirs` is what the server holds now. My changes are re-applied
// on top of theirs; everything I did not touch stays as they left it.
export function mergeSteps(base: Subtask[], mine: Subtask[], theirs: Subtask[]): Subtask[] {
  const before = new Map(base.map(s => [s.id, s]));
  const own = new Map(mine.map(s => [s.id, s]));
  const present = new Set(theirs.map(s => s.id));
  const merged = theirs.filter(s => own.has(s.id) || !before.has(s.id)).map(s => {
    const edit = own.get(s.id), was = before.get(s.id);
    if (!edit) return s;
    if (!was) return edit;
    return { id: s.id, title: edit.title !== was.title ? edit.title : s.title, done: edit.done !== was.done ? edit.done : s.done };
  });
  return [...merged, ...mine.filter(s => !before.has(s.id) && !present.has(s.id))];
}

const fieldNames = { title: 'title', description: 'description', due: 'due date', status: 'status' } as const;

// Brings an open form up to date with a newer version of its task. Fields I have
// not edited take the new value; `clashes` names those that we both changed.
export function mergeTask(base: Task, form: TaskForm, latest: Task): { form: TaskForm; clashes: string[] } {
  const next: TaskForm = { ...form, subtasks: mergeSteps(base.subtasks, form.subtasks, latest.subtasks) };
  const clashes: string[] = [];
  for (const field of Object.keys(fieldNames) as (keyof typeof fieldNames)[]) {
    const was = base[field] || '', mine = form[field], theirs = latest[field] || '';
    if (mine === was) (next as Record<typeof field, string>)[field] = theirs;
    else if (theirs !== was && theirs !== mine) clashes.push(fieldNames[field]);
  }
  return { form: next, clashes };
}

// The same for the open form of a note.
export type NoteForm = Pick<Note, 'title' | 'text'>;
export function mergeNote(base: NoteForm, form: NoteForm, latest: NoteForm): { form: NoteForm; clashes: string[] } {
  const next = { ...form }, clashes: string[] = [];
  for (const field of ['title', 'text'] as const) {
    if (form[field] === base[field]) next[field] = latest[field];
    else if (latest[field] !== base[field] && latest[field] !== form[field]) clashes.push(field);
  }
  return { form: next, clashes };
}
