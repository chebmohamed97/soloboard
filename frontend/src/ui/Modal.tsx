import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { growFromCard, shrinkToCard } from './cardMotion';

const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]';
// Only the dialog on top reacts to the keyboard.
const openDialogs: HTMLElement[] = [];
export const isDialogOpen = () => openDialogs.length > 0;

// `card` is the data-card of what the dialog shows in full.
export default function Modal({ label, card, className = '', role = 'dialog', onClose, children }: { label: string; card?: string; className?: string; role?: 'dialog' | 'alertdialog'; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!card) return;
    const element = panel.current!, stop = growFromCard(card, element);
    return () => { stop?.(); shrinkToCard(card, element); };
  }, [card]);
  useEffect(() => {
    const element = panel.current!;
    const opener = document.activeElement as HTMLElement | null;
    openDialogs.push(element);
    if (!element.contains(document.activeElement)) (element.querySelector<HTMLElement>('[data-autofocus]') ?? element).focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== element || event.isComposing) return;
      if (event.key === 'Escape' && !event.repeat) { event.stopImmediatePropagation(); close.current(); }
      if (event.key !== 'Tab') return;
      const items = [...element.querySelectorAll<HTMLElement>(focusable)].filter(item => item.offsetParent !== null);
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], current = document.activeElement;
      if (!element.contains(current)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && (current === first || current === element)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && current === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      openDialogs.splice(openDialogs.indexOf(element), 1);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className={`modal ${className}`} ref={panel} role={role} aria-modal="true" aria-label={label} tabIndex={-1}>{children}</div>
  </div>;
}

// `first` is something to do before confirming. It is on the left of the row of buttons.
export type Confirmation = { title: string; body: ReactNode; action: string; onConfirm: () => void; extra?: ReactNode; first?: ReactNode };

export function ConfirmDialog({ title, body, action, onConfirm, extra, first, onClose }: Confirmation & { onClose: () => void }) {
  return <Modal label={title} className="modal-small" role="alertdialog" onClose={onClose}>
    <h2>{title}</h2>
    <p className="modal-copy">{body}</p>
    {extra}
    <div className="modal-footer">{first}<button className="outline-btn" data-autofocus onClick={onClose}>Cancel</button><button className="danger-btn" onClick={() => { onClose(); onConfirm(); }}>{action}</button></div>
  </Modal>;
}
