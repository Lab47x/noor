import { useState } from 'react';
import { useWs } from '../App';
import { Counts, Empty, ErrorBox, Header, Icon, Loading, Modal, ProjectMark, ThreadBoard, ThreadList, UserAvatar, useToast, type ThreadRowData } from '../components/ui';
import { ApiError, invalidate, post, useApi } from '../lib/api';
import { dateShort, duration, rel, usd } from '../lib/format';
import { Link, href, navigate } from '../lib/router';
import { MODE_LABEL, PROJECT_MODES, PROJECT_STATUS_LABEL, modeComingSoon, type ProjectMode, type ProjectStatus } from '../../shared/domain';

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string, string?][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, l, i]) => <button key={v} className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => onChange(v)}>{i && <Icon name={i} sm />}{l}</button>)}
    </div>
  );
}

export function useView(key: string) {
  const [v, setV] = useState<'list' | 'board'>(() => (localStorage.getItem(key) as 'list' | 'board') || 'list');
  return [v, (x: 'list' | 'board') => { localStorage.setItem(key, x); setV(x); }] as const;
}

// ---- running: every open thread in the workspace

export function RunningView() {
  const { ws } = useWs();
  const { data, error } = useApi<ThreadRowData[]>(`/api/workspaces/${ws.slug}/threads`);
  const [view, setView] = useView('noor-view-running');
  const open = (data || []).filter(t => t.status !== 'resolved');
  return (
    <>
      <Header crumbs={['Running']} mid={<Seg label="View" value={view} onChange={setView} options={[['list', 'List', 'list'], ['board', 'Board', 'square-kanban']]} />} />
      <div className="subbar"><Counts threads={open} /><span className="grow" /><span className="dimmer hide-sm" style={{ fontSize: 12.5 }}>All open threads across projects</span></div>
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : view === 'board' ? <ThreadBoard threads={open} ws={ws.slug} showProject /> : <ThreadList threads={open} ws={ws.slug} showProject />}
      </div>
    </>
  );
}

// ---- projects

interface ProjectRow {
  id: string; key: string; name: string; name_native: string; color: string; mode: ProjectMode; status: ProjectStatus; aspect_ratio: string;
  target_duration_s: number | null; target_date: string | null; budget_usd: number | null; spent_usd: number; dub_count: number; subtitle_count: number;
  preset_name: string; lead_name: string | null; lead_initials: string | null; lead_color: string | null; thread_count: number; working_count: number; resolved_count: number;
}

export function ProjectsView() {
  const { ws } = useWs();
  const { data, error } = useApi<ProjectRow[]>(`/api/workspaces/${ws.slug}/projects`);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Header crumbs={['Projects']} right={ws.role !== 'viewer' && <button className="btn sm" onClick={() => setCreating(true)}><Icon name="plus" sm />New project</button>} />
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No projects yet. Start one to get a coordinator and project memory.</Empty> : (
          <table className="tbl">
            <thead><tr><th>Project</th><th>Status</th><th>Mode</th><th>Rules</th><th className="hide-sm">Length</th><th className="hide-sm">Languages</th><th>Threads</th><th className="hide-sm">Lead</th><th className="hide-sm">Target</th><th style={{ textAlign: 'right' }}>Spend</th></tr></thead>
            <tbody>
              {data.map(p => (
                <tr key={p.id} className="r" data-nav={href.project(ws.slug, p.key)} onClick={() => navigate(href.project(ws.slug, p.key))}>
                  <td><Link className="pn" to={href.project(ws.slug, p.key)}><ProjectMark color={p.color} mode={p.mode} />{p.name}<span className="mono dimmer" style={{ fontWeight: 400 }}>{p.key}</span></Link></td>
                  <td><span className={`nr-pill nr-pill--${p.status === 'delivered' ? 'done' : p.working_count ? 'working' : 'queued'}`}>{PROJECT_STATUS_LABEL[p.status]}</span></td>
                  <td className="dim">{MODE_LABEL[p.mode]}</td>
                  <td className="dim">{p.preset_name}</td>
                  <td className="dim hide-sm">{duration(p.target_duration_s)}</td>
                  <td className="dim hide-sm">{1 + p.dub_count} audio · {p.subtitle_count} subs</td>
                  <td className="dim">{p.working_count ? `${p.working_count} working · ` : ''}{p.thread_count}</td>
                  <td className="hide-sm">{p.lead_name && <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><UserAvatar initials={p.lead_initials} color={p.lead_color} name={p.lead_name} />{p.lead_name}</span>}</td>
                  <td className="dim hide-sm">{dateShort(p.target_date)}</td>
                  <td className="num dim">{usd(p.spent_usd)}{p.budget_usd !== null ? <span className="dimmer"> / {usd(p.budget_usd)}</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {creating && <NewProjectModal onClose={() => setCreating(false)} />}
    </>
  );
}

function NewProjectModal({ onClose }: { onClose: () => void }) {
  const { ws } = useWs();
  const toast = useToast();
  const presets = useApi<{ id: string; name: string; description: string; is_default: boolean }[]>(`/api/workspaces/${ws.slug}/presets`);
  const [f, setF] = useState({ name: '', key: '', mode: 'stills_audio' as ProjectMode, preset_id: '', source_language: 'en', aspect_ratio: '16:9', budget_usd: '', description: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF(x => ({ ...x, [k]: v, ...(k === 'name' && !x.key ? {} : {}) }));
  const autoKey = f.name.replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(w => w && !/^(the|a|an|of|and)$/i.test(w)).map(w => w[0]).join('').toUpperCase().slice(0, 4) || '';
  const key = f.key || (autoKey.length >= 2 ? autoKey : (f.name.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase()));
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      await post(`/api/workspaces/${ws.slug}/projects`, { ...f, key, preset_id: f.preset_id || undefined, budget_usd: f.budget_usd.trim() === '' ? null : Number(f.budget_usd) });
      toast({ title: `Created ${f.name}`, body: 'The coordinator is ready in the project chat.' });
      invalidate(); onClose(); navigate(href.project(ws.slug, key));
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return (
    <Modal title="New project" onClose={onClose} wide
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!f.name.trim() || !/^[A-Z][A-Z0-9]{1,5}$/.test(key) || busy} onClick={submit}>Create project</button></>}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 12 }}>
        <div className="field"><label htmlFor="np-name">Name</label><input id="np-name" className="inp" autoFocus value={f.name} onChange={e => set('name', e.target.value)} placeholder="The Lighthouse Keeper" /></div>
        <div className="field"><label htmlFor="np-key">Key</label><input id="np-key" className="inp mono" value={key} onChange={e => set('key', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} title="Thread ids start with this, like LHK-12" /></div>
      </div>
      <div className="field" style={{ marginTop: 12 }}><label htmlFor="np-desc">What is it?</label><textarea id="np-desc" className="inp" value={f.description} onChange={e => set('description', e.target.value)} placeholder="One or two sentences for every thread to read." /></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 12 }}>
        <div className="field"><label htmlFor="np-mode">Mode</label><select id="np-mode" className="inp" value={f.mode} onChange={e => set('mode', e.target.value)}>{PROJECT_MODES.map(m => <option key={m} value={m} disabled={modeComingSoon(m)}>{MODE_LABEL[m]}{modeComingSoon(m) ? ' (coming soon)' : ''}</option>)}</select></div>
        <div className="field"><label htmlFor="np-preset">Rule preset</label><select id="np-preset" className="inp" value={f.preset_id} onChange={e => set('preset_id', e.target.value)}>
          <option value="">Workspace default</option>{(presets.data || []).map(p => <option key={p.id} value={p.id}>{p.name}{p.is_default ? ' (default)' : ''}</option>)}</select></div>
        <div className="field"><label htmlFor="np-ar">Aspect ratio</label><select id="np-ar" className="inp" value={f.aspect_ratio} onChange={e => set('aspect_ratio', e.target.value)}>{['16:9', '9:16', '1:1', '4:5', '21:9'].map(a => <option key={a}>{a}</option>)}</select></div>
        <div className="field"><label htmlFor="np-lang">Source language</label><select id="np-lang" className="inp" value={f.source_language} onChange={e => set('source_language', e.target.value)}>{[['en', 'English'], ['ar', 'Arabic'], ['ur', 'Urdu'], ['id', 'Indonesian'], ['tr', 'Turkish'], ['fr', 'French'], ['es', 'Spanish']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="np-budget">Budget (USD)</label><input id="np-budget" className="inp" type="number" min={0} step="any" placeholder="No limit of its own" title="The most Noor may spend on your own keys for this project. Work your plans cover is not counted." value={f.budget_usd} onChange={e => set('budget_usd', e.target.value)} /></div>
      </div>
      <p className="dimmer" style={{ fontSize: 12.5, marginBottom: 0 }}>Depiction, music, source review and approval gates come from the preset. You can override them per project later. AI never generates Quran recitation in any project.</p>
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}

// ---- scripts across projects

interface ScriptRow { id: string; version: number; title: string; status: string; language: string; source_ref: string | null; updated_at: string; project_key: string; project_name: string; project_color: string; scene_count: number; words: number }

export function ScriptsView() {
  const { ws } = useWs();
  const { data, error } = useApi<ScriptRow[]>(`/api/workspaces/${ws.slug}/scripts`);
  const pill = (s: string) => ({ locked: 'done', in_review: 'review', draft: 'working', superseded: 'queued' } as Record<string, string>)[s] || 'queued';
  const label = (s: string) => ({ locked: 'Locked', in_review: 'In review', draft: 'Draft', superseded: 'Superseded' } as Record<string, string>)[s] || s;
  return (
    <>
      <Header crumbs={['Scripts']} />
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No scripts yet. Ask a project's coordinator for a script.</Empty> : (
          <table className="tbl">
            <thead><tr><th>Script</th><th>Project</th><th>Status</th><th className="hide-sm">Sources</th><th>Scenes</th><th className="hide-sm">Words</th><th>Updated</th></tr></thead>
            <tbody>
              {data.map(s => (
                <tr key={s.id} className="r" data-nav={href.project(ws.slug, s.project_key, 'script')} onClick={() => navigate(href.project(ws.slug, s.project_key, 'script'))}>
                  <td><Link className="pn" to={href.project(ws.slug, s.project_key, 'script')}><Icon name="file-text" sm />{s.title}<span className="dimmer mono" style={{ fontWeight: 400 }}>v{s.version}</span></Link></td>
                  <td><span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><span className="pdot" style={{ background: s.project_color }} />{s.project_name}</span></td>
                  <td><span className={`nr-pill nr-pill--${pill(s.status)}`}>{label(s.status)}</span></td>
                  <td className="dim hide-sm">{s.source_ref || '—'}</td>
                  <td className="dim">{s.scene_count}</td>
                  <td className="dim hide-sm">{s.words}</td>
                  <td className="dim">{rel(s.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
