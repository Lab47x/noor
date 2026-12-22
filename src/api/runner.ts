// The one-pass runner: the work of a thread run, one pass per thread type, through the job layer. Text work uses
// the language model connected in Settings, Accounts; media providers are placeholders until their keys arrive.
// Each pass returns where the thread landed (a PassOutcome); the Thread lifecycle writes it. The agent runtime
// replaces these passes; the lifecycle, the job layer and the rules stay the same.
import { SPOKEN_KINDS } from '../shared/domain';
import { rulesForPrompt } from '../shared/rules';
import type { MediaCapability, MediaSettings } from '../shared/media';
import { WORDS_PER_MINUTE, frameFor } from '../shared/timeline';
import { playingAsset } from './assets';
import type { Env, Sql } from './context';
import { outcomeMessage, runJob, type JobOutcome } from './jobs';
import { connectedLlm, providersOf } from './providers/registry';
import { loadRules, memoryForPrompt, missingRecitations, pinnedDirections, workspaceMedia } from './queries';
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

/** A shot's cast: each one's depiction and own depiction rules in words, and their picked reference images (up to 4) to keep faces and wardrobe consistent. */
async function shotCast(sql: Sql, ids: string[]): Promise<{ rules: string[]; refs: string[] }> {
  if (!ids?.length) return { rules: [], refs: [] };
  const cast = await sql<{ id: string; name: string; depiction: string; depiction_rules: string[]; visual_description: string }[]>`
    SELECT id, name, depiction, depiction_rules, visual_description FROM characters WHERE id = ANY (${ids}::uuid[])`;
  const rules = cast.flatMap(c => [
    DEPICTION_PROMPT[c.depiction] ? `${c.name} ${DEPICTION_PROMPT[c.depiction]}.` : c.visual_description ? `${c.name}: ${c.visual_description}` : '',
    c.depiction_rules.length ? `Rules for ${c.name}: ${c.depiction_rules.join(' ')}` : '',
  ]).filter(Boolean);
  const refs = await sql<{ id: string }[]>`
    SELECT a.id FROM assets a JOIN characters c ON c.id = a.character_id
    WHERE a.character_id = ANY (${ids}::uuid[]) AND a.kind = 'image' AND a.status = 'selected' AND c.depiction IN ('full', 'no_face', 'silhouette')
    ORDER BY a.created_at DESC LIMIT 4`;
  return { rules, refs: refs.map(r => r.id) };
}

const candidateWords = (n: number) => n === 1 ? 'one candidate' : `${['', 'one', 'two', 'three', 'four'][n] ?? n} candidates`;

/** Draws keyframe candidates for one shot: its prompt with the project's style, its written rules, its cast's depiction rules and references. */
export async function drawShot(sql: Sql, env: Env, sh: { id: string; number: string; prompt: string; description: string; character_ids: string[] },
  o: { workspaceId: string; projectId: string; threadId?: string; userId: string; count: number; direction?: string }): Promise<JobOutcome> {
  const look = await projectLook(sql, o.projectId);
  const cast = await shotCast(sql, sh.character_ids);
  const { custom } = await loadRules(sql, o.projectId);
  const written = custom.length ? `Follow the creator's rules wherever they apply to this picture:\n${custom.map(r => `- ${r}`).join('\n')}` : '';
  const pinned = await pinnedDirections(sql, o.projectId);
  const prompt = [sh.prompt || sh.description, o.direction, pinned, look.style, ...cast.rules, written].filter(Boolean).join('\n');
  const out = await runJob(sql, env, { workspaceId: o.workspaceId, projectId: o.projectId, threadId: o.threadId, userId: o.userId, shotId: sh.id, capability: 'image',
    request: { prompt, count: o.count, label: sh.number, aspect: look.aspect, ...frameFor(look.aspect).draw, refs: cast.refs } });
  if (out.status === 'succeeded') await sql`UPDATE shots SET status = 'keyframe' WHERE id = ${sh.id} AND status IN ('planned', 'keyframe')`;
  return out;
}

type SceneForSound = { id: string; title: string; slug: string; summary: string; time_of_day: string; ambience: string };
type JobBase = { workspaceId: string; projectId: string; threadId?: string; userId: string };
const placeOf = (sc: SceneForSound) => [sc.slug, sc.title, sc.time_of_day].filter(Boolean).join(', ');

/** A 30-second ambience bed for a scene that loops seamlessly, from the scene's ambience (or its place and summary). */
export function makeSceneBed(sql: Sql, env: Env, sc: SceneForSound, base: JobBase, direction?: string): Promise<JobOutcome> {
  const place = placeOf(sc);
  const prompt = sc.ambience
    ? `Background ambience of ${place}: ${sc.ambience} Continuous, no clear words, no music.`
    : `Background ambience of ${place}. ${sc.summary} Natural room tone, distant murmur without clear words, no music.`;
  return runJob(sql, env, { ...base, sceneId: sc.id, capability: 'sfx',
    request: { prompt: [prompt.slice(0, 450), direction].filter(Boolean).join('\n'), durationMs: 30000, loop: true } });
}

/** A short spot effect for one sound cue line, set in the scene's place. */
export function makeCueEffect(sql: Sql, env: Env, cue: { id: string; text: string }, sc: SceneForSound, base: JobBase, direction?: string): Promise<JobOutcome> {
  const prompt = `${cue.text}, in ${placeOf(sc)}. A single clean sound effect, no music.`.slice(0, 450);
  return runJob(sql, env, { ...base, lineId: cue.id, capability: 'sfx',
    request: { prompt: [prompt, direction].filter(Boolean).join('\n'), durationMs: 4000, loop: false } });
}

type PassCtx = { sql: Sql; env: Env; t: RunningThread; userId: string; base: JobBase & { threadId: string }; media: MediaSettings };
type Pass = (c: PassCtx) => Promise<PassOutcome>;

/** The first failure among job outcomes, in words, or the fallback. */
const firstFailure = (outcomes: JobOutcome[], fallback: string) => outcomes.map(outcomeMessage).find(Boolean) || fallback;

// A follow-up can arrive while a provider is working. Check again between
// jobs so the remaining shots, cues or lines do not spend against an old brief.
async function stopped(sql: Sql, t: RunningThread) {
  const [current] = await sql`SELECT 1 FROM threads WHERE id = ${t.id} AND status = 'working'`;
  return !current;
}

/** Storyboard and cast threads: keyframe candidates for the planned shots (of the scene the title names). */
const drawPass: Pass = async ({ sql, env, t, base, media }) => {
  const outcomes: JobOutcome[] = [];
  const scene = sceneNumberFrom(`${t.title} ${t.originalBrief}`);
  const originalShot = /\bshot\s+(\d+\.\d+)/i.exec(`${t.title} ${t.originalBrief}`)?.[1];
  // A revision may narrow the assignment, never expand it to a new set of
  // planned shots. Earlier results target exact shot IDs. Reimported shots
  // with the same display number do not inherit permission to regenerate.
  const requested = [...t.brief.slice(t.originalBrief.length).matchAll(/\b(?:only|revise|redraw|redo) shot (\d+\.\d+)\b/gi)].at(-1)?.[1];
  const previous = t.revision > 1 ? await sql<{ shot_id: string; revision: number }[]>`
    SELECT j.shot_id, max(p.revision) AS revision FROM thread_passes p JOIN jobs j ON j.id = ANY (p.job_ids)
    WHERE p.thread_id = ${t.id} AND j.capability = 'image' AND j.status = 'succeeded' GROUP BY j.shot_id` : [];
  const pause = async (reason: string): Promise<PassOutcome> => {
    await postEvent(sql, t.id, 'flag', reason, { pass_id: t.passId }, { kind: 'system' });
    return { status: 'idle', checklist: [], reason, outcomes: [] };
  };
  if (previous.some(p => p.revision === t.revision))
    return pause('This revision already has candidates. Review them in Storyboard or send a new change.');
  if (previous.length > 1 && !originalShot && !requested)
    return pause('Several shots have candidates. Name one to change, for example “Revise shot 1.2”, to keep the other takes.');
  const shots = await sql<{ id: string; number: string; prompt: string; description: string; character_ids: string[] }[]>`
    SELECT sh.id, sh.number, sh.prompt, sh.description, sh.character_ids FROM current_shots sh JOIN scenes sc ON sc.id = sh.scene_id
    WHERE sh.project_id = ${t.project_id} ${scene ? sql`AND sc.number = ${scene}` : sql``}
      ${originalShot ? sql`AND sh.number = ${originalShot}` : sql``}
      ${requested ? sql`AND sh.number = ${requested}` : sql``}
      ${previous.length ? sql`AND sh.id = ANY (${previous.map(p => p.shot_id)}::uuid[]) AND sh.status IN ('planned','keyframe')
        AND sh.keyframe_asset_id IS NULL` : sql`AND sh.status = 'planned'`}
    ORDER BY string_to_array(sh.number, '.')::int[] LIMIT 12`;
  if (!shots.length) {
    if (previous.length || requested) return pause('No matching unpicked shot remains in this assignment. Review the shot in Storyboard before requesting a new take.');
    await postEvent(sql, t.id, 'message', 'No planned shots to draw. Add shots to the storyboard or name a scene in the title.');
    return { status: 'ready_for_review', checklist: [{ text: 'Find planned shots', state: 'done' }], outcomes };
  }
  const words = candidateWords(media.candidates);
  for (const sh of shots) {
    if (await stopped(sql, t)) return { status: 'idle', outcomes, checklist: [] };
    await postEvent(sql, t.id, 'message', `Generating ${words} for shot ${sh.number}.`);
    outcomes.push(await drawShot(sql, env, sh, { ...base, count: media.candidates, direction: t.brief }));
  }
  const checklist: Check = [...shots.map(s => ({ text: `${words[0].toUpperCase()}${words.slice(1)} for ${s.number}`, state: 'done' as const })), { text: 'Hand over for picking', state: 'done' }];
  if (!outcomes.some(o => o.status === 'succeeded')) {
    return { status: 'failed', checklist: checklist.map(c => ({ ...c, state: 'doing' as const })), reason: firstFailure(outcomes, 'The image provider did not answer.'), outcomes };
  }
  await postEvent(sql, t.id, 'message', `Candidates are ready for ${shots.map(s => s.number).join(' and ')}. Pick one per shot.`);
  return { status: 'ready_for_review', checklist, outcomes };
};

/**
 * Voice and localization threads: spoken lines with nothing playing get voiced. Where the project takes recordings only
 * for recitation, those lines wait for a person instead.
 */
const voicePass: Pass = async ({ sql, env, t, base, media }) => {
  const outcomes: JobOutcome[] = [];
  const scene = sceneNumberFrom(`${t.title} ${t.originalBrief}`);
  const recorded = (await loadRules(sql, t.project_id)).recitation === 'recorded';
  const kinds = SPOKEN_KINDS.filter(k => !recorded || k !== 'recitation');
  const missing = await missingRecitations(sql, t.project_id);
  const lines = await sql<{ id: string; text: string; prev: string | null; next: string | null }[]>`
    SELECT l.id, l.text,
           (SELECT p.text FROM lines p WHERE p.scene_id = l.scene_id AND p.ord < l.ord AND p.kind = ANY (${kinds}) ORDER BY p.ord DESC LIMIT 1) AS prev,
           (SELECT q.text FROM lines q WHERE q.scene_id = l.scene_id AND q.ord > l.ord AND q.kind = ANY (${kinds}) ORDER BY q.ord LIMIT 1) AS next
    FROM lines l JOIN scenes sc ON sc.id = l.scene_id
    JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} AND l.kind = ANY (${kinds}) AND btrim(l.text) <> ''
      ${scene ? sql`AND sc.number = ${scene}` : sql``}
      AND NOT EXISTS (${playingAsset(sql, { owner: 'line_id', id: sql`l.id`, kind: sql`CASE l.kind WHEN 'recitation' THEN 'audio_recitation' ELSE 'audio_voice' END` })})
    ORDER BY sc.number, l.ord LIMIT 40`;
  for (const l of lines) {
    if (await stopped(sql, t)) return { status: 'idle', outcomes, checklist: [] };
    // previous and next text keep the narrator's delivery continuous from line to line.
    outcomes.push(await runJob(sql, env, { ...base, lineId: l.id, capability: 'speech',
      request: { text: l.text, wordsPerMinute: WORDS_PER_MINUTE, voiceId: media.narrator_voice?.id, previousText: l.prev ?? undefined, nextText: l.next ?? undefined } }));
  }
  const voiced: Check = [{ text: `Voice ${lines.length} ${recorded ? 'narration and dialogue' : 'spoken'} line${lines.length === 1 ? '' : 's'}`, state: 'done' }];
  if (recorded) {
    return {
      status: 'ready_for_review', outcomes, checklist: [...voiced, { text: 'Check every recitation line for a recording', state: 'done' }],
      recordings: missing.map(m => ({ lineId: m.line_id, ref: m.source_ref })),
    };
  }
  // A recitation line that has only a reference gives the voice nothing to read.
  const wordless = missing.filter(m => !lines.some(l => l.id === m.line_id));
  if (wordless.length) {
    const n = wordless.length;
    await postEvent(sql, t.id, 'message', `${wordless.map(m => m.source_ref).join(' and ')} ${n === 1 ? 'has' : 'have'} no words to voice. Add the text in the Script view, or record or upload ${n === 1 ? 'it' : 'them'} there.`);
  }
  return { status: 'ready_for_review', outcomes, checklist: voiced };
};

/** Sound threads: a looping ambience bed per scene, then a spot effect for each of its sound cues. */
const soundPass: Pass = async ({ sql, env, t, base }) => {
  const outcomes: JobOutcome[] = [];
  const scene = sceneNumberFrom(`${t.title} ${t.originalBrief}`);
  const scenes = await sql<{ id: string; number: number; title: string; slug: string; summary: string; time_of_day: string; ambience: string }[]>`
    SELECT sc.id, sc.number, sc.title, sc.slug, sc.summary, sc.time_of_day, sc.ambience FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} ${scene ? sql`AND sc.number = ${scene}` : sql``} ORDER BY sc.number LIMIT 12`;
  let beds = 0, effects = 0;
  for (const sc of scenes) {
    // A bed that loops under the whole scene, then the spot effects its sound cues name (cups, footsteps, a door).
    if (await stopped(sql, t)) return { status: 'idle', outcomes, checklist: [] };
    const bed = await makeSceneBed(sql, env, sc, base, t.brief);
    outcomes.push(bed);
    if (bed.status === 'succeeded') beds++;
    const cues = await sql<{ id: string; text: string }[]>`
      SELECT id, text FROM lines WHERE scene_id = ${sc.id} AND kind = 'sfx_cue' AND btrim(text) <> '' ORDER BY ord LIMIT 12`;
    for (const cue of cues) {
      if (await stopped(sql, t)) return { status: 'idle', outcomes, checklist: [] };
      const o = await makeCueEffect(sql, env, cue, sc, base, t.brief);
      outcomes.push(o);
      if (o.status === 'succeeded') effects++;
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
  if (o.status === 'refused') return { status: 'waiting_on_you', checklist: [{ text: 'Check the project music setting', state: 'done' }], progress: 0, reason: o.message, outcomes: [o] };
  return { status: 'ready_for_review', checklist: [{ text: 'Score sketch', state: 'done' }], outcomes: [o] };
};

/** Edit threads: request the render. It runs in the background and finishes the thread when the files are ready. */
const editPass: Pass = async ({ sql, env, t, userId }) => {
  const [p] = await sql<{ source_language: string }[]>`SELECT source_language FROM projects WHERE id = ${t.project_id}`;
  const r = await requestRender(sql, env, { projectId: t.project_id, language: p.source_language, userId, threadId: t.id, passId: t.passId });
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
  // Give the specialist the last actual draft when the creator asks for a
  // revision. Never treat every event, a superseded result or a stub as input.
  const [draft] = t.revision > 1 ? await sql`
    SELECT e.body FROM thread_passes p JOIN thread_events e ON e.thread_id = p.thread_id
    WHERE p.thread_id = ${t.id} AND p.status = 'ready_for_review' AND p.revision < ${t.revision}
      AND e.kind = 'message' AND e.author_kind = 'agent' AND e.data->>'job_id' = ANY (p.job_ids::text[])
    ORDER BY p.started_at DESC, e.id DESC LIMIT 1` : [];
  const prompt = [t.title, draft && 'Previous draft to revise:\n' + draft.body, t.brief].filter(Boolean).join('\n\n');
  if (!llm) {
    const o = await runJob(sql, env, { ...base, capability: 'llm', request: { prompt } });
    await postEvent(sql, t.id, 'message', 'No language model is connected, so this pass produced placeholder text only. Connect one in Settings, Accounts.');
    return { status: 'ready_for_review', checklist: [{ text: 'Placeholder pass (no model connected)', state: 'done' }], outcomes: [o] };
  }
  const o = await runJob(sql, env, { ...base, capability: 'llm', request: { system: await threadSystemPrompt(sql, t), prompt, maxTokens: 16000 } });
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
  // These tools execute a literal script or cut. Free-form directions must
  // never be synthesised as speech or silently bypassed during export.
  if (t.revision > 1 && ['voice', 'localization', 'edit'].includes(t.type)) {
    const [seen] = await sql`SELECT id FROM thread_passes WHERE thread_id = ${t.id} AND revision = ${t.revision} AND status = 'idle' LIMIT 1`;
    if (!seen) {
      const reason = t.type === 'edit'
        ? 'Rendering uses the saved cut. Apply your changes in the editor, then run again to render that cut.'
        : 'Speech uses the saved lines and narrator. Review your changes in Script and Media providers, then run again to voice missing lines.';
      await postEvent(sql, t.id, 'flag', reason, { pass_id: t.passId }, { kind: 'system' });
      return { status: 'idle', reason, checklist: [], outcomes: [] };
    }
  }
  const media = await workspaceMedia(sql, t.workspace_id);
  const cap = MEDIA_FOR_TYPE[t.type];
  // The source waits for stored keys, so the first run after launch says what it will really use.
  const pick = cap ? await providersOf(env).pick(cap, media) : null;
  const start = !pick ? 'Run started.' : pick.placeholder ? `Run started with placeholders. ${pick.placeholder}` : `Run started with ${pick.label}.`;
  await postEvent(sql, t.id, 'system', start, { pass_id: t.passId, revision: t.revision }, { kind: 'system' });
  const pass = PASS_FOR_TYPE[t.type] ?? textPass;
  return pass({ sql, env, t, userId, media, base: { workspaceId: t.workspace_id, projectId: t.project_id, threadId: t.id, userId } });
};

/** The agent's instructions, the project, its memory and its rules, for a text pass. */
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
    rulesForPrompt(rules),
    'Write the work itself, ready for the creator to review. Use plain prose; short headings are fine.',
  ].filter(Boolean).join('\n\n');
}
