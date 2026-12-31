import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { NotebookPen, Plus, Search } from 'lucide-react';
import { columnById, finishedIn } from '../domain/columns';
import ProjectMark from '../projects/ProjectMark';
import { workspaceId } from '../store';
import { StatusPill } from '../tasks/tasks';
import { findNotes } from '../notes/notes';
import type { Note, Project, Task } from '../domain/types';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

type Props = {
  projects: Project[];
  tasks: Task[];
  notes: Note[];
  // Where a new task goes, if one can be added.
  addTo?: Project;
  // Whether it was saved. What was typed stays if not.
  onAdd: (title: string) => Promise<boolean>;
  onOpen: (task: Task) => void;
  onOpenNote: (note: Note) => void;
  onOpenProject: (id: string) => void;
};

export default memo(function SearchBox({ projects, tasks, notes, addTo, onAdd, onOpen, onOpenNote, onOpenProject }: Props) {
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(0);
  const area = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const adding = useRef(false);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) setActive(false); };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); input.current?.focus(); setActive(true); }
      if (event.key === 'Escape') setActive(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, []);
  const title = search.trim();
  const found = useMemo(() => {
    const query = title.toLowerCase();
    if (!query) return { projects: [], tasks: [], notes: [] };
    const byId = new Map(projects.map(p => [p.id, p]));
    return {
      projects: projects.filter(p => p.name.toLowerCase().includes(query)).slice(0, 4),
      tasks: tasks.filter(t => t.title.toLowerCase().includes(query) || t.description.toLowerCase().includes(query) || byId.get(t.projectId)?.name.toLowerCase().includes(query))
        // What was typed is more likely to be meant if it is in the title.
        .sort((a, b) => Number(b.title.toLowerCase().includes(query)) - Number(a.title.toLowerCase().includes(query)) || a.title.localeCompare(b.title)).slice(0, 8),
      notes: findNotes(notes, query, 4),
    };
  }, [projects, tasks, notes, title]);

  const leave = () => { setSearch(''); setActive(false); input.current?.blur(); };
  const add = async () => {
    if (adding.current) return;
    adding.current = true;
    if (await onAdd(title)) setSearch(current => current.trim() === title ? '' : current);
    adding.current = false;
  };
  const finished = finishedIn(projects);
  const results = [
    ...found.projects.map(project => {
      const open = tasks.filter(t => t.projectId === project.id && !finished(t)).length;
      return { key: project.id, className: '', select: () => { leave(); onOpenProject(project.id); }, content: <><ProjectMark project={project}/><span className="copy"><b>{project.name}</b><small>{project.id === workspaceId ? 'Tasks without a project' : 'Project'}{open > 0 && ` · ${open} open`}</small></span></> };
    }),
    ...found.tasks.map(task => {
      const project = projects.find(p => p.id === task.projectId);
      return { key: task.id, className: '', select: () => { leave(); onOpen(task); }, content: <><span className="copy"><b>{task.title}</b><small>{project?.name || 'Project'}</small></span><StatusPill column={project && columnById(project, task.status)}/></> };
    }),
    ...found.notes.map(note => ({ key: note.id, className: '', select: () => { leave(); onOpenNote(note); }, content: <><NotebookPen size={16}/><span className="copy"><b>{note.title}</b><small>Note</small></span></> })),
  ];
  if (title && addTo) results.push({ key: 'add', className: results.length ? 'search-add' : '', select: () => void add(), content: <><Plus size={16}/><span className="copy"><b>Add “{title}”</b><small>New task in {addTo.name}</small></span><kbd>↵</kbd></> });

  const open = active && !!title, label = addTo ? 'Search or add a task' : 'Search tasks and notes';
  // The list can become shorter while it is open, for example through sync.
  const selected = Math.min(index, results.length - 1);
  return <div className="search-area" ref={area}>
    <label className="search-box"><Search size={16}/><input ref={input} role="combobox" aria-label={label} placeholder={label} value={search} maxLength={500} onFocus={() => setActive(true)} onChange={e => { setSearch(e.target.value); setIndex(0); setActive(true); }} aria-expanded={open} aria-controls="search-results" aria-activedescendant={open && results.length ? `search-${selected}` : undefined} onKeyDown={e => {
      if (!open || !results.length || e.nativeEvent.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setIndex((selected + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length); }
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); results[selected].select(); }
    }}/><kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd></label>
    {open && <div className="search-results" id="search-results" role="listbox" aria-label="Results">{results.length ? results.map((result, i) => <button className={`search-result ${result.className}`} id={`search-${i}`} key={result.key} role="option" tabIndex={-1} aria-selected={i === selected} onMouseEnter={() => setIndex(i)} onClick={result.select}>{result.content}</button>) : <p>Nothing found</p>}</div>}
  </div>;
});
