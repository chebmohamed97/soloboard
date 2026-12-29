import { returningFromSignIn } from '../account/address';
import { readProjectKey } from '../encryption/projectKey';
import { inviteIn, type Invite } from './inviteLink';

// An invite link has to survive the trip to the sign-in page, so it is kept in
// the session storage of this tab, or only in memory if that is not available.
const inviteKey = 'soloboard-invite';
// Creating an account ends with a link in an email, which opens another tab. So
// a copy for all tabs is kept for as long as that link works. Only a tab that
// comes back from signing in uses it.
const signInKey = 'soloboard-invite-sign-in';
const lifetime = 60 * 60 * 1000;

type Kept = Invite & { until: number };
function read(storage: () => Storage, name: string): Kept | null {
  try {
    const { token, key, until } = JSON.parse(storage().getItem(name) || '{}') ?? {};
    return typeof token === 'string' && token && until > Date.now() ? { token, key: readProjectKey(String(key ?? '')), until } : null;
  } catch { return null; }
}

let pending = read(() => sessionStorage, inviteKey) ?? (returningFromSignIn() ? read(() => localStorage, signInKey) : null);

export const pendingInvite = (): Invite | null => pending && pending.until > Date.now() ? pending : null;
export function setPendingInvite(invite: Invite | null) {
  pending = invite && { ...invite, until: Date.now() + lifetime };
  try { if (pending) sessionStorage.setItem(inviteKey, JSON.stringify(pending)); else sessionStorage.removeItem(inviteKey); } catch { /* kept in memory */ }
  if (!pending) keepInviteForSignIn();
}

// Called when this tab leaves for the sign-in page.
export function keepInviteForSignIn() {
  try {
    if (pendingInvite()) localStorage.setItem(signInKey, JSON.stringify(pending));
    else localStorage.removeItem(signInKey);
  } catch { /* the invite link has to be opened again */ }
}

// Takes the invite out of the address. This has to happen before anything reads
// the address, above all the sign-in, which tells the server where to return to.
function take() {
  const found = inviteIn(window.location.href);
  if (!found) return;
  window.history.replaceState(window.history.state, '', found.rest);
  if (found.invite) setPendingInvite(found.invite);
}
export function readInviteLink() {
  take();
  // Only the part after # was opened in a tab that shows SoloBoard already.
  window.addEventListener('hashchange', take);
}
