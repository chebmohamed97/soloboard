import { CloudOff, Columns3, Eye, FolderSearch, Kanban, List, Users } from 'lucide-react';
import { signIn, signInLabel, useAuth } from '../account/auth';
import Board from '../projects/Board';
import OlderTasks from '../projects/OlderTasks';
import { asShown, firstOpen, splitPile } from '../domain/columns';
import { OnlineNotice } from './HomePage';
import type { View } from './router';
import { CardsSkeleton } from '../ui/Skeleton';
import { workspaceId } from '../store';
import { byOrder } from '../store/edits';
import LockedProject from '../sharing/LockedProject';
import { QuickAdd, TaskRow } from '../tasks/tasks';
import type { Project, Task } from '../domain/types';
import type { TaskActions } from '../tasks/useTaskActions';

type Props = { project: Project; tasks: Task[]; view: View; readOnly: boolean; unavailable: boolean; actions: TaskActions; onView: (view: View) => void; onOpen: (task: Task) => void; onMembers: () => void; onEditColumns: () => void; isLinkIncomplete: boolean; onEnterKey: () => void };

export default function ProjectPage({ project, tasks, view, readOnly, unavailable, actions, onView, onOpen, onMembers, onEditColumns, isLinkIncomplete, onEnterKey }: Props) {
  const list = tasks.filter(t => t.projectId === project.id).sort(byOrder);
  const online = project.location === 'online';
  return <section className="page">
    <header className="page-head">
      <div><h1>{project.name}</h1>{!project.owned && <p>Shared by {project.ownerName}{project.viewOnly && <> <span className="view-only"><Eye size={13}/>View only</span></>}</p>}</div>
      {!unavailable && <div className="page-actions">
        {project.id !== workspaceId && (online || !readOnly) && <button className="outline-btn" onClick={onMembers}><Users size={15}/>{project.owned && !project.locked ? 'Share' : 'Members'}{project.memberCount > 0 && <span className="count">{project.memberCount + 1}</span>}</button>}
        {project.owned && !readOnly && <button className="outline-btn" onClick={onEditColumns}><Columns3 size={15}/>Edit columns</button>}
        {!project.locked && <div className="view-switch" role="group" aria-label="View"><button aria-pressed={view === 'board'} onClick={() => onView('board')}><Kanban size={15}/>Board</button><button aria-pressed={view === 'list'} onClick={() => onView('list')}><List size={15}/>List</button></div>}
      </div>}
    </header>
    {unavailable ? <><OnlineNotice/><div className="empty"><div className="empty-icon"><CloudOff size={24}/></div><h2>This project is online</h2><p>It opens again as soon as SoloBoard can connect.</p></div></>
      : project.locked ? <LockedProject key={project.id} project={project} isIncomplete={isLinkIncomplete} onEnterKey={onEnterKey}/>
      : view === 'board' ? <Board key={project.id} project={project} tasks={list} readOnly={readOnly} actions={actions} onOpen={onOpen}/> : project.columns.map(col => {
      const colTasks = asShown(project, col.id, list.filter(t => t.status === col.id)), isFirst = col === firstOpen(project);
      const { top, older } = splitPile(project, col.id, colTasks);
      const rows = (tasks: Task[]) => tasks.map(t => <TaskRow key={t.id} task={t} project={project} showStatus={false} busy={actions.toggling.includes(t.id)} readOnly={readOnly} onOpen={() => onOpen(t)} onToggle={() => void actions.toggleDone(t)}/>);
      if (!colTasks.length && !isFirst) return null;
      return <div className={`section color-${col.color}`} key={col.id}><div className="section-head"><h2><i className="status-dot"/>{col.name}</h2><span className="count">{colTasks.length}</span></div>{colTasks.length > 0 && <ul className="task-rows">{rows(top)}{older.length > 0 && <OlderTasks key={project.id} count={older.length} asRow>{rows(older)}</OlderTasks>}</ul>}{isFirst && !readOnly && <QuickAdd key={project.id} label={`Add task to ${col.name}`} onAdd={title => actions.quickAdd(project.id, col.id, title)}/>}</div>;
    })}
  </section>;
}

// For an address of a project that is not in this browser: it is still loading, or needs a sign-in.
export function MissingProject({ loading }: { loading: boolean }) {
  const auth = useAuth();
  return <section className="page">
    {loading ? <CardsSkeleton label="Loading your project"/> : <><OnlineNotice/><div className="empty"><div className="empty-icon"><FolderSearch size={24}/></div><h1>This project is not in this browser</h1><p>{auth.status === 'signed-out' ? 'If it is an online project, sign in to open it.' : 'If it is an online project, it opens once SoloBoard can connect.'}</p>
      {auth.status === 'signed-out' && <button className="primary-btn" onClick={() => void signIn()}>{signInLabel}</button>}</div></>}
  </section>;
}
