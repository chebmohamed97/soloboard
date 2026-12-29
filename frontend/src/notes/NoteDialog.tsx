import { useEffect, useRef, type ReactNode } from 'react';
import { Maximize2, Minimize2, NotebookPen, Trash2, X } from 'lucide-react';
import type { NoteForm } from '../domain/merge';
import { noteLimits } from '../store/schema';
import Modal, { isDialogOpen } from '../ui/Modal';
import { GrowingTextarea, LinkedText } from '../ui/TextFields';

type Props = {
  // The ID of the note, unless it is new.
  card?: string;
  isNew: boolean;
  // Fills the page instead of being a dialog on top of it. `resized`: the person has just switched.
  expanded: boolean;
  resized: boolean;
  form: NoteForm;
  onForm: (change: Partial<NoteForm>) => void;
  edited?: string;
  notice: ReactNode;
  readOnly: boolean;
  dirty: boolean;
  busy: boolean;
  onResize: () => void;
  onSave: () => void;
  onReset: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export default function NoteDialog({ card, isNew, expanded, resized, form, onForm, edited, notice, readOnly, dirty, busy, onResize, onSave, onReset, onDelete, onClose }: Props) {
  // Text that was already typed stays reachable.
  const fixed = readOnly && !dirty, label = isNew ? 'New note' : 'Note', size = expanded ? 'Make smaller' : 'Expand';
  const content = <>
    <div className="task-modal-body" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && dirty) { e.preventDefault(); onSave(); } }}>
      <div className="modal-top">
        <span className="modal-project"><NotebookPen size={15}/>{label}</span>
        <span className="note-tools">
          <button className="icon-btn" onClick={onResize} aria-label={size} title={size} data-autofocus={resized || undefined}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button>
        </span>
      </div>
      {notice && <p className="modal-notice" role="alert">{notice}</p>}
      <fieldset className="task-fields" disabled={fixed}>
        <GrowingTextarea className="title-input" autoFocus={isNew && !resized} aria-label="Note title" placeholder="Title" value={form.title} maxLength={noteLimits.title} onChange={e => onForm({ title: e.target.value.replace(/\n/g, ' ') })} onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          e.currentTarget.blur();
          e.currentTarget.closest('.task-modal-body')!.querySelector<HTMLElement>('.description-input')?.focus();
        }}/>
        <LinkedText label="Text" placeholder={fixed ? '' : 'Write something…'} maxLength={noteLimits.text} value={form.text} fixed={fixed} onChange={text => onForm({ text })}/>
      </fieldset>
      {edited && <p className="created-by">{edited}</p>}
    </div>
    <div className="modal-footer">
      {!isNew && !readOnly && <button className="danger-text-btn" onClick={onDelete}><Trash2 size={15}/>Delete</button>}
      {isNew ? <button className="outline-btn" onClick={onClose}>Cancel</button> : dirty ? <button className="outline-btn" onClick={onReset}>Undo edits</button> : <button className="outline-btn" onClick={onClose}>Close</button>}
      {(isNew || dirty) && <button className="primary-btn" onClick={onSave} disabled={!form.title.trim() || busy || readOnly}>{busy ? 'Saving…' : isNew ? 'Create note' : 'Save changes'}</button>}
    </div>
  </>;
  return expanded ? <NotePage label={label} onClose={onClose}>{content}</NotePage> : <Modal label={label} card={card} className="task-modal note" onClose={onClose}>{content}</Modal>;
}

// The note as a page. It is not a dialog, so the rest of the app stays usable.
function NotePage({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const area = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    window.scrollTo(0, 0);
    area.current!.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    // Before the others, because a menu that is open or the search box closes on Escape too.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || isDialogOpen() || document.querySelector('.pop-menu, .sidebar-open')) return;
      const target = event.target as Element;
      if (!area.current!.contains(target) && target.closest?.('input, textarea, select')) return;
      event.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return <section className="note note-page" aria-label={label} ref={area}>{children}</section>;
}
