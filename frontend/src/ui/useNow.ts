import { useEffect, useState, useSyncExternalStore } from 'react';

// The current time, for texts such as "5 min ago" that change while they are on screen.
export function useNow(interval = 20000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), interval); return () => clearInterval(timer); }, [interval]);
  return now;
}

const readers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(reader: () => void) {
  if (!readers.size) timer = setInterval(() => readers.forEach(check => check()), 20000);
  readers.add(reader);
  return () => { readers.delete(reader); if (!readers.size) clearInterval(timer); };
}
// A text that depends on the time, such as the day. Renders only when it changes.
export const useClock = (read: () => string) => useSyncExternalStore(subscribe, read);
