import { Check, ChevronRight, CloudOff, FileUp, FolderPlus, Inbox, Info, Lock, LogIn, Plus, RefreshCw, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { retrySignIn, signIn, useAuth } from '../account/auth';
import { doneColumn, finishedIn, isFinished } from '../domain/columns';
import { daysUntil } from '../domain/dates';
import ProjectMark from '../projects/ProjectMark';
import { CardsSkeleton } from '../ui/Skeleton';
import { useLocal, useOnline, workspaceId } from '../store';
import { load } from '../store/online';
import { byOrder } from '../store/edits';
import { isShared, TaskRow } from '../tasks/tasks';
import type { Project, Task } from '../domain/types';
import type { TaskActions } from '../tasks/useTaskActions';

const greeting = () => { const hour = new Date().getHours(); return hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; };
// In the order of each board.
function openTasksByProject(projects: Project[], tasks: Task[]) {
  const finished = finishedIn(projects);
  return projects.map(project => {
    const position = new Map(project.columns.map((column, index) => [column.id, index]));
    const list = tasks.filter(t => t.projectId === project.id && !finished(t));
    return { project, tasks: list.sort((a, b) => position.get(a.status)! - position.get(b.status)! || byOrder(a, b)) };
  }).filter(group => group.tasks.length);
}

type Props = {
  projects: Project[];
  tasks: Task[];
  actions: TaskActions;
  isReadOnly: (project?: Project) => boolean;
  isUnavailable: (project?: Project) => boolean;
  onOpen: (task: Task) => void;
  onNavigate: (page: string) => void;
};

export function OnlineNotice() {
  const auth = useAuth(), online = useOnline();
  if (auth.status !== 'unavailable' && online.status !== 'failed') return null;
  return <div className="hint-card" role="status"><CloudOff size={18}/><p>Your online projects are unavailable right now. The tasks in this browser are not affected.</p><button className="text-btn" onClick={() => void (auth.status === 'unavailable' ? retrySignIn() : load())}>Try again</button></div>;
}

function Welcome({ onAbout, onNewTask, onNewProject, onImport, onSync }: { onAbout: () => void; onSync: () => void; onNewTask: () => void; onNewProject: () => void; onImport: () => void }) {
  const auth = useAuth(), { mode } = useLocal();
  return <section className="welcome" aria-labelledby="welcome-title">
    <h2 id="welcome-title">Welcome to SoloBoard</h2>
    <p>{mode === 'memory' ? 'No account needed.' : 'Your tasks are saved in this browser. No account needed.'}</p>
    <div className="welcome-actions">
      <button className="primary-btn" onClick={onNewTask}><Plus size={18}/>Create your first task</button>
      <button className="outline-btn" onClick={onNewProject}><FolderPlus size={18}/>Create your first project</button>
    </div>
    <div className="welcome-more">
      <button className="text-btn" onClick={onImport}><FileUp size={16}/>Import a backup</button>
      {auth.status === 'signed-out' && <button className="text-btn" onClick={() => void signIn()}><LogIn size={16}/>Sign in to get my tasks</button>}
      {auth.status === 'signed-in' && mode === 'stored' && <button className="text-btn" onClick={onSync}><RefreshCw size={16}/>Turn on sync</button>}
      <button className="text-btn" onClick={onAbout}><Info size={16}/>About SoloBoard</button>
    </div>
    {auth.problem && <p className="field-error" role="alert">{auth.problem}</p>}
  </section>;
}

function ProjectCard({ project: p, tasks, unavailable, onOpen }: { project: Project; tasks: Task[]; unavailable: boolean; onOpen: () => void }) {
  const done = tasks.filter(t => isFinished(p, t.status)).length;
  const open = tasks.length - done;
  const note = unavailable ? 'Unavailable right now' : p.locked ? 'Locked in this browser' : !p.owned ? `Shared by ${p.ownerName}` : open ? `${open} open` : tasks.length ? 'All done' : 'No tasks yet';
  return <button className={`overview-card ${unavailable ? 'is-unavailable' : ''}`} onClick={onOpen}>
    <span className="overview-card-title"><ProjectMark project={p}/><span>{p.name}</span>{p.locked ? <Lock size={14} aria-label="Locked"/> : isShared(p) && <Users size={14} aria-label="Shared"/>}</span>
    <span className="overview-note">{note}</span>
    {doneColumn(p) && !p.locked && <span className="overview-progress"><span className="progress-track"><i style={{ width: `${tasks.length ? done / tasks.length * 100 : 0}%` }}/></span>{done}/{tasks.length} done</span>}
  </button>;
}

function WorkspaceRow({ workspace, tasks, onOpen }: { workspace: Project; tasks: Task[]; onOpen: () => void }) {
  const open = tasks.filter(t => t.projectId === workspace.id && !isFinished(workspace, t.status)).length;
  return <button className="workspace-row" onClick={onOpen}>
    <Inbox size={18}/><span className="workspace-row-copy"><b>{workspace.name}</b><small>Tasks without a project</small></span><span className="workspace-row-count">{open ? `${open} open` : 'Nothing open'}</span><ChevronRight size={16}/>
  </button>;
}

export default function HomePage({ projects, tasks, actions, isReadOnly, isUnavailable, onOpen, onNavigate, onNewTask, onNewProject, onImport, onSync, loading }: Props & { onSync: () => void; loading: boolean; onNewTask: () => void; onNewProject: () => void; onImport: () => void }) {
  const auth = useAuth(), { mode, data } = useLocal();
  const allOpen = openTasksByProject(projects, tasks).flatMap(group => group.tasks);
  const overdue = allOpen.filter(t => t.due && daysUntil(t.due) < 0).length;
  const dueToday = allOpen.filter(t => t.due && daysUntil(t.due) === 0).length;
  // What to look at first: anything late or due within a week.
  const upNext = allOpen.filter(t => t.due && daysUntil(t.due) <= 7).sort((a, b) => a.due!.localeCompare(b.due!));
  const daySummary = [overdue && `${overdue} overdue`, dueToday && `${dueToday} due today`].filter(Boolean).join(' and ');
  const userProjects = projects.filter(p => p.id !== workspaceId);
  const workspace = projects.find(p => p.id === workspaceId);
  const canEdit = mode !== 'newer';
  const showWelcome = !loading && !data.sync && canEdit && !tasks.length && !userProjects.length;
  const row = (t: Task): ReactNode => { const project = projects.find(p => p.id === t.projectId)!; return <TaskRow key={t.id} task={t} project={project} showProject busy={actions.toggling.includes(t.id)} readOnly={isReadOnly(project)} onOpen={() => onOpen(t)} onToggle={() => void actions.toggleDone(t)}/>; };
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>{greeting()}{auth.firstName && `, ${auth.firstName}`}</h1><p>{daySummary ? `You have ${daySummary}.` : 'Nothing is due today.'}</p></div></header>
    <OnlineNotice/>
    {showWelcome && <Welcome onNewTask={onNewTask} onNewProject={onNewProject} onImport={onImport} onSync={onSync} onAbout={() => onNavigate('about')}/>}
    {upNext.length > 0 && <div className="section"><div className="section-head"><h2>Up next</h2><button className="text-btn" onClick={() => onNavigate('my-tasks')}>All open tasks<ChevronRight size={14}/></button></div><ul className="task-rows">{upNext.slice(0, 6).map(row)}</ul></div>}
    {loading ? <CardsSkeleton label="Loading your tasks"/> : <>{workspace && <WorkspaceRow workspace={workspace} tasks={tasks} onOpen={() => onNavigate(workspaceId)}/>}{(userProjects.length > 0 || canEdit && !showWelcome) && <div className="section"><div className="section-head"><h2>Projects</h2></div><div className="overview-grid">{userProjects.map(p => <ProjectCard key={p.id} project={p} tasks={tasks.filter(t => t.projectId === p.id)} unavailable={isUnavailable(p)} onOpen={() => onNavigate(p.id)}/>)}{canEdit && <button className="overview-card new-project-card" onClick={onNewProject}><Plus size={20}/>New project</button>}</div></div>}</>}
  </section>;
}

export function MyTasksPage({ projects, tasks, actions, isReadOnly, onOpen, onNavigate }: Props) {
  const groups = openTasksByProject(projects, tasks);
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>My tasks</h1><p>Everything still open, across your projects.</p></div></header>
    <OnlineNotice/>
    {groups.length === 0 ? <div className="empty"><div className="empty-icon"><Check size={24}/></div><h2>All caught up</h2><p>You have no open tasks.</p></div> : groups.map(({ project: p, tasks: list }) => <div className="section" key={p.id}><div className="section-head"><h2><button className="section-link" onClick={() => onNavigate(p.id)}><ProjectMark project={p}/>{p.name}<ChevronRight size={14}/></button></h2><span className="count">{list.length}</span></div><ul className="task-rows">{list.map(t => <TaskRow key={t.id} task={t} project={p} busy={actions.toggling.includes(t.id)} readOnly={isReadOnly(p)} onOpen={() => onOpen(t)} onToggle={() => void actions.toggleDone(t)}/>)}</ul></div>)}
  </section>;
}
