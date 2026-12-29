import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useAuth } from '../account/auth';
import DeleteAccountDialog from '../account/DeleteAccountDialog';
import { countBoard, ExportFirst } from '../backup/ImportDialog';
import { listBackups } from '../backup/onlineBackup';
import { explain } from '../backup/StorageNotice';
import { KeepKeyFirst } from '../encryption/KeyDisplay';
import { forgetKeys } from '../encryption/keyStore';
import { removeEverything, useLocal } from '../store';
import { forgetDevice } from '../store/device';
import { explainSync } from '../sync/syncProblem';
import { forgetNotices, syncEngine } from '../sync/syncSession';
import type { Confirmation } from '../ui/Modal';

function AllBackups() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let current = true;
    listBackups().then(backups => { if (current) setCount(backups.length); }, () => undefined);
    return () => { current = false; };
  }, []);
  return <>{count > 1 ? `all ${count} backups` : 'all backups'}</>;
}

type Props = { onConfirm: (confirmation: Confirmation) => void; onOnlineDeleted: () => void; onToast: (label: string) => void; onError: (message: string) => void };

export default function DeleteSection({ onConfirm, onOnlineDeleted, onToast, onError }: Props) {
  const { data, mode } = useLocal(), isSignedIn = useAuth().status === 'signed-in';
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const exportFirst = <ExportFirst>Export a backup first</ExportFirst>;

  const clear = () => onConfirm({
    title: 'Clear this browser?', action: 'Clear this browser',
    body: `${countBoard(data)} will be deleted from this browser. ${data.sync ? 'Sync is turned off here first, so your other devices, your synced copy and your online backups keep their tasks.' : 'Online projects and online backups are not affected.'}`,
    extra: <KeepKeyFirst/>, first: exportFirst,
    onConfirm: () => void removeEverything().then(() => { forgetNotices(); forgetDevice(); forgetKeys(); onToast('This browser was cleared'); }, error => onError(explain(error, 'Your tasks could not be removed. Try again.'))),
  });
  const deleteOnline = async () => {
    setBusy(true);
    try { await syncEngine().deleteCopyAndBackups(); onToast('Your online data was deleted'); }
    catch (error) { onError(`Your online data was not deleted. ${explainSync(error)}`); }
    setBusy(false);
    onOnlineDeleted();
  };
  const askToDeleteOnline = () => onConfirm({
    title: 'Delete your online data?', action: 'Delete online data',
    body: <>This deletes the synced copy and <AllBackups/> from your account, and turns off sync and backup on all your devices. This cannot be undone.</>,
    extra: <>
      <p className="modal-copy">Each browser keeps the tasks it has now. Shared projects and your account stay.</p>
    </>,
    first: exportFirst,
    onConfirm: () => void deleteOnline(),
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
        <span className="setting-copy"><b>Online data</b><small>The synced copy and all backups in your account. Shared projects stay.</small></span>
        <button className="outline-btn" disabled={busy} onClick={askToDeleteOnline}><Trash2 size={15}/>{busy ? 'Deleting…' : 'Delete online data'}</button>
      </div>}
      {isSignedIn && <div className="setting">
        <span className="setting-copy"><b>Account</b><small>Your SoloBoard account with everything stored online, including the projects you share.</small></span>
        <button className="outline-btn is-danger" disabled={busy} onClick={() => setDeleting(true)}><Trash2 size={15}/>Delete account</button>
      </div>}
    </div>
    {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} onDeleted={onDeleted}/>}
  </section>;
}
