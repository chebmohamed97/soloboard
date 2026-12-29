import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { download } from '../backup/files';
import { useAuth } from '../account/auth';
import type { Project } from '../domain/types';
import { useOnline } from '../store';
import { useOwnKey } from './keyStore';
import { encryptionKeyFile } from './encryptionKey';

// The key itself, with ways to keep it.
export function KeyDisplay({ value }: { value: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { setCopied(false); } };
  return <>
    <p className="encryption-key" aria-label="Encryption key">{value.split('-').map((group, i, all) => <span key={i}>{group}{i < all.length - 1 && '-'}</span>)}</p>
    <div className="data-actions">
      <button type="button" className="outline-btn" onClick={() => void copy()}>{copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? 'Copied' : 'Copy'}</button>
      <button type="button" className="outline-btn" onClick={() => download('soloboard-encryption-key.txt', encryptionKeyFile(value), 'text/plain')}><Download size={15}/>Save as a file</button>
    </div>
    <span className="sr-only" role="status">{copied && 'Encryption key copied'}</span>
    {copied === false && <p className="field-error" role="alert">The key could not be copied. Select it and copy it yourself.</p>}
  </>;
}

// The shared projects that this browser can open, but no encryption key of this person.
export function useOnlyHere(): Project[] {
  const own = useOwnKey(), signedIn = useAuth().status === 'signed-in', { projects } = useOnline();
  return own || !signedIn ? [] : projects.filter(p => !p.locked);
}
const listOf = (names: string[]) => names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

function KeepAccess() {
  const projects = useOnlyHere(), others = projects.filter(p => !p.owned), isOne = others.length === 1;
  return <>
    {projects.length > others.length && <div className="modal-notice" role="note">Create an encryption key first to keep access to your shared projects. Without it, you can open them only in this browser.</div>}
    {others.length > 0 && <div className="modal-notice" role="note">
      The {isOne ? 'key' : 'keys'} to {listOf(others.map(p => `“${p.name}”`))} {isOne ? 'is' : 'are'} removed from this browser too. To open the {isOne ? 'project' : 'projects'} here again, you need your invite {isOne ? 'link' : 'links'}, or {isOne ? 'a new one' : 'new ones'} from {listOf([...new Set(others.map(p => p.ownerName))])}.
    </div>}
  </>;
}

// Before the keys are removed from this browser.
export function KeepKeyFirst() {
  const own = useOwnKey();
  const [visible, setVisible] = useState(false);
  if (!own) return <KeepAccess/>;
  return <div className="modal-notice" role="note">
    Your encryption key is removed from this browser too. Without it, you cannot open your shared projects again, and nobody can open your synced tasks and online backups. Make sure that you have it on another device or saved somewhere.{!!own.older?.length && ' You changed the key a short time ago, and some online backups are not encrypted with the new one yet. If no other device of yours finishes that, nobody can open them.'}
    {visible ? <KeyDisplay value={own.key}/> : <div className="modal-notice-actions"><button type="button" onClick={() => setVisible(true)}>Show my encryption key</button></div>}
  </div>;
}
