import { useEffect, useState } from 'react';
import { checkKey } from './accountKey';
import ChangeKey from './ChangeKey';
import { KeyDisplay } from './KeyDisplay';
import { useKeyReplaced, useOwnKey } from './keyStore';
import { useKeyChange } from './rotation';
import type { NewKey } from './useNewKey';

// Shows and changes the key. For someone who is signed in.
export default function EncryptionKeyRow({ newKey, onToast }: { newKey: NewKey; onToast: (label: string) => void }) {
  const own = useOwnKey(), isReplaced = useKeyReplaced(), { state, damaged } = useKeyChange();
  const [visible, setVisible] = useState(false);
  const [changing, setChanging] = useState(false);
  const hasKey = !!own;
  // Another device can have changed it. If that cannot be found out now, sync notices it.
  useEffect(() => { if (hasKey) void checkKey().catch(() => undefined); }, [hasKey]);
  if (!own) return null;
  return <>
    <div className="setting">
      <span className="setting-copy"><b>Encryption key</b>{isReplaced ? <small className="is-problem">It was changed on another device. This browser still has the old one.</small>
        : <small>Opens your synced tasks and shared projects on another device. Nobody can recover it for you, so keep a copy.</small>}</span>
      {isReplaced ? <button className="outline-btn" onClick={() => newKey.start()}>Enter the new key</button> : <>
        <button className="outline-btn" aria-label={visible ? 'Hide the encryption key' : 'Show the encryption key'} aria-expanded={visible} onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
        <button className="outline-btn" aria-label="Change the encryption key" onClick={() => setChanging(true)}>Change</button>
      </>}
    </div>
    {visible && !isReplaced && <KeyDisplay value={own.key}/>}
    {!isReplaced && state !== 'idle' && <p role="status">{state === 'waiting' ? 'Your synced tasks are not encrypted with the new key yet. This continues when SoloBoard is open and online.'
      : 'Encrypting your synced tasks with the new key…'}</p>}
    {damaged && <p className="field-error" role="alert">Your synced tasks are damaged and could not be encrypted with the new key. They stay as they are.</p>}
    {changing && <ChangeKey own={own} onClose={() => setChanging(false)} onChanged={() => { setChanging(false); onToast('Your encryption key was changed'); }}
      onTaken={() => { setChanging(false); newKey.start('Another device changed the encryption key at the same time. Enter that one, and throw away the key you were just shown.'); }}/>}
  </>;
}
