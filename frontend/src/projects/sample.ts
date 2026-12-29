import { isoDay } from '../domain/dates';
import type { Board, Status, StoredProject } from '../domain/types';
import { createProject, createTask, newId, type Edit } from '../store/edits';

type SampleTask = { status: Status; title: string; description?: string; dueIn?: number; steps?: [title: string, done: boolean][] };

// In the order of each column.
const tasks: SampleTask[] = [
  { status: 'done', title: 'Choose a name' },
  { status: 'done', title: 'Set up the repository' },
  { status: 'progress', title: 'Build the pricing page', description: 'Two plans, one page.', dueIn: 2, steps: [['Write the text', true], ['Check it on a phone', false]] },
  { status: 'waiting', title: 'Get the logo from Sam', description: 'Asked for an SVG.', dueIn: 4 },
  { status: 'todo', title: 'Drag this card to another column', description: 'Or open its menu and choose one.' },
  { status: 'todo', title: 'Connect an AI agent', description: 'Under Your data, then ask it: “What is due this week?”' },
  { status: 'todo', title: 'Write the launch post', dueIn: 6, steps: [['Draft', false], ['Ask a friend to read it', false]] },
];

// Adds an ordinary project with a few tasks, to try the board with. It is one
// edit, so that a full browser stores all of it or nothing.
export function addSample(board: Board, now: string): Edit<StoredProject> {
  const { board: withProject, result: project } = createProject(board, now, 'Sample: launch a side project');
  return {
    board: tasks.reduce((next, { status, title, description = '', dueIn, steps = [] }) => createTask(next, now, {
      projectId: project.id, status, title, description, due: dueIn === undefined ? undefined : isoDay(dueIn),
      subtasks: steps.map(([step, done]) => ({ id: newId(), title: step, done })),
    }).board, withProject),
    result: project,
  };
}
