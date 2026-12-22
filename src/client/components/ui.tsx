// Shared UI pieces built on the Noor design system (tokens.css, noor.css, app.css, noor-ds.js).
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEPICTION_LABEL, STATUS_LABEL, THREAD_GROUPS, uiState, type Depiction, type ThreadStatus, type UiState } from '../../shared/domain';
import { rel } from '../lib/format';
import { isMac, keyName } from '../lib/platform';
import { Link, href, navigate } from '../lib/router';
import { toggleSidebar } from '../lib/sidebar';

declare global {
  interface Window { Noor: { icon(n: string, o?: { size?: 'sm'; label?: string; className?: string }): string; stateIcon(s: string, o?: { progress?: number; label?: string | false }): string; icons: Record<string, string> } }
}

// Lucide icons (ISC) the app needs on top of the design system's subset.
const EXTRA_ICONS: Record<string, string> = {
  'triangle-alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  'volume-2': '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6a1.4 1.4 0 0 1-1 .4H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/>',
  'list-checks': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  'circle-dollar': '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/>',
  'upload': '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  'lock': '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  'shield': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  'terminal': '<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
};
let extended = false;
function ensureIcons() { if (!extended && window.Noor) { Object.assign(window.Noor.icons, EXTRA_ICONS); extended = true; } }

export function Icon({ name, sm, label }: { name: string; sm?: boolean; label?: string }) {
  ensureIcons();
  return <span className="icw" style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: window.Noor.icon(name, { size: sm ? 'sm' : undefined, label }) }} />;
}

export function StateIcon({ state, progress, label }: { state: UiState | 'planned'; progress?: number; label?: string | false }) {
  return <span style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: window.Noor.stateIcon(state, { progress, label }) }} />;
}

export function Pill({ status, blocked, label }: { status: ThreadStatus; blocked?: boolean; label?: string }) {
  const s = uiState(status, blocked);
  return <span className={`nr-pill nr-pill--${s}`}><StateIcon state={s} label={false} />{label || (s === 'blocked' ? 'Blocked' : STATUS_LABEL[status])}</span>;
}

export function AgentAvatar({ abbrev, color, name, lg }: { abbrev?: string | null; color?: string | null; name?: string | null; lg?: boolean }) {
  return <span className={`ag${lg ? ' lg' : ''}`} style={{ background: color || '#7d8fe0' }} title={name || 'Agent'}>{abbrev || 'Ag'}</span>;
}

export function UserAvatar({ initials, color, name, lg }: { initials?: string | null; color?: string | null; name?: string | null; lg?: boolean }) {
  return <span className={`av${lg ? ' lg' : ''}`} style={{ background: color || '#d8973c' }} title={name || ''}>{initials || '?'}</span>;
}

const DEP: Partial<Record<Depiction, [string, string]>> = {
  no_face: ['', 'user-round'], silhouette: [' nr-guard--shadow', 'user-round'], light_only: [' nr-guard--light', 'sun'], offscreen: [' nr-guard--never', 'eye-off'],
};
export function DepictionBadge({ depiction, showFull }: { depiction: Depiction; showFull?: boolean }) {
  const d = DEP[depiction];
  if (!d) return showFull ? <span className="dimmer">{DEPICTION_LABEL.full}</span> : null;
  return <span className={`nr-guard${d[0]}`}><Icon name={d[1]} />{DEPICTION_LABEL[depiction]}</span>;
}

export function ProjectMark({ color, mode, size = 16 }: { color: string; mode: string; size?: number }) {
  return <span className="pico" style={{ width: size, height: size, background: color + '22', color }}><Icon name={mode === 'animation' ? 'film' : 'image'} sm /></span>;
}

/**
 * Props for an icon-only control: its name for screen readers, and a tooltip with its shortcut (see <Tooltips />).
 * keys are the keycaps in order: ['Mod', 'K'] is pressed together (Mod is Command on a Mac, Control elsewhere),
 * ['G', 'I'] one after the other.
 */
export function tip(label: string, keys?: string[]) {
  const chord = keys && (keys.length === 1 || keys[0] === 'Mod');
  return {
    'aria-label': label, 'data-tip': label, 'data-keys': keys?.map(keyName).join(' ') || undefined,
    'aria-keyshortcuts': chord ? keys!.map(k => k === 'Mod' ? (isMac ? 'Meta' : 'Control') : k).join('+') : undefined,
  };
}

export function Header({ crumbs, mid, right }: { crumbs: ReactNode[]; mid?: ReactNode; right?: ReactNode }) {
  return (
    <header className="hdr">
      {/* Shown when the sidebar is hidden, and on narrow windows where the sidebar slides over the page. */}
      <button className="ib show-sb" {...tip('Show sidebar', ['['])} onClick={toggleSidebar}><Icon name="panel-left" sm /></button>
      <nav className="crumb" aria-label="Breadcrumb">
        {crumbs.map((c, i) => (
          <span key={i} style={{ display: 'contents' }}>
            {i > 0 && <span className="sep">›</span>}
            {i === crumbs.length - 1 ? <b>{c}</b> : c}
          </span>
        ))}
      </nav>
      {mid}
      <div className="hdr-r">{right}</div>
    </header>
  );
}

/**
 * One tooltip for the whole app: any element with data-tip shows it on hover or keyboard focus, with the keys from
 * data-keys drawn as keycaps. Shown below the element, or above when there is no room.
 */
export function Tooltips() {
  const [t, setT] = useState<{ label: string; keys: string[]; x: number; y: number; above: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer = 0, el: HTMLElement | null = null, warm = 0;
    const hide = () => { window.clearTimeout(timer); el = null; setT(null); };
    const show = (target: HTMLElement, delay: number) => {
      window.clearTimeout(timer);
      el = target;
      timer = window.setTimeout(() => {
        if (el !== target || !target.isConnected) return;
        const r = target.getBoundingClientRect();
        const above = r.bottom + 40 > window.innerHeight;
        setT({ label: target.dataset.tip || '', keys: (target.dataset.keys || '').split(' ').filter(Boolean), x: r.left + r.width / 2, y: above ? r.top - 6 : r.bottom + 6, above });
        warm = Date.now();
      }, delay);
    };
    const over = (e: Event) => {
      const target = (e.target as HTMLElement).closest?.<HTMLElement>('[data-tip]');
      if (target === el) return;
      if (!target) { if (el) hide(); return; }
      // Focus shows a tooltip only when it came from the keyboard, not after a click.
      if (e.type === 'focusin' && !target.matches(':focus-visible')) return;
      show(target, Date.now() - warm < 600 ? 0 : e.type === 'focusin' ? 200 : 500);
    };
    const out = (e: PointerEvent) => { if (el && !el.contains(e.relatedTarget as Node)) { hide(); warm = Date.now(); } };
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('keydown', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);
  // Keep it inside the window.
  useEffect(() => {
    const box = ref.current;
    if (!box || !t) return;
    const w = box.offsetWidth;
    box.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, t.x - w / 2))}px`;
  }, [t]);
  if (!t) return null;
  return (
    <div ref={ref} className="nr-tooltip app-tip" role="tooltip" style={{ top: t.y, transform: t.above ? 'translateY(-100%)' : undefined }}>
      {t.label}{t.keys.length > 0 && <span className="nr-keys">{t.keys.map((k, i) => <kbd className="nr-kbd" key={i}>{k}</kbd>)}</span>}
    </div>
  );
}

/**
 * A small audio player in the app's own style, used in place of the browser's, which looks different on every
 * computer and ignores the app theme. durationMs fills in the length before the file loads (lists load no audio
 * until play).
 */
export function AudioPlayer({ src, durationMs, label = 'recording', wide }: { src: string; durationMs?: number | null; label?: string; wide?: boolean }) {
  const a = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [d, setD] = useState(durationMs ? durationMs / 1000 : 0);
  const [failed, setFailed] = useState(false);
  const len = d || (durationMs ? durationMs / 1000 : 0);
  const fmt = (x: number) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  const seek = (to: number) => { const el = a.current; if (el && len) { el.currentTime = Math.max(0, Math.min(len, to)); setT(el.currentTime); } };
  const onBar = (e: React.PointerEvent<HTMLSpanElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    seek((document.documentElement.dir === 'rtl' ? 1 - f : f) * len);
  };
  useEffect(() => { setT(0); setPlaying(false); setFailed(false); }, [src]);
  return (
    <span className={`aplayer${wide ? ' wide' : ''}${failed ? ' failed' : ''}`}>
      <audio ref={a} src={src} preload={durationMs ? 'none' : 'metadata'}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setT(0); }}
        onTimeUpdate={e => setT(e.currentTarget.currentTime)}
        onLoadedMetadata={e => { const x = e.currentTarget.duration; if (Number.isFinite(x)) setD(x); }}
        onDurationChange={e => { const x = e.currentTarget.duration; if (Number.isFinite(x)) setD(x); }}
        onError={() => { setFailed(true); setPlaying(false); }} />
      <button type="button" className="ib sm" disabled={failed} {...tip(failed ? `This ${label} can't be played` : playing ? `Pause ${label}` : `Play ${label}`)}
        onClick={() => { const el = a.current; if (!el) return; if (el.paused) el.play().catch(() => setFailed(!!el.error)); else el.pause(); }}>
        <Icon name={failed ? 'triangle-alert' : playing ? 'pause' : 'play'} sm />
      </button>
      <span className="bar" role="slider" tabIndex={0} aria-label={`Position in ${label}`} aria-valuemin={0} aria-valuemax={Math.round(len)} aria-valuenow={Math.round(t)} aria-valuetext={fmt(t)}
        onPointerDown={onBar} onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); seek(t + (e.key === 'ArrowRight' ? 5 : -5)); } }}>
        <i style={{ width: len ? `${Math.min(100, (t / len) * 100)}%` : 0 }} />
      </span>
      <span className="mono tm">{failed ? "Can't play" : `${fmt(t)}${len ? ` / ${fmt(len)}` : ''}`}</span>
    </span>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export const Loading = () => <div className="empty">Loading…</div>;
export function ErrorBox({ error }: { error: { message: string; status?: number } }) {
  return <div className="empty">{error.status === 501 ? 'Sign-in is not set up for this deployment yet.' : error.message}</div>;
}

// ---- threads

export interface ThreadRowData {
  id: string; ref: string; title: string; status: ThreadStatus; progress: number; updated_at: string; blocked: boolean;
  project_key: string; project_name: string; agent_abbrev: string | null; agent_color: string | null; agent_name: string | null;
  last_activity: string | null; pending_decisions: number; wait_reason: string;
}

export function ThreadRow({ t, ws, showProject, selected }: { t: ThreadRowData; ws: string; showProject?: boolean; selected?: boolean }) {
  const s = uiState(t.status, t.blocked);
  const to = href.thread(ws, t.ref);
  return (
    <div className={`row${selected ? ' sel' : ''}`} data-nav={to} data-href={to} onClick={e => { if (!(e.target as HTMLElement).closest('a,button')) navigate(to); }}>
      <StateIcon state={s} progress={t.progress / 100} />
      <span className="id mono">{t.ref}</span>
      <Link className="ttl" to={to}>{t.title}{showProject && <small>{t.project_name}</small>}</Link>
      <span className="act">{t.pending_decisions ? `${t.pending_decisions} decision${t.pending_decisions > 1 ? 's' : ''} waiting` : t.blocked ? 'Waiting on other threads' : t.wait_reason || t.last_activity || ''}</span>
      <span className="meta">
        {t.status === 'working' && <span className="pbar"><i style={{ width: `${t.progress}%` }} /></span>}
        <AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} />
      </span>
      <span className="when">{rel(t.updated_at)}</span>
    </div>
  );
}

export function ThreadList({ threads, ws, showProject, selected }: { threads: ThreadRowData[]; ws: string; showProject?: boolean; selected?: string }) {
  if (!threads.length) return <Empty>No threads yet. Ask the coordinator, or press <span className="kbd">C</span> to start one.</Empty>;
  return <>{THREAD_GROUPS.map(g => {
    const rows = threads.filter(t => g.statuses.includes(t.status));
    if (!rows.length) return null;
    return (
      <div key={g.key}>
        <div className="grp"><StateIcon state={g.key} /><span>{g.label}</span><span className="n">{rows.length}</span></div>
        {rows.map(t => <ThreadRow key={t.id} t={t} ws={ws} showProject={showProject} selected={selected === t.id} />)}
      </div>
    );
  })}</>;
}

export function ThreadBoard({ threads, ws, showProject }: { threads: ThreadRowData[]; ws: string; showProject?: boolean }) {
  return (
    <div className="board">
      {THREAD_GROUPS.map(g => {
        const rows = threads.filter(t => g.statuses.includes(t.status));
        return (
          <section className="col" key={g.key} aria-label={g.label}>
            <div className="col-h"><StateIcon state={g.key} /><span>{g.label}</span><span className="n">{rows.length}</span></div>
            {rows.map(t => (
              <div className="card" key={t.id} data-href={href.thread(ws, t.ref)} onClick={() => navigate(href.thread(ws, t.ref))}>
                <div className="top"><StateIcon state={uiState(t.status, t.blocked)} progress={t.progress / 100} /><span className="mono">{t.ref}</span><span className="grow" /><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} /></div>
                <Link className="t" to={href.thread(ws, t.ref)}>{t.title}</Link>
                {t.status === 'working' && <span className="pbar" style={{ width: '100%' }}><i style={{ width: `${t.progress}%` }} /></span>}
                <div className="bot"><span className="nr-truncate">{showProject ? t.project_name : t.agent_name}</span><span className="grow" /><span>{rel(t.updated_at)}</span></div>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function Counts({ threads }: { threads: ThreadRowData[] }) {
  return <>{THREAD_GROUPS.slice(0, 3).map(g => {
    const n = threads.filter(t => g.statuses.includes(t.status)).length;
    return n ? <span className="chip" key={g.key}><StateIcon state={g.key} />{n} {g.label.toLowerCase()}</span> : null;
  })}</>;
}

// ---- toasts

interface Toast { id: number; title: string; body?: string; kind?: 'error' | 'ok' }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = ++n.current;
    setToasts(ts => [...ts.slice(-3), { ...t, id }]);
    setTimeout(() => setToasts(ts => ts.filter(x => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map(t => (
          <div className="toast" key={t.id} role={t.kind === 'error' ? 'alert' : 'status'}>
            <Icon name={t.kind === 'error' ? 'triangle-alert' : 'check'} sm />
            <div className="tt"><b>{t.title}</b>{t.body && <span>{t.body}</span>}</div>
            <button className="ib sm" aria-label="Dismiss" onClick={() => setToasts(ts => ts.filter(x => x.id !== t.id))}><Icon name="x" sm /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---- modal

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dialog.current) return;
      const visible = [...document.querySelectorAll('.modal[role="dialog"]')].filter(el => el.getClientRects().length);
      if (visible.at(-1) !== dialog.current) return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialog} className="modal" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} style={wide ? { width: 'min(720px, 100%)' } : undefined}>
        <div className="mh">{title}<span className="grow" /><button className="ib sm" {...tip('Close', ['Esc'])} onClick={onClose}><Icon name="x" sm /></button></div>
        <div className="mb">{children}</div>
        {footer && <div className="mf">{footer}</div>}
      </div>
    </div>
  );
}

/** Markdown subset used by memory files (headings, lists, bold, italics, code). */
export function Markdown({ src }: { src: string }) {
  const out: ReactNode[] = [];
  let list: ReactNode[] = [];
  const inline = (t: string, k: string) => {
    const parts = t.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
    return parts.map((p, i) => p.startsWith('**') ? <b key={k + i}>{p.slice(2, -2)}</b> : p.startsWith('*') && p.length > 2 ? <i key={k + i}>{p.slice(1, -1)}</i> : p.startsWith('`') ? <code key={k + i}>{p.slice(1, -1)}</code> : p);
  };
  const flush = () => { if (list.length) { out.push(<ul key={'u' + out.length}>{list}</ul>); list = []; } };
  src.split('\n').forEach((line, i) => {
    if (/^- /.test(line)) { list.push(<li key={i}>{inline(line.slice(2), 'l' + i)}</li>); return; }
    flush();
    if (/^## /.test(line)) out.push(<h2 key={i}>{inline(line.slice(3), 'h' + i)}</h2>);
    else if (/^# /.test(line)) out.push(<h1 key={i}>{inline(line.slice(2), 'h' + i)}</h1>);
    else if (line.trim()) out.push(<p key={i}>{inline(line, 'p' + i)}</p>);
  });
  flush();
  return <div className="md">{out}</div>;
}
