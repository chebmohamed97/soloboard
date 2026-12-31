import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Heart, Lightbulb, Menu, Plus, X } from 'lucide-react';
import { useAgentAccess } from '../agents/access';
import { watchAgents } from '../agents/agents';
import { useAgentSetup } from '../agents/useAgentSetup';
import AboutPage from './AboutPage';
import PrivacyPage from './PrivacyPage';
import DataPage from './DataPage';
import InstallPage from './InstallPage';
import HomePage, { MyTasksPage } from './HomePage';
import { isEmpty, useImporter } from '../backup/ImportDialog';
import KeyLinkPrompt from '../encryption/KeyLinkPrompt';
import { useNewKey } from '../encryption/useNewKey';
import { useAuth } from '../account/auth';
import { setPendingInvite } from '../sharing/invite';
import CreateKeyNotice from '../sharing/CreateKeyNotice';
import InvitePrompt from '../sharing/InvitePrompt';
import WrongAccount from '../sharing/WrongAccount';
import { ConfirmDialog, isDialogOpen, type Confirmation } from '../ui/Modal';
import ColumnsDialog from '../projects/ColumnsDialog';
import ProjectDialog from '../projects/ProjectDialog';
import { addSample } from '../projects/sample';
import ProjectPage, { MissingProject } from './ProjectPage';
import Recovery from '../backup/Recovery';
import { useRoute, type View } from './router';
import SearchBox from './SearchBox';
import ShareDialog from '../sharing/ShareDialog';
import Sidebar from './Sidebar';
import { supportUrl } from './support';
import SyncNotices from '../sync/SyncNotices';
import { useSyncSetup } from '../sync/SyncSetup';
import BackupReminder from '../backup/BackupReminder';
import StorageNotice, { explain, isStorageFailure } from '../backup/StorageNotice';
import { firstOpen } from '../domain/columns';
import { deleteProject, keepStorage, leaveProject, local, useBoard, useLocal, useOnline, workspaceId, type Deletion } from '../store';
import { refresh, reload, snapshot as onlineSnapshot } from '../store/online';
import { movedTo } from '../sharing/shareLocal';
import { isShared } from '../tasks/tasks';
import { useStable } from '../ui/useStable';
import { initialTheme, saveTheme, switchTheme } from './theme';
import type { Project } from '../domain/types';
import { useOnlineProjects } from '../projects/useOnlineProjects';
import { useTaskActions, type Report } from '../tasks/useTaskActions';
import { useSharing } from '../sharing/useSharing';
import { useTaskEditor } from '../tasks/useTaskEditor';
import { useNoteEditor } from '../notes/useNoteEditor';
import NotesPage from './NotesPage';

const pageTitles: Record<string, string> = { home: '', 'my-tasks': 'My tasks', notes: 'Notes', data: 'Your data', install: 'Install SoloBoard', about: 'About', privacy: 'Privacy' };

export default function App() {
  const board = useBoard();
  const { projects, tasks } = board;
  const stored = useLocal(), { mode } = stored, online = useOnline();
  const [{ page, view }, navigate] = useRoute();
  const [theme, setTheme] = useState(initialTheme);
  const [mobileNav, setMobileNav] = useState(false);
  const [toast, setToast] = useState<{ label: string; restore?: () => void } | null>(null);
  const [error, setError] = useState<{ message: string; retry?: () => void } | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [projectDialog, setProjectDialog] = useState<Project | 'new' | null>(null);
  const [columnsOf, setColumnsOf] = useState('');
  const [shareProject, setShareProject] = useState('');
  // The project whose invite link was opened last, if the link had no readable key.
  const [incompleteLink, setIncompleteLink] = useState('');
  const [wrongAccount, setWrongAccount] = useState(false);
  const { status: signedIn } = useAuth();

  const report: Report = {
    clear: () => setError(null),
    // StorageNotice already says that this browser could not store something.
    error: (cause, message, retry) => { if (!isStorageFailure(cause)) setError({ message: explain(cause, message), retry }); },
    toast: (label, restore) => setToast({ label, restore }),
  };
  const showToast = (label: string) => report.toast(label);
  const [showAgents, setShowAgents] = useState<object | null>(null);
  // `then` is done as well once the page is shown, which an open note can delay or prevent.
  const goTo = (next: string, then?: () => void) => { setMobileNav(false); setShowAgents(null); notes.leave(() => { navigate({ page: next }); then?.(); }); };
  const goToAgents = () => goTo('data', () => setShowAgents({}));
  const loadingOnline = useOnlineProjects({
    onJoined: joined => {
      goTo(joined.id);
      if (joined.locked) setIncompleteLink(joined.id); else showToast(`You joined “${joined.name}”`);
    },
    onOpen: known => goTo(known.id), onWrongAccount: () => setWrongAccount(true),
    onProblem: (message, retry) => setError({ message, retry: retry && (() => { setError(null); retry(); }) }),
  });

  // Online projects can only be used while there is a connection to the server.
  const isUnavailable = useCallback((p?: Project) => p?.location === 'online' && online.status !== 'ready', [online.status]);
  const isReadOnly = useCallback((p?: Project) => !!p && (p.location === 'online' ? isUnavailable(p) || !!p.locked || !!p.viewOnly : mode === 'newer'), [isUnavailable, mode]);
  const moveTargets = useMemo(() => projects.filter(p => p.id !== workspaceId && !isReadOnly(p)), [projects, isReadOnly]);
  const usableTasks = useMemo(() => {
    if (online.status === 'ready') return tasks;
    const unavailable = new Set(projects.filter(p => p.location === 'online').map(p => p.id));
    return tasks.filter(t => !unavailable.has(t.projectId));
  }, [projects, tasks, online.status]);

  const undo = (deletion: Deletion) => () => void deletion.undo().catch(cause => report.error(cause, 'Undo failed. The deletion window may have expired.'));
  const askToDeleteFinished = (count: number, keep?: string) => setConfirmation({
    title: `Delete ${count === 1 ? 'the finished task' : `${count} finished tasks`}?`, body: 'This removes the tasks marked as done from this browser. You can undo this for five seconds.', action: 'Delete finished tasks',
    onConfirm: () => void local.deleteFinishedTasks(keep).then(
      deletion => report.toast(`${deletion.count} finished ${deletion.count === 1 ? 'task' : 'tasks'} deleted`, undo(deletion)),
      cause => report.error(cause, 'The finished tasks could not be deleted. Try again.')),
  });
  const editor = useTaskEditor({ board, isReadOnly, report, onConfirm: setConfirmation, onDeleteFinished: askToDeleteFinished });
  const notes = useNoteEditor({ page, report, onConfirm: setConfirmation, onDeleteFinished: askToDeleteFinished });
  const actions = useTaskActions(projects, tasks, report, setConfirmation);
  const importer = useImporter(showToast);
  const syncSetup = useSyncSetup({
    onToast: showToast,
    onProblem: (message, retry) => setError({ message, retry: retry && (() => { setError(null); retry(); }) }),
  });

  const newKey = useNewKey({
    onToast: showToast,
    onProblem: (message, retry) => setError({ message, retry: () => { setError(null); retry(); } }),
  });

  const agentSetup = useAgentSetup(showToast), agents = useAgentAccess();

  const sharing = useSharing({
    projects, tasks, page, editing: editor.projectId,
    onOpen: id => navigate({ page: id }, true), onInvite: setShareProject,
    onToast: showToast, onProblem: message => setError({ message }), onDeleteFinished: askToDeleteFinished,
  });
  const share = (p: Project) => { if (p.location === 'online') setShareProject(p.id); else sharing.askToShare(p); };

  // The project being removed here, which needs no message that it is gone.
  const removing = useRef('');
  const removeProject = async (p: Project, remove: () => Promise<void>, failed: string) => {
    report.clear();
    removing.current = p.id;
    try {
      await remove();
      setShareProject('');
    } catch (cause) {
      removing.current = '';
      setShareProject('');
      report.error(cause, failed, () => void removeProject(p, remove, failed));
    }
  };
  // Without dependencies, because `report` is new on every render.
  useEffect(() => watchAgents({
    onDeleted: (count, undoAll, project) => {
      if (project) removing.current = project.id;
      report.toast(project ? `“${project.name}” deleted by your agent` : count === 1 ? 'Task deleted by your agent' : `${count} tasks deleted by your agent`, undo({ undo: undoAll }));
    },
    onNoteDeleted: (id, undoIt) => {
      notes.expectRemoval(id);
      report.toast('Note deleted by your agent', undo({ undo: undoIt }));
    },
  }));
  const askToDelete = (p: Project) => setConfirmation({
    title: `Delete “${p.name}”?`, body: isShared(p) ? 'The project and its tasks will be deleted for everyone it is shared with.' : 'The project and all its tasks will be deleted.', action: 'Delete project',
    onConfirm: () => void removeProject(p, async () => { const deletion = await deleteProject(p.id); report.toast(`“${p.name}” deleted`, undo(deletion)); }, 'Project could not be deleted. Try again.'),
  });
  const askToLeave = (p: Project) => setConfirmation({
    title: `Leave “${p.name}”?`, body: 'You will need a new invite to come back.', action: 'Leave project',
    onConfirm: () => void removeProject(p, async () => { await leaveProject(p.id); showToast(`You left “${p.name}”`); }, 'Could not leave the project. Try again.'),
  });

  const project = projects.find(p => p.id === page), columnsProject = projects.find(p => p.id === columnsOf);
  const isProjectPage = !(page in pageTitles);
  // Leaves the page of a project that was deleted or is no longer shared.
  const seen = useRef(new Map<string, Project>());
  const looking = useRef('');
  const latest = useRef(page);
  latest.current = page;
  useEffect(() => {
    projects.forEach(p => seen.current.set(p.id, p));
    if (!isProjectPage || project || loadingOnline || sharing.isMoving(page) || !(online.status === 'ready' || seen.current.has(page))) return;
    const leave = () => {
      navigate({ page: 'home' }, true);
      if (removing.current !== page) showToast('That project is no longer available to you');
    };
    const was = seen.current.get(page);
    if (was?.location !== 'local' || removing.current === page || online.status !== 'ready') { leave(); return; }
    // Another tab or synced device may have moved it online.
    if (looking.current === page) return;
    looking.current = page;
    void reload().catch(() => undefined).then(() => {
      looking.current = '';
      if (latest.current !== page || local.snapshot().data.projects.some(p => p.id === page)) return;
      const moved = movedTo(was, onlineSnapshot().projects);
      if (!moved) { leave(); return; }
      navigate({ page: moved.id }, true);
      showToast(`“${moved.name}” is online now`);
    });
  });
  const pageTitle = pageTitles[page] ?? project?.name;
  useEffect(() => { document.title = pageTitle ? `${pageTitle} · SoloBoard` : 'SoloBoard'; }, [pageTitle]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 5000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => { if (!showAgents) return; const timer = setTimeout(() => setShowAgents(null), 2000); return () => clearTimeout(timer); }, [showAgents]);

  const newTaskProject = project && !isReadOnly(project) ? project.id : workspaceId;
  const canAdd = mode !== 'unreadable' && !(mode === 'newer' && newTaskProject === workspaceId);
  const addTo = canAdd ? projects.find(p => p.id === newTaskProject) : undefined;
  const addFromSearch = async (title: string) => {
    if (!addTo) return false;
    report.clear();
    try {
      await actions.quickAdd(addTo.id, firstOpen(addTo).id, title);
      report.toast(`Added to “${addTo.name}”`);
      return true;
    } catch (cause) { report.error(cause, 'The task could not be added. Try again.'); return false; }
  };
  const openSample = async () => {
    report.clear();
    try {
      const sample = await local.change(addSample);
      keepStorage();
      goTo(sample.id);
    } catch (cause) { report.error(cause, 'The sample project could not be added. Try again.'); }
  };
  // For the parts of the page that stay as they are while a task is being typed.
  const on = useStable({
    navigate: (next: string) => goTo(next), closeNav: () => setMobileNav(false), view: (next: View) => navigate({ view: next }, true),
    openTask: editor.openEdit, newWorkspaceTask: () => editor.openNew(workspaceId), addFromSearch,
    openNote: notes.openNote, newNote: notes.openNew,
    newProject: () => setProjectDialog('new'), renameProject: (p: Project) => setProjectDialog(p), editColumns: (p: Project) => setColumnsOf(p.id), askToDelete, askToLeave, share, openSample,
    connectAgent: agentSetup.choose, goToAgents, startSync: () => syncSetup.start(), enterKey: () => newKey.start('', 'sharing'), chooseImport: importer.choose,
  });
  // N opens a new task on every page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'n' || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (!canAdd || isDialogOpen() || (event.target as Element).closest?.('input, textarea, select, [contenteditable]')) return;
      event.preventDefault();
      setMobileNav(false);
      editor.openNew(newTaskProject);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });
  const otherTheme = theme === 'light' ? 'dark' : 'light';
  const lightLabel = theme === 'light' ? 'Turn off light' : 'Turn on light';

  const toastElement = toast && <div className="toast" role="status"><span><Check size={15}/>{toast.label}</span>{toast.restore && <button onClick={() => { toast.restore?.(); setToast(null); }}>Undo</button>}<button className="toast-close" aria-label="Dismiss" onClick={() => setToast(null)}><X size={15}/></button></div>;
  // An open task or note stays on screen, so that what was typed in it can be copied.
  if (mode === 'unreadable') return <><Recovery onDone={showToast}/>{editor.element}{notes.element}{confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(null)}/>}{toastElement}</>;

  const shared = projects.find(p => p.id === shareProject && p.location === 'online');
  const lists = { projects, tasks: usableTasks, actions, isReadOnly, isUnavailable, onOpen: on.openTask, onNavigate: on.navigate };
  return <div className="app-shell">
    {mobileNav && <button className="scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)}/>}
    <Sidebar page={page} projects={projects} tasks={usableTasks} loading={loadingOnline} open={mobileNav} onClose={on.closeNav} onNavigate={on.navigate} isReadOnly={isReadOnly} isUnavailable={isUnavailable}
      onNewProject={on.newProject} onRename={on.renameProject} onDelete={on.askToDelete} onMembers={on.share} onLeave={on.askToLeave}
      onConnectAgent={on.connectAgent} onAgentSettings={on.goToAgents}/>
    <main className="main-area">
      <header className="topbar">
        <button className="icon-btn mobile-menu" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={19}/></button>
        <SearchBox projects={projects} tasks={usableTasks} notes={stored.data.notes} addTo={addTo} onAdd={on.addFromSearch} onOpen={on.openTask} onOpenNote={on.openNote} onOpenProject={on.navigate}/>
        <button className="light-btn" type="button" aria-label={lightLabel} title={lightLabel} onClick={event => { saveTheme(otherTheme); switchTheme(otherTheme, event.currentTarget, () => setTheme(otherTheme)); }}><Lightbulb size={18}/><span>{lightLabel}</span></button>
        {supportUrl && <a className="icon-btn heart-btn" href={supportUrl} target="_blank" rel="noopener noreferrer" aria-label="Support SoloBoard" title="Support SoloBoard"><Heart size={18}/></a>}
        <button className="primary-btn new-task-btn" aria-label="New task" aria-keyshortcuts="N" disabled={!canAdd} onClick={() => editor.openNew(newTaskProject)}><Plus size={16}/><span>New task</span><kbd>N</kbd></button>
      </header>
      <StorageNotice onDeleteFinished={askToDeleteFinished}/>
      <SyncNotices onSetUpKey={syncSetup.start} onEnterKey={newKey.start} onError={message => setError({ message })}/>
      <CreateKeyNotice onCreate={() => newKey.start('', 'sharing')}/>
      <BackupReminder syncBusy={syncSetup.busy} onSync={syncSetup.start} onToast={showToast}/>
      {sharing.notice}
      {error && <div className="error-banner" role="alert"><span>{error.message}</span>{error.retry && <button onClick={error.retry}>Retry</button>}<button aria-label="Dismiss" onClick={() => setError(null)}><X size={15}/></button></div>}
      {notes.inPage}
      {/* Stays as it was behind an expanded note. */}
      <div style={{ display: notes.expanded ? 'none' : 'contents' }}>{page === 'home' ? <HomePage {...lists} loading={syncSetup.busy && isEmpty(stored.data)} onSync={on.startSync} onNewTask={on.newWorkspaceTask} onNewProject={on.newProject} onSample={on.openSample} onImport={on.chooseImport}/>
        : page === 'my-tasks' ? <MyTasksPage {...lists}/>
        : page === 'notes' ? <NotesPage notes={stored.data.notes} forAgents={!!agents && !agents.off && agents.app.includes('work_on_notes')} canAdd={mode !== 'newer'} onOpen={on.openNote} onNew={on.newNote}/>
        : page === 'data' ? <DataPage syncSetup={syncSetup} newKey={newKey} agentSetup={agentSetup} showAgents={showAgents} onImport={importer.choose} onConfirm={setConfirmation} onToast={showToast} onError={message => setError({ message })}/>
        : page === 'install' ? <InstallPage syncSetup={syncSetup}/>
        : page === 'about' ? <AboutPage onNavigate={next => goTo(next)}/>
        : page === 'privacy' ? <PrivacyPage/>
        : project ? <ProjectPage project={project} moveTargets={moveTargets} tasks={tasks} view={view} readOnly={isReadOnly(project)} unavailable={isUnavailable(project)} actions={actions} onView={on.view} onOpen={on.openTask} onMembers={on.share} onEditColumns={on.editColumns} isLinkIncomplete={incompleteLink === project.id} onEnterKey={on.enterKey}/>
        : <MissingProject loading={loadingOnline}/>}</div>
    </main>
    {notes.element}
    {editor.element}
    {columnsProject?.owned && !isReadOnly(columnsProject) && <ColumnsDialog key={columnsProject.id} project={columnsProject} tasks={tasks.filter(t => t.projectId === columnsProject.id)} onClose={() => setColumnsOf('')} onDeleteFinished={askToDeleteFinished}/>}
    {projectDialog && <ProjectDialog project={projectDialog === 'new' ? undefined : projectDialog} onClose={() => setProjectDialog(null)} onCreated={created => goTo(created.id)} onDeleteFinished={askToDeleteFinished}/>}
    {shared && <ShareDialog key={shared.id} project={shared} onClose={() => setShareProject('')} onLeave={() => askToLeave(shared)} onStopSharing={() => { setShareProject(''); sharing.askToStop(shared); }} onChanged={() => void refresh()}/>}
    {importer.element}
    {syncSetup.element}
    {newKey.element}
    {agentSetup.element}
    {sharing.element}
    <InvitePrompt/>
    {wrongAccount && signedIn === 'signed-in' && <WrongAccount onDismiss={() => { setPendingInvite(null); setWrongAccount(false); }} onSwitch={() => setWrongAccount(false)}/>}
    <KeyLinkPrompt onAccepted={syncSetup.begin} onToast={showToast} onProblem={(message, retry) => setError({ message, retry: retry && (() => { setError(null); retry(); }) })}/>
    {confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(null)}/>}
    {toastElement}
  </div>;
}
