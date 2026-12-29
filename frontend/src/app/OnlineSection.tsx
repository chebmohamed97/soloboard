import { useState } from 'react';
import { LogOut, RefreshCw } from 'lucide-react';
import { retrySignIn, signIn, signInLabel, useAuth } from '../account/auth';
import BackupList from '../backup/BackupList';
import type { Confirmation } from '../ui/Modal';
import EncryptionKeyRow from '../encryption/EncryptionKeyRow';
import type { NewKey } from '../encryption/useNewKey';
import SignOutDialog from '../account/SignOutDialog';
import SyncSection from './SyncSection';
import type { SyncSetup } from '../sync/SyncSetup';
import { useLocal } from '../store';
import { initialsOf } from '../tasks/tasks';

function SignedOut({ syncSetup }: { syncSetup: SyncSetup }) {
  const auth = useAuth(), { mode, data } = useLocal();
  const [busy, setBusy] = useState(false);
  const enter = () => { setBusy(true); void signIn().finally(() => setBusy(false)); };
  const problem = auth.problem && <p className="field-error" role="alert">{auth.problem}</p>;
  if (data.sync) return <div className="data-card">
    <p className="data-warning">You are signed out, so sync and backup are paused.</p>
    <p>Sign in again to continue. The tasks in this browser are not affected.</p>
    {problem}
    <div className="data-actions"><button className="primary-btn" disabled={busy} onClick={enter}>{signInLabel}</button></div>
  </div>;
  return <div className="data-card">
    <p>Your tasks stay in this browser, and nothing is uploaded until you turn on sync and backup.</p>
    <p>Signing in alone opens your online projects and backups. It uploads nothing.</p>
    {problem}
    <div className="data-actions">
      <button className="primary-btn" disabled={busy || syncSetup.busy || mode !== 'stored'} onClick={syncSetup.start}><RefreshCw size={15}/>Sync and back up</button>
      <button className="outline-btn" disabled={busy} onClick={enter}>Sign in only</button>
    </div>
  </div>;
}

type Props = { syncSetup: SyncSetup; newKey: NewKey; onConfirm: (confirmation: Confirmation) => void; onToast: (label: string) => void; onError: (message: string) => void };

export default function OnlineSection({ syncSetup, newKey, onConfirm, onToast, onError }: Props) {
  const auth = useAuth();
  const [leaving, setLeaving] = useState(false);
  const signOutButton = <button className="outline-btn" onClick={() => setLeaving(true)}><LogOut size={15}/>Sign out</button>;
  return <>
    {auth.status === 'signed-out' ? <SignedOut syncSetup={syncSetup}/>
      : auth.status === 'restoring' ? <div className="data-card"><p role="status">Signing you in…</p></div>
      : auth.status === 'unavailable' ? <div className="data-card"><p role="alert">The sign-in service cannot be reached, so your online projects and backups are unavailable. The tasks in this browser are not affected.</p><div className="data-actions"><button className="outline-btn" onClick={() => void retrySignIn()}>Try again</button>{signOutButton}</div></div>
      : <div className="online-cards">
        <div className="data-card">
          <div className="account"><span className="avatar profile-avatar" aria-hidden="true">{initialsOf(auth.name) || 'U'}</span><span className="account-copy"><b>{auth.name}</b>{auth.email && <small>{auth.email}</small>}</span>{signOutButton}</div>
          <SyncSection setup={syncSetup} onConfirm={onConfirm} onToast={onToast} onError={onError}/>
          <EncryptionKeyRow newKey={newKey} onToast={onToast}/>
        </div>
        <BackupList onConfirm={onConfirm} onToast={onToast} onError={onError}/>
      </div>}
    {leaving && <SignOutDialog onClose={() => setLeaving(false)}/>}
  </>;
}
