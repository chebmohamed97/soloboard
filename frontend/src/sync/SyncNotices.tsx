import { useState } from 'react';
import { X } from 'lucide-react';
import { dueLabel } from '../domain/dates';
import { explain } from '../backup/StorageNotice';
import { columnById } from '../domain/columns';
import { useKeyReplaced } from '../encryption/keyStore';
import { useLocal } from '../store';
import { updateDevice, useDevice } from '../store/device';
import type { Clash } from '.';
import { syncEngine, useSyncStatus } from './syncSession';
import type { Board, Column } from '../domain/types';

const fieldNames: Record<Clash['field'], string> = { name: 'name', columns: 'columns', title: 'title', description: 'description', due: 'due date', status: 'status', subtask: 'sub-task' };
const columnNames = (value: string) => (JSON.parse(value) as Column[]).map(c => c.name).join(' · ');
function columnName({ projects, tasks }: Board, taskId: string, status: string) {
  const projectId = tasks.find(t => t.id === taskId)?.projectId, project = projects.find(p => p.id === projectId);
  return project && columnById(project, status)?.name || 'a column that was deleted';
}
function show(board: Board, { field, id }: Clash, value: string) {
  if (!value) return 'empty';
  const text = field === 'status' ? columnName(board, id, value) : field === 'columns' ? columnNames(value) : field === 'due' ? dueLabel(value) : value;
  return `“${text.length > 80 ? `${text.slice(0, 80)}…` : text}”`;
}

function ClashNotice({ clashes, onError }: { clashes: Clash[]; onError: (message: string) => void }) {
  const [clash] = clashes, { data } = useLocal();
  const [busy, setBusy] = useState(false);
  const useOther = async () => {
    setBusy(true);
    try { await syncEngine().useOther(clash); } catch (error) { onError(explain(error, 'The other version could not be used. Try again.')); }
    setBusy(false);
  };
  return <div className="notice-bar notice-warn" role="status">
    <span>The {fieldNames[clash.field]} of “{clash.title}” {clash.field === 'columns' ? 'were' : 'was'} changed on two devices. The later change was kept: {show(data, clash, clash.chosen)}. The other version is {show(data, clash, clash.other)}.{clashes.length > 1 && ` ${clashes.length - 1} more like this.`}</span>
    <button disabled={busy} onClick={() => void useOther()}>Use the other version</button>
    <button aria-label={clashes.length > 1 ? 'Keep all as they are' : 'Keep it as it is'} onClick={() => syncEngine().dismissClashes()}><X size={15}/></button>
  </div>;
}

// What sync and backup have to say, on every page.
export default function SyncNotices({ onSetUpKey, onEnterKey, onError }: { onSetUpKey: () => void; onEnterKey: () => void; onError: (message: string) => void }) {
  const { clashes, ended } = useSyncStatus(), { setUpKey } = useDevice(), isReplaced = useKeyReplaced();
  return <>
    {isReplaced && <div className="notice-bar notice-warn" role="status"><span>Your encryption key was changed on another device. Enter the new one to keep syncing and backing up here. Your tasks are still in this browser.</span><button onClick={() => onEnterKey()}>Enter the new key</button></div>}
    {setUpKey && <div className="notice-bar notice-warn" role="status"><span>Set up your encryption key to turn sync and backup on again. Your online tasks are now encrypted with it. Your tasks are still in this browser.</span><button onClick={() => onSetUpKey()}>Set up</button><button aria-label="Leave sync and backup off" onClick={() => updateDevice({ setUpKey: undefined })}><X size={15}/></button></div>}
    {ended && <div className="notice-bar notice-warn" role="status"><span>Sync and backup were turned off because the synced copy was deleted on another device. Your tasks are still in this browser.</span><button aria-label="Dismiss" onClick={() => syncEngine().dismissEnded()}><X size={15}/></button></div>}
    {clashes.length > 0 && <ClashNotice key={JSON.stringify(clashes[0])} clashes={clashes} onError={onError}/>}
  </>;
}
