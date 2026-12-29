import { useEffect, useRef, useState } from 'react';
import { columnById, columnInProject, firstOpen } from '../domain/columns';
import { mergeTask } from '../domain/merge';
import type { Confirmation } from '../ui/Modal';
import UnsavedChanges, { useUnsavedWarning } from '../ui/UnsavedChanges';
import { explain, failureText, isStorageFailure, StorageActions } from '../backup/StorageNotice';
import { createTask, deleteTask, getTask, isConflict, isViewOnly, moveToProject, saveSteps, steps, TwoCopies, updateTask, useLocal, type useBoard } from '../store';
import { limits } from '../store/schema';
import TaskDialog, { subtaskLimit, withDraft } from './TaskDialog';
import { isShared } from './tasks';
import type { Project, Subtask, Task, TaskForm } from '../domain/types';
import type { Report } from './useTaskActions';

const emptyForm: TaskForm = { title: '', description: '', due: '', status: '', subtasks: [] };
const formOf = (task: Task): TaskForm => ({ title: task.title, description: task.description, due: task.due || '', status: task.status, subtasks: task.subtasks });
const clashNotice = (fields: string[], online: boolean, synced: boolean) => `${online ? 'Someone else changed' : 'You changed'} the ${fields.join(' and ')} ${online ? '' : synced ? 'in another tab or on another device ' : 'in another tab '}while you were editing. Your version is still here; saving again replaces ${online ? 'theirs' : 'the other one'}.`;

const viewOnlyNotice = 'You can only view this project now, so your changes were not saved. Copy anything you need before closing.';

type Options = {
  board: ReturnType<typeof useBoard>;
  isReadOnly: (project?: Project) => boolean;
  report: Report;
  onConfirm: (confirmation: Confirmation) => void;
  onDeleteFinished: (count: number, keep?: string) => void;
};

// The task dialog: what is typed in it, and how that is saved and kept up to date.
export function useTaskEditor({ board: { projects, tasks, pending }, isReadOnly, report, onConfirm, onDeleteFinished }: Options) {
  const [modal, setModal] = useState<Task | 'new' | null>(null);
  // Fixed when the dialog opens, so going back or forward cannot move the task.
  const [newTaskProject, setNewTaskProject] = useState('');
  // The other project that was chosen for the open task. It moves there when it is saved.
  const [target, setTarget] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [stepDraft, setStepDraft] = useState('');
  const [notice, setNotice] = useState('');
  // The latest attempt failed because this browser could not store it.
  const [notStored, setNotStored] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false), moving = useRef(false);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const { failure, data } = useLocal(), synced = !!data.sync;

  // Where the task is, and which project the dialog shows.
  const home = projects.find(p => p.id === (modal === 'new' ? newTaskProject : modal?.projectId));
  const destination = modal && modal !== 'new' && home && target !== home.id && !isReadOnly(home) ? projects.find(p => p.id === target && !isReadOnly(p)) : undefined;
  const project = destination ?? home;
  const damaged = modal !== 'new' && !!modal?.damaged;
  const online = home?.location === 'online';
  const saved = modal && modal !== 'new' ? formOf(modal) : { ...emptyForm, status: project ? firstOpen(project).id : form.status };
  const dirty = !!modal && (!!destination || form.title !== saved.title || form.description !== saved.description || form.due !== saved.due || form.status !== saved.status || JSON.stringify(form.subtasks) !== JSON.stringify(saved.subtasks) || !!stepDraft.trim());
  const stepsFailed = !!modal && modal !== 'new' && !!pending.get(modal.id)?.failed;

  useUnsavedWarning(dirty || stepsFailed);

  const reset = () => { setTarget(''); setStepDraft(''); setNotice(''); setNotStored(false); };
  const openNew = (projectId: string) => {
    const chosen = projects.find(p => p.id === projectId);
    // With its column from the start, or closing at once would ask about unsaved changes.
    setForm({ ...emptyForm, status: chosen ? firstOpen(chosen).id : '' });
    reset(); setNewTaskProject(projectId); setModal('new');
  };
  const openEdit = (task: Task) => { setForm(formOf(task)); reset(); setModal(task); };
  const close = () => { setConfirmClose(false); reset(); setModal(null); };

  const chooseProject = (id: string) => {
    if (modal === 'new') { setNewTaskProject(id); return; }
    const next = projects.find(p => p.id === id);
    if (!modal || !project || !next) return;
    const back = id === modal.projectId;
    setTarget(back ? '' : id);
    setForm(current => ({ ...current, status: back ? modal.status : columnInProject(project, next, current.status) }));
  };
  // The status of a task that moves is a column of the other project, so it has nothing to merge with.
  const merge = (base: Task, mine: TaskForm, latest: Task) => {
    if (!destination) return mergeTask(base, mine, latest);
    const merged = mergeTask(base, { ...mine, status: base.status }, latest);
    return { ...merged, form: { ...merged.form, status: mine.status } };
  };

  // Brings the open task up to date when it is changed or deleted elsewhere.
  useEffect(() => {
    if (!modal || modal === 'new' || moving.current) return;
    const latest = tasks.find(t => t.id === modal.id);
    if (!latest) {
      if (dirty) setNotice('This task was deleted or is no longer shared with you. Copy anything you need before closing.');
      else { close(); report.toast('That task is no longer available'); }
      return;
    }
    if (latest.version <= modal.version) return;
    const merged = merge(modal, form, latest);
    setForm(merged.form);
    setModal(latest);
    if (merged.clashes.length) setNotice(clashNotice(merged.clashes, online, synced));
  }, [tasks]);

  // The chosen project can be deleted, or become one that can only be viewed.
  useEffect(() => {
    if (!target || destination || !modal || modal === 'new') return;
    setTarget('');
    if (target === modal.projectId) return;
    setForm(current => ({ ...current, status: modal.status }));
    setNotice('The task can no longer be moved to the project you chose.');
  }, [target, destination, modal]);

  // The chosen column can be missing from another project, or be deleted while the dialog is open.
  useEffect(() => {
    if (!modal || !project || columnById(project, form.status)) return;
    const latest = modal === 'new' || destination ? undefined : tasks.find(t => t.id === modal.id);
    if (form.status && modal !== 'new' && form.status !== modal.status) setNotice('The column you chose was deleted.');
    setForm(current => ({ ...current, status: ((latest && columnById(project, latest.status)) ?? firstOpen(project)).id }));
  }, [modal, project, form.status]);

  // The text stays in the dialog, but is no longer shown as if it were saved.
  const keepText = () => {
    if (modal && modal !== 'new') {
      const kept = steps.snapshot().get(modal.id)?.base.subtasks;
      steps.forget(modal.id);
      if (kept) setModal(current => current && current !== 'new' && current.id === modal.id ? { ...current, subtasks: kept } : current);
    }
    setNotice(viewOnlyNotice);
  };
  const stepsNotSaved = (error: unknown) => { if (isViewOnly(error)) keepText(); else setNotStored(isStorageFailure(error)); };
  // Sub-tasks of an existing task are saved as soon as they change.
  const commitSteps = (next: Subtask[]) => {
    setForm(current => ({ ...current, subtasks: next }));
    if (!modal || modal === 'new' || JSON.stringify(next) === JSON.stringify(modal.subtasks)) return;
    setModal({ ...modal, subtasks: next });
    saveSteps(modal, next).catch(stepsNotSaved);
  };

  // Its fields are saved by now.
  const move = async (task: Task, to: Project, status: string) => {
    const from = home?.name;
    moving.current = true;
    try {
      const { undo } = await moveToProject(task, to.id, status);
      close();
      report.toast(`Moved to “${to.name}”`, () => void undo().catch(error => report.error(error, error instanceof TwoCopies ? `The task is back in “${from}”, but it may still be in “${to.name}” too.` : 'Undo failed. The time for it may have run out.')));
    } catch (error) {
      if (error instanceof TwoCopies) {
        close();
        report.error(error, `The task was copied to “${to.name}”, but it may still be in “${from}” too. Check both projects.`);
        return;
      }
      setModal(task);
      setForm({ ...formOf(task), status });
      if (isStorageFailure(error)) setNotStored(true);
      else setNotice(`${explain(error, 'The task could not be moved. Try again.')} Changes to its text and date are saved.`);
    } finally { moving.current = false; }
  };

  const save = async () => {
    if (!form.title.trim() || !modal || saving.current) return;
    const list = withDraft(form.subtasks, stepDraft).filter(s => s.title.trim());
    if (list.length > limits.subtasks) { setNotice(subtaskLimit); return; }
    saving.current = true;
    setBusy(true);
    report.clear();
    setNotice('');
    setNotStored(false);
    try {
      if (modal === 'new') {
        await createTask({ ...form, subtasks: list, title: form.title.trim(), projectId: newTaskProject });
        setModal(null);
      } else {
        let draft: TaskForm = { ...form, title: form.title.trim(), subtasks: list };
        let kept: Task | undefined;
        let base = modal;
        // The dialog can be ahead of the board list, never compare against the older one.
        const listed = tasksRef.current.find(t => t.id === modal.id);
        let latest = listed && listed.version > modal.version ? listed : modal;
        if (JSON.stringify(list) !== JSON.stringify(modal.subtasks) || stepsFailed) {
          latest = (await saveSteps(modal, list)) || latest;
          setStepDraft('');
        }
        for (let attempt = 0; ; attempt++) {
          const merged = merge(base, draft, latest);
          if (merged.clashes.length) { setForm(merged.form); setModal(latest); setNotice(clashNotice(merged.clashes, online, synced)); break; }
          draft = merged.form;
          try {
            const unchanged = draft.title === latest.title && draft.description === latest.description && draft.due === (latest.due || '');
            kept = destination && unchanged ? latest : await updateTask(latest.projectId, { ...draft, status: destination ? latest.status : draft.status, id: latest.id, version: latest.version });
            setStepDraft('');
            if (!destination) setModal(null);
            break;
          } catch (error) {
            if (!isConflict(error) || attempt >= 3) throw error;
            const newer = await getTask(latest.projectId, latest.id);
            if (!newer) throw error;
            base = latest;
            latest = newer;
          }
        }
        if (kept && destination) await move(kept, destination, draft.status);
      }
    } catch (error) {
      if (isStorageFailure(error)) setNotStored(true);
      else if (isViewOnly(error)) keepText();
      else setNotice(`${explain(error, 'Task could not be saved.')} Your edits are still here.`);
    }
    saving.current = false;
    setBusy(false);
  };

  const remove = async (task: Task) => {
    report.clear();
    try {
      const deletion = await deleteTask(task);
      setModal(null);
      report.toast('Task deleted', () => void deletion.undo().catch(error => report.error(error, 'Undo failed. The deletion window may have expired.')));
    } catch (error) { if (isStorageFailure(error)) setNotStored(true); else setNotice(explain(error, 'Task could not be deleted. Try again.')); }
  };

  const element = <>
    {modal && <TaskDialog key={modal === 'new' ? 'new' : modal.id} card={modal === 'new' ? undefined : modal.id} isNew={modal === 'new'} form={form} onForm={change => setForm(current => ({ ...current, ...change }))}
      stepDraft={stepDraft} onStepDraft={setStepDraft} onCommitSteps={commitSteps}
      stepsFailed={stepsFailed} onRetrySteps={() => { if (modal !== 'new') { setNotStored(false); steps.send(modal.id).catch(stepsNotSaved); } }}
      projects={projects.filter(p => !isReadOnly(p) || p === project)} project={project} onProject={chooseProject} readOnly={isReadOnly(home) || damaged} canDelete={!isReadOnly(home)}
      createdBy={modal !== 'new' && isShared(home) ? modal.createdBy : undefined}
      notice={notStored && failure ? <>{failureText(failure)} Your edits are still here. <span className="modal-notice-actions"><StorageActions keep={modal === 'new' ? undefined : modal.id} onDeleteFinished={onDeleteFinished}/></span></> : notice || dirty && home?.viewOnly && viewOnlyNotice || destination && isShared(destination) && `Everyone in “${destination.name}” will be able to read this task.` || damaged && 'This task is damaged, so it cannot be read or edited. You can still delete it.'}
      dirty={dirty} busy={busy} onSave={() => void save()} onClose={() => { if (dirty) setConfirmClose(true); else close(); }}
      onReset={() => { if (modal !== 'new') openEdit(modal); }}
      onDelete={() => { if (modal !== 'new') onConfirm({ title: 'Delete this task?', body: 'You can undo this for five seconds.', action: 'Delete task', onConfirm: () => void remove(modal) }); }}/>}
    {modal && confirmClose && <UnsavedChanges kind="task" canSave={!!form.title.trim()} onDiscard={close} onKeep={() => setConfirmClose(false)} onSave={() => { setConfirmClose(false); void save(); }}/>}
  </>;
  return { openNew, openEdit, element, projectId: (modal && home?.id) || '' };
}
