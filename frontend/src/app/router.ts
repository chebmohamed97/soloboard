import { useEffect, useState } from 'react';
import { workspaceId } from '../store';

// Each page has its own address, so reloading, bookmarks and back/forward keep
// you where you are. A new page path also has to be allowed in infra/Caddyfile.
const namedPages = ['my-tasks', 'notes', 'data', 'install', 'about', 'privacy'];
export type View = 'board' | 'list';
// page is 'home', 'my-tasks', 'notes', 'data', 'install', 'about', 'privacy' or a project id.
export type Route = { page: string; view: View };

// The Workspace is a place to write tasks down, so it opens as a list.
const usualView = (page: string): View => page === workspaceId ? 'list' : 'board';

function readRoute(): Route {
  const { pathname, search } = window.location;
  const project = pathname.match(/^\/projects\/([A-Za-z0-9_-]+)$/)?.[1];
  const page = project ?? namedPages.find(name => pathname === `/${name}`) ?? 'home';
  const view = new URLSearchParams(search).get('view');
  return { page, view: view === 'list' || view === 'board' ? view : usualView(page) };
}

function pathOf({ page, view }: Route) {
  if (page === 'home') return '/';
  if (namedPages.includes(page)) return `/${page}`;
  return `/projects/${encodeURIComponent(page)}${view === usualView(page) ? '' : `?view=${view}`}`;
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
    // The view stays the same from project to project, but not into or out of the Workspace.
    if (!change.view && usualView(next.page) !== usualView(current.page)) next.view = usualView(next.page);
    const path = pathOf(next);
    if (path !== window.location.pathname + window.location.search) window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    setRoute(next);
    // Another page starts at its top. The browser itself restores the position on back and forward.
    if (!replace && next.page !== current.page) window.scrollTo(0, 0);
  };
  return [route, navigate] as const;
}
