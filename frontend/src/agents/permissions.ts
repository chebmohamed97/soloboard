import type { AgentAccess, ChosenProject } from './secret';

// What agents may do besides reading the chosen projects. Only the person changes this.

export const permissions = ['create_tasks', 'edit_tasks', 'move_tasks', 'change_subtasks', 'delete_tasks', 'change_project', 'delete_project', 'share_project'] as const;
export type Permission = typeof permissions[number];
// These do not belong to a project.
export const appPermissions = ['work_on_notes', 'delete_notes', 'add_projects'] as const;
export type AppPermission = typeof appPermissions[number];

const deleting = 'Your agent can then delete without asking you. You can undo it only for five seconds, and after that only a backup helps.';
export const about: Record<Permission | AppPermission, { label: string; detail: string; warning?: string }> = {
  create_tasks: { label: 'Create tasks', detail: 'Also with sub-tasks' },
  edit_tasks: { label: 'Edit tasks', detail: 'Title, description and due date' },
  move_tasks: { label: 'Move tasks', detail: 'To another column, which includes finishing them, to another project where this is allowed too, and their order' },
  change_subtasks: { label: 'Change sub-tasks', detail: 'Add, rename and tick them' },
  delete_tasks: { label: 'Delete tasks', detail: 'Tasks and sub-tasks, also all finished tasks at once', warning: deleting },
  change_project: { label: 'Change projects', detail: 'Their names and columns' },
  delete_project: { label: 'Delete projects', detail: 'Or leave them, if they belong to somebody else', warning: deleting },
  share_project: { label: 'Share projects', detail: 'Remove members and stop sharing. Only you can share them and invite people', warning: 'Your agent can then remove members, and stop sharing for everyone. It cannot share or invite.' },
  work_on_notes: { label: 'Work on notes', detail: 'Read, create and edit all your notes' },
  // Only together with work_on_notes, because the answer to an old version shows the note.
  delete_notes: { label: 'Delete notes', detail: 'Delete any of your notes', warning: deleting },
  add_projects: { label: 'Add projects', detail: 'Create projects. Your agent can then use them too' },
};

// What the dialog shows at first: one switch for permissions that usually go together. Only the
// permissions themselves are stored, so each can still be set on its own.
export const groups: { label: string; detail: string; permissions: Permission[] }[] = [
  { label: 'Work on tasks', detail: 'Create, edit, move and finish them, with their sub-tasks', permissions: ['create_tasks', 'edit_tasks', 'move_tasks', 'change_subtasks'] },
  { ...about.delete_tasks, permissions: ['delete_tasks'] },
  { label: 'Manage projects', detail: 'Their names, columns and members', permissions: ['change_project', 'share_project'] },
  { ...about.delete_project, permissions: ['delete_project'] },
];
// Names the permission as the person finds it, also when the dialog shows only the groups.
export const nameOf = (permission: Permission | AppPermission) => {
  const { label } = about[permission], group = groups.find(g => g.permissions.some(p => p === permission));
  return group && group.label !== label ? `${label} (part of “${group.label}”)` : label;
};
export const isPartly = (group: Permission[], allowed: Permission[]) => group.some(p => allowed.includes(p)) && !group.every(p => allowed.includes(p));

// In a project that the person can only view, their agent can only view it too.
export const forViewers: Permission[] = ['change_project', 'delete_project', 'share_project'];
// On when an agent is connected for the first time.
export const usualPermissions: Permission[] = ['create_tasks', 'edit_tasks', 'move_tasks', 'change_subtasks'];
export const usualAppPermissions: AppPermission[] = ['work_on_notes'];
// Another member's text could talk the agent into these.
export const isUnusual = (allowed: Permission[]) => allowed.some(p => !usualPermissions.includes(p));

export const allowedIn = (access: AgentAccess, project: ChosenProject) => project.allowed ?? access.allowed;

// Leaves out what this version does not know, so nothing is allowed by mistake.
const known = <P extends string>(all: readonly P[], value: unknown): P[] => Array.isArray(value) ? all.filter(p => value.includes(p)) : [];
export const readPermissions = (value: unknown) => known(permissions, value);
export const readAppPermissions = (value: unknown) => known(appPermissions, value);
