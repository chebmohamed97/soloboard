import { Bot, ChevronRight } from 'lucide-react';
import { useLocal } from '../store';
import { allowAgents, useAgentAccess } from './access';
import { useConnectionState } from './agents';

const words = { off: 'Disconnected', connecting: 'Connecting…', connected: 'Connected', unreachable: 'Not reachable' };

// The switch in the sidebar. It is the same one as on the Data page.
export default function AgentRow({ onConnect, onSettings }: { onConnect: () => void; onSettings: () => void }) {
  const access = useAgentAccess(), connection = useConnectionState(), { mode } = useLocal();
  const isOn = !!access && !access.off;
  const state = isOn ? connection : 'off';
  return <div className="agent-row">
    <span className="agent-icon"><Bot size={17}/>{isOn && <i className={`agent-dot is-${state}`}/>}</span>
    <span className="agent-copy"><b id="agent-row">Agent access</b><small id="agent-row-state">{words[state]}</small><button className="text-btn" onClick={onSettings}>MCP settings<ChevronRight size={13}/></button></span>
    <button className="switch" role="switch" aria-checked={isOn} aria-labelledby="agent-row" aria-describedby="agent-row-state" disabled={!access && mode === 'newer'} onClick={() => access ? allowAgents(!isOn) : onConnect()}><i/></button>
  </div>;
}
