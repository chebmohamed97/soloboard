import { useEffect, useState } from 'react';
import { useAuth } from '../account/auth';
import { checkKey, explainKeyProblem } from './accountKey';
import KeySteps, { type KeyPurpose, type MissingKey } from './KeySteps';

type Options = { onToast: (label: string) => void; onProblem: (message: string, retry: () => void) => void };
export type NewKey = { start: (notice?: string, purpose?: KeyPurpose) => void };

// Asks for the key when this browser does not have the current one, or for a first one. Sync, backups
// and the rest go on by themselves once this browser has it.
export function useNewKey({ onToast, onProblem }: Options) {
  const { status } = useAuth();
  const [ask, setAsk] = useState<{ missing: MissingKey; notice: string; purpose?: KeyPurpose } | null>(null);
  useEffect(() => { if (status === 'signed-out') setAsk(null); }, [status]);
  const done = () => { setAsk(null); onToast('This browser has your current encryption key'); };
  const look = async (notice: string, purpose?: KeyPurpose) => {
    try { const key = await checkKey(); if (key.state === 'ready') done(); else setAsk({ missing: key, notice, purpose }); }
    catch (error) { onProblem(`Your encryption key could not be checked. ${explainKeyProblem(error)}`, () => void look(notice, purpose)); }
  };
  return {
    start: (notice = '', purpose?: KeyPurpose) => void look(notice, purpose),
    element: ask && <KeySteps missing={ask.missing} notice={ask.notice} purpose={ask.purpose} onReady={done} onClose={() => setAsk(null)}/>,
  };
}
