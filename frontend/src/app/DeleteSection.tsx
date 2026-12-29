import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useAuth } from '../account/auth';
import DeleteAccountDialog from '../account/DeleteAccountDialog';
import { countBoard, ExportFirst } from '../backup/ImportDialog';
import { explain } from '../backup/StorageNotice';
import { KeepKeyFirst } from '../encryption/KeyDisplay';
import { forgetKeys } from '../encryption/keyStore';
import { removeEverything, useLocal } from '../store';
import { forgetDevice } from '../store/device';
import { explainSync } from '../sync/syncProblem';
import { forgetNotices, syncEngine } from '../sync/syncSession';
import type { Confirmation } from '../ui/Modal';

type Props = { onConfirm: (confirmation: Confirmation) => void; onCopyDeleted: () => void; onToast: (label: string) => void; onError: (message: string) => void };

export default function DeleteSection({ onConfirm, onCopyDeleted, onToast, onError }: Props) {
  const { data, mode } = useLocal(), isSignedIn = useAuth().status === 'signed-in';
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const exportFirst = <ExportFirst>Export a backup first</ExportFirst>;

  const clear = () => onConfirm({
    title: 'Clear this browser?', action: 'Clear this browser',
    body: `${countBoard(data)} will be deleted from this browser. ${data.sync ? 'Sync is turned off here first, so your other devices and your synced copy keep their tasks.' : 'Your account is not affected.'}`,
    extra: <KeepKeyFirst/>, first: exportFirst,
    onConfirm: () => void removeEverything().then(() => { forgetNotices(); forgetDevice(); forgetKeys(); onToast('This browser was cleared'); }, error => onError(explain(error, 'Your tasks could not be removed. Try again.'))),
  });
  const deleteCopy = async () => {
    setBusy(true);
    try { await syncEngine().deleteCopy(); onToast('Your synced copy was deleted'); }
    catch (error) { onError(`Your synced copy was not deleted. ${explainSync(error)}`); }
    setBusy(false);
    onCopyDeleted();
  };
  const askToDeleteCopy = () => onConfirm({
    title: 'Delete your synced copy?', action: 'Delete synced copy',
    body: 'This deletes the latest version of your tasks from your account, and turns off sync on all your devices. This cannot be undone.',
    extra: <p className="modal-copy">Each browser keeps the tasks it has now. Shared projects and your account stay.</p>,
    first: exportFirst,
    onConfirm: () => void deleteCopy(),
  });
  const onDeleted = (cleared: boolean) => {
    setDeleting(false);
    if (cleared) onToast('Your account was deleted');
    else onError('Your account was deleted, but the tasks in this browser could not be removed.');
  };

  return <section className="section data-section" aria-labelledby="data-delete">
    <div className="data-intro">
      <h2 id="data-delete">Delete data</h2>
      <p>Choose what to delete. None of this can be undone.</p>
    </div>
    <div className="data-card delete-rows">
      <div className="setting">
        <span className="setting-copy"><b>Tasks in this browser</b><small>{countBoard(data)}. Your account and your other devices are not affected.</small></span>
        <button className="outline-btn" disabled={mode === 'newer'} onClick={clear}><Trash2 size={15}/>Clear this browser</button>
      </div>
      {isSignedIn && <div className="setting">
        <span className="setting-copy"><b>Synced copy</b><small>The latest version in your account. Turns sync off on all devices, and each keeps its tasks. Shared projects stay.</small></span>
        <button className="outline-btn" disabled={busy} onClick={askToDeleteCopy}><Trash2 size={15}/>{busy ? 'Deleting…' : 'Delete synced copy'}</button>
      </div>}
      {isSignedIn && <div className="setting">
        <span className="setting-copy"><b>Account</b><small>Your SoloBoard account with everything stored online, including the projects you share.</small></span>
        <button className="outline-btn is-danger" disabled={busy} onClick={() => setDeleting(true)}><Trash2 size={15}/>Delete account</button>
      </div>}
    </div>
    {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} onDeleted={onDeleted}/>}
  </section>;
}
