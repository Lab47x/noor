// Script to scenes in the app: write or paste a script and break it into scenes, edit it again as text, edit one
// line, a scene's ambience, or a shot's prompt, and draw a shot again.
import { useEffect, useState } from 'react';
import { Icon, Modal, useToast } from '../components/ui';
import { ApiError, del, get, invalidate, patch, post, useApi } from '../lib/api';
import { keyName } from '../lib/platform';

interface ImportResult {
  version: number; scenes: number; lines: number; shots: number; via: 'model' | 'layout'; model: string | null; note: string | null; recitations: number;
  continuity: { reused_assets: number; ambiguous: number } | null;
}
interface ProviderLine { capability: string; provider: string; model: string; stub: boolean }

export const LINE_KIND_LABEL: Record<string, string> = {
  narration: 'Narration', dialogue: 'Dialogue', recitation: 'Recitation', sfx_cue: 'Sound cue', music_cue: 'Music cue', on_screen_text: 'On-screen text',
};

const EXAMPLE = `Title: The Corner Café

## Morning rush
INT. CORNER CAFÉ - MORNING
AMBIENCE: Murmured conversation, an espresso machine, cups on saucers, footsteps on tiles.

The café opens at seven. By ten past, the line reaches the door.

[SFX: The door bell rings]
MAYA: One flat white, please.`;

function useModelName(): string | null {
  const { data } = useApi<{ providers: ProviderLine[] }>('/api/providers');
  const llm = data?.providers.find(p => p.capability === 'llm');
  return llm && !llm.stub ? llm.model : null;
}

/** The form that breaks a script into scenes: on an empty Script tab, and in the "Edit as text" window. */
export function ScriptImportForm({ projectId, initial = '', locked, version, onDone, onCancel }: {
  projectId: string; initial?: string; locked?: boolean; version?: number | null; onDone?: (r: ImportResult) => void; onCancel?: () => void;
}) {
  const toast = useToast();
  const model = useModelName();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmLocked, setConfirmLocked] = useState(false);
  useEffect(() => { setText(initial); }, [initial]);
  const submit = async () => {
    if (!text.trim() || busy) return;
    if (locked && !confirmLocked) { setConfirmLocked(true); return; }
    setBusy(true); setErr(null);
    try {
      const r = await post<ImportResult>(`/api/projects/${projectId}/script/import`, { text, replace_locked: locked ? true : undefined });
      invalidate();
      const { reused_assets: reused, ambiguous } = r.continuity ?? {};
      toast({ title: `Script version ${r.version}: ${r.scenes} scene${r.scenes === 1 ? '' : 's'}, ${r.lines} lines, ${r.shots} shots`,
        body: [
          r.note ?? (r.via === 'model' ? `Broken down by ${r.model}.` : 'Broken down by its layout.'),
          reused ? `Reused ${reused} media file${reused === 1 ? '' : 's'}.` : '',
          ambiguous ? `Review ${ambiguous} repeated item${ambiguous === 1 ? '' : 's'}. Noor left their media in the previous version.` : '',
        ].filter(Boolean).join(' ') });
      onDone?.(r);
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return (
    <div className="script-import" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}>
      <textarea className="inp mono-soft" aria-label="Script" value={text} onChange={e => { setText(e.target.value); setConfirmLocked(false); }}
        placeholder={EXAMPLE} spellCheck />
      <details className="script-help">
        <summary>How Noor reads a script</summary>
        <ul>
          <li><b>Scenes</b> start at a heading (<code>## Morning rush</code>, <code>Scene 2: Night</code>) or a place line (<code>INT. CORNER CAFÉ - MORNING</code>).</li>
          <li><b>Narration</b> is plain text. A blank line starts a new narration line.</li>
          <li><b>Dialogue</b>: <code>MAYA: One flat white, please.</code>, or <code>MAYA (quietly): …</code></li>
          <li><b>Scene sound</b>: <code>AMBIENCE: busy café chatter, espresso machine</code> for the bed under the scene, <code>[SFX: a cup set on a saucer]</code> for a sound at that moment.</li>
          <li><b>Recitation</b>: <code>RECITATION (18:25): the words</code>. Leave the words out if you will add a recording.</li>
          <li><b>Music</b> <code>[MUSIC: …]</code> and <b>on-screen text</b> <code>[ON SCREEN: …]</code> follow the project's rules.</li>
        </ul>
        <p>{model ? `With ${model} connected, the model reads the script instead, keeps your words, and plans the shots.` : 'Connect a model in Settings, Accounts and it reads looser scripts too, keeping your words.'}</p>
      </details>
      {confirmLocked && <div className="flag"><Icon name="lock" sm /><div>Version {version} is locked. Breaking this down makes version {(version ?? 0) + 1} as a new draft; version {version} stays in the history. Press the button again to go ahead.</div></div>}
      {err && <div className="flag"><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      <div className="script-import-foot">
        <span className="dimmer">{model ? `${model} breaks it down` : 'No model connected: Noor reads the layout'}</span>
        <span className="grow" />
        {onCancel && <button className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn pri" disabled={!text.trim() || busy} onClick={submit}>
          {busy ? 'Breaking it down…' : confirmLocked ? `Make version ${(version ?? 0) + 1}` : 'Break into scenes'} {!busy && <span className="kbd">{keyName('Mod')} ↵</span>}
        </button>
      </div>
    </div>
  );
}

/** "Edit as text": the working script as text, imported again as the next version. */
export function ScriptTextModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [src, setSrc] = useState<{ text: string; version: number | null; status: string | null } | null>(null);
  useEffect(() => { get<{ text: string; version: number | null; status: string | null }>(`/api/projects/${projectId}/script/text`).then(setSrc, () => setSrc({ text: '', version: null, status: null })); }, [projectId]);
  return (
    <Modal title={src?.version ? `Edit script as text (version ${src.version})` : 'Script'} onClose={onClose} wide>
      {!src ? <div className="dimmer">Loading…</div>
        : <ScriptImportForm projectId={projectId} initial={src.text} version={src.version} locked={src.status === 'locked'} onDone={onClose} onCancel={onClose} />}
    </Modal>
  );
}

export interface EditableLine { id: string; kind: string; speaker: string | null; text: string; direction: string; source_ref: string | null; recording: unknown }

/** Edit one line, or add a new one after it. */
export function LineModal({ line, sceneId, mode, onClose }: { line: EditableLine | null; sceneId: string; mode: 'edit' | 'add'; onClose: () => void }) {
  const toast = useToast();
  const start = mode === 'edit' && line ? line : { kind: line?.kind === 'dialogue' ? 'dialogue' : 'narration', speaker: line?.kind === 'dialogue' ? line.speaker : '', text: '', direction: '', source_ref: '' };
  const [kind, setKind] = useState(start.kind);
  const [speaker, setSpeaker] = useState(start.speaker ?? '');
  const [text, setText] = useState(start.text);
  const [direction, setDirection] = useState(start.direction ?? '');
  const [ref, setRef] = useState(start.source_ref ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const hasRecording = mode === 'edit' && !!line?.recording;
  const body = { kind, speaker: kind === 'dialogue' ? speaker : '', text, direction, source_ref: ref };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (mode === 'edit') {
        const r = await patch<{ revoice: boolean; rerecord?: boolean }>(`/api/lines/${line!.id}`, body);
        if (r.revoice && (kind === 'narration' || kind === 'dialogue')) toast({ title: 'Line saved', body: 'Its voice no longer matches, so the next voice pass voices it again.' });
        if (r.rerecord) toast({ title: 'Reference changed', body: 'The recording was for the old reference, so it is no longer used. Record or import this one.' });
      } else await post(`/api/scenes/${sceneId}/lines`, { ...body, after_id: line?.id ?? null });
      invalidate(); onClose();
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await del(`/api/lines/${line!.id}`); invalidate(); onClose(); }
    catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return (
    <Modal title={mode === 'edit' ? 'Edit line' : 'Add a line'} onClose={onClose}
      footer={<>
        {mode === 'edit' && !hasRecording && <button className="btn ghost" style={{ marginRight: 'auto' }} disabled={busy} onClick={remove}><Icon name="trash-2" sm />Delete line</button>}
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy || (kind !== 'recitation' && !text.trim()) || (kind === 'recitation' && !ref.trim())} onClick={save}>{mode === 'edit' ? 'Save line' : 'Add line'}</button>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}>
        <div style={{ display: 'grid', gridTemplateColumns: kind === 'dialogue' || kind === 'recitation' ? '1fr 1fr' : '1fr', gap: 12 }}>
          <div className="field"><label htmlFor="ln-kind">Kind</label>
            <select id="ln-kind" className="inp" value={kind} disabled={hasRecording} onChange={e => setKind(e.target.value)}>
              {Object.entries(LINE_KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></div>
          {kind === 'dialogue' && <div className="field"><label htmlFor="ln-speaker">Speaker</label><input id="ln-speaker" className="inp" value={speaker} onChange={e => setSpeaker(e.target.value)} placeholder="Maya" /></div>}
          {kind === 'recitation' && <div className="field"><label htmlFor="ln-ref">Reference</label><input id="ln-ref" className="inp" value={ref} onChange={e => setRef(e.target.value)} placeholder="18:25" /></div>}
        </div>
        <div className="field"><label htmlFor="ln-text">{kind === 'sfx_cue' ? 'The sound' : kind === 'recitation' ? 'Text (optional)' : 'Text'}</label>
          <textarea id="ln-text" className="inp" autoFocus value={text} onChange={e => setText(e.target.value)} style={{ minHeight: 90 }}
            placeholder={kind === 'sfx_cue' ? 'A cup set down on a saucer' : kind === 'narration' ? 'The café opens at seven.' : ''} /></div>
        {(kind === 'narration' || kind === 'dialogue') && <div className="field"><label htmlFor="ln-dir">Direction</label><input id="ln-dir" className="inp" value={direction} onChange={e => setDirection(e.target.value)} placeholder="warm, unhurried" /></div>}
        {kind === 'recitation' && <div className="dimmer" style={{ fontSize: 12.5 }}>Once the line is saved you can record or upload it on the Script tab. With its words here, a voice thread can voice it too, unless the project's rules take recordings only.</div>}
        {err && <div className="flag"><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      </div>
    </Modal>
  );
}

/** A scene's ambience: the bed of sound under the whole scene. */
export function SceneAmbience({ sceneId, ambience, canEdit }: { sceneId: string; ambience: string; canEdit: boolean }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(ambience);
  useEffect(() => { setValue(ambience); }, [ambience]);
  const save = async () => {
    try { await patch(`/api/scenes/${sceneId}`, { ambience: value }); setEditing(false); invalidate(); }
    catch (e) { toast({ title: 'Could not save the ambience', body: (e as ApiError).message, kind: 'error' }); }
  };
  if (editing) {
    return (
      <form className="amb amb-edit" onSubmit={e => { e.preventDefault(); void save(); }}>
        <Icon name="audio-lines" sm />
        <input className="inp" autoFocus aria-label="Scene ambience" value={value} onChange={e => setValue(e.target.value)} placeholder="Murmured conversation, espresso machine, cups on saucers" />
        <button className="btn sm pri">Save</button><button type="button" className="btn sm ghost" onClick={() => { setValue(ambience); setEditing(false); }}>Cancel</button>
      </form>
    );
  }
  return (
    <div className="amb">
      <Icon name="audio-lines" sm /><span><b>Ambience</b> {ambience || <span className="dimmer">Not set. The sound thread describes the place from the scene.</span>}</span>
      {canEdit && <button className="btn sm ghost" onClick={() => setEditing(true)}>{ambience ? 'Edit' : 'Add'}</button>}
    </div>
  );
}

/** A shot's prompt, editable, and Draw again. */
export function ShotEditor({ shotId, prompt, canEdit, drawn, onDrawn }: { shotId: string; prompt: string; canEdit: boolean; drawn?: boolean; onDrawn?: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState(prompt);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setValue(prompt); }, [prompt]);
  const dirty = value.trim() !== prompt.trim();
  const save = async () => {
    setBusy('save');
    try { await patch(`/api/shots/${shotId}`, { prompt: value }); invalidate(); toast({ title: 'Prompt saved' }); }
    catch (e) { toast({ title: 'Could not save the prompt', body: (e as ApiError).message, kind: 'error' }); } finally { setBusy(null); }
  };
  const draw = async () => {
    setBusy('draw');
    try {
      if (dirty) await patch(`/api/shots/${shotId}`, { prompt: value });
      const r = await post<{ status: string; assetIds?: string[] }>(`/api/shots/${shotId}/draw`);
      invalidate(); onDrawn?.();
      toast({ title: `${r.assetIds?.length ?? 0} new candidate${r.assetIds?.length === 1 ? '' : 's'}` });
    } catch (e) { toast({ title: 'Could not draw the shot', body: (e as ApiError).message, kind: 'error' }); } finally { setBusy(null); }
  };
  return (
    <div className="outdoc shot-prompt">
      <div className="h"><Icon name="wand-sparkles" sm /><span>Prompt</span><span className="grow" />
        {canEdit && dirty && <button className="btn sm" disabled={!!busy} onClick={save}>Save</button>}
        {canEdit && <button className="btn sm pri" disabled={!!busy} onClick={draw}><Icon name="refresh-cw" sm />{busy === 'draw' ? 'Drawing…' : drawn ? 'Draw again' : 'Draw'}</button>}
      </div>
      {canEdit
        ? <textarea className="inp" aria-label="Shot prompt" value={value} onChange={e => setValue(e.target.value)} />
        : <pre>{prompt}</pre>}
    </div>
  );
}
