import type { ToolSources } from './places';

// Shared by the unit tests of the tools that do not change projects.

const never = async () => { throw new Error('nothing may be changed here'); };
export const noProjectChanges = {
  shared: { renameProject: never, updateColumns: never, deleteProject: never, leaveProject: never, listMembers: never, removeMember: never },
  move: { ready: never, stop: never },
  noteDeleted: () => { throw new Error('no note may be deleted here'); },
  choose: () => { throw new Error('nothing may be chosen here'); },
} satisfies Pick<ToolSources, 'move' | 'choose' | 'noteDeleted'> & { shared: Partial<ToolSources['shared']> };
