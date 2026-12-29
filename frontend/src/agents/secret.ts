import { readAppPermissions, readPermissions, type AppPermission, type Permission } from './permissions';

// The two secrets of the connection to agents. The tab proves with the browser
// secret that calls for this browser are meant for it. Agents get only the access
// code, which is made from it, so they cannot pose as the tab.

// A project that agents may use. `online` is where it was when it was chosen.
// `allowed` is there only if it has permissions of its own.
export type ChosenProject = { id: string; online: boolean; allowed?: Permission[] };
// `allowed` is for every project without its own, and `app` for what belongs to no project. While it is off, everything is kept for the next time.
export type AgentAccess = { secret: string; projects: ChosenProject[]; allowed: Permission[]; app: AppPermission[]; off?: true };

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export const newSecret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// The same as accessCode in backend/agents.go.
export async function accessCode(secret: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`soloboard-access-code:${secret}`))));
}

// What is stored can have been changed by hand. Anything unexpected means no access.
// A connection from before there were permissions can only read, as the person was told then.
export function readAccess(value: unknown): AgentAccess | undefined {
  const access = value as AgentAccess | null | undefined;
  if (!access || typeof access.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(access.secret) || !Array.isArray(access.projects)) return undefined;
  return {
    secret: access.secret,
    projects: access.projects.filter(p => typeof p?.id === 'string').map(({ id, online, allowed }) => ({ id, online: online === true, ...(allowed === undefined ? {} : { allowed: readPermissions(allowed) }) })),
    allowed: readPermissions(access.allowed), app: readAppPermissions(access.app), ...(access.off ? { off: true } : {}),
  };
}
