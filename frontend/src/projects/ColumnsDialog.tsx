import { useEffect, useState } from 'react';
import { columnsProblem, sameColumns } from '../domain/columns';
import { doneChange, draftOf, sendTasksTo } from './columnsDraft';
import ColumnsEditor from './ColumnsEditor';
import Modal from '../ui/Modal';
import { explain, failureText, isStorageFailure, StorageActions } from '../backup/StorageNotice';
import { isConflict, updateColumns, useLocal } from '../store';
import type { Project, Task } from '../domain/types';

const count = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

// tasks are those of the project.
export default function ColumnsDialog({ project, tasks, onClose, onDeleteFinished }: { project: Project; tasks: Task[]; onClose: () => void; onDeleteFinished: (count: number) => void }) {
  // The list the person started from.
  const [before, setBefore] = useState(project.columns);
  const [draft, setDraft] = useState(draftOf(project.columns));
  const [problem, setProblem] = useState('');
  const [notStored, setNotStored] = useState(false);
  const [busy, setBusy] = useState(false);
  const { failure } = useLocal();

  // Changed in another tab or on another device: start again from what is there now.
  useEffect(() => {
    if (busy || sameColumns(project.columns, before)) return;
    if (draft.columns !== before) setProblem('The columns were changed somewhere else. Here are the current ones, without your changes.');
    setBefore(project.columns);
    setDraft(draftOf(project.columns));
  }, [project.columns, busy]);

  const tasksIn = (id: string) => tasks.filter(t => t.status === id).length;
  const removed = before.filter(c => !draft.columns.some(other => other.id === c.id) && tasksIn(c.id));
  const { finished, opened } = doneChange(before, draft, tasks.map(t => t.status));

  const save = async () => {
    if (busy) return;
    const invalid = columnsProblem(draft.columns);
    setProblem(invalid ?? ''); setNotStored(false);
    if (invalid) return;
    setBusy(true);
    try {
      // Only for tasks that are on screen here. Others make the change fail, so that they are asked about too.
      const moves = Object.fromEntries(removed.map(c => [c.id, draft.moves[c.id]]));
      await updateColumns({ id: project.id, before, columns: draft.columns, moves });
      onClose();
    } catch (error) {
      if (isStorageFailure(error)) setNotStored(true);
      else setProblem(isConflict(error) ? 'The board was changed somewhere else. Check the columns and save again.' : explain(error, 'The columns could not be saved. Try again.'));
      setBusy(false);
    }
  };

  return <Modal label="Edit columns" className="modal-small" onClose={onClose}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2>Edit columns</h2>
      <ColumnsEditor draft={draft} onChange={next => { setProblem(''); setDraft(next); }}/>
      {removed.map(column => <label className="columns-choice" key={column.id}><span>Move {count(tasksIn(column.id))} from “{column.name}” to</span>
        <select value={draft.moves[column.id]} onChange={e => setDraft(sendTasksTo(draft, column.id, e.target.value))}>{draft.columns.map((c, index) => <option key={c.id} value={c.id}>{c.name.trim() || `Column ${index + 1}`}</option>)}</select>
      </label>)}
      {(finished > 0 || opened > 0) && <p className="modal-notice" role="status">When you save, {[finished && `${count(finished)} will be finished`, opened && `${count(opened)} will be open again`].filter(Boolean).join(' and ')}.</p>}
      {notStored && failure && <p className="modal-notice" role="alert">{failureText(failure)} <span className="modal-notice-actions"><StorageActions onDeleteFinished={onDeleteFinished}/></span></p>}
      {problem && <p className="field-error" role="alert">{problem}</p>}
      <div className="modal-footer"><button type="button" className="outline-btn" onClick={onClose}>Cancel</button><button type="submit" className="primary-btn" disabled={busy}>Save</button></div>
    </form>
  </Modal>;
}
