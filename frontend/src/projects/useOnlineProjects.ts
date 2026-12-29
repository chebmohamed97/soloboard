import { useEffect, useRef } from 'react';
import { authState, useAuth } from '../account/auth';
import { projectKeyId } from '../encryption/projectKey';
import { acceptProjectKey } from '../encryption/projectKeys';
import { pendingInvite, setPendingInvite } from '../sharing/invite';
import { useOnline } from '../store';
import { inviteRefusal } from '../store/exhausted';
import { load, refresh, reload, snapshot } from '../store/online';
import { acceptInvite, isGone } from '../store/remote';
import type { Project } from '../domain/types';

const refreshInterval = 20000;
const find = (id: string) => snapshot().projects.find(p => p.id === id);

// The link of a project that somebody is in already gives this browser its key,
// also when the invite was used up long ago.
async function openAgain(key: string): Promise<Project | undefined> {
  const keyId = key && await projectKeyId(key), project = keyId ? snapshot().projects.find(p => p.keyId === keyId) : undefined;
  if (!project?.locked) return project;
  await acceptProjectKey(authState().userId, { id: project.id, keyId }, key);
  await reload();
  return find(project.id);
}

type Options = { onJoined: (project: Project) => void; onOpen: (project: Project) => void; onWrongAccount: () => void; onProblem: (message: string, retry?: () => void) => void };

// Loads the online projects of whoever is signed in and keeps them up to date.
// Accepts a pending invite first. Returns true until there is a first answer.
export function useOnlineProjects({ onJoined, onOpen, onWrongAccount, onProblem }: Options) {
  const auth = useAuth(), online = useOnline();
  const startedFor = useRef('');
  const start = async () => {
    const invite = pendingInvite(), failed = () => onProblem('Could not accept the invite.', () => void start());
    if (!invite) { await load(); return; }
    let joined: Project;
    try {
      joined = await acceptInvite(invite.token);
      await acceptProjectKey(authState().userId, { id: joined.id, keyId: joined.keyId! }, invite.key);
    } catch (error) {
      await load();
      if (inviteRefusal(error) === 'WRONG_ACCOUNT') { onWrongAccount(); return; }
      if (!isGone(error) || snapshot().status !== 'ready') { failed(); return; }
      const project = await openAgain(invite.key).catch(() => null);
      if (project === null) { failed(); return; }
      setPendingInvite(null);
      if (project) onOpen(project); else onProblem('This invite link is invalid or has expired. Ask for a new one.');
      return;
    }
    setPendingInvite(null);
    await load();
    onJoined(find(joined.id) ?? joined);
  };
  useEffect(() => {
    const person = auth.status === 'signed-in' ? auth.userId : '';
    if (person === startedFor.current) return;
    startedFor.current = person;
    if (person) void start();
  }, [auth.status, auth.userId]);
  useEffect(() => {
    const wake = () => void refresh();
    const timer = window.setInterval(wake, refreshInterval);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake); };
  }, []);
  return auth.status === 'restoring' || (auth.status === 'signed-in' && (online.status === 'off' || (online.status === 'loading' && !online.projects.length)));
}
