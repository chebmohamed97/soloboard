import { useEffect, useState } from 'react';
import { signIn, signInLabel, useAuth } from '../account/auth';
import { takeKeyIntent } from '../account/intent';
import { local } from '../store';
import Modal, { ConfirmDialog } from '../ui/Modal';
import { acceptKey, checkKey, explainKeyProblem } from './accountKey';
import { dropKeyLink, useOpenedKey } from './keyLink';
import { keyFor } from './keyStore';
import { keyIdOf } from './encryptionKey';

// Goes on after a code from Add a device was scanned: signs in, keeps the key if
// it is the one of the account, and turns on sync. A stranger can send such a
// link too, so its key never becomes the key of an account that has none, and
// replaces a key that is here only if the account has a new one, after asking.
export default function KeyLinkPrompt({ onAccepted, onToast, onProblem }: { onAccepted: () => void; onToast: (label: string) => void; onProblem: (message: string, retry?: () => void) => void }) {
  const auth = useAuth(), opened = useOpenedKey();
  const [busy, setBusy] = useState(false);
  const [replacement, setReplacement] = useState('');
  const accept = async (key: string, confirmed = false) => {
    dropKeyLink();
    try {
      const id = await keyIdOf(key), isOther = () => { const own = keyFor(auth.userId); return !!own && own.id !== id; };
      if (isOther() && !confirmed) {
        const found = await checkKey();
        if (found.state === 'enter' && found.current === id) { setReplacement(key); return; }
        if (isOther()) { onProblem('This browser already has another encryption key, so the one from the code was not used.'); return; }
      }
      if (!await acceptKey(key)) { onProblem('This code belongs to another account, or to an older key.'); return; }
      if (local.snapshot().data.sync?.account === auth.userId) onToast('This device already syncs'); else onAccepted();
    } catch (error) { onProblem(`This device was not added. ${explainKeyProblem(error)}`, () => void accept(key, confirmed)); }
  };
  useEffect(() => {
    if (opened === '') { dropKeyLink(); onProblem('The link of this code is incomplete. Scan it again, or enter your encryption key instead.'); return; }
    if (auth.status !== 'signed-in') return;
    const key = opened ?? takeKeyIntent();
    if (key) void accept(key);
  }, [auth.status, opened]);

  if (replacement) return <ConfirmDialog title="Use the new encryption key?" action="Use the new key" onClose={() => setReplacement('')} onConfirm={() => void accept(replacement, true)}
    body="Your encryption key was changed on another device. Continue only if you did that yourself, and have just scanned this code from your own device."/>;
  if (!opened || auth.status === 'signed-in' || auth.status === 'restoring') return null;
  return <Modal label="Add this device" className="modal-small" onClose={dropKeyLink}>
    <h2>Add this device</h2>
    <p className="modal-copy">Sign in with the same account as on your other device. Your tasks then appear here too, and stay in sync.</p>
    {auth.status === 'unavailable' && <p className="field-error" role="alert">The sign-in service cannot be reached right now. Try again later.</p>}
    {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
    <div className="modal-footer"><button className="outline-btn" onClick={dropKeyLink}>Cancel</button><button className="primary-btn" data-autofocus disabled={busy || auth.status === 'unavailable'} onClick={() => { setBusy(true); void signIn(`key:${opened}`).finally(() => setBusy(false)); }}>{signInLabel}</button></div>
  </Modal>;
}
