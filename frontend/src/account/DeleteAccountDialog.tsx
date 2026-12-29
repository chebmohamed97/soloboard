import { useState, type FormEvent } from 'react';
import { explainProblem } from '../backup/onlineBackup';
import { countBoard, ExportFirst, isEmpty, plural } from '../backup/ImportDialog';
import { useLocal, useOnline } from '../store';
import { isAccountKept } from '../store/exhausted';
import type { Project } from '../domain/types';
import Modal from '../ui/Modal';
import TypeToConfirm, { isConfirmed } from '../ui/TypeToConfirm';
import { deleteAccount } from './deleteAccount';

const members = ({ memberCount }: Project) => memberCount ? plural(memberCount, 'member') : 'no members';

// What happens to projects that are not only this person's.
function OnlineProjects() {
  const { projects, status } = useOnline();
  if (status !== 'ready') return <div className="modal-notice" role="note">Projects you share are deleted for everyone. To keep one, select Stop sharing in it first.</div>;
  const owned = projects.filter(p => p.owned);
  return <>
    {owned.length > 0 && <div className="modal-notice" role="note">{plural(owned.length, 'project')} you share {owned.length === 1 ? 'is' : 'are'} deleted for everyone: {owned.map((p, i) => <span key={p.id}>{i > 0 && (i === owned.length - 1 ? ' and ' : ', ')}<b>{p.name}</b> ({members(p)})</span>)}. To keep {owned.length === 1 ? 'it' : 'one'}, select Stop sharing in it first.</div>}
    {projects.some(p => !p.owned) && <p className="modal-copy">You leave projects that others share with you. Tasks you added there stay, without your name.</p>}
  </>;
}

// Stays open if the sign-in ends while it is, so that its result is seen.
export default function DeleteAccountDialog({ onClose, onDeleted }: { onClose: () => void; onDeleted: (cleared: boolean) => void }) {
  const { data, mode } = useLocal();
  const [clear, setClear] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Tasks written by a newer version cannot be changed by this one.
  const canClear = mode !== 'newer' && !isEmpty(data);
  const close = () => { if (!busy) onClose(); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !isConfirmed(typed)) return;
    setBusy(true); setError('');
    try { onDeleted(await deleteAccount(clear && canClear)); }
    catch (e) {
      setError(isAccountKept(e) ? 'Everything online was deleted, but not your account itself. Try again.' : `Your account was not deleted. ${explainProblem(e)}`);
      setBusy(false);
    }
  };
  return <Modal label="Delete your account?" className="modal-small" role="alertdialog" onClose={close}>
    <form onSubmit={event => void submit(event)}>
      <h2>Delete your account?</h2>
      <p className="modal-copy">This deletes your account, the synced copy and all backups. You are signed out on all your devices. This cannot be undone.</p>
      <OnlineProjects/>
      {canClear && <label className="check-row"><input type="checkbox" checked={clear} disabled={busy} onChange={e => setClear(e.target.checked)}/><span><b>Also clear this browser</b><small>Otherwise your {countBoard(data)} stay here, without an account.</small></span></label>}
      <TypeToConfirm value={typed} onChange={setTyped} disabled={busy}/>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="modal-footer"><ExportFirst>Export a backup first</ExportFirst><button type="button" className="outline-btn" disabled={busy} onClick={close}>Cancel</button><button className="danger-btn" disabled={busy || !isConfirmed(typed)}>{busy ? 'Deleting…' : 'Delete account'}</button></div>
    </form>
  </Modal>;
}
