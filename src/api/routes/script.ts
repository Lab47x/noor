// Script to scenes: import a script (written or pasted), edit scenes and lines by hand, edit and redraw shots.
import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { holdBack, setAsideFor } from '../assets';
import { fail, json, projectAccess, type AppEnv, type Ctx } from '../context';
import { outcomeStatus } from '../jobs';
import { loadRules, workspaceMedia } from '../queries';
import { holdScript } from '../workingScript';
import type { Tx } from '../context';
import { drawShot } from '../runner';
import { LINE_KINDS, REFERENCE_NEEDED, breakdown, saveDraft, scriptToText } from '../script';

export const script = new Hono<AppEnv>();

const MAX_SCRIPT_CHARS = 200_000;

/** The script a scene, line or shot belongs to, checked for an editor who may change it. */
export async function editable(c: Ctx, kind: 'scene' | 'line' | 'shot', id: string, o: { allowLocked?: boolean } = {}) {
  if (!UUID_RE.test(id)) fail(404, `${kind === 'line' ? 'Line' : kind === 'scene' ? 'Scene' : 'Shot'} not found`);
  const sql = c.get('sql');
  const rows = kind === 'line'
    ? await sql<Row[]>`SELECT l.id, l.scene_id, s.id AS script_id, s.project_id, s.status, (cs.id IS NOT NULL) AS current
        FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN scripts s ON s.id = sc.script_id LEFT JOIN current_scripts cs ON cs.id = s.id WHERE l.id = ${id}`
    : kind === 'scene'
      ? await sql<Row[]>`SELECT sc.id, sc.id AS scene_id, s.id AS script_id, s.project_id, s.status, (cs.id IS NOT NULL) AS current
          FROM scenes sc JOIN scripts s ON s.id = sc.script_id LEFT JOIN current_scripts cs ON cs.id = s.id WHERE sc.id = ${id}`
      : await sql<Row[]>`SELECT sh.id, sh.scene_id, s.id AS script_id, s.project_id, s.status, (cs.id IS NOT NULL) AS current
          FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id JOIN scripts s ON s.id = sc.script_id LEFT JOIN current_scripts cs ON cs.id = s.id WHERE sh.id = ${id}`;
  const r = rows[0];
  if (!r) fail(404, `${kind === 'line' ? 'Line' : kind === 'scene' ? 'Scene' : 'Shot'} not found`);
  const p = await projectAccess(c, r!.project_id, 'editor');
  if (!r!.current) fail(409, 'This belongs to an earlier version of the script.', 'old_version');
  if (r!.status === 'locked' && !o.allowLocked) fail(409, 'The script is locked. Import it again as a new version to change its words.', 'script_locked');
  return { ...r!, project: p };
}
interface Row { id: string; scene_id: string; script_id: string; project_id: string; status: string; current: boolean }

// The script can be approved or replaced between the initial access check and the write.
async function checkDraft(tx: Tx, r: Row, soundOnly = false) {
  await holdScript(tx, r.project_id);
  const [current] = await tx`SELECT id, status FROM current_scripts WHERE project_id = ${r.project_id}`;
  if (current?.id !== r.script_id) fail(409, 'This draft was replaced.', 'old_version');
  if (!soundOnly && current.status === 'locked') fail(409, 'This draft has been locked.', 'script_locked');
}

/** The working script as text, in the layout the import reads back. */
script.get('/projects/:id/script/text', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const [s] = await sql<{ id: string; version: number; title: string; logline: string; status: string }[]>`
    SELECT id, version, title, logline, status FROM current_scripts WHERE project_id = ${p.id}`;
  if (!s) return c.json({ text: '', version: null, status: null });
  const scenes = await sql<{ number: number; title: string; slug: string; ambience: string; lines: { kind: string; speaker: string; text: string; direction: string; source_ref: string }[] }[]>`
    SELECT sc.number, sc.title, sc.slug, sc.ambience,
      coalesce((SELECT json_agg(json_build_object('kind', l.kind, 'speaker', l.speaker_label, 'text', l.text, 'direction', l.direction, 'source_ref', l.source_ref) ORDER BY l.ord)
                FROM lines l WHERE l.scene_id = sc.id), '[]') AS lines
    FROM scenes sc WHERE sc.script_id = ${s.id} ORDER BY sc.number`;
  return c.json({ text: scriptToText(s, scenes), version: s.version, status: s.status });
});

const ImportBody = z.object({
  text: z.string().max(MAX_SCRIPT_CHARS),
  mode: z.enum(['auto', 'model', 'layout']).default('auto'),
  replace_locked: z.boolean().optional(),
});

/** Breaks a script into scenes, lines and shots and saves it as the next version. Earlier versions stay, superseded. */
script.post('/projects/:id/script/import', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, ImportBody);
  if (!b.text.trim()) fail(422, 'Write or paste the script first.', 'empty_script');
  const sql = c.get('sql'), user = c.get('user');
  const [cur] = await sql<{ version: number; status: string }[]>`SELECT version, status FROM current_scripts WHERE project_id = ${p.id}`;
  if (cur?.status === 'locked' && !b.replace_locked) {
    fail(409, `Version ${cur.version} is locked. Importing makes version ${cur.version + 1} as a new draft, and version ${cur.version} stays in the history.`, 'script_locked');
  }
  const [proj] = await sql<{ name: string; source_language: string }[]>`SELECT name, source_language FROM projects WHERE id = ${p.id}`;
  const rules = await loadRules(sql, p.id);
  // The workspace's characters, plus the speakers the working script already has, so a script edited as text reads
  // its speakers back even in a script without capitals (Arabic, Chinese) where NAME: cannot be told by its case.
  const characters = (await sql<{ name: string }[]>`
    SELECT name FROM characters WHERE workspace_id = ${p.workspace_id}
    UNION
    SELECT DISTINCT l.speaker_label FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${p.id} AND l.kind = 'dialogue' AND btrim(l.speaker_label) <> ''
    ORDER BY 1`).map(r => r.name);
  let result;
  try {
    result = await breakdown(sql, c.env, {
      text: b.text, mode: b.mode, workspaceId: p.workspace_id, projectId: p.id, userId: user.id,
      projectName: proj.name, rules, characters,
    });
  } catch (e) {
    const err = e as Error & { status?: number; code?: string };
    if (err.code === 'no_model') fail(409, err.message, 'no_model');
    throw e;
  }
  const saved = await saveDraft(sql, { projectId: p.id, workspaceId: p.workspace_id, language: proj.source_language, draft: result.draft });
  const how = result.via === 'model' ? `broken down by ${result.model}` : 'broken down by its layout';
  const recitations = result.draft.scenes.flatMap(s => s.lines).filter(l => l.kind === 'recitation');
  const unnamed = recitations.filter(l => l.source_ref === REFERENCE_NEEDED).length;
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, body)
            VALUES (${p.id}, 'system', ${`${user.display_name} imported the script as version ${saved.version}: ${saved.scenes} scene${saved.scenes === 1 ? '' : 's'}, ${saved.lines} lines and ${saved.shots} shots, ${how}.${recitations.length ? ` ${recitations.length} recitation line${recitations.length === 1 ? ' needs' : 's need'} a ${rules.recitation === 'recorded' ? 'recording' : 'voice or a recording'}${unnamed ? ` (${unnamed} without a reference yet)` : ''}.` : ''}`})`;
  return c.json({ ...saved, via: result.via, model: result.model ?? null, note: result.note ?? null, recitations: recitations.length }, 201);
});

const ScenePatch = z.object({
  title: z.string().trim().max(200).optional(),
  slug: z.string().trim().max(200).optional(),
  summary: z.string().trim().max(1000).optional(),
  time_of_day: z.string().trim().max(60).optional(),
  ambience: z.string().trim().max(600).optional(),
});

script.patch('/scenes/:id', async c => {
  const r = await editable(c, 'scene', c.req.param('id'), { allowLocked: true });
  const b = await json(c, ScenePatch);
  const sql = c.get('sql');
  // The ambience is sound design, so it can change on a locked script; the words cannot.
  if (r.status === 'locked' && (b.title !== undefined || b.slug !== undefined || b.summary !== undefined || b.time_of_day !== undefined)) {
    fail(409, 'The script is locked. Only the scene ambience can change.', 'script_locked');
  }
  await sql.begin(async tx => {
    await checkDraft(tx, r, Object.keys(b).every(k => k === 'ambience'));
    await tx`UPDATE scenes SET
      title = coalesce(${b.title ?? null}, title), slug = coalesce(${b.slug ?? null}, slug), summary = coalesce(${b.summary ?? null}, summary),
      time_of_day = coalesce(${b.time_of_day ?? null}, time_of_day), ambience = coalesce(${b.ambience ?? null}, ambience)
      WHERE id = ${r.id}`;
  });
  return c.json({ ok: true });
});

const LineFields = {
  kind: z.enum(LINE_KINDS).optional(),
  speaker: z.string().trim().max(80).optional(),
  text: z.string().trim().max(4000).optional(),
  direction: z.string().trim().max(300).optional(),
  source_ref: z.string().trim().max(80).optional(),
};

async function speakerId(c: Ctx, workspaceId: string, name: string | undefined): Promise<string | null | undefined> {
  if (name === undefined) return undefined;
  if (!name) return null;
  const [ch] = await c.get('sql')<{ id: string }[]>`SELECT id FROM characters WHERE workspace_id = ${workspaceId} AND lower(name) = lower(${name}) LIMIT 1`;
  return ch?.id ?? null;
}

script.patch('/lines/:id', async c => {
  const r = await editable(c, 'line', c.req.param('id'));
  const b = await json(c, z.object(LineFields));
  const sql = c.get('sql');
  const [line] = await sql<{ kind: string; text: string; source_ref: string }[]>`SELECT kind, text, source_ref FROM lines WHERE id = ${r.id}`;
  const kind = b.kind ?? line.kind;
  const ref = b.source_ref ?? line.source_ref;
  if (kind === 'recitation' && !ref) fail(422, 'A recitation line names what is recited, for example 18:25.', 'needs_reference');
  if (line.kind === 'recitation' && kind !== 'recitation') {
    const [rec] = await sql`SELECT 1 FROM assets WHERE line_id = ${r.id} AND kind = 'audio_recitation' AND license <> 'generated' LIMIT 1`;
    if (rec) fail(409, 'This line has a recitation recording, so it stays a recitation line.', 'has_recording');
  }
  const sid = await speakerId(c, r.project.workspace_id, b.speaker);
  const changedWords = (b.text !== undefined && b.text !== line.text) || kind !== line.kind;
  // A recitation recording belongs to its reference: a new reference needs a new recording.
  const changedRef = kind === 'recitation' && line.kind === 'recitation' && ref !== line.source_ref;
  let rerecord = false;
  const revoiced = await sql.begin(async tx => {
    await checkDraft(tx, r);
    await tx`UPDATE lines SET kind = ${kind}, text = coalesce(${b.text ?? null}, text), direction = coalesce(${b.direction ?? null}, direction),
               source_ref = ${ref}, speaker_label = coalesce(${b.speaker ?? null}, speaker_label),
               speaker_character_id = ${sid === undefined ? tx`speaker_character_id` : sid}
             WHERE id = ${r.id}`;
    if (changedRef) {
      rerecord = (await holdBack(tx, { lineId: r.id, kind: 'audio_recitation' })) > 0;
    }
    // A voice made from the old words no longer matches: it is set aside so the next voice pass voices the line again.
    if (!changedWords) return 0;
    return (await setAsideFor(tx, { lineId: r.id, kind: 'audio_voice' }))
      + (await setAsideFor(tx, { lineId: r.id, kind: 'audio_recitation', generatedOnly: true }));
  });
  return c.json({ ok: true, revoice: revoiced > 0, rerecord });
});

script.post('/scenes/:id/lines', async c => {
  const r = await editable(c, 'scene', c.req.param('id'));
  const b = await json(c, z.object({ ...LineFields, kind: z.enum(LINE_KINDS), after_id: z.string().regex(UUID_RE).nullable().optional() }));
  if (b.kind === 'recitation' && !b.source_ref) fail(422, 'A recitation line names what is recited, for example 18:25.', 'needs_reference');
  if (b.kind !== 'recitation' && !b.text) fail(422, 'Write the line first.', 'empty_line');
  const sql = c.get('sql');
  const sid = await speakerId(c, r.project.workspace_id, b.speaker);
  const id = await sql.begin(async tx => {
    await checkDraft(tx, r);
    let rows: { id: string; ord: number }[] = await tx<{ id: string; ord: number }[]>`SELECT id, ord FROM lines WHERE scene_id = ${r.id} ORDER BY ord FOR UPDATE`;
    const at = b.after_id ? rows.findIndex(x => x.id === b.after_id) : -1;
    if (b.after_id && at < 0) fail(422, 'That line is not in this scene');
    let prev = at >= 0 ? rows[at].ord : 0;
    let next = rows[at + 1]?.ord ?? prev + 20;
    if (next - prev < 2) {
      // No room between the two: number the scene's lines 10, 20, 30... again (in two steps, as ord is unique).
      await tx`UPDATE lines SET ord = -ord - 1 WHERE scene_id = ${r.id}`;
      for (const [i, x] of rows.entries()) await tx`UPDATE lines SET ord = ${(i + 1) * 10} WHERE id = ${x.id}`;
      rows = rows.map((x, i) => ({ ...x, ord: (i + 1) * 10 }));
      prev = at >= 0 ? rows[at].ord : 0;
      next = rows[at + 1]?.ord ?? prev + 20;
    }
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO lines (scene_id, ord, kind, speaker_character_id, speaker_label, text, direction, source_ref)
      VALUES (${r.id}, ${Math.floor((prev + next) / 2)}, ${b.kind}, ${sid ?? null}, ${b.speaker ?? ''}, ${b.text ?? ''}, ${b.direction ?? ''}, ${b.source_ref ?? ''})
      RETURNING id`;
    return row.id;
  });
  return c.json({ id }, 201);
});

script.delete('/lines/:id', async c => {
  const r = await editable(c, 'line', c.req.param('id'));
  const sql = c.get('sql');
  const [rec] = await sql`SELECT 1 FROM assets WHERE line_id = ${r.id} AND kind = 'audio_recitation' AND license <> 'generated' LIMIT 1`;
  if (rec) fail(409, 'This line has a recitation recording. It stays in the script.', 'has_recording');
  await sql.begin(async tx => {
    await checkDraft(tx, r);
    await tx`UPDATE shots SET line_ids = array_remove(line_ids, ${r.id}::uuid) WHERE scene_id = ${r.scene_id}`;
    await tx`DELETE FROM lines WHERE id = ${r.id}`;
  });
  return c.json({ ok: true });
});

const ShotPatch = z.object({
  description: z.string().trim().max(600).optional(),
  prompt: z.string().trim().max(1500).optional(),
  camera: z.object({ size: z.string().max(30).optional(), move: z.enum(['push', 'pull', 'pan-l', 'pan-r', 'static', 'tilt']).optional() }).optional(),
});

/** Shot prompts and framing are storyboard work, so they can change on a locked script. */
script.patch('/shots/:id', async c => {
  const r = await editable(c, 'shot', c.req.param('id'), { allowLocked: true });
  const b = await json(c, ShotPatch);
  const sql = c.get('sql');
  await sql`UPDATE shots SET description = coalesce(${b.description ?? null}, description), prompt = coalesce(${b.prompt ?? null}, prompt),
              camera = ${b.camera ? sql`camera || ${sql.json(b.camera as never)}` : sql`camera`},
              motion = ${b.camera?.move
                ? sql`motion || jsonb_build_object('type', coalesce(motion->>'type', 'ken_burns'),
                        'params', coalesce(motion->'params', '{}'::jsonb) || jsonb_build_object('move', ${b.camera.move}::text))`
                : sql`motion`}
            WHERE id = ${r.id}`;
  return c.json({ ok: true });
});

/** Draws new keyframe candidates for one shot, as many as the workspace asks for. */
script.post('/shots/:id/draw', async c => {
  const r = await editable(c, 'shot', c.req.param('id'), { allowLocked: true });
  const sql = c.get('sql'), user = c.get('user');
  const [sh] = await sql<{ id: string; number: string; prompt: string; description: string; character_ids: string[] }[]>`
    SELECT id, number, prompt, description, character_ids FROM shots WHERE id = ${r.id}`;
  const media = await workspaceMedia(sql, r.project.workspace_id);
  const out = await drawShot(sql, c.env, sh, { workspaceId: r.project.workspace_id, projectId: r.project_id, userId: user.id, count: media.candidates });
  return c.json(out, outcomeStatus(out));
});
