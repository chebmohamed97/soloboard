import ProjectMark from '../projects/ProjectMark';
import type { ReactNode } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { isoDay } from '../domain/dates';
import { limits } from '../store/schema';
import Modal from '../ui/Modal';
import { GrowingTextarea, LinkedText } from '../ui/TextFields';
import { StepProgress } from './tasks';
import type { Project, Subtask, TaskForm } from '../domain/types';

export const newSubtask = (title: string): Subtask => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), title, done: false });
export const withDraft = (steps: Subtask[], draft: string) => draft.trim() ? [...steps, newSubtask(draft.trim())] : steps;
export const subtaskLimit = `This task has ${limits.subtasks} sub-tasks, which is the most it can have. Remove one to add another.`;

// onChange keeps typing local; onCommit is called once a change is final.
function Checklist({ steps, fixed, draft, onDraft, onChange, onCommit }: { steps: Subtask[]; fixed: boolean; draft: string; onDraft: (value: string) => void; onChange: (next: Subtask[]) => void; onCommit: (next: Subtask[]) => void }) {
  const full = steps.length >= limits.subtasks;
  if (fixed && !steps.length) return null;
  const add = () => { if (!draft.trim() || full) return; onCommit(withDraft(steps, draft)); onDraft(''); };
  const patch = (id: string, change: Partial<Subtask>) => steps.map(s => s.id === id ? { ...s, ...change } : s);
  return <div className="checklist">
    <div className="checklist-head"><span>Sub-tasks</span><StepProgress steps={steps}/></div>
    {steps.map(step => <div className={`checklist-item ${step.done ? 'done' : ''}`} key={step.id}>
      <input type="checkbox" checked={step.done} aria-label={`Done: ${step.title}`} onChange={e => onCommit(patch(step.id, { done: e.target.checked }))}/>
      <input className="checklist-title" value={step.title} maxLength={500} aria-label="Sub-task" onChange={e => onChange(patch(step.id, { title: e.target.value }))} onBlur={() => onCommit(steps.filter(s => s.title.trim()))} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
      {!fixed && <button className="icon-btn" aria-label={`Remove ${step.title}`} title="Remove" onClick={() => onCommit(steps.filter(s => s.id !== step.id))}><X size={14}/></button>}
    </div>)}
    {/* Text typed before the task was filled elsewhere stays reachable. */}
    {!fixed && (!full || draft) && <div className="checklist-add"><Plus size={15}/><input placeholder="Add a step and press Enter" value={draft} maxLength={500} aria-label="New sub-task" onChange={e => onDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.ctrlKey && !e.metaKey) add(); }}/></div>}
    {full && !fixed && <p className="checklist-full">{subtaskLimit}</p>}
  </div>;
}

type Props = {
  // The ID of the task, unless it is new.
  card?: string;
  isNew: boolean;
  form: TaskForm;
  onForm: (change: Partial<TaskForm>) => void;
  stepDraft: string;
  onStepDraft: (value: string) => void;
  onCommitSteps: (next: Subtask[]) => void;
  // Why the sub-tasks could not be saved.
  stepsProblem: string | false;
  onRetrySteps: () => void;
  projects: Project[];
  project?: Project;
  onProject: (id: string) => void;
  createdBy?: string;
  notice: ReactNode;
  // Can be looked at but not changed. Text already typed stays reachable.
  readOnly: boolean;
  canDelete: boolean;
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  onReset: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export default function TaskDialog({ card, isNew, form, onForm, stepDraft, onStepDraft, onCommitSteps, stepsProblem, onRetrySteps, projects, project, onProject, createdBy, notice, readOnly, canDelete, dirty, busy, onSave, onReset, onDelete, onClose }: Props) {
  // Nothing here offers a change that is not possible.
  const fixed = readOnly && !dirty;
  const quickDates = [{ label: 'Today', value: isoDay() }, { label: 'Tomorrow', value: isoDay(1) }, { label: 'In a week', value: isoDay(7) }];
  return <Modal label={isNew ? 'New task' : 'Task details'} card={card} className="task-modal" onClose={onClose}>
    <div className="task-modal-body" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && dirty) { e.preventDefault(); onSave(); } }}>
      <div className="modal-top">
        <span className="modal-project"><ProjectMark project={project}/>
          {isNew || !readOnly && projects.length > 1 ? <select aria-label="Project" value={project?.id} onChange={e => onProject(e.target.value)}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : project?.name || 'Task details'}
        </span>
        <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button>
      </div>
      {notice && <p className="modal-notice" role="alert">{notice}</p>}
      <fieldset className="task-fields" disabled={fixed}>
      <GrowingTextarea className="title-input" autoFocus={isNew} aria-label="Task title" placeholder="Task title" value={form.title} maxLength={500} onChange={e => onForm({ title: e.target.value.replace(/\n/g, ' ') })} onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        if (isNew) onSave(); else e.currentTarget.blur();
      }}/>
      {!(fixed && !form.description) && <LinkedText label="Description" placeholder="Add a description…" maxLength={limits.description} value={form.description} fixed={fixed} onChange={description => onForm({ description })}/>}
      {project && project.columns.length > 1 && <fieldset className="field"><legend>Status</legend>
        <div className="segmented">{project.columns.map(c => <label key={c.id} className={`color-${c.color}`} title={c.name}><input type="radio" name="status" checked={form.status === c.id} onChange={() => onForm({ status: c.id })}/><span><i className="status-dot"/><b>{c.name}</b></span></label>)}</div>
      </fieldset>}
      {!(fixed && !form.due) && <fieldset className="field"><legend>Due date</legend>
        <div className="due-field"><input type="date" className={form.due ? '' : 'is-empty'} aria-label="Due date" value={form.due} onChange={e => onForm({ due: e.target.value })}/>
          {!fixed && quickDates.map(d => <button type="button" className="chip" key={d.label} aria-pressed={form.due === d.value} onClick={() => onForm({ due: d.value })}>{d.label}</button>)}
          {!fixed && form.due && <button type="button" className="chip" onClick={() => onForm({ due: '' })}><X size={12}/>Clear</button>}
        </div>
      </fieldset>}
      <Checklist fixed={fixed} steps={form.subtasks} draft={stepDraft} onDraft={onStepDraft} onChange={subtasks => onForm({ subtasks })} onCommit={onCommitSteps}/>
      {stepsProblem && <p className="field-error" role="alert">{stepsProblem} <button onClick={onRetrySteps}>Retry</button></p>}
      </fieldset>
      {createdBy && <p className="created-by">Created by {createdBy}</p>}
    </div>
    <div className="modal-footer">
      {!isNew && canDelete && <button className="danger-text-btn" onClick={onDelete}><Trash2 size={15}/>Delete</button>}
      {isNew ? <button className="outline-btn" onClick={onClose}>Cancel</button> : dirty ? <button className="outline-btn" onClick={onReset}>Undo edits</button> : <button className="outline-btn" onClick={onClose}>Close</button>}
      {(isNew || dirty) && <button className="primary-btn" onClick={onSave} disabled={!form.title.trim() || busy}>{busy ? 'Saving…' : isNew ? 'Create task' : 'Save changes'}</button>}
    </div>
  </Modal>;
}
