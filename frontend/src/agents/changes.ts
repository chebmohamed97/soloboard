import { asShown, columnInProject, firstOpen, isFinished } from '../domain/columns';
import type { Board, StoredProject, StoredTask, Subtask } from '../domain/types';
import { columnOf, createTask, deleteTasks, moveToProject, newId, placeTask, restore, setStatus, updateSubtasks, updateTask, type Edit, type NewTask } from '../store/edits';
import { isCalendarDay, limits } from '../store/schema';
import { Refusal, refuse } from './arguments';
import type { Permission } from './permissions';
import { chosen, columnIn, detail, findTask, need, needReadable, noColumn, noProject, noTask, summary, taskHere, type AnyTask, type ToolSources } from './places';
import { save, saveHere, textOf, tooMany } from './saving';

// The tools that change tasks. Permissions and versions are checked on the
// latest data: inside the write for this browser, and right before each request
// for the server, which checks the versions again.

// Less than `patience` in connection.ts, so that the agent learns how far it came.
const longest = 15_000;

const dayOf = (due: string, name: string) => !due || isCalendarDay(due) ? due : refuse(`${name} has to be a day, as YYYY-MM-DD.`);
const newSubtask = (title: string, name: string): Subtask => ({ id: newId(), title: textOf(title, name), done: false });
const statusIn = (project: StoredProject, column: string) => (columnIn(project, column) ?? noColumn([project])).id;

const showChanged = (project: StoredProject, task: AnyTask) => refuse(`This task was changed since the version you gave, so nothing was saved. It is now: ${JSON.stringify(detail(project, task))}`);
const checkVersion = (project: StoredProject, task: AnyTask, version: number) => { if (task.version !== version) showChanged(project, task); };
const showLatest = (sources: ToolSources, id: string) => async () => { const { project, task } = await findTask(sources, id); return showChanged(project, task); };
const latestHere = (sources: ToolSources, id: string) => { const { project, task } = taskHere(sources, sources.local().data, id) ?? refuse(noTask); return detail(project, task); };

type CreateInput = { project: string; tasks: { title: string; description?: string; due?: string; column?: string; subtasks?: string[] }[] };
async function createTasks(sources: ToolSources, { project: id, tasks }: CreateInput) {
  const read = (project: StoredProject) => tasks.map((t, i): NewTask => ({
    projectId: id, title: textOf(t.title, `tasks[${i}].title`), description: t.description ?? '', due: dayOf(t.due ?? '', `tasks[${i}].due`),
    status: t.column === undefined ? firstOpen(project).id : statusIn(project, t.column), subtasks: (t.subtasks ?? []).map((title, s) => newSubtask(title, `tasks[${i}].subtasks[${s}]`)),
  }));
  const { places: [{ project, online }] } = await chosen(sources, id);
  need(sources, project, ['create_tasks']);

  if (!online) {
    const ids = await saveHere(sources, (data, now) => {
      const current = data.projects.find(p => p.id === id) ?? refuse(noProject);
      need(sources, current, ['create_tasks']);
      if (data.tasks.filter(t => t.projectId === id).length + tasks.length > limits.tasksPerProject) refuse(`${tooMany} Nothing was changed.`);
      let board = data;
      const created = read(current).map(input => { const edit = createTask(board, now, input); board = edit.board; return edit.result.id; });
      return { board, result: new Set(created) };
    });
    return { tasks: sources.local().data.tasks.filter(t => ids.has(t.id)).map(t => summary(project, t)) };
  }

  const inputs = read(project), created: StoredTask[] = [], end = Date.now() + longest;
  for (const input of inputs) {
    try {
      if (Date.now() > end) refuse('There was no time for the others.');
      need(sources, project, ['create_tasks']);
      created.push(await save(sources, () => sources.shared.createTask(input)));
    } catch (error) {
      if (!(error instanceof Refusal) || !created.length) throw error;
      return { tasks: created.map(t => summary(project, t)), not_created: inputs.slice(created.length).map(t => t.title), note: `This stopped halfway. ${error.message}` };
    }
  }
  return { tasks: created.map(t => summary(project, t)) };
}

type UpdateInput = { task: string; version?: number; title?: string; description?: string; due?: string; column?: string; position?: number };
async function changeTask(sources: ToolSources, { task: id, version, title, description, due, column, position }: UpdateInput) {
  const isEdit = title !== undefined || description !== undefined || due !== undefined, isMove = column !== undefined || position !== undefined;
  if (!isEdit && !isMove) refuse('Say what to change: title, description, due, column or position.');
  if (isEdit && version === undefined) refuse('version is missing. It is needed to change the title, description or due date. get_task shows it.');
  if (title !== undefined) textOf(title, 'title');
  if (due !== undefined) dayOf(due, 'due');
  const wanted: Permission[] = [...(isEdit ? ['edit_tasks' as const] : []), ...(isMove ? ['move_tasks' as const] : [])];
  // Returns the column the task has to be in.
  const check = (project: StoredProject, task: AnyTask) => {
    need(sources, project, wanted);
    if (isEdit) { needReadable(task); checkVersion(project, task, version!); }
    return column === undefined ? task.status : statusIn(project, column);
  };
  const edited = (task: StoredTask, status: string) => ({ id, title: title?.trim() ?? task.title, description: description ?? task.description, due: due ?? task.due, status, version: task.version });
  // Positions count from the top of the board.
  const inOrder = (tasks: StoredTask[], project: StoredProject, status: string) => {
    const ids = asShown(project, status, columnOf(tasks, project.id, status).map(t => t.id).filter(other => other !== id));
    ids.splice(position! - 1, 0, id);
    return asShown(project, status, ids);
  };

  const found = await findTask(sources, id);
  if (!found.online) {
    await saveHere(sources, (data, now) => {
      const { project, task } = taskHere(sources, data, id) ?? refuse(noTask);
      const status = check(project, task);
      const { board } = isEdit ? updateTask(data, now, edited(task, task.status)) : { board: data };
      const moved = position !== undefined ? placeTask(board, now, id, status, inOrder(board.tasks, project, status)) : setStatus(board, now, id, status);
      return { board: moved.board, result: undefined };
    });
    return latestHere(sources, id);
  }

  const { project, task, tasks } = found, status = check(project, task);
  let current: AnyTask = task;
  if (isEdit) current = await save(sources, () => sources.shared.updateTask({ ...edited(task, status), projectId: project.id, subtasks: task.subtasks }), showLatest(sources, id));
  else if (position === undefined && status !== task.status) current = await save(sources, () => sources.shared.moveTask(task, status));
  if (position === undefined) return detail(project, current);
  try {
    need(sources, project, wanted);
    const all = await save(sources, () => sources.shared.placeTask(task, status, inOrder(tasks, project, status)));
    return detail(project, all.find(t => t.id === id) ?? current);
  } catch (error) {
    if (!(error instanceof Refusal) || current === task) throw error;
    return { ...detail(project, current), note: `The task was saved, but not put into this position. ${error.message}` };
  }
}

type MoveInput = { task: string; project: string; column?: string };
async function moveTask(sources: ToolSources, { task: id, project: to, column }: MoveInput) {
  // Returns the column of the other project. What belongs to a project leaves it, so it takes the permission in both.
  const check = (from: StoredProject, target: StoredProject, task: AnyTask) => {
    need(sources, from, ['move_tasks']);
    need(sources, target, ['move_tasks']);
    if (from.id === target.id) refuse('The task is in this project already. update_task moves it to another column.');
    if (task.damaged) refuse('The content of this task is damaged, so it cannot be moved to another project.');
    return column === undefined ? columnInProject(from, target, task.status) : statusIn(target, column);
  };
  const found = await findTask(sources, id);
  const { places: [target] } = await chosen(sources, to);
  const status = check(found.project, target.project, found.task);
  if (found.online || target.online) {
    return detail(target.project, await save(sources, () => sources.shared.moveToProject({ id, projectId: found.project.id }, to, status)));
  }
  await saveHere(sources, (data, now) => {
    const { project, task } = taskHere(sources, data, id) ?? refuse(noTask);
    const current = data.projects.find(p => p.id === to) ?? refuse(noProject);
    const next = check(project, current, task);
    if (data.tasks.filter(t => t.projectId === to).length >= limits.tasksPerProject) refuse(`${tooMany} Nothing was changed.`);
    return { board: moveToProject(data, now, id, to, next).board, result: undefined };
  });
  return latestHere(sources, id);
}

type SubtasksInput = { task: string; version: number; add?: string[]; rename?: { id: string; title: string }[]; tick?: string[]; untick?: string[]; remove?: string[] };
async function changeSubtasks(sources: ToolSources, { task: id, version, add = [], rename = [], tick = [], untick = [], remove = [] }: SubtasksInput) {
  const isChange = add.length + rename.length + tick.length + untick.length > 0;
  if (!isChange && !remove.length) refuse('Say what to change: add, rename, tick, untick or remove.');
  const wanted: Permission[] = [...(isChange ? ['change_subtasks' as const] : []), ...(remove.length ? ['delete_tasks' as const] : [])];
  const added = add.map((title, i) => newSubtask(title, `add[${i}]`));
  const names = new Map(rename.map(({ id: subtask, title }, i) => [subtask, textOf(title, `rename[${i}].title`)]));
  const ticked = new Set(tick), unticked = new Set(untick), removed = new Set(remove);
  if (tick.some(s => unticked.has(s)) || [...tick, ...untick, ...names.keys()].some(s => removed.has(s))) refuse('The same sub-task is given for changes that contradict each other.');
  const next = (project: StoredProject, task: AnyTask) => {
    need(sources, project, wanted);
    needReadable(task);
    checkVersion(project, task, version);
    const known = new Set(task.subtasks.map(s => s.id));
    const unknown = [...names.keys(), ...tick, ...untick, ...remove].find(s => !known.has(s));
    if (unknown !== undefined) refuse(`This task has no sub-task with this id: ${unknown}`);
    const list = [...task.subtasks.filter(s => !removed.has(s.id)).map(s => ({ ...s, title: names.get(s.id) ?? s.title, done: ticked.has(s.id) || s.done && !unticked.has(s.id) })), ...added];
    return list.length > limits.subtasks ? refuse(`A task can have up to ${limits.subtasks} sub-tasks. Nothing was changed.`) : list;
  };

  const { project, task, online } = await findTask(sources, id);
  if (online) {
    const list = next(project, task);
    return detail(project, await save(sources, () => sources.shared.updateTask({ id, projectId: project.id, title: task.title, description: task.description, due: task.due, subtasks: list, version }), showLatest(sources, id)));
  }
  await saveHere(sources, (data, now) => {
    const current = taskHere(sources, data, id) ?? refuse(noTask);
    return updateSubtasks(data, now, id, next(current.project, current.task), version);
  });
  return latestHere(sources, id);
}

const names = (tasks: StoredTask[]) => ({ deleted: tasks.map(({ id, title }) => ({ id, title })) });
async function deleteHere(sources: ToolSources, apply: (data: Board) => Edit<Board>) {
  const removed = await saveHere(sources, apply);
  if (removed.tasks.length) sources.deleted(removed.tasks.map(t => t.id), async () => { await sources.change(board => restore(board, removed), true); });
  return names(removed.tasks);
}

async function deleteTask(sources: ToolSources, { task: id, version }: { task: string; version: number }) {
  const check = (project: StoredProject, task: StoredTask) => { need(sources, project, ['delete_tasks']); checkVersion(project, task, version); };
  const { project, task, online } = await findTask(sources, id);
  if (!online) return deleteHere(sources, data => {
    const current = taskHere(sources, data, id) ?? refuse(noTask);
    check(current.project, current.task);
    return deleteTasks(data, t => t.id === id);
  });
  check(project, task);
  sources.deleted([id], await save(sources, () => sources.shared.deleteTask(id)));
  return names([task]);
}

async function deleteFinishedTasks(sources: ToolSources, { project: id }: { project: string }) {
  const { places: [{ project, online }] } = await chosen(sources, id);
  need(sources, project, ['delete_tasks']);
  if (!online) return deleteHere(sources, data => {
    const current = data.projects.find(p => p.id === id) ?? refuse(noProject);
    need(sources, current, ['delete_tasks']);
    return deleteTasks(data, t => t.projectId === id && isFinished(current, t.status));
  });
  const { tasks, undo } = await save(sources, () => sources.shared.deleteFinishedTasks(id));
  if (tasks.length) sources.deleted(tasks.map(t => t.id), undo);
  return names(tasks);
}

export const changingTools = { create_tasks: createTasks, update_task: changeTask, move_task: moveTask, update_subtasks: changeSubtasks, delete_task: deleteTask, delete_finished_tasks: deleteFinishedTasks };
