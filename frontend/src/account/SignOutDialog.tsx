import { useState } from 'react';
import { signOut, useAuth } from './auth';
import { KeepKeyFirst, useOnlyHere } from '../encryption/KeyDisplay';
import { forgetKeys, useOwnKey } from '../encryption/keyStore';
import { forgetDevice } from '../store/device';
import { countBoard, ExportFirst, isEmpty } from '../backup/ImportDialog';
import Modal from '../ui/Modal';
import { explain } from '../backup/StorageNotice';
import { explainSync } from '../sync/syncProblem';
import { flushSync, forgetNotices, useSyncStatus } from '../sync/syncSession';
import { removeEverything, useLocal } from '../store';

export default function SignOutDialog({ onClose }: { onClose: () => void }) {
  const { data, mode } = useLocal(), { userId } = useAuth(), sync = useSyncStatus();
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState<'' | 'signing-out' | 'uploading'>('');
  const [error, setError] = useState('');
  // Tasks written by a newer version cannot be changed by this one.
  const own = useOwnKey(), onlyHere = useOnlyHere(), empty = isEmpty(data);
  const canRemove = mode !== 'newer' && (!empty || !!own || onlyHere.length > 0);
  const isSynced = !!data.sync && data.sync.account === userId;
  // Paused sync has not sent everything, even if nothing here has changed since.
  const isUploaded = !sync.waiting && sync.phase !== 'paused' && !!sync.lastSyncedAt;
  const leave = async () => {
    setBusy('signing-out'); setError('');
    if (remove && canRemove) {
      // First, so that nobody is signed out with the tasks unexpectedly left behind.
      try { await removeEverything(); forgetNotices(); forgetDevice(); forgetKeys(); }
      catch (e) { setError(`You are still signed in. ${explain(e, 'Your tasks could not be removed. Try again.')}`); setBusy(''); return; }
    }
    await signOut().catch(() => undefined);
    onClose();
  };
  const upload = async () => {
    setBusy('uploading'); setError('');
    try { await flushSync(); } catch (e) { setError(`Your changes could not be uploaded. ${explainSync(e)}`); }
    setBusy('');
  };
  return <Modal label="Sign out?" className="modal-small" role="alertdialog" onClose={onClose}>
    <h2>Sign out?</h2>
    <p className="modal-copy">{data.sync ? 'Sync and backup stop until you sign in again. ' : ''}{remove ? 'Your online projects, synced tasks and backups stay in your account.' : 'The tasks in this browser stay here.'}</p>
    {canRemove && <label className="check-row"><input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)}/><span><b>Also remove my tasks from this browser</b><small>For a computer you share with others.</small></span></label>}
    {isSynced && !isUploaded && !remove && <div className="modal-notice" role="note">Your latest changes have not been uploaded, so your other devices do not have them yet.<div className="modal-notice-actions"><button type="button" disabled={!!busy} onClick={() => void upload()}>{busy === 'uploading' ? 'Uploading…' : 'Upload now'}</button></div></div>}
    {remove && canRemove && <KeepKeyFirst/>}
    {remove && canRemove && !empty && (isSynced && isUploaded ? <p className="modal-copy" role="status">{countBoard(data)} will be deleted from this browser. All of it is synced with your account, and your other devices keep it.</p>
      : <div className="modal-notice" role="alert">{countBoard(data)} will be deleted from this browser, and {isSynced ? 'your latest changes have not been uploaded' : 'it is not synced with your account'}. This cannot be undone.
        {isSynced && <p className="export-first"><button type="button" className="outline-btn" disabled={!!busy} onClick={() => void upload()}>{busy === 'uploading' ? 'Uploading…' : 'Upload now'}</button></p>}
        <ExportFirst>Export a backup first</ExportFirst>
      </div>)}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="modal-footer"><button className="outline-btn" data-autofocus onClick={onClose}>Cancel</button><button className={remove && canRemove ? 'danger-btn' : 'primary-btn'} disabled={!!busy} onClick={() => void leave()}>{busy === 'signing-out' ? 'Signing out…' : remove && canRemove ? 'Remove tasks and sign out' : 'Sign out'}</button></div>
  </Modal>;
}
