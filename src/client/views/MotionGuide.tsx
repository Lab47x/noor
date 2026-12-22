import { useEffect, useMemo, useRef, useState } from 'react';
import { staircaseGuide } from '../../shared/guide';
import { ErrorBox, Loading, Modal } from '../components/ui';
import { postMedia, useApi } from '../lib/api';
import { ShotRehearsal } from './ShotRehearsal';
import { useMediaUrl } from './useMediaUrl';
import '../styles/studio.css';

export function MotionGuide({ projectId, shotId, onClose }: { projectId: string; shotId?: string; onClose(): void }) {
  const path = '/api/projects/' + projectId + '/guide';
  const { data, error } = useApi<{ ok: boolean; message: string | null }>(path);
  if (shotId) return <Modal title="Shot rehearsal" onClose={onClose} wide>
    {error ? <ErrorBox error={error} /> : !data ? <Loading /> :
      <ShotRehearsal key={shotId} path={path} shotId={shotId} available={data.ok} />}
  </Modal>;
  return <Modal title="Motion guide" onClose={onClose} wide>
    {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.ok
      ? <p role="status">{data.message ?? 'The native renderer is unavailable.'}</p>
      : <Staircase path={path} />}
  </Modal>;
}

function Staircase({ path }: { path: string }) {
  const [lensMm, setLens] = useState(38);
  const [followFrame, setFollow] = useState(48);
  const [frame, setFrame] = useState(72);
  const scene = useMemo(() => staircaseGuide({ lensMm, followFrame }), [lensMm, followFrame]);
  const [still, setStill] = useState<Blob | null>(null);
  const [clip, setClip] = useState<Blob | null>(null);
  const [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const job = useRef<AbortController | null>(null);
  const imageUrl = useMediaUrl(still);
  const videoUrl = useMediaUrl(clip);

  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      postMedia(path + '/preview', { scene, frame }, abort.signal)
        .then(blob => { if (!abort.signal.aborted) setStill(blob); })
        .catch(e => { if (!abort.signal.aborted) { setIssue(e.message); setStill(null); } });
    }, 45);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [path, frame, scene]);
  useEffect(() => () => job.current?.abort(), []);

  async function rehearse() {
    if (clip) { setPlaying(true); return; }
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setIssue('');
    try {
      const mp4 = await postMedia(path + '/render', { scene }, controller.signal);
      if (!controller.signal.aborted) { setClip(mp4); setPlaying(true); }
    } catch (e) { if (!controller.signal.aborted) setIssue((e as Error).message); }
    finally { setBusy(false); job.current = null; }
  }
  function revise() {
    setPlaying(false);
    setIssue('');
    setClip(null);
  }
  function inspect() {
    if (video.current) setFrame(Math.min(scene.frames - 1, Math.floor(video.current.currentTime * scene.fps)));
    setPlaying(false);
  }

  return <div className="guide-study">
    <div className="studio-controls">
      <strong>Staircase study</strong><span className="chip">Practice preset</span><span className="grow" />
      <span className="t-mono">5 s · 24 fps</span><span className="chip">Local · 0 credits</span>
    </div>
    <div className="guide-screen">
      {playing && videoUrl ? <video ref={video} src={videoUrl} controls autoPlay muted loop aria-label="Silent motion guide" />
        : imageUrl ? <img src={imageUrl} alt="A figure carrying a lantern up a staircase" /> : !issue && <Loading />}
    </div>
    <div className="guide-fields">
      {!playing && <label>Frame <input type="range" min={0} max={scene.frames - 1} value={frame} disabled={busy}
        onChange={e => { setIssue(''); setFrame(+e.target.value); }} /><output>{frame} / {scene.frames - 1}</output></label>}
      <label>Lens <input type="range" min={22} max={60} value={lensMm} disabled={busy}
        onChange={e => { revise(); setLens(+e.target.value); }} /><output>{lensMm} mm</output></label>
      <label>Start follow <input type="range" min={0} max={scene.frames - 1} value={followFrame} disabled={busy}
        onChange={e => { revise(); setFollow(+e.target.value); }} /><output>{followFrame === scene.frames - 1 ? 'Fixed' : 'Frame ' + followFrame}</output></label>
    </div>
    <p className="dim">A practice scene for camera movement. It stays on this computer and leaves the storyboard unchanged. Download the silent guide to keep it.</p>
    {issue && <p role="alert" className="studio-warning">{issue}</p>}
    <div className="studio-controls">
      <button className="btn ghost" disabled={busy} onClick={() => { revise(); setFrame(72); setLens(38); setFollow(48); }}>Reset</button>
      <span className="grow" />
      {videoUrl && <a className="btn" download="noor-motion-guide.mp4" href={videoUrl}>Save MP4</a>}
      {busy ? <button className="btn" onClick={() => job.current?.abort()}>Cancel render</button> :
        playing ? <button className="btn" onClick={inspect}>Inspect frame</button> :
        <button className="btn pri" onClick={rehearse}>Play guide</button>}
    </div>
  </div>;
}
