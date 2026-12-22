import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BudgetBar, budgetLevel } from './components/budget';
import { ErrorBox, Icon, Loading, Modal, ProjectMark, ToastProvider, Tooltips, tip } from './components/ui';
import { get, useApi } from './lib/api';
import { usd } from './lib/format';
import { desktop, keyName } from './lib/platform';
import { Link, href, navigate, parse, usePath, type Route } from './lib/router';
import { toggleSidebar, useSidebarHidden } from './lib/sidebar';
import { toggleTheme, useTheme } from './lib/theme';
import { AgentsView } from './views/Agents';
import { CharactersView } from './views/Characters';
import { InboxView } from './views/Inbox';
import { MediaView } from './views/Media';
import { ProjectView } from './views/Project';
import { ProjectsView, RunningView, ScriptsView } from './views/Lists';
import { RulesView } from './views/Rules';
import { SettingsView } from './views/Settings';
import { ThreadView } from './views/Thread';
import { NewThreadModal } from './views/NewThread';
import { NewWorkspaceModal, Welcome } from './views/Welcome';
import { COMING_SOON, VIDEO_ENABLED } from '../shared/domain';

export interface Workspace {
  id: string; slug: string; name: string; initials: string; color: string; role: string;
  /** The most Noor may spend on the person's own keys each month; null for no limit. */
  monthly_budget_usd: number | null; spent_this_month_usd: number;
  projects: { id: string; key: string; name: string; color: string; mode: string; live: boolean }[];
  counts: { working: number; needs_you: number };
  members: { id: string; display_name: string; initials: string; color: string; role: string }[];
}
interface Me { user: { id: string; display_name: string; initials: string; color: string; email: string }; workspaces: { slug: string; name: string; initials: string; color: string; role: string }[] }

const WsCtx = createContext<{ ws: Workspace; me: Me } | null>(null);
export const useWs = () => useContext(WsCtx)!;

const UI = { newThread: () => {}, cmdk: () => {} };
export const ui = UI;

export function App() {
  return <ToastProvider><Shell /></ToastProvider>;
}

function Shell() {
  const path = usePath();
  const route = parse(path);
  // A new install has no workspace yet: the first-run screen makes one.
  const setup = useApi<{ needed: boolean; sample: boolean }>('/api/setup');
  const me = useApi<Me>(setup.data && !setup.data.needed ? '/api/me' : null);
  const wsSlug = 'ws' in route ? route.ws : null;
  const ws = useApi<Workspace>(wsSlug ? `/api/workspaces/${wsSlug}` : null);

  useEffect(() => {
    if (route.name === 'home' && me.data?.workspaces[0]) navigate(href.inbox(me.data.workspaces[0].slug), true);
  }, [route.name, me.data]);

  const fail = setup.error || me.error;
  if (fail) return <div className="app"><main className="main" style={{ margin: 8 }}><ErrorBox error={fail} /></main></div>;
  if (setup.data?.needed) return <Welcome sampleAvailable={setup.data.sample} />;
  if (!me.data || (wsSlug && !ws.data && !ws.error)) return <div className="app"><aside className="sb" /><main className="main"><Loading /></main></div>;
  if (ws.error || !ws.data) return <div className="app"><aside className="sb" /><main className="main"><ErrorBox error={ws.error || { message: 'Workspace not found' }} /></main></div>;
  return (
    <WsCtx.Provider value={{ ws: ws.data, me: me.data }}>
      <Frame route={route} />
    </WsCtx.Provider>
  );
}

function Frame({ route }: { route: Route }) {
  const { ws } = useWs();
  const [cmdk, setCmdk] = useState(false);
  const [newThread, setNewThread] = useState(false);
  const [keys, setKeys] = useState(false);
  const nosb = useSidebarHidden();
  UI.newThread = () => setNewThread(true);
  UI.cmdk = () => setCmdk(true);
  const projectKey = route.name === 'project' ? route.key : route.name === 'thread' ? route.ref.split('-')[0] : null;
  const project = ws.projects.find(p => p.key === projectKey) || null;

  useKeyboard({ openCmdk: () => setCmdk(true), newThread: () => setNewThread(true), keys: () => setKeys(true), project });
  // Commands from the desktop app menu (macOS).
  useEffect(() => desktop?.onCommand(c => {
    if (c === 'toggle-sidebar') { if (!document.querySelector('.scrim')) toggleSidebar(); }
    else if (c === 'command-menu') setCmdk(true);
    else if (c === 'new-thread') setNewThread(true);
    else if (c === 'shortcuts') setKeys(true);
    else if (c === 'settings') navigate(href.page(ws.slug, 'settings'));
  }), [ws.slug]);

  let view;
  switch (route.name) {
    case 'inbox': view = <InboxView />; break;
    case 'running': view = <RunningView />; break;
    case 'projects': view = <ProjectsView />; break;
    case 'scripts': view = <ScriptsView />; break;
    case 'characters': view = <CharactersView />; break;
    case 'agents': view = <AgentsView />; break;
    case 'rules': view = <RulesView />; break;
    case 'settings': view = <SettingsView section={route.section} />; break;
    case 'media': view = <MediaView kind={route.kind} />; break;
    case 'project': view = project ? <ProjectView projectId={project.id} tab={route.tab} key={project.id} /> : <div className="empty">Project {route.key} not found.</div>; break;
    case 'thread': view = <ThreadView refId={route.ref} key={route.ref} />; break;
    default: view = <div className="empty">That page does not exist. <Link to={href.inbox(ws.slug)}>Go to the inbox</Link>.</div>;
  }

  return (
    <div className={`app${nosb ? ' nosb' : ''}`}>
      <Sidebar route={route} openCmdk={() => setCmdk(true)} newThread={() => setNewThread(true)} keys={() => setKeys(true)} />
      <main className="main" id="main">{view}</main>
      {cmdk && <CommandMenu onClose={() => setCmdk(false)} newThread={() => { setCmdk(false); setNewThread(true); }} project={project} />}
      <Tooltips />
      {newThread && <NewThreadModal onClose={() => setNewThread(false)} defaultProjectId={project?.id} />}
      {keys && <KeysModal onClose={() => setKeys(false)} />}
    </div>
  );
}

function Sidebar({ route, openCmdk, newThread, keys }: { route: Route; openCmdk: () => void; newThread: () => void; keys: () => void }) {
  const { ws, me } = useWs();
  const [menu, setMenu] = useState(false);
  const [newWs, setNewWs] = useState(false);
  const theme = useTheme();
  const nav = (name: string, icon: string, label: string, extra?: React.ReactNode, soon = false) => {
    const cur = route.name === name || (route.name === 'media' && name === `media/${route.kind}`);
    return <Link key={name} className={`nav${cur ? ' cur' : ''}${soon ? ' is-soon' : ''}`} to={`/w/${ws.slug}/${name}`} aria-current={cur ? 'page' : undefined}><span className="ico"><Icon name={icon} sm /></span><span>{label}</span>{extra}</Link>;
  };
  const curProject = route.name === 'project' ? route.key : route.name === 'thread' ? route.ref.split('-')[0] : null;
  const spent = ws.spent_this_month_usd, limit = ws.monthly_budget_usd;
  return (
    <aside className="sb" aria-label="Sidebar" onClick={e => { if ((e.target as HTMLElement).closest('a')) document.querySelector('.app')?.classList.remove('sbopen'); }}>
      <div className="sb-top">
        <button className="ws-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(m => !m)}>
          <span className="ws-logo" style={{ background: ws.color }}>{ws.initials}</span><span className="nr-truncate">{ws.name}</span><Icon name="chevron-down" sm />
        </button>
        <button className="ib" {...tip('Search and commands', ['Mod', 'K'])} onClick={openCmdk}><Icon name="search" sm /></button>
        <button className="ib" {...tip('New thread', ['C'])} onClick={newThread}><Icon name="square-pen" sm /></button>
      </div>
      {menu && (
        <div className="pop" role="menu" style={{ top: 44, left: 8 }} onMouseLeave={() => setMenu(false)}>
          <div className="gh">Workspaces</div>
          {me.workspaces.map(w => (
            <button key={w.slug} className={`it${w.slug === ws.slug ? ' on' : ''}`} role="menuitem" onClick={() => { setMenu(false); navigate(href.inbox(w.slug)); }}>
              <span className="ws-logo" style={{ background: w.color }}>{w.initials}</span>{w.name}<span className="k">{w.role}</span>
            </button>
          ))}
          <button className="it" role="menuitem" onClick={() => { setMenu(false); setNewWs(true); }}><Icon name="plus" sm />New workspace</button>
          <div className="sep" />
          <div className="gh">{me.user.display_name} on this computer</div>
        </div>
      )}
      {newWs && <NewWorkspaceModal onClose={() => setNewWs(false)} />}
      {nav('inbox', 'inbox', 'Inbox', ws.counts.needs_you ? <span className="cnt">{ws.counts.needs_you}</span> : null)}
      {nav('running', 'layers', 'Running', ws.counts.working ? <span className="cnt">{ws.counts.working}</span> : null)}
      <div className="sb-h">Workspace</div>
      {nav('projects', 'folder-kanban', 'Projects')}
      {nav('scripts', 'file-text', 'Scripts')}
      {nav('characters', 'users', 'Characters')}
      {nav('media/images', 'image', 'Image generation')}
      {nav('media/video', 'clapperboard', 'Video generation', VIDEO_ENABLED ? null : <span className="soon">{COMING_SOON}</span>, !VIDEO_ENABLED)}
      {nav('media/audio', 'audio-lines', 'Audio')}
      {nav('agents', 'bot', 'Agents')}
      {nav('rules', 'sliders-horizontal', 'Rules')}
      <div className="sb-h">Projects</div>
      {ws.projects.map(p => {
        const cur = curProject === p.key;
        const tab = route.name === 'project' ? route.tab : route.name === 'thread' ? 'threads' : null;
        return (
          <div key={p.id} style={{ display: 'contents' }}>
            <Link className={`nav${cur && tab === 'overview' ? ' cur' : ''}`} to={href.project(ws.slug, p.key)}>
              <ProjectMark color={p.color} mode={p.mode} /><span className="nr-truncate">{p.name}</span>{p.live && <span className="live-dot" title="Agents working" />}
            </Link>
            {cur && (['threads', 'script', 'storyboard', 'memory', 'rules'] as const).map(t => (
              <Link key={t} className={`nav sub${tab === t ? ' cur' : ''}`} to={href.project(ws.slug, p.key, t)}><span>{t[0].toUpperCase() + t.slice(1)}</span></Link>
            ))}
          </div>
        );
      })}
      <div className="sb-foot">
        {(limit || spent > 0) && (
          <Link className={`credits ${budgetLevel(spent, limit)}`} title="Spent on your own keys this month. Work your plans cover is not in it." to={href.page(ws.slug, 'settings/budget')}>
            <span>{limit ? `${usd(spent)} of ${usd(limit)}` : `${usd(spent)} this month`}</span><BudgetBar spent={spent} limit={limit} label="Monthly budget" />
          </Link>
        )}
        <div style={{ display: 'flex', gap: 2 }}>
          <Link className={`ib${route.name === 'settings' ? ' cur' : ''}`} aria-current={route.name === 'settings' ? 'page' : undefined} {...tip('Settings and accounts', ['Mod', ','])} to={href.page(ws.slug, 'settings')}><Icon name="settings" sm /></Link>
          <button className="ib" {...tip('Keyboard shortcuts', ['?'])} onClick={keys}><Icon name="keyboard" sm /></button>
          <button className="ib" {...tip(theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme')} onClick={toggleTheme}><Icon name={theme === 'light' ? 'moon' : 'sun'} sm /></button>
          <span className="grow" />
          <button className="ib hide-sb" {...tip('Hide sidebar', ['['])} onClick={toggleSidebar}><Icon name="panel-left" sm /></button>
        </div>
      </div>
    </aside>
  );
}

// ---- keyboard: Cmd/Ctrl+K, C, ?, [, G then a key, J/K and Enter on lists

function useKeyboard(a: { openCmdk: () => void; newThread: () => void; keys: () => void; project: { key: string } | null }) {
  const { ws } = useWs();
  const g = useRef<number | null>(null);
  const ref = useRef(a); ref.current = a;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.closest('input, textarea, select, [contenteditable=true]');
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current.openCmdk(); return; }
      // Mod+\ shows or hides the sidebar, and Mod+, opens Settings, even while typing. e.code is the key's place on
      // the keyboard, so these work on layouts where \ or [ needs another key.
      if (mod && e.code === 'Backslash' && !document.querySelector('.scrim')) { e.preventDefault(); toggleSidebar(); return; }
      if (mod && e.key === ',' && !document.querySelector('.scrim')) { e.preventDefault(); navigate(`/w/${ws.slug}/settings`); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.scrim')) return;
      if (g.current) {
        window.clearTimeout(g.current); g.current = null;
        const map: Record<string, string> = { i: 'inbox', r: 'running', p: 'projects', s: 'scripts', c: 'characters', a: 'agents', u: 'rules', m: 'media/images', ',': 'settings' };
        if (map[e.key]) { e.preventDefault(); navigate(`/w/${ws.slug}/${map[e.key]}`); }
        return;
      }
      if (e.key === 'g') { g.current = window.setTimeout(() => { g.current = null; }, 1200); return; }
      if (e.key === 'c') { e.preventDefault(); ref.current.newThread(); return; }
      if (e.key === '?') { e.preventDefault(); ref.current.keys(); return; }
      if (e.code === 'BracketLeft' && !e.shiftKey) { e.preventDefault(); toggleSidebar(); return; }
      if (e.key === 'j' || e.key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(document.querySelectorAll<HTMLElement>('#main [data-nav]'));
        if (!items.length) return;
        e.preventDefault();
        let i = items.findIndex(x => x.classList.contains('sel'));
        const d = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1;
        i = i < 0 ? (d > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, i + d));
        items.forEach(x => x.classList.remove('sel'));
        items[i].classList.add('sel'); items[i].scrollIntoView({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter') {
        const sel = document.querySelector<HTMLElement>('#main [data-nav].sel');
        if (sel?.dataset.nav) { e.preventDefault(); navigate(sel.dataset.nav); }
      }
      if (e.key === 'Escape') {
        const a = document.querySelector<HTMLAnchorElement>('.hdr .crumb a:last-of-type');
        if (a) { e.preventDefault(); a.click(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ws.slug]);
}

// ---- command menu

interface Cmd { group: string; label: string; icon: string; run: () => void; hint?: string }

function CommandMenu({ onClose, newThread, project }: { onClose: () => void; newThread: () => void; project: { key: string; name: string } | null }) {
  const { ws, me } = useWs();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const [found, setFound] = useState<{ projects: any[]; threads: any[]; characters: any[] }>({ projects: [], threads: [], characters: [] });
  useEffect(() => {
    if (!q.trim()) { setFound({ projects: [], threads: [], characters: [] }); return; }
    const t = setTimeout(() => { get(`/api/workspaces/${ws.slug}/search?q=${encodeURIComponent(q)}`).then(setFound, () => {}); }, 120);
    return () => clearTimeout(t);
  }, [q, ws.slug]);
  const go = (to: string) => () => { onClose(); navigate(to); };
  const items = useMemo<Cmd[]>(() => {
    const base: Cmd[] = [
      { group: 'Actions', label: 'New thread', icon: 'square-pen', run: newThread, hint: 'C' },
      { group: 'Actions', label: document.querySelector('.app.nosb') ? 'Show sidebar' : 'Hide sidebar', icon: 'panel-left', run: () => { onClose(); toggleSidebar(); }, hint: '[' },
      { group: 'Actions', label: document.documentElement.getAttribute('data-theme') === 'light' ? 'Switch to dark theme' : 'Switch to light theme', icon: document.documentElement.getAttribute('data-theme') === 'light' ? 'moon' : 'sun', run: () => { onClose(); toggleTheme(); } },
      ...(project ? [{ group: 'Actions', label: `Ask the coordinator in ${project.name}`, icon: 'messages-square', run: go(href.project(ws.slug, project.key)) }] : []),
      { group: 'Go to', label: 'Inbox', icon: 'inbox', run: go(href.inbox(ws.slug)), hint: 'G I' },
      { group: 'Go to', label: 'Running threads', icon: 'layers', run: go(href.running(ws.slug)), hint: 'G R' },
      { group: 'Go to', label: 'Projects', icon: 'folder-kanban', run: go(href.projects(ws.slug)), hint: 'G P' },
      { group: 'Go to', label: 'Characters', icon: 'users', run: go(href.page(ws.slug, 'characters')), hint: 'G C' },
      { group: 'Go to', label: 'Rules and presets', icon: 'sliders-horizontal', run: go(href.page(ws.slug, 'rules')), hint: 'G U' },
      { group: 'Go to', label: 'Agents', icon: 'bot', run: go(href.page(ws.slug, 'agents')), hint: 'G A' },
      { group: 'Go to', label: 'Settings: accounts and models', icon: 'settings', run: go(href.page(ws.slug, 'settings')), hint: `${keyName('Mod')} ,` },
      { group: 'Go to', label: 'Settings: media providers (images, narration, sound)', icon: 'settings', run: go(href.page(ws.slug, 'settings/media')) },
      { group: 'Go to', label: 'Settings: budget and spending', icon: 'circle-dollar', run: go(href.page(ws.slug, 'settings/budget')) },
      ...ws.projects.map(p => ({ group: 'Projects', label: p.name, icon: p.mode === 'animation' ? 'film' : 'image', run: go(href.project(ws.slug, p.key)), hint: p.key })),
      ...me.workspaces.filter(w => w.slug !== ws.slug).map(w => ({ group: 'Workspaces', label: `Switch to ${w.name}`, icon: 'layout-dashboard', run: go(href.inbox(w.slug)), hint: w.slug })),
    ];
    const ql = q.trim().toLowerCase();
    const filtered = ql ? base.filter(c => c.label.toLowerCase().includes(ql) || (c.hint || '').toLowerCase().includes(ql)) : base;
    const extra: Cmd[] = [
      ...found.threads.map((t: any) => ({ group: 'Threads', label: `${t.ref} ${t.title}`, icon: 'message-square', run: go(href.thread(ws.slug, t.ref)) })),
      ...found.characters.map((c: any) => ({ group: 'Characters', label: c.name, icon: 'user-round', run: go(href.page(ws.slug, 'characters')) })),
    ];
    return [...filtered, ...extra.filter(e => !filtered.some(f => f.label === e.label))];
  }, [q, found, ws, me, project]);
  useEffect(() => setI(0), [q]);
  let lastGroup = '';
  return (
    <div className="scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command menu">
        <div className="ctx"><span>{ws.name}</span>{project && <span>{project.name}</span>}</div>
        <input autoFocus placeholder="Type a command or search threads, projects, characters…" value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setI(x => Math.min(items.length - 1, x + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setI(x => Math.max(0, x - 1)); }
            if (e.key === 'Enter') { e.preventDefault(); items[i]?.run(); }
            if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }} aria-label="Command" />
        <div className="res" role="listbox">
          {!items.length && <div className="empty" style={{ padding: 24 }}>Nothing matches.</div>}
          {items.map((c, idx) => {
            const head = c.group !== lastGroup ? <div className="gh">{c.group}</div> : null;
            lastGroup = c.group;
            return (
              <div key={`${c.group}-${idx}-${c.label}`} style={{ display: 'contents' }}>
                {head}
                <button className={`it${idx === i ? ' on' : ''}`} role="option" aria-selected={idx === i} onMouseEnter={() => setI(idx)} onClick={c.run}>
                  <span className="ico"><Icon name={c.icon} sm /></span><span className="nr-truncate">{c.label}</span>{c.hint && <span className="k">{c.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="foot"><span>↑↓ to move</span><span>↵ to run</span><span>Esc to close</span></div>
      </div>
    </div>
  );
}

function KeysModal({ onClose }: { onClose: () => void }) {
  // An empty string between keys reads "or".
  const rows: [string, string[]][] = [
    ['Command menu', ['Mod', 'K']], ['New thread', ['C']], ['Move in a list', ['J', 'K']], ['Open', ['↵']], ['Back', ['Esc']],
    ['Go to inbox', ['G', 'I']], ['Go to running', ['G', 'R']], ['Go to projects', ['G', 'P']], ['Go to characters', ['G', 'C']],
    ['Go to rules', ['G', 'U']], ['Settings', ['Mod', ',']], ['Send or approve', ['Mod', '↵']], ['Show or hide the sidebar', ['[', '', 'Mod', '\\']], ['Shortcuts', ['?']],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <div className="keys">{rows.map(([l, k]) => <span key={l} style={{ display: 'contents' }}><span>{l}</span><span>{k.map((x, i) => x ? <kbd className="kbd" key={i}>{keyName(x)}</kbd> : <span className="or" key={i}>or</span>)}</span></span>)}</div>
    </Modal>
  );
}
