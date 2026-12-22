import { useState } from 'react';
import { REVIEW_STAGES, type Stage, type Review, type HandoverState, type HandoverDetail, type StageSnapshot } from '../../shared/handovers';
import { cameraMoves } from '../../shared/shotGuide';
import { useWs } from '../App';
import { ErrorBox, Icon, Loading, Modal, useToast } from '../components/ui';
import { invalidate, mediaUrl, post, useApi } from '../lib/api';
import { ms } from '../lib/format';
import { Link, href } from '../lib/router';
import { FilmPlayer } from './FilmPlayer';
import type { ProjectDetail } from './Project';
import '../styles/handovers.css';

export interface ReviewTarget { stage?: Stage; id?: string }
type Open = (target?: ReviewTarget) => void;
const labels = { storyboard: 'Storyboard', prototype: 'Prototype', production: 'Production' };
const status = { pending: 'In review', approved: 'Approved', changes_requested: 'Changes requested', withdrawn: 'Withdrawn' };
const stamp = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const stateLabel = (r: Review) => r.reopened_at ? 'Reopened' : status[r.status] + (r.stale ? ' · Earlier version' : '');
const version = (r: Review) => labels[r.stage] + ' v' + r.version;

export function Handovers({ project, target, open }: { project: ProjectDetail; target?: ReviewTarget; open: Open }) {
  const path = '/api/projects/' + project.id + '/handovers';
  const { data, error } = useApi<HandoverState>(path);
  const current = data?.current_stage;
  return <>
    <nav className="stage-strip" aria-label="Film reviews">
      {REVIEW_STAGES.map((s, i) => {
        const stage = data?.stages[s];
        const approved = stage?.approved;
        return <button key={s} type="button" onClick={() => open({ stage: s })} aria-current={current === s ? 'step' : undefined}>
          <span className="stage-count">{approved ? <Icon name="check" sm /> : i + 1}</span>
          {labels[s]}{approved ? <small>v{approved.version} approved</small> : stage?.pending && <small>In review</small>}
        </button>;
      })}
      <span className="stage-future" aria-current={current === 'production' ? 'step' : undefined}>
        <span className="stage-count">3</span>Production{current === 'production' && ' brief ready'}
      </span>
      <button className="btn sm ghost" onClick={() => { if (error) invalidate(); open({}); }}><Icon name="file-text" sm />Reviews{error && ' · Retry'}</button>
    </nav>
    {target && <Modal title="Stage reviews" wide onClose={() => open()}>
      {error ? <ErrorBox error={error} /> : !data ? <Loading /> :
        <ReviewPanel key={target.id || target.stage || 'current'} project={project} path={path} target={target} state={data} open={open} />}
    </Modal>}
  </>;
}

interface ScriptReview {
  id: string; version: number; snapshot: NonNullable<StageSnapshot['script']>;
  options: { action: string; label: string }[];
}

function ReviewPanel({ project, path, target, state, open }: {
  project: ProjectDetail; path: string; target: ReviewTarget; state: HandoverState; open: Open;
}) {
  const { ws } = useWs();
  const toast = useToast();
  // Pin the selected review even when a poll reports a later cut or a collaborator's decision.
  const [initialStage] = useState<Stage>(() => target.stage ?? state.history.find(r => r.id === target.id)?.stage ??
    (state.current_stage === 'production' ? 'prototype' : state.current_stage));
  const [selected, setSelected] = useState(target.id ?? state.stages[initialStage].pending?.id ?? state.stages[initialStage].approved?.id);
  const { data, error } = useApi<HandoverDetail>(selected ? path + '/' + selected : null);
  const stage = data?.review.stage ?? initialStage;
  const today = state.stages[stage];
  const [script, setScript] = useState<ScriptReview>();
  const [note, setNote] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const history = state.history.filter(r => r.stage === stage);
  const review = data?.review;
  const parent = state.history.find(r => r.id === review?.parent_id);
  const current = today.pending || today.approved;
  const warnings = data?.warnings ?? today.warnings;
  const editable = state.can_edit && !busy;
  const approved = review && !review.stale && review.status === 'approved';
  const pending = review && !review.stale && review.status === 'pending';
  const reset = () => { setNote(''); setAck(false); setProblem(''); };
  const view = (id?: string) => { reset(); setScript(undefined); setSelected(id); };
  async function run(action: () => Promise<void>) {
    if (!editable) return;
    setBusy(true); setProblem('');
    try { await action(); reset(); }
    catch (e) { setProblem((e as Error).message); }
    finally { invalidate(); setBusy(false); }
  }
  const decide = (action: 'approve' | 'withdraw' | 'request_changes' | 'reopen') => run(async () => {
    const saved = await post<Review>(path + '/' + selected + '/decision', { action, note, acknowledge_warnings: ack });
    toast({ title: version(saved) + ' · ' + stateLabel(saved), body: 'Saved in the project conversation. No credits spent.' });
  });
  const requestReview = () => run(async () => {
    const saved = await post<Review>(path, { stage, key: today.key });
    view(saved.id);
  });
  const revisit = () => <button className="btn sm" disabled={busy} onClick={() => view(current?.id)}>View current work</button>;
  const message = <label className="stage-note">Review note
    <textarea className="inp" rows={2} value={note} onChange={e => setNote(e.target.value)} disabled={busy}
      placeholder="Describe any changes you want…" maxLength={2000} /></label>;
  return <div className="stage-panel">
    <div className="stage-actions">
      {REVIEW_STAGES.map(s => <button key={s} className="btn sm" aria-pressed={s === stage} disabled={busy}
        onClick={() => s === stage ? view(state.stages[s].pending?.id || state.stages[s].approved?.id) : open({ stage: s })}>{labels[s]}</button>)}
      <span className="grow" />
      {history.length > 0 && <select aria-label="Review history" className="chat-scope" disabled={busy} value={selected || ''}
        onChange={e => view(e.target.value || undefined)}>
        <option value="">Current work</option>
        {history.map(r => <option value={r.id} key={r.id}>v{r.version} · {stateLabel(r)}</option>)}
      </select>}
    </div>
    <p className="dimmer">Creative review only. No credits are spent and no generation starts.</p>
    {script ? <>
      <h2>Script v{script.version} · {script.snapshot.script.title}</h2>
      <p>Locking preserves these words. Future rewrites will start a new version.</p>
      <ScriptContent value={script.snapshot} />
      {message}
      <div className="stage-actions">
        {script.options.map((o, index) => <button key={index} className={'btn' + (o.action === 'approve' ? ' pri' : '')}
          disabled={!editable || (o.action === 'revise' && !note.trim())} onClick={() => run(async () => {
            await post('/api/decisions/' + script.id + '/answer', { option: index, note });
            toast({ title: o.action === 'approve' ? 'Script locked' : 'Changes requested' });
            view();
          })}>{o.label}</button>)}
        <button className="btn ghost" onClick={() => view()} disabled={busy}>Back</button>
      </div>
    </> : !selected ? <>
      <h2>{labels[stage]} · Current work</h2>
      <p>{stage === 'storyboard' ? 'Check the script, shot order, framing and references before you move to timing.' :
        'Play the whole film with the selected images, timing and sound before handing it to production.'}</p>
      {!current && history.length > 0 && <div className="stage-hint">
        <b>{version(history[0])} · {stateLabel(history[0])}</b>
        <p>{history[0].reopen_note || history[0].note || 'A new review is needed for the current work.'}</p>
        <button className="btn sm" onClick={() => view(history[0].id)}>Inspect previous review</button>
      </div>}
      {today.blockers.length > 0 && <div className="stage-hint"><b>Before review</b>
        <Issues items={today.blockers} />
        <div className="stage-actions">
          {stage === 'prototype' && !state.stages.storyboard.approved ?
            <button className="btn sm" onClick={() => open({ stage: 'storyboard' })}>Review storyboard</button> : <>
              {state.script_status && state.script_status !== 'locked' && state.can_edit &&
                <button className="btn pri sm" disabled={busy} onClick={() => run(async () =>
                  setScript(await post<ScriptReview>('/api/projects/' + project.id + '/script-review')))}>Review script v{state.script_version}</button>}
              <Link className="btn sm" onClick={() => open()} to={href.project(ws.slug, project.key, 'script')}>Open script</Link>
              {state.script_status && <Link className="btn sm" onClick={() => open()} to={href.project(ws.slug, project.key, 'storyboard')}>Open storyboard</Link>}
            </>}
        </div>
      </div>}
      <Issues items={warnings} />
      {current ? <button className="btn pri" onClick={() => view(current.id)}>View {version(current)}</button> :
        state.can_edit && !today.blockers.length && <button className="btn pri" disabled={busy} onClick={requestReview}>Request {stage} review</button>}
    </> : error ? <ErrorBox error={error} /> : !review || !data ? <Loading /> : <>
      <h2>{version(review)} · {stateLabel(review)}</h2>
      <p>Requested by {review.requested_by} · {stamp(review.requested_at)}</p>
      {parent && <button className="btn sm" onClick={() => open({ id: parent.id })}>Based on {version(parent)}</button>}
      {review.answered_at && <p>{status[review.status]} by {review.answered_by} · {stamp(review.answered_at)}{review.acknowledged_warnings && ' · Warnings accepted'}</p>}
      {review.note && <blockquote>{review.note}</blockquote>}
      {review.reopened_at && <p>Reopened by {review.reopened_by} · {stamp(review.reopened_at)}<br />{review.reopen_note}</p>}
      {review.stale && <div className="stage-hint">
        <b>Saved for reference</b>
        <Issues items={data.changes} />
        {data.blockers.length > 0 && <details><summary>Before a fresh review</summary><Issues items={data.blockers} /></details>}
        {revisit()}
      </div>}
      {approved && <div className="stage-hint">
        {stage === 'storyboard' ? <button className="btn pri sm" onClick={() => open({ stage: 'prototype' })}>Review prototype</button> :
          <b>Ready for production planning. Paid work requires separate approval.</b>}
      </div>}
      <Evidence key={review.id} projectId={project.id} snapshot={data.snapshot} title={version(review)} />
      <Issues items={warnings} />
      {state.can_edit && <>
        {pending && warnings.length > 0 && <label className="stage-ack">
          <input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} disabled={busy} />
          I accept these warnings for this {stage}.</label>}
        {(pending || approved) && message}
        {approved && <p>Include a reason to reopen this {stage}.{stage === 'storyboard' && ' The prototype will also need a fresh review.'} Earlier versions stay available.</p>}
        <div className="stage-actions stage-decide">
          {pending && <>
            <button className="btn pri" disabled={busy || (warnings.length > 0 && !ack)} onClick={() => decide('approve')}>Approve {stage}</button>
            <button className="btn" disabled={busy || !note.trim()} onClick={() => decide('request_changes')}>Request changes</button>
          </>}
          {review.status === 'pending' && <button className="btn ghost" disabled={busy} onClick={() => decide('withdraw')}>Withdraw review</button>}
          {approved && <button className="btn" disabled={busy || !note.trim()} onClick={() => decide('reopen')}>Reopen {stage}</button>}
          {!review.stale && !pending && !approved && revisit()}
        </div>
      </>}
    </>}
    {problem && <p className="stage-hint" role="alert">{problem}</p>}
    {!state.can_edit && <p className="dimmer">View only. An editor can request or decide a review.</p>}
  </div>;
}

function Issues({ items }: { items: string[] }) {
  return items.length ? <ul className="stage-issues">{items.map((issue, i) => <li key={i}>{issue}</li>)}</ul> : null;
}

function ScriptContent({ value }: { value: ScriptReview['snapshot'] }) {
  return <div className="stage-script">
    {value.script.logline && <p>{value.script.logline}</p>}
    {value.script.synopsis && <p>{value.script.synopsis}</p>}
    {value.script.source_ref && <p>{value.script.source_ref}</p>}
    {value.scenes?.map(({ scene, lines }) => <section key={scene.id}><b>{scene.number} · {scene.title}</b>
      {lines?.map(line => <p key={line.id} dir="auto"><small>{line.speaker_label || line.kind}</small> {line.text}</p>)}</section>)}
  </div>;
}

function Evidence({ projectId, snapshot: s, title }: { projectId: string; snapshot: StageSnapshot; title: string }) {
  const [playing, play] = useState(false);
  const cut = s.timeline;
  const refs = [...s.cast.map(c => ({ name: c.name, ids: c.reference_sheet_asset_ids })),
    ...(s.style ? [{ name: s.style.name, ids: s.style.reference_asset_ids }] : [])];
  const times = new Map(cut?.scenes.flatMap(scene => scene.shots.map(sh => [sh.id, sh.duration_ms] as const)));
  return <section className="stage-evidence" aria-label="Saved material">
    <div className="stage-actions">
      {cut && <button className="btn pri" onClick={() => play(true)}><Icon name="play" sm />Play saved prototype</button>}
      <span>{s.aspect} · {s.shots.length} {s.shots.length === 1 ? 'shot' : 'shots'}{cut && ' · ' + ms(cut.duration_ms) + ' · ' + (cut.fps ?? 30) + ' fps'}</span>
    </div>
    {playing && cut && <FilmPlayer projectId={projectId} aspect={s.aspect}
      snapshot={{ title, aspect: s.aspect, timeline: cut }} onClose={() => play(false)} />}
    <div className="stage-board">
      {s.shots.map(sh => <article key={sh.id}>
        {sh.asset_id && <img loading="lazy" src={mediaUrl(sh.asset_id)} alt={'Shot ' + sh.number} style={{ aspectRatio: s.aspect.replace(':', '/') }} />}
        <b>{sh.number} · {sh.scene}</b>
        <small>{cameraMoves[sh.move as keyof typeof cameraMoves] || sh.move}{times.has(sh.id) && ' · ' + ms(times.get(sh.id))}{sh.placeholder && ' · Placeholder'}</small>
        <details><summary>Shot direction</summary><p>{sh.description}</p>
          {sh.prompt && <p>{sh.prompt}</p>}
        </details>
      </article>)}
    </div>
    {s.script && <details><summary>Locked script v{s.version}</summary><ScriptContent value={s.script} /></details>}
    {(s.instructions || s.directions.length > 0 || refs.length > 0) && <details>
      <summary>Direction, cast and style</summary>
      {s.instructions && <p>{s.instructions}</p>}
      {s.directions.map((d, i) => <blockquote key={i}>{d}</blockquote>)}
      {refs.map(({ name, ids }, index) => <div key={index}><b>{name}</b><div className="stage-board">
        {ids.map(id => <img key={id} loading="lazy" alt={name} src={mediaUrl(id)} />)}
      </div></div>)}
    </details>}
    {s.guides.length > 0 && <details><summary>Approved camera guides · {s.guides.length}</summary>
      {s.guides.map(({ id, number, version, settings: g }) => <p key={id}>Shot {number} · v{version} · {cameraMoves[g.move]} · {g.lensMm} mm · frame {g.startFrame} · {g.distance}% travel</p>)}
    </details>}
    <details><summary>Inspect captured inputs</summary><pre>{JSON.stringify(s, null, 2)}</pre></details>
  </section>;
}
