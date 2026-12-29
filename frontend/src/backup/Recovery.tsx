import { useEffect, useState } from 'react';
import { bindAccount } from '../account/account';
import { signIn, signInLabel, useAuth } from '../account/auth';
import { checkKey, explainKeyProblem } from '../encryption/accountKey';
import KeySteps, { type MissingKey } from '../encryption/KeySteps';
import { useOwnKey } from '../encryption/keyStore';
import { downloadRaw } from './files';
import { countItems, showDate, useImporter } from './ImportDialog';
import { ConfirmDialog } from '../ui/Modal';
import { replaceUnreadable } from './recover';
import { explain } from './StorageNotice';
import { useLocal } from '../store';
import { updateDevice } from '../store/device';
import { emptyBoard } from '../store/schema';
import { SyncError, type CopyInfo } from '../sync';
import { explainSync } from '../sync/syncProblem';
import { syncEngine } from '../sync/syncSession';

type Found = { state: 'looking' | 'key-needed' } | { state: 'found'; copy: CopyInfo } | { state: 'failed'; reason: string };

const showWhen = (iso: string) => {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString() ? `today at ${date.toLocaleTimeString('en-US', { timeStyle: 'short' })}` : showDate(iso);
};
// What it says elsewhere assumes that the tasks here can still be exported.
const explainCopy = (error: unknown) => error instanceof SyncError && error.code === 'invalid' ? 'The synced tasks in your account are damaged too.' : explainSync(error);

// `item` is its place in the list, `dialog` asks for the encryption key.
function useSyncedTasks({ onUse, onError }: { onUse: () => void; onError: (message: string) => void }) {
  const auth = useAuth(), ownKey = useOwnKey();
  const isSignedIn = auth.status === 'signed-in';
  const [found, setFound] = useState<Found>({ state: 'looking' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<MissingKey | null>(null);
  useEffect(() => {
    if (!isSignedIn) return;
    let current = true;
    const show = (next: Found) => { if (current) setFound(next); };
    const failed = (error: unknown) => show(error instanceof SyncError && error.code === 'key-needed' ? { state: 'key-needed' } : { state: 'failed', reason: explainCopy(error) });
    setFound({ state: 'looking' });
    try { void syncEngine().inspect().then(copy => show({ state: 'found', copy }), failed); } catch (error) { failed(error); }
    return () => { current = false; };
  }, [isSignedIn, auth.userId, ownKey?.id, attempt]);

  // Comes back to this screen, because the tasks still cannot be read.
  const enter = () => { setBusy(true); void signIn().finally(() => setBusy(false)); };
  const again = () => setAttempt(count => count + 1);
  const askForKey = async () => {
    setBusy(true); onError('');
    try { const key = await checkKey(); if (key.state === 'ready') again(); else setMissing(key); }
    catch (error) { onError(explainKeyProblem(error)); }
    setBusy(false);
  };

  const copy = found.state === 'found' && found.copy.exists ? found.copy : null;
  const text = !isSignedIn ? 'If you used sync, sign in to continue with the latest version in your account.'
    : found.state === 'looking' ? 'Looking for synced tasks…'
    : found.state === 'key-needed' ? 'There are synced tasks in this account. Enter your encryption key to open them.'
    : found.state === 'failed' ? found.reason
    : copy ? `The latest version in your account, from ${showWhen(copy.updatedAt)}: ${countItems(Math.max(0, copy.projects - 1), copy.tasks, copy.notes)}.`
    : 'There are no synced tasks in this account.';
  const item = <li>
    <span><b>Use your synced tasks</b><small role="status">{text}</small></span>
    {!isSignedIn ? <button className="outline-btn" disabled={busy || auth.status !== 'signed-out'} onClick={enter}>{signInLabel}</button>
      : found.state === 'key-needed' ? <button className="outline-btn" disabled={busy} onClick={() => void askForKey()}>Enter key</button>
      : found.state === 'failed' ? <button className="outline-btn" onClick={again}>Try again</button>
      : copy && <button className="outline-btn" onClick={onUse}>Use synced tasks</button>}
  </li>;
  const dialog = missing && <KeySteps missing={missing} onReady={() => { setMissing(null); again(); }} onClose={() => setMissing(null)}/>;
  return { item, dialog };
}

// Shown instead of the app when the stored tasks cannot be read. They are only
// replaced once the person has chosen what to do.
export default function Recovery({ onDone }: { onDone: (label: string) => void }) {
  const { reason } = useLocal();
  const auth = useAuth();
  const [confirming, setConfirming] = useState<'synced' | 'empty' | null>(null);
  const [error, setError] = useState('');
  const importer = useImporter(onDone);
  const synced = useSyncedTasks({ onUse: () => setConfirming('synced'), onError: setError });
  const startEmpty = async () => {
    setError('');
    try { await replaceUnreadable(emptyBoard()); updateDevice({ recoveredFrom: undefined }); onDone('Started with an empty board'); } catch (e) { setError(explain(e, 'That did not work. Try again.')); }
  };
  const useSynced = async () => {
    setError('');
    try {
      await syncEngine().recover();
      // Nothing of another account is left here, so what comes from this one belongs to it.
      bindAccount();
      updateDevice({ setUpKey: undefined, recoveredFrom: undefined });
      onDone('Continued with your synced tasks');
    } catch (e) { setError(`Nothing was replaced. ${explainCopy(e)}`); }
  };
  return <main className="recovery">
    <section className="recovery-card">
      <img className="brand-mark" src="/soloboard-mark.svg" alt=""/>
      <h1>Your tasks could not be read</h1>
      <p>The tasks saved in this browser are damaged. Nothing has been changed or deleted.</p>
      <p className="recovery-reason">{reason}</p>
      <ol>
        <li><span><b>Download the raw data</b><small>Keep a copy first. The text of your tasks may still be in it.</small></span><button className="primary-btn" onClick={downloadRaw}>Download</button></li>
        {synced.item}
        <li><span><b>Import a backup</b><small>Continue with a backup file you exported earlier.</small></span><button className="outline-btn" onClick={importer.choose}>Import a backup</button></li>
        <li><span><b>Start empty</b><small>Delete the damaged data and begin with an empty board.</small></span><button className="outline-btn" onClick={() => setConfirming('empty')}>Start empty</button></li>
      </ol>
      {auth.status === 'unavailable' && <p className="field-error" role="alert">The sign-in service cannot be reached right now. Try again later.</p>}
      {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </section>
    {importer.element}
    {synced.dialog}
    {confirming === 'synced' && <ConfirmDialog title="Use your synced tasks?" body="The damaged data in this browser is replaced by the latest version in your account, and sync continues from there. Changes that were not synced yet are lost. Download the raw data first if you want to keep it." action="Replace and continue" onConfirm={() => void useSynced()} onClose={() => setConfirming(null)}/>}
    {confirming === 'empty' && <ConfirmDialog title="Start empty?" body="The damaged data will be deleted from this browser. Download it first if you want to keep it." action="Delete and start empty" onConfirm={() => void startEmpty()} onClose={() => setConfirming(null)}/>}
  </main>;
}
