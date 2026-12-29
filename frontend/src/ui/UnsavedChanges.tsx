import { useEffect } from 'react';
import Modal from './Modal';

// Reloading, closing the tab or leaving the site would lose what was typed, so the browser asks first.
export function useUnsavedWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);
}

type Props = { kind: string; canSave: boolean; onDiscard: () => void; onKeep: () => void; onSave: () => void };

export default function UnsavedChanges({ kind, canSave, onDiscard, onKeep, onSave }: Props) {
  return <Modal label="Unsaved changes" className="modal-small" role="alertdialog" onClose={onKeep}>
    <h2>Unsaved changes</h2>
    <p className="modal-copy">{canSave ? 'Save your changes or discard them before closing.' : `Add a title to save this ${kind}, or discard your changes.`}</p>
    <div className="modal-footer"><button className="danger-text-btn" onClick={onDiscard}>Discard</button><button className="outline-btn" data-autofocus onClick={onKeep}>Keep editing</button><button className="primary-btn" disabled={!canSave} onClick={onSave}>Save</button></div>
  </Modal>;
}
