import { useMemo, useState } from 'react';
import { useWs } from '../App';
import { DecisionCard, EventItem, type Asset, type Decision, type ThreadEvent } from '../components/thread';
import { BudgetModal, spentOf, type BudgetTarget } from '../components/budget';
import { RecNeed, type MissingLine } from '../components/Recording';
import { AgentAvatar, ErrorBox, Header, Icon, Loading, Modal, Pill, ProjectMark, StateIcon, useToast, type ThreadRowData } from '../components/ui';
import { ApiError, invalidate, post, put, useApi } from '../lib/api';
import { rel } from '../lib/format';
import { Link, href } from '../lib/router';
import { projectBudget } from './Budget';
import type { BudgetScope } from '../../shared/budget';
import { uiState, type ThreadStatus } from '../../shared/domain';
import { keyName } from '../lib/platform';

export interface ThreadDetail extends ThreadRowData {
  type: string; brief: string; checklist: { text: string; state: 'done' | 'doing' | 'todo' }[]; budget_usd: number | null; cost_usd: number;
  /** A budget or a used-up plan cut the last run short. Running it again keeps what it made. */
  stopped: boolean;
  started_by_kind: string; started_by: string | null; created_at: string; model: string | null; agent_description: string | null; project_id: string;
  project_color: string; project_mode: string; events: ThreadEvent[]; decisions: Decision[];
  depends_on: { id: string; ref: string; title: string; status: ThreadStatus }[]; blocks: { id: string; ref: string; title: string; status: ThreadStatus }[];
  outputs: Asset[];
}

interface Readiness { ready: boolean; blockers: MissingLine[]; warnings: string[] }

export function ThreadView({ refId }: { refId: string }) {
  const { ws } = useWs();
  const { data: t, error } = useApi<ThreadDetail>(`/api/workspaces/${ws.slug}/threads/${refId}`);
  if (error) return <><Header crumbs={['Thread']} /><ErrorBox error={error} /></>;
  if (!t) return <><Header crumbs={['Thread']} /><Loading /></>;
  return <ThreadPage t={t} />;
}

function ThreadPage({ t }: { t: ThreadDetail }) {
  const { ws } = useWs();
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [changes, setChanges] = useState(false);
  const [msg, setMsg] = useState('');
  const [budget, setBudget] = useState<'thread' | 'project' | null>(null);
  const needsRecs = t.type === 'voice' || t.type === 'edit' || t.type === 'localization';
  const ready = useApi<Readiness>(needsRecs ? `/api/projects/${t.project_id}/readiness` : null);
  const assets = useMemo(() => new Map(t.outputs.map(a => [a.id, a])), [t.outputs]);
  const pending = t.decisions.filter(d => d.status === 'pending');
  const s = uiState(t.status, t.blocked);
  const canEdit = ws.role !== 'viewer';

  const act = async (name: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(name);
    try { await fn(); if (ok) toast({ title: ok }); invalidate(); }
    catch (e) { toast({ title: 'That did not work', body: (e as ApiError).message, kind: 'error' }); }
    finally { setBusy(''); }
  };
  const transition = (action: string, note?: string) => act(action, () => post(`/api/threads/${t.id}/transition`, { action, note }));
  const run = () => act('run', () => post(`/api/threads/${t.id}/run`), `${t.ref} ran one pass`);
  // Which budget stopped the last run, the narrowest one: raising it here lets the thread go on.
  const over = t.stopped ? [...t.events].reverse().find(e => e.kind === 'flag' && (e.data.code === 'over_budget' || e.data.code === 'plan_paused'))?.data.over?.[0]?.scope as BudgetScope | undefined : undefined;
  const goOn = t.stopped ? { action: 'Save and go on', after: run } : null;
  const threadBudget: BudgetTarget = {
    name: t.ref, value: t.budget_usd, spent: t.cost_usd, covers: 'The most Noor may spend on your own keys for this thread.',
    noLimit: 'The budgets of the project and the month still hold.', action: goOn?.action,
    save: v => put(`/api/threads/${t.id}/budget`, { budget_usd: v }).then(() => { void goOn?.after(); }),
  };
  const send = () => {
    const body = msg.trim(); if (!body) return;
    act('send', () => post(`/api/threads/${t.id}/messages`, { body }).then(() => setMsg('')));
  };

  // Decision events are shown as cards, in order, where they were asked.
  const feed = [
    ...t.events.map(e => ({ at: e.created_at, k: (e.kind === 'system' ? 'a' : 'e') + e.id.padStart(10, '0'), node: <EventItem key={'e' + e.id} e={e} assets={assets} /> })),
    ...t.decisions.map(d => ({ at: d.created_at || "", k: 'd' + d.id,
      node: <DecisionCard key={'d' + d.id} d={d} canAnswer={canEdit} agent={{ abbrev: t.agent_abbrev, color: t.agent_color, name: t.agent_name }} /> })),
  ].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.k < b.k ? -1 : 1).map(x => x.node);

  const controls = canEdit && (
    <>
      {['queued', 'working', 'failed', 'waiting_on_you'].includes(t.status) && !pending.length && !t.blocked &&
        <button className="btn sm pri" disabled={!!busy} onClick={run} title="Run one pass of this thread with the providers in Settings, Media providers"><Icon name="play" sm />{busy === 'run' ? 'Running…' : 'Run'}</button>}
      {(t.status === 'working' || t.status === 'queued') && <button className="btn sm" disabled={!!busy} onClick={() => transition('pause')}><Icon name="pause" sm />Pause</button>}
      {t.status === 'idle' && <button className="btn sm" disabled={!!busy} onClick={() => transition('resume')}><Icon name="play" sm />Resume</button>}
      {t.status === 'resolved' && <button className="btn sm" disabled={!!busy} onClick={() => transition('reopen')}><Icon name="rotate-ccw" sm />Reopen</button>}
    </>
  );

  return (
    <>
      <Header crumbs={[
        <Link to={href.project(ws.slug, t.project_key)} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><ProjectMark color={t.project_color} mode={t.project_mode} />{t.project_name}</Link>,
        <Link to={href.project(ws.slug, t.project_key, 'threads')}>Threads</Link>,
        <span className="mono">{t.ref}</span>,
      ]} right={controls} />
      <div className="body">
        <div className="detail">
          <div className="doc"><div className="doc-w">
            <h1 className="t1">{t.title}</h1>
            <div className="prop-row">
              <Pill status={t.status} blocked={t.blocked} />
              <span className="chip"><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} />{t.agent_name || 'Agent'}</span>
              {t.model && <span className="chip">{t.model}</span>}
              <span className="chip">Started by {t.started_by_kind === 'user' ? t.started_by || 'a person' : 'the coordinator'} · {rel(t.created_at)}</span>
            </div>
            {t.brief && <div className="instr" style={{ marginTop: 14 }}>{t.brief}</div>}
            {(s === 'waiting' || s === 'queued' || s === 'blocked') && (
              <div className="approve" style={{ borderColor: 'var(--line)', background: 'var(--bg-raised)', marginTop: 14 }}>
                <StateIcon state={s} />
                <div className="grow"><b style={{ fontWeight: 500 }}>{t.wait_reason || (s === 'blocked' ? `Waits on ${t.depends_on.filter(d => d.status !== 'resolved').map(d => d.ref).join(', ')}` : s === 'queued' ? 'Queued' : 'Idle')}</b>
                  <div className="dim" style={{ fontSize: 12.5 }}>{s === 'blocked' ? 'It can start once the threads it depends on are resolved.' : 'Press Run to do one pass. Media comes from Settings, Media providers, or placeholders when no key is set.'}</div></div>
              </div>
            )}
            {t.checklist.length > 0 && (
              <div className="outdoc" style={{ margin: '16px 0 22px' }}>
                <div className="h"><Icon name="list-checks" sm /><span>Checklist</span><span className="grow" /><span>{t.progress}%</span></div>
                <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {t.checklist.map((c, i) => (
                    <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', color: c.state === 'done' ? 'var(--ink-3)' : 'var(--ink-1)' }}>
                      <StateIcon state={c.state === 'done' ? 'done' : c.state === 'doing' ? 'working' : 'planned'} />
                      <span style={c.state === 'done' ? { textDecoration: 'line-through' } : undefined}>{c.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="feed" style={{ marginTop: 18 }}>{feed}</div>
            {needsRecs && ready.data && ready.data.blockers.length > 0 && (
              <div className="ev" style={{ marginTop: 14 }}><span className="who"><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} /></span><RecNeed missing={ready.data.blockers} /></div>
            )}
            <div style={{ marginTop: 18 }}>
              {t.status === 'ready_for_review' && canEdit && (
                <div className="approve">
                  <StateIcon state="review" />
                  <div className="grow"><b style={{ fontWeight: 500 }}>Ready for review</b>
                    <div className="dim" style={{ fontSize: 12.5 }}>{pending.length ? 'Answer the open decisions first.' : t.outputs.some(o => o.kind === 'image') ? 'Pick a frame per shot in the storyboard, then approve.' : 'Approve it, or tell the agent what to change.'}</div></div>
                  <button className="btn" disabled={!!busy} onClick={() => setChanges(true)}>Ask for changes</button>
                  <button className="btn pri" disabled={!!busy || pending.length > 0} onClick={() => transition('approve')}><Icon name="check" sm />Approve</button>
                </div>
              )}
              {t.stopped && !pending.length && canEdit && (
                <div className="approve stopped">
                  <StateIcon state="input" /><div className="grow"><b style={{ fontWeight: 500 }}>{over ? `Stopped at the ${over === 'month' ? 'monthly' : over} budget` : 'Paused until your plan can be used'}</b><div className="dim" style={{ fontSize: 12.5 }}>{over ? 'What it made is kept. Raise the budget and it goes on from there.' : 'What it made is kept. Go on once the plan is back, or let Noor use paid credits or your API key.'}</div></div>
                  {over === 'thread' || over === 'project'
                    ? <button className="btn pri" disabled={!!busy} onClick={() => setBudget(over)}>Change the budget</button>
                    : <Link className="btn pri" to={href.page(ws.slug, 'settings/budget')}>Open the budget</Link>}
                  <button className="btn" disabled={!!busy} onClick={run}><Icon name="play" sm />Go on</button>
                </div>
              )}
              {t.status === 'failed' && !pending.length && canEdit && (
                <div className="approve" style={{ borderColor: 'var(--danger)', background: 'var(--danger-soft)' }}>
                  <StateIcon state="failed" /><div className="grow"><b style={{ fontWeight: 500 }}>Failed</b><div className="dim" style={{ fontSize: 12.5 }}>{t.wait_reason}</div></div>
                  <button className="btn" disabled={!!busy} onClick={run}><Icon name="refresh-cw" sm />Retry</button>
                </div>
              )}
            </div>
            {canEdit && (
              <form className="composer" style={{ marginTop: 18 }} onSubmit={e => { e.preventDefault(); send(); }}>
                <label className="sr" htmlFor="thr-in">Message {t.agent_name}</label>
                <textarea id="thr-in" rows={2} placeholder={`Message ${t.agent_name || 'the agent'} in this thread…`} value={msg} onChange={e => setMsg(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
                <div className="bar"><span className="dimmer" style={{ fontSize: 12 }}>Follow-ups stay in this thread{['ready_for_review', 'resolved', 'idle', 'failed'].includes(t.status) ? ' and reopen it' : ''}</span><span className="grow" />
                  <button className="btn sm" type="submit" disabled={!msg.trim() || busy === 'send'}>Send <span className="kbd">{keyName('Mod')} ↵</span></button></div>
              </form>
            )}
          </div></div>
          <aside className="props" aria-label="Thread details">
            <div className="prop"><span>Status</span><div><Pill status={t.status} blocked={t.blocked} /></div></div>
            <div className="prop"><span>Agent</span><div><Link to={href.page(ws.slug, 'agents')} style={{ display: 'flex', gap: 7, alignItems: 'center' }}><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} />{t.agent_name}</Link></div></div>
            <div className="prop"><span>Model</span><div className="dim">{t.model || '—'}</div></div>
            <div className="prop"><span>Project</span><div><Link to={href.project(ws.slug, t.project_key)} style={{ display: 'flex', gap: 7, alignItems: 'center' }}><ProjectMark color={t.project_color} mode={t.project_mode} />{t.project_name}</Link></div></div>
            <div className="prop"><span>Progress</span><div><span className={`pbar${t.status !== 'working' ? ' done' : ''}`} style={{ width: 90 }}><i style={{ width: `${t.progress}%` }} /></span><span className="dim">{t.progress}%</span></div></div>
            <div className="prop"><span>Cost</span><div className="dim">{canEdit
              ? <button className="chip btnish" title="Spent on your own keys. Change the budget." onClick={() => setBudget('thread')}>{spentOf(t.cost_usd, t.budget_usd)}</button>
              : spentOf(t.cost_usd, t.budget_usd)}</div></div>
            <div className="sepl" />
            <div className="prop"><span>Depends on</span><div>{t.depends_on.length ? t.depends_on.map(d => <Link key={d.id} className="chip btnish" to={href.thread(ws.slug, d.ref)} title={d.title}><StateIcon state={uiState(d.status)} />{d.ref}</Link>) : <span className="dimmer">Nothing</span>}</div></div>
            <div className="prop"><span>Blocks</span><div>{t.blocks.length ? t.blocks.map(d => <Link key={d.id} className="chip btnish" to={href.thread(ws.slug, d.ref)} title={d.title}><StateIcon state={uiState(d.status)} />{d.ref}</Link>) : <span className="dimmer">Nothing</span>}</div></div>
            <div className="prop"><span>Outputs</span><div className="dim">{t.outputs.length}</div></div>
            <h4>Memory</h4>
            <div className="dimmer" style={{ fontSize: 12, lineHeight: 1.5 }}>Threads read project memory. They don't write it: they report to the coordinator, which writes after a person approves.</div>
            <Link className="memf" to={href.project(ws.slug, t.project_key, 'memory')}><Icon name="brain" sm /><span className="mono">MEMORY.md</span></Link>
          </aside>
        </div>
      </div>
      {budget === 'thread' && <BudgetModal t={threadBudget} onClose={() => setBudget(null)} />}
      {budget === 'project' && <ProjectBudgetModal t={t} goOn={goOn} onClose={() => setBudget(null)} />}
      {changes && <ChangesModal agent={t.agent_name || 'the agent'} onClose={() => setChanges(false)} onSend={note => { setChanges(false); transition('request_changes', note); }} />}
    </>
  );
}

/** The project's budget from one of its threads: the project page has the numbers, so they are read when it opens. */
function ProjectBudgetModal({ t, goOn, onClose }: { t: ThreadDetail; goOn: { action: string; after: () => unknown } | null; onClose: () => void }) {
  const { data: p } = useApi<{ budget_usd: number | null; spent_usd: number }>(`/api/projects/${t.project_id}`);
  if (!p) return null;
  const target = projectBudget(t.project_id, t.project_name, p.budget_usd, p.spent_usd);
  return <BudgetModal t={{ ...target, action: goOn?.action, save: v => target.save(v).then(() => { void goOn?.after(); }) }} onClose={onClose} />;
}

function ChangesModal({ agent, onClose, onSend }: { agent: string; onClose: () => void; onSend: (note: string) => void }) {
  const [v, setV] = useState('');
  return (
    <Modal title={`Ask ${agent} for changes`} onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!v.trim()} onClick={() => onSend(v.trim())}>Send</button></>}>
      <div className="field"><label htmlFor="ch-ta">What should change?</label><textarea className="inp" id="ch-ta" autoFocus value={v} onChange={e => setV(e.target.value)} style={{ minHeight: 120 }} /></div>
    </Modal>
  );
}
