import { useEffect, useRef } from 'react';

// Closes an open menu on Escape or a press anywhere else. The ... buttons are
// excluded so their own click handler can toggle the menu.
export function useDismiss(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => { if (!(event.target as Element).closest('.pop-menu, .menu-btn')) close.current(); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close.current(); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [open]);
}
export const showMenu = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });
