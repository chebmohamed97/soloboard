import definitions from '../gen/agent-tools.json';
import { isFinished } from '../domain/columns';
import { byOrder } from '../store/edits';
import { isCalendarDay } from '../store/schema';
import { readArguments, Refusal, refuse, type Schema } from './arguments';
import { changingTools } from './changes';
import { changingNoteTools, readingNoteTools } from './notes';
import { accessOf, chosen, columnIn, detail, findTask, noColumn, summary, unreachable, withTasks, type ToolSources } from './places';
import { changingProjectTools, describe, readingProjectTools } from './projects';
import { uncertain } from './saving';

// What agents can do. Everything is checked here, because the server that
// passes on the calls is not trusted to have done it.

export type { ToolSources };
export type ToolAnswer = { text: string; isError: boolean };

export const pageSize = 100;
// A little less than maxAgentAnswerBytes in backend/limits.go.
export const maxAnswerBytes = (1 << 20) - 4096;

const note = (notes: string[]) => notes.length ? { note: notes.join(' ') } : {};

async function listProjects(sources: ToolSources) {
  const { places, missing } = await chosen(sources);
  return { projects: places.map(place => describe(sources, place)), allowed_in_app: accessOf(sources).app, ...note(missing ? [unreachable] : []) };
}

type ListInput = { project?: string; search?: string; column?: string; due_before?: string; include_finished?: boolean; offset?: number };
async function listTasks(sources: ToolSources, { project: only, search = '', column, due_before: dueBefore, include_finished: includeFinished = false, offset = 0 }: ListInput) {
  if (dueBefore !== undefined && !isCalendarDay(dueBefore)) refuse('due_before has to be a day, as YYYY-MM-DD.');
  const { boards, notes } = await withTasks(sources, only);
  if (column !== undefined && boards.length && !boards.some(({ project }) => columnIn(project, column))) noColumn(boards.map(({ project }) => project));
  const text = search.trim().toLowerCase();
  const matches = boards.flatMap(({ project, tasks }) => {
    const wanted = column === undefined ? undefined : columnIn(project, column);
    if (column !== undefined && !wanted) return [];
    const position = new Map(project.columns.map((c, i) => [c.id, i]));
    return tasks.filter(t => (wanted ? t.status === wanted.id : true)
      && (includeFinished || wanted?.done || !isFinished(project, t.status))
      && (!dueBefore || (!!t.due && t.due < dueBefore))
      && (!text || t.title.toLowerCase().includes(text) || t.description.toLowerCase().includes(text)))
      .sort((a, b) => (position.get(a.status) ?? -1) - (position.get(b.status) ?? -1) || (isFinished(project, a.status) ? byOrder(b, a) : byOrder(a, b)))
      .map(t => summary(project, t));
  });
  const end = offset + pageSize;
  return { tasks: matches.slice(offset, end), total: matches.length, ...(end < matches.length ? { next_offset: end } : {}), ...note(notes) };
}

async function getTask(sources: ToolSources, { task: id }: { task: string }) {
  const { project, task } = await findTask(sources, id);
  return detail(project, task);
}

const changing = { ...changingTools, ...changingProjectTools, ...changingNoteTools };
const tools: Record<string, (sources: ToolSources, input: never) => Promise<object>> = { list_projects: listProjects, list_tasks: listTasks, get_task: getTask, ...readingProjectTools, ...readingNoteTools, ...changing };
const isChange = (name: string) => Object.hasOwn(changing, name);

// The answer to a call that takes too long. It may still be carried out.
export const tooLate = (name: string): ToolAnswer => ({ text: isChange(name) ? uncertain : 'SoloBoard could not do this in time. Try again.', isError: true });

export async function runTool(sources: ToolSources, name: string, input: string): Promise<ToolAnswer> {
  try {
    const definition = definitions.tools.find(tool => tool.name === name);
    if (!definition || !Object.hasOwn(tools, name)) return refuse('This version of SoloBoard does not have this tool. The person may have to reload SoloBoard.');
    const text = JSON.stringify(await tools[name](sources, readArguments(definition.inputSchema as unknown as Schema, input) as never));
    if (new TextEncoder().encode(text).length <= maxAnswerBytes) return { text, isError: false };
    return isChange(name) ? { text: JSON.stringify({ note: 'This was saved, but the answer is too large to show.' }), isError: false } : refuse('The answer is too large.');
  } catch (error) {
    // Anything unexpected stays out of the answer, because it could name something that was not chosen.
    return { text: error instanceof Refusal ? error.message : isChange(name) ? uncertain : 'SoloBoard could not do this. Try again.', isError: true };
  }
}
