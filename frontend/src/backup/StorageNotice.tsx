import { X } from 'lucide-react';
import { finishedIn } from '../domain/columns';
import { exportBackup } from './files';
import { local, useLocal } from '../store';
import { StoreError, type LocalState } from '../store/local';

export const isStorageFailure = (error: unknown) => error instanceof StoreError && (error.code === 'full' || error.code === 'failed');
// A reason from the local store is written for the person. Anything else is technical.
export const explain = (error: unknown, otherwise: string) => error instanceof StoreError ? error.message : otherwise;
// For a place next to a StorageNotice, which already says that this browser could not store something.
export const explainSaving = (error: unknown, otherwise: string) => isStorageFailure(error) ? otherwise : explain(error, otherwise);
const finishedTasks = ({ data }: LocalState, keep?: string) => { const finished = finishedIn(data.projects); return data.tasks.filter(t => finished(t) && t.id !== keep).length; };

// What to do about a full storage, in the page and inside dialogs alike.
export function StorageActions({ keep, onDeleteFinished }: { keep?: string; onDeleteFinished: (count: number, keep?: string) => void }) {
  const state = useLocal();
  const finished = finishedTasks(state, keep);
  return <>
    <button type="button" onClick={exportBackup}>Export backup</button>
    {state.failure !== 'failed' && finished > 0 && <button type="button" onClick={() => onDeleteFinished(finished, keep)}>Delete finished tasks</button>}
  </>;
}

export const failureText = (failure: LocalState['failure']) => failure === 'full'
  ? 'Not saved. This browser’s storage is full. Export a backup, or delete finished tasks to make room.'
  : 'Not saved. This browser refused to store your last change. Try again, and export a backup to be safe.';

export default function StorageNotice({ onDeleteFinished }: { onDeleteFinished: (count: number) => void }) {
  const { mode, failure } = useLocal();
  return <>
    {mode === 'memory' && <div className="notice-bar notice-warn" role="alert"><span>This browser does not let SoloBoard store anything. Your tasks will be gone when you close or reload this page.</span><button onClick={exportBackup}>Export backup</button></div>}
    {mode === 'newer' && <div className="notice-bar notice-warn" role="alert"><span>Your tasks were saved by a newer version of SoloBoard. Reload this page to make changes.</span><button onClick={() => window.location.reload()}>Reload</button></div>}
    {failure && <div className="notice-bar notice-danger" role="alert"><span>{failureText(failure)}</span><StorageActions onDeleteFinished={onDeleteFinished}/><button aria-label="Dismiss" onClick={local.dismissFailure}><X size={15}/></button></div>}
  </>;
}
