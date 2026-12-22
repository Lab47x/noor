import { useState } from 'react';
import { FRAME_RATES, MAX_SHOT_FRAMES, frameRanges, toFrames, type FrameRate, type TimingSheet } from '../../shared/film';
import { ErrorBox, Loading, Modal, useToast } from '../components/ui';
import { invalidate, post, useApi } from '../lib/api';
import '../styles/studio.css';

interface Props { projectId: string; onClose(): void }
export function TimingEditor({ projectId, onClose }: Props) {
  const path = '/api/projects/' + projectId + '/timing';
  const { data, error } = useApi<TimingSheet>(path);
  if (error || !data) return <Modal title="Cut timing" onClose={onClose}>{error ? <ErrorBox error={error} /> : <Loading />}</Modal>;
  return <CutEditor current={data} path={path} onClose={onClose} />;
}

function CutEditor({ current, path, onClose }: { current: TimingSheet; path: string; onClose(): void }) {
  // Keep the base version throughout editing, even when the background poll sees another save.
  const [initial] = useState(current);
  const head = initial.revisions[0];
  const previous = initial.previous;
  const [fps, setFps] = useState<FrameRate>(head?.fps ?? 24);
  const [shots, setShots] = useState(() => toFrames(initial.shots, fps));
  const [source, setSource] = useState(head);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const stale = current.script_id !== initial.script_id || current.revisions[0]?.id !== head?.id;
  const ranges = frameRanges(shots);
  const total = ranges.at(-1)?.end ?? 0;
  const invalid = shots.some(s => !Number.isInteger(s.frames) || s.frames < 1 || s.frames > MAX_SHOT_FRAMES);
  const restoringPicture = source?.picture_only && fps === source.fps && shots.length === source.shots.length &&
    shots.every((s, i) => source.shots[i].id === s.id && source.shots[i].frames === s.frames);

  const save = async (automatic: boolean) => {
    setBusy(true);
    try {
      const result = await post<{ version: number; conflicts: string[] }>(path, {
        script_id: initial.script_id, expected_revision: head?.id ?? null,
        ...(!automatic && restoringPicture ? { restore_revision: source.id } : {}),
        fps: automatic ? null : fps, shots: automatic ? [] : shots,
      });
      invalidate();
      toast({ title: 'Timing v' + result.version + ' saved', body: result.conflicts[0] ?? (automatic
        ? 'Shot lengths follow the narration.' : total + ' frames at ' + fps + ' fps'), kind: result.conflicts.length ? 'error' : undefined });
      onClose();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  function changeRate(next: FrameRate, reuse = false) {
    const rescaled = shots.map((s, i) => ({ ...initial.shots[i], duration_ms: s.frames * 1000 / fps }));
    const matched = new Map(reuse ? previous?.matched.map(s => [s.id, s.frames]) : []);
    setShots(toFrames(rescaled, next).map(s => ({ ...s, frames: matched.get(s.id) ?? s.frames })));
    setFps(next);
  }
  const versions = initial.revisions.filter(r => r.fps && r.shots.length === shots.length &&
    r.shots.every((s, i) => s.id === shots[i].id));
  const warning = stale ? 'Another revision is active. Reopen Cut timing to review it.' : error ||
    (invalid ? 'Enter a positive whole frame count for each shot.' : '');

  return (
    <Modal title="Cut timing" onClose={onClose} wide footer={<>
      {head?.fps && <button className="btn ghost" disabled={busy || stale} onClick={() => save(true)}>Restore automatic timing</button>}
      <span className="grow" />
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn pri" disabled={busy || stale || invalid} onClick={() => save(false)}>Save timing</button>
    </>}>
      <div className="studio-controls">
        <span className="chip">{head ? 'v' + head.version + ' · ' : ''}{head?.fps ? head.fps + ' fps' : 'Automatic'}</span>
        <span className="grow" />
        {versions.length > 0 && <select className="inp" aria-label="Load timing version" value="" disabled={busy}
          onChange={e => {
            const rev = versions.find(r => r.id === e.target.value);
            if (rev?.fps) { setSource(rev); setFps(rev.fps); setShots(rev.shots); }
          }}>
          <option value="" disabled>Load version…</option>
          {versions.map(r => <option key={r.id} value={r.id}>v{r.version} · {r.fps} fps{r.picture_only && ' · Picture only'}</option>)}
        </select>}
        <select className="inp" aria-label="Frame rate" value={fps} disabled={invalid || busy}
          onChange={e => changeRate(Number(e.target.value) as FrameRate)}>
          {FRAME_RATES.map(rate => <option key={rate} value={rate}>{rate} fps</option>)}
        </select>
      </div>
      <p className="dim">Set shot lengths in frames. Saving fixes the picture cuts, even when a voice changes. Earlier versions stay available.</p>
      {source?.picture_only && <p className={restoringPicture ? 'dim' : 'studio-warning'}>{restoringPicture
        ? 'Picture edit v' + source.version + ' keeps the original sound timing.'
        : 'Saving these lengths may move speech and sound cues. To change only the picture, direct a cut in Play film.'}</p>}
      {previous && <div className="studio-controls">
        <span className="dim">Script v{previous.script_version} · timing v{previous.version} · {previous.matched.length} matching {previous.matched.length === 1 ? 'shot' : 'shots'}</span>
        <span className="grow" />
        <button className="btn sm" disabled={invalid || busy || stale} onClick={() => changeRate(previous.fps, true)}>
          Load matched lengths at {previous.fps} fps
        </button>
      </div>}
      {initial.conflicts.map(msg => <p className="studio-warning" key={msg}>{msg}</p>)}
      <div className="cut-strip" aria-hidden="true">{shots.map(s => <span key={s.id} style={{ flexGrow: s.frames }} />)}</div>
      <div className="studio-controls"><strong className="t-mono">{total} frames · {(total / fps).toFixed(3)} s</strong>
        <span className="grow" /><span className="dim">Start</span><span className="cut-count dim">Frames</span></div>
      {shots.map((s, i) => {
        const row = initial.shots[i];
        return <div className="cut-row" key={s.id}>
          <span className="t-mono">{row.number}</span>
          <span className="cut-desc" title={row.description}>{row.description}</span>
          <span className="t-mono dim">{ranges[i].start}</span>
          <input className="inp t-mono cut-count" type="number" min="1" max={MAX_SHOT_FRAMES} step="1" disabled={busy}
            aria-label={'Frames for ' + row.number} value={s.frames || ''}
            onChange={e => setShots(shots.map((shot, j) => j === i ? { ...shot, frames: Number(e.target.value) } : shot))} />
        </div>;
      })}
      {warning && <p role="alert" className="studio-warning">{warning}</p>}
    </Modal>
  );
}
