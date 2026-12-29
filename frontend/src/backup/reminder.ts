import type { Board } from '../domain/types';
import type { DeviceSettings } from '../store/device';

const day = 24 * 60 * 60 * 1000;
const wait = 30 * day;

// `imported`: there was no export here, but there was an import.
export type Reminder = { tasks: number; imported: boolean; exported?: { days: number; changedTasks: number } };

const timeOf = (at?: string) => (at && Date.parse(at)) || 0;
const changedAt = (item: { createdAt: string; updatedAt: string; movedAt?: string }) => Math.max(timeOf(item.createdAt), timeOf(item.updatedAt), timeOf(item.movedAt));

// For people whose tasks are only in this browser: from 10 tasks on, 30 days after
// the last export or import, or after the first task. Not if nothing has changed
// since the last export, nor for 30 days after dismissing it.
export function backupReminder({ projects, tasks, notes }: Board, { lastExportAt, lastImportAt, reminderDismissedAt }: DeviceSettings, now = Date.now()): Reminder | null {
  if (tasks.length < 10) return null;
  const exportedAt = timeOf(lastExportAt), importedAt = timeOf(lastImportAt);
  const since = Math.max(exportedAt, importedAt) || tasks.reduce((first, t) => Math.min(first, timeOf(t.createdAt)), now);
  if (now - since < wait || now - timeOf(reminderDismissedAt) < wait) return null;
  const reminder = { tasks: tasks.length, imported: !exportedAt && !!importedAt };
  if (!exportedAt) return reminder;
  const changedTasks = tasks.filter(t => changedAt(t) > exportedAt).length;
  if (!changedTasks && ![...projects, ...notes].some(item => changedAt(item) > exportedAt)) return null;
  return { ...reminder, exported: { days: Math.floor((now - exportedAt) / day), changedTasks } };
}

// The reminder has not been on screen yet since it was last answered.
export const isNewReminder = ({ reminderShownAt, reminderDismissedAt, lastExportAt, lastImportAt }: DeviceSettings) =>
  !reminderShownAt || timeOf(reminderShownAt) < Math.max(timeOf(reminderDismissedAt), timeOf(lastExportAt), timeOf(lastImportAt));

const ago = (days: number) => days >= 365 ? 'over a year ago' : days >= 60 ? `${Math.floor(days / 30)} months ago` : `${days} days ago`;

export function reminderText({ tasks, imported, exported }: Reminder) {
  if (!exported) return imported ? `You have not backed up your ${tasks.toLocaleString('en-US')} tasks since your last import. Changes are only in this browser.` : `You have never backed up your ${tasks.toLocaleString('en-US')} tasks. They are only in this browser.`;
  const { days, changedTasks: count } = exported;
  if (!count) return `Your last backup was ${ago(days)}, and there have been other changes since. They are only in this browser.`;
  return `Your last backup was ${ago(days)}, and ${count.toLocaleString('en-US')} ${count === 1 ? 'task has' : 'tasks have'} changed since. ${count === 1 ? 'It is' : 'They are'} only in this browser.`;
}
