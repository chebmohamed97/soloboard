import { Lock } from 'lucide-react';
import { plural } from '../backup/ImportDialog';
import { useKeyReplaced, useOwnKey } from '../encryption/keyStore';
import type { Project } from '../domain/types';

// isIncomplete: the person has just opened an invite link without a readable key.
type Props = { project: Project; isIncomplete: boolean; onEnterKey: () => void };

// Instead of the board, while this browser does not have the key of the project.
export default function LockedProject({ project: { owned, ownerName, memberCount }, isIncomplete, onEnterKey }: Props) {
  const ownKey = useOwnKey(), isReplaced = useKeyReplaced();
  const members = memberCount > 0 && `Its ${plural(memberCount, 'member')} still can, and can copy what you need. `;
  return <div className="empty locked-project"><div className="empty-icon"><Lock size={24}/></div>
    {owned && ownKey && !isReplaced ? <>
      <h2>Your encryption key does not open this project</h2>
      <p>You started over with a new key, and this project was encrypted for the old one.</p>
      <p>Open SoloBoard in another browser where you used this project. If it still opens there, it opens here too after that.</p>
      <p className="unlock-help">If there is none, you cannot open it again. {members}You can delete the project from its menu{members && ', for everyone'}.</p>
    </> : owned ? <>
      <h2>Enter your encryption key</h2>
      <p>This browser does not have the key to this project. Your encryption key opens it.</p>
      <button className="primary-btn" onClick={() => onEnterKey()}>Enter encryption key</button>
    </> : isIncomplete ? <>
      <h2>This invite link is incomplete</h2>
      <p>You are a member, but the end of the link is missing or was changed. It contains the key to the project.</p>
      <p className="unlock-help">Open the full link again, or ask {ownerName} for a new one.</p>
    </> : <>
      <h2>Open your invite link again</h2>
      <p>This browser does not have the key to this project. Your invite link contains it.</p>
      <p className="unlock-help">If you do not have the link any more, ask {ownerName} for a new one.</p>
    </>}
  </div>;
}
