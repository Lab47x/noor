// Recitation recordings. AI never generates recitation: a person records the line in the browser or
// uploads a recording they have the right to use. The server checks the line kind and the licence again.
import { useEffect, useRef, useState } from 'react';
import { ApiError, invalidate, request } from '../lib/api';
import { AudioPlayer, Icon, Modal, StateIcon, useToast } from './ui';

export interface MissingLine { line_id: string; source_ref: string; message: string }

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function RecordModal({ line, mode: initial, onClose }: { line: { id: string; source_ref: string; label?: string }; mode: 'record' | 'upload'; onClose: () => void }) {
  const toast = useToast();
  const [mode, setMode] = useState(initial);
  const [rec, setRec] = useState<'idle' | 'on' | 'done'>('idle');
  const [secs, setSecs] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [credit, setCredit] = useState('');
  const [rights, setRights] = useState(false);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const mr = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const url = blob ? URL.createObjectURL(blob) : file ? URL.createObjectURL(file) : '';
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); mr.current?.stream.getTracks().forEach(t => t.stop()); }, []);

  const start = async () => {
    setErr('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setErr('This browser cannot record audio. Upload a file instead.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const r = new MediaRecorder(stream);
      r.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
      r.onstop = () => { stream.getTracks().forEach(t => t.stop()); setBlob(new Blob(chunks, { type: r.mimeType || 'audio/webm' })); setRec('done'); };
      r.start(); mr.current = r; started.current = Date.now(); setRec('on'); setSecs(0);
      timer.current = window.setInterval(() => setSecs((Date.now() - started.current) / 1000), 250);
    } catch { setErr('Microphone access was refused. Allow it in the browser, or upload a file.'); }
  };
  const stop = () => { if (timer.current) clearInterval(timer.current); mr.current?.stop(); };

  const save = async () => {
    const fd = new FormData();
    if (mode === 'record') {
      if (!blob) return;
      fd.append('file', new File([blob], `recitation-${line.source_ref.replace(/[^0-9a-z]+/gi, '-')}.webm`, { type: blob.type.split(';')[0] || 'audio/webm' }));
      fd.append('source', 'recorded'); fd.append('duration_ms', String(Math.round(secs * 1000)));
    } else {
      if (!file) return;
      if (!credit.trim()) { setErr('Add a credit: who recites, and the licence.'); return; }
      fd.append('file', file); fd.append('source', 'imported'); fd.append('credit', credit.trim());
    }
    setSaving(true); setErr('');
    try {
      await request('POST', `/api/lines/${line.id}/recording`, fd);
      toast({ title: `Recording saved for ${line.source_ref}`, body: 'The render can use it now.' });
      invalidate(); onClose();
    } catch (e) { setErr((e as ApiError).message); }
    finally { setSaving(false); }
  };

  const can = mode === 'record' ? !!blob && rec === 'done' : !!file && !!credit.trim() && rights;
  return (
    <Modal title={`Recitation ${line.source_ref}${line.label ? ` · ${line.label}` : ''}`} onClose={onClose}
      footer={<><span className="dimmer" style={{ fontSize: 12, marginRight: 'auto' }}>Only a person can add a recitation recording.</span><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!can || saving} onClick={save}>{saving ? 'Saving…' : 'Save recording'}</button></>}>
      <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
        <button role="tab" aria-selected={mode === 'record'} className={mode === 'record' ? 'on' : ''} onClick={() => setMode('record')}><Icon name="mic" sm />Record</button>
        <button role="tab" aria-selected={mode === 'upload'} className={mode === 'upload' ? 'on' : ''} onClick={() => setMode('upload')}><Icon name="upload" sm />Upload</button>
      </div>
      {mode === 'record' ? (
        <>
          <p className="dim" style={{ margin: 0, fontSize: 13 }}>Recite the verse, then stop. You can listen before you save.</p>
          <div className={`recbox${rec === 'on' ? ' on' : ''}`}>
            <button type="button" className="recbtn" aria-label={rec === 'on' ? 'Stop recording' : 'Start recording'} onClick={rec === 'on' ? stop : start}><Icon name={rec === 'on' ? 'square' : 'mic'} /></button>
            <div className="recmeter" aria-hidden="true">{Array.from({ length: 32 }, (_, i) => <i key={i} />)}</div>
            <span className="mono rectime">{fmt(secs)}</span>
          </div>
          {blob && <div className="recplay"><AudioPlayer src={url} durationMs={secs * 1000} label="your recording" wide /></div>}
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="field"><label htmlFor="rec-file">Audio file (MP3, WAV, M4A, OGG or WebM, up to 50 MB)</label>
            <input id="rec-file" className="inp" type="file" accept="audio/*" onChange={e => setFile(e.target.files?.[0] || null)} /></div>
          {file && <AudioPlayer src={url} label={file.name} wide />}
          <div className="field"><label htmlFor="rec-credit">Credit</label>
            <input id="rec-credit" className="inp" placeholder="Reciter name, source and licence" value={credit} onChange={e => setCredit(e.target.value)} /></div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}><input type="checkbox" className="nr-check" checked={rights} onChange={e => setRights(e.target.checked)} />I have the right to use this recording in this project.</label>
        </div>
      )}
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}

/** The "Recording needed" request: every recitation line in the working script that has no recording. */
export function RecNeed({ missing, total }: { missing: MissingLine[]; total?: number }) {
  const [open, setOpen] = useState<{ line: MissingLine; mode: 'record' | 'upload' } | null>(null);
  const left = missing.length;
  return (
    <div className={`recneed${left ? ' open' : ''}`}>
      <div className="rn-h"><StateIcon state={left ? 'input' : 'done'} /><b>{left ? `Recording needed: ${left} recitation line${left === 1 ? '' : 's'}` : `Every recitation line has a recording${total ? ` (${total})` : ''}`}</b></div>
      {missing.map(m => (
        <div className="recrow" key={m.line_id}>
          <StateIcon state="input" />
          <span className="grow"><b>{m.source_ref}</b><small>{m.message} The render waits for it.</small></span>
          <button className="btn sm" onClick={() => setOpen({ line: m, mode: 'record' })}><Icon name="mic" sm />Record</button>
          <button className="btn sm" onClick={() => setOpen({ line: m, mode: 'upload' })}><Icon name="upload" sm />Upload</button>
        </div>
      ))}
      <div className="dimmer rn-f">AI never generates Quran recitation. Record the line here, or upload a recording you have the right to use.</div>
      {open && <RecordModal line={{ id: open.line.line_id, source_ref: open.line.source_ref }} mode={open.mode} onClose={() => setOpen(null)} />}
    </div>
  );
}
