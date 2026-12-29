import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../account/auth';
import { listed, plural } from '../backup/ImportDialog';
import AddDevice from '../encryption/AddDevice';
import { useOwnKey } from '../encryption/keyStore';
import type { Confirmation } from '../ui/Modal';
import { useNow } from '../backup/onlineBackup';
import { timeAgo } from './status';
import { useLocal } from '../store';
import type { CopyInfo } from '../sync';
import { explainSync, syncProblemText } from '../sync/syncProblem';
import { syncEngine, useSyncStatus } from '../sync/syncSession';
import type { SyncSetup } from '../sync/SyncSetup';

type Props = { setup: SyncSetup; onConfirm: (confirmation: Confirmation) => void; onToast: (label: string) => void; onError: (message: string) => void };

// The switch for this device, and the copy in the account that it exchanges with.
export default function SyncSection({ setup, onConfirm, onToast, onError }: Props) {
  const { userId } = useAuth(), { data, mode } = useLocal();
  const sync = useSyncStatus(), now = Math.max(useNow(), Date.now());
  const ownKey = useOwnKey();
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState<CopyInfo | null>(null);
  const isOurs = data.sync?.account === userId, isOn = !!data.sync && isOurs;
  // Shows that the account has synced tasks before someone turns it on. Counting
  // them takes the key.
  useEffect(() => {
    setCopy(null);
    if (isOn || setup.busy) return;
    let current = true;
    try { void syncEngine().inspect().then(found => { if (current) setCopy(found); }, () => undefined); } catch { /* the sign-in just ended */ }
    return () => { current = false; };
  }, [isOn, setup.busy, userId, ownKey?.id]);

  const run = async (action: () => Promise<void>, done: string, failed: string) => {
    setBusy(true);
    try { await action(); onToast(done); }
    catch (error) { onError(`${failed} ${explainSync(error)}`); }
    setBusy(false);
  };
  const turnOff = () => onConfirm({
    title: 'Turn off sync and backup on this device?', action: 'Turn off',
    body: `Your tasks stay in this browser, but changes made here are no longer uploaded or backed up. Your other devices, the synced copy in your account and your online backups are not affected.${sync.waiting ? ' Your latest changes have not been uploaded yet, so your other devices do not get them.' : ''}`,
    onConfirm: () => void run(() => syncEngine().disable(), 'Sync and backup are off on this device', 'Sync and backup could not be turned off.'),
  });

  const problem = isOn && sync.phase === 'paused' && sync.paused ? syncProblemText(sync.paused.reason, sync.paused.message) : '';
  const last = sync.lastSyncedAt ? ` Last synced ${timeAgo(sync.lastSyncedAt, now)}.` : '';
  const status = setup.busy && !isOn ? 'Turning on…'
    : !isOn ? copy?.exists ? `Your account has ${listed([plural(Math.max(0, copy.projects - 1), 'synced project'), plural(copy.tasks, 'synced task'), ...(copy.notes ? [plural(copy.notes, 'synced note')] : [])])}.` : 'Changes stay in this browser and are not backed up online.'
    : problem ? `Paused. ${problem}`
    : sync.phase === 'offline' ? `You are offline. Changes are uploaded once you are connected.${last}`
    : sync.phase === 'retrying' ? `The server cannot be reached right now. Trying again shortly.${last}`
    : sync.waiting ? `Your latest changes are waiting to upload.${last}`
    : sync.phase === 'syncing' ? 'Syncing…' : `${last.trim()} A backup is kept for each of the last 7 days with changes.`.trim();
  return <>
    {data.sync && !isOurs && <div className="modal-notice" role="note">The tasks in this browser are synced with another account, so sync and backup are paused.<div className="modal-notice-actions"><button disabled={setup.busy} onClick={setup.start}>Sync them with this account</button></div></div>}
    <div className="setting">
      <span className="setting-copy"><b id="sync-device">Sync and backup</b><small id="sync-device-status" className={problem ? 'is-problem' : ''}>{status}</small></span>
      <button className="switch" role="switch" aria-checked={isOn} aria-labelledby="sync-device" aria-describedby="sync-device-status" disabled={busy || setup.busy || mode !== 'stored'} onClick={isOn ? turnOff : setup.start}><i/></button>
    </div>
    {isOn && <div className="data-actions">
      <button className="outline-btn" disabled={busy || sync.phase === 'syncing'} onClick={() => void run(() => syncEngine().syncNow(), 'Synced', 'Sync did not work.')}><RefreshCw size={15}/>Sync now</button>
      <AddDevice/>
    </div>}
  </>;
}
