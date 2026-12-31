import { Check, ChevronRight, CloudOff, Inbox, Lock, Plus, Users } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { retrySignIn, useAuth } from '../account/auth';
import { doneColumn, finishedIn, isFinished } from '../domain/columns';
import { daysUntil, isoDay } from '../domain/dates';
import ProjectMark from '../projects/ProjectMark';
import { CardsSkeleton } from '../ui/Skeleton';
import { useClock } from '../ui/useNow';
import { useLocal, useOnline, workspaceId } from '../store';
import { load } from '../store/online';
import { byOrder } from '../store/edits';
import { isShared, TaskRow } from '../tasks/tasks';
import type { Project, Task } from '../domain/types';
import type { TaskActions } from '../tasks/useTaskActions';
import FirstVisit from './FirstVisit';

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

export default memo(function HomePage({ projects, tasks, actions, isReadOnly, isUnavailable, onOpen, onNavigate, onNewTask, onNewProject, onSample, onImport, onSync, loading }: Props & { onSync: () => void; onSample: () => Promise<void>; loading: boolean; onNewTask: () => void; onNewProject: () => void; onImport: () => void }) {
  const auth = useAuth(), { mode, data } = useLocal();
  const hello = useClock(greeting);
  useClock(isoDay);
  const allOpen = openTasksByProject(projects, tasks).flatMap(group => group.tasks);
  const overdue = allOpen.filter(t => t.due && daysUntil(t.due) < 0).length;
  const dueToday = allOpen.filter(t => t.due && daysUntil(t.due) === 0).length;
  // What to look at first: anything late or due within a week.
  const upNext = allOpen.filter(t => t.due && daysUntil(t.due) <= 7).sort((a, b) => a.due!.localeCompare(b.due!));
  const daySummary = [overdue && `${overdue} overdue`, dueToday && `${dueToday} due today`].filter(Boolean).join(' and ');
  const userProjects = projects.filter(p => p.id !== workspaceId);
  const workspace = projects.find(p => p.id === workspaceId);
  const canEdit = mode !== 'newer';
  const isFirstVisit = !loading && !data.sync && canEdit && !tasks.length && !userProjects.length;
  const row = (t: Task): ReactNode => { const project = projects.find(p => p.id === t.projectId)!; return <TaskRow key={t.id} task={t} project={project} showProject busy={actions.toggling.includes(t.id)} readOnly={isReadOnly(project)} onOpen={onOpen} onToggle={actions.toggleDone}/>; };
  if (isFirstVisit) return <section className="page page-narrow"><OnlineNotice/><FirstVisit onNewTask={onNewTask} onSample={onSample} onImport={onImport} onSync={onSync}/></section>;
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>{hello}{auth.firstName && `, ${auth.firstName}`}</h1><p>{daySummary ? `You have ${daySummary}.` : 'Nothing is due today.'}</p></div></header>
    <OnlineNotice/>
    {upNext.length > 0 && <div className="section"><div className="section-head"><h2>Up next</h2><button className="text-btn" onClick={() => onNavigate('my-tasks')}>All open tasks<ChevronRight size={14}/></button></div><ul className="task-rows">{upNext.slice(0, 6).map(row)}</ul></div>}
    {loading ? <CardsSkeleton label="Loading your tasks"/> : <>{workspace && <WorkspaceRow workspace={workspace} tasks={tasks} onOpen={() => onNavigate(workspaceId)}/>}{(userProjects.length > 0 || canEdit) && <div className="section"><div className="section-head"><h2>Projects</h2></div><div className="overview-grid">{userProjects.map(p => <ProjectCard key={p.id} project={p} tasks={tasks.filter(t => t.projectId === p.id)} unavailable={isUnavailable(p)} onOpen={() => onNavigate(p.id)}/>)}{canEdit && <button className="overview-card new-project-card" onClick={onNewProject}><Plus size={20}/>New project</button>}</div></div>}</>}
  </section>;
});

export const MyTasksPage = memo(function MyTasksPage({ projects, tasks, actions, isReadOnly, onOpen, onNavigate }: Props) {
  const groups = openTasksByProject(projects, tasks);
  return <section className="page page-narrow">
    <header className="page-head"><div><h1>My tasks</h1><p>Everything still open, across your projects.</p></div></header>
    <OnlineNotice/>
    {groups.length === 0 ? <div className="empty"><div className="empty-icon"><Check size={24}/></div><h2>All caught up</h2><p>You have no open tasks.</p></div> : groups.map(({ project: p, tasks: list }) => <div className="section" key={p.id}><div className="section-head"><h2><button className="section-link" onClick={() => onNavigate(p.id)}><ProjectMark project={p}/>{p.name}<ChevronRight size={14}/></button></h2><span className="count">{list.length}</span></div><ul className="task-rows">{list.map(t => <TaskRow key={t.id} task={t} project={p} busy={actions.toggling.includes(t.id)} readOnly={isReadOnly(p)} onOpen={onOpen} onToggle={actions.toggleDone}/>)}</ul></div>)}
  </section>;
});
