// Minimal path router (no dependency): /w/:ws/..., history API, <Link>.
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

const subs = new Set<() => void>();
window.addEventListener('popstate', () => subs.forEach(s => s()));
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  subs.forEach(s => s());
  document.querySelector('.main .body')?.scrollTo?.(0, 0);
}
const subscribe = (l: () => void) => { subs.add(l); return () => subs.delete(l); };
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname);

export type Route =
  | { name: 'home' }
  | { name: 'inbox' | 'running' | 'projects' | 'characters' | 'scripts' | 'agents' | 'rules'; ws: string }
  | { name: 'settings'; ws: string; section: 'accounts' | 'media' | 'connectors' }
  | { name: 'media'; ws: string; kind: 'images' | 'video' | 'audio' }
  | { name: 'project'; ws: string; key: string; tab: 'overview' | 'threads' | 'script' | 'storyboard' | 'memory' | 'rules' }
  | { name: 'thread'; ws: string; ref: string }
  | { name: 'notfound' };

const PROJECT_TABS = ['threads', 'script', 'storyboard', 'memory', 'rules'] as const;

export function parse(path: string): Route {
  const p = path.replace(/\/+$/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (!p.length) return { name: 'home' };
  if (p[0] !== 'w' || !p[1]) return { name: 'notfound' };
  const ws = p[1];
  const [a, b, c] = p.slice(2);
  if (!a) return { name: 'inbox', ws };
  if (['inbox', 'running', 'projects', 'characters', 'scripts', 'agents', 'rules'].includes(a) && !b) return { name: a as 'inbox', ws };
  if (a === 'settings' && !c) {
    if (!b) return { name: 'settings', ws, section: 'accounts' };
    if (b === 'media' || b === 'connectors') return { name: 'settings', ws, section: b };
  }
  if (a === 'media' && (b === 'images' || b === 'video' || b === 'audio')) return { name: 'media', ws, kind: b };
  if (a === 'p' && b) {
    if (!c) return { name: 'project', ws, key: b, tab: 'overview' };
    if ((PROJECT_TABS as readonly string[]).includes(c)) return { name: 'project', ws, key: b, tab: c as 'threads' };
  }
  if (a === 't' && b) return { name: 'thread', ws, ref: b };
  return { name: 'notfound' };
}

export const href = {
  inbox: (ws: string) => `/w/${ws}/inbox`,
  running: (ws: string) => `/w/${ws}/running`,
  projects: (ws: string) => `/w/${ws}/projects`,
  project: (ws: string, key: string, tab?: string) => `/w/${ws}/p/${key}${tab && tab !== 'overview' ? '/' + tab : ''}`,
  thread: (ws: string, ref: string) => `/w/${ws}/t/${ref}`,
  page: (ws: string, name: string) => `/w/${ws}/${name}`,
};

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={go} {...rest} />;
}
