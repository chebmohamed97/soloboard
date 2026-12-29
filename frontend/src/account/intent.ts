// What someone was about to do when they left for the sign-in page. It is kept
// in the session storage of this tab, and only the very next page load can go on
// with it: if that is not the return from signing in, the sign-in was abandoned.
export type Intent = 'sync' | `share:${string}` | `key:${string}`;
// share:<id of the project in this browser>, or key:<encryption key from a scanned code>
const isIntent = (value = ''): value is Intent => value === 'sync' || /^share:[A-Za-z0-9_-]{1,64}$/.test(value) || /^key:[0-9A-Z]{4}(-[0-9A-Z]{4}){6}$/.test(value);

const intentKey = 'soloboard-intent';
let pending: Intent | null = null;

// reload: this page only reloads to pick up a sign-in from another tab.
export function keepIntent(intent: Intent, via: 'sign-in' | 'reload') {
  try { sessionStorage.setItem(intentKey, `${via} ${intent}`); } catch { /* the person has to choose it again */ }
}
export function dropIntent() {
  pending = null;
  try { sessionStorage.removeItem(intentKey); } catch { /* nothing was stored */ }
}

// Runs once when the page loads, before the sign-in is completed.
export function resumeIntent(address = window.location.href) {
  let kept = '';
  try { kept = sessionStorage.getItem(intentKey) ?? ''; } catch { /* storage is unavailable */ }
  dropIntent();
  const [via, intent] = kept.split(' ');
  const signedIn = /[#&?]code=/.test(address) && /[#&?]state=/.test(address);
  if (isIntent(intent) && (via === 'reload' || (via === 'sign-in' && signedIn))) pending = intent;
}

// Hands the intent over once.
export function takeIntent(expected: Intent) {
  if (pending !== expected) return false;
  pending = null;
  return true;
}

function takeDetail(kind: 'share' | 'key') {
  if (!pending?.startsWith(`${kind}:`)) return '';
  const detail = pending.slice(kind.length + 1);
  pending = null;
  return detail;
}
// The project that was about to be shared, or ''.
export const takeShareIntent = () => takeDetail('share');
// The encryption key that was about to be added to this browser, or ''.
export const takeKeyIntent = () => takeDetail('key');
