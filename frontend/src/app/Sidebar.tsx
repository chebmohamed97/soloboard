import { memo, useState } from 'react';
import { ChevronRight, CloudOff, Download, HardDrive, Heart, House, Inbox, Info, Layers3, Lock, MoreHorizontal, NotebookPen, Plus, TriangleAlert, Users, X } from 'lucide-react';
import { useAuth } from '../account/auth';
import AgentRow from '../agents/AgentRow';
import { useNow } from '../ui/useNow';
import { ProjectListSkeleton } from '../ui/Skeleton';
import { finishedIn } from '../domain/columns';
import { useDevice } from '../store/device';
import { isInstalled } from './install';
import { saveStatus, useConnected } from './status';
import StatusMark from './StatusMark';
import { supportUrl } from './support';
import { useSyncStatus } from '../sync/syncSession';
import { isAlmostFull } from '../store/local';
import { useLocal, workspaceId } from '../store';
import { isShared } from '../tasks/tasks';
import type { Project, Task } from '../domain/types';
import { showMenu, useDismiss } from '../ui/useDismiss';

type Props = {
  page: string;
  projects: Project[];
  tasks: Task[];
  // The online projects are still to come.
  loading: boolean;
  open: boolean;
  onClose: () => void;
  onNavigate: (page: string) => void;
  isReadOnly: (project?: Project) => boolean;
  isUnavailable: (project?: Project) => boolean;
  onNewProject: () => void;
  onRename: (project: Project) => void;
  onDelete: (project: Project) => void;
  onMembers: (project: Project) => void;
  onLeave: (project: Project) => void;
  onConnectAgent: () => void;
  onAgentSettings: () => void;
};

export default memo(function Sidebar({ page, projects, tasks, loading, open, onClose, onNavigate, isReadOnly, isUnavailable, onNewProject, onRename, onDelete, onMembers, onLeave, onConnectAgent, onAgentSettings }: Props) {
  const [menu, setMenu] = useState<string | null>(null);
  useDismiss(menu !== null, () => setMenu(null));
  const state = useLocal(), auth = useAuth();
  const sync = useSyncStatus();
  const status = saveStatus({ ...state, online: useConnected(), sync, setUpKey: useDevice().setUpKey, now: Math.max(useNow(), Date.now()) });
  const StatusIcon = status.tone === 'problem' ? TriangleAlert : HardDrive;
  const account = auth.status === 'signed-in' ? auth.name : 'Sync and data';
  const workspace = projects.find(p => p.id === workspaceId);
  const userProjects = projects.filter(p => p.id !== workspaceId);
  const finished = finishedIn(projects);
  const openCount = (projectId?: string) => tasks.filter(t => (!projectId || t.projectId === projectId) && !finished(t)).length;
  const act = (run: () => void) => () => { setMenu(null); run(); };
  return <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
    <div className="brand"><img className="brand-mark" src="/soloboard-mark.svg" alt=""/><div className="brand-text"><span className="brand-wordmark"><b>Solo</b>Board</span><a className="cheblab-app" href="https://cheblab.dev"><b>ChebLab</b> App</a></div><button className="icon-btn sidebar-close" aria-label="Close navigation" onClick={onClose}><X size={18}/></button></div>
    <nav className="primary-nav" aria-label="Main">
      <button className="nav-item" aria-current={page === 'home' ? 'page' : undefined} onClick={() => onNavigate('home')}><House size={17}/><span>Home</span></button>
      <button className="nav-item" aria-current={page === 'my-tasks' ? 'page' : undefined} onClick={() => onNavigate('my-tasks')}><Layers3 size={17}/><span>My tasks</span><span className="nav-count">{openCount()}</span></button>
      {workspace && <button className="nav-item" title="Tasks without a project" aria-current={page === workspaceId ? 'page' : undefined} onClick={() => onNavigate(workspaceId)}><Inbox size={17}/><span>{workspace.name}</span><span className="nav-count">{openCount(workspaceId)}</span></button>}
      <button className="nav-item" aria-current={page === 'notes' ? 'page' : undefined} onClick={() => onNavigate('notes')}><NotebookPen size={17}/><span>Notes</span></button>
    </nav>
    <div className="sidebar-label"><span>Projects</span><button className="icon-btn" aria-label="Add project" title="Add project" disabled={state.mode === 'newer'} onClick={onNewProject}><Plus size={16}/></button></div>
    <div className="project-list">
      {!loading && userProjects.length === 0 && <p className="project-list-empty">No projects yet</p>}
      {userProjects.map(p => {
        const unavailable = isUnavailable(p);
        const hasMenu = p.location === 'online' ? !unavailable : !isReadOnly(p);
        return <div className={`project-row ${hasMenu ? 'has-menu' : ''} ${unavailable ? 'is-unavailable' : ''}`} key={p.id}>
          <button className="nav-item" aria-current={page === p.id ? 'page' : undefined} onClick={() => onNavigate(p.id)}><i className="project-dot" style={{ background: p.color }}/><span>{p.name}</span>{isShared(p) && <Users className="shared-icon" size={13} aria-label="Shared"/>}{unavailable ? <CloudOff className="nav-count" size={14} aria-label="Unavailable"/> : p.locked ? <Lock className="nav-count" size={14} aria-label="Locked"/> : <span className="nav-count">{openCount(p.id)}</span>}</button>
          {hasMenu && <button className="icon-btn menu-btn" aria-label={`Options for ${p.name}`} aria-expanded={menu === p.id} onClick={() => setMenu(menu === p.id ? null : p.id)}><MoreHorizontal size={16}/></button>}
          {hasMenu && menu === p.id && <div className="pop-menu" ref={showMenu}>
            <button onClick={act(() => onMembers(p))}>{p.owned && !p.locked ? 'Share' : 'Members'}</button>
            {p.owned ? <>{!isReadOnly(p) && <button onClick={act(() => onRename(p))}>Rename</button>}<button className="danger-text" onClick={act(() => onDelete(p))}>Delete project</button></> : <button className="danger-text" onClick={act(() => onLeave(p))}>Leave project</button>}
          </div>}
        </div>;
      })}
      {loading && <ProjectListSkeleton/>}
    </div>
    <AgentRow onConnect={onConnectAgent} onSettings={onAgentSettings}/>
    {isAlmostFull(state) && <button className="storage-hint" onClick={() => onNavigate('data')}><TriangleAlert size={15}/><span>Storage is almost full</span></button>}
    <button className={`status-row ${status.tone === 'problem' ? 'is-problem' : ''}`} aria-current={page === 'data' ? 'page' : undefined} title={status.signal && status.text} onClick={() => onNavigate('data')}>
      {status.signal ? <><StatusMark signal={status.signal}/><span className="status-copy"><b>{account}</b><span className="sr-only status-text">{status.text}</span></span></>
        : <><StatusIcon size={17}/><span className="status-copy"><b className="status-text">{status.text}</b><small>{sync.paused?.reason === 'signed-out' ? 'Signed out, sync is paused' : account}</small></span></>}
      <ChevronRight className="status-open" size={15}/>
    </button>
    {!isInstalled() && <button className="nav-item" aria-current={page === 'install' ? 'page' : undefined} onClick={() => onNavigate('install')}><Download size={17}/><span>Install the app</span></button>}
    <button className="nav-item" aria-current={page === 'about' ? 'page' : undefined} onClick={() => onNavigate('about')}><Info size={17}/><span>About SoloBoard</span></button>
    {supportUrl && <a className="nav-item" href={supportUrl} target="_blank" rel="noopener noreferrer"><Heart size={17}/><span>Support SoloBoard</span></a>}
    <p className="sr-only" role="status">{status.announce}</p>
  </aside>;
});
