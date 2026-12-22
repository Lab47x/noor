// Script to scenes: a creator writes or pastes a script, and Noor breaks it into scenes, lines (narration,
// dialogue, recitation references, sound and music cues, on-screen text) and shots.
//
// With a model connected (Settings, Accounts) the model does the breakdown and plans the shots, keeping the
// creator's words. Without one, Noor reads the script's own layout: headings start scenes, NAME: lines are
// spoken, [SFX: ...] and AMBIENCE: lines are sound, blank lines separate narration. scriptToText writes a
// script back in that layout, so a creator can edit the text and import it as the next version.
import { z } from 'zod';
import type { Env, Sql } from './context';
import { carryForward, type ContinuitySummary } from './continuity';
import { runJob } from './jobs';
import { connectedLlm } from './providers/registry';
import { TIMING, estimateLineMs } from '../shared/timeline';

export const LINE_KINDS = ['narration', 'dialogue', 'recitation', 'sfx_cue', 'music_cue', 'on_screen_text'] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export interface DraftLine { kind: LineKind; speaker: string; text: string; direction: string; source_ref: string }
export interface DraftShot { description: string; prompt: string; lines: number[]; characters: string[]; camera: { size?: string; move?: string } }
export interface DraftScene {
  title: string; slug: string; summary: string; time_of_day: string; ambience: string;
  characters: string[]; lines: DraftLine[]; shots: DraftShot[];
}
export interface DraftScript { title: string; logline: string; scenes: DraftScene[] }

/** A recitation line whose reference is unknown still names something, so it is never voiced and the creator sees it. */
export const REFERENCE_NEEDED = 'Reference needed';
const MAX_LINE_CHARS = 320;
/** The longest line the database keeps. */
const MAX_SAVED_CHARS = 4000;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const firstSentence = (s: string, max = 180) => {
  const m = /^(.+?[.!?])(\s|$)/.exec(s.trim());
  const out = (m ? m[1] : s.trim());
  return out.length > max ? out.slice(0, max - 1).trimEnd() + '…' : out;
};

/**
 * Splits a long paragraph into lines of whole sentences, each at most about MAX_LINE_CHARS. A sentence longer than
 * the limit is split between words (a word longer than the limit is cut), so every word is kept.
 */
export function splitSentences(text: string, max = MAX_LINE_CHARS): string[] {
  const t = clean(text);
  if (t.length <= max) return t ? [t] : [];
  const sentences = t.match(/[^.!?]+[.!?]+["'”’)]*\s*|[^.!?]+$/g) ?? [t];
  const pieces = sentences.map(x => x.trim()).filter(Boolean).flatMap(s => (s.length <= max ? [s] : byWords(s, max)));
  const out: string[] = [];
  let cur = '';
  for (const s of pieces) {
    if (cur && (cur + ' ' + s).length > max) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

function byWords(s: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of s.split(' ').flatMap(w => (w.length <= max ? [w] : w.match(new RegExp(`[\\s\\S]{1,${max}}`, 'gu')) ?? [w]))) {
    if (cur && (cur + ' ' + w).length > max) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

// ---- reading a script's own layout

const SLUG_RE = /^(INT\.?\/EXT\.?|EXT\.?\/INT\.?|I\/E\.?|INT\.|EXT\.|INT |EXT )\s*(.+)$/i;
const SCENE_RE = /^(?:scene|chapter)\s+(\d+)\s*(?:[:.\-–—)]\s*(.*))?$/i;
const MD_HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*$/;
const BREAK_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const CUE_WORDS = 'sfx|sound effects?|sound|fx|ambience|ambiance|atmos|atmosphere|music|on[- ]screen|text|title card|caption';
const BRACKETED_CUE_RE = new RegExp(`^(${CUE_WORDS})\\s*[:\\-–]\\s*(.*)$`, 'i');
const PLAIN_CUE_RE = new RegExp(`^(${CUE_WORDS})\\s*:\\s*(.*)$`, 'i');
const TRANSITION_RE = /^(FADE (IN|OUT)|CUT TO|DISSOLVE TO|SMASH CUT|THE END)\b[\s\S]*$/;
// Names in any script (Élise, أحمد, 美咲): a letter first, then letters, marks, dots, apostrophes, hyphens and spaces.
const SPEAKER_RE = /^(\p{L}[\p{L}\p{M}.'’\- ]{0,30}?)\s*(?:\(([^)]{1,80})\))?\s*:\s*(.+)$/u;
const NARRATOR = /^(narrator|narration|v\.?o\.?|voice ?over)$/i;
const CUE_ONLY_RE = /^(\p{L}[\p{L}\p{M}.'’\- ]{1,30}?)\s*(?:\(([^)]{1,80})\))?$/u;
/** A NAME in capitals (in a script that has capitals), as screenplays write who speaks. */
const isCapsName = (name: string) => name === name.toUpperCase() && /\p{Lu}/u.test(name);

/** A cue line: [SFX: ...], [A door creaks], AMBIENCE: ..., MUSIC: ..., [ON SCREEN: ...], RECITATION (18:25): ... */
function cueOf(line: string): { tag: string; body: string } | null {
  const b = /^\[(.+)\]$/.exec(line) ?? /^\((.+)\)$/.exec(line);
  if (b) {
    const inner = b[1].trim();
    if (/^recit(ation|e)\b/i.test(inner)) return { tag: 'recitation', body: inner };
    const m = BRACKETED_CUE_RE.exec(inner);
    if (m) return { tag: m[1].toLowerCase(), body: m[2].trim() };
    // A bare bracketed line is a sound, as in most scripts: [A door creaks].
    return line.startsWith('[') ? { tag: 'sfx', body: inner } : null;
  }
  if (/^recit(ation|e)\b/i.test(line) && /^recit(ation|e)\s*(\(|[:\-–]|\d|[A-Z])/i.test(line)) return { tag: 'recitation', body: line };
  const m = PLAIN_CUE_RE.exec(line);
  return m ? { tag: m[1].toLowerCase(), body: m[2].trim() } : null;
}

/** "RECITATION (18:25): text", "RECITATION 18:9-12: text", "[RECITATION: Al-Kahf 18:25]" into the reference and the creator's text. */
function recitationOf(body: string): { ref: string; text: string } {
  let r = body.replace(/^recit(?:ation|e)\b\s*/i, '');
  let ref = '';
  let m = /^\(([^)]{1,60})\)\s*/.exec(r);
  if (m) { ref = m[1].trim(); r = r.slice(m[0].length); }
  else if ((m = /^[:\-–]?\s*((?:[A-Za-z'’\- ]+\s)?\d+\s*[:.]\s*\d+(?:\s*[-–]\s*\d+)?)\s*/.exec(r))) { ref = m[1].trim(); r = r.slice(m[0].length); }
  return { ref, text: r.replace(/^[:\-–]\s*/, '').trim() };
}

function sceneFromSlug(slug: string): { title: string; time: string } {
  const body = slug.replace(SLUG_RE, '$2').trim();
  const parts = body.split(/\s+[-–—]\s+/);
  const time = parts.length > 1 ? parts[parts.length - 1] : '';
  const place = (parts.length > 1 ? parts.slice(0, -1).join(' - ') : body).replace(/\.$/, '');
  return { title: cap(place.toLowerCase()), time: time.toLowerCase() };
}

/** Reads a script laid out by hand (screenplay, markdown, or plain paragraphs). Never calls a model. */
export function parsePlainScript(text: string, o: { characters?: string[]; fallbackTitle?: string } = {}): DraftScript {
  const known = new Set((o.characters ?? []).map(c => c.toLowerCase()));
  const draft: DraftScript = { title: '', logline: '', scenes: [] };
  let scene: DraftScene | null = null;
  let para: string[] = [];
  let pendingSpeaker: { name: string; direction: string } | null = null;

  const newScene = (title: string, slug = '', time = ''): DraftScene => {
    flush();
    scene = { title, slug, summary: '', time_of_day: time, ambience: '', characters: [], lines: [], shots: [] };
    draft.scenes.push(scene);
    return scene;
  };
  const current = (): DraftScene => scene ?? newScene('');
  const push = (l: Partial<DraftLine> & { kind: LineKind }) => {
    current().lines.push({ speaker: '', text: '', direction: '', source_ref: '', ...l });
  };
  function flush() {
    if (!para.length) return;
    const joined = para.join(' ');
    para = [];
    if (pendingSpeaker) {
      const sp = pendingSpeaker; pendingSpeaker = null;
      speak(sp.name, sp.direction, joined);
      return;
    }
    for (const t of splitSentences(joined)) push({ kind: 'narration', text: t });
  }
  function speak(name: string, direction: string, said: string) {
    if (NARRATOR.test(name.trim())) {
      splitSentences(said).forEach((t, i) => push({ kind: 'narration', text: t, direction: i === 0 ? direction : '' }));
      return;
    }
    const listed = o.characters?.find(c => c.toLowerCase() === name.trim().toLowerCase());
    const speaker = listed ?? name.trim().toLowerCase().replace(/(^|[\s\-'’.])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase());
    const sc = current();
    if (!sc.characters.some(c => c.toLowerCase() === speaker.toLowerCase())) sc.characters.push(speaker);
    // Long speech becomes several lines by the same speaker, so no words are lost to the line limit.
    splitSentences(said, MAX_SAVED_CHARS).forEach((t, i) => push({ kind: 'dialogue', speaker, text: t, direction: i === 0 ? direction : '' }));
  }

  const rows = text.replace(/\r\n?/g, '\n').split('\n');
  const headings = rows.map(r => MD_HEADING_RE.exec(r.trim())).filter(Boolean) as RegExpExecArray[];
  const titleFromH1 = headings.length > 1 && headings[0][1] === '#' && headings.slice(1).every(h => h[1].length > 1);

  for (const raw of rows) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    let m: RegExpExecArray | null;

    if ((m = /^title\s*:\s*(.+)$/i.exec(line)) && !draft.title && !draft.scenes.length) { draft.title = clean(m[1]); continue; }
    if ((m = /^logline\s*:\s*(.+)$/i.exec(line)) && !draft.scenes.length) { draft.logline = clean(m[1]); continue; }
    if (BREAK_RE.test(line)) { flush(); if (scene && (scene as DraftScene).lines.length) newScene(''); continue; }

    if ((m = MD_HEADING_RE.exec(line))) {
      const title = clean(m[2]).replace(/^(?:scene|chapter)\s+\d+\s*[:.\-–—)]\s*/i, '').replace(/^\d+[.)]\s+/, '');
      if (titleFromH1 && m[1] === '#' && !draft.title) { flush(); draft.title = title; continue; }
      if (SLUG_RE.test(title)) { const s = sceneFromSlug(title); newScene(s.title, title.toUpperCase(), s.time); } else newScene(title);
      continue;
    }
    if ((m = SCENE_RE.exec(line))) { newScene(clean(m[2] ?? '') || `Scene ${m[1]}`); continue; }
    if (SLUG_RE.test(line)) {
      const s = sceneFromSlug(line);
      const sc = scene as DraftScene | null;
      // A slug right under a heading names that scene's place; anywhere else it starts a scene.
      if (sc && !sc.lines.length && !sc.slug && !para.length) { sc.slug = line.toUpperCase(); sc.time_of_day = s.time; if (!sc.title) sc.title = s.title; }
      else newScene(s.title, line.toUpperCase(), s.time);
      continue;
    }

    if (TRANSITION_RE.test(line)) { flush(); continue; }
    const cue = cueOf(line);
    if (cue) {
      flush();
      const body = clean(cue.body);
      if (/^(ambience|ambiance|atmos|atmosphere)$/.test(cue.tag)) { const sc = current(); sc.ambience = sc.ambience ? `${sc.ambience} ${body}` : body; }
      else if (cue.tag === 'music') push({ kind: 'music_cue', text: body });
      else if (/^(on[- ]screen|text|title card|caption)$/.test(cue.tag)) push({ kind: 'on_screen_text', text: body });
      else if (cue.tag === 'recitation') {
        // The reference decides what is recited; any text is the creator's own. Nothing voices it.
        const r = recitationOf(body);
        push({ kind: 'recitation', source_ref: r.ref || REFERENCE_NEEDED, text: r.text });
      } else if (body) push({ kind: 'sfx_cue', text: body });
      continue;
    }

    if ((m = SPEAKER_RE.exec(line))) {
      const name = m[1].trim();
      if (isCapsName(name) || NARRATOR.test(name) || known.has(name.toLowerCase())) { flush(); speak(name, clean(m[2] ?? ''), m[3]); continue; }
    }
    // Screenplay style: a NAME on its own line, then what they say.
    if ((m = CUE_ONLY_RE.exec(line)) && (isCapsName(m[1].trim()) || known.has(m[1].trim().toLowerCase())) && !para.length && line.length <= 40 && words(line) <= 4) {
      flush();
      pendingSpeaker = { name: m[1], direction: clean(m[2] ?? '') };
      continue;
    }
    if (pendingSpeaker && /^\(([^)]{1,80})\)$/.test(line)) { pendingSpeaker.direction = line.slice(1, -1).trim(); continue; }
    para.push(line);
  }
  flush();

  draft.scenes = draft.scenes.filter(s => s.lines.length || s.title || s.slug || s.ambience);
  if (!draft.scenes.length) draft.scenes.push({ title: '', slug: '', summary: '', time_of_day: '', ambience: '', characters: [], lines: [], shots: [] });
  draft.scenes.forEach((s, i) => {
    const spoken = s.lines.find(l => l.kind === 'narration' || l.kind === 'dialogue');
    if (!s.title) s.title = spoken ? firstSentence(spoken.text, 60).replace(/[.!?…]+$/, '') : `Scene ${i + 1}`;
    if (!s.summary && spoken) s.summary = firstSentence(spoken.text);
  });
  if (!draft.title) draft.title = o.fallbackTitle ?? draft.scenes[0].title;
  return draft;
}

// ---- shots

const MOVES = ['push', 'pan-r', 'static', 'pull', 'pan-l'];
const SPOKEN: LineKind[] = ['narration', 'dialogue', 'recitation'];

/** Plans shots for a scene: about one shot per 8 seconds of speech (at most two lines), an establishing shot first. */
export function planShots(scene: DraftScene, characters: string[] = []): DraftShot[] {
  const named = (t: string) => characters.filter(c => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t));
  const place = scene.slug || scene.title;
  const groups: number[][] = [];
  let cur: number[] = [], curMs = 0;
  scene.lines.forEach((l, i) => {
    if (!SPOKEN.includes(l.kind)) { if (cur.length) cur.push(i); return; }
    const ms = estimateLineMs(l.kind, l.text);
    if (cur.some(j => SPOKEN.includes(scene.lines[j].kind)) && (curMs + ms > 9000 || cur.filter(j => SPOKEN.includes(scene.lines[j].kind)).length >= 2)) {
      groups.push(cur); cur = []; curMs = 0;
    }
    cur.push(i); curMs += ms;
  });
  if (cur.length) groups.push(cur);
  if (!groups.length) groups.push([]);
  return groups.map((g, k) => {
    const ls = g.map(i => scene.lines[i]);
    const narration = ls.filter(l => l.kind === 'narration').map(l => l.text).join(' ');
    const speakers = [...new Set(ls.filter(l => l.kind === 'dialogue').map(l => l.speaker).filter(Boolean))];
    const recited = ls.filter(l => l.kind === 'recitation').map(l => l.source_ref);
    const all = [narration, ...ls.filter(l => l.kind === 'dialogue').map(l => l.text)].join(' ');
    let description: string;
    if (narration) description = firstSentence(narration);
    else if (speakers.length) description = `${speakers.join(' and ')} ${speakers.length > 1 ? 'talk' : 'speaks'}: "${firstSentence(ls.find(l => l.kind === 'dialogue')!.text, 120)}"`;
    else if (recited.length) description = `A still, quiet view of ${scene.title.toLowerCase()} while ${recited.join(' and ')} is recited.`;
    else description = `Establishing view of ${scene.title.toLowerCase()}.`;
    const seen = narration ? description : speakers.length ? `${speakers.join(' and ')}, mid-conversation.` : description;
    const cast = [...new Set([...speakers, ...named(all)])];
    return {
      description,
      prompt: [place && `${place}.`, k === 0 ? 'Wide establishing shot.' : '', seen, scene.time_of_day && `Time: ${scene.time_of_day}.`].filter(Boolean).join(' '),
      lines: g,
      characters: cast,
      camera: { size: k === 0 ? 'wide' : speakers.length ? 'medium' : 'medium-wide', move: MOVES[k % MOVES.length] },
    };
  });
}

// ---- the model's breakdown

const ModelLine = z.object({
  kind: z.enum(LINE_KINDS).catch('narration'),
  speaker: z.string().max(80).catch('').default(''),
  // No .catch here: a line too long to keep makes the whole answer invalid, so the script's layout is used instead
  // of quietly dropping the line.
  text: z.string().max(4000).default(''),
  direction: z.string().max(300).catch('').default(''),
  source_ref: z.string().max(80).catch('').default(''),
});
const ModelShot = z.object({
  description: z.string().max(600).catch('').default(''),
  prompt: z.string().max(1500).catch('').default(''),
  lines: z.array(z.number().int().min(0)).max(40).catch([]).default([]),
  characters: z.array(z.string().max(80)).max(8).catch([]).default([]),
  camera: z.object({ size: z.string().max(30).optional(), move: z.string().max(30).optional() }).catch({}).default({}),
});
const ModelScene = z.object({
  title: z.string().max(200).catch('').default(''),
  slug: z.string().max(200).catch('').default(''),
  summary: z.string().max(1000).catch('').default(''),
  time_of_day: z.string().max(60).catch('').default(''),
  ambience: z.string().max(600).catch('').default(''),
  characters: z.array(z.string().max(80)).max(20).catch([]).default([]),
  lines: z.array(ModelLine).max(300),
  shots: z.array(ModelShot).max(60).catch([]).default([]),
});
const ModelScript = z.object({
  title: z.string().max(200).catch('').default(''),
  logline: z.string().max(600).catch('').default(''),
  scenes: z.array(ModelScene).min(1).max(80),
});

/** The model's answer as a draft, or null when it is not the JSON asked for. */
export function parseModelBreakdown(raw: string): DraftScript | null {
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  const r = ModelScript.safeParse(parsed);
  if (!r.success) return null;
  const draft: DraftScript = { title: clean(r.data.title), logline: clean(r.data.logline), scenes: [] };
  r.data.scenes.forEach((s, i) => {
    const all: DraftLine[] = s.lines.map(l => ({
      kind: l.kind, speaker: clean(l.speaker), text: l.text.trim(), direction: clean(l.direction),
      // A recitation line always names what is recited; the creator records it, nothing voices it.
      source_ref: l.kind === 'recitation' ? clean(l.source_ref) || REFERENCE_NEEDED : clean(l.source_ref),
    }));
    // Empty lines go; the shots' line numbers follow the lines that stay.
    const keep = all.map(l => !!l.text || l.kind === 'recitation');
    const renumber: number[] = [];
    let n = 0;
    keep.forEach((k, i) => { renumber[i] = k ? n++ : -1; });
    const lines = all.filter((_, i) => keep[i]);
    const shots = s.shots.map(sh => ({ ...sh, lines: sh.lines.map(i => renumber[i] ?? -1).filter(i => i >= 0) })).filter(sh => sh.description || sh.prompt);
    draft.scenes.push({
      title: clean(s.title) || `Scene ${i + 1}`, slug: clean(s.slug), summary: clean(s.summary), time_of_day: clean(s.time_of_day),
      ambience: clean(s.ambience), characters: s.characters.map(clean), lines, shots,
    });
  });
  return draft;
}

function breakdownPrompt(o: { characters: string[]; narrationOnly: boolean; projectName: string }): string {
  return [
    `You break a creator's script into scenes for "${o.projectName}" in Noor, an app that turns a script into still images with narration and scene sound (no video).`,
    'Keep the creator\'s words exactly: copy every narration and dialogue line as written, in order. Do not add, drop, shorten or rewrite lines. Split a long paragraph into lines at sentence ends, about one to three sentences each.',
    'Line kinds: narration, dialogue (with speaker), recitation, sfx_cue (a spot sound at that moment: a cup set down, footsteps, a door bell), music_cue, on_screen_text.',
    'Recitation (scripture or Quran recited aloud) is never voiced by AI: the creator records it. Mark it as kind "recitation" with the reference in source_ref (for example "18:25"). Copy any text the creator wrote for it; never write verse text yourself.',
    o.narrationOnly ? 'This project is narration only: nobody speaks on screen, so voiced words are narration lines.' : '',
    'For each scene give: title, slug (for example "INT. CORNER CAFÉ - MORNING"), a one sentence summary, time_of_day, and ambience: the background sound of the place for the whole scene, described for a sound designer (for a coffee shop: murmured conversation, espresso machine, cups on saucers, footsteps on tiles; no music).',
    'Add sfx_cue lines where the script implies a distinct sound, placed just before the line it belongs to. Keep them short.',
    'Plan shots: still images, about one per 6 to 10 seconds of narration. Each shot lists the indexes (from 0) of the scene lines it covers, a one sentence description, an image prompt (the place, light, framing and what is seen; describe people by role and look, never by real names of public figures), the characters in it by name, and camera {size: wide|medium-wide|medium|close, move: push|pull|pan-l|pan-r|static}. The first shot of a scene establishes the place.',
    o.characters.length ? `Characters in this workspace (use these names): ${o.characters.join(', ')}.` : '',
    'Answer with JSON only, no prose: {"title": "", "logline": "", "scenes": [{"title": "", "slug": "", "summary": "", "time_of_day": "", "ambience": "", "characters": [""], "lines": [{"kind": "narration", "speaker": "", "text": "", "direction": "", "source_ref": ""}], "shots": [{"description": "", "prompt": "", "lines": [0], "characters": [""], "camera": {"size": "wide", "move": "push"}}]}]}',
  ].filter(Boolean).join('\n\n');
}

export type BreakdownMode = 'auto' | 'model' | 'layout';

export interface Breakdown { draft: DraftScript; via: 'model' | 'layout'; model?: string; note?: string; costUsd?: number }

/** Breaks a script into a draft: with the connected model when there is one (and the mode allows), else by layout. */
export async function breakdown(sql: Sql, env: Env, o: {
  text: string; mode: BreakdownMode; workspaceId: string; projectId: string; userId: string; projectName: string; narrationOnly: boolean; characters: string[];
}): Promise<Breakdown> {
  const layout = () => {
    const d = parsePlainScript(o.text, { characters: o.characters, fallbackTitle: o.projectName });
    return d;
  };
  const llm = o.mode === 'layout' ? null : await connectedLlm(env);
  if (!llm) {
    if (o.mode === 'model') throw Object.assign(new Error('No model is connected. Connect one in Settings, Accounts, or break the script by its layout.'), { status: 409, code: 'no_model' });
    return { draft: withShots(layout(), o.characters), via: 'layout' };
  }
  const job = await runJob(sql, env, {
    workspaceId: o.workspaceId, projectId: o.projectId, userId: o.userId, capability: 'llm',
    request: { system: breakdownPrompt(o), prompt: `The script:\n\n${o.text}`, maxTokens: 32000, purpose: 'script_breakdown' },
  });
  const draft = job.status === 'succeeded' ? parseModelBreakdown(job.text ?? '') : null;
  if (!draft) {
    const why = job.status === 'failed' ? job.error : job.status === 'refused' ? job.message : 'The model did not answer in the expected form.';
    return { draft: withShots(layout(), o.characters), via: 'layout', note: `${llm.model} could not break the script down (${why}), so Noor used the script's layout.` };
  }
  if (!draft.title) draft.title = o.projectName;
  return { draft: withShots(draft, o.characters), via: 'model', model: llm.model, costUsd: job.status === 'succeeded' ? job.costUsd : 0 };
}

/** Plans shots for scenes that came without them. */
export function withShots(d: DraftScript, characters: string[]): DraftScript {
  for (const s of d.scenes) if (!s.shots.length) s.shots = planShots(s, characters);
  return d;
}

// ---- saving a draft as the next script version

export interface SavedScript { scriptId: string; version: number; scenes: number; lines: number; shots: number; continuity: ContinuitySummary | null }

export async function saveDraft(sql: Sql, o: { projectId: string; workspaceId: string; language: string; draft: DraftScript; sourceRef?: string }): Promise<SavedScript> {
  const chars = await sql<{ id: string; name: string }[]>`SELECT id, name FROM characters WHERE workspace_id = ${o.workspaceId}`;
  const byName = (n: string) => {
    const k = n.trim().toLowerCase();
    if (!k) return null;
    return chars.find(c => c.name.toLowerCase() === k) ?? chars.find(c => c.name.toLowerCase().split(/\s+/)[0] === k.split(/\s+/)[0]) ?? null;
  };
  return sql.begin(async tx => {
    // One import at a time per project: the next version number is read under the lock.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`script:${o.projectId}`}))`;
    const [prior] = await tx<{ id: string; language: string }[]>`SELECT id, language FROM current_scripts WHERE project_id = ${o.projectId}`;
    const [{ next }] = await tx<{ next: number }[]>`SELECT coalesce(max(version), 0) + 1 AS next FROM scripts WHERE project_id = ${o.projectId}`;
    await tx`UPDATE scripts SET status = 'superseded' WHERE project_id = ${o.projectId} AND status <> 'superseded'`;
    const [script] = await tx<{ id: string }[]>`
      INSERT INTO scripts (project_id, version, title, status, language, logline, source_ref)
      VALUES (${o.projectId}, ${next}, ${o.draft.title.slice(0, 200)}, 'draft', ${o.language}, ${o.draft.logline.slice(0, 600)}, ${o.sourceRef ?? ''})
      RETURNING id`;
    let nLines = 0, nShots = 0;
    for (const [i, s] of o.draft.scenes.entries()) {
      const castIds = [...new Set(s.characters.map(byName).filter(Boolean).map(c => c!.id))];
      const spokenMs = s.lines.reduce((t, l) => { const ms = estimateLineMs(l.kind, l.text); return t + (ms ? ms + TIMING.air : 0); }, 0);
      const [scene] = await tx<{ id: string }[]>`
        INSERT INTO scenes (script_id, number, title, slug, summary, time_of_day, ambience, character_ids, target_duration_s)
        VALUES (${script.id}, ${i + 1}, ${s.title.slice(0, 200)}, ${s.slug.slice(0, 200)}, ${s.summary.slice(0, 1000)}, ${s.time_of_day.slice(0, 60)},
                ${s.ambience.slice(0, 600)}, ${castIds}::uuid[], ${spokenMs ? Math.max(3, Math.round(spokenMs / 1000)) : null})
        RETURNING id`;
      const lineIds: string[] = [];
      for (const [j, l] of s.lines.entries()) {
        const speaker = l.kind === 'dialogue' ? byName(l.speaker) : null;
        const [row] = await tx<{ id: string }[]>`
          INSERT INTO lines (scene_id, ord, kind, speaker_character_id, speaker_label, text, direction, source_ref)
          VALUES (${scene.id}, ${(j + 1) * 10}, ${l.kind}, ${speaker?.id ?? null}, ${l.speaker.slice(0, 80)}, ${l.text.slice(0, 4000)},
                  ${l.direction.slice(0, 300)}, ${(l.kind === 'recitation' ? l.source_ref || REFERENCE_NEEDED : l.source_ref).slice(0, 80)})
          RETURNING id`;
        lineIds.push(row.id);
      }
      nLines += lineIds.length;
      for (const [k, sh] of s.shots.entries()) {
        const covered = sh.lines.map(n => lineIds[n]).filter(Boolean);
        const shotMs = sh.lines.reduce((t, n) => t + (s.lines[n] ? estimateLineMs(s.lines[n].kind, s.lines[n].text) : 0), 0);
        const castIdsShot = [...new Set(sh.characters.map(byName).filter(Boolean).map(c => c!.id))];
        await tx`
          INSERT INTO shots (project_id, scene_id, number, line_ids, description, prompt, camera, character_ids, duration_ms, motion, status)
          VALUES (${o.projectId}, ${scene.id}, ${`${i + 1}.${k + 1}`}, ${covered}::uuid[], ${sh.description.slice(0, 600)}, ${sh.prompt.slice(0, 1500)},
                  ${tx.json(sh.camera as never)}, ${castIdsShot}::uuid[], ${Math.max(TIMING.minShot, shotMs + TIMING.air)},
                  ${tx.json({ type: 'ken_burns', params: { move: sh.camera.move ?? 'push' } } as never)}, 'planned')`;
        nShots++;
      }
    }
    const continuity = prior?.language === o.language
      ? await carryForward(tx, prior.id, script.id, o.projectId, o.workspaceId, o.language)
      : null;
    return { scriptId: script.id, version: next, scenes: o.draft.scenes.length, lines: nLines, shots: nShots, continuity };
  }) as Promise<SavedScript>;
}

// ---- writing a script back as text

interface TextScene { number: number; title: string; slug: string; ambience: string; lines: { kind: string; speaker: string; text: string; direction: string; source_ref: string }[] }

/** The script in the layout parsePlainScript reads, so it can be edited as text and imported as the next version. */
export function scriptToText(s: { title: string; logline: string }, scenes: TextScene[]): string {
  const out: string[] = [];
  if (s.title) out.push(`Title: ${s.title}`);
  if (s.logline) out.push(`Logline: ${s.logline}`);
  for (const sc of scenes) {
    out.push('', `## ${sc.title || `Scene ${sc.number}`}`);
    if (sc.slug) out.push(SLUG_RE.test(sc.slug) ? sc.slug : `INT. ${sc.slug}`);
    if (sc.ambience) out.push(`AMBIENCE: ${sc.ambience}`);
    out.push('');
    for (const l of sc.lines) {
      const dir = l.direction ? ` (${l.direction})` : '';
      switch (l.kind) {
        case 'dialogue': out.push(`${(l.speaker || 'SOMEONE').toUpperCase()}${dir}: ${l.text}`); break;
        case 'recitation': out.push(`RECITATION (${l.source_ref})${l.text ? `: ${l.text}` : ''}`); break;
        case 'sfx_cue': out.push(`[SFX: ${l.text}]`); break;
        case 'music_cue': out.push(`[MUSIC: ${l.text}]`); break;
        case 'on_screen_text': out.push(`[ON SCREEN: ${l.text}]`); break;
        default: out.push(dir ? `NARRATOR${dir}: ${l.text}` : l.text);
      }
      if (l.kind === 'narration' && !dir) out.push('');
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
