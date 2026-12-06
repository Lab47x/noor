import { useEffect, useState } from 'react';
import { useWs } from '../App';
import { DecisionCard } from '../components/thread';
import { RecNeed } from '../components/Recording';
import { AgentAvatar, Empty, ErrorBox, Header, Icon, Loading, Pill, StateIcon, type ThreadRowData } from '../components/ui';
import { useApi } from '../lib/api';
import { rel } from '../lib/format';
import { Link, href } from '../lib/router';
import { uiState } from '../../shared/domain';
import type { ThreadDetail } from './Thread';

interface Inbox { threads: ThreadRowData[]; decisions: { id: string; thread_id: string; question: string; gate: string | null; created_at: string }[] }

/** Everything that needs a person: threads waiting on you, ready for review or failed, with their open decisions. */
export function InboxView() {
  const { ws } = useWs();
  const { data, error } = useApi<Inbox>(`/api/workspaces/${ws.slug}/inbox`);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { if (data && (!sel || !data.threads.some(t => t.id === sel))) setSel(data.threads[0]?.id ?? null); }, [data, sel]);
  const header = <Header crumbs={['Inbox']} right={data ? <span className="dimmer" style={{ fontSize: 12.5 }}>{data.threads.length} waiting on you</span> : null} />;
  if (error) return <>{header}<ErrorBox error={error} /></>;
  if (!data) return <>{header}<Loading /></>;
  if (!data.threads.length) return <>{header}<Empty>Nothing needs you right now. Threads that wait on a decision, a review or a recording show up here.</Empty></>;
  const cur = data.threads.find(t => t.id === sel);
  return (
    <>
      {header}
      <div className="body" style={{ padding: 0 }}>
        <div className="inbox">
          <div role="listbox" aria-label="Waiting on you">
            {data.threads.map(t => {
              const qs = data.decisions.filter(d => d.thread_id === t.id);
              return (
                <button key={t.id} className={`nrow${t.id === sel ? ' sel' : ''}${t.status === 'waiting_on_you' || qs.length ? ' unread' : ''}`} role="option" aria-selected={t.id === sel}
                  data-nav={href.thread(ws.slug, t.ref)} onClick={() => setSel(t.id)}>
                  <StateIcon state={uiState(t.status, t.blocked)} />
                  <span className="t">{t.title}</span>
                  <span className="w">{rel(t.updated_at)}</span>
                  <span className="b"><span className="mono">{t.ref}</span> · {qs.length ? qs[0].question : t.wait_reason || (t.status === 'ready_for_review' ? 'Ready for review' : t.status === 'failed' ? 'Failed' : t.last_activity)}</span>
                </button>
              );
            })}
          </div>
          <div>{cur ? <Preview key={cur.id} refId={cur.ref} /> : null}</div>
        </div>
      </div>
    </>
  );
}

function Preview({ refId }: { refId: string }) {
  const { ws } = useWs();
  const { data: t } = useApi<ThreadDetail>(`/api/workspaces/${ws.slug}/threads/${refId}`);
  const recs = useApi<{ blockers: { line_id: string; source_ref: string; message: string }[] }>(t && (t.type === 'voice' || t.type === 'edit') ? `/api/projects/${t.project_id}/readiness` : null);
  if (!t) return <Loading />;
  const pending = t.decisions.filter(d => d.status === 'pending');
  const lastAgent = [...t.events].reverse().find(e => e.kind === 'message' || e.kind === 'flag');
  return (
    <div style={{ padding: '22px clamp(16px,3vw,36px) 48px', maxWidth: 760 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
        <span className="mono dimmer">{t.ref}</span><span className="dimmer">·</span><span className="dimmer">{t.project_name}</span>
        <span className="grow" /><Link className="btn sm" to={href.thread(ws.slug, t.ref)}>Open thread <Icon name="chevron-right" sm /></Link>
      </div>
      <h1 className="t1" style={{ marginTop: 4 }}>{t.title}</h1>
      <div className="prop-row"><Pill status={t.status} blocked={t.blocked} /><span className="chip"><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} />{t.agent_name}</span></div>
      {t.wait_reason && <p className="lead" style={{ marginTop: 14 }}>{t.wait_reason}</p>}
      {lastAgent && !pending.length && <div className="feed" style={{ marginTop: 14 }}><div className="ev"><span className="who"><AgentAvatar abbrev={t.agent_abbrev} color={t.agent_color} name={t.agent_name} /></span><div><div className="hd"><b>{t.agent_name}</b><span>{rel(lastAgent.created_at)}</span></div><div className="tx">{lastAgent.body}</div></div></div></div>}
      {pending.length > 0 && <div className="feed" style={{ marginTop: 14 }}>{pending.map(d => <DecisionCard key={d.id} d={d} canAnswer={ws.role !== 'viewer'} agent={{ abbrev: t.agent_abbrev, color: t.agent_color, name: t.agent_name }} />)}</div>}
      {recs.data && recs.data.blockers.length > 0 && <div style={{ marginTop: 14 }}><RecNeed missing={recs.data.blockers} /></div>}
      {t.status === 'ready_for_review' && !pending.length && <div className="approve" style={{ marginTop: 14 }}><StateIcon state="review" /><div className="grow"><b style={{ fontWeight: 500 }}>Ready for review</b><div className="dim" style={{ fontSize: 12.5 }}>Open the thread to approve it or ask for changes.</div></div><Link className="btn pri" to={href.thread(ws.slug, t.ref)}>Review</Link></div>}
    </div>
  );
}
