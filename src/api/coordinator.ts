// The project coordinator. Recitation asks, recording checks and status questions are answered from the
// database, always. Everything else goes to the connected language model (Settings, Accounts), which
// answers and picks threads to start; without one, or if its answer can't be read, asks are routed to
// thread types by keyword (offline mode). Either way the project rules decide what may start.
import { z } from 'zod';
import { AGENT_FOR_TYPE, THREAD_TYPES, VIDEO_COMING_SOON, VIDEO_ENABLED, threadTypeComingSoon, type ThreadType } from '../shared/domain';
import { asksForRecitation, MUSIC_LABEL, RECITATION_RULE, type RuleSet } from '../shared/rules';
import type { Sql } from './context';
import { loadRules, recordLlmCall } from './jobs';
import type { Provider } from './providers/types';
import { memoryForPrompt, missingRecitations } from './queries';

const KEYWORDS: [ThreadType, RegExp][] = [
  ['research', /\b(sources?|verse map|fact[- ]?check|check (the )?(script|narration|lines)|citations?)\b/i],
  ['localization', /\b(translat\w*|subtitles?|dubs?|dubbing|locali[sz]\w*|captions?)\b/i],
  ['music', /\b(music|score|soundtrack|melody|nasheed|theme tune)\b/i],
  ['sound', /\b(sound ?scape|ambien\w*|sfx|sound effects?|foley|footsteps|wind|storm sound)\b/i],
  ['voice', /\b(voice|voices|narrator take|record(ing)? (the )?narration|read (it|the lines) aloud|tts)\b/i],
  // Animation before storyboard: "animate shot 2" asks for motion, not a new keyframe.
  ['animation', /\b(animat\w*|motion|camera move|image[- ]to[- ]video|clip)\b/i],
  ['storyboard', /\b(keyframes?|storyboard|frames?|shots?|images?|illustrat\w*|stills?)\b/i],
  ['cast_style', /\b(characters?|cast(ing)?|character sheets?|style frames?|look ?dev|wardrobe)\b/i],
  ['edit', /\b(rough cut|edit|render|assemble|export|final cut|animatic)\b/i],
  ['script', /\b(script|narration|outline|scenes?|dialogue|rewrite|draft|treatment|beat sheet)\b/i],
];

const STATUS_ASK = /\b(what needs me|needs me|what('s| is) (waiting|blocked|next)|status|where are we|progress)\b/i;
const RECORDING_ASK = /\b(recordings?|recitation lines?)\b.*\b(need|missing|which|left)\b|\b(which|what)\b.*\brecitation\b/i;

export interface CoordinatorReply { body: string; refs: string[]; created: { id: string; ref: string }[]; mode: 'model' | 'offline' }

function clauses(text: string): string[] {
  return text.split(/(?:[.;\n]+|,\s*(?:and\s+)?|\s+and\s+(?=[a-z]))/i).map(s => s.trim()).filter(s => s.length > 2);
}

function titleFrom(clause: string): string {
  let t = clause.replace(/^(please|can you|could you|let'?s|i want|we need|start|make|do|get)\s+/i, '').trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.length > 80 ? t.slice(0, 77).trimEnd() + '…' : t;
}

export async function reply(sql: Sql, projectId: string, userId: string, text: string, llm?: Provider<'llm'> | null): Promise<CoordinatorReply> {
  const [project] = await sql<{ key: string; name: string }[]>`SELECT key, name FROM projects WHERE id = ${projectId}`;
  const rules = await loadRules(sql, projectId);

  if (asksForRecitation(text)) {
    const missing = await missingRecitations(sql, projectId);
    const list = missing.length ? ` Lines still waiting for a recording: ${missing.map(m => m.source_ref).join(', ')}.` : '';
    return { body: `I can't do that. ${RECITATION_RULE} You can record a line in the Script view or upload a file.${list}`, refs: [], created: [], mode: 'offline' };
  }

  if (RECORDING_ASK.test(text)) {
    const missing = await missingRecitations(sql, projectId);
    return missing.length
      ? { body: `${missing.length} recitation line${missing.length === 1 ? '' : 's'} need${missing.length === 1 ? 's' : ''} a recording: ${missing.map(m => `scene ${m.scene_number} (${m.source_ref})`).join(', ')}. Record them in the Script view or upload a file. The render waits for them.`, refs: [], created: [], mode: 'offline' }
      : { body: 'Every recitation line in the working script has a recording.', refs: [], created: [], mode: 'offline' };
  }

  if (STATUS_ASK.test(text)) {
    const rows = await sql<{ ref: string; title: string; status: string; wait_reason: string; pending: number }[]>`
      SELECT ${project.key}::text || '-' || t.number AS ref, t.title, t.status, t.wait_reason,
             (SELECT count(*)::int FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending') AS pending
      FROM threads t WHERE t.project_id = ${projectId}
        AND (t.status IN ('waiting_on_you','ready_for_review','failed')
             OR EXISTS (SELECT 1 FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending'))
      ORDER BY t.updated_at DESC`;
    if (!rows.length) return { body: 'Nothing needs you right now. Working threads will report here when they finish.', refs: [], created: [], mode: 'offline' };
    const lines = rows.map(r => `${r.ref}: ${r.pending ? `${r.pending} decision${r.pending === 1 ? '' : 's'}` : r.status === 'ready_for_review' ? 'ready for review' : r.wait_reason || r.status.replace(/_/g, ' ')}`);
    return { body: `${rows.length} thread${rows.length === 1 ? '' : 's'} need${rows.length === 1 ? 's' : ''} you. ${lines.join('. ')}.`, refs: rows.map(r => r.ref), created: [], mode: 'offline' };
  }

  let modelNote = '';
  if (llm) {
    const answer = await askModel(sql, llm, projectId, userId, text, rules);
    if (answer.ok) {
      const started = await startThreads(sql, projectId, userId, text, rules, project.key, answer.start.map(s => ({ type: s.type, title: s.title, clause: s.title })));
      const extra = [started.passed, ...started.notes].filter(Boolean).join(' ');
      return { body: [answer.reply, extra].filter(Boolean).join('\n\n'), refs: started.refs, created: started.created, mode: 'model' };
    }
    modelNote = ` (${answer.error})`;
  }

  // Offline mode: route each clause of the ask to a thread type.
  const picks: { type: ThreadType; title: string; clause: string }[] = [];
  for (const clause of clauses(text)) {
    const hit = KEYWORDS.find(([, re]) => re.test(clause));
    if (hit && !picks.some(p => p.type === hit[0])) picks.push({ type: hit[0], title: titleFrom(clause), clause });
  }
  if (!picks.length) {
    return {
      body: llm
        ? `I could not reach the language model${modelNote}, so I route by keywords for now. Say what to make, for example "draft narration for scene 2" or "what needs me?".`
        : 'I run in offline mode until a model is connected in Settings, Accounts, so I route by keywords. Say what to make, for example "draft narration for scene 2", "keyframes for scene 3", "a soundscape for the storm" or "what needs me?".',
      refs: [], created: [], mode: 'offline',
    };
  }
  const started = await startThreads(sql, projectId, userId, text, rules, project.key, picks);
  const opening = started.created.length
    ? `Started ${started.created.length === 1 ? 'a thread' : `${started.created.length} threads`}. ${started.created.length > 1 ? 'They run in parallel and ' : 'It '}read${started.created.length > 1 ? '' : 's'} the project memory first.`
    : '';
  const music = picks.some(p => p.type === 'sound') ? ` Music for this project: ${MUSIC_LABEL[rules.music].toLowerCase()}.` : '';
  const offline = llm ? `I could not reach the language model${modelNote}, so I routed by keywords.` : '';
  return { body: [started.passed, opening + music, ...started.notes, offline].filter(Boolean).join(' '), refs: started.refs, created: started.created, mode: 'offline' };
}

/** Starts threads for the picks, or passes the message to an open thread already on that work. Rules decide. */
async function startThreads(sql: Sql, projectId: string, userId: string, text: string, rules: RuleSet, key: string,
  picks: { type: ThreadType; title: string; clause: string }[]) {
  const notes: string[] = [];
  const created: { id: string; ref: string }[] = [];
  const routed: string[] = [];
  for (const { type, title, clause } of picks) {
    if (threadTypeComingSoon(type)) {
      notes.push(`${VIDEO_COMING_SOON} So I did not start ${type === 'animation' ? 'an animation' : 'a motion'} thread. The edit gives each still a slow camera move.`);
      continue;
    }
    if (type === 'music' && rules.music !== 'generated') {
      notes.push(rules.music === 'none'
        ? 'Music is off for this project, so I did not start a music thread. You can turn it on in the project rules.'
        : 'This project uses imported music only. Upload a track in the project rules and I will place it.');
      continue;
    }
    if (type === 'research' && !rules.source_review.enabled) {
      notes.push('Source review is off for this project, so I did not start a research thread.');
      continue;
    }
    // A follow-up goes to the open thread already on that work (same kind of work, same scene), not a new one.
    const scene = /\bscenes?\s+(\d+)/i.exec(clause)?.[1];
    if (scene) {
      const [open] = await sql<{ id: string; number: number; status: string }[]>`
        SELECT id, number, status FROM threads
        WHERE project_id = ${projectId} AND type = ${type} AND status NOT IN ('resolved', 'failed')
          AND title ~* ${`\\mscenes?\\s+(\\d+\\s+(to|and|-|–)\\s+)?${scene}\\M`}
        ORDER BY updated_at DESC LIMIT 1`;
      if (open) {
        await sql`
          INSERT INTO thread_events (thread_id, kind, author_kind, author_user_id, body, data)
          VALUES (${open.id}, 'handoff', 'user', ${userId}, ${text}, ${sql.json({ from: 'project_chat' } as never)})`;
        if (['ready_for_review', 'idle'].includes(open.status)) await sql`UPDATE threads SET status = 'queued', wait_reason = '' WHERE id = ${open.id}`;
        await sql`UPDATE threads SET updated_at = now() WHERE id = ${open.id}`;
        routed.push(`${key}-${open.number}`);
        continue;
      }
    }
    const [agent] = await sql<{ id: string; model: string; default_budget_usd: number }[]>`
      SELECT id, model, default_budget_usd::float8 AS default_budget_usd FROM agent_definitions
      WHERE workspace_id IS NULL AND slug = ${AGENT_FOR_TYPE[type]}`;
    const [t] = await sql<{ id: string; number: number }[]>`
      INSERT INTO threads (project_id, type, title, brief, status, agent_id, model, budget_usd, started_by_kind, started_by_user_id)
      VALUES (${projectId}, ${type}, ${title}, ${text}, 'queued', ${agent?.id ?? null}, ${agent?.model ?? null},
              ${agent?.default_budget_usd ?? 5}, 'coordinator', ${userId})
      RETURNING id, number`;
    await sql`
      INSERT INTO thread_events (thread_id, kind, author_kind, body)
      VALUES (${t.id}, 'system', 'system', 'Coordinator started this thread from your message in the project chat.')`;
    created.push({ id: t.id, ref: `${key}-${t.number}` });
  }
  const passed = routed.length
    ? `${routed.join(' and ')} ${routed.length === 1 ? 'is' : 'are'} already on that, so I passed your message to ${routed.length === 1 ? 'it' : 'them'}.`
    : '';
  return { notes, created, passed, refs: [...routed, ...created.map(c => c.ref)] };
}

// ---- the connected model

const ModelAnswer = z.object({
  reply: z.string().trim().min(1).max(4000),
  start: z.array(z.object({ type: z.enum(THREAD_TYPES), title: z.string().trim().min(1).max(200) })).max(6).default([]),
});

/** Pulls the first JSON object out of a model's answer (models sometimes wrap it in a code fence). */
export function parseModelAnswer(raw: string): z.infer<typeof ModelAnswer> | null {
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const r = ModelAnswer.safeParse(JSON.parse(raw.slice(start, end + 1)));
    if (!r.success) return null;
    return { reply: r.data.reply, start: r.data.start.map(s => ({ type: s.type, title: s.title.length > 80 ? s.title.slice(0, 77).trimEnd() + '…' : s.title })) };
  } catch { return null; }
}

async function askModel(sql: Sql, llm: Provider<'llm'>, projectId: string, userId: string, text: string, rules: RuleSet):
  Promise<{ ok: true; reply: string; start: { type: ThreadType; title: string }[] } | { ok: false; error: string }> {
  const [p] = await sql<{ key: string; name: string; description: string; instructions: string; workspace_id: string }[]>`
    SELECT key, name, description, instructions, workspace_id FROM projects WHERE id = ${projectId}`;
  const open = await sql<{ ref: string; title: string; type: string; status: string }[]>`
    SELECT ${p.key}::text || '-' || number AS ref, title, type, status FROM threads
    WHERE project_id = ${projectId} AND status NOT IN ('resolved') ORDER BY updated_at DESC LIMIT 20`;
  const recent = await sql<{ author_kind: string; body: string }[]>`
    SELECT author_kind, body FROM coordinator_messages WHERE project_id = ${projectId} ORDER BY created_at DESC, id DESC LIMIT 9`;
  const history = recent.reverse().slice(0, -1) // the last one is the message being answered
    .map(m => `${m.author_kind === 'user' ? 'Creator' : 'Coordinator'}: ${m.body.slice(0, 600)}`).join('\n');
  const memory = await memoryForPrompt(sql, projectId);
  const system = [
    `You are the coordinator of the story project "${p.name}" in Noor, a desktop app where a creator makes a story with AI agents. You talk with the creator in the project chat and start threads. Each thread is one piece of work that an agent does.`,
    p.description && `About the project: ${p.description}`,
    p.instructions && `The creator's instructions for this project:\n${p.instructions.slice(0, 4000)}`,
    memory,
    `Thread types: script (outline, narration, dialogue, rewrites), research (sources and fact checks), cast_style (characters, style frames), storyboard (shots, keyframes, stills),${VIDEO_ENABLED ? ' animation (image to video, motion),' : ''} voice (narration and dialogue voices), sound (ambience, sound effects), music (score), localization (translation, subtitles, dubs), edit (assembly, render), continuity, revision, general.`,
    !VIDEO_ENABLED && `${VIDEO_COMING_SOON} Never start animation or motion threads; if the creator asks for video or animation, say it is coming soon. Stills get a slow camera move in the edit.`,
    `Project rules: music is ${MUSIC_LABEL[rules.music].toLowerCase()}; source review is ${rules.source_review.enabled ? 'on' : 'off'}.${rules.depiction_notes.length ? ` Depiction: ${rules.depiction_notes.join(' ')}` : ''}`,
    `A fixed rule you never break: ${RECITATION_RULE} Never write out Quran verses for recitation, in Arabic or in translation. Refer to a verse by its reference (for example 18:10), and say that a person records or imports the recitation.`,
    open.length ? `Open threads:\n${open.map(t => `${t.ref} ${t.title} (${t.type}, ${t.status.replace(/_/g, ' ')})`).join('\n')}` : 'There are no open threads.',
    history && `The conversation so far:\n${history}`,
    'Reply with one JSON object and nothing else: {"reply": "what you say to the creator, in plain sentences", "start": [{"type": "a thread type", "title": "a short title"}]}. Start threads only when the creator asks for work. Do not start a thread for work an open thread already covers; name that thread in your reply instead. Use "start": [] for questions and conversation.',
  ].filter(Boolean).join('\n\n');

  let result;
  try {
    result = await llm.run({ system, prompt: text, maxTokens: 4000 });
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  if (result.status !== 'succeeded') return { ok: false, error: result.status === 'failed' ? result.error : 'the model did not answer' };
  const out = result.outputs[0];
  const raw = typeof out?.body === 'string' ? out.body : new TextDecoder().decode(out?.body ?? new Uint8Array());
  await recordLlmCall(sql, { workspaceId: p.workspace_id, projectId, provider: llm, costUsd: result.costUsd, userId, purpose: 'coordinator' });
  const answer = parseModelAnswer(raw);
  if (!answer) return { ok: false, error: 'its answer could not be read' };
  return { ok: true, ...answer };
}
