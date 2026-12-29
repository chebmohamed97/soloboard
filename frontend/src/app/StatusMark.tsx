import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Cloud } from 'lucide-react';
import type { SyncSignal } from './status';

// How long the arrow takes to rise once, as in app.css.
const rise = 1200;

// The cloud of the status row. The arrow finishes its rise before the dot comes
// back, and only a dot that follows an upload is animated.
export default function StatusMark({ signal }: { signal: SyncSignal }) {
  const [{ shown, isNew }, setMark] = useState({ shown: signal, isNew: false });
  const since = useRef(performance.now());
  useEffect(() => {
    if (signal === shown) return;
    const wait = shown === 'uploading' ? rise - (performance.now() - since.current) % rise : 0;
    const timer = setTimeout(() => {
      since.current = performance.now();
      setMark({ shown: signal, isNew: shown === 'uploading' && signal === 'synced' });
    }, wait);
    return () => clearTimeout(timer);
  }, [signal, shown]);
  return <span className="status-mark"><Cloud size={17}/>{shown === 'uploading' ? <i className="status-arrow"><ArrowUp size={12} strokeWidth={3.5}/></i> : <i className={`status-dot is-${shown} ${isNew ? 'is-new' : ''}`}/>}</span>;
}
