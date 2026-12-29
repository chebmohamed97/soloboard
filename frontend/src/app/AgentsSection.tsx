import { Bot, KeyRound, Settings2 } from 'lucide-react';
import { allowAgents, renewAccessCode, useAgentAccess } from '../agents/access';
import { useConnectionState } from '../agents/agents';
import type { AgentSetup } from '../agents/useAgentSetup';
import { useNow } from '../backup/onlineBackup';
import { useLocal } from '../store';
import { useDevice } from '../store/device';
import type { Confirmation } from '../ui/Modal';
import { timeAgo } from './status';

const states = {
  connecting: 'Connecting…',
  connected: 'Agents can use SoloBoard while it is open in this browser',
  unreachable: 'Agents cannot reach SoloBoard at the moment',
};

export default function AgentsSection({ setup, onConfirm }: { setup: AgentSetup; onConfirm: (confirmation: Confirmation) => void }) {
  const access = useAgentAccess(), state = useConnectionState(), { agentsUsedAt } = useDevice(), { mode } = useLocal(), now = useNow();
  const isUnreadable = mode === 'newer' || mode === 'unreadable';
  const renew = () => onConfirm({
    title: 'Create a new access code?', body: 'The old one stops working at once, for all agents. Each of them needs the new one.', action: 'New access code',
    onConfirm: () => { renewAccessCode(); setup.showDetails(); },
  });
  const isOn = !!access && !access.off;
  const lastUse = agentsUsedAt ? `Last used ${timeAgo(agentsUsedAt, now)}` : 'Not used yet';
  return <div className="data-card">{access ? <>
    <div className="setting">
      <span className="setting-copy"><b id="agent-access">Agent access</b><small id="agent-access-status" role="status" className={isOn && state === 'unreachable' ? 'is-problem' : ''}>{isOn ? states[state] : 'Your access code and projects are kept.'}</small><small>{lastUse}</small></span>
      <button className="switch" role="switch" aria-checked={isOn} aria-labelledby="agent-access" aria-describedby="agent-access-status" onClick={() => allowAgents(!isOn)}><i/></button>
    </div>
    <div className="data-actions">
      <button className="outline-btn" onClick={setup.showDetails}><Bot size={15}/>Connection details</button>
      <button className="outline-btn" disabled={isUnreadable} onClick={setup.choose}><Settings2 size={15}/>Manage agent permissions</button>
      <button className="outline-btn" onClick={renew}><KeyRound size={15}/>New access code</button>
    </div>
  </> : <>
    <p>No agent is connected. This works without an account.</p>
    <div className="data-actions"><button className="primary-btn" disabled={isUnreadable} onClick={setup.choose}><Bot size={15}/>Connect an agent</button></div>
  </>}</div>;
}
