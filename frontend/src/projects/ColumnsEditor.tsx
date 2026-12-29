import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { doneColumn, maxColumnName, maxColumns, shownChoices, shownIn } from '../domain/columns';
import { addColumn, chooseDone, chooseShown, removeColumn, renameColumn, shiftColumn, type ColumnsDraft } from './columnsDraft';
import { newId } from '../store/edits';

// The list of columns, used both for a new project and for an existing one.
export default function ColumnsEditor({ draft, onChange }: { draft: ColumnsDraft; onChange: (draft: ColumnsDraft) => void }) {
  const { columns } = draft;
  const list = useRef<HTMLUListElement>(null);
  // Where the keyboard goes once the list has changed: a column and what in it.
  const focus = useRef<{ id: string; parts: string[] } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!focus.current) return;
    const { id, parts } = focus.current;
    focus.current = null;
    const row = list.current?.querySelector(`[data-column="${id}"]`);
    parts.map(part => row?.querySelector<HTMLElement>(`[data-part="${part}"]:not(:disabled)`)).find(Boolean)?.focus();
  }, [columns]);

  const add = () => { const id = newId(); focus.current = { id, parts: ['name'] }; onChange(addColumn(draft, id)); };
  const shift = (id: string, by: 1 | -1) => {
    focus.current = { id, parts: by < 0 ? ['up', 'down'] : ['down', 'up'] };
    const next = shiftColumn(draft, id, by), index = next.columns.findIndex(c => c.id === id);
    setAnnouncement(`${next.columns[index].name || 'Column'} is now ${index + 1} of ${next.columns.length}`);
    onChange(next);
  };
  const remove = (id: string) => {
    const index = columns.findIndex(c => c.id === id);
    focus.current = { id: (columns[index + 1] ?? columns[index - 1]).id, parts: ['remove', 'name'] };
    setAnnouncement(`${columns[index].name || 'Column'} removed`);
    onChange(removeColumn(draft, id));
  };
  // Enter moves on to the next name instead of saving a half-finished list.
  const next = (index: number) => {
    if (index + 1 < columns.length) list.current?.querySelectorAll<HTMLElement>('[data-part="name"]')[index + 1].focus();
    else if (columns[index].name.trim() && columns.length < maxColumns) add();
  };

  return <div className="columns-editor">
    <ul ref={list} aria-label="Columns">{columns.map((column, index) => {
      const name = column.name.trim() || `column ${index + 1}`;
      return <li key={column.id} data-column={column.id} className={`color-${column.color}`}>
        <i className="status-dot"/>
        <input className="text-input" data-part="name" aria-label={`Name of column ${index + 1}`} placeholder="Column name" value={column.name} maxLength={maxColumnName}
          onChange={e => onChange(renameColumn(draft, column.id, e.target.value))}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); next(index); } }}/>
        <button type="button" className="icon-btn" data-part="up" aria-label={`Move ${name} up`} title="Move up" disabled={index === 0} onClick={() => shift(column.id, -1)}><ArrowUp size={15}/></button>
        <button type="button" className="icon-btn" data-part="down" aria-label={`Move ${name} down`} title="Move down" disabled={index === columns.length - 1} onClick={() => shift(column.id, 1)}><ArrowDown size={15}/></button>
        <button type="button" className="icon-btn" data-part="remove" aria-label={`Delete ${name}`} title={columns.length === 1 ? 'A board needs at least one column' : 'Delete'} disabled={columns.length === 1} onClick={() => remove(column.id)}><Trash2 size={15}/></button>
      </li>;
    })}</ul>
    {columns.length < maxColumns ? <button type="button" className="quick-add-btn" onClick={add}><Plus size={15}/>Add column</button> : <p className="columns-note">A board can have up to {maxColumns} columns.</p>}
    <label className="columns-choice"><span>Done column</span>
      <select value={doneColumn(draft)?.id ?? ''} onChange={e => onChange(chooseDone(draft, e.target.value))}>
        <option value="">None</option>
        {columns.map((column, index) => <option key={column.id} value={column.id} disabled={columns.length === 1}>{column.name.trim() || `Column ${index + 1}`}</option>)}
      </select>
    </label>
    <p className="columns-note">{doneColumn(draft) ? 'Tasks in the done column are finished. Ticking a task moves it there.' : 'Without a done column, tasks have no checkbox and always stay open.'}</p>
    {doneColumn(draft) && <>
      <label className="columns-choice"><span>Finished tasks to show</span>
        <select value={shownIn(draft)} onChange={e => onChange(chooseShown(draft, shownChoices.find(n => String(n) === e.target.value)!))}>
          {shownChoices.map(n => <option key={n} value={n}>{n === 'all' ? 'All' : `${n} newest`}</option>)}
        </select>
      </label>
      <p className="columns-note">Older ones are kept in a pile below. Nothing is deleted.</p>
    </>}
    <p className="sr-only" role="status">{announcement}</p>
  </div>;
}
