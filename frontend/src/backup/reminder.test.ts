import { describe, expect, test } from 'bun:test';
import type { Board } from '../domain/types';
import { project, task } from '../store/testing';
import { backupReminder, isNewReminder, reminderText } from './reminder';

const now = Date.parse('2026-06-30T00:00:00Z');
const old = '2026-01-10T00:00:00Z', june = '2026-06-10T00:00:00Z', march = '2026-03-01T00:00:00Z', april = '2026-04-01T00:00:00Z';
const times = { createdAt: old, updatedAt: old };
const board = (count: number, change: object = {}, projectChange: object = {}): Board => ({
  notes: [],
  projects: [{ ...project('p'), ...times, ...projectChange }],
  tasks: Array.from({ length: count }, (_, i) => ({ ...task(`t${i}`, { projectId: 'p' }), ...times, ...(i === 0 ? change : {}) })),
});

describe('the reminder to back up', () => {
  test('waits for ten tasks', () => {
    expect(backupReminder(board(9), {}, now)).toBeNull();
    expect(backupReminder(board(10), {}, now)).toEqual({ tasks: 10, imported: false });
  });
  test('waits thirty days after the first task', () => {
    expect(backupReminder(board(10, { createdAt: june }), {}, now)).not.toBeNull();
    const recent = board(10);
    recent.tasks = recent.tasks.map(t => ({ ...t, createdAt: june }));
    expect(backupReminder(recent, {}, now)).toBeNull();
  });
  test('waits thirty days after an export, an import or a dismissal', () => {
    const changed = board(10, { updatedAt: april });
    expect(backupReminder(changed, { lastExportAt: june }, now)).toBeNull();
    expect(backupReminder(changed, { lastExportAt: march }, now)).not.toBeNull();
    expect(backupReminder(changed, { lastImportAt: june }, now)).toBeNull();
    expect(backupReminder(changed, { lastExportAt: march, lastImportAt: june }, now)).toBeNull();
    expect(backupReminder(changed, { lastImportAt: march }, now)).toEqual({ tasks: 10, imported: true });
    expect(backupReminder(changed, { reminderDismissedAt: june }, now)).toBeNull();
    expect(backupReminder(changed, { reminderDismissedAt: march }, now)).not.toBeNull();
    expect(backupReminder(changed, { reminderDismissedAt: 'nonsense', lastExportAt: 'nonsense' }, now)).not.toBeNull();
  });
  test('needs a change since the last export', () => {
    const settings = { lastExportAt: march };
    expect(backupReminder(board(10), settings, now)).toBeNull();
    for (const change of [{ createdAt: april }, { updatedAt: april }, { movedAt: april }]) expect(backupReminder(board(10, change), settings, now)?.exported).toEqual({ days: 121, changedTasks: 1 });
    expect(backupReminder(board(10, {}, { updatedAt: april }), settings, now)?.exported?.changedTasks).toBe(0);
  });
  test('says how old the last backup is', () => {
    const text = (days: number, changedTasks: number) => reminderText({ tasks: 40, imported: false, exported: { days, changedTasks } }, false);
    expect(text(125, 37)).toBe('Your last backup was 4 months ago, and 37 tasks have changed since. They are only in this browser.');
    expect(text(31, 1)).toBe('Your last backup was 31 days ago, and 1 task has changed since. It is only in this browser.');
    expect(text(400, 0)).toBe('Your last backup was over a year ago, and there have been other changes since. They are only in this browser.');
    expect(reminderText({ tasks: 12, imported: false }, false)).toBe('You have never backed up your 12 tasks. They are only in this browser.');
    expect(reminderText({ tasks: 12, imported: true }, false)).toBe('You have not backed up your 12 tasks since your last import. Changes are only in this browser.');
  });
  test('says what sync does not keep', () => {
    const reason = 'Sync only keeps the latest version, so it cannot bring back something you deleted.';
    expect(reminderText({ tasks: 40, imported: false, exported: { days: 45, changedTasks: 12 } }, true)).toBe(`Your last export was 45 days ago, and 12 tasks have changed since. ${reason}`);
    expect(reminderText({ tasks: 40, imported: false, exported: { days: 45, changedTasks: 0 } }, true)).toBe(`Your last export was 45 days ago, and there have been other changes since. ${reason}`);
    expect(reminderText({ tasks: 12, imported: false }, true)).toBe(`You have never exported your 12 tasks. ${reason}`);
    expect(reminderText({ tasks: 12, imported: true }, true)).toBe(`You have not exported your 12 tasks since your last import. ${reason}`);
  });
  test('is new until it was shown, and again after it was answered', () => {
    expect(isNewReminder({})).toBe(true);
    expect(isNewReminder({ reminderShownAt: april, reminderDismissedAt: march })).toBe(false);
    expect(isNewReminder({ reminderShownAt: april, reminderDismissedAt: june })).toBe(true);
    expect(isNewReminder({ reminderShownAt: april, lastExportAt: june })).toBe(true);
  });
});
