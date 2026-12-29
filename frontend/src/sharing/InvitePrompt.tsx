import { useState } from 'react';
import { signIn, signInLabel, useAuth } from '../account/auth';
import { pendingInvite, setPendingInvite } from './invite';
import Modal from '../ui/Modal';

export default function InvitePrompt() {
  const auth = useAuth();
  const [open, setOpen] = useState(() => !!pendingInvite());
  const [busy, setBusy] = useState(false);
  const dismiss = () => { setPendingInvite(null); setOpen(false); };
  if (!open || auth.status !== 'signed-out' || !pendingInvite()) return null;
  return <Modal label="Join a shared project" className="modal-small" onClose={dismiss}>
    <h2>You’ve been invited to a shared project</h2>
    <p className="modal-copy">Shared projects are online, so you need to sign in to join. Use the email address that was invited. The tasks in this browser stay as they are.</p>
    {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
    <div className="modal-footer"><button className="outline-btn" onClick={dismiss}>Not now</button><button className="primary-btn" data-autofocus disabled={busy} onClick={() => { setBusy(true); void signIn().finally(() => setBusy(false)); }}>{signInLabel}</button></div>
  </Modal>;
}
