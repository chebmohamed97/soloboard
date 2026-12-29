import type { columnColors } from './columns';

// The id of a column in the task's project.
export type Status = string;
// `done`: tasks in this column are finished. At most one column has it.
// `shown`: how many finished tasks it shows before the pile. Missing for the usual 5.
export type Column = { id: string; name: string; color: typeof columnColors[number]; done: boolean; shown?: 10 | 20 | 'all' };
export type Subtask = { id: string; title: string; done: boolean };

// What this browser keeps, and what backups and synced copies contain. All times are ISO 8601 in UTC.
export type StoredProject = { id: string; name: string; color: string; columns: Column[]; createdAt: string; updatedAt: string };
export type StoredTask = {
  id: string; projectId: string; title: string; description: string; due?: string; status: Status; order: number; subtasks: Subtask[];
  // Goes up when a task is edited, so that a write based on an older copy can be refused.
  version: number;
  createdAt: string;
  // The last change to the title, description, due date or sub-tasks.
  updatedAt: string;
  // The last time the task itself changed column or place, not when others moved around it.
  movedAt?: string;
};
// Private notes, outside every project. They are never shared.
export type Note = { id: string; title: string; text: string; version: number; createdAt: string; updatedAt: string };
export type Board = { projects: StoredProject[]; tasks: StoredTask[]; notes: Note[] };

// What the interface shows. Local projects live in this browser, online ones on the server.
export type ProjectLocation = 'local' | 'online';
export type Project = StoredProject & {
  location: ProjectLocation; owned: boolean; memberCount: number; ownerName: string;
  // The rest is for online projects only.
  // Names the key of the project without revealing it.
  keyId?: string;
  // The encryption key that the person's own copy of the project key is encrypted with, or ''.
  copyKeyId?: string;
  // Goes up when the names or columns change.
  version?: number;
  // This browser does not have the key, so neither the real name nor any tasks are here.
  locked?: boolean;
  // The person can read it, but the owner has not let them change anything.
  viewOnly?: boolean;
};
// damaged: its content could not be read. It can be moved and deleted.
export type Task = StoredTask & { createdBy: string; damaged?: boolean };
export type TaskForm = { title: string; description: string; due: string; status: Status; subtasks: Subtask[] };
