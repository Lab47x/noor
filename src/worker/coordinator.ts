// The project coordinator. Until an LLM provider is configured it runs in offline mode: it routes asks to
// thread types by keyword, answers status questions from the database, and holds the fixed rules.
// The Claude-backed coordinator (Agents SDK Durable Object per project) replaces `reply` without changing callers.
import { AGENT_FOR_TYPE, type ThreadType } from '../shared/domain';
import { asksForRecitation, MUSIC_LABEL, RECITATION_RULE } from '../shared/rules';
import type { Sql } from './context';
import { loadRules } from './jobs';
import { missingRecitations } from './queries';

const KEYWORDS: [ThreadType, RegExp][] = [
  ['research', /\b(sources?|verse map|fact[- ]?check|check (the )?(script|narration|lines)|citations?)\b/i],
  ['localization', /\b(translat\w*|subtitles?|dubs?|dubbing|locali[sz]\w*|captions?)\b/i],
  ['music', /\b(music|score|soundtrack|melody|nasheed|theme tune)\b/i],
  ['sound', /\b(sound ?scape|ambien\w*|sfx|sound effects?|foley|footsteps|wind|storm sound)\b/i],
  ['voice', /\b(voice|voices|narrator take|record(ing)? (the )?narration|read (it|the lines) aloud|tts)\b/i],
  ['storyboard', /\b(keyframes?|storyboard|frames?|shots?|images?|illustrat\w*|stills?)\b/i],
  ['animation', /\b(animat\w*|motion|camera move|image[- ]to[- ]video|clip)\b/i],
  ['cast_style', /\b(characters?|cast(ing)?|character sheets?|style frames?|look ?dev|wardrobe)\b/i],
  ['edit', /\b(rough cut|edit|render|assemble|export|final cut|animatic)\b/i],
  ['script', /\b(script|narration|outline|scenes?|dialogue|rewrite|draft|treatment|beat sheet)\b/i],
];

const STATUS_ASK = /\b(what needs me|needs me|what('s| is) (waiting|blocked|next)|status|where are we|progress)\b/i;
const RECORDING_ASK = /\b(recordings?|recitation lines?)\b.*\b(need|missing|which|left)\b|\b(which|what)\b.*\brecitation\b/i;

export interface CoordinatorReply { body: string; refs: string[]; created: { id: string; ref: string }[] }

function clauses(text: string): string[] {
  return text.split(/(?:[.;\n]+|,\s*(?:and\s+)?|\s+and\s+(?=[a-z]))/i).map(s => s.trim()).filter(s => s.length > 2);
}

function titleFrom(clause: string): string {
  let t = clause.replace(/^(please|can you|could you|let'?s|i want|we need|start|make|do|get)\s+/i, '').trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.length > 80 ? t.slice(0, 77).trimEnd() + '…' : t;
}

export async function reply(sql: Sql, projectId: string, userId: string, text: string): Promise<CoordinatorReply> {
  const [project] = await sql<{ key: string; name: string }[]>`SELECT key, name FROM projects WHERE id = ${projectId}`;
  const rules = await loadRules(sql, projectId);

  if (asksForRecitation(text)) {
    const missing = await missingRecitations(sql, projectId);
    const list = missing.length ? ` Lines still waiting for a recording: ${missing.map(m => m.source_ref).join(', ')}.` : '';
    return { body: `I can't do that. ${RECITATION_RULE} You can record a line in the Script view or upload a file.${list}`, refs: [], created: [] };
  }

  if (RECORDING_ASK.test(text)) {
    const missing = await missingRecitations(sql, projectId);
    return missing.length
      ? { body: `${missing.length} recitation line${missing.length === 1 ? '' : 's'} need${missing.length === 1 ? 's' : ''} a recording: ${missing.map(m => `scene ${m.scene_number} (${m.source_ref})`).join(', ')}. Record them in the Script view or upload a file. The render waits for them.`, refs: [], created: [] }
      : { body: 'Every recitation line in the working script has a recording.', refs: [], created: [] };
  }

  if (STATUS_ASK.test(text)) {
    const rows = await sql<{ ref: string; title: string; status: string; wait_reason: string; pending: number }[]>`
      SELECT ${project.key}::text || '-' || t.number AS ref, t.title, t.status, t.wait_reason,
             (SELECT count(*)::int FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending') AS pending
      FROM threads t WHERE t.project_id = ${projectId}
        AND (t.status IN ('waiting_on_you','ready_for_review','failed')
             OR EXISTS (SELECT 1 FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending'))
      ORDER BY t.updated_at DESC`;
    if (!rows.length) return { body: 'Nothing needs you right now. Working threads will report here when they finish.', refs: [], created: [] };
    const lines = rows.map(r => `${r.ref}: ${r.pending ? `${r.pending} decision${r.pending === 1 ? '' : 's'}` : r.status === 'ready_for_review' ? 'ready for review' : r.wait_reason || r.status.replace(/_/g, ' ')}`);
    return { body: `${rows.length} thread${rows.length === 1 ? '' : 's'} need${rows.length === 1 ? 's' : ''} you. ${lines.join('. ')}.`, refs: rows.map(r => r.ref), created: [] };
  }

  // Route each clause of the ask to a thread type.
  const picks: { type: ThreadType; clause: string }[] = [];
  for (const clause of clauses(text)) {
    const hit = KEYWORDS.find(([, re]) => re.test(clause));
    if (hit && !picks.some(p => p.type === hit[0])) picks.push({ type: hit[0], clause });
  }
  if (!picks.length) {
    return {
      body: 'I run in offline mode until a Claude API key is added, so I route by keywords. Say what to make, for example "draft narration for scene 2", "keyframes for scene 3", "a soundscape for the storm" or "what needs me?".',
      refs: [], created: [],
    };
  }

  const notes: string[] = [];
  const created: { id: string; ref: string }[] = [];
  const routed: string[] = [];
  for (const { type, clause } of picks) {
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
        routed.push(`${project.key}-${open.number}`);
        continue;
      }
    }
    const [agent] = await sql<{ id: string; model: string; default_budget_usd: number }[]>`
      SELECT id, model, default_budget_usd::float8 AS default_budget_usd FROM agent_definitions
      WHERE workspace_id IS NULL AND slug = ${AGENT_FOR_TYPE[type]}`;
    const [t] = await sql<{ id: string; number: number }[]>`
      INSERT INTO threads (project_id, type, title, brief, status, agent_id, model, budget_usd, started_by_kind, started_by_user_id)
      VALUES (${projectId}, ${type}, ${titleFrom(clause)}, ${text}, 'queued', ${agent?.id ?? null}, ${agent?.model ?? null},
              ${agent?.default_budget_usd ?? 5}, 'coordinator', ${userId})
      RETURNING id, number`;
    await sql`
      INSERT INTO thread_events (thread_id, kind, author_kind, body)
      VALUES (${t.id}, 'system', 'system', 'Coordinator started this thread from your message in the project chat.')`;
    created.push({ id: t.id, ref: `${project.key}-${t.number}` });
  }

  const started = created.length
    ? `Started ${created.length === 1 ? 'a thread' : `${created.length} threads`}. ${created.length > 1 ? 'They run in parallel and ' : 'It '}read${created.length > 1 ? '' : 's'} the project memory first.`
    : '';
  const music = picks.some(p => p.type === 'sound') ? ` Music for this project: ${MUSIC_LABEL[rules.music].toLowerCase()}.` : '';
  const passed = routed.length
    ? `${routed.join(' and ')} ${routed.length === 1 ? 'is' : 'are'} already on that, so I passed your message to ${routed.length === 1 ? 'it' : 'them'}.`
    : '';
  return { body: [passed, started + music, ...notes].filter(Boolean).join(' '), refs: [...routed, ...created.map(c => c.ref)], created };
}
