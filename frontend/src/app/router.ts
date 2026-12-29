import { useEffect, useState } from 'react';

// Each page has its own address, so reloading, bookmarks and back/forward keep
// you where you are. A new page path also has to be allowed in infra/Caddyfile.
const namedPages = ['my-tasks', 'notes', 'data', 'install', 'about'];
export type View = 'board' | 'list';
// page is 'home', 'my-tasks', 'notes', 'data', 'install', 'about' or a project id.
export type Route = { page: string; view: View };

function readRoute(): Route {
  const { pathname, search } = window.location;
  const project = pathname.match(/^\/projects\/([A-Za-z0-9_-]+)$/)?.[1];
  const page = project ?? namedPages.find(name => pathname === `/${name}`) ?? 'home';
  return { page, view: new URLSearchParams(search).get('view') === 'list' ? 'list' : 'board' };
}

function pathOf({ page, view }: Route) {
  if (page === 'home') return '/';
  if (namedPages.includes(page)) return `/${page}`;
  return `/projects/${encodeURIComponent(page)}${view === 'list' ? '?view=list' : ''}`;
}

export function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onPopState = () => setRoute(readRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  // replace is for redirects and view switches, which should not add a history entry.
  const navigate = (change: Partial<Route>, replace = false) => {
    const current = readRoute(), next = { ...current, ...change };
    const path = pathOf(next);
    if (path !== window.location.pathname + window.location.search) window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    setRoute(next);
    // Another page starts at its top. The browser itself restores the position on back and forward.
    if (!replace && next.page !== current.page) window.scrollTo(0, 0);
  };
  return [route, navigate] as const;
}
