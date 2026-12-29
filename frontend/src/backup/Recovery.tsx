import { useState } from 'react';
import { signIn, signInLabel, useAuth } from '../account/auth';
import BackupList from './BackupList';
import { downloadRaw } from './files';
import { useImporter } from './ImportDialog';
import { ConfirmDialog, type Confirmation } from '../ui/Modal';
import { replaceUnreadable } from './recover';
import { explain } from './StorageNotice';
import { useLocal } from '../store';
import { emptyBoard } from '../store/schema';

// Shown instead of the app when the stored tasks cannot be read. They are only
// replaced once the person has chosen what to do.
export default function Recovery({ onDone }: { onDone: (label: string) => void }) {
  const { reason } = useLocal();
  const auth = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [entering, setEntering] = useState(false);
  const [error, setError] = useState('');
  const importer = useImporter(onDone);
  // Comes back to this screen, because the tasks still cannot be read.
  const enter = () => { setEntering(true); void signIn().finally(() => setEntering(false)); };
  const signedIn = auth.status === 'signed-in';
  const startEmpty = async () => {
    setError('');
    try { await replaceUnreadable(emptyBoard()); onDone('Started with an empty board'); } catch (e) { setError(explain(e, 'That did not work. Try again.')); }
  };
  return <main className="recovery">
    <section className="recovery-card">
      <img className="brand-mark" src="/soloboard-mark.svg" alt=""/>
      <h1>Your tasks could not be read</h1>
      <p>The tasks saved in this browser are damaged. Nothing has been changed or deleted.</p>
      <p className="recovery-reason">{reason}</p>
      <ol>
        <li><span><b>Download the raw data</b><small>Keep a copy first. The text of your tasks may still be in it.</small></span><button className="primary-btn" onClick={downloadRaw}>Download</button></li>
        <li><span><b>Import a backup</b><small>Continue with a backup file you exported earlier.</small></span><button className="outline-btn" onClick={importer.choose}>Import a backup</button></li>
        <li><span><b>Restore an online backup</b><small>{signedIn ? 'Choose one of the backups in your account below.' : 'If you backed up or synced online, sign in to see your backups.'}</small></span>{!signedIn && <button className="outline-btn" disabled={entering || auth.status === 'restoring' || auth.status === 'unavailable'} onClick={enter}>{signInLabel}</button>}</li>
        <li><span><b>Start empty</b><small>Delete the damaged data and begin with an empty board.</small></span><button className="outline-btn" onClick={() => setConfirming(true)}>Start empty</button></li>
      </ol>
      {signedIn && <BackupList onConfirm={setConfirmation} onToast={onDone} onError={setError}/>}
      {auth.status === 'unavailable' && <p className="field-error" role="alert">The sign-in service cannot be reached right now. Try again later.</p>}
      {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </section>
    {importer.element}
    {confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(null)}/>}
    {confirming && <ConfirmDialog title="Start empty?" body="The damaged data will be deleted from this browser. Download it first if you want to keep it." action="Delete and start empty" onConfirm={() => void startEmpty()} onClose={() => setConfirming(false)}/>}
  </main>;
}
