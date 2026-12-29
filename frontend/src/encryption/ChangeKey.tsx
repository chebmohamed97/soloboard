import { useState } from 'react';
import { changeKey, explainKeyProblem, NotStoredError } from './accountKey';
import { KeyDisplay } from './KeyDisplay';
import { Dialog } from './KeySteps';
import type { OwnKey } from './ownKey';
import { createEncryptionKey } from './encryptionKey';

// Shows a new key, and replaces the old one once the person confirms.
export default function ChangeKey({ own, onChanged, onTaken, onClose }: { own: OwnKey; onChanged: () => void; onTaken: () => void; onClose: () => void }) {
  // One from an attempt without an answer may be the account's key by now.
  const [key] = useState(() => own.next?.key ?? createEncryptionKey());
  const [signOutOthers, setSignOutOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async () => {
    setBusy(true); setError('');
    try { if (await changeKey(key, signOutOthers) === null) onChanged(); else onTaken(); }
    catch (e) {
      setError(e instanceof NotStoredError ? 'Your key was not changed, because this browser refuses to store the new one. Check that it allows this site to keep data.'
        : `It is not certain that your key was changed. ${explainKeyProblem(e)} Keep the new key, and try again.`);
      setBusy(false);
    }
  };
  return <Dialog title="Change your encryption key" onClose={onClose}>
    <p className="modal-copy">This is your new key. The old one stops working, so replace it wherever you saved it. Your online tasks and backups are kept and encrypted with the new key.</p>
    <KeyDisplay value={key}/>
    <p className="modal-copy">Your other devices pause sync and backup until you enter the new key there. Their tasks stay, and so do changes that they have not uploaded yet.</p>
    <label className="check-row"><input type="checkbox" checked={signOutOthers} disabled={busy} onChange={e => setSignOutOthers(e.target.checked)}/><span><b>Also sign out my other devices</b><small>If one is lost, or somebody else may have used your account. Change your password too, or they can sign in again.</small></span></label>
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="modal-footer"><button className="outline-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="primary-btn" data-autofocus disabled={busy} onClick={() => void change()}>{busy ? 'Changing…' : 'Change key'}</button></div>
  </Dialog>;
}
