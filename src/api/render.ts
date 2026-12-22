// Render a project to files: the timeline becomes a render plan, the renderer on this computer (FFmpeg, see
// src/server/render.ts) mixes the sound and draws the picture, and the MP4, the WAV mix and the subtitles are kept
// in the library as assets. Renders run one at a time, in the background; the renders row shows the progress.
import postgres from 'postgres';
import { extFor, keepAsset } from './assets';
import { dbRuleError, sqlOptions, type Env, type Query, type Sql } from './context';
import { loadRules, readiness } from './queries';
import type { RuleSet } from '../shared/rules';
import { planRender, type RenderPlan } from './renderPlan';
import { renderFinished } from './threadLifecycle';
import { buildTimeline } from './timeline';

export interface RendererStatus { ok: boolean; ffmpeg: string | null; version: string | null; encoder: string | null; message: string | null }

/** A stored media file, as a path on this computer when there is one, or its bytes. */
export type MediaSource = { path: string } | { bytes: Uint8Array; ext: string };

export interface RenderJob {
  plan: RenderPlan;
  title: string;
  read(assetId: string): Promise<MediaSource | null>;
  onProgress(percent: number, stage: string): void;
}
export interface RenderResult {
  mp4: string; wav: string; srt: string | null;
  loudness_lufs: number | null; encoder: string;
  cleanup(): Promise<void>;
}
export interface RenderService {
  status(): Promise<RendererStatus>;
  render(job: RenderJob): Promise<RenderResult>;
}

export type Blocker = Awaited<ReturnType<typeof readiness>>['blockers'][number];
export type RequestedRender = { status: 'queued'; id: string } | { status: 'blocked'; id: string | null; blockers: Blocker[]; message: string };
type RenderRequest = { projectId: string; language: string; userId: string | null; threadId?: string | null; passId?: string };
type PinnedPlan = RenderPlan & { sound_rules: Pick<RuleSet, 'recitation' | 'recitation_quiet' | 'music'> };

/** The current script can have valid recordings while a pinned plan still uses an older AI take. */
class SoundRulesChanged extends Error {}
async function checkSoundRules(sql: Query, projectId: string, saved: PinnedPlan['sound_rules']) {
  const current = await loadRules(sql, projectId);
  if (!saved || current.recitation !== saved.recitation || current.recitation_quiet !== saved.recitation_quiet ||
      current.music !== saved.music)
    throw new SoundRulesChanged('Sound rules changed. Review the current mix and start a new render.');
}

async function preparePlan(sql: Sql, projectId: string, language: string) {
  return sql.begin('isolation level repeatable read, read only', async tx => {
    const [p] = await tx<{ aspect_ratio: string }[]>`SELECT aspect_ratio FROM projects WHERE id = ${projectId}`;
    const { recitation, recitation_quiet, music } = await loadRules(tx, projectId);
    const timeline = await buildTimeline(tx, projectId, { language });
    const plan = timeline && !timeline.conflicts?.length ? {
      ...planRender(timeline, { aspect: p.aspect_ratio }),
      sound_rules: { recitation, recitation_quiet, music },
    } : null;
    return { timeline, plan };
  });
}

/**
 * Asks for a render of the project in one language. Where the project takes recordings only for recitation, the render
 * is blocked while a recitation line has none
 * (and the attempt is kept, with its blockers); otherwise it is queued behind any running render.
 */
export async function requestRender(sql: Sql, env: Env, o: RenderRequest): Promise<RequestedRender> {
  const r = await readiness(sql, o.projectId);
  if (!r.ready) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO renders (project_id, language, status, blocked_reason, requested_by, thread_id, pass_id)
      VALUES (${o.projectId}, ${o.language}, 'blocked', ${sql.json({ blockers: r.blockers } as never)}, ${o.userId}, ${o.threadId ?? null}, ${o.passId ?? null}) RETURNING id`;
    return { status: 'blocked', id: row.id, blockers: r.blockers, message: 'Render blocked: recitation recordings are missing.' };
  }
  const { timeline, plan } = await preparePlan(sql, o.projectId, o.language);
  if (timeline?.conflicts?.length)
    return { status: 'blocked', id: null, blockers: [], message: timeline.conflicts.join(' ') };
  try {
    return { status: 'queued', id: (await startRender(sql, env, o, plan, timeline?.timing_revision)).id };
  } catch (e) {
    // A recording removed between the check and the insert: the database guard still refuses.
    const rule = dbRuleError(e);
    if (rule?.code === 'render_blocked') return { status: 'blocked', id: null, blockers: [], message: rule.message };
    throw e;
  }
}

let queue: Promise<unknown> = Promise.resolve();
const active = new Set<string>();

/** Starts a render (queued behind any running one). Throws the database's render_blocked when recordings are missing. */
async function startRender(sql: Sql, env: Env,
  o: RenderRequest,
  plan: PinnedPlan | null, timingRevision?: string): Promise<{ id: string; status: string }> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO renders (project_id, language, status, stage, requested_by, thread_id, pass_id, input_plan, timing_revision_id)
    VALUES (${o.projectId}, ${o.language}, 'queued', ${env.RENDERER ? 'Waiting to start' : ''}, ${o.userId}, ${o.threadId ?? null}, ${o.passId ?? null},
            ${plan ? sql.json(plan as never) : null}, ${timingRevision ?? null}) RETURNING id`;
  if (!env.RENDERER) return { id: row.id, status: 'queued' };
  active.add(row.id);
  const run = queue.then(() => runRender(env, row.id)).finally(() => active.delete(row.id));
  queue = run.catch(() => undefined);
  if (env.onBackground) env.onBackground(run);
  return { id: row.id, status: 'queued' };
}

/** Renders left queued or running by an earlier session (the app was closed) are marked as stopped. */
export async function markStoppedRenders(sql: Sql) {
  const stopped = await sql`UPDATE renders SET status = 'failed', error = 'Noor was closed during this render. Render again.', stage = ''
            WHERE status IN ('queued', 'rendering') RETURNING pass_id, thread_id, error`;
  for (const r of stopped) {
    if (r.pass_id && r.thread_id) await renderFinished(sql, r.thread_id, { passId: r.pass_id, ok: false, body: r.error, assetIds: [] });
  }
}

async function withSql<T>(env: Env, fn: (sql: Sql) => Promise<T>): Promise<T> {
  if (env.SQL) return fn(env.SQL);
  const sql = postgres(env.DATABASE_URL!, { max: 2, ...sqlOptions }) as unknown as Sql;
  try { return await fn(sql); } finally { await sql.end({ timeout: 5 }); }
}

export async function runRender(env: Env, renderId: string): Promise<void> {
  const renderer = env.RENDERER!;
  await withSql(env, async sql => {
    const [r] = await sql<{ id: string; project_id: string; language: string; thread_id: string | null; requested_by: string | null;
      input_plan: PinnedPlan | null; timing_revision_id: string | null; pass_id: string | null }[]>`
      SELECT id, project_id, language, thread_id, requested_by, input_plan, timing_revision_id, pass_id FROM renders WHERE id = ${renderId}`;
    if (!r) return;
    const [p] = await sql<{ workspace_id: string; name: string }[]>`SELECT workspace_id, name FROM projects WHERE id = ${r.project_id}`;
    let last = { at: 0, pct: -1 };
    const progress = (pct: number, stage: string, force = false) => {
      const now = Date.now();
      if (!force && now - last.at < 800 && Math.abs(pct - last.pct) < 5) return;
      last = { at: now, pct };
      void sql`UPDATE renders SET progress = ${Math.max(0, Math.min(99, Math.round(pct)))}, stage = ${stage} WHERE id = ${renderId} AND status = 'rendering'`.catch(() => undefined);
    };
    let result: RenderResult | null = null;
    try {
      await sql`UPDATE renders SET status = 'rendering', progress = 0, stage = 'Laying out the timeline', error = NULL WHERE id = ${renderId}`;
      const plan = r.input_plan ?? (await preparePlan(sql, r.project_id, r.language)).plan;
      if (!plan || plan.duration_ms <= 0) throw new Error('There is nothing to render yet: break the script into scenes first.');
      await checkSoundRules(sql, r.project_id, plan.sound_rules);
      const status = await renderer.status();
      if (!status.ok) throw new Error(status.message || 'FFmpeg is not available on this computer.');
      result = await renderer.render({
        plan, title: p.name,
        onProgress: (pct, stage) => progress(pct, stage),
        read: async assetId => {
          const [a] = await sql<{ r2_key: string | null; mime_type: string | null }[]>`
            SELECT r2_key, mime_type FROM assets WHERE id = ${assetId} AND workspace_id = ${p.workspace_id}`;
          if (!a?.r2_key) return null;
          const local = env.MEDIA_PATH?.(a.r2_key);
          if (local) return { path: local };
          const obj = await env.MEDIA.get(a.r2_key);
          if (!obj) return null;
          return { bytes: new Uint8Array(await new Response(obj.body).arrayBuffer()), ext: a.r2_key.match(/\.([a-z0-9]+)$/i)?.[1] ?? extFor(a.mime_type ?? '') };
        },
      });
      progress(99, 'Saving to the library', true);
      const done = result;
      const store = async (tx: Query, kind: 'render' | 'subtitle', role: string, file: string, mime: string, ext: string) => {
        const frame = kind === 'render' && role === 'render';
        const { id } = await keepAsset(tx, env.MEDIA, {
          workspaceId: p.workspace_id, projectId: r.project_id, kind, role, mime, ext, body: { file },
          durationMs: plan.duration_ms, width: frame ? plan.width : null, height: frame ? plan.height : null, language: r.language,
          provenance: { render_id: renderId, timing_revision_id: r.timing_revision_id, fps: plan.fps, encoder: done.encoder, loudness_lufs: done.loudness_lufs },
          license: 'generated', createdBy: r.requested_by, status: 'selected',
        });
        return id;
      };
      const { mp4, wav, srt } = await sql.begin(async tx => {
        // Only hold the rules while registering the finished files, never while encoding.
        await tx`SELECT p.id FROM projects p JOIN rule_presets rp ON rp.id = p.rule_preset_id
                 WHERE p.id = ${r.project_id} FOR SHARE OF p, rp`;
        await checkSoundRules(tx, r.project_id, plan.sound_rules);
        const mp4 = await store(tx, 'render', 'render', done.mp4, 'video/mp4', 'mp4');
        const wav = await store(tx, 'render', 'mix', done.wav, 'audio/wav', 'wav');
        const srt = done.srt ? await store(tx, 'subtitle', 'srt', done.srt, 'text/plain', 'srt') : null;
        await tx`
          UPDATE renders SET status = 'succeeded', progress = 100, stage = '', output_asset_id = ${mp4},
            outputs = ${tx.json({ mp4, wav, srt } as never)}, loudness_lufs = ${done.loudness_lufs}, duration_ms = ${plan.duration_ms},
            encoder = ${done.encoder}
          WHERE id = ${renderId}`;
        return { mp4, wav, srt };
      });
      if (r.thread_id) await renderFinished(sql, r.thread_id, { passId: r.pass_id, ok: true, body: `Rendered ${Math.round(plan.duration_ms / 1000)} seconds: MP4, WAV mix and subtitles.`, assetIds: [mp4, wav, ...(srt ? [srt] : [])] });
    } catch (e) {
      const msg = (e as Error).message || String(e);
      const lostRecording = /render_blocked/.test(msg);
      const blocked = lostRecording || e instanceof SoundRulesChanged;
      await sql`UPDATE renders SET status = ${blocked ? 'blocked' : 'failed'}, stage = '', error = ${lostRecording ? 'A recitation line lost its recording during the render.' : msg.slice(0, 2000)}
                WHERE id = ${renderId}`.catch(() => undefined);
      if (r.thread_id) await renderFinished(sql, r.thread_id, { passId: r.pass_id, ok: false, body: `The render failed: ${msg.slice(0, 400)}`, assetIds: [] }).catch(() => undefined);
    } finally {
      await result?.cleanup().catch(() => undefined);
    }
  });
}

export const isRendering = (id: string) => active.has(id);
