import { Fragment, memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, MoreHorizontal, Trash2 } from 'lucide-react';
import { asShown, isFinished, splitPile } from '../domain/columns';
import { pause } from '../store/online';
import { DoneToggle, DueDate, initialsOf, isShared, QuickAdd, StepProgress } from '../tasks/tasks';
import type { TaskActions } from '../tasks/useTaskActions';
import type { Project, Status, Task } from '../domain/types';
import OlderTasks from './OlderTasks';
import { showMenu, useDismiss } from '../ui/useDismiss';
import { useStable } from '../ui/useStable';

const touch = window.matchMedia('(pointer: coarse)');
const subscribeTouch = (listener: () => void) => { touch.addEventListener('change', listener); return () => touch.removeEventListener('change', listener); };

type Handlers = {
  startDrag: (id: string) => void; stopDrag: () => void; drop: (id: string, status: Status, index: number) => void;
  hold: (id: string) => void; cancelHold: () => void; release: () => void;
  open: (task: Task) => void; closeMenu: () => void; toggleMenu: (id: string) => void; toggleSteps: (id: string) => void;
  toggleDone: (task: Task) => void; toggleStep: (task: Task, stepId: string, done: boolean) => void; askToDelete: (task: Task) => void;
};
// Renders again only when it changes, so `on` has to stay the same. position and count are its place among the
// cards of its column, and only given while the menu is open: otherwise a drop would change those below it too.
type CardProps = { task: Task; project: Project; readOnly: boolean; canDrag: boolean; hidden: boolean; busy: boolean; menuOpen: boolean; position: number; count: number; stepsOpen: boolean; on: Handlers };
const TaskCard = memo(function TaskCard({ task, project, readOnly, canDrag, hidden, busy, menuOpen, position, count, stepsOpen, on }: CardProps) {
  const creator = isShared(project) ? task.createdBy : '';
  const finished = isFinished(project, task.status);
  const act = (run: () => void) => () => { on.closeMenu(); run(); };
  const steps = task.subtasks.length > 0 && <ul className="card-steps" onClick={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}>{task.subtasks.map(step => <li key={step.id}><label className={step.done ? 'done' : ''}><input type="checkbox" checked={step.done} disabled={readOnly} onChange={e => on.toggleStep(task, step.id, e.target.checked)}/><span>{step.title}</span></label></li>)}</ul>;
  // Hidden, not removed: a removed card gets no dragend, and would stay away after a cancelled drag.
  return <div className={`task-card-shell ${menuOpen ? 'menu-open' : ''}`} hidden={hidden}>
    <div className={`task-card ${finished ? 'is-done' : ''}`} data-task-id={task.id} data-card={task.id} draggable={canDrag}
      onDragStart={e => { on.startDrag(task.id); e.dataTransfer.setData('taskId', task.id); e.dataTransfer.effectAllowed = 'move'; }}
      onDragEnd={on.stopDrag}
      onTouchStart={() => on.hold(task.id)}
      onTouchMove={on.cancelHold} onTouchCancel={on.cancelHold}
      onTouchEnd={on.release}
      onContextMenu={e => e.preventDefault()}
      onClick={() => on.open(task)}>
      <div className="task-card-head"><DoneToggle task={task} project={project} busy={busy} readOnly={readOnly} onToggle={() => on.toggleDone(task)}/><button type="button" className="task-title">{task.title}</button></div>
      {task.description && <span className="task-description">{task.description}</span>}
      {!finished && steps}
      {(creator || task.due || task.subtasks.length > 0) && <span className="task-meta"><DueDate task={task} finished={finished}/><StepProgress steps={task.subtasks} open={stepsOpen} onToggle={finished ? () => on.toggleSteps(task.id) : undefined}/>{creator && <span className="avatar" title={`Created by ${creator}`}>{initialsOf(creator)}</span>}</span>}
      {finished && stepsOpen && steps}
    </div>
    {!readOnly && <button type="button" className="icon-btn menu-btn task-more" aria-label={`Task actions for ${task.title}`} title="Task actions" aria-expanded={menuOpen} onClick={() => on.toggleMenu(task.id)}><MoreHorizontal size={16}/></button>}
    {menuOpen && <div className="pop-menu task-menu" ref={showMenu}>
      {project.columns.length > 1 && <strong>Move to</strong>}
      {project.columns.filter(column => column.id !== task.status).map(column => <button key={column.id} className={`color-${column.color}`} onClick={act(() => on.drop(task.id, column.id, column.done ? 0 : Infinity))}><i className="status-dot"/><span>{column.name}</span></button>)}
      {count > 1 && <>{project.columns.length > 1 && <hr/>}<button disabled={position === 0} onClick={act(() => on.drop(task.id, task.status, position - 1))}><ArrowUp size={14}/>Move up</button><button disabled={position === count - 1} onClick={act(() => on.drop(task.id, task.status, position + 1))}><ArrowDown size={14}/>Move down</button></>}
      {(project.columns.length > 1 || count > 1) && <hr/>}
      <button className="danger-text" onClick={act(() => on.askToDelete(task))}><Trash2 size={14}/>Delete</button>
    </div>}
  </div>;
});

// tasks are those of the project, in the stored order.
export default function Board({ project, tasks, readOnly, actions, onOpen }: { project: Project; tasks: Task[]; readOnly: boolean; actions: TaskActions; onOpen: (task: Task) => void }) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ status: Status; index: number } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // The finished tasks whose sub-tasks are shown. Other cards always show them.
  const [openSteps, setOpenSteps] = useState<string[]>([]);
  const holdTimer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  useDismiss(menu !== null, () => setMenu(null));
  useEffect(() => { pause(draggedId !== null); return () => pause(false); }, [draggedId]);
  const endDrag = () => { setDraggedId(null); setDropTarget(null); };
  const saving = useRef(false);
  // The preview stays until the move is saved, so that the card does not jump back in between.
  const drop = (id: string, status: Status, index: number) => { saving.current = true; void actions.place(id, status, index).finally(() => { saving.current = false; endDrag(); }); };
  const board = useRef<HTMLDivElement>(null);
  // Where a card dropped at this point would land: in the column there, or the one higher up when the point is below it.
  const targetAt = (x: number, y: number) => {
    const area = board.current?.getBoundingClientRect();
    if (!area || x < area.left || x > area.right || y < area.top) return null;
    const outside = (start: number, end: number, at: number) => Math.max(start - at, 0, at - end);
    const nearest = [...board.current!.querySelectorAll<HTMLElement>('.board-column')].map(element => {
      const box = element.getBoundingClientRect();
      return { element, dx: outside(box.left, box.right, x), dy: outside(box.top, box.bottom, y) };
    }).sort((a, b) => a.dx - b.dx || a.dy - b.dy)[0];
    // The gap between columns is 14px. Further away is the empty space next to the last one.
    if (!nearest || nearest.dx > 14) return null;
    const cards = [...nearest.element.querySelectorAll<HTMLElement>('.task-card')].filter(card => card.dataset.taskId !== draggedId);
    const index = cards.findIndex(card => { const box = card.getBoundingClientRect(); return y < box.top + box.height / 2; });
    return { status: nearest.element.dataset.status!, index: index < 0 ? cards.length : index };
  };
  // On the document, because a card can also be dropped below the board.
  useEffect(() => {
    if (!draggedId) return;
    const over = (e: DragEvent) => {
      if (saving.current) return;
      const next = targetAt(e.clientX, e.clientY);
      if (next) e.preventDefault();
      setDropTarget(current => current?.status === next?.status && current?.index === next?.index ? current : next);
    };
    const dropped = (e: DragEvent) => {
      const target = targetAt(e.clientX, e.clientY);
      if (!target || saving.current) return;
      e.preventDefault();
      drop(draggedId, target.status, target.index);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', dropped);
    return () => { document.removeEventListener('dragover', over); document.removeEventListener('drop', dropped); };
  });
  const cancelHold = () => { if (holdTimer.current !== null) window.clearTimeout(holdTimer.current); holdTimer.current = null; };

  const on: Handlers = useStable({
    startDrag: id => setDraggedId(id), stopDrag: () => { if (!saving.current) endDrag(); }, drop,
    hold: id => { holdTimer.current = window.setTimeout(() => { suppressClick.current = true; setMenu(id); }, 500); }, cancelHold,
    release: () => { cancelHold(); window.setTimeout(() => { suppressClick.current = false; }, 650); },
    open: task => { if (suppressClick.current) return; setMenu(null); onOpen(task); }, closeMenu: () => setMenu(null), toggleMenu: id => setMenu(menu === id ? null : id),
    toggleSteps: id => setOpenSteps(ids => ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]),
    toggleDone: actions.toggleDone, toggleStep: actions.toggleStep, askToDelete: actions.askToDelete,
  } satisfies Handlers);
  const canDrag = !useSyncExternalStore(subscribeTouch, () => touch.matches) && !readOnly;
  const taskCard = (task: Task, position: number, count: number) => {
    const menuOpen = menu === task.id && !readOnly;
    return <TaskCard task={task} project={project} readOnly={readOnly} canDrag={canDrag} hidden={dropTarget !== null && task.id === draggedId} busy={actions.toggling.includes(task.id)} menuOpen={menuOpen} position={menuOpen ? position : 0} count={menuOpen ? count : 0} stepsOpen={openSteps.includes(task.id)} on={on}/>;
  };

  // Without preventDefault, a file dropped here by accident would replace the app.
  return <div className="board-columns" ref={board} onDragOver={e => { if (!draggedId) e.preventDefault(); }} onDrop={e => e.preventDefault()}>{project.columns.map(col => {
    const colTasks = asShown(project, col.id, tasks.filter(t => t.status === col.id));
    const { top, older } = splitPile(project, col.id, colTasks);
    const ordered = colTasks.filter(t => t.id !== draggedId);
    const showPreview = tasks.some(t => t.id === draggedId) && dropTarget?.status === col.id;
    const targetIndex = showPreview ? Math.min(dropTarget.index, ordered.length) : -1;
    // A card dropped right above the pile is shown there, also while the pile is closed.
    const abovePile = top.filter(t => t.id !== draggedId).length;
    const preview = <div key="drop-preview" className="drop-preview" aria-hidden="true"/>;
    const draggedAt = colTasks.findIndex(t => t.id === draggedId);
    // start is the place of the first one in the column. The preview counts places without the dragged card.
    const cards = (list: Task[], start: number) => list.map((task, i) => {
      const at = start + i, index = draggedAt >= 0 && at > draggedAt ? at - 1 : at;
      return <Fragment key={task.id}>{at !== draggedAt && targetIndex !== abovePile && targetIndex === index && preview}{taskCard(task, at, colTasks.length)}</Fragment>;
    });
    return <section className={`board-column color-${col.color} ${showPreview ? 'is-drop-target' : ''}`} data-status={col.id} key={col.id}>
      <div className="column-heading"><i className="status-dot"/><h2>{col.name}</h2><span className="count">{colTasks.length}</span></div>
      <div className="column-cards">{cards(top, 0)}{targetIndex === abovePile && preview}{older.length > 0 && <OlderTasks count={older.length}>{() => <>{cards(older, top.length)}{targetIndex !== abovePile && targetIndex === ordered.length && preview}</>}</OlderTasks>}</div>
      {!readOnly && <QuickAdd key={project.id} label={`Add task to ${col.name}`} onAdd={title => actions.quickAdd(project.id, col.id, title)}/>}
    </section>;
  })}</div>;
}
