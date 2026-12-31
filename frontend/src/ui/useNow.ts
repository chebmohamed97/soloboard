import { useEffect, useState } from 'react';

// The current time, for texts such as "5 min ago" that change while they are on screen.
export function useNow(interval = 20000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), interval); return () => clearInterval(timer); }, [interval]);
  return now;
}
