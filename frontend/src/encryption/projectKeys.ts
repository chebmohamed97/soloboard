import { forgetDerived, projectKeyId } from './projectKey';

// The keys of shared projects that this browser knows, by account and project.
// Like the tasks and the encryption key, they are not encrypted here.
type Keys = Record<string, Record<string, string>>;

const storageKey = 'soloboard-project-keys';
const listeners = new Set<() => void>();
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function read(): Keys {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Record<string, string>] => isObject(entry[1]))) : {};
  } catch { return {}; }
}
let keys = read();
// The latest change could not be stored, so what is stored is out of date.
let unsaved = false;

function write(change: (keys: Keys) => Keys) {
  keys = change(unsaved ? keys : read());
  // If it cannot be stored, it still applies until the page is closed.
  try {
    if (Object.keys(keys).length) localStorage.setItem(storageKey, JSON.stringify(keys)); else localStorage.removeItem(storageKey);
    unsaved = false;
  } catch { unsaved = true; }
  return !unsaved;
}
const own = (account: string) => Object.hasOwn(keys, account) ? keys[account] : {};

export const projectKey = (account: string, projectId: string): string | undefined => Object.hasOwn(own(account), projectId) ? own(account)[projectId] : undefined;
export const projectsWithKey = (account: string) => Object.keys(own(account));
// Returns false if the key is only kept until the page is closed.
export const saveProjectKey = (account: string, projectId: string, key: string) => write(all => ({ ...all, [account]: { ...all[account], [projectId]: key } }));
// Stores the key only if it is the one of this project.
export async function acceptProjectKey(account: string, project: { id: string; keyId: string }, key: string): Promise<boolean> {
  if (!key || await projectKeyId(key) !== project.keyId) return false;
  saveProjectKey(account, project.id, key);
  return true;
}
export function dropProjectKeys(account: string, projectIds: string[]) {
  if (!projectIds.some(id => projectKey(account, id))) return;
  write(all => ({ ...all, [account]: Object.fromEntries(Object.entries(all[account] ?? {}).filter(([id]) => !projectIds.includes(id))) }));
}
// Of one account, or all of them. A move that is not finished needs its key, like
// its note in shareLocal.ts, or a project that is only on its way would be lost.
export function forgetProjectKeys(account?: string) {
  const kept = (own: Record<string, string>) => Object.entries(own).filter(([id]) => isMoving(id));
  write(all => Object.fromEntries(Object.entries(all).map(([owner, own]) => [owner, account === undefined || account === owner ? Object.fromEntries(kept(own)) : own] as const).filter(([, own]) => Object.keys(own).length)));
  forgetDerived();
}

// Called when another tab has changed them.
export const onProjectKeys = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
window.addEventListener('storage', event => {
  if (event.key !== storageKey && event.key !== null) return;
  unsaved = false;
  keys = read();
  listeners.forEach(listener => listener());
});

// While a project is moved online or back, its key is also kept under this name,
// because the server does not list the project before or after.
export const movingId = (projectId: string) => `moving:${projectId}`;
export const isMoving = (id: string) => id.startsWith('moving:');
