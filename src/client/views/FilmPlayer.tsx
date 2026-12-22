import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { frameFor, type Timeline, type TimelineScene } from '../../shared/timeline';
import { Icon, Loading, Modal, useToast } from '../components/ui';
import { get, invalidate, mediaUrl, post } from '../lib/api';
import { pictureEdit, type PictureEdit } from '../../shared/pictureEdit';
import { FilmAudio } from '../lib/filmAudio';
import { filmPosition, filmSequence, timecode, type Range } from '../../shared/filmPlayback';
import { FrameNotes } from './FrameNotes';
import { kenBurns } from './ScenePlayer';
import '../styles/filmPlayer.css';

export interface FilmSelection {
  frame: number; fps: number; reviewKey: string; shot?: string;
  pause(): void; localEdit(body: string, frame: number): boolean;
  preview?: ReactNode;
}
interface Props {
  projectId: string; aspect: string; onClose(): void; chat?(selection: FilmSelection): ReactNode;
  snapshot?: { timeline: Timeline; aspect: string; title: string };
}

export function FilmPlayer({ projectId, aspect, onClose, chat, snapshot }: Props) {
  return <Modal title={snapshot?.title || 'Play film'} onClose={onClose} wide>
    {snapshot ? snapshot.timeline.project_id !== projectId ? <p role="alert">This review belongs to another project.</p> :
      <Screening key={snapshot.timeline.review_key ?? snapshot.title} saved={snapshot.timeline} aspect={snapshot.aspect} /> :
      <CurrentFilm key={projectId} projectId={projectId} aspect={aspect} chat={chat} />}
  </Modal>;
}

function CurrentFilm({ projectId, aspect, chat }: Pick<Props, 'projectId' | 'aspect' | 'chat'>) {
  const [timeline, setTimeline] = useState<Timeline>();
  const [error, setError] = useState('');
  // Read a fresh cut on open and pin it for this viewing. Polls must not splice edits into a playing film.
  useEffect(() => {
    let open = true;
    setError('');
    get<Timeline>('/api/projects/' + projectId + '/timeline').then(
      data => { if (open) setTimeline(data); },
      reason => { if (open) setError(reason.message); });
    return () => { open = false; };
  }, [projectId]);

  return error ? <p role="alert">{error}</p> : timeline?.project_id !== projectId ? <Loading /> :
    <Screening saved={timeline} aspect={aspect} onSave={setTimeline} chat={chat} />;
}

function sceneNotes(scene: TimelineScene) {
  const { images, bed, effects, voice, recitation } = scene.missing;
  return [
    voice ? `${voice} voice ${voice === 1 ? 'line uses' : 'lines use'} estimated timing.` : '',
    recitation ? `${recitation} recitation ${recitation === 1 ? 'line has' : 'lines have'} no audio.` : '',
    images ? `${images} ${images === 1 ? 'shot has' : 'shots have'} no image.` : '',
    effects ? `${effects} sound ${effects === 1 ? 'effect is' : 'effects are'} missing.` : '',
    bed ? 'No ambience bed.' : '',
  ].filter(Boolean).join(' ');
}

interface ScreeningProps {
  saved: Timeline; aspect: string; onSave?(tl: Timeline): void; chat?: Props['chat'];
}

function Screening(props: ScreeningProps) {
  const { scenes, duration_ms } = props.saved;
  if (!scenes.length || !duration_ms) return <p>There are no scenes to play yet.</p>;
  return <Playback {...props} />;
}

function Playback({ saved, aspect, onSave, chat }: ScreeningProps) {
  const toast = useToast();
  const [edit, setEdit] = useState<PictureEdit>();
  const [revised, setRevised] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const timeline = edit && revised ? edit.preview : saved;
  const film = useMemo(() => filmSequence(timeline, aspect), [timeline, aspect]);
  const { fps, frames, plan } = film;
  const [frame, setFrame] = useState(0);
  const [range, setRange] = useState<Range>({ start: 0, end: frames });
  const [loop, setLoop] = useState(false);
  const [state, setState] = useState<'stopped' | 'loading' | 'playing'>('stopped');
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const [soundError, setSoundError] = useState('');
  const audio = useRef<FilmAudio | null>(null);
  const raf = useRef(0);
  const { scene, index, shot, line, caption, progress } = filmPosition(film, frame);
  const clock = (f: number) => timecode(f, fps);
  const playing = state === 'playing', busy = state === 'loading';
  const image = shot?.asset_id;
  const { width, height } = frameFor(aspect).render;
  const nextImage = useMemo(() => {
    const i = scene.shots.findIndex(s => s.id === shot?.id);
    return (scene.shots[i + 1] ?? film.scenes[index + 1]?.scene.shots[0])?.asset_id;
  }, [film, index, scene, shot]);
  useEffect(() => {
    if (!nextImage) return;
    const preload = new Image();
    preload.src = mediaUrl(nextImage);
  }, [nextImage]);

  const release = () => {
    cancelAnimationFrame(raf.current);
    audio.current?.close();
    audio.current = null;
  };
  useEffect(() => release, []);
  const stop = () => { release(); setState('stopped'); };
  const missing = (id: string) => setBroken(prev => prev.has(id) ? prev : new Set([...prev, id]));

  async function start() {
    if (!plan) return;
    stop();
    const from = loop && (frame < range.start || frame >= range.end) ? range.start : frame === frames - 1 && !loop ? 0 : frame;
    setFrame(from);
    setState('loading');
    setSoundError('');
    let track: FilmAudio;
    try {
      track = new FilmAudio(plan, from, frames, loop ? range : null, missing);
    } catch {
      setState('stopped');
      setSoundError('Audio playback is unavailable. You can still inspect individual frames.');
      return;
    }
    audio.current = track;
    const failed = () => {
      if (audio.current !== track) return;
      stop();
      setSoundError('Playback stopped. Check your audio device and try again.');
    };
    try {
      await track.fill();
      if (audio.current !== track) return;
      setState('playing');
      const tick = () => {
        if (audio.current !== track) return;
        const next = track.frame();
        if (next >= frames) { stop(); setFrame(frames - 1); return; }
        setFrame(next);
        void track.fill().catch(failed);
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    } catch { failed(); }
  }

  // Scrubbing or reviewing a note stops playback and never leaves stale audio playing behind it.
  function seek(next: number) {
    stop();
    setFrame(Math.max(0, Math.min(frames - 1, next)));
    if (next < range.start || next >= range.end) setLoop(false);
  }

  // Compare both versions on the same film clock. The sound mix is identical, so a
  // viewer can switch A/B during playback without a restart or an audible gap.
  function localEdit(body: string, target: number) {
    if (!onSave) return false;
    const proposal = pictureEdit(saved, target, body);
    if (!proposal) return false;
    if (saving || edit) return true;
    stop();
    setIssue(proposal.error ?? '');
    if (proposal.edit) {
      setEdit(proposal.edit);
      setRevised(true);
      setRange(proposal.edit.range);
      setLoop(true);
      setFrame(Math.min(proposal.edit.cut, proposal.edit.next));
    }
    return true;
  }
  function finishPreview() {
    stop();
    if (edit) {
      setLoop(false);
      setRange({ start: 0, end: frames });
      setFrame(edit.frame);
    }
    setEdit(undefined);
    setIssue('');
  }
  async function accept() {
    if (!onSave || !edit || saving) return;
    stop();
    setSaving(true);
    try {
      const result = await post<{ version: number; timeline: Timeline }>('/api/projects/' + saved.project_id + '/timing/picture',
        { cut_key: saved.review_key, frame: edit.frame, body: edit.body });
      finishPreview();
      onSave(result.timeline);
      invalidate();
      toast({ title: 'Timing v' + result.version + ' saved', body: edit.summary });
    } catch (e) { setIssue((e as Error).message); }
    finally { setSaving(false); }
  }
  const preview = edit || issue ? <div className="film-compare">
    {edit && <>
      <strong>Picture timing · Local preview</strong>
      <span>{edit.summary}</span>
      <span className="dim">Cut {clock(edit.cut)} → {clock(edit.next)} · 0 credits</span>
      <div className="film-row">
        <button className="btn sm" aria-pressed={!revised} onClick={() => setRevised(false)}>Original</button>
        <button className="btn sm" aria-pressed={revised} onClick={() => setRevised(true)}>Preview</button>
      </div>
    </>}
    {issue && <span role="alert" className="studio-warning">{issue}</span>}
    <div className="film-row">
      <button className="btn sm ghost" onClick={finishPreview} disabled={saving}>{edit ? 'Discard' : 'Dismiss'}</button>
      {edit && <button className="btn sm pri" onClick={accept} disabled={saving || !revised}>Accept timing</button>}
    </div>
  </div> : undefined;
  const notes = sceneNotes(scene);
  const quiet = scene.hush.some(([a, b]) => {
    const local = frame * 1000 / fps - scene.start_ms;
    return a <= local && local < b;
  });
  return <div className="film-review">
  <div className="sp film-player">
    <div className="film-row">
      <select aria-label="Jump to scene" className="inp" value={index}
        onChange={event => seek(film.scenes[Number(event.target.value)].start)}>
        {film.scenes.map(({ scene: s }, i) => <option key={s.id} value={i}>Scene {s.number} · {s.title}</option>)}
      </select>
      <span className="chip">Stills · {fps} fps</span>
      {!onSave && <span className="chip">Saved review · Read only</span>}
      {edit && <span className="chip">{revised ? 'Preview' : 'Original'}</span>}
      {quiet && <span className="chip">Quiet interval</span>}
    </div>

    <div className="sp-stage" style={{ aspectRatio: width + ' / ' + height, maxWidth: 47 * width / height + 'vh' }}>
      {image && !broken.has(image) ? <img key={image} src={mediaUrl(image)} alt={shot.description}
        style={{ transform: kenBurns(shot.move, progress) }} onError={() => missing(image)} />
        : <div className="sp-noimg"><Icon name="image" />{image ? 'Image file unavailable' : shot ? 'No keyframe yet' : 'No shots in this scene'}</div>}
      {shot && <span className="sp-shot mono">{shot.number}{image && !shot.picked && ' · Temporary image'}</span>}
      {(caption || line?.kind === 'recitation') && <div className="sp-sub" aria-live="off">
        {line?.kind === 'dialogue' && line.speaker && <b>{line.speaker}</b>}
        {caption || 'Recitation ' + line?.source_ref}
        {line?.estimated && <i> (estimated timing)</i>}
      </div>}
    </div>

    <div className="film-ruler">
      <div className="film-sections" aria-hidden="true">
        {film.scenes.map(s => <span key={s.scene.id} className={s.scene.id === scene.id ? 'active' : ''} style={{ flex: s.end - s.start }} />)}
      </div>
      <span className="film-selection" style={{ left: 100 * range.start / frames + '%', width: 100 * (range.end - range.start) / frames + '%' }} />
      <input aria-label="Film position" className="sp-scrub" type="range" min={0} max={frames - 1} value={frame} step={1}
        aria-valuetext={clock(frame) + ', scene ' + scene.number} onChange={e => seek(+e.target.value)} />
    </div>
    <div className="film-row">
      <button className="btn pri sm" disabled={!plan} aria-label={busy ? 'Cancel' : playing ? 'Pause' : 'Play'}
        onClick={() => { if (busy || playing) stop(); else void start(); }}>
        <Icon name={playing || busy ? 'pause' : 'play'} sm />{busy ? 'Cancel' : playing ? 'Pause' : 'Play'}
      </button>
      <button className="btn sm" aria-label="Previous frame" disabled={!frame} onClick={() => seek(frame - 1)}>−1f</button>
      <button className="btn sm" aria-label="Next frame" disabled={frame >= frames - 1} onClick={() => seek(frame + 1)}>+1f</button>
      <span className="dim">Frame <span data-testid="film-frame">{frame}</span></span>
      <span className="grow" /><span className="mono">{clock(frame)} / {clock(frames)}</span>
    </div>
    <div className="film-row">
      <button className="btn sm" title="Start on this frame" onClick={() => {
        stop(); setRange({ start: frame, end: frame >= range.end ? frames : range.end });
      }}>Loop in</button>
      <button className="btn sm" title="Include this frame at the end" onClick={() => {
        stop(); setRange({ start: frame < range.start ? 0 : range.start, end: frame + 1 });
      }}>Loop out</button>
      <button className="btn sm" aria-pressed={loop} onClick={() => {
        stop(); setLoop(!loop);
        if (!loop) setFrame(range.start);
      }}>Loop</button>
      <span className="dim">Frames {range.start}–{range.end - 1}</span>
      {(range.start > 0 || range.end < frames) && <button className="btn sm ghost" onClick={() => {
        stop(); setRange({ start: 0, end: frames }); setLoop(false);
      }}>Clear</button>}
    </div>
    {!!timeline.conflicts?.length && <p className="studio-warning" role="alert">{timeline.conflicts.join(' ')} {onSave
      ? 'Fix the cut timing to play with sound.' : 'Timing conflicts prevent playback. You can still inspect individual frames.'}</p>}
    {soundError && <p role="alert">{soundError}</p>}
    {(notes || broken.size > 0) && <ul className="sp-notes">
      {notes && <li>Scene {scene.number} · {notes}</li>}
      {broken.size > 0 && <li>{broken.size} selected media {broken.size === 1 ? 'file is' : 'files are'} missing or unreadable.</li>}
    </ul>}
    {onSave && <div hidden={!!edit}><FrameNotes key={saved.review_key} projectId={saved.project_id} timeline={saved} frame={frame} onSeek={seek} /></div>}
  </div>
  {onSave && chat && saved.review_key && <div className="film-discussion">
    {chat({ frame, fps, shot: shot?.number, reviewKey: saved.review_key, pause: stop, localEdit, preview })}
  </div>}
  </div>;
}
