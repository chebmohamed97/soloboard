import { useState } from 'react';
import { changeAccess, connectAgents, useAgentAccess } from './access';
import { ChooseProjects, ConnectionDetails } from './AgentDialogs';

type Step = 'projects' | 'details' | null;
// `choose` connects an agent if none is connected yet, and changes the access otherwise.
export type AgentSetup = { choose: () => void; showDetails: () => void };

export function useAgentSetup(onToast: (label: string) => void) {
  const [step, setStep] = useState<Step>(null);
  return {
    choose: () => setStep('projects'), showDetails: () => setStep('details'),
    element: step && <SetupDialogs step={step} onStep={setStep} onToast={onToast}/>,
  };
}

function SetupDialogs({ step, onStep, onToast }: { step: Step; onStep: (step: Step) => void; onToast: (label: string) => void }) {
  const access = useAgentAccess();
  const close = () => onStep(null);
  if (step === 'projects') return <ChooseProjects access={access} onClose={close} onSave={choice => {
    if (access) { changeAccess(choice); close(); onToast('Agent permissions changed'); } else { connectAgents(choice); onStep('details'); }
  }}/>;
  return access ? <ConnectionDetails key={access.secret} secret={access.secret} app={access.app} onClose={close}/> : null;
}
