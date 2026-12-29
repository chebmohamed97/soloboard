import { flushSync } from 'react-dom';

export type Theme = 'light' | 'dark';
const themeKey = 'soloboard-theme';

// Follows the device until the person picks a theme themselves.
export function initialTheme(): Theme {
  let stored: string | null = null;
  try { stored = localStorage.getItem(themeKey); } catch { /* storage is unavailable */ }
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
export const applyTheme = (theme: Theme) => { document.documentElement.dataset.theme = theme; };
export const saveTheme = (theme: Theme) => { try { localStorage.setItem(themeKey, theme); } catch { /* applies until the page is closed */ } };

// Light spreads over the page from the button when turned on, and shrinks back into it when turned off.
export function switchTheme(theme: Theme, button: Element, render: () => void) {
  const update = () => { applyTheme(theme); flushSync(render); };
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { update(); return; }
  const { left, top, width, height } = button.getBoundingClientRect();
  const x = left + width / 2, y = top + height / 2;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const spread = [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`];
  const turningOn = theme === 'light';
  const transition = document.startViewTransition(update);
  transition.ready.then(() => {
    const animation = document.documentElement.animate({ clipPath: turningOn ? spread : spread.reverse() }, {
      duration: 600, easing: 'ease-in-out', fill: 'forwards',
      pseudoElement: `::view-transition-${turningOn ? 'new' : 'old'}(root)`,
    });
    // Otherwise it would still clip the page the next time.
    return transition.finished.then(() => animation.cancel());
  }).catch(() => { /* the browser skipped the animation; the theme has changed anyway */ });
}
