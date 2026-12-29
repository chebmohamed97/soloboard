import { useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { textParts } from './links';

export function GrowingTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const grow = () => {
      const element = ref.current!;
      // Measuring makes it small for a moment, which would scroll a long text to somewhere else.
      const scrolled: [Element, number][] = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) if (parent.scrollTop) scrolled.push([parent, parent.scrollTop]);
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
      for (const [parent, top] of scrolled) parent.scrollTop = top;
    };
    grow();
    // The lines break elsewhere at another width.
    window.addEventListener('resize', grow);
    return () => window.removeEventListener('resize', grow);
  }, [props.value]);
  return <textarea ref={ref} rows={1} {...props}/>;
}

type LinkedTextProps = { label: string; placeholder: string; maxLength: number; value: string; fixed: boolean; onChange: (value: string) => void };

// Shows links that can be opened while the text is not being edited.
export function LinkedText({ label, placeholder, maxLength, value, fixed, onChange }: LinkedTextProps) {
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  // Where to continue in the text after clicking on it.
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!editing || caret.current === null) return;
    const textarea = area.current!.querySelector('textarea')!;
    textarea.focus();
    textarea.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [editing]);
  const edit = (at: number) => { if (fixed) return; caret.current = at; setEditing(true); };
  const editAtClick = (view: HTMLElement) => {
    const selection = window.getSelection();
    // Selecting text to copy it is not editing.
    if (selection && !selection.isCollapsed && view.contains(selection.anchorNode)) return;
    if (!selection?.anchorNode || !view.contains(selection.anchorNode)) { edit(value.length); return; }
    const before = document.createRange();
    before.setStart(view, 0);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    edit(before.toString().length);
  };
  const parts = textParts(value);
  return <div ref={area}>{!editing && parts.some(part => part.href)
    ? <div className="description-view" role="group" aria-label={fixed ? label : `${label}. Press Enter to edit`} tabIndex={fixed ? undefined : 0}
      onClick={e => { if (!(e.target as HTMLElement).closest('a')) editAtClick(e.currentTarget); }}
      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget && !e.ctrlKey && !e.metaKey) { e.preventDefault(); edit(value.length); } }}>
      {parts.map((part, i) => part.href ? <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a> : part.text)}
    </div>
    // Going to another window and back continues the editing.
    : <GrowingTextarea className="description-input" aria-label={label} placeholder={placeholder} value={value} maxLength={maxLength} onFocus={() => setEditing(true)} onBlur={e => { if (document.activeElement !== e.currentTarget) setEditing(false); }} onChange={e => onChange(e.target.value)}/>}</div>;
}
