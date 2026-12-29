import { useEffect, useRef, useState } from 'react';
import { Globe, X } from 'lucide-react';
import { ownership } from '../account/account';
import { authState, signIn, signInLabel, useAuth } from '../account/auth';
import { checkKey, explainKeyProblem } from '../encryption/accountKey';
import KeySteps, { type MissingKey } from '../encryption/KeySteps';
import { ExportFirst, plural } from '../backup/ImportDialog';
import { takeShareIntent } from '../account/intent';
import Modal from '../ui/Modal';
import { explainMove, isMoveError } from './explainMove';
import { MoveError, type PendingStop } from './shareLocal';
import { mover, onlineReady, useMoves } from './sharing';
import { StorageActions } from '../backup/StorageNotice';
import { useLocal, useOnline } from '../store';
import type { Project, Task } from '../domain/types';

type Options = {
  projects: Project[];
  tasks: Task[];
  page: string;
  // The project of the task that is open, which must not move away meanwhile.
  editing: string;
  onOpen: (projectId: string) => void;
  onInvite: (projectId: string) => void;
  onToast: (label: string) => void;
  onProblem: (message: string) => void;
  onDeleteFinished: (count: number) => void;
};
type Step = { kind: 'share' | 'stop'; project: Project; busy: boolean; error: string; signInAgain?: boolean };

export function useSharing({ projects, tasks, page, editing, onOpen, onInvite, onToast, onProblem, onDeleteFinished }: Options) {
  const auth = useAuth(), online = useOnline(), { data, mode } = useLocal();
  const moves = useMoves();
  const [step, setStep] = useState<Step | null>(null);
  // Takes the place of the dialog when this browser does not have the encryption key yet.
  const [keyFor, setKeyFor] = useState<{ project: Project; missing: MissingKey } | null>(null);
  const [failedStops, setFailedStops] = useState<Record<string, string>>({});
  // Moves that are being finished in the background.
  const resuming = useRef(new Set<string>());
  const latest = useRef({ page, projects });
  latest.current = { page, projects };
  const close = () => setStep(null);
  const askToShare = (project: Project) => { setKeyFor(null); setStep({ kind: 'share', project, busy: false, error: '' }); };

  const share = async (project: Project, again = false) => {
    setKeyFor(null);
    setStep({ kind: 'share', project, busy: true, error: '' });
    try {
      if (!await onlineReady()) throw new MoveError(navigator.onLine ? 'unreachable' : 'offline');
      let key: Awaited<ReturnType<typeof checkKey>>;
      try { key = await checkKey(); }
      catch (error) { setStep({ kind: 'share', project, busy: false, error: `Your encryption key could not be checked. ${explainKeyProblem(error)}` }); return; }
      if (key.state !== 'ready') { setStep(null); setKeyFor({ project, missing: key }); return; }
      const moved = await mover.share(project.id);
      const id = 'project' in moved ? moved.project.id : moved.onlineId;
      onOpen(id);
      close();
      onInvite(id);
    } catch (error) {
      // Another device changed the encryption key a moment ago.
      if (isMoveError(error) && error.code === 'key-needed' && !again) { await share(project, true); return; }
      setStep({ kind: 'share', project, busy: false, error: explainMove(error) });
    }
  };
  const stop = async (project: Project) => {
    setStep({ kind: 'stop', project, busy: true, error: '' });
    try {
      await mover.stop(project.id, project.name, { project, tasks: tasks.filter(t => t.projectId === project.id) });
      setStep(null);
      setFailedStops({});
      onToast(`“${project.name}” is back in this browser`);
    } catch (error) {
      const pending = mover.pending().some(m => m.projectId === project.id);
      // From here on the notice above the page takes over, also after a reload.
      if (pending) { setStep(null); setFailedStops(current => ({ ...current, [project.id]: explainMove(error) })); }
      else setStep({ kind: 'stop', project, busy: false, error: explainMove(error) });
    }
  };

  const resume = async (projectId: string) => {
    const move = mover.pending().find(m => m.projectId === projectId);
    if (!move) return;
    const name = move.kind === 'stop' ? move.name : latest.current.projects.find(p => p.id === projectId)?.name;
    resuming.current.add(projectId);
    try {
      const done = await mover.resume(projectId);
      setFailedStops(({ [projectId]: _, ...rest }) => rest);
      if (!done) return;
      if (move.kind === 'stop') { onToast(`“${move.name}” is back in this browser`); return; }
      const id = 'project' in done ? done.project.id : done.onlineId;
      if (latest.current.page === projectId) { onOpen(id); onInvite(id); }
      else onToast(`${name ? `“${name}”` : 'Your project'} is online now`);
    } catch (error) {
      if (move.kind === 'stop' && isMoveError(error) && error.unfinished) setFailedStops(current => ({ ...current, [projectId]: explainMove(error) }));
      // The page of a project that was deleted here has nothing left to say.
      else if (isMoveError(error) && (move.kind === 'stop' || error.code !== 'gone')) onProblem(`${name ? `“${name}” could not be moved. ` : ''}${explainMove(error)}`);
    } finally { setTimeout(() => resuming.current.delete(projectId)); }
  };

  // Finishes what a lost answer, a reload or a closed tab interrupted.
  const ready = online.status === 'ready';
  const waiting = moves.filter(m => m.account === auth.userId && m.projectId !== editing).map(m => m.projectId).join(' ');
  const resumed = useRef('');
  useEffect(() => {
    if (!ready || !waiting) { resumed.current = ''; return; }
    // Once per connection, and not while a dialog here is already on it.
    const next = waiting.split(' ').filter(id => !resumed.current.split(' ').includes(id) && step?.project.id !== id);
    resumed.current = [resumed.current, ...next].filter(Boolean).join(' ');
    next.forEach(id => void resume(id));
  }, [ready, waiting, step]);

  useEffect(() => { if (ready) void mover.confirmSaved(); }, [ready]);

  // Goes on after signing in.
  useEffect(() => {
    if (auth.status !== 'signed-in') return;
    const id = takeShareIntent(), project = latest.current.projects.find(p => p.id === id && p.location === 'local');
    if (project) askToShare(project);
  }, [auth.status]);

  const proceed = (project: Project) => {
    if (authState().status === 'signed-in') { void share(project); return; }
    setStep({ kind: 'share', project, busy: true, error: '' });
    void signIn(`share:${project.id}`).finally(() => setStep(current => current && { ...current, busy: false }));
  };

  const signedIn = auth.status === 'signed-in';
  const stops = moves.filter((m): m is PendingStop => m.kind === 'stop' && !!failedStops[m.projectId]);
  const notice = stops.map(({ projectId, name }) => <div className="notice-bar notice-warn" role="alert" key={projectId}>
    <span>Bringing “{name}” back to this browser is not finished. {failedStops[projectId]}</span>
    <StorageActions onDeleteFinished={onDeleteFinished}/>
    <button onClick={() => void resume(projectId)}>Try again</button>
  </div>);

  const project = step?.project, busy = !!step?.busy;
  const error = step?.error && <p className="field-error" role="alert">{step.error}</p>;
  // While it is on its way, the dialog stays, so that nothing here can change the project.
  const dismiss = busy && signedIn ? () => undefined : close;
  const synced = !!data.sync;
  const element = <>
    {project && step?.kind === 'share' && <Modal label={`Share ${project.name}`} onClose={dismiss}><form onSubmit={event => { event.preventDefault(); proceed(project); }}>
      <div className="modal-top"><h2>Share “{project.name}”</h2><button type="button" className="icon-btn" onClick={dismiss} disabled={busy && signedIn} aria-label="Close"><X size={18}/></button></div>
      <p className="modal-copy">To share this project, it has to move online.</p>
      <dl className="explanation">
        <div><dt>What moves</dt><dd>The project and its {plural(tasks.filter(t => t.projectId === project.id).length, 'task')}. They are removed from this browser{synced ? ' and your synced devices, and appear there as an online project instead' : ''}.</dd></div>
        <div><dt>When you can use it</dt><dd>Only while you are signed in and connected to the internet. Your other projects stay as they are.</dd></div>
        <div><dt>Who can see it</dt><dd>You and the people you send an invite link. You choose who can edit and who can only view.</dd></div>
        <div><dt>Encryption</dt><dd>The people who run this server cannot read the project. Your encryption key opens it on your other devices.</dd></div>
      </dl>
      <p className="modal-copy">You can stop sharing at any time, which brings the project back to your browser.</p>
      {signedIn && ownership() === 'other' && <p className="modal-notice" role="note">The tasks in this browser belong to another account. This project will move to the account of {auth.email || auth.name}.</p>}
      {mode === 'memory' && !signedIn && <div className="modal-notice" role="note">This browser is not saving your tasks, and signing in reloads this page. Export them first, or they are lost.<ExportFirst>Export a backup</ExportFirst></div>}
      {auth.status === 'unavailable' && <p className="field-error" role="alert">The sign-in service cannot be reached right now. Try again later.</p>}
      {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
      {error}
      <p className="sr-only" role="status">{busy && signedIn ? 'Moving the project online' : ''}</p>
      <div className="modal-footer"><button type="button" className="outline-btn" disabled={busy && signedIn} onClick={dismiss}>{step.error ? 'Close' : 'Cancel'}</button><button className="primary-btn" data-autofocus disabled={busy || auth.status === 'restoring' || auth.status === 'unavailable'}><Globe size={15}/>{!signedIn ? signInLabel : busy ? 'Moving online…' : step.error ? 'Try again' : 'Move online and share'}</button></div>
    </form></Modal>}
    {keyFor && <KeySteps missing={keyFor.missing} purpose="sharing" onReady={() => void share(keyFor.project)} onClose={() => setKeyFor(null)}/>}
    {project && step?.kind === 'stop' && <Modal label={`Stop sharing ${project.name}?`} className="modal-small" role="alertdialog" onClose={dismiss}>
      <h2>Stop sharing “{project.name}”?</h2>
      <p className="modal-copy">{project.memberCount > 0 ? `${plural(project.memberCount, 'other person').replace('persons', 'people')} will lose access. ` : ''}Pending invites stop working, and the project with all its tasks comes back to this browser.</p>
      <p className="modal-copy">{synced ? 'It is then synced to your devices like your other projects.' : 'It will no longer be online, so your other devices do not show it.'}</p>
      {error}
      <div className="modal-footer"><button className="outline-btn" data-autofocus disabled={busy} onClick={dismiss}>Cancel</button><button className="danger-btn" disabled={busy} onClick={() => void stop(project)}>{busy ? 'Bringing it back…' : 'Stop sharing'}</button></div>
    </Modal>}
  </>;
  return {
    element, notice,
    askToShare,
    askToStop: (p: Project) => setStep({ kind: 'stop', project: p, busy: false, error: '' }),
    // Its page may be empty for a moment.
    isMoving: (projectId: string) => resuming.current.has(projectId) || step?.busy && step.project.id === projectId || moves.some(m => m.projectId === projectId && m.account === auth.userId),
  };
}
