import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { FileKey, X } from 'lucide-react';
import { countBoard, isEmpty } from '../backup/ImportDialog';
import { useLocal } from '../store';
import Modal from '../ui/Modal';
import TypeToConfirm, { isConfirmed } from '../ui/TypeToConfirm';
import { acceptKey, explainKeyProblem, registerKey, type KeyState } from './accountKey';
import { KeyDisplay } from './KeyDisplay';
import { useOwnKey } from './keyStore';
import { createEncryptionKey, findEncryptionKey, readEncryptionKey } from './encryptionKey';

export type MissingKey = Exclude<KeyState, { state: 'ready' }>;
// What the key is needed for: synced tasks and backups, unless it says sharing.
export type KeyPurpose = 'sharing';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <Modal label={title} onClose={onClose}>
    <div className="modal-top"><h2>{title}</h2><button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
    {children}
  </Modal>;
}

// Shows a new key, and registers it once the person continues. Until then
// nothing has changed, here or on the server.
function CreateKey({ replacing, purpose, onReady, onTaken, onClose }: { replacing: string; purpose?: KeyPurpose; onReady: () => void; onTaken: (current: string) => void; onClose: () => void }) {
  const [key] = useState(createEncryptionKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finish = async () => {
    setBusy(true); setError('');
    try { const taken = await registerKey(key, replacing); if (taken === null) onReady(); else onTaken(taken); }
    catch (e) { setError(`Your key was not set up. ${explainKeyProblem(e)}`); setBusy(false); }
  };
  return <Dialog title="Your encryption key" onClose={onClose}>
    <p className="modal-copy">This key is personal: don't share it with anyone, including people you share projects with. It encrypts your online tasks and opens them, and your shared projects, on your other devices. Save it now: if you lose it and every browser that has it, nobody can recover them for you.</p>
    <KeyDisplay value={key}/>
    <p className="modal-copy">Keep it where you keep your passwords. This browser can show it again at any time, on the Data page.{purpose === 'sharing' && ' Sync and backup stay off.'}</p>
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="modal-footer"><button className="outline-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="primary-btn" data-autofocus disabled={busy} onClick={() => void finish()}>{busy ? 'Setting up…' : 'Continue'}</button></div>
  </Dialog>;
}

function EnterKey({ notice, purpose, onReady, onLost, onClose }: { notice: string; purpose?: KeyPurpose; onReady: () => void; onLost: () => void; onClose: () => void }) {
  // This browser had a key already, so another device has changed it.
  const [isReplaced] = useState(!!useOwnKey());
  const [text, setText] = useState('');
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const use = async (key: string | null) => {
    if (!key) { setError('This is not a complete encryption key. Check it for typing mistakes.'); return; }
    setBusy(true); setError('');
    try { if (await acceptKey(key)) { onReady(); return; } setError('This key belongs to another account, or was replaced by a newer one.'); }
    catch (e) { setError(`Your key could not be checked. ${explainKeyProblem(e)}`); }
    setBusy(false);
  };
  const open = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    // An encryption key is short, so anything else is not worth reading.
    const content = chosen.size > 10_000 ? '' : await chosen.text().catch(() => '');
    const key = findEncryptionKey(content);
    if (key) setText(key);
    await use(key);
  };
  return <Dialog title={isReplaced ? 'Enter your new encryption key' : 'Enter your encryption key'} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); void use(readEncryptionKey(text)); }}>
      {notice && <p className="modal-notice" role="note">{notice}</p>}
      <p className="modal-copy">{isReplaced ? 'Your encryption key was changed on another device. Enter the new one to go on here. Your tasks stay in this browser.' : `Your ${purpose === 'sharing' ? 'shared projects' : 'online tasks'} are encrypted, and this browser does not have the key yet. You need to do this once.`}</p>
      <input className="text-input key-input" aria-label="Encryption key" data-autofocus autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" value={text} onChange={e => { setText(e.target.value); setError(''); }}/>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="data-actions key-actions">
        <button type="button" className="outline-btn" disabled={busy} onClick={() => file.current?.click()}><FileKey size={15}/>Open the saved file</button>
        <input ref={file} type="file" accept=".txt,text/plain" hidden aria-label="Encryption key file" onChange={event => void open(event)}/>
        <button type="button" className="text-btn" aria-expanded={help} onClick={() => setHelp(!help)}>Where do I find it?</button>
      </div>
      {help && <p className="modal-copy">Every device that already syncs or backs up shows it on the Data page, under Encryption key. If this is a phone, you can scan a code instead: on the other device, select Add a device on the Data page.</p>}
      <div className="modal-footer key-footer"><button type="button" className="danger-text-btn" disabled={busy} onClick={onLost}>I have lost it</button><button type="button" className="outline-btn" onClick={onClose}>Cancel</button><button className="primary-btn" disabled={busy || !text.trim()}>{busy ? 'Checking…' : 'Continue'}</button></div>
    </form>
  </Dialog>;
}

function StartOver({ onContinue, onBack, onClose }: { onContinue: () => void; onBack: () => void; onClose: () => void }) {
  const local = useLocal();
  const [typed, setTyped] = useState('');
  const confirmed = isConfirmed(typed);
  return <Dialog title="Start over without your key?" onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); if (confirmed) onContinue(); }}>
      <p className="modal-copy"><b>Look for another device first.</b> Any device where you still use SoloBoard can show the key on its Data page, and then nothing is lost.</p>
      <p className="modal-copy">Starting over deletes your synced tasks and all your online backups for good, because nobody can open them without the key. You then get a new key.</p>
      <p className="modal-notice" role="note"><b>The new key does not open your shared projects.</b> You can open them again only if they still open in another browser of yours. For projects of other people, a new invite link works too.</p>
      <p className="modal-copy">{isEmpty(local.data) ? 'The tasks on your other devices stay.' : `${countBoard(local.data)} in this browser stay, and so do the tasks on your other devices.`} Sync and backup turn off there.</p>
      <TypeToConfirm autoFocus value={typed} onChange={setTyped}/>
      <div className="modal-footer"><button type="button" className="outline-btn" onClick={onBack}>Back</button><button className="danger-btn" disabled={!confirmed}>Create a new key</button></div>
    </form>
  </Dialog>;
}

// Gets this browser the key of the account: a new one, the existing one, or a
// new one in place of a lost one.
export default function KeySteps({ missing, onReady, onClose, notice: firstNotice = '', purpose }: { missing: MissingKey; notice?: string; purpose?: KeyPurpose; onReady: () => void; onClose: () => void }) {
  const [step, setStep] = useState<'enter' | 'start-over' | 'create'>(missing.state);
  // The key that the account has now, by its id.
  const [current, setCurrent] = useState(missing.state === 'enter' ? missing.current : '');
  const [notice, setNotice] = useState(firstNotice);
  if (step === 'create') return <CreateKey purpose={purpose} replacing={current} onReady={onReady} onClose={onClose} onTaken={taken => {
    setCurrent(taken);
    setNotice('Another device set up an encryption key at the same time. Enter that one, and throw away the key you were just shown.');
    setStep('enter');
  }}/>;
  if (step === 'start-over') return <StartOver onContinue={() => setStep('create')} onBack={() => setStep('enter')} onClose={onClose}/>;
  return <EnterKey purpose={purpose} notice={notice} onReady={onReady} onLost={() => setStep('start-over')} onClose={onClose}/>;
}
