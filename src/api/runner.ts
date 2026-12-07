// Thread runner: does one pass of a thread's work through the job layer, so the whole loop
// (thread → jobs → policy → provider → assets → review) runs end to end. Text work uses the language model
// connected in Settings, Accounts; media providers are stubs until their keys arrive.
// The agent runtime replaces this one-pass runner; the job layer and rules stay the same.
import { threadTypeComingSoon, VIDEO_COMING_SOON, type ThreadType } from '../shared/domain';
import { RECITATION_RULE } from '../shared/rules';
import type { Env, Sql } from './context';
import { loadRules, runJob, threadEvent, type JobOutcome } from './jobs';
import { connectedLlm } from './providers/registry';
import { missingRecitations, readiness } from './queries';

interface ThreadCtx { id: string; type: string; project_id: string; workspace_id: string; status: string; title: string; brief: string }

type Check = { text: string; state: 'done' | 'doing' | 'todo' }[];

async function setState(sql: Sql, id: string, status: string, checklist: Check, progress: number, wait = '') {
  await sql`UPDATE threads SET status = ${status}, checklist = ${sql.json(checklist as never)}, progress = ${progress}, wait_reason = ${wait}
            WHERE id = ${id}`;
}

const sceneNumberFrom = (s: string) => { const m = /scene\s+(\d+)/i.exec(s); return m ? Number(m[1]) : null; };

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
  await threadEvent(sql, t.id, 'system', 'Run started (stub providers).', {}, { kind: 'system' });

  if (t.type === 'storyboard' || t.type === 'cast_style') {
    const scene = sceneNumberFrom(`${t.title} ${t.brief}`);
    const shots = await sql<{ id: string; number: string; prompt: string; description: string }[]>`
      SELECT sh.id, sh.number, sh.prompt, sh.description FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id
      WHERE sh.project_id = ${t.project_id} AND sh.status = 'planned' ${scene ? sql`AND sc.number = ${scene}` : sql``}
      ORDER BY sc.number, sh.number LIMIT 2`;
    if (!shots.length) {
      await threadEvent(sql, t.id, 'message', 'No planned shots to draw. Add shots to the storyboard or name a scene in the title.');
      await setState(sql, t.id, 'ready_for_review', [{ text: 'Find planned shots', state: 'done' }], 100);
      return { status: 'ready_for_review', outcomes };
    }
    for (const sh of shots) {
      await threadEvent(sql, t.id, 'message', `Generating four candidates for shot ${sh.number}.`);
      const o = await runJob(sql, env, { ...base, shotId: sh.id, capability: 'image', request: { prompt: sh.prompt || sh.description, count: 4, label: sh.number } });
      outcomes.push(o);
      if (o.status === 'succeeded') await sql`UPDATE shots SET status = 'keyframe' WHERE id = ${sh.id}`;
    }
    const check: Check = [...shots.map(s => ({ text: `Four candidates for ${s.number}`, state: 'done' as const })), { text: 'Hand over for picking', state: 'done' }];
    await threadEvent(sql, t.id, 'message', `Candidates are ready for ${shots.map(s => s.number).join(' and ')}. Pick one per shot.`);
    await setState(sql, t.id, 'ready_for_review', check, 100);
    return { status: 'ready_for_review', outcomes };
  }

  if (t.type === 'voice' || t.type === 'localization') {
    const missing = await missingRecitations(sql, t.project_id);
    const lines = await sql<{ id: string; text: string; scene: number; ord: number }[]>`
      SELECT l.id, l.text, sc.number AS scene, l.ord FROM lines l JOIN scenes sc ON sc.id = l.scene_id
      JOIN current_scripts cs ON cs.id = sc.script_id
      WHERE cs.project_id = ${t.project_id} AND l.kind IN ('narration','dialogue') AND btrim(l.text) <> ''
        AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.line_id = l.id AND a.kind = 'audio_voice' AND a.status <> 'rejected')
      ORDER BY sc.number, l.ord LIMIT 6`;
    for (const l of lines) {
      outcomes.push(await runJob(sql, env, { ...base, lineId: l.id, capability: 'speech', request: { text: l.text, wordsPerMinute: 148 } }));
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
    const scenes = await sql<{ number: number; title: string; time_of_day: string; target_duration_s: number | null }[]>`
      SELECT sc.number, sc.title, sc.time_of_day, sc.target_duration_s FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
      WHERE cs.project_id = ${t.project_id} ORDER BY sc.number LIMIT 3`;
    for (const sc of scenes) {
      outcomes.push(await runJob(sql, env, { ...base, capability: 'sfx', request: { prompt: `Ambience for scene ${sc.number}, ${sc.title}, ${sc.time_of_day}`, durationMs: 8000 } }));
    }
    await setState(sql, t.id, 'ready_for_review', [{ text: `Ambience beds for ${scenes.length} scenes`, state: 'done' }], 100);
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

/** The agent's instructions, the project, its rules and the fixed recitation rule, for a text pass. */
async function threadSystemPrompt(sql: Sql, t: ThreadCtx): Promise<string> {
  const [ctx] = await sql<{ project: string; description: string; instructions: string; agent: string | null; agent_prompt: string | null }[]>`
    SELECT p.name AS project, p.description, p.instructions, a.name AS agent, a.system_prompt AS agent_prompt
    FROM threads th JOIN projects p ON p.id = th.project_id LEFT JOIN agent_definitions a ON a.id = th.agent_id
    WHERE th.id = ${t.id}`;
  const rules = await loadRules(sql, t.project_id);
  const scenes = await sql<{ number: number; title: string }[]>`
    SELECT sc.number, sc.title FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${t.project_id} ORDER BY sc.number LIMIT 40`;
  return [
    ctx.agent_prompt || `You are ${ctx.agent ?? 'an agent'} working on a story in Noor.`,
    `Project: ${ctx.project}.${ctx.description ? ` ${ctx.description}` : ''}`,
    ctx.instructions && `The creator's instructions for this project:\n${ctx.instructions.slice(0, 4000)}`,
    scenes.length ? `Scenes in the working script: ${scenes.map(s => `${s.number}. ${s.title}`).join('; ')}.` : '',
    rules.depiction_notes.length ? `Depiction rules: ${rules.depiction_notes.join(' ')}` : '',
    `A fixed rule you never break: ${RECITATION_RULE} Never write out Quran verses for recitation, in Arabic or in translation. Refer to a verse by its reference (for example 18:10); a person records or imports the recitation.`,
    'Write the work itself, ready for the creator to review. Use plain prose; short headings are fine.',
  ].filter(Boolean).join('\n\n');
}
