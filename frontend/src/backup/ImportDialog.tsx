import { useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { mergeBoards, readBackupFile } from './backup';
import { exportBackup } from './files';
import Modal, { ConfirmDialog } from '../ui/Modal';
import { replaceUnreadable } from './recover';
import { explain } from './StorageNotice';
import { importBoard, useLocal, workspaceId } from '../store';
import { updateDevice } from '../store/device';
import type { Board } from '../domain/types';

export type Backup = Awaited<ReturnType<typeof readBackupFile>>;

export const plural = (count: number, word: string) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;
export const listed = (parts: string[]) => parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join('');
// Notes are left out when there are none, for people who do not use them.
export const countItems = (projects: number, tasks: number, notes: number) => listed([plural(projects, 'project'), plural(tasks, 'task'), ...(notes ? [plural(notes, 'note')] : [])]);
export const countBoard = ({ projects, tasks, notes }: Board) => countItems(projects.filter(p => p.id !== workspaceId).length, tasks.length, notes.length);
export const isEmpty = ({ projects, tasks, notes }: Board) => !tasks.length && !notes.length && projects.length <= 1;
export const showDate = (iso: string) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

function addSummary(current: Board, incoming: Board) {
  const { newProjects, newTasks, newNotes, updated } = mergeBoards(current, incoming);
  if (!newProjects && !newTasks && !newNotes && !updated) return 'Everything in this backup is already here.';
  const added = listed([newProjects && plural(newProjects, 'project'), newTasks && plural(newTasks, 'task'), newNotes && plural(newNotes, 'note')].filter(part => part !== 0));
  return [added && `Adds ${added}.`, updated && `Updates ${plural(updated, 'item')} to a more recent version.`].filter(Boolean).join(' ');
}

export function ExportFirst({ children }: { children: ReactNode }) {
  const [name, setName] = useState('');
  return <p className="export-first"><button type="button" className="outline-btn" onClick={() => setName(exportBackup())}>{children}</button><span role="status">{name && `Exported ${name}`}</span></p>;
}

// online: the backup comes from the account, not from a file.
export function Preview({ backup, online = false, onClose, onDone }: { backup: Backup; online?: boolean; onClose: () => void; onDone: (label: string) => void }) {
  const words = online ? { title: 'Restore a backup', made: 'Backed up', nothing: 'Nothing was restored.', busy: 'Restoring…', done: 'Restored' } : { title: 'Import a backup', made: 'Exported', nothing: 'Nothing was imported.', busy: 'Importing…', done: 'Imported' };
  const { data, mode } = useLocal();
  const recovering = mode === 'unreadable';
  const [replace, setReplace] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true); setError('');
    try {
      if (recovering) await replaceUnreadable(backup.board, online);
      else await importBoard(current => replace ? backup.board : mergeBoards(current, backup.board).board);
      updateDevice({ lastImportAt: new Date().toISOString() });
      onClose();
      onDone(recovering || replace ? `${words.done} ${countBoard(backup.board)}` : 'Backup added to your tasks');
    } catch (e) { setError(`${words.nothing} ${explain(e, 'Something went wrong. Try again.')}`); setBusy(false); }
  };
  return <>
    <Modal label={words.title} className="import-modal" onClose={onClose}>
      <div className="modal-top"><h2>{words.title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
      <dl className="facts">
        <div><dt>{words.made}</dt><dd>{showDate(backup.exportedAt)}</dd></div>
        <div><dt>In the backup</dt><dd>{countBoard(backup.board)}</dd></div>
        {!recovering && <div><dt>In this browser now</dt><dd>{countBoard(data)}</dd></div>}
      </dl>
      {!recovering && <fieldset className="choices"><legend className="sr-only">{online ? 'How to restore' : 'How to import'}</legend>
        <label><input type="radio" name="import-mode" data-autofocus checked={!replace} onChange={() => setReplace(false)}/><span><b>Add to my tasks</b><small>{addSummary(data, backup.board)} Nothing is removed, but tasks and notes you deleted since the backup come back.</small></span></label>
        <label><input type="radio" name="import-mode" checked={replace} onChange={() => setReplace(true)}/><span><b>Replace everything</b><small>This browser will hold exactly what is in the backup.</small></span></label>
      </fieldset>}
      {!recovering && data.sync && <div className="modal-notice" role="note">Sync is on, so the result reaches every device you sync.</div>}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="modal-footer"><button className="outline-btn" onClick={onClose}>Cancel</button><button className="primary-btn" disabled={busy} onClick={() => { if (replace && !isEmpty(data)) setConfirming(true); else void run(); }}>{busy ? words.busy : recovering ? 'Use this backup' : replace ? 'Replace everything' : 'Add to my tasks'}</button></div>
    </Modal>
    {confirming && <ConfirmDialog title="Replace everything?" body={`${countBoard(data)} in this browser will be replaced by the backup.${data.sync ? ' Sync is on, so this also replaces the tasks on every device you sync.' : ''}`} action="Replace everything" first={<ExportFirst>Export current tasks first</ExportFirst>} onConfirm={() => void run()} onClose={() => setConfirming(false)}/>}
  </>;
}

export function Refusal({ title, reason, onClose, children }: { title: string; reason: string; onClose: () => void; children?: ReactNode }) {
  return <Modal label={title} className="modal-small" role="alertdialog" onClose={onClose}>
    <h2>{title}</h2>
    <p className="modal-copy">{reason}</p>
    <p className="modal-copy">Your tasks have not been changed.</p>
    <div className="modal-footer"><button className="outline-btn" onClick={onClose}>Close</button>{children}</div>
  </Modal>;
}

// `choose` opens the file picker. `element` holds the picker and the dialogs that follow.
export function useImporter(onDone: (label: string) => void) {
  const input = useRef<HTMLInputElement>(null);
  const [backup, setBackup] = useState<Backup | null>(null);
  const [refusal, setRefusal] = useState('');
  const choose = () => input.current?.click();
  const read = async (file?: File) => {
    // Emptied so that choosing the same file again counts as a change.
    if (input.current) input.current.value = '';
    if (!file) return;
    try { setBackup(await readBackupFile(file)); } catch (error) { setRefusal(error instanceof Error ? error.message : 'This file could not be read.'); }
  };
  const element = <>
    <input ref={input} type="file" accept=".json,application/json" hidden aria-label="Backup file" onChange={e => void read(e.target.files?.[0])}/>
    {backup && <Preview backup={backup} onClose={() => setBackup(null)} onDone={onDone}/>}
    {refusal && <Refusal title="This file cannot be imported" reason={refusal} onClose={() => setRefusal('')}><button className="primary-btn" data-autofocus onClick={() => { setRefusal(''); choose(); }}>Choose another file</button></Refusal>}
  </>;
  return { choose, element };
}
