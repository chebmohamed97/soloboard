import { useEffect, useRef, useState } from 'react';
import { Download, Undo2, Upload } from 'lucide-react';
import { showSize } from '../backup/BackupList';
import type { AgentSetup } from '../agents/useAgentSetup';
import type { SyncSetup } from '../sync/SyncSetup';
import type { NewKey } from '../encryption/useNewKey';
import { updateDevice, useDevice } from '../store/device';
import { downloadRaw, exportBackup } from '../backup/files';
import { showDate } from '../backup/ImportDialog';
import type { Confirmation } from '../ui/Modal';
import AgentsSection from './AgentsSection';
import DeleteSection from './DeleteSection';
import OnlineSection from './OnlineSection';
import { explain } from '../backup/StorageNotice';
import { undoImport, useCanUndoImport, useLocal, useOnline, workspaceId } from '../store';
import { isAlmostFull, storageLimit } from '../store/local';

// `showAgents` is a new object each time the person asks to see the section about agents, and null a moment later.
type Props = { syncSetup: SyncSetup; newKey: NewKey; agentSetup: AgentSetup; showAgents: object | null; onImport: () => void; onConfirm: (confirmation: Confirmation) => void; onToast: (label: string) => void; onError: (message: string) => void };

export default function DataPage({ syncSetup, newKey, agentSetup, showAgents, onImport, onConfirm, onToast, onError }: Props) {
  const state = useLocal();
  const { data, mode, used } = state;
  const { lastExportAt } = useDevice();
  const canUndo = useCanUndoImport();
  const hasOnline = useOnline().projects.length > 0;
  const almostFull = isAlmostFull(state);
  const readOnly = mode === 'newer';
  // Loads what is online again after it was deleted.
  const [onlineDeletions, setOnlineDeletions] = useState(0);
  const agentsTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!showAgents) return;
    agentsTitle.current?.closest('section')?.scrollIntoView();
    agentsTitle.current?.focus({ preventScroll: true });
  }, [showAgents]);
  const undo = () => undoImport().then(() => { updateDevice({ lastImportAt: undefined }); onToast('Import undone'); }, error => onError(explain(error, 'The import could not be undone. Try again.')));
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>Your data</h1><p>Where your tasks and notes are kept, and how to keep a copy.</p></div></header>
    <section className="section data-section" aria-labelledby="data-browser">
      <div className="data-intro">
        <h2 id="data-browser">This browser</h2>
        <p>Clearing your browsing data also deletes these tasks, and some browsers remove them if you do not visit for a while. {data.sync ? 'Sync keeps a copy in your account.' : 'Turn on sync and backup, or export a backup now and then.'}</p>
      </div>
      <div className="data-card">
        <dl className="facts">
          <div><dt>Projects</dt><dd>{data.projects.filter(p => p.id !== workspaceId).length}</dd></div>
          <div><dt>Tasks</dt><dd>{data.tasks.length.toLocaleString('en-US')}</dd></div>
          <div><dt>Notes</dt><dd>{data.notes.length.toLocaleString('en-US')}</dd></div>
          <div><dt>Space used</dt><dd>{mode === 'memory' ? 'Nothing is stored' : `${showSize(used)} of about ${showSize(storageLimit)}`}</dd></div>
          <div><dt>Last export</dt><dd>{lastExportAt ? showDate(lastExportAt) : 'Never'}</dd></div>
        </dl>
        {almostFull && <p className="data-warning">Storage is almost full. Export a backup, then delete tasks or notes you no longer need.</p>}
      </div>
    </section>
    <section className="section data-section" aria-labelledby="data-file">
      <div className="data-intro">
        <h2 id="data-file">Backup file</h2>
        <p>A readable file with all projects, tasks and notes in this browser. It is not encrypted.{hasOnline && ' Online projects are not included.'}</p>
      </div>
      <div className="data-card">
        {readOnly ? <div className="data-actions"><button className="outline-btn" onClick={downloadRaw}><Download size={15}/>Download raw data</button></div> : <div className="data-actions">
          <button className="primary-btn" onClick={() => onToast(`Exported ${exportBackup()}`)}><Download size={15}/>Export backup</button>
          <button className="outline-btn" onClick={onImport}><Upload size={15}/>Import a backup</button>
          {canUndo && <button className="outline-btn" onClick={() => void undo()}><Undo2 size={15}/>Undo import</button>}
        </div>}
        {canUndo && <p>You can undo it until you change something or close this page.</p>}
      </div>
    </section>
    <section className="section data-section" aria-labelledby="data-online">
      <div className="data-intro">
        <h2 id="data-online">Online</h2>
        <p>Have the same tasks on all your devices, with daily backups in your account. Only your devices can read it, not the people who run this server. Your encryption key also opens your shared projects.</p>
      </div>
      <OnlineSection key={onlineDeletions} newKey={newKey} syncSetup={syncSetup} onConfirm={onConfirm} onToast={onToast} onError={onError}/>
    </section>
    <section className={`section data-section agents-section ${showAgents ? 'is-highlighted' : ''}`} aria-labelledby="data-agents">
      <div className="data-intro">
        <h2 id="data-agents" ref={agentsTitle} tabIndex={-1}>Agents</h2>
        <p>Let an AI agent such as Claude Code, Codex or Grok Build read and change the projects you choose and your notes, for as long as SoloBoard is open in this browser. It connects over the MCP protocol.</p>
      </div>
      <AgentsSection setup={agentSetup} onConfirm={onConfirm}/>
    </section>
    <DeleteSection onConfirm={onConfirm} onOnlineDeleted={() => setOnlineDeletions(count => count + 1)} onToast={onToast} onError={onError}/>
  </section>;
}
