import { expect, test } from 'bun:test';
import { saveStatus, timeAgo } from './status';
import type { SyncStatus } from '../sync';

const now = Date.parse('2026-06-02T12:00:00Z');
const ago = (minutes: number) => new Date(now - minutes * 60000).toISOString();
const stored = { mode: 'stored', failure: null, online: true, now } as const;
const row = (state: Parameters<typeof saveStatus>[0]) => { const { text, tone } = saveStatus(state); return `${text} (${tone})`; };
const sync = (change: object = {}) => ({ phase: 'idle', waiting: false, lastSyncedAt: ago(0), ended: false, clashes: [], ...change }) as SyncStatus;

test('the status row names the most pressing state', () => {
  expect(row(stored)).toBe('Saved in this browser (ok)');
  expect(row({ ...stored, online: false })).toBe('Offline, saved here (ok)');
  expect(row({ ...stored, failure: 'full', online: false })).toBe('Not saved (problem)');
  expect(row({ ...stored, mode: 'memory' })).toBe('Not saved (problem)');
  expect(row({ ...stored, mode: 'newer' })).toBe('Needs attention (problem)');
});

test('the status row follows sync', () => {
  expect(row({ ...stored, sync: sync() })).toBe('Synced (ok)');
  expect(row({ ...stored, sync: sync({ phase: 'off' }) })).toBe('Saved in this browser (ok)');
  expect(row({ ...stored, sync: sync({ waiting: true, waitingSince: ago(2) }) })).toBe('Saved here, waiting to upload (ok)');
  expect(row({ ...stored, sync: sync({ phase: 'retrying', waiting: true, waitingSince: ago(25 * 60) }) })).toBe('Needs attention (problem)');
  expect(row({ ...stored, sync: sync({ phase: 'offline', waiting: true, waitingSince: ago(1) }) })).toBe('Offline, saved here (ok)');
  expect(row({ ...stored, sync: sync({ phase: 'paused', paused: { reason: 'key-needed', message: '' } }) })).toBe('Needs attention (problem)');
  const signedOut = { phase: 'paused', paused: { reason: 'signed-out', message: '' } };
  expect(row({ ...stored, sync: sync(signedOut) })).toBe('Saved in this browser (ok)');
  expect(row({ ...stored, sync: sync({ ...signedOut, waiting: true, waitingSince: ago(25 * 60) }) })).toBe('Saved in this browser (ok)');
  expect(saveStatus({ ...stored, sync: sync(signedOut) }).signal).toBeUndefined();
  expect(row({ ...stored, failure: 'full', sync: sync() })).toBe('Not saved (problem)');
});

test('while sync works, a signal takes the place of the text', () => {
  const signal = (change: object) => saveStatus({ ...stored, sync: sync(change) }).signal;
  expect(signal({})).toBe('synced');
  expect(signal({ lastSyncedAt: ago(1.9) })).toBe('synced');
  expect(signal({ lastSyncedAt: ago(2) })).toBe('unchecked');
  expect(signal({ waiting: true, waitingSince: ago(0.9) })).toBe('uploading');
  expect(signal({ waiting: true, waitingSince: ago(1) })).toBeUndefined();
  expect(signal({ lastSyncedAt: undefined })).toBeUndefined();
  expect(signal({ phase: 'offline' })).toBeUndefined();
  expect(signal({ phase: 'off' })).toBeUndefined();
  expect(saveStatus({ ...stored, failure: 'full', sync: sync() }).signal).toBeUndefined();
});

test('a screen reader does not hear about every upload', () => {
  const said = [sync({ phase: 'off' }), sync({ waiting: true, waitingSince: ago(1) }), sync({ waiting: true, waitingSince: ago(0) }), sync({ lastSyncedAt: ago(1) }), sync({ lastSyncedAt: ago(2) })];
  expect(new Set(said.map(status => saveStatus({ ...stored, sync: status }).announce)).size).toBe(1);
});

test('times are told in words', () => {
  expect([0, 1, 59, 60, 150, 24 * 60, 72 * 60].map(minutes => timeAgo(ago(minutes), now))).toEqual(['just now', '1 min ago', '59 min ago', '1 hour ago', '2 hours ago', '1 day ago', '3 days ago']);
  expect(timeAgo(ago(-3), now)).toBe('just now');
});
