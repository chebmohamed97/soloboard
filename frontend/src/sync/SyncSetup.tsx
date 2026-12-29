import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { bindAccount, ownership } from '../account/account';
import { authState, signIn, signInLabel, useAuth } from '../account/auth';
import { countBoard, countItems, ExportFirst, isEmpty, showDate } from '../backup/ImportDialog';
import { dropIntent, takeIntent } from '../account/intent';
import Modal, { ConfirmDialog } from '../ui/Modal';
import { checkKey, explainKeyProblem } from '../encryption/accountKey';
import KeySteps, { type MissingKey } from '../encryption/KeySteps';
import { deviceSettings, updateDevice } from '../store/device';
import { local, useLocal } from '../store';
import { SyncError, type CopyInfo, type EnableMode } from '.';
import { explainSync } from './syncProblem';
import { syncEngine } from './syncSession';

type Copy = Extract<CopyInfo, { exists: true }>;
type Step = { kind: 'explain' } | { kind: 'other-account' } | { kind: 'key'; missing: MissingKey } | { kind: 'choose' | 'replace'; copy: Copy };
type Options = { onToast: (label: string) => void; onProblem: (message: string, retry?: () => void) => void };
// start explains it first. begin goes on for someone who has asked for it already.
export type SyncSetup = { busy: boolean; start: () => void; begin: () => void };

function Explanation({ busy, onStart, onClose }: { busy: boolean; onStart: () => void; onClose: () => void }) {
  const auth = useAuth(), { data, mode } = useLocal();
  const isSignedIn = auth.status === 'signed-in';
  return <Modal label="Sync" onClose={onClose}>
    <div className="modal-top"><h2>Sync</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
    <p className="modal-copy">Shows the same tasks on every device where you sign in and turn this on. Your account keeps the latest version only.</p>
    <dl className="explanation">
      <div><dt>What is uploaded</dt><dd>All projects, tasks and notes in this browser, with their descriptions, dates and sub-tasks. Shared projects are online already.</dd></div>
      <div><dt>When</dt><dd>Shortly after you change something. Changes from your other devices arrive while SoloBoard is open.</dd></div>
      <div><dt>Who can read it</dt><dd>Only your devices can read it. The people who run this server cannot, because it is encrypted with a key that never reaches the server.</dd></div>
    </dl>
    <p className="modal-copy">Your tasks also stay in this browser and keep working offline. You can turn this off at any time.</p>
    {mode === 'memory' && !isSignedIn && !isEmpty(data) && <div className="modal-notice" role="note">This browser is not saving your tasks, and signing in reloads this page. Export them first, or they are lost.<ExportFirst>Export a backup</ExportFirst></div>}
    {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
    <div className="modal-footer"><button className="outline-btn" onClick={onClose}>Cancel</button><button className="primary-btn" data-autofocus disabled={busy} onClick={onStart}>{isSignedIn ? 'Turn on sync' : signInLabel}</button></div>
  </Modal>;
}

function OtherAccount({ onContinue, onClose }: { onContinue: () => void; onClose: () => void }) {
  const auth = useAuth(), { data } = useLocal();
  return <Modal label="Use a different account?" className="modal-small" role="alertdialog" onClose={onClose}>
    <h2>Use a different account?</h2>
    <p className="modal-copy">The tasks in this browser belong to another account. If you continue, {countBoard(data)} will be synced with the account of {auth.email || auth.name}.</p>
    <p className="modal-copy">This browser stops syncing with the other account. What is stored there stays there.</p>
    <div className="modal-footer"><button className="outline-btn" data-autofocus onClick={onClose}>Cancel</button><button className="primary-btn" onClick={onContinue}>Use this account</button></div>
  </Modal>;
}

// After damaged tasks were replaced by a backup file: what is here now is what
// the person wants everywhere.
function ReplaceAccount({ copy, onReplace, onOther, onClose }: { copy: Copy; onReplace: () => void; onOther: () => void; onClose: () => void }) {
  const { data } = useLocal();
  const [madeAt] = useState(() => deviceSettings().recoveredFrom ?? '');
  return <Modal label="Replace the tasks in your account?" className="import-modal" role="alertdialog" onClose={onClose}>
    <h2>Replace the tasks in your account?</h2>
    <p className="modal-copy">You imported a backup because the tasks in this browser were damaged. The tasks here now replace the ones in your account and on every device you sync. This cannot be undone.</p>
    <dl className="facts">
      <div><dt>In this browser</dt><dd>{countBoard(data)}</dd></div>
      <div><dt>Backup from</dt><dd>{showDate(madeAt)}</dd></div>
      <div><dt>In your account</dt><dd>{countItems(Math.max(0, copy.projects - 1), copy.tasks, copy.notes)}</dd></div>
      <div><dt>Last changed</dt><dd>{showDate(copy.updatedAt)}</dd></div>
    </dl>
    {Date.parse(copy.updatedAt) > Date.parse(madeAt) && <div className="modal-notice" role="note">Your account was changed after this backup was made. Those changes will be lost.</div>}
    <div className="modal-footer"><button className="text-btn" onClick={onOther}>Other options</button><button className="outline-btn" data-autofocus onClick={onClose}>Cancel</button><button className="danger-btn" onClick={onReplace}>Replace and sync</button></div>
  </Modal>;
}

function Choice({ copy, onChoose, onClose }: { copy: Copy; onChoose: (mode: EnableMode) => void; onClose: () => void }) {
  const { data } = useLocal();
  const [combine, setCombine] = useState(true);
  const [confirming, setConfirming] = useState(false);
  return <>
    <Modal label="Your account already has synced tasks" className="import-modal" onClose={onClose}>
      <div className="modal-top"><h2>Your account already has synced tasks</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
      <dl className="facts">
        <div><dt>In this browser</dt><dd>{countBoard(data)}</dd></div>
        <div><dt>In your account</dt><dd>{countItems(Math.max(0, copy.projects - 1), copy.tasks, copy.notes)}</dd></div>
        <div><dt>Last changed</dt><dd>{showDate(copy.updatedAt)}</dd></div>
      </dl>
      <fieldset className="choices"><legend className="sr-only">Which tasks to use</legend>
        <label><input type="radio" name="sync-mode" data-autofocus checked={combine} onChange={() => setCombine(true)}/><span><b>Combine both</b><small>All tasks from both places appear on all your devices. Nothing is removed. Of a task in both, the more recently edited version is kept.</small></span></label>
        <label><input type="radio" name="sync-mode" checked={!combine} onChange={() => setCombine(false)}/><span><b>Use the synced tasks only</b><small>The tasks in this browser are replaced by the ones in your account.</small></span></label>
      </fieldset>
      <div className="modal-footer"><button className="outline-btn" onClick={onClose}>Not now</button><button className="primary-btn" onClick={() => { if (combine) onChoose('combine'); else setConfirming(true); }}>{combine ? 'Combine both' : 'Use the synced tasks only'}</button></div>
    </Modal>
    {confirming && <ConfirmDialog title="Replace the tasks in this browser?" body={`${countBoard(data)} in this browser will be replaced by the synced tasks.`} action="Replace tasks" first={<ExportFirst>Export current tasks first</ExportFirst>} onConfirm={() => onChoose('synced-only')} onClose={() => setConfirming(false)}/>}
  </>;
}

// Turning on sync, from the explanation to the first exchange. It lives in the
// app, so that it survives leaving the Data page.
export function useSyncSetup({ onToast, onProblem }: Options) {
  const { status } = useAuth();
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => setStep(null);

  const activate = async (mode: EnableMode) => {
    setStep(null);
    setBusy(true);
    try {
      const engine = syncEngine();
      const { sync } = local.snapshot().data;
      if (sync && sync.account !== authState().userId) await engine.disable();
      bindAccount();
      try { await engine.enable(mode); }
      // Another tab was faster.
      catch (error) { if (!(error instanceof SyncError && error.code === 'already-on')) throw error; }
      updateDevice({ setUpKey: undefined, recoveredFrom: undefined });
      onToast('Sync is on');
    } catch (error) {
      // The tasks changed on either side after they were counted.
      const isOutdated = error instanceof SyncError && ['exists', 'missing', 'not-empty'].includes(error.code);
      if (isOutdated) await look(); else onProblem(`Sync was not turned on. ${explainSync(error)}`, () => void begin());
    } finally { setBusy(false); }
  };
  const look = async () => {
    setBusy(true);
    try {
      const key = await checkKey();
      if (key.state !== 'ready') { setStep({ kind: 'key', missing: key }); return; }
    } catch (error) { onProblem(`Sync was not turned on. ${explainKeyProblem(error)}`, () => void begin()); return; }
    finally { setBusy(false); }
    setBusy(true);
    try {
      const copy = await syncEngine().inspect();
      if (!copy.exists) await activate('create');
      else if (isEmpty(local.snapshot().data)) await activate('download');
      else setStep({ kind: deviceSettings().recoveredFrom ? 'replace' : 'choose', copy });
    } catch (error) { onProblem(`Sync was not turned on. ${explainSync(error)}`, () => void begin()); }
    finally { setBusy(false); }
  };
  const begin = async () => {
    setStep(null);
    const { sync } = local.snapshot().data;
    if (sync && sync.account === authState().userId) { onToast('Sync is on already'); return; }
    if (!isEmpty(local.snapshot().data) && (sync || ownership() === 'other')) setStep({ kind: 'other-account' }); else await look();
  };

  // Goes on after signing in, or forgets about it if that did not work out.
  useEffect(() => {
    if (status === 'signed-in' && takeIntent('sync')) void begin();
    if (status === 'signed-out') { dropIntent(); close(); }
  }, [status]);

  const proceed = () => {
    if (status === 'signed-in') { void begin(); return; }
    setBusy(true);
    void signIn('sync').finally(() => setBusy(false));
  };
  const element = <>
    {step?.kind === 'explain' && <Explanation busy={busy} onStart={proceed} onClose={close}/>}
    {step?.kind === 'other-account' && <OtherAccount onContinue={() => { updateDevice({ recoveredFrom: undefined }); setStep(null); void look(); }} onClose={close}/>}
    {step?.kind === 'key' && <KeySteps missing={step.missing} onReady={() => { setStep(null); void look(); }} onClose={close}/>}
    {step?.kind === 'replace' && <ReplaceAccount copy={step.copy} onReplace={() => void activate('browser-only')} onOther={() => setStep({ kind: 'choose', copy: step.copy })} onClose={close}/>}
    {step?.kind === 'choose' && <Choice copy={step.copy} onChoose={mode => void activate(mode)} onClose={close}/>}
  </>;
  return { busy, start: () => setStep({ kind: 'explain' }), begin: () => void begin(), element };
}
