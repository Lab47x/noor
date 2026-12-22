import { useEffect, useMemo, useRef, useState } from 'react';
import { cameraGuide, cameraMoves, defaultGuide, type ShotGuideControls, type ShotGuideSheet } from '../../shared/shotGuide';
import { Loading } from '../components/ui';
import { get, mediaUrl as boardUrl, post, postMedia } from '../lib/api';
import { useMediaUrl } from './useMediaUrl';
import '../styles/shot-guide.css';

interface Props { path: string; shotId: string; available: boolean }

export function ShotRehearsal({ path, shotId, available }: Props) {
  const url = path + '/shots/' + shotId;
  const [sheet, setSheet] = useState<ShotGuideSheet>();
  const [error, setError] = useState('');
  const [load, setLoad] = useState(0);
  const [playId, setPlayId] = useState('');
  // A poll must never change the base revision of an edit in progress.
  useEffect(() => {
    let mounted = true;
    get<ShotGuideSheet>(url).then(s => { if (mounted) setSheet(s); })
      .catch(e => { if (mounted) setError(e.message); });
    return () => { mounted = false; };
  }, [url, load]);

  function reload(id = '') {
    setSheet(undefined);
    setError('');
    setPlayId(id);
    setLoad(n => n + 1);
  }

  return error ? <p className="studio-warning" role="alert">{error}</p> : !sheet ? <Loading /> :
    <Editor sheet={sheet} available={available} url={url} path={path} reload={reload}
      play={!!playId && sheet.versions[0]?.id === playId} />;
}

interface EditorProps {
  sheet: ShotGuideSheet; url: string; path: string; available: boolean; play: boolean; reload(id?: string): void;
}

function Editor({ sheet, url, path, available, reload, play }: EditorProps) {
  const head = sheet.versions[0];
  const [index, setIndex] = useState(0);
  const selected = sheet.versions[index];
  const [edit, setEdit] = useState<ShotGuideControls | null>(null);
  const [frame, setFrame] = useState(0);
  const [seen, setSeen] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [mediaIssue, setMediaIssue] = useState('');
  const [blob, setBlob] = useState<Blob | null>(null);
  const [autoplay, setAutoplay] = useState(play);
  const [compare, setCompare] = useState(false);
  const [missingBoard, setMissingBoard] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const mediaUrl = useMediaUrl(blob);

  const controls = useMemo(() => {
    const base = edit ?? selected?.settings ?? defaultGuide(sheet);
    return { ...base, startFrame: Math.min(base.startFrame, sheet.frames - 1) };
  }, [edit, selected, sheet]);
  const saved = edit === null && !!selected;
  const outdated = !!selected && selected.source_hash !== sheet.source_hash;
  const canRender = available && sheet.frames >= 1 && sheet.frames <= 1800;
  const reviewable = saved && index === 0 && !outdated && !selected.approved_at;
  const preview = useMemo(() => !saved && canRender ? cameraGuide(sheet, controls) : null,
    [saved, canRender, sheet, controls]);
  const timing = saved ? selected : sheet;

  useEffect(() => {
    const abort = new AbortController();
    setMediaIssue('');
    setBlob(null);
    if (!saved && !preview) return;
    const timer = window.setTimeout(() => {
      const fetch = saved
        ? postMedia(url + '/clip', { revision: selected.id }, abort.signal)
        : postMedia(path + '/preview', { scene: preview, frame }, abort.signal);
      fetch.then(data => { if (!abort.signal.aborted) setBlob(data); })
        .catch(e => { if (!abort.signal.aborted) setMediaIssue(e.message); });
    }, saved ? 0 : 50);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [saved, selected, path, url, preview, frame]);

  function revise(patch: Partial<ShotGuideControls>) {
    if (saved && video.current && !outdated)
      setFrame(Math.min(sheet.frames - 1, Math.floor(video.current.currentTime * sheet.fps)));
    setEdit({ ...controls, ...patch });
    setBlob(null);
    setIssue('');
  }
  function select(i: number) {
    setIndex(i);
    setEdit(null);
    setAutoplay(false);
    setFrame(0);
    setIssue('');
  }
  async function persist(approval: boolean) {
    setBusy(true);
    setIssue('');
    try {
      if (approval) {
        await post(url + '/approve', { revision: selected.id, source_hash: sheet.source_hash, media_hash: selected.media_hash });
        reload();
      } else {
        const result = await post<{ id: string }>(url, {
          source_hash: sheet.source_hash, expected_revision: head?.id ?? null, settings: controls,
        });
        reload(result.id);
      }
    } catch (e) { setIssue((e as Error).message); setBusy(false); }
  }

  return <div className="shot-guide">
    <div className="studio-controls">
      <strong>Shot {sheet.number}</strong>
      <span className="t-mono">{timing.frames} frames · {timing.fps} fps · {timing.aspect}</span>
      <span className="grow" />
      {head && <select aria-label="Guide version" value={index} className="inp" disabled={busy}
        onChange={e => select(+e.target.value)}>
        {sheet.versions.map((v, i) => <option value={i} key={v.id}>v{v.version}{v.approved_at ? ' · Approved' : ' · Draft'}</option>)}
      </select>}
      <span className="chip">Local · 0 credits</span>
    </div>
    <div className="studio-controls">
      <p className="dim grow">{sheet.description}</p>
      {sheet.keyframe && <button className="btn sm ghost" aria-pressed={compare}
        onClick={() => setCompare(!compare)}>{compare ? 'Hide board' : 'Compare board'}</button>}
    </div>
    {outdated && <p className="studio-warning">The shot or timing changed. Save a new rehearsal to use the current cut.</p>}
    {!canRender && <p className="studio-warning">{available
      ? 'Choose a shot between 1 and 1,800 frames to rehearse.'
      : 'The native renderer is unavailable. Saved guides can still play.'}</p>}
    <div className={compare ? 'shot-guide-compare' : undefined}>
      <div className="guide-screen" style={{ aspectRatio: timing.aspect.replace(':', ' / ') }}>
        {mediaIssue ? <p role="alert">{mediaIssue}</p> : saved && mediaUrl
          ? <video src={mediaUrl} controls loop muted autoPlay={autoplay} ref={video} aria-label="Saved motion guide"
              onPlaying={() => setSeen(selected.id)} onError={() => setMediaIssue('This rehearsal could not be decoded.')} />
          : mediaUrl ? <img src={mediaUrl} alt="Camera rehearsal with a stand-in" /> : saved || preview ? <Loading /> : null}
      </div>
      {compare && sheet.keyframe && <div className="guide-screen" style={{ aspectRatio: sheet.aspect.replace(':', ' / ') }}>
        {missingBoard ? <p role="alert">The current keyframe is unavailable.</p> :
          <img src={boardUrl(sheet.keyframe)} alt="Current storyboard keyframe" onError={() => setMissingBoard(true)} />}
      </div>}
    </div>
    <div className="studio-controls">
      <label>Camera <select aria-label="Camera move" className="inp" value={controls.move} disabled={busy || !canRender}
        onChange={e => revise({ move: e.target.value as ShotGuideControls['move'] })}>
        {Object.entries(cameraMoves).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      <span className="dim">Studio stand-in</span><span className="grow" />
      {saved && <span role="status" className="chip">{outdated ? 'Prior cut' : selected.approved_at ? 'Approved' : 'Draft'} v{selected.version}</span>}
      {edit && <button className="btn sm ghost" disabled={busy} onClick={() => select(index)}>Reset changes</button>}
    </div>
    {canRender && <div className="guide-fields">
      {!saved && <label>Frame <input type="range" min={0} max={sheet.frames - 1} value={frame} disabled={busy}
        onChange={e => setFrame(+e.target.value)} /><output>{frame} / {sheet.frames - 1}</output></label>}
      <label>Lens <input type="range" min={18} max={85} value={controls.lensMm} disabled={busy}
        onChange={e => revise({ lensMm: +e.target.value })} /><output>{controls.lensMm} mm</output></label>
      {controls.move !== 'static' && <>
        <label>Start move <input type="range" min={0} max={sheet.frames - 1} value={controls.startFrame} disabled={busy}
          onChange={e => revise({ startFrame: +e.target.value })} /><output>Frame {controls.startFrame}</output></label>
        <label>Travel <input type="range" min={0} max={100} value={controls.distance} disabled={busy}
          onChange={e => revise({ distance: +e.target.value })} /><output>{controls.distance}%</output></label>
      </>}
    </div>}
    <p className="dim">Saving renders a silent guide on this computer. Approval covers camera movement only. It leaves the final film unchanged.</p>
    {issue && <p className="studio-warning" role="alert">{issue} <button className="btn sm" onClick={() => reload()}>Reload</button></p>}
    <div className="studio-controls">
      {saved && mediaUrl && !mediaIssue && <>
        <a className="btn" download={'shot-' + sheet.number + '-guide-v' + selected.version + '.mp4'} href={mediaUrl}>Save MP4</a>
        <button className="btn" onClick={() => video.current?.play().catch(() => setMediaIssue('Playback failed.'))}>Play saved guide</button>
      </>}
      <span className="grow" />
      {reviewable && !mediaIssue && <button className="btn pri" disabled={busy || seen !== selected.id}
        onClick={() => persist(true)}>{busy ? 'Approving…' : 'Approve guide'}</button>}
      {(!saved || index > 0 || outdated || mediaIssue) && canRender &&
        <button className="btn pri" disabled={busy} onClick={() => persist(false)}>
          {busy ? 'Rendering…' : saved ? 'Save as new version' : 'Save rehearsal'}
        </button>}
    </div>
  </div>;
}
