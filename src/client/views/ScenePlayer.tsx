// Play scene: hear and see a scene the way the render will put it together. The narration sets the clock, the
// ambience bed loops under it and dips while someone speaks, spot effects land on their lines, and each shot's
// image moves slowly. Levels change live and are saved to the project's timeline. Each sound can be made again
// or replaced with your own.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioPlayer, Icon, Modal, useToast } from '../components/ui';
import { ApiError, invalidate, mediaUrl, patch, post, put, request, useApi } from '../lib/api';
import { DEFAULT_LEVELS, LAYER_LABEL, dbToGain, type Layer, type Levels, type Timeline, type TimelineScene } from '../../shared/timeline';

const fmt = (ms: number) => { const s = Math.max(0, ms) / 1000; return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`; };
const dbText = (db: number) => (db > 0 ? `+${db}` : `${db}`) + ' dB';

// ---- audio

const buffers = new Map<string, Promise<AudioBuffer | null>>();
function loadBuffer(ctx: BaseAudioContext, id: string): Promise<AudioBuffer | null> {
  let p = buffers.get(id);
  if (!p) {
    p = fetch(mediaUrl(id)).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then(b => ctx.decodeAudioData(b)).catch(() => null);
    buffers.set(id, p);
  }
  return p;
}

const sceneAssets = (sc: TimelineScene, music: Timeline['music']) => [
  sc.bed?.asset_id, music?.asset_id, ...sc.lines.map(l => l.asset_id), ...sc.effects.map(e => e.asset_id),
].filter((x): x is string => !!x);

/**
 * One Web Audio graph per player: a gain per layer, a ducking gain under ambience and music, and a hush gain that
 * silences ambience, effects and music around recitation where the project asks for it.
 */
class Mixer {
  ctx = new AudioContext();
  private master = this.ctx.createGain();
  private layer: Record<Layer, GainNode>;
  private duckNodes: GainNode[];
  private hushNodes: GainNode[];
  private effectsIn: GainNode;
  private sources: AudioScheduledSourceNode[] = [];
  private t0 = 0;
  private from = 0;
  private scene: TimelineScene | null = null;
  constructor(levels: Levels) {
    this.master.connect(this.ctx.destination);
    const g = () => { const n = this.ctx.createGain(); n.connect(this.master); return n; };
    this.layer = { narration: g(), recitation: g(), ambience: g(), effects: g(), music: g() };
    const hushed = (to: GainNode) => { const n = this.ctx.createGain(); n.connect(to); return n; };
    const ambHush = hushed(this.layer.ambience), musHush = hushed(this.layer.music), fxHush = hushed(this.layer.effects);
    this.hushNodes = [ambHush, musHush, fxHush];
    this.effectsIn = fxHush;
    const ambDuck = this.ctx.createGain(); ambDuck.connect(ambHush);
    const musDuck = this.ctx.createGain(); musDuck.connect(musHush);
    this.duckNodes = [ambDuck, musDuck];
    this.setLevels(levels);
  }
  setLevels(lv: Levels) {
    const now = this.ctx.currentTime;
    (Object.keys(this.layer) as Layer[]).forEach(k => this.layer[k].gain.setTargetAtTime(dbToGain(lv[k]), now, 0.03));
  }
  position() { return this.from + Math.max(0, this.ctx.currentTime - this.t0) * 1000; }
  /** Plans the dips under speech from the playhead on. */
  duck(db: number) {
    const sc = this.scene; if (!sc) return;
    const now = this.ctx.currentTime, pos = this.position();
    const at = (ms: number) => Math.max(now, this.t0 + (ms - this.from) / 1000);
    const down = dbToGain(-db);
    for (const n of this.duckNodes) {
      const g = n.gain;
      g.cancelScheduledValues(0);
      g.setValueAtTime(sc.speech.some(([s, e]) => s <= pos && pos < e) ? down : 1, now);
      for (const [s, e] of sc.speech) {
        if (e <= pos) continue;
        if (s > pos) g.setTargetAtTime(down, at(s - 150), 0.06);
        g.setTargetAtTime(1, at(e + 120), 0.18);
      }
    }
  }
  /** Plans the silence around recitation from the playhead on, as the render does. */
  hush() {
    const sc = this.scene; if (!sc) return;
    const now = this.ctx.currentTime, pos = this.position();
    const at = (ms: number) => Math.max(now, this.t0 + (ms - this.from) / 1000);
    for (const n of this.hushNodes) {
      const g = n.gain;
      g.cancelScheduledValues(0);
      g.setValueAtTime((sc.hush ?? []).some(([s, e]) => s <= pos && pos < e) ? 0 : 1, now);
      for (const [s, e] of sc.hush ?? []) {
        if (e <= pos) continue;
        if (s > pos) g.setTargetAtTime(0, at(s), 0.03);
        g.setTargetAtTime(1, at(e), 0.12);
      }
    }
  }
  play(sc: TimelineScene, music: Timeline['music'], bufs: Map<string, AudioBuffer>, from: number, lv: Levels) {
    this.stop();
    this.scene = sc;
    const T0 = this.ctx.currentTime + 0.06;
    this.t0 = T0; this.from = from;
    const at = (ms: number) => T0 + Math.max(0, ms - from) / 1000;
    const endAt = at(sc.duration_ms);
    const add = (id: string | null, dest: AudioNode, o: { start: number; db?: number; loop?: boolean; loopOffset?: number; fade?: boolean }) => {
      const buf = id ? bufs.get(id) : null;
      if (!buf) return;
      const len = buf.duration * 1000;
      if (!o.loop && o.start + len <= from) return;
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = !!o.loop;
      const g = this.ctx.createGain();
      const level = dbToGain(o.db ?? 0);
      if (o.fade) {
        // Beds and music fade in at the start and out at the end of the scene.
        g.gain.setValueAtTime(0, T0);
        g.gain.linearRampToValueAtTime(level, T0 + (from === 0 ? 0.6 : 0.15));
        g.gain.setValueAtTime(level, Math.max(T0 + 0.2, endAt - 0.8));
        g.gain.linearRampToValueAtTime(0, endAt);
      } else g.gain.value = level;
      src.connect(g).connect(dest);
      const offset = o.loop ? ((o.loopOffset ?? 0) / 1000) % buf.duration : Math.max(0, from - o.start) / 1000;
      src.start(at(o.start), offset);
      src.stop(endAt + 0.05);
      this.sources.push(src);
    };
    if (sc.bed) add(sc.bed.asset_id, this.duckNodes[0], { start: 0, db: sc.ambience_db, loop: true, loopOffset: from, fade: true });
    if (music) add(music.asset_id, this.duckNodes[1], { start: 0, loop: true, loopOffset: sc.start_ms + from, fade: true });
    for (const l of sc.lines) if (l.asset_id) add(l.asset_id, this.layer[l.kind === 'recitation' ? 'recitation' : 'narration'], { start: l.start_ms });
    for (const e of sc.effects) if (e.asset_id) add(e.asset_id, this.effectsIn, { start: e.start_ms, db: e.cue_gain_db });
    this.setLevels(lv);
    this.duck(lv.duck);
    this.hush();
  }
  stop() {
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources = [];
  }
  close() { this.stop(); void this.ctx.close(); }
}

// ---- picture

export function kenBurns(move: string, p: number): string {
  const t = Math.min(1, Math.max(0, p));
  switch (move) {
    case 'pull': return `scale(${(1.1 - 0.1 * t).toFixed(4)})`;
    case 'pan-l': return `scale(1.08) translateX(${(-3 + 6 * t).toFixed(3)}%)`;
    case 'pan-r': return `scale(1.08) translateX(${(3 - 6 * t).toFixed(3)}%)`;
    case 'tilt': return `scale(1.08) translateY(${(3 - 6 * t).toFixed(3)}%)`;
    case 'static': return 'scale(1.02)';
    default: return `scale(${(1 + 0.1 * t).toFixed(4)})`;
  }
}

// ---- the window

export function ScenePlayer({ projectId, sceneNumber, aspect, canEdit, onClose }: {
  projectId: string; sceneNumber: number; aspect: string; canEdit: boolean; onClose: () => void;
}) {
  const toast = useToast();
  const { data: tl, error } = useApi<Timeline>(`/api/projects/${projectId}/timeline?scene=${sceneNumber}`);
  const sc = tl?.scenes[0] ?? null;
  const [levels, setLevels] = useState<Levels | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pos, setPos] = useState(0);
  const [state, setState] = useState<'stopped' | 'loading' | 'playing'>('stopped');
  const [unplayable, setUnplayable] = useState(0);
  const mixer = useRef<Mixer | null>(null);
  const raf = useRef(0);
  const playing = useRef<TimelineScene | null>(null);
  // Each start takes a ticket; a stop, a close or a newer start makes older tickets stale, so a start still
  // loading its sounds never plays after it was stopped.
  const ticket = useRef(0);

  useEffect(() => { if (tl && (!levels || !dirty)) setLevels(tl.levels); }, [tl]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { ticket.current++; cancelAnimationFrame(raf.current); mixer.current?.close(); mixer.current = null; }, []);
  const lv = levels ?? tl?.levels ?? DEFAULT_LEVELS;

  const stop = () => { ticket.current++; cancelAnimationFrame(raf.current); mixer.current?.stop(); playing.current = null; setState('stopped'); };
  const start = async (from: number) => {
    if (!sc || !tl) return;
    if (typeof AudioContext === 'undefined') { toast({ title: 'This window cannot play sound', kind: 'error' }); return; }
    stop();
    const mine = ticket.current;
    setState('loading');
    const m = mixer.current ??= new Mixer(lv);
    await m.ctx.resume().catch(() => undefined);
    const ids = sceneAssets(sc, tl.music);
    const loaded = await Promise.all(ids.map(async id => [id, await loadBuffer(m.ctx, id)] as const));
    if (mine !== ticket.current || mixer.current !== m) return;
    const bufs = new Map(loaded.filter((x): x is readonly [string, AudioBuffer] => !!x[1]));
    setUnplayable(ids.length - bufs.size);
    m.play(sc, tl.music, bufs, from, lv);
    playing.current = sc;
    setState('playing');
    const tick = () => {
      const p = m.position();
      if (p >= sc.duration_ms) { setPos(sc.duration_ms); stop(); return; }
      setPos(p);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const seek = (to: number) => { setPos(to); if (state === 'playing') void start(to); };
  const setLevel = (k: keyof Levels, v: number) => {
    const next = { ...lv, [k]: v };
    setLevels(next); setDirty(true);
    mixer.current?.setLevels(next);
    if (k === 'duck') mixer.current?.duck(v);
  };
  const saveLevels = async () => {
    try { await put(`/api/projects/${projectId}/timeline/levels`, { levels: lv }); setDirty(false); invalidate(); toast({ title: 'Levels saved', body: 'The render uses them too.' }); }
    catch (e) { toast({ title: 'Could not save the levels', body: (e as ApiError).message, kind: 'error' }); }
  };
  /** Sounds changed (made again, imported, picked): stop, so the next Play hears the new ones. */
  const changed = () => { stop(); invalidate(); };

  if (error) return <Modal title={`Scene ${sceneNumber}`} onClose={onClose} wide><div className="dimmer">{error.message}</div></Modal>;
  if (!tl || !sc) return <Modal title={`Scene ${sceneNumber}`} onClose={onClose} wide><div className="dimmer">Loading…</div></Modal>;

  const shown = Math.min(pos, sc.duration_ms);
  const shot = [...sc.shots].reverse().find(s => s.start_ms <= shown) ?? sc.shots[0] ?? null;
  const line = sc.lines.find(l => l.start_ms <= shown && shown < l.start_ms + l.duration_ms) ?? null;
  const sub = line ? (line.kind === 'recitation' ? `Recitation ${line.source_ref}${line.text ? `: ${line.text}` : ''}` : line.text) : '';
  const m = sc.missing;
  const notes = [
    ...(tl.conflicts ?? []),
    m.voice ? `${m.voice} line${m.voice === 1 ? ' is' : 's are'} not voiced yet: ${m.voice === 1 ? 'it shows' : 'they show'} as text, timed from the word count.` : '',
    m.recitation ? `${m.recitation} recitation line${m.recitation === 1 ? ' has' : 's have'} no voice or recording yet: the preview holds ${m.recitation === 1 ? 'it' : 'each'} for 8 seconds.` : '',
    m.bed ? 'No ambience bed yet. Make one below, or import your own.' : '',
    m.effects ? `${m.effects} sound cue${m.effects === 1 ? ' has' : 's have'} no sound yet.` : '',
    m.images ? `${m.images} shot${m.images === 1 ? ' has' : 's have'} no image yet.` : '',
    unplayable ? `${unplayable} sound${unplayable === 1 ? '' : 's'} could not be played (the file is missing or unreadable).` : '',
  ].filter(Boolean);
  const layers: Layer[] = ['narration', 'recitation', 'ambience', 'effects', ...(tl.music_allowed ? ['music' as Layer] : [])];

  return (
    <Modal title={`Scene ${sc.number}. ${sc.title}`} onClose={onClose} wide>
      <div className="sp">
        <div className="sp-stage" style={{ aspectRatio: aspect.replace(':', ' / ') }}>
          {shot?.asset_id
            ? <img key={shot.id} src={mediaUrl(shot.asset_id)} alt={shot.description} style={{ transform: kenBurns(shot.move, (shown - shot.start_ms) / Math.max(1, shot.duration_ms)) }} />
            : <div className="sp-noimg"><Icon name="image" />No image for this shot yet</div>}
          {shot && <span className="sp-shot mono">{shot.number}{shot.asset_id && !shot.picked ? ' · not picked yet' : ''}</span>}
          {sub && <div className="sp-sub" aria-live="off">{line?.kind === 'dialogue' && line.speaker ? <b>{line.speaker}</b> : null}{sub}{line?.estimated && line.kind !== 'on_screen_text' && !line.asset_id ? <i> (not voiced yet)</i> : null}</div>}
        </div>
        <div className="sp-transport">
          <button className="btn pri sm" aria-label={state === 'playing' ? 'Pause' : 'Play'} disabled={state === 'loading'}
            onClick={() => (state === 'playing' ? stop() : start(pos >= sc.duration_ms ? 0 : pos))}>
            <Icon name={state === 'playing' ? 'pause' : 'play'} sm />{state === 'loading' ? 'Loading sounds…' : state === 'playing' ? 'Pause' : pos > 0 && pos < sc.duration_ms ? 'Resume' : 'Play'}
          </button>
          <input type="range" className="sp-scrub" aria-label="Position in the scene" min={0} max={sc.duration_ms} step={100} value={shown}
            onChange={e => seek(Number(e.target.value))} />
          <span className="mono sp-time" data-testid="scene-time">{fmt(shown)} / {fmt(sc.duration_ms)}</span>
        </div>
        {notes.length > 0 && <ul className="sp-notes">{notes.map(n => <li key={n}>{n}</li>)}</ul>}

        <h2 className="t2 sp-h">Levels <span className="dimmer">for the whole project</span></h2>
        <div className="sp-levels">
          {layers.map(k => (
            <label key={k} className="sp-lv"><span>{LAYER_LABEL[k]}</span>
              <input id={`lv-${k}`} type="range" min={-30} max={6} step={1} value={lv[k]} disabled={!canEdit} onChange={e => setLevel(k, Number(e.target.value))} />
              <span className="mono">{dbText(lv[k])}</span></label>
          ))}
          <label className="sp-lv"><span>Dip under speech</span>
            <input id="lv-duck" type="range" min={0} max={20} step={1} value={lv.duck} disabled={!canEdit} onChange={e => setLevel('duck', Number(e.target.value))} />
            <span className="mono">{lv.duck ? `−${lv.duck} dB` : 'Off'}</span></label>
        </div>
        {canEdit && <div className="sp-row">
          <button className="btn sm ghost" disabled={!dirty && JSON.stringify(lv) === JSON.stringify(DEFAULT_LEVELS)} onClick={() => { setLevels(DEFAULT_LEVELS); setDirty(true); mixer.current?.setLevels(DEFAULT_LEVELS); }}>Reset</button>
          <button className="btn sm pri" disabled={!dirty} onClick={saveLevels}>Save levels</button>
        </div>}

        <h2 className="t2 sp-h">Sounds in this scene</h2>
        <SceneSounds sc={sc} canEdit={canEdit} onChanged={changed} />
      </div>
    </Modal>
  );
}

// ---- the scene's sounds

interface SoundRow { id: string; line_id: string | null; status: string; duration_ms: number | null; license: string; license_credit: string | null; prompt: string | null; created_at: string; stub: boolean }

function SceneSounds({ sc, canEdit, onChanged }: { sc: TimelineScene; canEdit: boolean; onChanged: () => void }) {
  const toast = useToast();
  const { data } = useApi<{ beds: SoundRow[]; effects: SoundRow[] }>(`/api/scenes/${sc.id}/sounds`);
  const [busy, setBusy] = useState<string | null>(null);
  const [importFor, setImportFor] = useState<{ kind: 'scene' | 'cue'; id: string; label: string } | null>(null);
  const make = async (key: string, path: string, what: string) => {
    setBusy(key);
    try {
      const r = await post<{ status: string; message?: string; error?: string }>(path);
      if (r.status !== 'succeeded') throw new Error(r.message || r.error || 'The sound provider did not answer.');
      toast({ title: `${what} made`, body: 'Press Play to hear it in the scene.' });
      onChanged();
    } catch (e) { toast({ title: `Could not make the ${what.toLowerCase()}`, body: (e as ApiError).message, kind: 'error' }); }
    finally { setBusy(null); }
  };
  const use = async (id: string) => {
    try { await post(`/api/assets/${id}/use`); onChanged(); } catch (e) { toast({ title: 'Could not switch', body: (e as ApiError).message, kind: 'error' }); }
  };
  const bedRows = data?.beds ?? [];
  const bedNow = bedRows.find(b => b.id === sc.bed?.asset_id);
  return (
    <div className="sp-sounds">
      <div className="sp-snd" data-sound="ambience">
        <Icon name="audio-lines" sm />
        <div className="sp-snd-main">
          <div><b>Ambience bed</b> <span className="dimmer">loops under the whole scene</span></div>
          <div className="dim sp-snd-desc">{sc.ambience || 'Not described: made from the scene’s place and summary. Describe it on the Script tab.'}</div>
          <div className="sp-snd-meta">
            {sc.bed ? <><SourcePill row={bedNow} imported={sc.bed.imported} credit={sc.bed.credit} /><AudioPlayer src={mediaUrl(sc.bed.asset_id)} durationMs={sc.bed.duration_ms} label="ambience bed" /></> : <span className="nr-pill nr-pill--input">No bed yet</span>}
            <Versions rows={bedRows} current={sc.bed?.asset_id ?? null} canEdit={canEdit} onUse={use} />
          </div>
          {canEdit && sc.bed && <SceneLevel sceneId={sc.id} value={sc.ambience_db} onSaved={onChanged} />}
        </div>
        {canEdit && <div className="sp-snd-acts">
          <button className="btn sm" disabled={!!busy} onClick={() => make('bed', `/api/scenes/${sc.id}/sound/generate`, 'Ambience bed')}><Icon name="refresh-cw" sm />{busy === 'bed' ? 'Making…' : sc.bed ? 'Make again' : 'Make'}</button>
          <button className="btn sm ghost" onClick={() => setImportFor({ kind: 'scene', id: sc.id, label: 'the ambience bed' })}><Icon name="upload" sm />Import</button>
        </div>}
      </div>
      {sc.effects.map(e => {
        const rows = (data?.effects ?? []).filter(r => r.line_id === e.line_id);
        return (
          <div className="sp-snd" key={e.line_id} data-sound="effect">
            <Icon name="volume-2" sm />
            <div className="sp-snd-main">
              <div><b>{e.text || 'Sound cue'}</b> <span className="dimmer">plays at {fmt(e.start_ms)}</span></div>
              <div className="sp-snd-meta">
                {e.asset_id ? <><SourcePill row={rows.find(r => r.id === e.asset_id)} imported={e.imported} credit={e.credit} /><AudioPlayer src={mediaUrl(e.asset_id)} durationMs={e.duration_ms} label={`sound for ${e.text}`} /></> : <span className="nr-pill nr-pill--input">No sound yet</span>}
                <Versions rows={rows} current={e.asset_id} canEdit={canEdit} onUse={use} />
              </div>
              {canEdit && <CueMix lineId={e.line_id} gain={e.cue_gain_db} offset={e.offset_ms} onSaved={onChanged} />}
            </div>
            {canEdit && <div className="sp-snd-acts">
              <button className="btn sm" disabled={!!busy || !e.text.trim()} onClick={() => make(e.line_id, `/api/lines/${e.line_id}/sound/generate`, 'Sound')}><Icon name="refresh-cw" sm />{busy === e.line_id ? 'Making…' : e.asset_id ? 'Make again' : 'Make'}</button>
              <button className="btn sm ghost" onClick={() => setImportFor({ kind: 'cue', id: e.line_id, label: `“${e.text}”` })}><Icon name="upload" sm />Import</button>
            </div>}
          </div>
        );
      })}
      {!sc.effects.length && <div className="dimmer sp-none">No sound cues in this scene. Add a sound cue line on the Script tab (for example “Cups clink on saucers”) where a sound should play.</div>}
      {importFor && <SoundImport target={importFor} onClose={() => setImportFor(null)} onDone={() => { setImportFor(null); onChanged(); }} />}
    </div>
  );
}

function SourcePill({ row, imported, credit }: { row?: SoundRow; imported: boolean; credit: string | null }) {
  if (imported) return <span className="nr-pill nr-pill--done" title={credit || ''}>{row?.license === 'user_recording' ? 'Your recording' : 'Imported'}</span>;
  if (row?.stub) return <span className="nr-pill nr-pill--queued" title="Made without a sound provider: noise in place of the real sound. Add an ElevenLabs key in Settings, Media providers.">Placeholder</span>;
  return <span className="nr-pill nr-pill--done">Generated</span>;
}

function Versions({ rows, current, canEdit, onUse }: { rows: SoundRow[]; current: string | null; canEdit: boolean; onUse: (id: string) => void }) {
  if (rows.length < 2) return null;
  const n = rows.length;
  return (
    <select className="inp sp-ver" aria-label="Version" value={current ?? ''} disabled={!canEdit} onChange={e => onUse(e.target.value)}>
      {rows.map((r, i) => <option key={r.id} value={r.id}>Version {n - i}{r.license === 'generated' ? '' : ' (imported)'}</option>)}
    </select>
  );
}

function SceneLevel({ sceneId, value, onSaved }: { sceneId: string; value: number; onSaved: () => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = async (x: number) => { if (x !== value) { await patch(`/api/scenes/${sceneId}/mix`, { ambience_db: x }).catch(() => undefined); onSaved(); } };
  return (
    <label className="sp-lv sp-lv-sm"><span>This scene’s ambience</span>
      <input aria-label="This scene’s ambience level" type="range" min={-12} max={12} step={1} value={v} onChange={e => setV(Number(e.target.value))}
        onPointerUp={() => save(v)} onKeyUp={() => save(v)} />
      <span className="mono">{dbText(v)}</span></label>
  );
}

function CueMix({ lineId, gain, offset, onSaved }: { lineId: string; gain: number; offset: number; onSaved: () => void }) {
  const [g, setG] = useState(gain);
  const [o, setO] = useState(offset / 1000);
  useEffect(() => setG(gain), [gain]);
  useEffect(() => setO(offset / 1000), [offset]);
  const save = async (body: { gain_db?: number; offset_ms?: number }) => { await patch(`/api/lines/${lineId}/mix`, body).catch(() => undefined); onSaved(); };
  return (
    <div className="sp-cuemix">
      <label className="sp-lv sp-lv-sm"><span>Level</span>
        <input aria-label="Sound level" type="range" min={-12} max={12} step={1} value={g} onChange={e => setG(Number(e.target.value))}
          onPointerUp={() => g !== gain && save({ gain_db: g })} onKeyUp={() => g !== gain && save({ gain_db: g })} />
        <span className="mono">{dbText(g)}</span></label>
      <label className="sp-off"><span>Start</span>
        <input className="inp" aria-label="Start offset in seconds" type="number" step={0.1} min={-5} max={10} value={o}
          onChange={e => setO(Number(e.target.value))} onBlur={() => Math.round(o * 1000) !== offset && save({ offset_ms: Math.round(o * 1000) })} />
        <span className="dimmer">s from its line</span></label>
    </div>
  );
}

function SoundImport({ target, onClose, onDone }: { target: { kind: 'scene' | 'cue'; id: string; label: string }; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<'recorded' | 'imported'>('imported');
  const [credit, setCredit] = useState('');
  const [rights, setRights] = useState(false);
  const [dur, setDur] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const url = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file]);
  useEffect(() => {
    if (!url) return;
    const a = new Audio(); a.preload = 'metadata';
    a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) setDur(Math.round(a.duration * 1000)); };
    a.src = url;
    return () => URL.revokeObjectURL(url);
  }, [url]);
  const can = !!file && rights && (source === 'recorded' || !!credit.trim());
  const save = async () => {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file); fd.append('source', source);
    if (credit.trim()) fd.append('credit', credit.trim());
    if (dur) fd.append('duration_ms', String(dur));
    setSaving(true); setErr('');
    try {
      await request('POST', target.kind === 'scene' ? `/api/scenes/${target.id}/sound` : `/api/lines/${target.id}/sound`, fd);
      toast({ title: 'Sound imported', body: 'It plays in the scene now.' });
      onDone();
    } catch (e) { setErr((e as ApiError).message); } finally { setSaving(false); }
  };
  return (
    <Modal title={`Import ${target.label}`} onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!can || saving} onClick={save}>{saving ? 'Saving…' : 'Import sound'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field"><label htmlFor="snd-file">Audio file (WAV, MP3, M4A, OGG or FLAC, up to 50 MB)</label>
          <input id="snd-file" className="inp" type="file" accept="audio/*" onChange={e => setFile(e.target.files?.[0] || null)} /></div>
        {file && <AudioPlayer src={url} label={file.name} wide />}
        <div className="seg" role="radiogroup" aria-label="Where the sound is from">
          <button type="button" role="radio" aria-checked={source === 'recorded'} className={source === 'recorded' ? 'on' : ''} onClick={() => setSource('recorded')}>I recorded it</button>
          <button type="button" role="radio" aria-checked={source === 'imported'} className={source === 'imported' ? 'on' : ''} onClick={() => setSource('imported')}>From a sound library</button>
        </div>
        <div className="field"><label htmlFor="snd-credit">Credit{source === 'recorded' ? ' (optional)' : ''}</label>
          <input id="snd-credit" className="inp" placeholder={source === 'recorded' ? 'Where and when you recorded it' : 'Sound name, library and licence'} value={credit} onChange={e => setCredit(e.target.value)} /></div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}><input type="checkbox" className="nr-check" checked={rights} onChange={e => setRights(e.target.checked)} />I have the right to use this sound in this project.</label>
        {err && <div className="flag"><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      </div>
    </Modal>
  );
}
