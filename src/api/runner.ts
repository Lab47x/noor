// The one-pass runner: the work of a thread run, one pass per thread type, through the job layer. Text work uses
// the language model connected in Settings, Accounts; media providers are placeholders until their keys arrive.
// Each pass returns where the thread landed (a PassOutcome); the Thread lifecycle writes it. The agent runtime
// replaces these passes; the lifecycle, the job layer and the rules stay the same.
import { RECITATION_RULE } from '../shared/rules';
import type { MediaCapability, MediaSettings } from '../shared/media';
import { WORDS_PER_MINUTE, frameFor } from '../shared/timeline';
import { playingAsset } from './assets';
import type { Env, Sql } from './context';
import { outcomeMessage, runJob, stoppedByBudget, type JobOutcome } from './jobs';
import { connectedLlm, pausedLlm, providersOf } from './providers/registry';
import { loadRules, memoryForPrompt, missingRecitations, workspaceMedia } from './queries';
import { requestRender } from './render';
import { postEvent, RENDER_CHECKLIST, type Check, type PassOutcome, type RunningThread, type Work } from './threadLifecycle';

const sceneNumberFrom = (s: string) => { const m = /scene\s+(\d+)/i.exec(s); return m ? Number(m[1]) : null; };

/** Which media job each thread type makes, for the "Run started with ..." line. */
const MEDIA_FOR_TYPE: Partial<Record<string, MediaCapability>> = { storyboard: 'image', cast_style: 'image', voice: 'speech', localization: 'speech', sound: 'sfx' };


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
    request: { prompt, count: o.count, label: sh.number, aspect: look.aspect, ...frameFor(look.aspect).draw, refs: cast.refs } });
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

type PassCtx = { sql: Sql; env: Env; t: RunningThread; userId: string; base: JobBase & { threadId: string }; media: MediaSettings };
type Pass = (c: PassCtx) => Promise<PassOutcome>;

/** The first failure among job outcomes, in words, or the fallback. */
const firstFailure = (outcomes: JobOutcome[], fallback: string) => outcomes.map(outcomeMessage).find(Boolean) || fallback;

/**
 * A pass a budget stopped, at the first job that would have passed it. The thread waits for the person, and running it
 * again after they raise the budget goes on with what is left.
 */
const stopped = (o: { message: string }, checklist: Check, outcomes: JobOutcome[]): PassOutcome =>
  ({ status: 'waiting_on_you', stopped: true, reason: o.message, checklist, outcomes });

const madeOf = (outcomes: JobOutcome[]) => outcomes.filter(o => o.status === 'succeeded').length;

/** Storyboard and cast threads: keyframe candidates for the planned shots (of the scene the title names). */
const drawPass: Pass = async ({ sql, env, t, base, media }) => {
  const outcomes: JobOutcome[] = [];
  const scene = sceneNumberFrom(`${t.title} ${t.brief}`);
  const shots = await sql<{ id: string; number: string; prompt: string; description: string; character_ids: string[] }[]>`
    SELECT sh.id, sh.number, sh.prompt, sh.description, sh.character_ids FROM current_shots sh JOIN scenes sc ON sc.id = sh.scene_id
    WHERE sh.project_id = ${t.project_id} AND sh.status = 'planned' ${scene ? sql`AND sc.number = ${scene}` : sql``}
    ORDER BY string_to_array(sh.number, '.')::int[] LIMIT 12`;
  if (!shots.length) {
    await postEvent(sql, t.id, 'message', 'No planned shots to draw. Add shots to the storyboard or name a scene in the title.');
    return { status: 'ready_for_review', checklist: [{ text: 'Find planned shots', state: 'done' }], outcomes };
  }
  const words = candidateWords(media.candidates);
  for (const sh of shots) {
    await postEvent(sql, t.id, 'message', `Generating ${words} for shot ${sh.number}.`);
    const o = await drawShot(sql, env, sh, { ...base, count: media.candidates });
    outcomes.push(o);
    if (stoppedByBudget(o)) return stopped(o, [{ text: `${madeOf(outcomes)} of ${shots.length} shots drawn`, state: 'doing' }, { text: 'Hand over for picking', state: 'todo' }], outcomes);
  }
  const checklist: Check = [...shots.map(s => ({ text: `${words[0].toUpperCase()}${words.slice(1)} for ${s.number}`, state: 'done' as const })), { text: 'Hand over for picking', state: 'done' }];
  if (!outcomes.some(o => o.status === 'succeeded')) {
    return { status: 'failed', checklist: checklist.map(c => ({ ...c, state: 'doing' as const })), reason: firstFailure(outcomes, 'The image provider did not answer.'), outcomes };
  }
  await postEvent(sql, t.id, 'message', `Candidates are ready for ${shots.map(s => s.number).join(' and ')}. Pick one per shot.`);
  return { status: 'ready_for_review', checklist, outcomes };
};

/** Voice and localization threads: narration and dialogue lines with nothing playing get voiced; recitation waits for a person. */
const voicePass: Pass = async ({ sql, env, t, base, media }) => {
  const outcomes: JobOutcome[] = [];
  const missing = await missingRecitations(sql, t.project_id);
  const lines = await sql<{ id: string; text: string; prev: string | null; next: string | null }[]>`
    SELECT l.id, l.text,
           (SELECT p.text FROM lines p WHERE p.scene_id = l.scene_id AND p.ord < l.ord AND p.kind IN ('narration','dialogue') ORDER BY p.ord DESC LIMIT 1) AS prev,
           (SELECT q.text FROM lines q WHERE q.scene_id = l.scene_id AND q.ord > l.ord AND q.kind IN ('narration','dialogue') ORDER BY q.ord LIMIT 1) AS next
    FROM lines l JOIN scenes sc ON sc.id = l.scene_id
    JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} AND l.kind IN ('narration','dialogue') AND btrim(l.text) <> ''
      AND NOT EXISTS (${playingAsset(sql, { owner: 'line_id', id: sql`l.id`, kind: 'audio_voice' })})
    ORDER BY sc.number, l.ord LIMIT 40`;
  for (const l of lines) {
    // previous and next text keep the narrator's delivery continuous from line to line.
    const o = await runJob(sql, env, { ...base, lineId: l.id, capability: 'speech',
      request: { text: l.text, wordsPerMinute: WORDS_PER_MINUTE, voiceId: media.narrator_voice?.id, previousText: l.prev ?? undefined, nextText: l.next ?? undefined } });
    outcomes.push(o);
    if (stoppedByBudget(o)) return stopped(o, [{ text: `${madeOf(outcomes)} of ${lines.length} lines voiced`, state: 'doing' }], outcomes);
  }
  return {
    status: 'ready_for_review', outcomes,
    checklist: [
      { text: `Voice ${lines.length} narration and dialogue line${lines.length === 1 ? '' : 's'}`, state: 'done' },
      { text: 'Check every recitation line for a recording', state: 'done' },
    ],
    recordings: missing.map(m => ({ lineId: m.line_id, ref: m.source_ref })),
  };
};

/** The scenes and cues this thread already made sound for in a run that was cut short, so the next run keeps them. */
async function madeBefore(sql: Sql, t: RunningThread): Promise<Set<string>> {
  if (!t.resume_since) return new Set();
  const rows = await sql<{ id: string }[]>`
    SELECT coalesce(line_id, scene_id) AS id FROM assets
    WHERE kind = 'audio_sfx' AND provenance->>'thread_id' = ${t.id} AND created_at >= ${t.resume_since} AND coalesce(line_id, scene_id) IS NOT NULL`;
  return new Set(rows.map(r => r.id));
}

/** Sound threads: a looping ambience bed per scene, then a spot effect for each of its sound cues. */
const soundPass: Pass = async ({ sql, env, t, base }) => {
  const outcomes: JobOutcome[] = [];
  const scene = sceneNumberFrom(`${t.title} ${t.brief}`);
  const scenes = await sql<{ id: string; number: number; title: string; slug: string; summary: string; time_of_day: string; ambience: string }[]>`
    SELECT sc.id, sc.number, sc.title, sc.slug, sc.summary, sc.time_of_day, sc.ambience FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} ${scene ? sql`AND sc.number = ${scene}` : sql``} ORDER BY sc.number LIMIT 12`;
  const made = await madeBefore(sql, t);
  let beds = 0, effects = 0;
  const stop = (o: { message: string }) => stopped(o, [{ text: `Sound for ${scenes.length} scene${scenes.length === 1 ? '' : 's'}: ${beds} ambience bed${beds === 1 ? '' : 's'}, ${effects} effect${effects === 1 ? '' : 's'} so far`, state: 'doing' }], outcomes);
  for (const sc of scenes) {
    // A bed that loops under the whole scene, then the spot effects its sound cues name (cups, footsteps, a door).
    if (made.has(sc.id)) beds++;
    else {
      const bed = await makeSceneBed(sql, env, sc, base);
      outcomes.push(bed);
      if (bed.status === 'succeeded') beds++;
      if (stoppedByBudget(bed)) return stop(bed);
    }
    const cues = await sql<{ id: string; text: string }[]>`
      SELECT id, text FROM lines WHERE scene_id = ${sc.id} AND kind = 'sfx_cue' AND btrim(text) <> '' ORDER BY ord LIMIT 12`;
    for (const cue of cues) {
      if (made.has(cue.id)) { effects++; continue; }
      const o = await makeCueEffect(sql, env, cue, sc, base);
      outcomes.push(o);
      if (o.status === 'succeeded') effects++;
      if (stoppedByBudget(o)) return stop(o);
    }
  }
  const checklist: Check = [{ text: `Ambience beds for ${beds} scene${beds === 1 ? '' : 's'}`, state: 'done' }];
  if (effects) checklist.push({ text: `${effects} spot effect${effects === 1 ? '' : 's'} from the sound cues`, state: 'done' });
  if (!beds && !effects && outcomes.length) return { status: 'failed', checklist, reason: firstFailure(outcomes, 'The sound provider did not answer.'), outcomes };
  return { status: 'ready_for_review', checklist, outcomes };
};

/** Music threads: a score sketch, where the project's music setting allows generated music. */
const musicPass: Pass = async ({ sql, env, t, base }) => {
  const o = await runJob(sql, env, { ...base, capability: 'music', request: { prompt: t.brief || t.title, durationMs: 12000 } });
  if (stoppedByBudget(o)) return stopped(o, [{ text: 'Score sketch', state: 'todo' }], [o]);
  if (o.status === 'refused') return { status: 'waiting_on_you', checklist: [{ text: 'Check the project music setting', state: 'done' }], progress: 0, reason: o.message, outcomes: [o] };
  return { status: 'ready_for_review', checklist: [{ text: 'Score sketch', state: 'done' }], outcomes: [o] };
};

/** Edit threads: request the render. It runs in the background and finishes the thread when the files are ready. */
const editPass: Pass = async ({ sql, env, t, userId }) => {
  const [p] = await sql<{ source_language: string }[]>`SELECT source_language FROM projects WHERE id = ${t.project_id}`;
  const r = await requestRender(sql, env, { projectId: t.project_id, language: p.source_language, userId, threadId: t.id });
  if (r.status === 'blocked') {
    await postEvent(sql, t.id, 'flag', `Render blocked. ${r.blockers.map(b => b.message).join(' ')}`, { blockers: r.blockers });
    return { status: 'waiting_on_you', checklist: RENDER_CHECKLIST('todo'), reason: r.message, outcomes: [] };
  }
  await postEvent(sql, t.id, 'message', 'Rendering the MP4, the WAV mix and the subtitles on this computer. Follow it under Renders on the project overview.');
  return { status: 'working', checklist: RENDER_CHECKLIST('doing'), outcomes: [] };
};

/** Script, research, revision, general and continuity threads: text work goes to the connected model. */
const textPass: Pass = async ({ sql, env, t, base }) => {
  const llm = await connectedLlm(env);
  if (!llm) {
    const paused = await pausedLlm(env);
    if (paused) {
      await postEvent(sql, t.id, 'flag', paused, { code: 'plan_paused' });
      return stopped({ message: paused }, [{ text: 'Draft', state: 'todo' }], []);
    }
    const o = await runJob(sql, env, { ...base, capability: 'llm', request: { prompt: `${t.title}\n\n${t.brief}` } });
    await postEvent(sql, t.id, 'message', 'No language model is connected, so this pass produced placeholder text only. Connect one in Settings, Accounts.');
    return { status: 'ready_for_review', checklist: [{ text: 'Placeholder pass (no model connected)', state: 'done' }], outcomes: [o] };
  }
  const o = await runJob(sql, env, { ...base, capability: 'llm', request: { system: await threadSystemPrompt(sql, t), prompt: `${t.title}\n\n${t.brief}`, maxTokens: 16000 } });
  if (stoppedByBudget(o)) return stopped(o, [{ text: `Draft with ${llm.model}`, state: 'todo' }], [o]);
  if (o.status !== 'succeeded') return { status: 'failed', checklist: [{ text: `Draft with ${llm.model}`, state: 'doing' }], reason: outcomeMessage(o) || 'The model did not finish.', outcomes: [o] };
  await postEvent(sql, t.id, 'message', o.text?.trim() || '(The model returned no text.)', { job_id: o.jobId, model: llm.model });
  return { status: 'ready_for_review', checklist: [{ text: `Draft with ${llm.model}`, state: 'done' }, { text: 'Hand over for review', state: 'done' }], outcomes: [o] };
};

const PASS_FOR_TYPE: Partial<Record<string, Pass>> = {
  storyboard: drawPass, cast_style: drawPass, voice: voicePass, localization: voicePass, sound: soundPass, music: musicPass, edit: editPass,
};

/**
 * The one-pass runner: one pass of a thread's work through the job layer, so the whole loop
 * (thread → jobs → policy → provider → assets → review) runs end to end. It is the work the Thread lifecycle runs
 * (threadLifecycle.ts runThread); the agent runtime replaces it behind the same seam.
 */
export const runPasses = (sql: Sql, env: Env, userId: string): Work => async t => {
  const media = await workspaceMedia(sql, t.workspace_id);
  const cap = MEDIA_FOR_TYPE[t.type];
  // The source waits for stored keys, so the first run after launch says what it will really use.
  const pick = cap ? await providersOf(env).pick(cap, media) : null;
  const start = !pick ? 'Run started.' : pick.placeholder ? `Run started with placeholders. ${pick.placeholder}` : `Run started with ${pick.label}.`;
  await postEvent(sql, t.id, 'system', start, {}, { kind: 'system' });
  const pass = PASS_FOR_TYPE[t.type] ?? textPass;
  return pass({ sql, env, t, userId, media, base: { workspaceId: t.workspace_id, projectId: t.project_id, threadId: t.id, userId } });
};

/** The agent's instructions, the project, its memory, its rules and the fixed recitation rule, for a text pass. */
async function threadSystemPrompt(sql: Sql, t: RunningThread): Promise<string> {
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
