import { memo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Check, ChevronRight, ListTodo, Plus } from 'lucide-react';
import { columnById, doneColumn, firstOpen, isFinished } from '../domain/columns';
import { daysUntil, dueLabel, isoDay } from '../domain/dates';
import { explainSaving } from '../backup/StorageNotice';
import ProjectMark from '../projects/ProjectMark';
import { useClock } from '../ui/useNow';
import type { Column, Project, Subtask, Task } from '../domain/types';

export const isShared = (p?: Project) => !!p && (!p.owned || p.memberCount > 0);
export const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

// With onToggle, it is a button that opens and closes the list of sub-tasks.
export function StepProgress({ steps, open = false, onToggle }: { steps: Subtask[]; open?: boolean; onToggle?: () => void }) {
  if (!steps.length) return null;
  const done = steps.filter(s => s.done).length;
  const className = `step-progress ${done === steps.length ? 'complete' : ''}`, title = `${done} of ${steps.length} sub-tasks done`;
  const content = <><ListTodo size={13}/>{done}/{steps.length}</>;
  if (!onToggle) return <span className={className} title={title}>{content}</span>;
  return <button type="button" className={`${className} steps-toggle`} title={title} aria-label={title} aria-expanded={open} onTouchStart={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onToggle(); }}>{content}<ChevronRight size={13}/></button>;
}

export function StatusPill({ column }: { column?: Column }) {
  return column && <span className={`status-pill color-${column.color}`} title={column.name}><i className="status-dot"/><span>{column.name}</span></span>;
}

export function DueDate({ task, finished }: { task: Task; finished: boolean }) {
  // The rows and cards around it do not render again just because it is another day.
  useClock(isoDay);
  if (!task.due) return null;
  const days = daysUntil(task.due);
  const tone = finished ? '' : days < 0 ? 'overdue' : days === 0 ? 'today' : '';
  return <span className={`due ${tone}`}><CalendarDays size={13}/>{tone === 'overdue' && 'Overdue · '}{dueLabel(task.due)}</span>;
}

// A board without a done column has nothing to tick.
export function DoneToggle({ task, project, busy, readOnly = false, onToggle }: { task: Task; project: Project; busy: boolean; readOnly?: boolean; onToggle: () => void }) {
  if (!doneColumn(project)) return null;
  const done = isFinished(project, task.status), open = firstOpen(project).name;
  return <button type="button" className={`done-toggle ${done !== busy ? 'checked' : ''}`} disabled={busy || readOnly} title={done ? `Move back to ${open}` : 'Mark as done'} aria-label={done ? `Move ${task.title} back to ${open}` : `Mark ${task.title} as done`} onClick={e => { e.stopPropagation(); onToggle(); }}><Check size={12} strokeWidth={3}/></button>;
}

// One task on one line, used wherever tasks are listed outside the board. The children are at its end.
// It renders again only when it changes, so onOpen and onToggle have to stay the same.
export const TaskRow = memo(function TaskRow({ task, project, showProject = false, showStatus = true, busy, readOnly, onOpen, onToggle, children }: { task: Task; project: Project; showProject?: boolean; showStatus?: boolean; busy: boolean; readOnly?: boolean; onOpen: (task: Task) => void; onToggle: (task: Task) => void; children?: ReactNode }) {
  const finished = isFinished(project, task.status);
  return <li className={`task-row ${finished ? 'is-done' : ''}`} data-card={task.id}>
    <DoneToggle task={task} project={project} busy={busy} readOnly={readOnly} onToggle={() => onToggle(task)}/>
    <button type="button" className="task-row-main" onClick={() => onOpen(task)}>
      <span className="task-row-copy"><span className="task-row-title">{task.title}</span>{task.description && <span className="task-row-description">{task.description}</span>}</span>
      <span className="task-row-meta"><StepProgress steps={task.subtasks}/><DueDate task={task} finished={finished}/>{showProject && <span className="task-row-project"><ProjectMark project={project}/><span>{project.name}</span></span>}{showStatus && <StatusPill column={columnById(project, task.status)}/>}</span>
    </button>
    {children}
  </li>;
});

// Adds tasks by title alone. Stays open after Enter so several can be typed in a row.
// With alwaysOpen, it is a large field instead of a button that turns into one.
export function QuickAdd({ label, alwaysOpen = false, onAdd }: { label: string; alwaysOpen?: boolean; onAdd: (title: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  // Titles still to be saved, in order, so that the next one can be typed meanwhile.
  const waiting = useRef<string[]>([]);
  const saving = useRef(false);
  // What was being typed when an earlier title failed and took its place in the field.
  const draft = useRef('');
  const save = async () => {
    if (saving.current) return;
    saving.current = true; setProblem('');
    while (waiting.current.length) {
      const next = waiting.current.shift()!;
      try { await onAdd(next); }
      catch (error) {
        draft.current = input.current?.value ?? '';
        setTitle(next); setProblem(explainSaving(error, 'Could not be saved. Try again.')); setOpen(true);
        break;
      }
    }
    saving.current = false;
  };
  const add = () => {
    if (!title.trim()) return;
    if (problem) waiting.current.unshift(title.trim()); else waiting.current.push(title.trim());
    setTitle(draft.current); draft.current = '';
    input.current?.focus();
    void save();
  };
  const close = () => { setTitle(''); draft.current = ''; setOpen(false); void save(); };
  if (!open && !alwaysOpen) return <button type="button" className="quick-add-btn" aria-label={label} onClick={() => setOpen(true)}><Plus size={15}/>Add task</button>;
  return <form className={`quick-add ${alwaysOpen ? 'quick-add-large' : ''}`} onSubmit={e => { e.preventDefault(); add(); }}>
    {alwaysOpen && <Plus size={18}/>}
    <input ref={input} autoFocus={!alwaysOpen} enterKeyHint="done" aria-label={label} placeholder="What needs doing?" maxLength={500} value={title} onChange={e => setTitle(e.target.value)} onBlur={() => { if (!title.trim() && !draft.current) close(); }} onKeyDown={e => { if (e.key === 'Escape') close(); }}/>
    {alwaysOpen ? <kbd>Enter</kbd> : <button type="submit" className="primary-btn" disabled={!title.trim()}>Add</button>}
    {problem && <p role="alert">{problem}</p>}
  </form>;
}
