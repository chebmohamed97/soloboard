import { useRef, useState } from 'react';

// The same functions on every render, so that what they are handed to can skip
// rendering. Each call goes to the latest one, so they are for events only: what
// is called while rendering would not show that its answer has changed.
export function useStable<T extends Record<string, (...args: never[]) => unknown>>(functions: T): T {
  const latest = useRef(functions);
  latest.current = functions;
  return useState(() => Object.fromEntries(Object.keys(functions).map(key => [key, (...args: never[]) => latest.current[key](...args)])) as T)[0];
}
