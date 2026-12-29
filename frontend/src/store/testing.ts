import { defaultColumns } from '../domain/columns';
import type { Note, StoredProject, StoredTask } from '../domain/types';
import { createLocalStore } from './local';

// Shared by the unit tests.

export const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 10, minute)).toISOString();
export const project = (id: string, change: Partial<StoredProject> = {}): StoredProject => ({ id, name: `Project ${id}`, color: '#7c79c9', columns: defaultColumns(), createdAt: at(0), updatedAt: at(0), ...change });
export const task = (id: string, change: Partial<StoredTask> = {}): StoredTask => ({ id, projectId: 'workspace', title: `Task ${id}`, description: '', status: 'todo', order: 0, subtasks: [], version: 1, createdAt: at(0), updatedAt: at(0), ...change });
export const note = (id: string, change: Partial<Note> = {}): Note => ({ id, title: `Note ${id}`, text: '', version: 1, createdAt: at(0), updatedAt: at(0), ...change });

// Behaves like localStorage with a limited size.
export class FakeStorage implements Storage {
  items = new Map<string, string>();
  limit = Infinity;
  writes = 0;
  broken = false;
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.broken) throw new Error('disk error');
    const others = [...this.items].reduce((sum, [k, v]) => k === key ? sum : sum + k.length + v.length, 0);
    if (others + key.length + value.length > this.limit) throw new DOMException('full', 'QuotaExceededError');
    this.writes++;
    this.items.set(key, value);
  }
  removeItem(key: string) { this.items.delete(key); }
  clear() { this.items.clear(); }
}

// Grants a lock to one holder at a time, like the browser does for all tabs of a site.
export function fakeLocks() {
  let last: Promise<unknown> = Promise.resolve();
  return { request: ((_name: string, run: () => unknown) => { const result = last.then(() => run()); last = result.catch(() => undefined); return result; }) as LockManager['request'] };
}

// Opens tabs on the same storage. Unlike a browser, they only hear of each other's changes through refresh().
export function openTabs(count: number, storage = new FakeStorage(), locks: ReturnType<typeof fakeLocks> | undefined = fakeLocks()) {
  let minute = 0;
  const now = () => new Date(at(++minute));
  return { storage, tabs: Array.from({ length: count }, () => createLocalStore({ storage: () => storage, locks, now, settle: 0 })) };
}
