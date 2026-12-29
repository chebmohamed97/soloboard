import type { Board, Note } from '../domain/types';
import { findNotes, latestFirst, preview } from '../notes/notes';
import { createNote, deleteNote, restore, updateNote } from '../store/edits';
import { isAlmostFull } from '../store/local';
import { noteLimits, notesSize } from '../store/schema';
import { refuse } from './arguments';
import type { AppPermission } from './permissions';
import { here, needInApp, type ToolSources } from './places';
import { saveHere, textOf } from './saving';

// The tools for the person's notes, which belong to no project. As for tasks,
// permissions and versions are checked again inside each write.

export const notesPerPage = 100;

const noNote = 'There is no note with this id. list_notes shows them.';
const summary = (note: Note) => ({ id: note.id, title: note.title, preview: preview(note), updated_at: note.updatedAt, version: note.version });
const detail = ({ id, title, text, version, createdAt, updatedAt }: Note) => ({ id, title, text, version, created_at: createdAt, updated_at: updatedAt });
const find = ({ notes }: Board, id: string) => notes.find(n => n.id === id) ?? refuse(noNote);
const latest = (sources: ToolSources, id: string) => detail(find(sources.local().data, id));

// The answer to an old version shows the note, so this comes after the permissions, which include reading.
function current(sources: ToolSources, board: Board, wanted: AppPermission[], id: string, version: number) {
  needInApp(sources, wanted);
  const note = find(board, id);
  return note.version === version ? note : refuse(`This note was changed since the version you gave, so nothing was saved. It is now: ${JSON.stringify(detail(note))}`);
}
function needRoom(board: Board) {
  if (board.notes.length > noteLimits.notes) refuse(`There can be up to ${noteLimits.notes} notes. Nothing was changed.`);
  if (notesSize(board.notes) > noteLimits.total) refuse(`All notes together can have up to ${noteLimits.total.toLocaleString('en-US')} characters. Nothing was changed.`);
}

async function listNotes(sources: ToolSources, { search = '', offset = 0 }: { search?: string; offset?: number }) {
  needInApp(sources, ['work_on_notes']);
  const { notes } = here(sources), text = search.trim(), end = offset + notesPerPage;
  const matches = text ? findNotes(notes, text, notes.length) : latestFirst(notes);
  return { notes: matches.slice(offset, end).map(summary), total: matches.length, ...(end < matches.length ? { next_offset: end } : {}) };
}

async function getNote(sources: ToolSources, { note: id }: { note: string }) {
  needInApp(sources, ['work_on_notes']);
  return detail(find(here(sources), id));
}

async function addNote(sources: ToolSources, { title, text = '' }: { title: string; text?: string }) {
  needInApp(sources, ['work_on_notes']);
  textOf(title, 'title');
  if (isAlmostFull(sources.local())) refuse('The storage of this browser is almost full, so the room that is left is kept for tasks. The person has to delete something first. Nothing was changed.');
  const id = await saveHere(sources, (data, now) => {
    needInApp(sources, ['work_on_notes']);
    const { board, result } = createNote(data, now, { title, text });
    needRoom(board);
    return { board, result: result.id };
  });
  return latest(sources, id);
}

type UpdateInput = { note: string; version: number; title?: string; text?: string };
async function changeNote(sources: ToolSources, { note: id, version, title, text }: UpdateInput) {
  needInApp(sources, ['work_on_notes']);
  if (title === undefined && text === undefined) refuse('Say what to change: title or text.');
  if (title !== undefined) textOf(title, 'title');
  await saveHere(sources, (data, now) => {
    const note = current(sources, data, ['work_on_notes'], id, version);
    const { board } = updateNote(data, now, { id, version, title: title ?? note.title, text: text ?? note.text });
    needRoom(board);
    return { board, result: undefined };
  });
  return latest(sources, id);
}

async function removeNote(sources: ToolSources, { note: id, version }: { note: string; version: number }) {
  const { removed, title } = await saveHere(sources, data => {
    const note = current(sources, data, ['work_on_notes', 'delete_notes'], id, version);
    const { board, result } = deleteNote(data, id);
    return { board, result: { removed: result, title: note.title } };
  });
  sources.noteDeleted(id, async () => { await sources.change(board => restore(board, removed), true); });
  return { deleted: { id, title } };
}

export const readingNoteTools = { list_notes: listNotes, get_note: getNote };
export const changingNoteTools = { create_note: addNote, update_note: changeNote, delete_note: removeNote };
