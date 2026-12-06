// Pieces of a thread shared by the thread page and the inbox preview: events, decision cards, outputs.
import { useState } from 'react';
import { ApiError, invalidate, mediaUrl, post } from '../lib/api';
import { ms, rel } from '../lib/format';
import { AgentAvatar, AudioPlayer, Icon, StateIcon, UserAvatar, useToast } from './ui';

export interface Asset {
  id: string; kind: string; role?: string | null; mime_type?: string | null; status?: string; width?: number | null; height?: number | null;
  duration_ms?: number | null; created_at?: string; shot_number?: string | null; prompt?: string | null; license?: string; license_credit?: string | null;
  project_key?: string; project_name?: string; line_ref?: string | null; stub?: boolean | null; model_id?: string | null;
}

export interface Decision {
  id: string; gate: string | null; question: string; options: { label: string; consequence: string; action?: string }[];
  created_at?: string; recommended: number; status: 'pending' | 'answered' | 'withdrawn'; answered_option: number | null; answered_at: string | null; answered_by: string | null;
}

export interface ThreadEvent {
  id: string; kind: string; author_kind: string; body: string; data: Record<string, any>; created_at: string;
  user_name: string | null; user_initials: string | null; user_color: string | null;
  agent_name: string | null; agent_abbrev: string | null; agent_color: string | null;
}

export function DecisionCard({ d, agent, canAnswer = true }: { d: Decision; agent?: { abbrev: string | null; color: string | null; name: string | null }; canAnswer?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const pending = d.status === 'pending';
  const answer = async (i: number) => {
    setBusy(i);
    try {
      await post(`/api/decisions/${d.id}/answer`, { option: i });
      toast({ title: 'Answer recorded', body: `${d.options[i].label}. The coordinator wrote it to decisions.md.` });
      invalidate();
    } catch (e) { toast({ title: 'Could not answer', body: (e as ApiError).message, kind: 'error' }); }
    finally { setBusy(null); }
  };
  return (
    <div className="ev">
      <span className="who">{agent && <AgentAvatar abbrev={agent.abbrev} color={agent.color} name={agent.name} />}</span>
      <div className="nr-ask" style={{ border: `1px solid ${pending ? 'var(--accent-line)' : 'var(--line)'}`, background: pending ? 'var(--accent-soft)' : 'var(--bg-raised)', borderRadius: 10, padding: '12px 14px' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <StateIcon state={pending ? 'input' : 'done'} />
          <b style={{ color: 'var(--ink-1)', fontWeight: 500 }}>{d.question}</b>
          {d.gate && <span className="chip" style={{ marginLeft: 'auto' }}><Icon name="lock" sm />Gate</span>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {d.options.map((o, j) => {
            const chosen = !pending && d.answered_option === j;
            return (
              <button key={j} className="btn" disabled={!pending || !canAnswer || busy !== null} onClick={() => answer(j)}
                style={{ height: 'auto', padding: '8px 10px', justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal', ...(chosen ? { borderColor: 'var(--success)' } : {}) }}>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ color: 'var(--ink-1)' }}>
                    {o.label}
                    {j === d.recommended && pending && <span className="nr-pill nr-pill--review" style={{ marginLeft: 6 }}>Recommended</span>}
                    {chosen && <span className="nr-pill nr-pill--done" style={{ marginLeft: 6 }}>Chosen by {d.answered_by || 'a person'}</span>}
                  </span>
                  <span className="dim" style={{ fontSize: 12.5, fontWeight: 400 }}>{o.consequence}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="dimmer" style={{ fontSize: 12, marginTop: 8 }}>Only a person can answer this. An agent passing on an approval does not count.</div>
      </div>
    </div>
  );
}

export function AssetTile({ a, pick, picked, onPick, caption = true }: { a: Asset; pick?: boolean; picked?: boolean; onPick?: () => void; caption?: boolean }) {
  const label = a.shot_number ? `Shot ${a.shot_number}` : a.line_ref ? a.line_ref : a.kind.replace('_', ' ');
  if (a.kind === 'image') {
    return (
      <button className={`tile${picked ? ' sel' : ''}`} onClick={onPick} disabled={!pick && !onPick} aria-label={`${label}${a.prompt ? ': ' + a.prompt : ''}`} aria-pressed={pick ? !!picked : undefined}>
        <div className="art"><img src={mediaUrl(a.id)} alt="" loading="lazy" />{a.shot_number && <div className="badge"><span>{a.shot_number}</span></div>}{picked && <span className="pick" title="Picked"><Icon name="check" sm /></span>}</div>
        {caption && <div className="cap"><span className="t">{a.prompt || label}</span><span>{rel(a.created_at)}</span></div>}
      </button>
    );
  }
  if (a.kind.startsWith('audio')) {
    return (
      <div className="aud" style={{ gridTemplateColumns: 'auto 1fr' }}>
        <Icon name={a.kind === 'audio_recitation' ? 'mic' : a.kind === 'audio_music' ? 'music' : 'audio-lines'} sm />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <span className="nm nr-truncate">{label}{a.duration_ms ? ` · ${ms(a.duration_ms)}` : ''}{a.license_credit ? ` · ${a.license_credit}` : ''}</span>
          <AudioPlayer src={mediaUrl(a.id)} durationMs={a.duration_ms} label={label} wide />
        </div>
      </div>
    );
  }
  return (
    <a className="tref" href={mediaUrl(a.id)} target="_blank" rel="noreferrer">
      <Icon name={a.kind === 'video' ? 'clapperboard' : a.kind === 'render' ? 'film' : 'file-text'} sm />
      <span className="ttl">{label}{a.kind === 'video' ? ' · motion manifest' : a.kind === 'render' ? ' · edit list' : ''}</span>
      <span className="dimmer">{rel(a.created_at)}</span>
    </a>
  );
}

export function EventItem({ e, assets }: { e: ThreadEvent; assets: Map<string, Asset> }) {
  const time = <span>{rel(e.created_at)}</span>;
  const agent = <AgentAvatar abbrev={e.agent_abbrev} color={e.agent_color} name={e.agent_name} />;
  switch (e.kind) {
    case 'system':
      return <div className="ev sys"><span className="who"><Icon name="git-branch" sm /></span><span>{e.body} · {rel(e.created_at)}</span></div>;
    case 'tool_call':
      return (
        <div className="ev"><span className="who" />
          <div className="toolc"><Icon name={e.body.startsWith('memory') ? 'brain' : e.body.startsWith('sources') ? 'book-open' : e.body.startsWith('recordings') ? 'mic' : 'wand-sparkles'} sm />
            <span className="nm">{e.body}</span><span className="arg">{e.data.arg}</span><span className="res">{e.data.result}</span></div>
        </div>
      );
    case 'flag':
      return <div className="ev"><span className="who" /><div className="flag"><Icon name="triangle-alert" sm /><div>{e.body}</div></div></div>;
    case 'output': {
      if (e.data.text) {
        return (
          <div className="ev"><span className="who" />
            <div className="outdoc"><div className="h"><Icon name="file-text" sm /><span className="mono">{e.data.title || e.body}</span></div>
              <pre className="t-story-body" style={{ fontSize: 15 }}>{e.data.text}</pre></div>
          </div>
        );
      }
      const items = ((e.data.asset_ids || []) as string[]).map(id => assets.get(id)).filter(Boolean) as Asset[];
      const imgs = items.filter(a => a.kind === 'image'), rest = items.filter(a => a.kind !== 'image');
      return (
        <div className="ev"><span className="who" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            <div className="dimmer" style={{ fontSize: 12.5 }}>{e.body}{e.data.cost_usd ? ` · $${Number(e.data.cost_usd).toFixed(2)}` : ''}</div>
            {imgs.length > 0 && <div className="imgs">{imgs.map(a => <AssetTile key={a.id} a={a} caption={false} />)}</div>}
            {rest.length > 0 && <div className="audios">{rest.map(a => <AssetTile key={a.id} a={a} />)}</div>}
          </div>
        </div>
      );
    }
    case 'decision':
    case 'message':
    case 'job_update':
    case 'handoff':
    default: {
      const user = e.author_kind === 'user';
      return (
        <div className="ev">
          <span className="who">{user ? <UserAvatar initials={e.user_initials} color={e.user_color} name={e.user_name} /> : e.author_kind === 'system' ? <Icon name="git-branch" sm /> : agent}</span>
          <div>
            <div className="hd"><b>{user ? e.user_name : e.agent_name || 'Coordinator'}</b>{time}{e.kind === 'job_update' && <span className="chip">Job</span>}</div>
            <div className="tx">{e.body}</div>
          </div>
        </div>
      );
    }
  }
}
