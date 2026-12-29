import { useState } from 'react';
import { signIn, useAuth } from '../account/auth';
import { useLocal } from '../store';
import ExampleCard from './ExampleCard';

type Props = { onNewTask: () => void; onSample: () => Promise<void>; onImport: () => void; onSync: () => void };

// Home while there is nothing on the board yet.
export default function FirstVisit({ onNewTask, onSample, onImport, onSync }: Props) {
  const auth = useAuth(), { mode } = useLocal();
  // Without storage, the tasks are gone when the tab closes, as StorageNotice says.
  const isSaved = mode === 'stored';
  // A second click would add a second sample.
  const [busy, setBusy] = useState(false);
  const trySample = () => { setBusy(true); void onSample().finally(() => setBusy(false)); };
  const start = auth.status === 'signed-out' ? { label: 'Sign in', run: () => void signIn() }
    : auth.status === 'signed-in' && isSaved ? { label: 'Turn on sync', run: onSync } : null;
  return <div className="first">
    <div className="first-hero">
      <div>
        <h1>A private project board your AI agent can use</h1>
        <p>Keep several projects moving. {isSaved ? 'Your tasks stay in this browser, and Claude Code or Codex can work on the ones you allow.' : 'Claude Code or Codex can work on the tasks you allow.'}</p>
        <div className="first-actions">
          <button className="primary-btn" onClick={onNewTask}>Create your first task</button>
          <button className="outline-btn" disabled={busy} onClick={trySample}>Try a sample project</button>
        </div>
      </div>
      <ExampleCard column={{ name: 'In progress', color: 'orange' }} title="Build the pricing page" description="Two plans, one page." steps={[{ title: 'Write the text', done: true }, { title: 'Check it on a phone', done: false }]}/>
    </div>
    <dl className="first-facts">
      <div><dt>No account</dt><dd>Start now. Sign in later if you want sync or shared projects.</dd></div>
      <div><dt>Private</dt><dd>{isSaved && 'Your tasks are saved in this browser. '}Synced copies are end-to-end encrypted.</dd></div>
      <div><dt>Works with agents</dt><dd>Connect over MCP with nothing to install. You choose what they can see and change.</dd></div>
    </dl>
    <p className="first-back">Already use SoloBoard? {start && <><button onClick={start.run}>{start.label}</button> or </>}<button onClick={onImport}>{start ? 'import a backup' : 'Import a backup'}</button>.</p>
    {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
  </div>;
}
