import { columnById, isFinished, nameKey } from '../domain/columns';
import type { Board, Project, StoredProject, StoredTask, Task } from '../domain/types';
import type { ColumnsEdit, NewTask } from '../store/edits';
import type { Role } from '../store/remote';
import type { LocalState, LocalStore } from '../store/local';
import type { TaskContent } from '../store/schema';
import { refuse } from './arguments';
import { allowedIn, forViewers, nameOf, type AppPermission, type Permission } from './permissions';
import type { Problem } from './problems';
import type { AgentAccess } from './secret';

// The projects that agents may use, wherever they are, and what may be done in them.

export type Undo = () => Promise<void>;
type OnlineTask = Pick<Task, 'id' | 'projectId'>;
export type ToolSources = {
  access: () => AgentAccess | undefined;
  local: () => Pick<LocalState, 'mode' | 'used'> & { data: Board };
  // Changes the projects in this browser.
  change: LocalStore['change'];
  // Whether somebody is signed in and connected.
  isOnline: () => boolean;
  // The projects on the server.
  shared: {
    listProjects: () => Promise<Project[]>;
    listTasks: (projectId: string) => Promise<Task[]>;
    createTask: (task: NewTask) => Promise<Task>;
    // The whole content is saved at once. Without a status, the task stays in its column.
    updateTask: (edit: TaskContent & { id: string; projectId: string; status?: string; version: number }) => Promise<Task>;
    moveTask: (task: OnlineTask, status: string) => Promise<Task>;
    // ids is the whole column in its new order. Returns all tasks of the project.
    placeTask: (task: OnlineTask, status: string, ids: string[]) => Promise<Task[]>;
    // To or from a project on the server.
    moveToProject: (task: OnlineTask, projectId: string, status: string) => Promise<Task>;
    deleteTask: (id: string) => Promise<Undo>;
    deleteFinishedTasks: (projectId: string) => Promise<{ tasks: Task[]; undo: Undo }>;
    renameProject: (project: Project, name: string) => Promise<Project>;
    updateColumns: (project: Project, edit: ColumnsEdit) => Promise<Project>;
    deleteProject: (id: string) => Promise<Undo>;
    leaveProject: (id: string) => Promise<void>;
    listMembers: (id: string) => Promise<{ userId: string; name: string; owner: boolean; you: boolean; role: Role }[]>;
    removeMember: (id: string, userId: string) => Promise<void>;
  };
  // Moves projects from the server back to this browser. Refuses with the reason if that is not possible.
  move: {
    ready: () => Promise<void>;
    stop: (id: string, tasks: Task[]) => Promise<void>;
  };
  // Lets agents use a project they have added.
  choose: (id: string, online: boolean) => void;
  // What went wrong with a request to the server.
  problemOf: (error: unknown) => Problem;
  // Tells the person which tasks were deleted, or which project with its tasks.
  deleted: (taskIds: string[], undo: Undo, project?: { id: string; name: string }) => void;
  noteDeleted: (id: string, undo: Undo) => void;
};

export const noProject = 'None of the projects chosen for you has this id. list_projects shows them.';
export const noTask = 'None of the projects chosen for you has a task with this id. list_tasks shows them.';
export const unreachable = 'Shared projects cannot be reached at the moment. The person has to be online and signed in to SoloBoard.';

export const locked = 'This project is locked in this browser. The person has to open it in SoloBoard, which shows how to unlock it.';
const someLocked = 'Projects that are locked in this browser were left out. The person has to open them in SoloBoard, which shows how to unlock them.';

export type AnyTask = StoredTask & { createdBy?: string; damaged?: boolean };
export type Place = { project: StoredProject; online: false; owned: true } | { project: Project; online: true; owned: boolean };
export const isViewOnly = (project: StoredProject | Project) => 'viewOnly' in project && !!project.viewOnly;
export const isLocked = (place: Place) => place.online && !!place.project.locked;

export const accessOf = (sources: ToolSources) => sources.access() ?? refuse('Agents are not connected to this browser.');

export function here(sources: ToolSources) {
  const { mode, data } = sources.local();
  if (mode === 'newer' || mode === 'unreadable') refuse('SoloBoard cannot read what is stored in this browser. The person has to open SoloBoard and decide what to do.');
  return data;
}

// The chosen projects as they are now. Those on the server are loaded for each
// call, because a hidden tab does not refresh them.
export async function chosen(sources: ToolSources, only?: string) {
  const { projects: ids } = accessOf(sources), data = here(sources);
  const wanted = ids.filter(({ id }) => only === undefined || id === only);
  const isWanted = new Set(wanted.map(({ id }) => id));
  const places: Place[] = data.projects.filter(p => isWanted.has(p.id)).map(project => ({ project, online: false, owned: true }));
  const elsewhere = new Set(wanted.filter(({ id, online }) => online && !places.some(p => p.project.id === id)).map(({ id }) => id));
  let missing = false;
  if (elsewhere.size) {
    if (!sources.isOnline()) missing = true;
    else try { places.push(...(await sources.shared.listProjects()).filter(p => elsewhere.has(p.id)).map(project => ({ project, online: true as const, owned: project.owned }))); } catch { missing = true; }
  }
  if (only !== undefined && !places.length) refuse(missing ? unreachable : noProject);
  if (only !== undefined && places.some(isLocked)) refuse(locked);
  return { places, missing, tasks: data.tasks };
}

export async function withTasks(sources: ToolSources, only?: string) {
  const { places, missing, tasks } = await chosen(sources, only), open = places.filter(place => !isLocked(place));
  let isMissing = missing;
  const found = await Promise.all(open.map(async (place): Promise<Place & { tasks: AnyTask[] } | null> => {
    if (!place.online) return { ...place, tasks: tasks.filter(t => t.projectId === place.project.id) };
    try { return { ...place, tasks: await sources.shared.listTasks(place.project.id) }; }
    catch (error) { if (sources.problemOf(error) !== 'gone') isMissing = true; return null; }
  }));
  const boards = found.filter(board => board !== null);
  if (only !== undefined && !boards.length) refuse(isMissing ? unreachable : noProject);
  return { boards, notes: [...(isMissing ? [unreachable] : []), ...(open.length < places.length ? [someLocked] : [])] };
}

// A task in this browser, if its project is chosen.
export function taskHere(sources: ToolSources, { projects, tasks }: Board, id: string) {
  const task = tasks.find(t => t.id === id);
  const project = task && accessOf(sources).projects.some(p => p.id === task.projectId) && projects.find(p => p.id === task.projectId);
  return project ? { project, task } : undefined;
}

export async function findTask(sources: ToolSources, id: string): Promise<Place & { task: AnyTask; tasks: AnyTask[] }> {
  const data = here(sources), local = taskHere(sources, data, id);
  if (local) return { ...local, online: false, owned: true, tasks: data.tasks };
  const { boards, notes } = await withTasks(sources);
  for (const board of boards) {
    const task = board.tasks.find(t => t.id === id);
    if (task) return { ...board, task };
  }
  return refuse([noTask, ...notes].join(' '));
}

// Checked again right before every change, because the person can have changed it since the call came.
export function need(sources: ToolSources, project: StoredProject, wanted: Permission[]) {
  const access = accessOf(sources), place = access.projects.find(p => p.id === project.id) ?? refuse(noProject);
  refuseWithout(wanted.filter(p => !allowedIn(access, place).includes(p)), ` in “${project.name}”`);
  if (isViewOnly(project) && !wanted.every(p => forViewers.includes(p))) refuse('The person can only view this project, so its tasks cannot be changed. Its owner decides who can edit it. Nothing was changed.');
}
export function needInApp(sources: ToolSources, wanted: AppPermission[]) {
  const { app } = accessOf(sources);
  refuseWithout(wanted.filter(p => !app.includes(p)));
}
function refuseWithout(permissions: (Permission | AppPermission)[], where = '') {
  const missing = permissions.map(nameOf);
  if (missing.length) refuse(`You are not allowed to do this${where}. ${missing.length === 1 ? 'The missing permission is' : 'The missing permissions are'}: ${missing.join(', ')}. The person can change that in SoloBoard under Data → Agents. Nothing was changed.`);
}

export const columnIn = ({ columns }: StoredProject, nameOrId: string) => columns.find(c => c.id === nameOrId) ?? columns.find(c => nameKey(c.name) === nameKey(nameOrId));
export const noColumn = (projects: StoredProject[]) => refuse(`There is no column with this name or id. These exist: ${[...new Set(projects.flatMap(p => p.columns.map(c => c.name)))].join(', ')}`);

// A damaged task can be moved and deleted, but what it says is lost.
export const needReadable = (task: AnyTask) => { if (task.damaged) refuse('The content of this task is damaged, so it cannot be changed. It can be moved or deleted.'); };

export const summary = (project: StoredProject, task: AnyTask) => ({
  id: task.id, title: task.title, project: project.name, project_id: project.id, column: columnById(project, task.status)?.name ?? task.status,
  ...(task.due ? { due: task.due } : {}), finished: isFinished(project, task.status), version: task.version, ...(task.damaged ? { damaged: true } : {}),
});
export const detail = (project: StoredProject, task: AnyTask) => ({
  ...summary(project, task), description: task.description, subtasks: task.subtasks.map(({ id, title, done }) => ({ id, title, done })),
  created_at: task.createdAt, updated_at: task.updatedAt, ...(task.createdBy ? { created_by: task.createdBy } : {}),
});
