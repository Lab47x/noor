// Whether the sidebar is hidden. One store for the button in the sidebar, the button that brings it back in every
// header, the [ and Mod+\ shortcuts and the app menu, so they always agree. Kept across launches.
import { useSyncExternalStore } from 'react';

const KEY = 'noor-nosb';
let hidden = localStorage.getItem(KEY) === '1';
const subs = new Set<() => void>();

/** Below this width the sidebar is not a column but a panel that slides over the page (see app.css). */
const OVERLAY = '(max-width: 760px)';

export function setSidebarHidden(v: boolean) {
  hidden = v;
  localStorage.setItem(KEY, v ? '1' : '0');
  subs.forEach(s => s());
}

export function toggleSidebar() {
  if (window.matchMedia(OVERLAY).matches) { document.querySelector('.app')?.classList.toggle('sbopen'); return; }
  setSidebarHidden(!hidden);
  // Keep the keyboard where the person can still use it.
  requestAnimationFrame(() => {
    const target = hidden ? document.querySelector<HTMLElement>('.hdr .show-sb') : document.querySelector<HTMLElement>('.sb .hide-sb');
    if (document.activeElement && document.activeElement !== document.body && !document.activeElement.closest('.main .body')) target?.focus();
  });
}

export const useSidebarHidden = () => useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => hidden);
