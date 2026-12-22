import { useState } from 'react';
import { STATUS_LABEL } from '../../shared/domain';
import { useWs } from '../App';
import { AssetTile, DecisionCard, type Asset } from '../components/thread';
import { ErrorBox, Loading, Modal, useToast } from '../components/ui';
import { invalidate, post, useApi } from '../lib/api';
import { usd } from '../lib/format';
import { href, Link } from '../lib/router';
import type { ThreadDetail } from './Thread';
import { ScriptImportForm } from './ScriptEditor';
import { WorkInspector } from './WorkInspector';

type Output = Asset & { current_shot_id?: string; picked?: boolean; job_id?: string };
type CurrentWork = Omit<ThreadDetail, 'outputs'> & { outputs: Output[] };

function AdoptDraft({ p, initial, close }: { p: string; initial: string; close(): void }) {
  const { data, error } = useApi<{ script: null | { status: string; version: number } }>('/api/projects/' + p + '/script');
  return <Modal title="Review as a new script draft" onClose={close} wide>
    {error ? <ErrorBox error={error} /> : !data ? <Loading /> : <>
      <p className="dim">Edit this proposal before creating a complete new version. Include all scenes you want to keep.</p>
      <ScriptImportForm projectId={p} initial={initial} version={data.script?.version} locked={data.script?.status === 'locked'}
        onCancel={close} onDone={close} />
    </>}
  </Modal>;
}

/** Expand only the selected work item. The response and decisions come from the same source as the specialist view. */
export function ChatWork({ id, canEdit, reply }: { id: string; canEdit: boolean; reply(): void }) {
  const { ws } = useWs();
  const toast = useToast();
  const path = '/api/threads/' + id;
  const { data: t, error } = useApi<CurrentWork>(path);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [draft, setDraft] = useState('');
  if (error) return <ErrorBox error={error} />;
  if (!t) return <Loading />;
  const pass = t.latest_pass;
  const pending = t.decisions.filter(d => d.status === 'pending');
  const ready = t.status === 'ready_for_review' && pass?.status === 'ready_for_review';
  const jobs = new Set(pass?.job_ids || []);
  const displayPass = ready || (t.status === 'resolved' && pass?.status === 'ready_for_review');
  const result = displayPass && t.events.find(e => e.kind === 'message' && jobs.has(e.data?.job_id));
  const outputs = displayPass ? t.outputs.filter(a => a.job_id && jobs.has(a.job_id)) : [];
  const placeholders = t.checklist.some(step => step.text.startsWith('Placeholder pass'));
  const run = canEdit && !pending.length && !t.blocked && ['queued', 'working', 'failed', 'waiting_on_you'].includes(t.status);
  const action = async (request: () => Promise<unknown>, title: string) => {
    setBusy(true);
    try { await request(); toast({ title }); }
    catch (e) { toast({ title: 'Check this work', body: (e as Error).message, kind: 'error' }); }
    finally { setBusy(false); setConfirm(false); invalidate(); }
  };
  const transition = (actionName: string, title: string) => action(() =>
    post(path + '/transition', { action: actionName, pass_id: pass?.id }), title);
  return <section className="chat-work" aria-label={'Work for ' + t.ref}>
    <div className="work-label"><span>{t.agent_name || t.ref}</span><span>{STATUS_LABEL[t.status]}</span></div>
    {t.blocked && <p>Waiting for {t.depends_on.filter(d => d.status !== 'resolved').map(d => d.ref).join(', ')}.</p>}
    {t.wait_reason && <p>{t.wait_reason}</p>}
    {pending.map(d => <DecisionCard key={d.id} d={d} canAnswer={canEdit} />)}
    {displayPass && <>
      {placeholders ? <p>Sample text only. Connect a model to write a real draft.</p> : result &&
        <div className="chat-result">{result.body}</div>}
      {!!outputs.length && <div className="imgs">{outputs.map(a => {
        const pick = ready && canEdit && a.kind === 'image' && !!a.current_shot_id;
        return <AssetTile key={a.id} a={a} picked={a.picked} pick={pick} caption={false}
          onPick={pick && !busy ? () => action(() => post('/api/shots/' + a.current_shot_id + '/keyframe', { asset_id: a.id }), 'Keyframe picked') : undefined} />;
      })}</div>}
      {ready && canEdit && outputs.some(a => a.current_shot_id && a.kind === 'image') && <p>Choose an image to set the shot’s keyframe.</p>}
      {t.type === 'edit' && <Link className="btn sm" to={href.project(ws.slug, t.project_key)}>Review export</Link>}
    </>}
    {confirm && run && <div className="chat-confirm">
      <p>{t.type === 'edit' ? 'Queue a local render of the current cut.' :
        'Run one pass with the configured providers. Connected services may charge for this work.'}</p>
      <p>Thread cost {usd(t.cost_usd)} · Budget {usd(t.budget_usd)}</p>
      <div className="chat-actions">
        <button className="btn pri sm" disabled={busy} onClick={() => action(() => post(path + '/run'), 'Pass submitted')}>{busy ? 'Running…' : 'Run one pass'}</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
      </div>
    </div>}
    <div className="chat-actions">
      {run && !confirm && <button className="btn sm pri" onClick={() => setConfirm(true)} disabled={busy}>Run to review</button>}
      {canEdit && t.status === 'idle' && <button className="btn sm" disabled={busy} onClick={() => transition('resume', 'Work queued')}>Resume</button>}
      {canEdit && ready && !pending.length && !placeholders && <>
        {t.type === 'script' && result && <button className="btn sm pri" onClick={() => setDraft(result.body)}>Use as draft</button>}
        {t.type === 'script' && <button className="btn sm" disabled={busy}
          title="Request a review of the version on the Script tab"
          onClick={() => action(() => post(path + '/script-review'), 'Review the current version on the Script tab')}>Review working script</button>}
        <button className="btn sm" disabled={busy} title="Accept this pass only. This does not lock a script or approve spending."
          onClick={() => transition('approve', 'Pass accepted')}>Accept pass</button>
      </>}
      {canEdit && <button className="btn sm" disabled={busy} onClick={reply}>Reply here</button>}
      {canEdit && <button className="btn sm ghost" onClick={() => setInspect(true)}>Inspect work</button>}
      <Link className="dim" to={href.thread(ws.slug, t.ref)}>Open thread</Link>
    </div>
    {inspect && <WorkInspector threadId={id} onClose={() => setInspect(false)} />}
    {draft && <AdoptDraft p={t.project_id} initial={draft} close={() => setDraft('')} />}
  </section>;
}
