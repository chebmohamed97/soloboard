import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mergeNote, type NoteForm } from '../domain/merge';
import type { Note } from '../domain/types';
import { explain, failureText, isStorageFailure, StorageActions } from '../backup/StorageNotice';
import { createNote, deleteNote, isConflict, local, updateNote, useLocal } from '../store';
import type { Report } from '../tasks/useTaskActions';
import type { Confirmation } from '../ui/Modal';
import UnsavedChanges, { useUnsavedWarning } from '../ui/UnsavedChanges';
import NoteDialog from './NoteDialog';
import { editedText } from './notes';

const formOf = ({ title, text }: Note): NoteForm => ({ title, text });
const emptyForm: NoteForm = { title: '', text: '' };
const clashNotice = (fields: string[], synced: boolean) => `You changed the ${fields.join(' and ')} in another tab ${synced ? 'or on another device ' : ''}while you were editing. Your version is still here; saving again replaces the other one.`;

type Options = {
  page: string;
  report: Report;
  onConfirm: (confirmation: Confirmation) => void;
  onDeleteFinished: (count: number) => void;
};

// The open note: what is typed in it, its size, and how it is saved and kept up to date.
export function useNoteEditor({ page, report, onConfirm, onDeleteFinished }: Options) {
  const [open, setOpen] = useState<Note | 'new' | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [size, setSize] = useState({ expanded: false, resized: false });
  const [notice, setNotice] = useState('');
  // The latest attempt failed because this browser could not store it.
  const [notStored, setNotStored] = useState(false);
  // What to do once the unsaved edits are saved or discarded.
  const [leaving, setLeaving] = useState<{ then?: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  // The note being deleted here, which needs no message that it is gone.
  const removing = useRef('');
  // The note an agent deleted, about which there is a message with Undo.
  const expected = useRef('');
  const { failure, data: { notes, sync }, mode } = useLocal();

  const saved = open && open !== 'new' ? formOf(open) : emptyForm;
  const dirty = !!open && (form.title !== saved.title || form.text !== saved.text);
  const expanded = !!open && size.expanded && mode !== 'unreadable';
  useUnsavedWarning(dirty);

  const show = (note: Note | 'new' | null) => {
    setForm(note && note !== 'new' ? formOf(note) : emptyForm);
    setNotice(''); setNotStored(false); setLeaving(null); setSize({ expanded: false, resized: false }); setOpen(note);
  };
  // Closes the open note, after asking about unsaved edits, and goes on with `then`.
  const close = (then?: () => void) => {
    if (dirty) { setLeaving({ then }); return; }
    if (open) show(null);
    then?.();
  };

  // The page behind an expanded note is where it was afterwards, unless another one was opened.
  const behind = useRef({ page, top: 0 });
  useLayoutEffect(() => { if (!expanded && behind.current.top && behind.current.page === page) window.scrollTo(0, behind.current.top); }, [expanded]);
  const resize = () => {
    if (!expanded) behind.current = { page, top: window.scrollY };
    setSize({ expanded: !expanded, resized: true });
  };

  // Going back or forward leaves an expanded note as well.
  const shownPage = useRef(page);
  useEffect(() => {
    if (shownPage.current === page) return;
    shownPage.current = page;
    if (expanded) close();
  }, [page]);

  // Brings the open note up to date when it is changed or deleted elsewhere.
  useEffect(() => {
    if (!open || open === 'new' || mode === 'unreadable' || saving.current || removing.current === open.id) return;
    const latest = notes.find(n => n.id === open.id);
    if (!latest) {
      if (dirty) setNotice('This note was deleted. Copy anything you need before closing.');
      else { show(null); if (expected.current !== open.id) report.toast('That note is no longer available'); }
      return;
    }
    if (latest.version <= open.version) return;
    const merged = mergeNote(open, form, latest);
    setForm(merged.form);
    setOpen(latest);
    if (merged.clashes.length) setNotice(clashNotice(merged.clashes, !!sync));
  }, [notes]);

  // Whether it was saved, which also closes it.
  const save = async () => {
    if (!open || !form.title.trim() || saving.current) return false;
    saving.current = true;
    setBusy(true);
    report.clear();
    setNotice('');
    setNotStored(false);
    let done = false;
    try {
      if (open === 'new') { await createNote(form); done = true; }
      else {
        let base = open, draft: NoteForm = { ...form, title: form.title.trim() };
        for (let attempt = 0; !done; attempt++) {
          try { await updateNote({ ...draft, id: base.id, version: base.version }); done = true; }
          catch (error) {
            const newer = local.snapshot().data.notes.find(n => n.id === base.id);
            if (!isConflict(error) || !newer || attempt >= 3) throw error;
            const merged = mergeNote(base, draft, newer);
            base = newer;
            draft = merged.form;
            if (merged.clashes.length) { setForm(draft); setOpen(newer); setNotice(clashNotice(merged.clashes, !!sync)); break; }
          }
        }
      }
      if (done) show(null);
    } catch (error) {
      if (isStorageFailure(error)) setNotStored(true);
      else setNotice(`${explain(error, 'The note could not be saved.')} Your edits are still here.`);
    }
    saving.current = false;
    setBusy(false);
    return done;
  };

  const remove = async (note: Note) => {
    report.clear();
    removing.current = note.id;
    try {
      const deletion = await deleteNote(note.id);
      show(null);
      report.toast('Note deleted', () => void deletion.undo().catch(error => report.error(error, 'Undo failed. Try again.')));
    }
    catch (error) { if (isStorageFailure(error)) setNotStored(true); else setNotice(explain(error, 'The note could not be deleted. Try again.')); }
    removing.current = '';
  };

  const dialog = open && <NoteDialog key={open === 'new' ? 'new' : open.id} card={open === 'new' ? undefined : open.id} isNew={open === 'new'} expanded={expanded} resized={size.resized}
    form={form} onForm={change => setForm(current => ({ ...current, ...change }))} edited={open === 'new' ? undefined : editedText(open.updatedAt)}
    notice={notStored && failure ? <>{failureText(failure)} Your edits are still here. <span className="modal-notice-actions"><StorageActions onDeleteFinished={onDeleteFinished}/></span></> : notice}
    readOnly={mode === 'newer'} dirty={dirty} busy={busy} onResize={resize}
    onSave={() => void save()} onClose={() => close()} onReset={() => { if (open !== 'new') { setForm(formOf(open)); setNotice(''); setNotStored(false); } }}
    onDelete={() => { if (open !== 'new') onConfirm({ title: 'Delete this note?', body: 'You can undo this for five seconds.', action: 'Delete note', onConfirm: () => void remove(open) }); }}/>;

  return {
    expectRemoval: (id: string) => { expected.current = id; },
    openNew: () => close(() => show('new')),
    openNote: (note: Note) => close(() => { expected.current = ''; show(note); }),
    // For going to another page: an expanded note is closed first, which the person can refuse.
    leave: (then: () => void) => { if (expanded) close(then); else then(); },
    expanded,
    // An expanded note takes the place of the page, and is otherwise a dialog on top of it.
    inPage: expanded && dialog,
    element: <>
      {!expanded && dialog}
      {open && leaving && <UnsavedChanges kind="note" canSave={!!form.title.trim() && mode !== 'newer'} onDiscard={() => { show(null); leaving.then?.(); }} onKeep={() => setLeaving(null)}
        onSave={() => { setLeaving(null); void save().then(done => { if (done) leaving.then?.(); }); }}/>}
    </>,
  };
}
