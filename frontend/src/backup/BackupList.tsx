import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { backupFileName, buildBackup } from './backup';
import { ownership } from '../account/account';
import { authState } from '../account/auth';
import { checkKey } from '../encryption/accountKey';
import KeySteps, { type MissingKey } from '../encryption/KeySteps';
import { keyFor } from '../encryption/keyStore';
import { knownKey } from '../encryption/ownKey';
import { download } from './files';
import { plural, Preview, Refusal, showDate, type Backup } from './ImportDialog';
import type { Confirmation } from '../ui/Modal';
import { deleteAllBackups, deleteBackup, explainProblem, listBackups, openBackup, type BackupInfo } from './onlineBackup';
import { Bone } from '../ui/Skeleton';
import { local, useLocal } from '../store';
import { useSyncStatus } from '../sync/syncSession';

export const showSize = (units: number) => units < 1024 * 1024 ? `${Math.ceil(units / 1024)} KB` : `${Number((units / 1024 / 1024).toFixed(1))} MB`;

const describe = (info: BackupInfo) => [plural(info.projectCount, 'project'), plural(info.taskCount, 'task'), showSize(Number(info.sizeBytes)).replace(' ', '\u00a0')].join(', ');

const belongsToOthers = () => {
  const { mode, data } = local.snapshot();
  // What cannot be read is replaced as a whole.
  return mode !== 'unreadable' && (ownership() === 'other' || !!data.sync?.account && data.sync.account !== authState().userId);
};

// `restore` downloads a backup and shows the same dialog as importing a file.
export function useRestore(onDone: (label: string) => void) {
  const [opening, setOpening] = useState('');
  const [backup, setBackup] = useState<Backup | null>(null);
  const [refusal, setRefusal] = useState('');
  const [ask, setAsk] = useState<{ missing: MissingKey; again: () => void } | null>(null);
  const get = async (info: BackupInfo, use: (content: Backup) => void) => {
    setOpening(info.id);
    try {
      if (!knownKey(keyFor(authState().userId), info.keyId)) {
        const key = await checkKey();
        if (key.state === 'enter') { setAsk({ missing: key, again: () => void get(info, use) }); setOpening(''); return; }
      }
      use(await openBackup(info));
    } catch (error) { setRefusal(explainProblem(error)); }
    setOpening('');
  };
  const element = <>
    {backup && <Preview backup={backup} online onClose={() => setBackup(null)} onDone={onDone}/>}
    {ask && <KeySteps missing={ask.missing} onReady={() => { setAsk(null); ask.again(); }} onClose={() => setAsk(null)}/>}
    {refusal && <Refusal title="This backup cannot be opened" reason={refusal} onClose={() => setRefusal('')}/>}
  </>;
  return {
    opening, element,
    restore: (info: BackupInfo) => {
      if (belongsToOthers()) setRefusal('The tasks in this browser belong to another account, and the two would be mixed. Sign in with that account, or clear this browser first. You can also download this backup as a file.');
      else void get(info, setBackup);
    },
    save: (info: BackupInfo) => void get(info, content => download(backupFileName(info.day), JSON.stringify(buildBackup(content.board, new Date(content.exportedAt)), null, 2), 'application/json')),
  };
}

function List({ backups, opening, onRestore, onSave, onDelete }: { backups: BackupInfo[]; opening: string; onRestore: (info: BackupInfo) => void; onSave: (info: BackupInfo) => void; onDelete: (info: BackupInfo) => void }) {
  const [open, setOpen] = useState(false);
  const older = backups.length - 1;
  return <div className="backup-list">
    <ul>{(open ? backups : backups.slice(0, 1)).map(info => {
      const date = showDate(info.updatedAt), name = `the backup of ${date}`;
      return <li key={info.id}>
        <span className="backup-copy"><b>{date}</b><small>{describe(info)}</small></span>
        <button className="icon-btn" aria-label={`Download ${name}`} title="Download as a readable file" disabled={!!opening} onClick={() => onSave(info)}><Download size={16}/></button>
        <button className="icon-btn" aria-label={`Delete ${name}`} title="Delete" disabled={!!opening} onClick={() => onDelete(info)}><Trash2 size={16}/></button>
        <button className="outline-btn" aria-label={`Restore ${name}`} disabled={!!opening} onClick={() => onRestore(info)}>{opening === info.id ? 'Opening…' : 'Restore'}</button>
      </li>;
    })}</ul>
    {older > 0 && <button className="text-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show only the latest' : `Show ${older} older`}</button>}
  </div>;
}

export default function BackupList({ onConfirm, onToast, onError }: { onConfirm: (confirmation: Confirmation) => void; onToast: (label: string) => void; onError: (message: string) => void }) {
  const { data } = useLocal(), { lastSyncedAt } = useSyncStatus();
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [problem, setProblem] = useState('');
  const { opening, element, restore, save } = useRestore(onToast);
  // Only the answer to the latest request counts.
  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    setProblem('');
    try { const next = (await listBackups()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); if (current === request.current) setBackups(next); }
    catch (error) { if (current === request.current) setProblem(explainProblem(error)); }
  }, []);
  useEffect(() => { void load(); return () => { request.current++; }; }, [load, lastSyncedAt]);
  useEffect(() => {
    const retry = () => void load();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [load]);

  const remove = async (work: () => Promise<void>, done: string) => {
    try { await work(); onToast(done); } catch (error) { onError(`Nothing was deleted. ${explainProblem(error)}`); }
    await load();
  };
  const askToDelete = (info: BackupInfo) => onConfirm({
    title: 'Delete this backup?', body: `The backup of ${showDate(info.updatedAt)} will be deleted for good. The tasks in your browsers are not affected.`, action: 'Delete backup',
    onConfirm: () => void remove(() => deleteBackup(info), 'Backup deleted'),
  });
  const askToDeleteAll = () => onConfirm({
    title: 'Delete all online backups?', body: `They will be deleted for good.${data.sync ? ' A new one is made after your next change.' : ''} The tasks in your browsers and the synced copy in your account are not affected.`, action: 'Delete all backups',
    onConfirm: () => void remove(deleteAllBackups, 'All online backups deleted'),
  });

  return <div className="data-card" aria-busy={!backups && !problem}>
    <h3 className="data-card-title">Your online backups</h3>
    {problem && <><p className="field-error" role="alert">Your backups could not be loaded. {problem}</p><div className="data-actions"><button className="outline-btn" onClick={() => void load()}>Try again</button></div></>}
    {!backups ? !problem && <div className="skeleton-stack"><span className="sr-only" role="status">Loading your backups</span><Bone w="40%" h={16}/><Bone w="70%" h={16}/></div>
      : backups.length === 0 ? <p>There are no backups in this account yet.</p>
      : <>
        <List backups={backups} opening={opening} onRestore={restore} onSave={save} onDelete={askToDelete}/>
        <p>Backups are encrypted online. A downloaded one is an ordinary file that anyone who has it can read.</p>
        <button className="danger-text-btn" onClick={askToDeleteAll}><Trash2 size={15}/>Delete all backups</button>
      </>}
    {element}
  </div>;
}
