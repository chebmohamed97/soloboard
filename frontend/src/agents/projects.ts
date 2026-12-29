import { columnById, columnsKey, columnsProblem, doneColumn, nameKey, nextColor, shownIn, withShown } from '../domain/columns';
import type { Column, StoredProject, StoredTask } from '../domain/types';
import { createProject, deleteProject, newId, renameProject, restore, updateColumns } from '../store/edits';
import { shortHash } from '../store/hash';
import { limits, workspaceId } from '../store/schema';
import { refuse } from './arguments';
import { allowedIn, forViewers, type Permission } from './permissions';
import { accessOf, chosen, columnIn, isLocked, isViewOnly, locked, need, needInApp, noProject, type Place, type ToolSources } from './places';
import { save, saveHere, textOf } from './saving';

// The tools for projects. As in changes.ts, permissions are checked on the
// latest data, and the server checks again who owns a project.

const columnsVersion = ({ columns }: StoredProject) => shortHash(columnsKey(columns));

export function describe(sources: ToolSources, place: Place) {
  const { project, online, owned } = place, access = accessOf(sources);
  const allowed = ['read', ...access.projects.filter(p => p.id === project.id).flatMap(p => allowedIn(access, p)).filter(p => !isViewOnly(project) || forViewers.includes(p))];
  const role = !online || owned ? 'owner' : isViewOnly(project) ? 'viewer' : 'editor';
  if (isLocked(place)) return { id: project.id, locked: true, shared: online, owned, role, allowed, note: locked };
  return {
    id: project.id, name: project.name, columns: project.columns.map(({ id, name }) => ({ id, name })), columns_version: columnsVersion(project),
    done_column: doneColumn(project)?.id ?? null, shared: online, owned, role, allowed,
  };
}

const isWorkspace = (id: string) => id === workspaceId;
const notTheWorkspace = (id: string, what: string) => { if (isWorkspace(id)) refuse(`This holds the tasks without a project. It cannot be ${what}.`); };
const onlyOwner = ({ online, owned }: Place) => { if (online && !owned) refuse('Only the owner of this project can do this. It belongs to somebody else.'); };
const nameOf = (name: string) => textOf(name, 'name');

async function find(sources: ToolSources, id: string, permission: Permission) {
  const { places: [place] } = await chosen(sources, id);
  need(sources, place.project, [permission]);
  return place;
}

// Everything that is wrong with a list is said before anything is written.
const checked = (columns: Column[]) => { const problem = columnsProblem(columns); return problem ? refuse(`${problem} Nothing was changed.`) : columns; };

type CreateInput = { name: string; columns?: { name: string; done?: boolean }[] };
async function create(sources: ToolSources, { name, columns: wanted }: CreateInput) {
  const title = nameOf(name);
  const columns = wanted && checked(wanted.reduce<Column[]>((list, c) => [...list, { id: newId(), name: c.name.trim(), color: nextColor(list), done: c.done ?? false }], []));
  const project = await saveHere(sources, (data, now) => {
    needInApp(sources, ['add_projects']);
    if (data.projects.length >= limits.projects) refuse(`There can be up to ${limits.projects} projects. Nothing was changed.`);
    return createProject(data, now, title, columns);
  });
  sources.choose(project.id, false);
  return describe(sources, { project, online: false, owned: true });
}

type ColumnInput = { id?: string; name: string; done?: boolean };
type UpdateInput = { project: string; name?: string; columns?: ColumnInput[]; columns_version?: string; move_tasks?: { from: string; to: string }[] };

// The new list of columns, and where the tasks of removed ones go.
function readColumns(place: Place, tasks: StoredTask[], { columns: wanted = [], columns_version: version, move_tasks: given = [] }: UpdateInput) {
  const { project } = place;
  if (version !== columnsVersion(project)) refuse(`The columns were changed since the version you gave, so nothing was saved. They are now: ${JSON.stringify({ columns: project.columns.map(({ id, name, done }) => ({ id, name, done })), columns_version: columnsVersion(project) })}`);
  const kept = new Set<string>();
  const keep = (column: Column) => { if (kept.has(column.id)) refuse(`The column “${column.name}” is given twice. Nothing was changed.`); kept.add(column.id); return column; };
  const known = wanted.map(({ id }) => id === undefined ? undefined : keep(columnById(project, id) ?? refuse(`This project has no column with this id: ${id}`)));
  const columns: Column[] = [];
  wanted.forEach(({ name, done }, i) => {
    let old = known[i];
    if (!old) {
      const same = project.columns.find(c => !kept.has(c.id) && nameKey(c.name) === nameKey(name));
      old = same && keep(same);
    }
    columns.push({ id: old?.id ?? newId(), name: name.trim(), color: old?.color ?? nextColor([...project.columns, ...columns]), done: done ?? old?.done ?? false });
  });
  checked(columns);
  const moves: Record<string, string> = {};
  for (const { from, to } of given) {
    const source = columnIn(project, from) ?? refuse(`move_tasks: this project has no column “${from}”. Nothing was changed.`);
    if (kept.has(source.id)) refuse(`move_tasks: the column “${source.name}” is not removed. To move single tasks, use update_task. Nothing was changed.`);
    moves[source.id] = (columnIn({ ...project, columns }, to) ?? refuse(`move_tasks: there is no column “${to}” in the new list. Nothing was changed.`)).id;
  }
  for (const column of project.columns) {
    const count = kept.has(column.id) || Object.hasOwn(moves, column.id) ? 0 : tasks.filter(t => t.projectId === project.id && t.status === column.id).length;
    if (count) refuse(`The column “${column.name}” has ${count} ${count === 1 ? 'task' : 'tasks'}. Say in move_tasks which column ${count === 1 ? 'it goes' : 'they go'} to. Nothing was changed.`);
  }
  return { id: project.id, before: project.columns, columns: withShown(columns, shownIn(project)), moves };
}

async function update(sources: ToolSources, input: UpdateInput) {
  const { project: id, name, columns, columns_version: version, move_tasks: moves } = input;
  if ((name === undefined) === (columns === undefined)) refuse('Give either name or columns, not both. They are saved one at a time.');
  if (columns && version === undefined) refuse('columns_version is missing. It is needed to change the columns. list_projects shows it.');
  if (!columns && (version !== undefined || moves)) refuse('columns_version and move_tasks are only for changing the columns.');
  const place = await find(sources, id, 'change_project');
  onlyOwner(place);
  const title = name === undefined ? '' : nameOf(name);
  if (!columns) notTheWorkspace(id, 'renamed');

  if (!place.online) {
    const project = await saveHere(sources, (data, now) => {
      const current = data.projects.find(p => p.id === id) ?? refuse(noProject);
      need(sources, current, ['change_project']);
      return columns ? updateColumns(data, now, readColumns({ ...place, project: current }, data.tasks, input)) : renameProject(data, now, id, title);
    });
    return describe(sources, { ...place, project });
  }
  if (!columns) return describe(sources, { ...place, project: await save(sources, () => sources.shared.renameProject(place.project, title)) });
  const edit = readColumns(place, await save(sources, () => sources.shared.listTasks(id)), input);
  need(sources, place.project, ['change_project']);
  return describe(sources, { ...place, project: await save(sources, () => sources.shared.updateColumns(place.project, edit)) });
}

async function remove(sources: ToolSources, { project: id }: { project: string }) {
  const place = await find(sources, id, 'delete_project'), { project: { name } } = place;
  notTheWorkspace(id, 'deleted');
  if (place.online && !place.owned) refuse('This project belongs to somebody else, so it cannot be deleted. leave_project leaves it.');
  if (place.online) sources.deleted([], await save(sources, () => sources.shared.deleteProject(id)), { id, name });
  else {
    const removed = await saveHere(sources, data => {
      need(sources, data.projects.find(p => p.id === id) ?? refuse(noProject), ['delete_project']);
      return deleteProject(data, id);
    });
    sources.deleted(removed.tasks.map(t => t.id), async () => { await sources.change(board => restore(board, removed), true); }, { id, name: removed.projects[0].name });
  }
  return { deleted: { id, name } };
}

async function leave(sources: ToolSources, { project: id }: { project: string }) {
  const { project: { name }, online, owned } = await find(sources, id, 'delete_project');
  if (!online || owned) refuse('This project belongs to the person, so it cannot be left. delete_project deletes it.');
  await save(sources, () => sources.shared.leaveProject(id));
  return { left: { id, name } };
}

type Member = Awaited<ReturnType<ToolSources['shared']['listMembers']>>[number];
// Without email addresses. The other members did not agree to pass them on.
const listed = (members: Member[]) => ({ members: members.map(({ userId, name, owner, you, role }) => ({ id: userId, name, owner, role: owner ? 'owner' : role, is_the_person: you })) });

async function listMembers(sources: ToolSources, { project: id }: { project: string }) {
  const { places: [{ online }] } = await chosen(sources, id);
  return listed(online && !isWorkspace(id) ? await save(sources, () => sources.shared.listMembers(id)) : []);
}

// A shared project of the person, whose members they can change.
async function findShared(sources: ToolSources, id: string) {
  const place = await find(sources, id, 'share_project');
  notTheWorkspace(id, 'shared');
  if (!place.online) refuse('This project is not shared. The person can share it in SoloBoard.');
  onlyOwner(place);
  return place;
}

async function removeMember(sources: ToolSources, { project: id, member: userId }: { project: string; member: string }) {
  const { project } = await findShared(sources, id);
  const members = await save(sources, () => sources.shared.listMembers(id));
  const member = members.find(m => m.userId === userId) ?? refuse('This project has no member with this id. list_members shows them.');
  if (member.owner) refuse('The owner cannot be removed.');
  need(sources, project, ['share_project']);
  await save(sources, () => sources.shared.removeMember(id, userId));
  return listed(members.filter(m => m !== member));
}

async function stopSharing(sources: ToolSources, { project: id }: { project: string }) {
  const { project } = await findShared(sources, id);
  const tasks = await save(sources, () => sources.shared.listTasks(id));
  await sources.move.ready();
  need(sources, project, ['share_project']);
  await sources.move.stop(id, tasks);
  const { places: [place] } = await chosen(sources, id);
  return describe(sources, place);
}

export const readingProjectTools = { list_members: listMembers };
export const changingProjectTools = {
  create_project: create, update_project: update, delete_project: remove, leave_project: leave, remove_member: removeMember,
  stop_sharing: stopSharing,
};
