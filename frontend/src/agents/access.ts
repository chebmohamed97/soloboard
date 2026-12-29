import { deviceSettings, updateDevice, useDevice } from '../store/device';
import { newSecret, readAccess, type AgentAccess } from './secret';

// Which projects agents may use through this browser, and what they may do. Undefined until the person
// connects an agent for the first time. A project that is gone stays in the list without effect, so that
// it is chosen again if its deletion is undone.

export const agentAccess = () => readAccess(deviceSettings().agents);
// What counts for the connection and for every call: nothing while it is off.
export const activeAccess = () => { const access = agentAccess(); return access?.off ? undefined : access; };
export const useAgentAccess = () => readAccess(useDevice().agents);

const change = (next: (access: AgentAccess) => AgentAccess) => updateDevice(({ agents }) => {
  const access = readAccess(agents);
  return access ? { agents: next(access) } : {};
});

export type Choice = Pick<AgentAccess, 'projects' | 'allowed' | 'app'>;
export const connectAgents = (choice: Choice) => updateDevice({ agents: { secret: newSecret(), ...choice }, agentsUsedAt: undefined });
export const changeAccess = (choice: Choice) => change(access => ({ ...access, ...choice }));
export const renewAccessCode = () => change(access => ({ ...access, secret: newSecret() }));
export const allowAgents = (on: boolean) => change(({ off: _, ...access }) => on ? access : { ...access, off: true });
export const noteUse = () => updateDevice(({ agents }) => agents ? { agentsUsedAt: new Date().toISOString() } : {});

// A project that an agent created or joined, with the common permissions.
export const chooseProject = (id: string, online: boolean) => change(access => access.projects.some(p => p.id === id) ? access : { ...access, projects: [...access.projects, { id, online }] });

// A shared project has another id online, and stays chosen with the same permissions.
export function followMove(projectId: string, onlineId: string) {
  if (!agentAccess()?.projects.some(p => p.id === projectId)) return;
  change(access => ({ ...access, projects: access.projects.map(p => p.id === projectId ? { ...p, id: onlineId, online: true } : p) }));
}
