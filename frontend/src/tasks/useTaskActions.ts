import { useRef, useState } from 'react';
import { asShown, doneColumn, firstOpen } from '../domain/columns';
import { createTask, deleteTask, isConflict, isViewOnly, placeTask, saveSteps, setStatus, steps } from '../store';
import { byOrder } from '../store/edits';
import type { Confirmation } from '../ui/Modal';
import type { Project, Status, Task } from '../domain/types';

export type Report = {
  clear: () => void;
  // A failure to store something is shown by StorageNotice instead of this message.
  error: (error: unknown, message: string, retry?: () => void) => void;
  toast: (label: string, restore?: () => void) => void;
};

export const confirmDelete = (onConfirm: () => void): Confirmation => ({ title: 'Delete this task?', body: 'You can undo this for five seconds.', action: 'Delete task', onConfirm });
export async function deleteWithUndo(task: Task, report: Report) {
  const deletion = await deleteTask(task);
  report.toast('Task deleted', () => void deletion.undo().catch(error => report.error(error, 'Undo failed. The deletion window may have expired.')));
}

// Changes made directly in a list or on the board, outside the task dialog.
export function useTaskActions(projects: Project[], tasks: Task[], report: Report, onConfirm: (confirmation: Confirmation) => void) {
  const latest = useRef(tasks);
  latest.current = tasks;
  // Tasks being ticked off, until that is saved.
  const [toggling, setToggling] = useState<string[]>([]);
  const inOrderOf = <T,>(projectId: string, status: Status, column: T[]) => { const project = projects.find(p => p.id === projectId); return project ? asShown(project, status, column) : column; };
  // From top to bottom, as it is on the board.
  const columnOf = (task: Task, status: Status) => inOrderOf(task.projectId, status, latest.current.filter(t => t.projectId === task.projectId && t.status === status).sort(byOrder));

  // Trying again cannot help once a column is gone. The board shows the current ones by then.
  const failed = (error: unknown, message: string, retry: () => void) => isConflict(error) ? report.error(error, 'This was changed somewhere else, so your change was not made.')
    : isViewOnly(error) ? report.error(error, 'You can only view this project now, so your change was not made.') : report.error(error, message, retry);

  // index counts the tasks in the column from the top, without this one.
  const place = async (id: string, status: Status, index: number): Promise<void> => {
    const task = latest.current.find(t => t.id === id);
    if (!task) return;
    report.clear();
    const ids = columnOf(task, status).map(t => t.id).filter(other => other !== id);
    ids.splice(Math.max(0, Math.min(index, ids.length)), 0, id);
    try { await placeTask(task, status, inOrderOf(task.projectId, status, ids)); }
    catch (error) { failed(error, 'Task order could not be saved. Try again.', () => void place(id, status, index)); }
  };

  const toggleDone = async (task: Task) => {
    const project = projects.find(p => p.id === task.projectId), done = project && doneColumn(project);
    if (!project || !done || toggling.includes(task.id)) return;
    const open = firstOpen(project);
    const from = task.status;
    const index = columnOf(task, from).findIndex(t => t.id === task.id);
    report.clear();
    setToggling(current => [...current, task.id]);
    try {
      await setStatus(task, from === done.id ? open.id : done.id);
      report.toast(from === done.id ? `Moved back to ${open.name}` : 'Task done', () => void place(task.id, from, index));
    } catch (error) { failed(error, 'Task could not be updated.', () => void toggleDone(task)); }
    setToggling(current => current.filter(id => id !== task.id));
  };

  const toggleStep = (task: Task, stepId: string, done: boolean) => {
    const notSaved = (error: unknown) => { if (isViewOnly(error)) steps.forget(task.id); failed(error, 'Sub-task could not be saved.', () => { report.clear(); steps.send(task.id).catch(notSaved); }); };
    report.clear();
    saveSteps(task, task.subtasks.map(s => s.id === stepId ? { ...s, done } : s)).catch(notSaved);
  };

  const quickAdd = async (projectId: string, status: Status, title: string) => { await createTask({ title, description: '', due: '', status, subtasks: [], projectId }); };

  const remove = async (id: string): Promise<void> => {
    // It can have changed, or be gone, since the menu was opened.
    const task = latest.current.find(t => t.id === id);
    if (!task) return;
    report.clear();
    try { await deleteWithUndo(task, report); }
    catch (error) { failed(error, 'Task could not be deleted. Try again.', () => void remove(id)); }
  };
  const askToDelete = (task: Task) => onConfirm(confirmDelete(() => void remove(task.id)));

  return { toggling, askToDelete, place, toggleDone, toggleStep, quickAdd };
}
export type TaskActions = ReturnType<typeof useTaskActions>;
