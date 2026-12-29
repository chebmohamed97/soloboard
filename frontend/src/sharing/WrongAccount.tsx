import { signOut, useAuth } from '../account/auth';
import Modal from '../ui/Modal';
import { useState } from 'react';

// The invite is for another address. It is kept while somebody switches accounts:
// once they are signed out, InvitePrompt offers to sign in.
export default function WrongAccount({ onDismiss, onSwitch }: { onDismiss: () => void; onSwitch: () => void }) {
  const { email } = useAuth();
  const [busy, setBusy] = useState(false);
  const change = async () => { setBusy(true); await signOut().catch(() => undefined); onSwitch(); };
  return <Modal label="This invite is for another email address" className="modal-small" onClose={onDismiss}>
    <h2>This invite is for another email address</h2>
    <p className="modal-copy">You are signed in as <b>{email}</b>. Sign in with the address that was invited, or ask for an invite to this one.</p>
    <div className="modal-footer"><button className="outline-btn" onClick={onDismiss}>Not now</button><button className="primary-btn" data-autofocus disabled={busy} onClick={() => void change()}>{busy ? 'Signing out…' : 'Use another account'}</button></div>
  </Modal>;
}
