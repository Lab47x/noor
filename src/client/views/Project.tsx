import { useEffect, useRef, useState } from 'react';
import { useWs } from '../App';
import { RecNeed, RecordModal, type MissingLine } from '../components/Recording';
import { AssetTile } from '../components/thread';
import { AgentAvatar, AudioPlayer, DepictionBadge, Empty, ErrorBox, Header, Icon, Loading, Markdown, Modal, ProjectMark, StateIcon, ThreadBoard, ThreadList, Counts, UserAvatar, useToast, type ThreadRowData } from '../components/ui';
import { ApiError, invalidate, mediaUrl, patch, post, put, request, useApi } from '../lib/api';
import { duration, lang, ms, rel, usd } from '../lib/format';
import { Link, href } from '../lib/router';
import { COMING_SOON, DEPICTION_LABEL, MODE_LABEL, PROJECT_STATUS_LABEL, VIDEO_COMING_SOON, modeComingSoon, uiState, type Depiction, type ProjectMode, type ProjectStatus, type ThreadStatus } from '../../shared/domain';
import { GATES, GATE_LABEL, MUSIC_LABEL, MUSIC_SETTINGS, type Gate, type MusicSetting, type RuleOverrides, type RuleSet } from '../../shared/rules';
import { Seg, useView } from './Lists';
import { RendersPanel } from './Renders';
import { Spend } from './Spend';
import { TimingEditor } from './TimingEditor';
import { MotionGuide } from './MotionGuide';
import { FilmPlayer } from './FilmPlayer';
import { ScenePlayer } from './ScenePlayer';
import { LineModal, SceneAmbience, ScriptImportForm, ScriptTextModal, ShotEditor, type EditableLine } from './ScriptEditor';

type Tab = 'overview' | 'threads' | 'script' | 'storyboard' | 'memory' | 'rules';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['threads', 'Threads'], ['script', 'Script'], ['storyboard', 'Storyboard'], ['memory', 'Memory'], ['rules', 'Rules']];

export interface ProjectDetail {
  id: string; key: string; name: string; name_native: string; description: string; source_note: string; color: string; mode: ProjectMode; status: ProjectStatus;
  target_duration_s: number | null; aspect_ratio: string; source_language: string; dub_languages: string[]; subtitle_languages: string[];
  rule_overrides: RuleOverrides; instructions: string; budget_usd: number; spent_usd: number; target_date: string | null;
  style_name: string | null; style_token: string | null; lead_name: string | null; lead_initials: string | null; lead_color: string | null;
  preset_id: string; preset_name: string; preset_rules: RuleSet; role: string; rules: RuleSet;
  cast: { id: string; name: string; name_native: string; role: string; depiction: Depiction; token: string | null; palette: string[] }[];
  memory: { path: string; version: number; updated_by_kind: string; updated_at: string }[];
  gates: { gate: Gate; status: string; answered_by: string | null; answered_at: string | null }[];
  imported_music: { id: string; license_credit: string | null; duration_ms: number | null; created_at: string }[];
  readiness: { ready: boolean; blockers: MissingLine[]; warnings: string[]; script: { status: string; title: string } | null; shots: { total: number; ready: number } };
}

export function ProjectView({ projectId, tab }: { projectId: string; tab: Tab }) {
  const { ws } = useWs();
  const { data: p, error } = useApi<ProjectDetail>(`/api/projects/${projectId}`);
  if (error) return <><Header crumbs={['Project']} /><ErrorBox error={error} /></>;
  if (!p) return <><Header crumbs={['Project']} /><Loading /></>;
  const tabs = (
    <nav className="tabs" aria-label="Project views">
      {TABS.map(([t, l]) => <Link key={t} className={`tab${t === tab ? ' cur' : ''}`} to={href.project(ws.slug, p.key, t)} aria-current={t === tab ? 'page' : undefined}>{l}</Link>)}
    </nav>
  );
  const crumbs = [<Link to={href.projects(ws.slug)}>Projects</Link>, <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><ProjectMark color={p.color} mode={p.mode} />{p.name}</span>];
  const render = <RenderButton p={p} />;
  switch (tab) {
    case 'threads': return <ThreadsTab p={p} crumbs={crumbs} tabs={tabs} />;
    case 'script': return <><Header crumbs={crumbs} mid={tabs} right={render} /><ScriptTab p={p} /></>;
    case 'storyboard': return <><Header crumbs={crumbs} mid={tabs} right={render} /><StoryboardTab p={p} /></>;
    case 'memory': return <><Header crumbs={crumbs} mid={tabs} /><MemoryTab p={p} /></>;
    case 'rules': return <><Header crumbs={crumbs} mid={tabs} /><div className="body"><div style={{ padding: '24px clamp(16px,3.5vw,48px) 60px', maxWidth: 900 }}><RulesSection p={p} /></div></div></>;
    default: return <><Header crumbs={crumbs} mid={tabs} right={render} /><Overview p={p} /></>;
  }
}

function RenderButton({ p }: { p: ProjectDetail }) {
  const { ws } = useWs();
  const toast = useToast();
  const n = p.readiness.blockers.length;
  if (n) return <Link className="btn sm warnbtn" to={href.project(ws.slug, p.key, 'script')} title={`Render blocked: ${n} recitation line${n === 1 ? ' needs' : 's need'} a recording`}><Icon name="mic" sm />Render blocked</Link>;
  const go = async () => {
    try { await post(`/api/projects/${p.id}/renders`, {}); toast({ title: 'Rendering started', body: 'Follow it under Renders on the Overview.' }); invalidate(); }
    catch (e) { toast({ title: 'Render blocked', body: (e as ApiError).message, kind: 'error' }); }
  };
  return <button className="btn sm" onClick={go} disabled={p.role === 'viewer'}><Icon name="film" sm />Render</button>;
}

// ---- overview + coordinator chat

function Overview({ p }: { p: ProjectDetail }) {
  const { ws } = useWs();
  const threads = useApi<ThreadRowData[]>(`/api/projects/${p.id}/threads`);
  const open = (threads.data || []).filter(t => t.status !== 'resolved');
  const langs = [p.source_language, ...p.dub_languages.filter(l => l !== p.source_language)];
  const nOv = Object.keys(p.rule_overrides || {}).length;
  return (
    <div className="body split">
      <div>
        <div style={{ padding: '28px clamp(16px,3.5vw,48px) 60px', maxWidth: 900 }}>
          <div className="pj-head">
            <ProjectMark color={p.color} mode={p.mode} size={36} />
            <div className="pj-title"><h1 className="t-story-title" style={{ margin: 0, color: 'var(--ink-1)' }}>{p.name}</h1><div className="dimmer">{p.source_note ? `${p.source_note} · ` : ''}{p.key}</div></div>
            {p.name_native && <div className="ar" lang={p.source_language}>{p.name_native}</div>}
          </div>
          {p.description && <p className="lead" style={{ marginTop: 14 }}>{p.description}</p>}
          <div className="prop-row">
            <span className={`nr-pill nr-pill--${p.status === 'delivered' ? 'done' : 'working'}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
            <span className="chip" title={modeComingSoon(p.mode) ? VIDEO_COMING_SOON : undefined}><Icon name={p.mode === 'animation' ? 'film' : 'image'} sm />{MODE_LABEL[p.mode]}{modeComingSoon(p.mode) && <span className="soon">{COMING_SOON}</span>}</span>
            <span className="chip"><Icon name="clock" sm />{duration(p.target_duration_s)}</span>
            <span className="chip">{p.aspect_ratio}</span>
            <span className="chip" title={langs.map(lang).join(', ')}><Icon name="languages" sm />{lang(p.source_language)}{langs.length > 1 ? ` + ${langs.length - 1} dub${langs.length === 2 ? '' : 's'}` : ''}{p.subtitle_languages.length ? ` · ${p.subtitle_languages.length} subtitles` : ''}</span>
            <Link className="chip btnish" to={href.project(ws.slug, p.key, 'rules')}><Icon name="sliders-horizontal" sm />{p.preset_name}{nOv ? ` + ${nOv} override${nOv === 1 ? '' : 's'}` : ''}</Link>
            <span className="chip"><Icon name="music" sm />Music: {MUSIC_LABEL[p.rules.music]}</span>
            {p.style_name && <span className="chip"><Icon name="wand-sparkles" sm />{p.style_name}</span>}
            {p.lead_name && <span className="chip"><UserAvatar initials={p.lead_initials} color={p.lead_color} name={p.lead_name} />{p.lead_name}</span>}
            <span className="chip"><Icon name="circle-dollar" sm />{usd(p.spent_usd)} of {usd(p.budget_usd)}</span>
          </div>

          <Readiness p={p} />
          <RendersPanel projectId={p.id} projectName={p.name} />
          <Spend projectId={p.id} role={p.role} />

          {p.instructions && <><h2 className="t2">Instructions for every thread</h2><div className="instr">{p.instructions}</div></>}

          <h2 className="t2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Threads <span className="dimmer" style={{ fontWeight: 400 }}>{threads.data ? `${open.length} open` : ''}</span>
            <Link className="btn ghost sm" style={{ marginLeft: 'auto' }} to={href.project(ws.slug, p.key, 'threads')}>All threads</Link></h2>
          <div className="mini">{threads.data ? (open.length ? <ThreadList threads={open.slice(0, 10)} ws={ws.slug} /> : <Empty>No open threads. Ask the coordinator for work.</Empty>) : <Loading />}</div>

          {p.cast.length > 0 && <>
            <h2 className="t2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Cast<Link className="btn ghost sm" style={{ marginLeft: 'auto' }} to={href.page(ws.slug, 'characters')}>Characters</Link></h2>
            <div className="mini">{p.cast.map(c => (
              <div className="row" key={c.id} style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto auto' }}>
                <span style={{ display: 'inline-flex', gap: 3 }}>{c.palette.slice(0, 2).map((x, i) => <span key={i} className="pdot" style={{ background: x, width: 10, height: 10 }} />)}</span>
                <span className="ttl">{c.name}<small>{c.role}</small></span>
                <DepictionBadge depiction={c.depiction} showFull />
                <span className="mono dimmer" style={{ fontSize: 12 }}>{c.token}</span>
              </div>
            ))}</div>
          </>}

          <h2 className="t2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Project memory<Link className="btn ghost sm" style={{ marginLeft: 'auto' }} to={href.project(ws.slug, p.key, 'memory')}>Open memory</Link></h2>
          <div className="mini">{p.memory.map(f => (
            <Link className="row" key={f.path} to={href.project(ws.slug, p.key, 'memory') + `?f=${encodeURIComponent(f.path)}`} style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto auto' }}>
              <span className="ico dimmer"><Icon name="file-text" sm /></span><span className="ttl mono" style={{ fontSize: 12.5 }}>{f.path}</span>
              <span className="meta dimmer">{f.updated_by_kind === 'coordinator' ? 'Coordinator' : 'Person'} · v{f.version}</span><span className="when">{rel(f.updated_at)}</span>
            </Link>
          ))}</div>
        </div>
      </div>
      <ChatPanel p={p} />
    </div>
  );
}

function Readiness({ p }: { p: ProjectDetail }) {
  const r = p.readiness;
  if (!r.blockers.length && !r.warnings.length) return null;
  return (
    <>
      <h2 className="t2">Before the render</h2>
      {r.blockers.length > 0 && <RecNeed missing={r.blockers} />}
      {r.warnings.length > 0 && <div className="mini" style={{ marginTop: 10 }}>{r.warnings.map(w => (
        <div className="row" key={w} style={{ gridTemplateColumns: 'auto minmax(0,1fr)' }}><StateIcon state="waiting" /><span className="ttl" style={{ fontWeight: 400 }}>{w}</span></div>
      ))}</div>}
    </>
  );
}

interface ChatMsg {
  id: string; author_kind: 'user' | 'coordinator' | 'system'; body: string; refs: string[]; memory_path: string | null; created_at: string;
  user_name: string | null; user_initials: string | null; user_color: string | null;
  threads: { ref: string; id: string; title: string; status: ThreadStatus; agent_abbrev: string | null; agent_color: string | null; agent_name: string | null }[];
}

const LLM_LABEL: Record<string, string> = { claude_code: 'Claude Code', anthropic: 'Claude', chatgpt: 'ChatGPT', openai: 'OpenAI' };

function ChatPanel({ p }: { p: ProjectDetail }) {
  const { ws } = useWs();
  const toast = useToast();
  const { data } = useApi<ChatMsg[]>(`/api/projects/${p.id}/messages`);
  const providers = useApi<{ providers: { capability: string; provider: string; model: string; stub: boolean }[] }>('/api/providers');
  const llm = providers.data?.providers.find(x => x.capability === 'llm');
  const [text, setText] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [data?.length, sending]);
  const send = async (body: string) => {
    body = body.trim(); if (!body || sending) return;
    setSending(body); setText('');
    try { await post(`/api/projects/${p.id}/messages`, { body }); invalidate(); }
    catch (e) { setText(body); toast({ title: 'Message not sent', body: (e as ApiError).message, kind: 'error' }); }
    finally { setSending(null); }
  };
  const sugg = [
    'What needs me right now?',
    p.readiness.blockers.length ? 'Which recitation lines need a recording?' : 'Draft the narration for the next scene',
    'Make keyframes for scene 3',
    p.rules.music === 'generated' ? 'Score the opening with a slow theme' : 'Design the ambience for scene 2',
    'Translate the subtitles into Urdu',
  ];
  const coord = <AgentAvatar abbrev="Co" color="#e5a03c" name="Coordinator" />;
  return (
    <aside className="chat" aria-label="Coordinator chat">
      <div className="chat-h">{coord}<span>Coordinator</span>
        {llm && !llm.stub
          ? <span className="dimmer" style={{ fontWeight: 400, fontSize: 12 }} title={`Writes with ${llm.model}`}>{LLM_LABEL[llm.provider] ?? llm.provider}</span>
          : <Link className="dimmer" style={{ fontWeight: 400, fontSize: 12 }} to={href.page(ws.slug, 'settings')} title="No model is connected, so the coordinator routes your asks by keyword. Connect one in Settings, Accounts.">Offline mode</Link>}
        <span className="grow" />
        <span className="chip" title="The coordinator reads the project memory and the project rules before it answers."><Icon name="brain" sm />Memory</span></div>
      <div className="chat-b" ref={box}>
        {(data || []).map(m => (
          <div className="msg" key={m.id}>
            <span>{m.author_kind === 'user' ? <UserAvatar initials={m.user_initials} color={m.user_color} name={m.user_name} /> : m.author_kind === 'system' ? <Icon name="sliders-horizontal" sm /> : coord}</span>
            <div>
              <div className="hd"><b>{m.author_kind === 'user' ? m.user_name : m.author_kind === 'system' ? 'Rules' : 'Coordinator'}</b><span>{rel(m.created_at)}</span></div>
              <div className="tx" style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
              {m.threads.map(t => (
                <Link key={t.id} className="tref" to={href.thread(ws.slug, t.ref)}><StateIcon state={uiState(t.status)} /><span className="mono dimmer">{t.ref}</span><span className="ttl">{t.title}</span><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} /></Link>
              ))}
              {m.memory_path && <Link className="tref" to={href.project(ws.slug, p.key, 'memory')}><Icon name="brain" sm /><span className="ttl mono">{m.memory_path}</span><span className="dimmer">updated</span></Link>}
            </div>
          </div>
        ))}
        {sending && <>
          <div className="msg"><span><Icon name="user-round" sm /></span><div><div className="hd"><b>You</b></div><div className="tx">{sending}</div></div></div>
          <div className="msg"><span>{coord}</span><div><div className="hd"><b>Coordinator</b></div><span className="typing" aria-label="Typing"><i /><i /><i /></span></div></div>
        </>}
      </div>
      {p.role !== 'viewer' && (
        <div className="chat-f">
          <div className="sugg">{sugg.map(s => <button key={s} className="chip btnish" title={s} onClick={() => send(s)}>{s}</button>)}</div>
          <form className="composer" onSubmit={e => { e.preventDefault(); send(text); }}>
            <label className="sr" htmlFor="chat-in">Message the coordinator</label>
            <textarea id="chat-in" rows={2} placeholder="Ask for work. The coordinator opens threads." value={text} onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }} />
            <div className="bar"><span className="dimmer" style={{ fontSize: 12 }}>Enter to send</span><span className="grow" /><button className="btn pri sm" type="submit" disabled={!text.trim() || !!sending}><Icon name="arrow-up" sm />Send</button></div>
          </form>
        </div>
      )}
    </aside>
  );
}

// ---- threads tab

function ThreadsTab({ p, crumbs, tabs }: { p: ProjectDetail; crumbs: React.ReactNode[]; tabs: React.ReactNode }) {
  const { ws } = useWs();
  const { data, error } = useApi<ThreadRowData[]>(`/api/projects/${p.id}/threads`);
  const [view, setView] = useView('noor-view-pthreads');
  return (
    <>
      <Header crumbs={crumbs} mid={tabs} right={<Seg label="View" value={view} onChange={setView} options={[['list', 'List', 'list'], ['board', 'Board', 'square-kanban']]} />} />
      <div className="subbar">{data && <Counts threads={data} />}<span className="grow" /></div>
      <div className="body">{error ? <ErrorBox error={error} /> : !data ? <Loading /> : view === 'board' ? <ThreadBoard threads={data} ws={ws.slug} /> : <ThreadList threads={data} ws={ws.slug} />}</div>
    </>
  );
}

// ---- script

interface ScriptLine {
  continuity_state?: 'matched' | 'ambiguous' | null;
  id: string; ord: number; kind: string; speaker: string | null; text: string; direction: string; source_ref: string | null;
  recording: { id: string; license: string; credit: string | null; duration_ms: number | null; source: string | null; created_at: string } | null;
  voice: { id: string; duration_ms: number | null; stub: boolean | null } | null;
}
interface ScriptData {
  script: { id: string; version: number; title: string; status: string; language: string; logline: string; source_ref: string | null; locked_at: string | null; locked_by: string | null } | null;
  scenes: { id: string; number: number; title: string; slug: string; summary: string; time_of_day: string | null; duration_ms: number | null; ambience: string; lines: ScriptLine[] }[];
  versions: number;
}

function ScriptTab({ p }: { p: ProjectDetail }) {
  const { data, error } = useApi<ScriptData>(`/api/projects/${p.id}/script`);
  const [rec, setRec] = useState<{ line: ScriptLine; scene: number; mode: 'record' | 'upload' } | null>(null);
  const [lineEdit, setLineEdit] = useState<{ line: EditableLine | null; sceneId: string; mode: 'edit' | 'add' } | null>(null);
  const [asText, setAsText] = useState(false);
  const [play, setPlay] = useState<number | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const canEdit = p.role !== 'viewer';
  if (!data.script) {
    return (
      <div className="body"><div style={{ padding: '24px clamp(16px,3.5vw,48px) 80px', maxWidth: 860 }}>
        {canEdit ? <>
          <h1 className="t1" style={{ marginBottom: 4 }}>Write or paste the script</h1>
          <p className="dim" style={{ marginTop: 0 }}>Noor breaks it into scenes, narration lines, sound cues and shots. You can edit every line afterwards, or ask the coordinator to draft a script first.</p>
          <ScriptImportForm projectId={p.id} />
        </> : <Empty>No script yet.</Empty>}
      </div></div>
    );
  }
  const s = data.script;
  const wordsEditable = canEdit && s.status !== 'locked';
  const recLines = data.scenes.flatMap(sc => sc.lines.filter(l => l.kind === 'recitation'));
  const missing = recLines.filter(l => !l.recording).length;
  const statusPill = ({ locked: 'done', in_review: 'review', draft: 'working' } as Record<string, string>)[s.status] || 'queued';
  return (
    <>
      <div className="subbar">
        <span className={`nr-pill nr-pill--${statusPill}`}>{s.status === 'locked' ? 'Locked' : s.status === 'in_review' ? 'In review' : 'Draft'}</span>
        <span className="chip"><Icon name="file-text" sm />{s.title} · v{s.version}</span>
        {s.source_ref && <span className="chip"><Icon name="book-open" sm />{s.source_ref}</span>}
        <span className="chip"><Icon name="languages" sm />{lang(s.language)}</span>
        {recLines.length > 0 && <span className="chip"><Icon name="mic" sm />{recLines.length - missing} of {recLines.length} recitations recorded</span>}
        <span className="grow" />
        {s.locked_at ? <span className="dimmer hide-sm" style={{ fontSize: 12.5 }}>Locked by {s.locked_by} · {rel(s.locked_at)}</span> : <span className="dimmer hide-sm" style={{ fontSize: 12.5 }}>A person locks the script through the script-lock gate</span>}
        {canEdit && <button className="btn sm" onClick={() => setAsText(true)}><Icon name="file-text" sm />Edit as text</button>}
      </div>
      <div className="body">
        <div className="doc-w" style={{ padding: '24px clamp(16px,3.5vw,48px) 80px', maxWidth: 820 }}>
          {s.logline && <p className="lead" style={{ marginTop: 0 }}>{s.logline}</p>}
          <div className="script t-story-body">
            {data.scenes.map(sc => (
              <section key={sc.id}>
                <div className="sc"><span className="mono dimmer">{sc.number}</span>{sc.title}<span className="dimmer" style={{ fontWeight: 400, marginLeft: 'auto' }}>{duration(sc.duration_ms == null ? null : sc.duration_ms / 1000)}</span>
                  <button className="btn sm ghost sc-play" aria-label={`Play scene ${sc.number}`} onClick={() => setPlay(sc.number)}><Icon name="play" sm />Play</button></div>
                <div className="sh">{sc.slug}</div>
                {sc.summary && <div className="fx">{sc.summary}</div>}
                <SceneAmbience sceneId={sc.id} ambience={sc.ambience} canEdit={canEdit} />
                {sc.lines.map(l => (
                  <div className={`ln-wrap${wordsEditable ? ' editable' : ''}`} key={l.id}>
                    {l.continuity_state === 'ambiguous' && <span className="chip">Multiple matches · check performance</span>}
                    <Line l={l} canEdit={canEdit} onRec={mode => setRec({ line: l, scene: sc.number, mode })} />
                    {wordsEditable && <span className="ln-acts">
                      <button className="ib sm" aria-label={`Edit line ${l.ord}`} title="Edit line" onClick={() => setLineEdit({ line: l, sceneId: sc.id, mode: 'edit' })}><Icon name="square-pen" sm /></button>
                      <button className="ib sm" aria-label={`Add a line after line ${l.ord}`} title="Add a line after this one" onClick={() => setLineEdit({ line: l, sceneId: sc.id, mode: 'add' })}><Icon name="plus" sm /></button>
                    </span>}
                  </div>
                ))}
                {wordsEditable && <button className="btn sm ghost add-line" onClick={() => setLineEdit({ line: sc.lines[sc.lines.length - 1] ?? null, sceneId: sc.id, mode: 'add' })}><Icon name="plus" sm />Add a line</button>}
              </section>
            ))}
          </div>
        </div>
      </div>
      {rec && <RecordModal line={{ id: rec.line.id, source_ref: rec.line.source_ref || '', label: `scene ${rec.scene}, line ${rec.line.ord}` }} mode={rec.mode} onClose={() => setRec(null)} />}
      {lineEdit && <LineModal line={lineEdit.line} sceneId={lineEdit.sceneId} mode={lineEdit.mode} onClose={() => setLineEdit(null)} />}
      {asText && <ScriptTextModal projectId={p.id} onClose={() => setAsText(false)} />}
      {play !== null && <ScenePlayer projectId={p.id} sceneNumber={play} aspect={p.aspect_ratio} canEdit={canEdit} onClose={() => setPlay(null)} />}
    </>
  );
}

function Line({ l, canEdit, onRec }: { l: ScriptLine; canEdit: boolean; onRec: (m: 'record' | 'upload') => void }) {
  if (l.kind === 'recitation') {
    const r = l.recording;
    return (
      <div className={`rc${r ? '' : ' miss'}`}>
        <Icon name="book-open" sm /><b style={{ fontWeight: 500 }}>Recitation {l.source_ref}</b>
        {r ? <>
          <span className="nr-pill nr-pill--done">{r.license === 'user_recording' ? 'Recorded in Noor' : 'Licensed recording'}</span>
          <span className="dimmer nr-truncate rc-credit" title={r.credit || ''}>{r.credit}</span>
          <span className="rc-play"><AudioPlayer src={mediaUrl(r.id)} durationMs={r.duration_ms} label={`recitation ${l.source_ref}`} />
            {canEdit && <button className="btn sm ghost" onClick={() => onRec('record')}>Replace</button>}</span>
        </> : <>
          <span className="nr-pill nr-pill--input">Recording needed</span>
          {canEdit && <><button className="btn sm" onClick={() => onRec('record')}><Icon name="mic" sm />Record</button><button className="btn sm" onClick={() => onRec('upload')}><Icon name="upload" sm />Upload</button></>}
        </>}
      </div>
    );
  }
  if (l.kind === 'sfx_cue' || l.kind === 'music_cue') return <div className="fx" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon name={l.kind === 'music_cue' ? 'music' : 'audio-lines'} sm />{l.text}</div>;
  if (l.kind === 'on_screen_text') return <div className="fx">On screen: {l.text}</div>;
  return (
    <div className="ln" title={l.direction || undefined}>
      {l.kind === 'dialogue' && <b style={{ fontWeight: 600, fontSize: 12.5, letterSpacing: '.03em', display: 'block' }}>{(l.speaker || '').toUpperCase()}</b>}
      {l.text}
      {l.source_ref && <span className="dimmer mono" style={{ fontSize: 11.5, marginLeft: 8 }}>{l.source_ref}</span>}
      {l.voice && <span className="dimmer" style={{ fontSize: 11.5, marginLeft: 8 }} title={l.voice.stub ? 'Stub voice: a tone pattern, not speech' : 'Voiced'}><Icon name="volume-2" sm /> {ms(l.voice.duration_ms)}</span>}
    </div>
  );
}

// ---- storyboard

interface Shot {
  continuity_state?: 'matched' | 'ambiguous' | null;
  id: string; number: string; description: string; prompt: string; camera: { move?: string; size?: string }; duration_ms: number | null; status: string;
  keyframe_asset_id: string | null; characters: { name: string; depiction: Depiction }[]; candidates: { id: string; status: string }[]; playing: string | null; needs_recording: boolean;
}

const SHOT_STATE: Record<string, [string, string]> = { planned: ['queued', 'Planned'], keyframe: ['review', 'Pick a keyframe'], approved: ['done', 'Approved'], animating: ['working', 'Animating'], done: ['done', 'Done'] };
const CAM: Record<string, string> = { push: 'Push in', pull: 'Pull out', 'pan-l': 'Pan left', 'pan-r': 'Pan right', static: 'Hold', tilt: 'Tilt' };

function StoryboardTab({ p }: { p: ProjectDetail }) {
  const [tool, setTool] = useState<'timing' | 'guide' | 'film' | null>(null);
  const { data, error } = useApi<{ scene_number: number; scene_title: string; scene_slug: string; scene_duration_ms: number; shots: Shot[] }[]>(`/api/projects/${p.id}/storyboard`);
  const [openId, setOpen] = useState<string | null>(null);
  const [play, setPlay] = useState<number | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const shots = data.flatMap(s => s.shots);
  const open = shots.find(s => s.id === openId) ?? null;
  if (!shots.length) return <div className="body"><Empty>No storyboard yet. Break the script into scenes on the Script tab and Noor plans the shots.</Empty></div>;
  const total = data.reduce((n, s) => n + s.scene_duration_ms, 0);
  const n = (st: string) => shots.filter(s => s.status === st).length;
  return (
    <>
      <div className="subbar storyboard-tools">
        <span className="chip">{shots.length} shots</span><span className="chip"><Icon name="clock" sm />{duration(total / 1000)}</span>
        <span className="chip"><StateIcon state="done" />{n('approved') + n('done')} approved</span>
        {n('keyframe') > 0 && <span className="chip"><StateIcon state="review" />{n('keyframe')} to pick</span>}
        {n('planned') > 0 && <span className="chip"><StateIcon state="queued" />{n('planned')} planned</span>}
        <span className="grow" />
        {p.role !== 'viewer' && <>
          <button className="btn sm" onClick={() => setTool('timing')}><Icon name="clock" sm />Cut timing</button>
          <button className="btn sm" onClick={() => setTool('guide')}><Icon name="film" sm />Motion guide</button>
        </>}
        <button className="btn sm pri" onClick={() => setTool('film')}><Icon name="play" sm />Play film</button>
      </div>
      <div className="body">
        {data.map(sc => (
          <section className="sb-scene" key={sc.scene_number}>
            <div className="h"><b>Scene {sc.scene_number}. {sc.scene_title}</b><span className="mono">{sc.scene_slug}</span><span className="grow" />
              <button className="btn sm" onClick={() => setPlay(sc.scene_number)}><Icon name="play" sm />Play scene</button></div>
            <div className="shots">
              {sc.shots.map(sh => {
                const [st, label] = SHOT_STATE[sh.status] || SHOT_STATE.planned;
                const art = sh.keyframe_asset_id || sh.playing;
                return (
                  <button className="shot" key={sh.id} data-nav="" onClick={() => setOpen(sh.id)} aria-label={`Shot ${sh.number}`}>
                    <div className="art">{art ? <img src={mediaUrl(art)} alt="" loading="lazy" /> : <div className="missing"><Icon name="image" sm />No keyframe yet</div>}
                      <div className="badge"><span>{sh.number}</span>{sh.duration_ms ? <span>{Math.round(sh.duration_ms / 100) / 10}s</span> : null}</div></div>
                    <div className="in">
                      <div className="l1"><span className="mono">{sh.number}</span><span>{CAM[sh.camera?.move || ''] || sh.camera?.move || ''}</span><span className="grow" /><span className={`nr-pill nr-pill--${st}`}>{label}</span></div>
                      <div className="nar" style={{ fontSize: 14, lineHeight: 1.45, color: 'var(--ink-1)' }}>{sh.description}</div>
                      <div className="cues">
                        {sh.continuity_state === 'ambiguous' && <span className="cue">Multiple matches · review shot</span>}
                        {sh.needs_recording && <span className="cue rec miss"><Icon name="mic" sm />Recording needed</span>}
                        {sh.characters.map(c => <span className="cue" key={c.name} title={DEPICTION_LABEL[c.depiction]}>{c.name}{c.depiction !== 'full' ? ` · ${DEPICTION_LABEL[c.depiction].toLowerCase()}` : ''}</span>)}
                        {sh.candidates.length > 1 && <span className="cue"><Icon name="image" sm />{sh.candidates.length} candidates</span>}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {open && <ShotModal key={open.id} projectId={p.id} shot={open} canEdit={p.role !== 'viewer'} onClose={() => setOpen(null)} />}
      {tool === 'film' && <FilmPlayer projectId={p.id} aspect={p.aspect_ratio} onClose={() => setTool(null)} />}
      {tool === 'timing' && <TimingEditor projectId={p.id} onClose={() => setTool(null)} />}
      {tool === 'guide' && <MotionGuide projectId={p.id} onClose={() => setTool(null)} />}
      {play !== null && <ScenePlayer projectId={p.id} sceneNumber={play} aspect={p.aspect_ratio} canEdit={p.role !== 'viewer'} onClose={() => setPlay(null)} />}
    </>
  );
}

function ShotModal({ projectId, shot, canEdit, onClose }: { projectId: string; shot: Shot; canEdit: boolean; onClose: () => void }) {
  const toast = useToast();
  const [rehearse, setRehearse] = useState(false);
  const [picked, setPicked] = useState(shot.keyframe_asset_id);
  const pick = async (id: string) => {
    setPicked(id);
    try { await post(`/api/shots/${shot.id}/keyframe`, { asset_id: id }); toast({ title: `Keyframe picked for ${shot.number}` }); invalidate(); }
    catch (e) { toast({ title: 'Could not pick', body: (e as ApiError).message, kind: 'error' }); setPicked(shot.keyframe_asset_id); }
  };
  if (rehearse && canEdit) return <MotionGuide projectId={projectId} shotId={shot.id} onClose={() => setRehearse(false)} />;
  return (
    <Modal title={`Shot ${shot.number}`} onClose={onClose} wide>
      {canEdit && <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setRehearse(true)}>
        <Icon name="film" sm />Rehearse shot
      </button>}
      <p style={{ marginTop: 0 }}>{shot.description}</p>
      <ShotEditor shotId={shot.id} prompt={shot.prompt || shot.description} canEdit={canEdit} drawn={shot.candidates.length > 0} />
      <h2 className="t2" style={{ fontSize: 13 }}>Candidates</h2>
      {shot.candidates.length ? (
        <div className="imgs">{shot.candidates.map(c => <AssetTile key={c.id} a={{ id: c.id, kind: 'image', shot_number: shot.number }} caption={false} pick={canEdit} picked={picked === c.id} onPick={canEdit ? () => pick(c.id) : undefined} />)}</div>
      ) : <div className="dimmer">No candidates yet. Draw this shot, or run a storyboard thread to draw a whole scene.</div>}
      {shot.characters.length > 0 && <div className="prop-row" style={{ marginTop: 12 }}>{shot.characters.map(c => <span className="chip" key={c.name}>{c.name}<DepictionBadge depiction={c.depiction} /></span>)}</div>}
    </Modal>
  );
}

// ---- memory

interface MemFile { path: string; content: string; version: number; updated_by_kind: string; updated_at: string; updated_by: string | null; approved_by: string | null; workspace_level: boolean }

function MemoryTab({ p }: { p: ProjectDetail }) {
  const toast = useToast();
  const { data, error } = useApi<MemFile[]>(`/api/projects/${p.id}/memory`);
  const [cur, setCur] = useState<string | null>(() => new URLSearchParams(location.search).get('f'));
  const [edit, setEdit] = useState<string | null>(null);
  const [newFile, setNewFile] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const own = data.filter(f => !f.workspace_level), inh = data.filter(f => f.workspace_level);
  const file = data.find(f => f.path === cur && !f.workspace_level) || data.find(f => f.path === cur) || own[0] || inh[0];
  const save = async (path: string, content: string) => {
    try { await put(`/api/projects/${p.id}/memory`, { path, content }); toast({ title: `Saved ${path}`, body: 'Threads that start from now read the new version.' }); setEdit(null); setCur(path); invalidate(); }
    catch (e) { toast({ title: 'Not saved', body: (e as ApiError).message, kind: 'error' }); }
  };
  const btn = (f: MemFile) => (
    <button key={(f.workspace_level ? 'w:' : '') + f.path} className={`mfile${file === f ? ' cur' : ''}`} onClick={() => { setCur(f.path); setEdit(null); }}>
      <Icon name="file-text" sm /><span className="mono nr-truncate" style={{ fontSize: 12.5 }}>{f.path}</span><span className="by dimmer" style={{ fontSize: 11 }}>v{f.version}</span>
    </button>
  );
  return (
    <div className="body">
      <div className="mem">
        <div className="mem-l">
          <div className="h"><Icon name="brain" sm />Project memory</div>
          {own.map(btn)}
          {p.role !== 'viewer' && <button className="mfile" onClick={() => setNewFile(true)}><Icon name="plus" sm /><span>New file</span></button>}
          {inh.length > 0 && <><div className="h"><Icon name="layout-dashboard" sm />From the workspace</div>{inh.map(btn)}</>}
          <div className="dimmer" style={{ padding: '14px 8px', fontSize: 12, lineHeight: 1.5 }}>Threads read memory. Only the coordinator writes it, after you approve. You can edit any project file.</div>
        </div>
        <div className="mem-r">
          {file ? <>
            <div className="memmeta">
              <span>Last written by <b style={{ color: 'var(--ink-1)', fontWeight: 500 }}>{file.updated_by_kind === 'coordinator' ? 'Coordinator' : file.updated_by || 'a person'}</b>{file.approved_by ? `, approved by ${file.approved_by}` : ''} · {rel(file.updated_at)}</span>
              {file.workspace_level && <span className="chip">Workspace file, read only here</span>}
              <span className="grow" />
              {!file.workspace_level && p.role !== 'viewer' && <button className="btn sm" onClick={() => setEdit(edit === null ? file.content : null)}>{edit !== null ? 'Cancel' : 'Edit'}</button>}
            </div>
            {edit !== null ? (
              <form onSubmit={e => { e.preventDefault(); save(file.path, edit); }}>
                <label className="sr" htmlFor="mem-ta">Edit {file.path}</label>
                <textarea className="inp mono" id="mem-ta" style={{ minHeight: 380, fontSize: 13, lineHeight: 1.6, width: '100%' }} value={edit} onChange={e => setEdit(e.target.value)} />
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}><button className="btn pri" type="submit">Save</button><span className="dimmer" style={{ alignSelf: 'center' }}>Threads that start after this read the new version.</span></div>
              </form>
            ) : <article><Markdown src={file.content} /></article>}
          </> : <Empty>No memory files yet.</Empty>}
        </div>
      </div>
      {newFile && <NewMemFile onClose={() => setNewFile(false)} onSave={(path, content) => { setNewFile(false); save(path, content); }} />}
    </div>
  );
}

function NewMemFile({ onClose, onSave }: { onClose: () => void; onSave: (path: string, content: string) => void }) {
  const [path, setPath] = useState('');
  const ok = /^[a-z0-9][a-z0-9_./-]*\.md$/.test(path);
  return (
    <Modal title="New memory file" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!ok} onClick={() => onSave(path, `# ${path.replace(/\.md$/, '').split('/').pop()}\n\n`)}>Create</button></>}>
      <div className="field"><label htmlFor="mf-path">File name</label><input id="mf-path" className="inp mono" autoFocus placeholder="glossary.md or locations/cave.md" value={path} onChange={e => setPath(e.target.value.toLowerCase())} /></div>
      <p className="dimmer" style={{ fontSize: 12.5, marginBottom: 0 }}>Lowercase letters, digits, dashes and folders, ending in .md.</p>
    </Modal>
  );
}

// ---- rules: preset, overrides and the fixed platform rule

export function RulesSection({ p }: { p: ProjectDetail }) {
  const { ws } = useWs();
  const toast = useToast();
  const presets = useApi<{ id: string; name: string; description: string }[]>(`/api/workspaces/${ws.slug}/presets`);
  const [approver, setApprover] = useState('');
  const [busy, setBusy] = useState(false);
  const music = useRef<HTMLInputElement>(null);
  const [musicCredit, setMusicCredit] = useState<File | null>(null);
  const r = p.rules, ov = p.rule_overrides || {};
  const canEdit = p.role !== 'viewer';
  const save = async (body: Record<string, unknown>) => {
    setBusy(true);
    try { await patch(`/api/projects/${p.id}`, body); invalidate(); }
    catch (e) { toast({ title: 'Rules not changed', body: (e as ApiError).message, kind: 'error' }); }
    finally { setBusy(false); }
  };
  // An override equal to the preset value is dropped, so the project follows the preset again.
  const setOv = (key: keyof RuleSet, value: unknown) => {
    const next: Record<string, unknown> = { ...ov, [key]: value };
    if (JSON.stringify(p.preset_rules[key]) === JSON.stringify(value)) delete next[key];
    save({ rule_overrides: next });
  };
  const badge = (k: keyof RuleSet) => k in ov ? <span className="ovr">Override<button aria-label={`Use the preset value for ${k}`} title="Use the preset value" onClick={() => { const n = { ...ov }; delete (n as Record<string, unknown>)[k]; save({ rule_overrides: n }); }} disabled={!canEdit}><Icon name="x" sm /></button></span> : null;
  const sr = r.source_review;
  const nOv = Object.keys(ov).length;
  return (
    <>
      <h2 className="t2" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 0 }}>Rules <span className="dimmer" style={{ fontWeight: 400 }}>{nOv ? `${nOv} override${nOv === 1 ? '' : 's'}` : 'from the preset'}</span>
        <Link className="btn ghost sm" style={{ marginLeft: 'auto' }} to={href.page(ws.slug, 'rules')}>All presets</Link></h2>
      <fieldset disabled={!canEdit || busy} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="setbox">
          <div className="setrow"><div className="grow"><b><Icon name="sliders-horizontal" sm />Preset</b><small>{(presets.data || []).find(x => x.id === p.preset_id)?.description || p.preset_name}</small></div>
            <select className="inp" aria-label="Rule preset" value={p.preset_id} onChange={e => save({ rule_preset_id: e.target.value })}>{(presets.data || [{ id: p.preset_id, name: p.preset_name }]).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div className="setrow"><div className="grow"><b><Icon name="users" sm />Depiction</b><small>Set per character. New characters start as {DEPICTION_LABEL[r.depiction_default].toLowerCase()}. {r.depiction_notes.join(' ')}</small></div>
            <Link className="btn sm" to={href.page(ws.slug, 'characters')}>Characters</Link></div>
          <div className="setrow"><div className="grow"><b><Icon name="music" sm />Music {badge('music')}</b>
            <small>{r.music === 'none' ? 'No music. Voice and ambience only.' : r.music === 'imported' ? 'Only tracks you import, such as vocal-only nasheeds. Nothing is generated.' : 'The Composer may generate music for this project.'}</small></div>
            <div className="seg" role="radiogroup" aria-label="Music setting">{MUSIC_SETTINGS.map(v => <button key={v} role="radio" aria-checked={r.music === v} className={r.music === v ? 'on' : ''} onClick={() => setOv('music', v)}>{MUSIC_LABEL[v as MusicSetting]}</button>)}</div></div>
          {r.music === 'imported' && (
            <div className="setrow sub"><div className="grow">
              {p.imported_music.length ? p.imported_music.map(m => <div className="trk-line" key={m.id}><Icon name="audio-lines" sm /><span className="mono nr-truncate">{m.license_credit}</span><AudioPlayer src={mediaUrl(m.id)} durationMs={m.duration_ms} label={m.license_credit || 'track'} /></div>) : <span className="dimmer" style={{ fontSize: 12.5 }}>No track imported yet.</span>}
            </div>
              <input ref={music} type="file" accept="audio/*" hidden onChange={e => setMusicCredit(e.target.files?.[0] || null)} />
              <button className="btn sm" onClick={() => music.current?.click()}><Icon name="upload" sm />Import a track</button></div>
          )}
          <div className="setrow"><div className="grow"><b><Icon name="book-open" sm />Source review {badge('source_review')}</b>
            <small>{sr.enabled ? `On. ${sr.approvers.length ? sr.approvers.join(' and ') : 'Nobody yet'} ${sr.approvers.length === 1 ? 'approves' : 'approve'} sources, and the Researcher checks every line.` : 'Off. The Researcher does not run and scripts go straight to you.'}</small></div>
            <div className="seg" role="radiogroup" aria-label="Source review">{([['on', 'On'], ['off', 'Off']] as const).map(([v, l]) => <button key={v} role="radio" aria-checked={(v === 'on') === sr.enabled} className={(v === 'on') === sr.enabled ? 'on' : ''} onClick={() => setOv('source_review', { ...sr, enabled: v === 'on' })}>{l}</button>)}</div></div>
          {sr.enabled && (
            <div className="setrow sub"><div className="grow" style={{ display: 'flex', flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start' }}>
              <span className="dimmer" style={{ fontSize: 12.5 }}>Approvers</span>
              {sr.approvers.map(a => <span className="chip" key={a}>{a}<button className="ib sm" aria-label={`Remove ${a}`} onClick={() => setOv('source_review', { ...sr, approvers: sr.approvers.filter(x => x !== a) })}><Icon name="x" sm /></button></span>)}
            </div>
              <form style={{ display: 'flex', gap: 6 }} onSubmit={e => { e.preventDefault(); const a = approver.trim(); if (a && !sr.approvers.includes(a)) { setOv('source_review', { ...sr, approvers: [...sr.approvers, a] }); setApprover(''); } }}>
                <input className="inp" style={{ width: 180 }} placeholder="Name and role" aria-label="Add an approver" value={approver} onChange={e => setApprover(e.target.value)} /><button className="btn" type="submit" disabled={!approver.trim()}>Add</button></form></div>
          )}
          <div className="setrow"><div className="grow"><b><Icon name="check" sm />Approval gates {badge('gates')}</b><small>A person approves before work moves past each gate that is on.</small></div>
            <div className="gates">{GATES.map(g => {
              const on = r.gates.includes(g), dis = g === 'sources' && !sr.enabled;
              const state = p.gates.find(x => x.gate === g);
              return <button key={g} className={`chip btnish${on && !dis ? ' on' : ''}`} aria-pressed={on && !dis} disabled={dis} title={dis ? 'Turn on source review first' : state?.answered_by ? `Answered by ${state.answered_by}` : undefined}
                onClick={() => setOv('gates', on ? r.gates.filter(x => x !== g) : [...r.gates, g])}>{on && !dis && <Icon name="check" sm />}{GATE_LABEL[g]}</button>;
            })}</div></div>
          <div className="setrow"><div className="grow"><b><Icon name="audio-lines" sm />Narration only {badge('narration_only')}</b><small>{r.narration_only ? 'A narrator tells everything. Nobody speaks on screen.' : 'Characters may speak their own lines.'}</small></div>
            <div className="seg" role="radiogroup" aria-label="Narration only">{([true, false] as const).map(v => <button key={String(v)} role="radio" aria-checked={r.narration_only === v} className={r.narration_only === v ? 'on' : ''} onClick={() => setOv('narration_only', v)}>{v ? 'On' : 'Off'}</button>)}</div></div>
          <div className="setrow"><div className="grow"><b><Icon name="user-round" sm />Lip sync {badge('lip_sync')}</b><small>{r.lip_sync ? 'Speaking characters get lip sync in animation.' : 'No lip sync.'}</small></div>
            <div className="seg" role="radiogroup" aria-label="Lip sync">{([true, false] as const).map(v => <button key={String(v)} role="radio" aria-checked={r.lip_sync === v} className={r.lip_sync === v ? 'on' : ''} onClick={() => setOv('lip_sync', v)}>{v ? 'On' : 'Off'}</button>)}</div></div>
          <div className="setrow fixed"><div className="grow"><b><Icon name="mic" sm />Recitation <span className="lockp"><Icon name="lock" sm />Platform rule</span></b>
            <small>AI never generates Quran recitation. Lines take a recording made in the app or uploaded. {p.readiness.blockers.length ? `${p.readiness.blockers.length} line${p.readiness.blockers.length === 1 ? '' : 's'} still need${p.readiness.blockers.length === 1 ? 's' : ''} one, and the render waits.` : ''}</small></div>
            {p.readiness.blockers.length ? <Link className="btn sm warnbtn" to={href.project(ws.slug, p.key, 'script')}><Icon name="mic" sm />Add {p.readiness.blockers.length} recording{p.readiness.blockers.length === 1 ? '' : 's'}</Link> : <span className="nr-pill nr-pill--done"><StateIcon state="done" label={false} />Complete</span>}</div>
        </div>
      </fieldset>
      {musicCredit && <MusicImport p={p} file={musicCredit} onClose={() => { setMusicCredit(null); if (music.current) music.current.value = ''; }} />}
    </>
  );
}

function MusicImport({ p, file, onClose }: { p: ProjectDetail; file: File; onClose: () => void }) {
  const toast = useToast();
  const [credit, setCredit] = useState('');
  const [vocal, setVocal] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    const fd = new FormData(); fd.append('file', file); fd.append('credit', credit.trim());
    try { await request('POST', `/api/projects/${p.id}/music`, fd); toast({ title: 'Track imported', body: file.name }); invalidate(); onClose(); }
    catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <Modal title="Import a music track" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!credit.trim() || !vocal} onClick={save}>Import</button></>}>
      <p className="dim" style={{ marginTop: 0 }}>{file.name}</p>
      <div className="field"><label htmlFor="mu-credit">Credit</label><input id="mu-credit" className="inp" autoFocus placeholder="Artist, source and licence" value={credit} onChange={e => setCredit(e.target.value)} /></div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 12 }}><input type="checkbox" className="nr-check" checked={vocal} onChange={e => setVocal(e.target.checked)} />I have the right to use this track, and it fits this project's music rule.</label>
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}
