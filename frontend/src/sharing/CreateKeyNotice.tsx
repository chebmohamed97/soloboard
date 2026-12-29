import { useAuth } from '../account/auth';
import { useOwnKey } from '../encryption/keyStore';
import { useOnline } from '../store';

// For owners of projects from when sharing did not need an encryption key. Once
// there is one, store/online.ts adds a copy of every project key for it.
export default function CreateKeyNotice({ onCreate }: { onCreate: () => void }) {
  const ownKey = useOwnKey(), signedIn = useAuth().status === 'signed-in', { status, projects } = useOnline();
  const owned = projects.filter(p => p.owned);
  // With a copy, the account has a key already, and only this browser does not.
  if (!signedIn || status !== 'ready' || ownKey || !owned.some(p => !p.locked) || owned.some(p => p.copyKeyId)) return null;
  return <div className="notice-bar notice-warn" role="status"><span>Create an encryption key to keep access to your shared projects. Without it, you can open them only in this browser.</span><button onClick={onCreate}>Create key</button></div>;
}
