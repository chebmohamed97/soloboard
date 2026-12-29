import { readProjectKey } from '../encryption/projectKey';

// https://<site>/?invite=<token>#project-key=<key of the project>
// The part after # is never sent to a server.
export type Invite = { token: string; key: string };

const keyMark = '#project-key=';
export const inviteLink = ({ token, key }: Invite) => `${window.location.origin}/?invite=${encodeURIComponent(token)}${key && keyMark + key}`;

// What is in the address, and the address without it. An invite without a
// readable key still makes the person a member, but does not open the project. null: neither part is there.
export function inviteIn(address: string): { invite: Invite | null; rest: string } | null {
  const url = new URL(address);
  const token = url.searchParams.get('invite') ?? '', hasKey = url.hash.startsWith(keyMark.slice(0, -1));
  if (!token && !hasKey) return null;
  const key = readProjectKey(url.hash.slice(keyMark.length));
  url.searchParams.delete('invite');
  if (hasKey) url.hash = '';
  return { invite: token ? { token, key } : null, rest: url.pathname + url.search + url.hash };
}
