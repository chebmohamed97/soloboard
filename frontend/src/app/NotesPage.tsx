import { memo } from 'react';
import { NotebookPen, Plus } from 'lucide-react';
import { isoDay } from '../domain/dates';
import type { Note } from '../domain/types';
import { editedLabel, latestFirst, preview } from '../notes/notes';
import { useClock } from '../ui/useNow';

type Props = { notes: Note[]; forAgents: boolean; canAdd: boolean; onOpen: (note: Note) => void; onNew: () => void };

export default memo(function NotesPage({ notes, forAgents, canAdd, onOpen, onNew }: Props) {
  // The notes say “Today” and “Yesterday”.
  useClock(isoDay);
  return <div className="page page-narrow">
    <header className="page-head">
      <div><h1>Notes</h1><p>{forAgents ? 'Only you and your connected agents can see these.' : 'Only you can see these.'}</p></div>
      {notes.length > 0 && <div className="page-actions"><button className="outline-btn" disabled={!canAdd} onClick={onNew}><Plus size={16}/>New note</button></div>}
    </header>
    {notes.length ? <ul className="task-rows notes">{latestFirst(notes).map(note => <li className="task-row" data-card={note.id} key={note.id}><button className="task-row-main" onClick={() => onOpen(note)}>
      <span className="task-row-copy"><span className="task-row-title">{note.title}</span>{preview(note) && <span className="task-row-description">{preview(note)}</span>}</span>
      <span className="task-row-meta"><span className="due">{editedLabel(note.updatedAt)}</span></span>
    </button></li>)}</ul>
      : <div className="empty"><div className="empty-icon"><NotebookPen size={24}/></div><h2>No notes yet</h2><p>Keep what is not a task: ideas, links, things to remember.</p><button className="primary-btn" disabled={!canAdd} onClick={onNew}><Plus size={16}/>New note</button></div>}
  </div>;
});
