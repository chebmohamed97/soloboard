import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Link2, Mail, X } from 'lucide-react';
import Modal, { ConfirmDialog } from '../ui/Modal';
import * as api from '../store/remote';
import { authState } from '../account/auth';
import { ConnectError } from '@connectrpc/connect';
import { projectKey } from '../encryption/projectKeys';
import type { Project } from '../domain/types';
import { exhaustedReason, inviteRefusal } from '../store/exhausted';
import { inviteLink } from './inviteLink';

type Member = Awaited<ReturnType<typeof api.listMembers>>[number];
type OpenInvite = Awaited<ReturnType<typeof api.listInvites>>[number];
const roles: Record<api.Role, string> = { editor: 'Can edit', viewer: 'Can view' };
const roleOptions = Object.entries(roles).map(([role, label]) => <option key={role} value={role}>{label}</option>);
const dayOf = (time: string) => new Date(time).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

function inviteProblem(error: unknown) {
  const refusal = inviteRefusal(error);
  if (refusal === 'OWN_ADDRESS') return 'This is your own address.';
  if (error instanceof ConnectError && exhaustedReason(error) === 'INVITE_LIMIT') return 'This project has 20 open invites, which is the most it can have. Cancel one first.';
  return api.isInvalid(error) ? 'This is not an email address.' : 'Could not create an invite link. Try again.';
}

export default function ShareDialog({ project, onClose, onLeave, onStopSharing, onChanged }: { project: Project; onClose: () => void; onLeave: () => void; onStopSharing: () => void; onChanged: () => void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<OpenInvite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<api.Role>('editor');
  const [link, setLink] = useState<{ email: string; address: string; isMember: boolean } | null>(null);
  // The form is back after a link was shown.
  const [again, setAgain] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<Member | null>(null);
  // Without the key there is nothing to put in a link.
  const canShare = project.owned && !project.locked;
  const load = async () => {
    try {
      const [people, open] = await Promise.all([api.listMembers(project.id), project.owned ? api.listInvites(project.id) : []]);
      setMembers(people); setInvites(open);
    } catch { setError('Could not load the members.'); }
  };
  useEffect(() => { void load(); }, [project.id, project.memberCount, project.viewOnly]);
  const createLink = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(''); setCopied(false);
    const address = email.trim().toLowerCase();
    try {
      const { token, member } = await api.createInvite(project.id, address, role);
      setLink({ email: address, address: inviteLink({ token, key: projectKey(authState().userId, project.id) ?? '' }), isMember: member });
      setEmail(''); setRole('editor');
      await load();
    } catch (cause) { setError(inviteProblem(cause)); }
    setBusy(false);
  };
  // The link on screen no longer works when its invite is gone.
  const hideLink = (address: string) => { if (link?.email === address.toLowerCase()) { setLink(null); setAgain(true); } };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link!.address); setCopied(true); }
    catch { setError('Could not copy. Select the link and copy it yourself.'); }
  };
  const remove = async (member: Member) => {
    setError('');
    try { await api.removeMember(project.id, member.userId); hideLink(member.email); await load(); onChanged(); }
    catch { setError(`${member.name} could not be removed. Try again.`); }
  };
  const changeRole = async (member: Member, next: api.Role) => {
    setError('');
    setMembers(list => list && list.map(m => m.userId === member.userId ? { ...m, role: next } : m));
    try { await api.setMemberRole(project.id, member.userId, next); }
    catch { await load(); setError(`What ${member.name} can do was not changed. Try again.`); }
  };
  const cancel = async (invite: OpenInvite) => {
    setError('');
    // It is gone when it was used a moment ago.
    try { await api.cancelInvite(project.id, invite.email).catch(cause => { if (!api.isGone(cause)) throw cause; }); hideLink(invite.email); await load(); }
    catch { setError(`The invite for ${invite.email} could not be cancelled. Try again.`); }
  };
  const inviteOther = <button className="inline-btn" onClick={() => { setLink(null); setAgain(true); }}>Invite someone else</button>;
  return <>
    <Modal label={`${canShare ? 'Share' : 'Members of'} ${project.name}`} className="share-modal" onClose={onClose}>
      <div className="modal-top"><h2>{canShare ? 'Share' : 'Members of'} “{project.name}”</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
      {!project.owned && <p className="modal-copy">You can {project.viewOnly ? 'view' : 'edit'} this project. {project.ownerName} decides who can edit it.</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      <ul className="member-list">{members === null ? <li>Loading members…</li> : members.map(member => <li key={member.userId}>
        <span className="avatar profile-avatar" aria-hidden="true">{member.name.trim().slice(0, 1).toUpperCase()}</span>
        <span className="member-name"><b>{member.name}{member.you && ' (you)'}</b>{member.email && <small>{member.email}</small>}</span>
        {member.owner ? <span className="member-role">Owner</span> : project.owned ? <><select className="role-select" aria-label={`What ${member.name} can do`} value={member.role} onChange={e => void changeRole(member, e.target.value as api.Role)}>{roleOptions}</select><button className="danger-text-btn" aria-label={`Remove ${member.name}`} onClick={() => setRemoving(member)}>Remove</button></> : <span className="member-role">{roles[member.role]}</span>}
      </li>)}
        {invites.map(invite => <li key={invite.email}>
          <span className="avatar profile-avatar pending-avatar" aria-hidden="true"><Mail size={14}/></span>
          <span className="member-name"><b>{invite.email}</b><small>Invited, link expires {dayOf(invite.expiresAt)}</small></span>
          <span className="member-role">{roles[invite.role]}</span><button className="danger-text-btn" aria-label={`Cancel the invite for ${invite.email}`} onClick={() => void cancel(invite)}>Cancel</button>
        </li>)}
      </ul>
      {canShare && <div className="invite-box">
        {link ? <>
          <b className="invite-for">{link.isMember ? 'New link' : 'Link'} for {link.email}</b>
          <div className="invite-link"><input className="text-input" readOnly value={link.address} aria-label="Invite link" onFocus={e => e.currentTarget.select()}/><button className="primary-btn" autoFocus onClick={() => void copy()}>{copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? 'Copied' : 'Copy'}</button></div>
          {link.isMember ? <>
            <small>{members?.find(m => m.email.toLowerCase() === link.email)?.name ?? 'This person'} is a member already. This link opens the project in a browser that cannot open it. What they can do stays the same.</small>
            <small>The link contains the key to the project, so do not post it publicly. {inviteOther}</small>
          </> : <>
            <small>Send it to them yourself. They sign in with this address. The link contains the key to the project, so do not post it publicly.</small>
            <small>Works for 7 days. {inviteOther}</small>
          </>}
        </> : <>
          <label className="input-label" htmlFor="invite-email">Invite by email address</label>
          <form className="invite-form" onSubmit={e => void createLink(e)}>
            <input id="invite-email" className="text-input" type="email" required maxLength={254} autoComplete="off" data-autofocus autoFocus={again} value={email} onChange={e => setEmail(e.target.value)}/>
            <select className="role-select" aria-label="What they can do" value={role} onChange={e => setRole(e.target.value as api.Role)}>{roleOptions}</select>
            <button className="primary-btn" disabled={busy}><Link2 size={15}/>Create link</button>
          </form>
          <small>Only somebody who signs in with this address can join. We do not send an email: you get a link to send yourself.</small>
          {!!members?.some(m => !m.owner) && <small>If a member cannot open the project any more, enter their address again to get a new link for them.</small>}
        </>}
      </div>}
      {!canShare && <p className="modal-copy members-note">The server stores this project encrypted, and does not have the key.</p>}
      <div className="modal-footer">{!project.owned && <button className="danger-text-btn" onClick={onLeave}>Leave project</button>}{canShare && <button className="danger-text-btn" onClick={onStopSharing}>Stop sharing</button>}<button className="outline-btn" data-autofocus onClick={onClose}>Done</button></div>
    </Modal>
    {removing && <ConfirmDialog title={`Remove ${removing.name}?`} body={`They will lose access to “${project.name}”.`} action="Remove" onConfirm={() => void remove(removing)} onClose={() => setRemoving(null)}/>}
  </>;
}
