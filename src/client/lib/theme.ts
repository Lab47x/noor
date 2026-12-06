// The app theme: dark (the default) or light. index.html applies the saved one before the first paint; this keeps
// the attribute, the saved choice and the desktop window's title bar in step.
import { useSyncExternalStore } from 'react';
import { desktop } from './platform';

export type Theme = 'dark' | 'light';
const subs = new Set<() => void>();
const current = (): Theme => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');

export function setTheme(next: Theme) {
  if (next === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  localStorage.setItem('noor-theme', next);
  desktop?.setTheme(next);
  subs.forEach(s => s());
}

export const toggleTheme = () => setTheme(current() === 'light' ? 'dark' : 'light');
export const useTheme = () => useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, current);

// The window starts with the theme it saw last; tell it the one this page shows.
desktop?.setTheme(current());
