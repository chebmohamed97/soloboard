import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

// The finished tasks below the newest ones: a pile of cards on the board, a line in the list.
// The children make the tasks, which are only there while it is open.
export default function OlderTasks({ count, asRow = false, children }: { count: number; asRow?: boolean; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = <button type="button" className={asRow ? 'older-row' : 'older-pile'} aria-expanded={open} onClick={() => setOpen(!open)}><span><ChevronRight size={14}/>{count} older tasks</span></button>;
  return <>{asRow ? <li>{button}</li> : button}{open && children()}</>;
}
