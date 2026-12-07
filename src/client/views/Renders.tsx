// Renders on the project overview: progress while FFmpeg works, then the MP4 to watch and the files to save
// (the MP4, the WAV mix and the SRT subtitles). In the desktop app, Save asks where to put the file, starting in
// Documents/Noor/Renders.
import { useEffect, useState } from 'react';
import { Icon, StateIcon } from '../components/ui';
import { invalidate, mediaUrl, useApi } from '../lib/api';
import { duration, lang, rel } from '../lib/format';
import type { UiState } from '../../shared/domain';

interface RenderRow {
  id: string; language: string; status: 'blocked' | 'queued' | 'rendering' | 'succeeded' | 'failed'; progress: number; stage: string; error: string | null;
  outputs: { mp4?: string; wav?: string; srt?: string | null }; loudness_lufs: number | null; duration_ms: number | null; encoder: string | null;
  created_at: string; requested_by_name: string | null; mp4_bytes: number | null;
}
interface RendererStatus { ok: boolean; version: string | null; encoder: string | null; message: string | null }

const STATE: Record<RenderRow['status'], UiState> = { blocked: 'waiting', queued: 'queued', rendering: 'working', succeeded: 'done', failed: 'failed' };
const ENCODER: Record<string, string> = {
  h264_videotoolbox: 'H.264 (VideoToolbox)', h264_mf: 'H.264 (Media Foundation)', libx264: 'H.264 (x264)', libopenh264: 'H.264 (OpenH264)',
  h264_nvenc: 'H.264 (NVIDIA)', h264_qsv: 'H.264 (Intel)', h264_amf: 'H.264 (AMD)', mpeg4: 'MPEG-4',
};
const mb = (b: number | null) => (b ? `${b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB'}` : '');
const fileName = (name: string, language: string, ext: string) => `${name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'Noor'} (${language}).${ext}`;

export function RendersPanel({ projectId, projectName }: { projectId: string; projectName: string }) {
  const { data } = useApi<{ renders: RenderRow[]; renderer: RendererStatus | null }>(`/api/projects/${projectId}/renders`);
  const [watch, setWatch] = useState<string | null>(null);
  const busy = !!data?.renders.some(r => r.status === 'rendering' || r.status === 'queued');
  // Follow a running render closely; the app's usual refresh is slower.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(invalidate, 1500);
    return () => clearInterval(t);
  }, [busy]);
  if (!data) return null;
  const rows = data.renders.filter(r => r.status !== 'blocked').slice(0, 6);
  const broken = data.renderer && !data.renderer.ok ? data.renderer.message : null;
  if (!rows.length && !broken) return null;
  return (
    <>
      <h2 className="t2">Renders</h2>
      {broken && <div className="flag" style={{ marginBottom: 10 }}><Icon name="triangle-alert" sm /><div>Rendering is not available: {broken}</div></div>}
      <div className="mini renders">
        {rows.map(r => (
          <div className="render-row" key={r.id} data-status={r.status}>
            <div className="render-l1">
              <StateIcon state={STATE[r.status]} progress={r.status === 'rendering' ? r.progress / 100 : undefined} />
              <span className="ttl">{lang(r.language)}{r.duration_ms ? ` · ${duration(r.duration_ms / 1000)}` : ''}</span>
              <span className="dimmer render-meta">
                {r.status === 'succeeded' && [r.loudness_lufs !== null ? `${r.loudness_lufs.toFixed(1)} LUFS` : 'Silent', r.encoder ? ENCODER[r.encoder] ?? r.encoder : '', mb(r.mp4_bytes)].filter(Boolean).join(' · ')}
                {r.status === 'rendering' && `${r.stage || 'Rendering'} · ${r.progress}%`}
                {r.status === 'queued' && (r.stage || 'Waiting to start')}
                {r.status === 'failed' && 'Failed'}
              </span>
              <span className="grow" />
              <span className="when">{rel(r.created_at)}</span>
            </div>
            {r.status === 'rendering' && <div className="render-bar" role="progressbar" aria-label="Render progress" aria-valuenow={r.progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${r.progress}%` }} /></div>}
            {r.status === 'failed' && r.error && <div className="render-err">{r.error}</div>}
            {r.status === 'succeeded' && r.outputs.mp4 && <>
              <div className="render-acts">
                <button className="btn sm" onClick={() => setWatch(watch === r.id ? null : r.id)}><Icon name={watch === r.id ? 'x' : 'play'} sm />{watch === r.id ? 'Close' : 'Watch'}</button>
                <a className="btn sm" href={mediaUrl(r.outputs.mp4)} download={fileName(projectName, r.language, 'mp4')}><Icon name="film" sm />Save MP4</a>
                {r.outputs.wav && <a className="btn sm ghost" href={mediaUrl(r.outputs.wav)} download={fileName(projectName, r.language, 'wav')}><Icon name="audio-lines" sm />Save WAV mix</a>}
                {r.outputs.srt && <a className="btn sm ghost" href={mediaUrl(r.outputs.srt)} download={fileName(projectName, r.language, 'srt')}><Icon name="file-text" sm />Save subtitles</a>}
              </div>
              {watch === r.id && <video className="render-video" controls autoPlay src={mediaUrl(r.outputs.mp4)} />}
            </>}
          </div>
        ))}
      </div>
    </>
  );
}
