// The project coordinator. Recording checks and status questions are answered from the database, always; so are
// asks to generate recitation where the project takes recordings only. Everything else goes to the connected
// language model (Settings, Accounts), which answers and picks threads to start; without one, or if its answer
// can't be read, asks are routed to thread types by keyword (offline mode). Either way the project rules decide
// what may start.
import { z } from 'zod';
import { THREAD_TYPES, VIDEO_COMING_SOON, VIDEO_ENABLED, threadTypeComingSoon, type ThreadType } from '../shared/domain';
import { asksForRecitation, MUSIC_LABEL, rulesForPrompt, type RuleSet } from '../shared/rules';
import type { Env, Sql } from './context';
import { outcomeMessage, runJob } from './jobs';
import { connectedLlm } from './providers/registry';
import { loadRules, memoryForPrompt, missingRecitations } from './queries';
import { createThread, followUp } from './threadLifecycle';

const KEYWORDS: [ThreadType, RegExp][] = [
  ['research', /\b(sources?|verse map|fact[- ]?check|check (the )?(script|narration|lines)|citations?)\b/i],
  ['localization', /\b(translat\w*|subtitles?|dubs?|dubbing|locali[sz]\w*|captions?)\b/i],
  ['music', /\b(music|score|soundtrack|melody|nasheed|theme tune)\b/i],
  ['sound', /\b(sound ?scape|ambien\w*|sfx|sound effects?|foley|footsteps|wind|storm sound)\b/i],
  ['voice', /\b(voice|voices|recit(e|es|ing|ations?)|narrator take|record(ing)? (the )?narration|read (it|the lines) aloud|tts)\b/i],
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

export async function reply(sql: Sql, env: Env, projectId: string, userId: string, text: string): Promise<CoordinatorReply> {
  const [project] = await sql<{ key: string; name: string }[]>`SELECT key, name FROM projects WHERE id = ${projectId}`;
  const rules = await loadRules(sql, projectId);

  if (rules.recitation === 'recorded' && asksForRecitation(text)) {
    const missing = await missingRecitations(sql, projectId);
    const list = missing.length ? ` Lines still waiting for a recording: ${missing.map(m => m.source_ref).join(', ')}.` : '';
    return { body: `This project takes recordings only for recitation, so I can't have it voiced. Record a line in the Script view or upload a file, or change Recitation in the project rules.${list}`, refs: [], created: [], mode: 'offline' };
  }

  if (RECORDING_ASK.test(text)) {
    const missing = await missingRecitations(sql, projectId);
    if (missing.length && rules.recitation !== 'recorded') {
      const n = missing.length;
      return { body: `${n} recitation line${n === 1 ? ' has' : 's have'} no voice or recording: ${missing.map(m => `scene ${m.scene_number} (${m.source_ref})`).join(', ')}. Record or upload ${n === 1 ? 'it' : 'them'} in the Script view, or ask me to voice ${n === 1 ? 'it' : 'them'}.`, refs: [], created: [], mode: 'offline' };
    }
    return missing.length
      ? { body: `${missing.length} recitation line${missing.length === 1 ? '' : 's'} need${missing.length === 1 ? 's' : ''} a recording: ${missing.map(m => `scene ${m.scene_number} (${m.source_ref})`).join(', ')}. Record them in the Script view or upload a file. The render waits for them.`, refs: [], created: [], mode: 'offline' }
      : { body: rules.recitation === 'recorded' ? 'Every recitation line in the working script has a recording.' : 'Every recitation line in the working script has a voice or a recording.', refs: [], created: [], mode: 'offline' };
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
  const llm = await connectedLlm(env);
  if (llm) {
    const answer = await askModel(sql, env, projectId, userId, text, rules);
    if (answer.ok) {
      const started = await startThreads(sql, projectId, userId, text, project.key, answer.start.map(s => ({ type: s.type, title: s.title, clause: s.title })));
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
  const started = await startThreads(sql, projectId, userId, text, project.key, picks);
  const opening = started.created.length
    ? `Started ${started.created.length === 1 ? 'a thread' : `${started.created.length} threads`}. ${started.created.length > 1 ? 'They run in parallel and ' : 'It '}read${started.created.length > 1 ? '' : 's'} the project memory first.`
    : '';
  const music = picks.some(p => p.type === 'sound') ? ` Music for this project: ${MUSIC_LABEL[rules.music].toLowerCase()}.` : '';
  const offline = llm ? `I could not reach the language model${modelNote}, so I routed by keywords.` : '';
  return { body: [started.passed, opening + music, ...started.notes, offline].filter(Boolean).join(' '), refs: started.refs, created: started.created, mode: 'offline' };
}

/** Starts threads for the picks, or passes the message to an open thread already on that work. Rules decide. */
async function startThreads(sql: Sql, projectId: string, userId: string, text: string, key: string,
  picks: { type: ThreadType; title: string; clause: string }[]) {
  const notes: string[] = [];
  const created: { id: string; ref: string }[] = [];
  const routed: string[] = [];
  for (const { type, title, clause } of picks) {
    // A follow-up goes to the open thread already on that work (same kind of work, same scene), not a new one.
    const scene = /\bscenes?\s+(\d+)/i.exec(clause)?.[1];
    if (scene && !threadTypeComingSoon(type)) {
      const [open] = await sql<{ id: string; number: number }[]>`
        SELECT id, number FROM threads
        WHERE project_id = ${projectId} AND type = ${type} AND status NOT IN ('resolved', 'failed')
          AND title ~* ${`\\mscenes?\\s+(\\d+\\s+(to|and|-|–)\\s+)?${scene}\\M`}
        ORDER BY updated_at DESC LIMIT 1`;
      if (open) {
        await followUp(sql, open.id, { body: text, userId, via: 'project_chat' });
        routed.push(`${key}-${open.number}`);
        continue;
      }
    }
    const t = await createThread(sql, { projectId, type, title, brief: text, startedBy: { kind: 'coordinator', userId } });
    if (t.ok) created.push({ id: t.id, ref: t.ref });
    else notes.push(t.message);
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

async function askModel(sql: Sql, env: Env, projectId: string, userId: string, text: string, rules: RuleSet):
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
    rulesForPrompt(rules),
    open.length ? `Open threads:\n${open.map(t => `${t.ref} ${t.title} (${t.type}, ${t.status.replace(/_/g, ' ')})`).join('\n')}` : 'There are no open threads.',
    history && `The conversation so far:\n${history}`,
    'Reply with one JSON object and nothing else: {"reply": "what you say to the creator, in plain sentences", "start": [{"type": "a thread type", "title": "a short title"}]}. Start threads only when the creator asks for work. Do not start a thread for work an open thread already covers; name that thread in your reply instead. Use "start": [] for questions and conversation.',
  ].filter(Boolean).join('\n\n');

  // Through the job layer like every model call: the project budget applies and a failure is recorded.
  const job = await runJob(sql, env, {
    workspaceId: p.workspace_id, projectId, userId, capability: 'llm',
    request: { system, prompt: text, maxTokens: 4000, purpose: 'coordinator' },
  });
  if (job.status !== 'succeeded') return { ok: false, error: outcomeMessage(job) || 'the model did not answer' };
  const answer = parseModelAnswer(job.text ?? '');
  if (!answer) return { ok: false, error: 'its answer could not be read' };
  return { ok: true, ...answer };
}
