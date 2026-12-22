import { useState } from 'react';
import type { Timeline } from '../../shared/timeline';
import { timecode } from '../../shared/filmPlayback';
import { useWs } from '../App';
import { ErrorBox } from '../components/ui';
import { invalidate, patch, post, useApi } from '../lib/api';
import { href, Link } from '../lib/router';
import '../styles/film-notes.css';

interface FrameNote {
  id: string; frame: number; fps: number; body: string; author: string | null; cut_key: string;
  shot_number: string | null; scene_number: number; resolved_at: string | null; thread_ref: string | null;
}
interface Props { projectId: string; timeline: Timeline; frame: number; onSeek(frame: number): void }

export function FrameNotes({ projectId, timeline, frame, onSeek }: Props) {
  const { ws } = useWs();
  const path = '/api/projects/' + projectId + '/film-notes';
  const { data, error } = useApi<{ notes: FrameNote[]; can_edit: boolean }>(path);
  const [pinned, setPinned] = useState<number | null>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [assign, setAssign] = useState<string | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data || !timeline.review_key) return null;
  const current = data.notes.filter(n => n.cut_key === timeline.review_key).sort((a, b) => a.frame - b.frame);
  const previous = data.notes.filter(n => n.cut_key !== timeline.review_key);

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setIssue('');
    try { await action(); invalidate(); }
    catch (err) { setIssue((err as Error).message); }
    finally { setBusy(false); }
  }
  function addNote() {
    if (pinned === null || !body.trim() || busy) return;
    void change(async () => {
      await post(path, { frame: pinned, cut_key: timeline.review_key, body });
      setPinned(null);
      setBody('');
    });
  }
  const noteRow = (n: FrameNote, active: boolean) => (
    <div className="film-note" key={n.id}>
      <div className="film-row">
        {active ? <button className="btn sm" onClick={() => onSeek(n.frame)}>{timecode(n.frame, n.fps)}</button>
          : <span className="mono">{timecode(n.frame, n.fps)} · {n.fps} fps</span>}
        <span className="dim">{n.shot_number ? 'Shot ' + n.shot_number : 'Scene ' + n.scene_number} · {n.author ?? 'Former member'}</span>
        {n.resolved_at && <span className="chip">Resolved</span>}
        <span className="grow" />
        {n.thread_ref && <Link className="btn sm" to={href.thread(ws.slug, n.thread_ref)}>{n.thread_ref}</Link>}
        {active && data.can_edit && !n.resolved_at && !n.thread_ref &&
          <button className="btn ghost sm" disabled={busy} onClick={() => setAssign(assign === n.id ? null : n.id)}>Assign…</button>}
        {active && data.can_edit && <button className="btn ghost sm" disabled={busy} onClick={() =>
          change(() => patch(path + '/' + n.id, { resolved: !n.resolved_at }))}>{n.resolved_at ? 'Reopen' : 'Resolve'}</button>}
      </div>
      <p>{n.body}</p>
      {assign === n.id && !n.thread_ref && !n.resolved_at && <div className="film-row">
        <span className="dim">Create a thread with the note and frame context. You choose when to run it.</span>
        {(['revision', 'continuity'] as const).map(type => <button key={type} className="btn sm" disabled={busy}
          onClick={() => change(async () => { await post(path + '/' + n.id + '/thread', { type }); setAssign(null); })}>
          {type === 'revision' ? 'Screenwriter' : 'Continuity reviewer'}
        </button>)}
      </div>}
    </div>
  );
  return <section className="film-notes" aria-label="Frame notes">
    <div className="film-row">
      <strong>Frame notes · {current.length}</strong>
      <span className="grow" />
      {data.can_edit && pinned === null && <button className="btn sm" onClick={() => {
        onSeek(frame); setPinned(frame); setIssue('');
      }}>Add frame note</button>}
    </div>
    {pinned !== null && <form onSubmit={e => { e.preventDefault(); addNote(); }}>
      <textarea aria-label="Frame note" className="inp" rows={2} autoFocus maxLength={2000} value={body}
        onChange={e => setBody(e.target.value)} disabled={busy} placeholder="What should change or stay the same?" />
      <div className="film-row">
        <button className="btn sm ghost" type="button" onClick={() => onSeek(pinned)}>Frame {pinned} · {timecode(pinned, timeline.fps ?? 30)}</button>
        <span className="grow" />
        <button className="btn sm ghost" type="button" disabled={busy}
          onClick={() => { setBody(''); setPinned(null); setIssue(''); }}>Cancel</button>
        <button className="btn sm pri" type="submit" disabled={busy || !body.trim()}>Save note</button>
      </div>
    </form>}
    {issue && <p role="alert" className="studio-warning">{issue}</p>}
    {current.map(n => noteRow(n, true))}
    {!!previous.length && <details><summary>Other cuts · {previous.length}</summary>
      <p className="dim">These frames belong to a different edit. Mark the current cut to assign a new task.</p>
      {previous.map(n => noteRow(n, false))}
    </details>}
  </section>;
}
