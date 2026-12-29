import { useSyncExternalStore } from 'react';
import Keycloak from 'keycloak-js';
import { returningFromSignIn } from './address';
import { dropIntent, keepIntent, type Intent } from './intent';
import { keepInviteForSignIn } from '../sharing/invite';
import { claimsOf, isUsable } from './token';

export const keycloak = new Keycloak({
  url: import.meta.env.VITE_KEYCLOAK_URL || `${window.location.origin}/auth`,
  realm: import.meta.env.VITE_KEYCLOAK_REALM || 'soloboard',
  clientId: import.meta.env.VITE_KEYCLOAK_CLIENT_ID || 'soloboard-web',
});

export const signInLabel = 'Sign in or create account';

// restoring: a saved sign-in is being checked, or one is being completed.
// unavailable: there is a saved sign-in, but the sign-in service cannot be reached.
export type AuthStatus = 'signed-out' | 'restoring' | 'signed-in' | 'unavailable';
export type AuthState = { status: AuthStatus; userId: string; name: string; firstName: string; email: string; problem: string };

const signedOut: AuthState = { status: 'signed-out', userId: '', name: '', firstName: '', email: '', problem: '' };
// Another device has ended the sign-in here. The sign-in service may still
// remember this browser, but the server only accepts a sign-in made since.
const signInAgainKey = 'soloboard-sign-in-again';
const mustSignInAgain = () => { try { return !!localStorage.getItem(signInAgainKey); } catch { return false; } };
const endedElsewhere: AuthState = { ...signedOut, problem: 'This device was signed out from another device.' };
const notSignedIn = () => mustSignInAgain() ? endedElsewhere : signedOut;
let state = notSignedIn();
const listeners = new Set<() => void>();
const setState = (next: AuthState) => { state = next; listeners.forEach(listener => listener()); };
export const authState = () => state;
export const subscribeAuth = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAuth = () => useSyncExternalStore(subscribeAuth, authState);

function setSignedIn() {
  try { localStorage.removeItem(signInAgainKey); } catch { /* nothing was stored */ }
  const token = keycloak.tokenParsed ?? {};
  const name = token.name || [token.given_name, token.family_name].filter(Boolean).join(' ') || token.preferred_username || 'Your account';
  setState({ status: 'signed-in', userId: keycloak.subject || '', name, firstName: token.given_name || token.preferred_username || '', email: token.email || '', problem: '' });
}

// The offline token is kept in localStorage so the sign-in survives closing the
// browser. It ends at sign-out, after 30 days without use, or after 90 days.
const sessionKey = 'soloboard-session';
type Session = { token?: string; refreshToken?: string; idToken?: string; timeSkew?: number };

// Keycloak accepts each refresh token only once and ends the session if one is
// replayed, so tabs take turns and always spend the latest stored token.
async function withSessionLock<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return navigator.locks ? navigator.locks.request(sessionKey, { signal }, task) : task();
}

function saveSession() {
  const session = JSON.stringify({ token: keycloak.token, refreshToken: keycloak.refreshToken, idToken: keycloak.idToken, timeSkew: keycloak.timeSkew ?? undefined });
  try { localStorage.setItem(sessionKey, session); }
  catch {
    // Storage is full: the old token is spent, so give up its space for the new one.
    try { localStorage.removeItem(sessionKey); localStorage.setItem(sessionKey, session); } catch { /* signed in until this page closes */ }
  }
}

function removeSession() {
  try { localStorage.removeItem(sessionKey); } catch { /* nothing was stored */ }
}

// Without both tokens there is nothing to restore, and signing in starts afresh.
function loadSession(): Session {
  try {
    const session = JSON.parse(localStorage.getItem(sessionKey) || '{}') ?? {};
    return session.token && session.refreshToken ? session : {};
  } catch { return {}; }
}

const hasSession = () => Boolean(loadSession().refreshToken);

let initialization: Promise<unknown> | undefined;
function initialize() {
  keycloak.onAuthSuccess = saveSession;
  // Someone can have signed out while the new token was on its way.
  keycloak.onAuthRefreshSuccess = () => { if (hasSession()) saveSession(); };
  // Called when Keycloak rejects the stored token (expired or revoked).
  keycloak.onAuthLogout = () => { removeSession(); setState(notSignedIn()); };
  // No onLoad check: the stored token is what signs a returning visitor in, and
  // asking Keycloak as well would reload the page for everyone signed out.
  initialization ??= withSessionLock(async () => {
    const session = loadSession();
    // Given a session, init always renews it. Leaving the page before the answer
    // is stored loses the only valid refresh token, and with it the sign-in, so
    // this is not done at every start but only when the token is about to expire.
    const isReused = !returningFromSignIn() && isUsable(session.token, session.timeSkew);
    await keycloak.init({ ...(isReused ? {} : session), scope: 'openid offline_access', pkceMethod: 'S256', checkLoginIframe: false });
    if (!isReused) return;
    const claims = claimsOf(session.token);
    Object.assign(keycloak, { ...session, tokenParsed: claims, subject: claims.sub, sessionId: claims.sid, authenticated: true });
  });
  return initialization;
}

// Restores a saved sign-in in the background. Contacts Keycloak only if the
// saved token has to be renewed, and never keeps the rest of the app waiting.
export async function restoreSignIn() {
  if (state.status !== 'signed-out' || !(hasSession() || returningFromSignIn())) return;
  const returning = returningFromSignIn();
  setState({ ...signedOut, status: 'restoring' });
  try {
    await initialize();
    if (keycloak.authenticated) setSignedIn(); else setState(signedOut);
  } catch { setState(hasSession() ? { ...signedOut, status: 'unavailable' } : { ...signedOut, problem: returning ? 'The sign-in was not completed. Try again.' : '' }); }
}

export async function retrySignIn() {
  if (state.status !== 'unavailable') return;
  setState({ ...signedOut, status: 'restoring' });
  try { await renewToken(); setSignedIn(); }
  catch { setState({ ...signedOut, status: hasSession() ? 'unavailable' : 'signed-out' }); }
}

window.addEventListener('online', () => void retrySignIn());
window.addEventListener('storage', event => {
  // Signed out in another tab. What is open here stays open.
  if ((event.key === sessionKey || event.key === null) && state.status === 'signed-in' && !hasSession()) setState(notSignedIn());
});

// Leaves for the sign-in page, which returns to the current address. The intent
// is what to go on with after that.
export async function signIn(intent?: Intent) {
  dropIntent();
  // Another tab has signed in by now: pick that up.
  if (hasSession()) { if (intent) keepIntent(intent, 'reload'); window.location.reload(); return; }
  if (intent) keepIntent(intent, 'sign-in');
  keepInviteForSignIn();
  try {
    // An earlier attempt that failed does not stop a new one.
    await initialize().catch(() => undefined);
    await keycloak.login(mustSignInAgain() ? { prompt: 'login' } : undefined);
  } catch { dropIntent(); setState({ ...signedOut, problem: 'The sign-in page could not be opened. Reload this page and try again.' }); }
}

const signOutPatience = 5000;

// Forgets the sign-in here. Returns whether the sign-in service was reached.
async function dropSession() {
  const { refreshToken } = loadSession();
  removeSession();
  if (!refreshToken) return false;
  // Revoke the offline token so a copy of it cannot be used after sign-out.
  return fetch(`${keycloak.authServerUrl}/realms/${keycloak.realm}/protocol/openid-connect/revoke`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: keycloak.clientId!, token: refreshToken, token_type_hint: 'refresh_token' }),
    signal: AbortSignal.timeout(signOutPatience),
  }).then(() => true, () => false);
}

// Always ends the sign-in in this browser. Without a connection, or if the
// sign-in service does not answer, that is all that can be done.
export async function signOut() {
  let reachable = false;
  const end = async () => { reachable = await dropSession(); };
  // Another tab can be waiting for a sign-in service that does not answer.
  await withSessionLock(end, AbortSignal.timeout(signOutPatience)).catch(end);
  if (reachable && keycloak.didInitialize) await keycloak.logout({ redirectUri: window.location.origin });
  else setState(signedOut);
}

// Spends the latest stored refresh token.
function renewToken() {
  return withSessionLock(async () => {
    const { refreshToken } = loadSession();
    // Signed out, or signed in as someone else, in another tab. No reload: it
    // would lose what is being typed.
    if (!refreshToken || claimsOf(refreshToken).sub !== keycloak.subject) {
      setState(signedOut);
      throw new Error('Your sign-in changed in another tab.');
    }
    keycloak.refreshToken = refreshToken;
    await keycloak.updateToken(-1);
  });
}

export async function refreshAccessToken() {
  if (state.status !== 'signed-in') throw new Error('You are signed out. Sign in again to continue.');
  if (keycloak.isTokenExpired(30)) await renewToken();
  return keycloak.token;
}

// For after the account was deleted. The sign-in service does not know this
// person any more, so there is nothing to revoke there.
export async function forgetSignIn() {
  const forget = async () => {
    removeSession();
    try { localStorage.removeItem(signInAgainKey); } catch { /* nothing was stored */ }
    setState(signedOut);
  };
  await withSessionLock(forget, AbortSignal.timeout(signOutPatience)).catch(forget);
}

// The server says that another device has signed this one out. The tasks here
// are not affected.
export async function endSignIn() {
  if (state.status !== 'signed-in') return;
  // Another tab has signed in again by now, and this one can go on with that.
  if (hasSession() && claimsOf(loadSession().token).sid !== keycloak.tokenParsed?.sid) { await renewToken().catch(() => undefined); return; }
  try { localStorage.setItem(signInAgainKey, '1'); } catch { /* the sign-in page may then have to be opened twice */ }
  setState(endedElsewhere);
  await withSessionLock(dropSession, AbortSignal.timeout(signOutPatience)).catch(dropSession);
}
