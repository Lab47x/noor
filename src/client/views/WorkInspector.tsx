import { useEffect, useState } from 'react';
import type { WorkInspection } from '../../api/routes/inspection';
import { cameraMoves } from '../../shared/shotGuide';
import { useWs } from '../App';
import { ErrorBox, Icon, Loading, Modal, Pill } from '../components/ui';
import { get, mediaUrl, postMedia } from '../lib/api';
import { ms } from '../lib/format';
import { href, Link } from '../lib/router';
import { useMediaUrl } from './useMediaUrl';
import '../styles/work-inspector.css';

type Asset = WorkInspection['assets'][number];
type Job = WorkInspection['jobs'][number];
type Guide = WorkInspection['guides'][number];
type Props = { threadId: string; onClose: () => void };
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const date = (value: string) => new Date(value).toLocaleString();
const readable = (value: string) => value.replaceAll('_', ' ');

export function WorkInspector({ threadId, onClose }: Props) {
  return <Modal title="Work inspector" wide onClose={onClose}>
    <Snapshot key={threadId} threadId={threadId} onClose={onClose} />
  </Modal>;
}

// A snapshot can contain many long prompts. Load it on demand, outside the polling cache.
function Snapshot({ threadId, onClose }: Props) {
  const { ws } = useWs();
  const [work, setWork] = useState<WorkInspection>();
  const [error, setError] = useState<Error>();
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState('Jobs');
  useEffect(() => {
    let live = true;
    get<WorkInspection>('/api/threads/' + threadId + '/inspection').then(
      result => { if (live) setWork(result); },
      e => { if (live) setError(e); },
    );
    return () => { live = false; };
  }, [threadId, refresh]);
  const reload = () => { setWork(undefined); setError(undefined); setRefresh(n => n + 1); };
  if (error) return <><ErrorBox error={error} /><button className="btn sm" onClick={reload}>Try again</button></>;
  if (!work) return <Loading />;
  const { jobs, passes, renders, guides, decisions, current, note } = work;
  const sum = (stub: boolean) => money(jobs.reduce((n, j) => (j.provider === 'stub') === stub ? n + j.recorded : n, 0));
  const planned = renders.filter(r => r.shots.length);
  const tabs = { Jobs: jobs.length + renders.length, 'Brief history': passes.length, Camera: guides.length + planned.length, Decisions: decisions.length };
  const assets = new Map(work.assets.map(a => [a.id, a]));
  const passByJob = new Map(passes.flatMap(p => p.job_ids.map(id => [id, p] as const)));
  return <div className="work-inspector">
    <div className="wi-row">
      <span className="mono dim">{work.ref}</span><Pill status={work.status} />
      {work.agent}<span className="grow" />
      <button className="btn sm ghost" onClick={reload}><Icon name="refresh-cw" sm />Refresh</button>
      <Link className="btn sm" to={href.thread(ws.slug, work.ref)} onClick={onClose}>Open thread</Link>
    </div>
    <h2>{work.title}</h2>
    {note && <div className="dim">Frame {note.frame} at {note.fps} fps · {note.shot_number ? 'Shot ' + note.shot_number : 'Gap'} · Cut {note.cut_key.slice(0, 8)}</div>}
    <details className="wi-box" open={!tabs.Jobs}>
      <summary>Current brief · v{current.revision}</summary>
      <div className="wi-text">{current.effective_brief || work.title}</div>
    </details>
    <div className="wi-money">
      <span>Recorded <b>{sum(false)}</b></span>
      {jobs.some(j => j.provider === 'stub') && <span>Simulated <b>{sum(true)}</b></span>}
      {!!work.budget && <span>Thread limit <b>{money(work.budget)}</b></span>}
    </div>
    <div className="dim wi-sub">Thread jobs only. Includes recorded costs on failed attempts. Connector credits are tracked separately.</div>
    <div className="wi-row wi-tabs" role="group" aria-label="Inspect work">
      {Object.entries(tabs).map(([name, count]) => <button className={'btn sm ' + (tab === name ? '' : 'ghost')}
        key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name} · {count}</button>)}
    </div>
    {tab === 'Jobs' && <>
      {!tabs.Jobs && <div className="dim">No jobs or renders have been recorded for this thread.</div>}
      {renders.map(r => <section className="wi-box" key={r.id}>
        <strong>Local render · {r.language} · {r.status}</strong>
        <div className="dim">{[date(r.created_at), ms(r.duration_ms), r.encoder, r.pass_id && 'Pass ' + r.pass_id.slice(0, 8)].filter(Boolean).join(' · ')}</div>
        {r.outputs.map(id => <Preview key={id} asset={assets.get(id)} label="Export" />)}
      </section>)}
      {jobs.map((j, i) => <JobRecord key={j.id} job={j} pass={passByJob.get(j.id)} assets={assets} latest={i === 0} />)}
    </>}
    {tab === 'Brief history' && <>
      <Text label="Original brief · v1" value={work.brief || work.title} />
      {!passes.length && <div className="dim">No versioned passes recorded yet.</div>}
      {passes.map(p => <details className="wi-box" key={p.id}>
        <summary>v{p.revision} · {readable(p.status)} · {date(p.started_at)}</summary>
        <div className="wi-text">{p.effective_brief || work.title}</div>
        <div className="dim wi-sub">{p.finished_at ? 'Finished ' + date(p.finished_at) : 'In progress'} · Pass {p.id.slice(0, 8)}</div>
        {p.job_ids.map(id => <div className="mono wi-sub" key={id}>Job {id}</div>)}
      </details>)}
    </>}
    {tab === 'Camera' && <>
      {planned.map(r => <details key={r.id} className="wi-box">
        <summary>Render plan · {date(r.created_at)} · {r.fps} fps · {r.status}</summary>
        {r.shots.map((s, i) => <details className="wi-copy" key={i}>
          <summary>{s.label ? 'Shot ' + s.label : 'Gap'} · {cameraMoves[s.move as keyof typeof cameraMoves] || s.move} · {s.start_ms} ms · {ms(s.duration_ms)}</summary>
          {s.asset_id ? <Preview asset={assets.get(s.asset_id)} label="Render source" /> : 'No picture'}
        </details>)}
      </details>)}
      {!!guides.length && <div className="dim">Saved rehearsals for these shots. A guide records camera intent and may differ from the take.</div>}
      {!tabs.Camera && <div className="dim">No camera guides or render plans linked to this work.</div>}
      {guides.map(g => <Rehearsal key={g.id} guide={g} projectId={work.project_id} />)}
      <Link to={href.project(ws.slug, work.project_key, 'storyboard')} onClick={onClose} className="btn sm">Open storyboard</Link>
    </>}
    {tab === 'Decisions' && <>
      {!decisions.length && <div className="dim">No decisions or reviews recorded.</div>}
      {decisions.map(d => <section key={d.id} className="wi-box">
        <div className="dim wi-sub">{[d.person, date(d.at), d.status === 'activity' ? '' : d.status, d.pass_id && 'Pass ' + d.pass_id.slice(0, 8)].filter(Boolean).join(' · ')}</div>
        <strong>{d.question}</strong>{d.answer && <div>{d.answer}</div>}{d.note && <div className="wi-text">{d.note}</div>}
      </section>)}
    </>}
  </div>;
}

function Text({ label, value }: { label: string; value: string | null }) {
  return value ? <details className="wi-copy"><summary>{label}</summary><div className="wi-text" dir="auto">{value}</div></details> : null;
}

function JobRecord({ job: j, pass, assets, latest }: {
  job: Job; pass?: WorkInspection['passes'][number]; assets: Map<string, Asset>; latest: boolean;
}) {
  const settings = Object.entries(j.settings).map(([key, value]) => key + ' ' + value).join(' · ');
  const refCount = j.output_asset_ids.map(id => assets.get(id)?.ref_count).find(n => n != null);
  let next = 0;
  return <details className="wi-box" open={latest}>
    <summary>{[j.shot_number && 'Shot ' + j.shot_number, j.capability === 'llm' ? 'Text' : readable(j.capability),
      pass && 'Brief v' + pass.revision, j.status, pass?.status === 'superseded' && 'Superseded',
      (j.provider === 'stub' ? 'Simulated ' : '') + money(j.recorded)].filter(Boolean).join(' · ')}</summary>
    <div className="wi-sub">{j.provider} · {j.model_id} · {date(j.created_at)}</div>
    <div className="wi-sub dim">Estimate {money(j.estimate)} · Attempts {j.attempts}{settings && ' · ' + settings}</div>
    <Text label="Prompt" value={j.prompt} />
    <Text label="System instructions" value={j.system} />
    <Text label="Spoken text" value={j.text} />
    <Text label="Previous line" value={j.previous} />
    <Text label="Next line" value={j.next} />
    {!!j.requested.length && <details className="wi-copy">
      <summary>References · {j.requested.length} requested{j.loaded_reference_ids && ' · ' + j.loaded_reference_ids.length + ' loaded'}
        {refCount != null && ' · ' + refCount + ' used by adapter'}</summary>
      <div className="dim wi-sub">Loaded images reached the adapter. Models may accept fewer images.</div>
      <div className="wi-grid">{j.requested.map((id, i) => {
        const position = j.loaded_reference_ids?.[next] === id ? ++next : null;
        const status = !j.loaded_reference_ids ? 'Loading unverified' : position ? 'Loaded #' + position : 'Skipped';
        return <Preview key={i} asset={assets.get(id)} label={'Slot ' + (i + 1) + ' · ' + status} />;
      })}</div>
    </details>}
    <Text label="Response" value={j.answer} />
    {!!j.output_asset_ids.length && <div className="wi-grid">{j.output_asset_ids.map((id, i) =>
      <Preview key={id} label={'Take ' + (i + 1)} asset={assets.get(id)} />)}</div>}
    <div className="wi-sub dim mono">Job {j.id}{pass && ' · Pass ' + pass.id.slice(0, 8)}</div>
  </details>;
}

function Preview({ asset: a, label }: { asset?: Asset; label: string }) {
  const [full, setFull] = useState(false);
  const [missing, setMissing] = useState(false);
  if (!a) return <div className="dim">{label} · Unavailable</div>;
  const url = mediaUrl(a.id);
  const lost = () => setMissing(true);
  return <div className={'wi-preview' + (full ? ' full' : '')}>
    <div>{label} · {a.status}</div>
    {!a.has_file || missing ? <div className="dim">Preview unavailable</div> :
      a.kind === 'image' ? <button className="wi-image" aria-label={(full ? 'Reduce ' : 'Enlarge ') + label}
        aria-pressed={full} onClick={() => setFull(!full)}><img loading="lazy" alt={label} src={url} onError={lost} /></button> :
      a.mime_type?.startsWith('video/') ? <video src={url} controls preload="none" onError={lost} /> :
      a.mime_type?.startsWith('audio/') ? <audio src={url} controls preload="none" onError={lost} /> :
      <a className="btn sm" download href={url}>Save {readable(a.role || a.kind)}</a>}
    <div className="wi-sub dim">{[readable(a.role || a.kind), a.width && a.height && a.width + ' × ' + a.height,
      ms(a.duration_ms), a.seed && 'Seed ' + a.seed, a.model, readable(a.license), a.license_credit].filter(Boolean).join(' · ')}</div>
    <Text label="Provider revision" value={a.revised_prompt} />
    <div className="wi-sub mono dim">{a.id}</div>
  </div>;
}

function Rehearsal({ guide: g, projectId }: { guide: Guide; projectId: string }) {
  const [show, setShow] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState('');
  const clip = useMediaUrl(blob);
  useEffect(() => {
    if (!show) return;
    const abort = new AbortController();
    postMedia('/api/projects/' + projectId + '/guide/shots/' + g.shot_id + '/clip', { revision: g.id }, abort.signal)
      .then(data => { if (!abort.signal.aborted) setBlob(data); })
      .catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [show, projectId, g.shot_id, g.id]);
  const s = g.settings;
  return <section className="wi-box">
    <strong>Shot {g.number} · Guide v{g.version} · {cameraMoves[s.move]}</strong>
    <div>{s.lensMm} mm · {s.distance}% travel · Starts at frame {s.startFrame} · {g.frames} frames at {g.fps} fps</div>
    <div className="dim">{g.approved_at ? 'Approved by ' + (g.approved_by ?? 'former member') + ' · ' + date(g.approved_at) : 'Unapproved'}</div>
    {show ? error ? <div role="alert">{error}</div> : clip ? <video aria-label="Camera rehearsal" controls src={clip} /> : <Loading />
      : <button className="btn sm" onClick={() => setShow(true)}>Load rehearsal</button>}
  </section>;
}
