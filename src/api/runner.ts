// Thread runner: does one pass of a thread's work through the job layer, so the whole loop
// (thread → jobs → policy → provider → assets → review) runs end to end. Text work uses the language model
// connected in Settings, Accounts; media providers are stubs until their keys arrive.
// The agent runtime replaces this one-pass runner; the job layer and rules stay the same.
import { threadTypeComingSoon, VIDEO_COMING_SOON, type ThreadType } from '../shared/domain';
import { RECITATION_RULE } from '../shared/rules';
import type { Env, Sql } from './context';
import { loadRules, runJob, threadEvent, workspaceMedia, type JobOutcome } from './jobs';
import { connectedLlm, placeholderReason, providerStatus } from './providers/registry';
import type { MediaCapability } from '../shared/media';
import { memoryForPrompt, missingRecitations, readiness } from './queries';
import { startRender } from './render';

interface ThreadCtx { id: string; type: string; project_id: string; workspace_id: string; status: string; title: string; brief: string }

type Check = { text: string; state: 'done' | 'doing' | 'todo' }[];

async function setState(sql: Sql, id: string, status: string, checklist: Check, progress: number, wait = '') {
  await sql`UPDATE threads SET status = ${status}, checklist = ${sql.json(checklist as never)}, progress = ${progress}, wait_reason = ${wait}
            WHERE id = ${id}`;
}

const sceneNumberFrom = (s: string) => { const m = /scene\s+(\d+)/i.exec(s); return m ? Number(m[1]) : null; };

/** Which media job each thread type makes, for the "Run started with ..." line. */
const MEDIA_FOR_TYPE: Partial<Record<string, MediaCapability>> = { storyboard: 'image', cast_style: 'image', voice: 'speech', localization: 'speech', sound: 'sfx' };

/** The output frame for a project's aspect ratio. */
const FRAMES: Record<string, { width: number; height: number }> = {
  '16:9': { width: 1920, height: 1080 }, '9:16': { width: 1080, height: 1920 }, '1:1': { width: 1440, height: 1440 },
  '4:5': { width: 1152, height: 1440 }, '21:9': { width: 2520, height: 1080 },
};
const frameSize = (aspect: string) => FRAMES[aspect] ?? FRAMES['16:9'];

/** The project's frame and look: aspect ratio and the style every keyframe follows. */
async function projectLook(sql: Sql, projectId: string): Promise<{ aspect: string; style: string }> {
  const [p] = await sql<{ aspect_ratio: string; style: string | null; style_rules: string | null }[]>`
    SELECT p.aspect_ratio, s.description AS style, s.rules AS style_rules FROM projects p LEFT JOIN styles s ON s.id = p.style_id WHERE p.id = ${projectId}`;
  return { aspect: p?.aspect_ratio ?? '16:9', style: [p?.style && `Style: ${p.style}`, p?.style_rules].filter(Boolean).join(' ') };
}

const DEPICTION_PROMPT: Record<string, string> = {
  no_face: 'is never shown with a visible face: show them from behind, in shadow, hooded or at a distance',
  light_only: 'is never shown as a figure: show only soft light where they are',
  silhouette: 'appears only as a dark silhouette',
  offscreen: 'is never shown',
};

/** A shot's cast: depiction rules in words, and their picked reference images (up to 4) to keep faces and wardrobe consistent. */
async function shotCast(sql: Sql, ids: string[]): Promise<{ rules: string[]; refs: string[] }> {
  if (!ids?.length) return { rules: [], refs: [] };
  const cast = await sql<{ id: string; name: string; depiction: string; visual_description: string }[]>`
    SELECT id, name, depiction, visual_description FROM characters WHERE id = ANY (${ids}::uuid[])`;
  const rules = cast.map(c => DEPICTION_PROMPT[c.depiction] ? `${c.name} ${DEPICTION_PROMPT[c.depiction]}.` : c.visual_description ? `${c.name}: ${c.visual_description}` : '').filter(Boolean);
  const refs = await sql<{ id: string }[]>`
    SELECT a.id FROM assets a JOIN characters c ON c.id = a.character_id
    WHERE a.character_id = ANY (${ids}::uuid[]) AND a.kind = 'image' AND a.status = 'selected' AND c.depiction IN ('full', 'no_face', 'silhouette')
    ORDER BY a.created_at DESC LIMIT 4`;
  return { rules, refs: refs.map(r => r.id) };
}

const candidateWords = (n: number) => n === 1 ? 'one candidate' : `${['', 'one', 'two', 'three', 'four'][n] ?? n} candidates`;

/** Draws keyframe candidates for one shot: its prompt with the project's style, its cast's depiction rules and references. */
export async function drawShot(sql: Sql, env: Env, sh: { id: string; number: string; prompt: string; description: string; character_ids: string[] },
  o: { workspaceId: string; projectId: string; threadId?: string; userId: string; count: number }): Promise<JobOutcome> {
  const look = await projectLook(sql, o.projectId);
  const cast = await shotCast(sql, sh.character_ids);
  const prompt = [sh.prompt || sh.description, look.style, ...cast.rules].filter(Boolean).join('\n');
  const out = await runJob(sql, env, { workspaceId: o.workspaceId, projectId: o.projectId, threadId: o.threadId, userId: o.userId, shotId: sh.id, capability: 'image',
    request: { prompt, count: o.count, label: sh.number, aspect: look.aspect, ...frameSize(look.aspect), refs: cast.refs } });
  if (out.status === 'succeeded') await sql`UPDATE shots SET status = 'keyframe' WHERE id = ${sh.id} AND status IN ('planned', 'keyframe')`;
  return out;
}

type SceneForSound = { id: string; title: string; slug: string; summary: string; time_of_day: string; ambience: string };
type JobBase = { workspaceId: string; projectId: string; threadId?: string; userId: string };
const placeOf = (sc: SceneForSound) => [sc.slug, sc.title, sc.time_of_day].filter(Boolean).join(', ');

/** A 30-second ambience bed for a scene that loops seamlessly, from the scene's ambience (or its place and summary). */
export function makeSceneBed(sql: Sql, env: Env, sc: SceneForSound, base: JobBase): Promise<JobOutcome> {
  const place = placeOf(sc);
  const prompt = sc.ambience
    ? `Background ambience of ${place}: ${sc.ambience} Continuous, no clear words, no music.`
    : `Background ambience of ${place}. ${sc.summary} Natural room tone, distant murmur without clear words, no music.`;
  return runJob(sql, env, { ...base, sceneId: sc.id, capability: 'sfx', request: { prompt: prompt.slice(0, 450), durationMs: 30000, loop: true } });
}

/** A short spot effect for one sound cue line, set in the scene's place. */
export function makeCueEffect(sql: Sql, env: Env, cue: { id: string; text: string }, sc: SceneForSound, base: JobBase): Promise<JobOutcome> {
  return runJob(sql, env, { ...base, lineId: cue.id, capability: 'sfx',
    request: { prompt: `${cue.text}, in ${placeOf(sc)}. A single clean sound effect, no music.`.slice(0, 450), durationMs: 4000, loop: false } });
}

export async function runThread(sql: Sql, env: Env, t: ThreadCtx, userId: string): Promise<{ status: string; outcomes: JobOutcome[] }> {
  const outcomes: JobOutcome[] = [];
  const base = { workspaceId: t.workspace_id, projectId: t.project_id, threadId: t.id, userId };
  if (threadTypeComingSoon(t.type as ThreadType)) {
    // Kept for when video generation is turned on; until then the thread waits instead of running.
    await threadEvent(sql, t.id, 'message', `${VIDEO_COMING_SOON} This thread waits until it is turned on.`, {}, { kind: 'system' });
    await setState(sql, t.id, 'idle', [{ text: 'Wait for video generation', state: 'todo' }], 0, VIDEO_COMING_SOON);
    return { status: 'idle', outcomes };
  }
  await sql`UPDATE threads SET status = 'working', progress = 10 WHERE id = ${t.id}`;
  const media = await workspaceMedia(sql, t.workspace_id);
  const cap = MEDIA_FOR_TYPE[t.type];
  const why = cap ? placeholderReason(cap, media, env) : null;
  const using = cap && !why ? providerStatus(env, media).find(p => p.capability === cap)?.label : null;
  await threadEvent(sql, t.id, 'system', using ? `Run started with ${using}.` : why ? `Run started with placeholders. ${why}` : 'Run started.', {}, { kind: 'system' });

  if (t.type === 'storyboard' || t.type === 'cast_style') {
    const scene = sceneNumberFrom(`${t.title} ${t.brief}`);
    const shots = await sql<{ id: string; number: string; prompt: string; description: string; character_ids: string[] }[]>`
      SELECT sh.id, sh.number, sh.prompt, sh.description, sh.character_ids FROM current_shots sh JOIN scenes sc ON sc.id = sh.scene_id
      WHERE sh.project_id = ${t.project_id} AND sh.status = 'planned' ${scene ? sql`AND sc.number = ${scene}` : sql``}
      ORDER BY string_to_array(sh.number, '.')::int[] LIMIT 12`;
    if (!shots.length) {
      await threadEvent(sql, t.id, 'message', 'No planned shots to draw. Add shots to the storyboard or name a scene in the title.');
      await setState(sql, t.id, 'ready_for_review', [{ text: 'Find planned shots', state: 'done' }], 100);
      return { status: 'ready_for_review', outcomes };
    }
    const words = candidateWords(media.candidates);
    for (const sh of shots) {
      await threadEvent(sql, t.id, 'message', `Generating ${words} for shot ${sh.number}.`);
      outcomes.push(await drawShot(sql, env, sh, { ...base, count: media.candidates }));
    }
    const check: Check = [...shots.map(s => ({ text: `${words[0].toUpperCase()}${words.slice(1)} for ${s.number}`, state: 'done' as const })), { text: 'Hand over for picking', state: 'done' }];
    const made = outcomes.filter(o => o.status === 'succeeded').length;
    if (!made) {
      const why = outcomes.map(o => o.status === 'failed' ? o.error : o.status === 'refused' ? o.message : '').find(Boolean) || 'The image provider did not answer.';
      await setState(sql, t.id, 'failed', check.map(c => ({ ...c, state: 'doing' as const })), 0, why);
      return { status: 'failed', outcomes };
    }
    await threadEvent(sql, t.id, 'message', `Candidates are ready for ${shots.map(s => s.number).join(' and ')}. Pick one per shot.`);
    await setState(sql, t.id, 'ready_for_review', check, 100);
    return { status: 'ready_for_review', outcomes };
  }

  if (t.type === 'voice' || t.type === 'localization') {
    const missing = await missingRecitations(sql, t.project_id);
    const lines = await sql<{ id: string; text: string; scene: number; ord: number; prev: string | null; next: string | null }[]>`
      SELECT l.id, l.text, sc.number AS scene, l.ord,
             (SELECT p.text FROM lines p WHERE p.scene_id = l.scene_id AND p.ord < l.ord AND p.kind IN ('narration','dialogue') ORDER BY p.ord DESC LIMIT 1) AS prev,
             (SELECT q.text FROM lines q WHERE q.scene_id = l.scene_id AND q.ord > l.ord AND q.kind IN ('narration','dialogue') ORDER BY q.ord LIMIT 1) AS next
      FROM lines l JOIN scenes sc ON sc.id = l.scene_id
      JOIN current_scripts cs ON cs.id = sc.script_id
      WHERE cs.project_id = ${t.project_id} AND l.kind IN ('narration','dialogue') AND btrim(l.text) <> ''
        AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.line_id = l.id AND a.kind = 'audio_voice' AND a.status <> 'rejected')
      ORDER BY sc.number, l.ord LIMIT 40`;
    for (const l of lines) {
      // previous and next text keep the narrator's delivery continuous from line to line.
      outcomes.push(await runJob(sql, env, { ...base, lineId: l.id, capability: 'speech',
        request: { text: l.text, wordsPerMinute: 148, voiceId: media.narrator_voice?.id, previousText: l.prev ?? undefined, nextText: l.next ?? undefined } }));
    }
    const check: Check = [
      { text: `Voice ${lines.length} narration and dialogue line${lines.length === 1 ? '' : 's'}`, state: 'done' },
      { text: 'Check every recitation line for a recording', state: 'done' },
    ];
    if (missing.length) {
      const refs = missing.map(m => m.source_ref).join(' and ');
      await threadEvent(sql, t.id, 'flag', `Recitation is never generated. ${refs} ${missing.length === 1 ? 'has' : 'have'} no recording. Please record or upload ${missing.length === 1 ? 'it' : 'them'} in the Script view.`,
        { missing: missing.map(m => m.line_id) });
      check.push({ text: `Ask for ${refs}`, state: 'doing' });
      await setState(sql, t.id, 'waiting_on_you', check, 80, `${missing.length} recitation line${missing.length === 1 ? ' needs' : 's need'} a recording: ${refs}.`);
      return { status: 'waiting_on_you', outcomes };
    }
    await setState(sql, t.id, 'ready_for_review', check, 100);
    return { status: 'ready_for_review', outcomes };
  }

  if (t.type === 'sound') {
    const scene = sceneNumberFrom(`${t.title} ${t.brief}`);
    const scenes = await sql<{ id: string; number: number; title: string; slug: string; summary: string; time_of_day: string; ambience: string }[]>`
      SELECT sc.id, sc.number, sc.title, sc.slug, sc.summary, sc.time_of_day, sc.ambience FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
      WHERE cs.project_id = ${t.project_id} ${scene ? sql`AND sc.number = ${scene}` : sql``} ORDER BY sc.number LIMIT 12`;
    let beds = 0, effects = 0;
    for (const sc of scenes) {
      // A bed that loops under the whole scene, then the spot effects its sound cues name (cups, footsteps, a door).
      const bed = await makeSceneBed(sql, env, sc, base);
      outcomes.push(bed);
      if (bed.status === 'succeeded') beds++;
      const cues = await sql<{ id: string; text: string }[]>`
        SELECT id, text FROM lines WHERE scene_id = ${sc.id} AND kind = 'sfx_cue' AND btrim(text) <> '' ORDER BY ord LIMIT 12`;
      for (const cue of cues) {
        const o = await makeCueEffect(sql, env, cue, sc, base);
        outcomes.push(o);
        if (o.status === 'succeeded') effects++;
      }
    }
    const check: Check = [{ text: `Ambience beds for ${beds} scene${beds === 1 ? '' : 's'}`, state: 'done' }];
    if (effects) check.push({ text: `${effects} spot effect${effects === 1 ? '' : 's'} from the sound cues`, state: 'done' });
    if (!beds && !effects && outcomes.length) {
      const why = outcomes.map(o => o.status === 'failed' ? o.error : o.status === 'refused' ? o.message : '').find(Boolean) || 'The sound provider did not answer.';
      await setState(sql, t.id, 'failed', check, 0, why);
      return { status: 'failed', outcomes };
    }
    await setState(sql, t.id, 'ready_for_review', check, 100);
    return { status: 'ready_for_review', outcomes };
  }

  if (t.type === 'music') {
    const o = await runJob(sql, env, { ...base, capability: 'music', request: { prompt: t.brief || t.title, durationMs: 12000 } });
    outcomes.push(o);
    if (o.status === 'refused') {
      await setState(sql, t.id, 'waiting_on_you', [{ text: 'Check the project music setting', state: 'done' }], 0, o.message);
      return { status: 'waiting_on_you', outcomes };
    }
    await setState(sql, t.id, 'ready_for_review', [{ text: 'Score sketch', state: 'done' }], 100);
    return { status: 'ready_for_review', outcomes };
  }

  if (t.type === 'edit') {
    const r = await readiness(sql, t.project_id);
    if (!r.ready) {
      await threadEvent(sql, t.id, 'flag', `Render blocked. ${r.blockers.map(b => b.message).join(' ')}`, { blockers: r.blockers });
      await setState(sql, t.id, 'waiting_on_you', [{ text: 'Check render readiness', state: 'done' }, { text: 'Render', state: 'todo' }], 20,
        'Render blocked: recitation recordings are missing.');
      return { status: 'waiting_on_you', outcomes };
    }
    const [p] = await sql<{ source_language: string; aspect_ratio: string }[]>`SELECT source_language, aspect_ratio FROM projects WHERE id = ${t.project_id}`;
    if (env.RENDERER) {
      // The real render runs in the background; it finishes this thread when the files are ready.
      await setState(sql, t.id, 'working', [{ text: 'Check render readiness', state: 'done' }, { text: 'Render', state: 'doing' }], 40);
      await threadEvent(sql, t.id, 'message', 'Rendering the MP4, the WAV mix and the subtitles on this computer. Follow it under Renders on the project overview.');
      await startRender(sql, env, { projectId: t.project_id, language: p.source_language, userId, threadId: t.id });
      return { status: 'working', outcomes };
    }
    const [tl] = await sql<{ id: string; tracks: unknown }[]>`SELECT id, tracks FROM timelines WHERE project_id = ${t.project_id} AND language = ${p.source_language}`;
    const vertical = p.aspect_ratio === '9:16';
    const o = await runJob(sql, env, { ...base, capability: 'render', request: { timeline: tl?.tracks ?? [], language: p.source_language, width: vertical ? 1080 : 1920, height: vertical ? 1920 : 1080 } });
    outcomes.push(o);
    if (o.status === 'succeeded') {
      await sql`INSERT INTO renders (project_id, timeline_id, language, status, output_asset_id, job_id, requested_by)
                VALUES (${t.project_id}, ${tl?.id ?? null}, ${p.source_language}, 'succeeded', ${o.assetIds[0]}, ${o.jobId}, ${userId})`;
    }
    await setState(sql, t.id, 'ready_for_review', [{ text: 'Check render readiness', state: 'done' }, { text: 'Render', state: 'done' }], 100);
    return { status: 'ready_for_review', outcomes };
  }

  // script, research, revision, general, continuity, motion, animation: text work goes to the connected model.
  const llm = connectedLlm(env);
  if (!llm) {
    const o = await runJob(sql, env, { ...base, capability: 'llm', request: { prompt: `${t.title}\n\n${t.brief}` } });
    outcomes.push(o);
    await threadEvent(sql, t.id, 'message', 'No language model is connected, so this pass produced placeholder text only. Connect one in Settings, Accounts.');
    await setState(sql, t.id, 'ready_for_review', [{ text: 'Placeholder pass (no model connected)', state: 'done' }], 100);
    return { status: 'ready_for_review', outcomes };
  }
  const o = await runJob(sql, env, { ...base, capability: 'llm', request: { system: await threadSystemPrompt(sql, t), prompt: `${t.title}\n\n${t.brief}`, maxTokens: 16000 } });
  outcomes.push(o);
  if (o.status !== 'succeeded') {
    const why = o.status === 'failed' ? o.error : o.status === 'refused' ? o.message : 'The model did not finish.';
    await setState(sql, t.id, 'failed', [{ text: `Draft with ${llm.model}`, state: 'doing' }], 0, why);
    return { status: 'failed', outcomes };
  }
  await threadEvent(sql, t.id, 'message', o.text?.trim() || '(The model returned no text.)', { job_id: o.jobId, model: llm.model });
  await setState(sql, t.id, 'ready_for_review', [{ text: `Draft with ${llm.model}`, state: 'done' }, { text: 'Hand over for review', state: 'done' }], 100);
  return { status: 'ready_for_review', outcomes };
}

/** The agent's instructions, the project, its memory, its rules and the fixed recitation rule, for a text pass. */
async function threadSystemPrompt(sql: Sql, t: ThreadCtx): Promise<string> {
  const [ctx] = await sql<{ project: string; description: string; instructions: string; agent: string | null; agent_prompt: string | null; memory_access: string | null }[]>`
    SELECT p.name AS project, p.description, p.instructions, a.name AS agent, a.system_prompt AS agent_prompt, a.memory_access
    FROM threads th JOIN projects p ON p.id = th.project_id LEFT JOIN agent_definitions a ON a.id = th.agent_id
    WHERE th.id = ${t.id}`;
  const rules = await loadRules(sql, t.project_id);
  const scenes = await sql<{ number: number; title: string }[]>`
    SELECT sc.number, sc.title FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} ORDER BY sc.number LIMIT 40`;
  // Threads read the project memory unless their agent is set to no memory.
  const memory = ctx.memory_access === 'none' ? '' : await memoryForPrompt(sql, t.project_id);
  return [
    ctx.agent_prompt || `You are ${ctx.agent ?? 'an agent'} working on a story in Noor.`,
    `Project: ${ctx.project}.${ctx.description ? ` ${ctx.description}` : ''}`,
    ctx.instructions && `The creator's instructions for this project:\n${ctx.instructions.slice(0, 4000)}`,
    memory,
    scenes.length ? `Scenes in the working script: ${scenes.map(s => `${s.number}. ${s.title}`).join('; ')}.` : '',
    rules.depiction_notes.length ? `Depiction rules: ${rules.depiction_notes.join(' ')}` : '',
    `A fixed rule you never break: ${RECITATION_RULE} Never write out Quran verses for recitation, in Arabic or in translation. Refer to a verse by its reference (for example 18:10); a person records or imports the recitation.`,
    'Write the work itself, ready for the creator to review. Use plain prose; short headings are fine.',
  ].filter(Boolean).join('\n\n');
}
