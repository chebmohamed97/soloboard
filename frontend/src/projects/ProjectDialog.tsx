import { useState } from 'react';
import { columnsProblem, defaultColumns } from '../domain/columns';
import { draftOf } from './columnsDraft';
import ColumnsEditor from './ColumnsEditor';
import Modal from '../ui/Modal';
import { explain, failureText, isStorageFailure, StorageActions } from '../backup/StorageNotice';
import { createProject, renameProject, useLocal } from '../store';
import type { Project } from '../domain/types';

export default function ProjectDialog({ project, onClose, onCreated, onDeleteFinished }: { project?: Project; onClose: () => void; onCreated: (project: Project) => void; onDeleteFinished: (count: number) => void }) {
  const [name, setName] = useState(project?.name ?? '');
  const [draft, setDraft] = useState(() => draftOf(defaultColumns()));
  const [customizing, setCustomizing] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { failure } = useLocal();
  const save = async () => {
    if (!name.trim() || busy) return;
    const invalid = project ? null : columnsProblem(draft.columns);
    setProblem(invalid ?? '');
    if (invalid) { setCustomizing(true); return; }
    setBusy(true); setError(null);
    try {
      if (project) await renameProject(project.id, name.trim()); else onCreated(await createProject(name.trim(), draft.columns));
      onClose();
    } catch (e) { setError(e); setBusy(false); }
  };
  const storage = isStorageFailure(error);
  return <Modal label={project ? 'Rename project' : 'New project'} className="modal-small" onClose={onClose}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2>{project ? 'Rename project' : 'New project'}</h2>
      <label className="input-label" htmlFor="project-name">Name</label>
      <input id="project-name" className="text-input" autoFocus placeholder="e.g. Website redesign" value={name} maxLength={200} onChange={e => setName(e.target.value)}/>
      {!project && <>
        <div className="columns-summary"><span className="input-label">Columns</span><button type="button" className="text-btn" aria-expanded={customizing} onClick={() => setCustomizing(!customizing)}>{customizing ? 'Hide' : 'Customize'}</button></div>
        {customizing ? <ColumnsEditor draft={draft} onChange={next => { setProblem(''); setDraft(next); }}/> : <p>{draft.columns.map(c => c.name.trim() || 'No name').join(' · ')}</p>}
        {problem && <p className="field-error" role="alert">{problem}</p>}
      </>}
      {storage && failure && <p className="modal-notice" role="alert">{failureText(failure)} <span className="modal-notice-actions"><StorageActions onDeleteFinished={onDeleteFinished}/></span></p>}
      {!!error && !storage && <p className="field-error" role="alert">{explain(error, 'The project could not be saved. Try again.')}</p>}
      <div className="modal-footer"><button type="button" className="outline-btn" onClick={onClose}>Cancel</button><button type="submit" className="primary-btn" disabled={!name.trim() || busy}>{project ? 'Save' : 'Create project'}</button></div>
    </form>
  </Modal>;
}
