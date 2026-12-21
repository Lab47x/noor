// Database-level guarantees: these hold even if application code is wrong.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, resetDb } from './helpers';

const sql = db();

beforeAll(resetDb);
afterAll(() => sql.end());

async function ids() {
  const [cave] = await sql`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`;
  const [lhk] = await sql`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`;
  const [rec] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
                          WHERE cs.project_id = ${cave.id} AND l.kind = 'recitation' AND l.source_ref = '18:25'`;
  const [narr] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
                           WHERE cs.project_id = ${cave.id} AND l.kind = 'narration' LIMIT 1`;
  const [abu] = await sql`SELECT id FROM users WHERE email = 'abu@example.com'`;
  return { cave, lhk, rec: rec.id as string, narr: narr.id as string, abu: abu.id as string };
}

describe('a project that takes recordings only for recitation (database)', () => {
  it('rejects a recitation asset with a generated licence', async () => {
    const { cave, rec } = await ids();
    await expect(sql`
      INSERT INTO assets (workspace_id, project_id, kind, line_id, license)
      VALUES (${cave.workspace_id}, ${cave.id}, 'audio_recitation', ${rec}, 'generated')`).rejects.toThrow(/recordings_only/);
  });

  it('rejects generated voice audio attached to a recitation line', async () => {
    const { cave, rec } = await ids();
    await expect(sql`
      INSERT INTO assets (workspace_id, project_id, kind, line_id, license)
      VALUES (${cave.workspace_id}, ${cave.id}, 'audio_voice', ${rec}, 'generated')`).rejects.toThrow(/recordings_only/);
  });

  it('rejects speech, music and sound jobs that target a recitation line', async () => {
    const { cave, rec } = await ids();
    for (const cap of ['speech', 'sfx', 'voice_design']) {
      await expect(sql`
        INSERT INTO jobs (workspace_id, project_id, line_id, capability, provider, model_id, status)
        VALUES (${cave.workspace_id}, ${cave.id}, ${rec}, ${cap}, 'stub', 'x', 'running')`).rejects.toThrow(/recordings_only/);
    }
  });

  it('stores a refused attempt as an audit record', async () => {
    const { cave, rec } = await ids();
    const [j] = await sql`
      INSERT INTO jobs (workspace_id, project_id, line_id, capability, provider, model_id, status, error)
      VALUES (${cave.workspace_id}, ${cave.id}, ${rec}, 'speech', 'stub', 'x', 'refused', 'test') RETURNING status`;
    expect(j.status).toBe('refused');
  });

  it('cannot flip a refused job to running', async () => {
    const { cave, rec } = await ids();
    const [j] = await sql`
      INSERT INTO jobs (workspace_id, project_id, line_id, capability, provider, model_id, status)
      VALUES (${cave.workspace_id}, ${cave.id}, ${rec}, 'speech', 'stub', 'x', 'refused') RETURNING id`;
    await expect(sql`UPDATE jobs SET status = 'running' WHERE id = ${j.id}`).rejects.toThrow(/recordings_only/);
  });

  it('a speech job must name a narration or dialogue line', async () => {
    const { cave, narr } = await ids();
    await expect(sql`
      INSERT INTO jobs (workspace_id, project_id, capability, provider, model_id, status)
      VALUES (${cave.workspace_id}, ${cave.id}, 'speech', 'stub', 'x', 'running')`).rejects.toThrow(/speech_needs_line/);
    const [ok] = await sql`
      INSERT INTO jobs (workspace_id, project_id, line_id, capability, provider, model_id, status)
      VALUES (${cave.workspace_id}, ${cave.id}, ${narr}, 'speech', 'stub', 'x', 'running') RETURNING id`;
    expect(ok.id).toBeTruthy();
  });

  it('a missing recording blocks the render; a person recording unblocks it', async () => {
    const { cave, abu } = await ids();
    await expect(sql`INSERT INTO renders (project_id, language, status) VALUES (${cave.id}, 'ar', 'queued')`).rejects.toThrow(/render_blocked/);
    const blocked = await sql`INSERT INTO renders (project_id, language, status) VALUES (${cave.id}, 'ar', 'blocked') RETURNING id`;
    expect(blocked).toHaveLength(1);
    const missing = await sql`SELECT * FROM missing_recitations(${cave.id})`;
    expect(missing.map(m => m.source_ref)).toEqual(['18:25', '18:26']);
    for (const m of missing) {
      await sql`INSERT INTO assets (workspace_id, project_id, kind, line_id, license, status, created_by)
                VALUES (${cave.workspace_id}, ${cave.id}, 'audio_recitation', ${m.line_id}, 'user_recording', 'selected', ${abu})`;
    }
    const [r] = await sql`INSERT INTO renders (project_id, language, status) VALUES (${cave.id}, 'ar', 'queued') RETURNING status`;
    expect(r.status).toBe('queued');
  });

  it('a licensed import needs a credit', async () => {
    const { cave, rec } = await ids();
    await expect(sql`
      INSERT INTO assets (workspace_id, project_id, kind, line_id, license, status)
      VALUES (${cave.workspace_id}, ${cave.id}, 'audio_recitation', ${rec}, 'licensed_import', 'candidate')`).rejects.toThrow(/import_needs_credit/);
  });
});

describe('recitation is a setting (database)', () => {
  it('a project that allows any voice keeps, plays and renders generated recitation; recordings only sets it aside', async () => {
    const { lhk } = await ids();
    const [scene] = await sql`SELECT sc.id FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${lhk.id} LIMIT 1`;
    const [l] = await sql`INSERT INTO lines (scene_id, ord, kind, text, source_ref) VALUES (${scene.id}, 990, 'recitation', 'Some words', '18:25') RETURNING id`;
    const [job] = await sql`
      INSERT INTO jobs (workspace_id, project_id, line_id, capability, provider, model_id, status)
      VALUES (${lhk.workspace_id}, ${lhk.id}, ${l.id}, 'speech', 'stub', 'x', 'running') RETURNING id`;
    expect(job.id).toBeTruthy();
    await sql`INSERT INTO assets (workspace_id, project_id, kind, role, line_id, license, status)
              VALUES (${lhk.workspace_id}, ${lhk.id}, 'audio_recitation', 'recitation', ${l.id}, 'generated', 'selected')`;
    expect(await sql`SELECT * FROM missing_recitations(${lhk.id})`).toHaveLength(0);
    await sql`UPDATE projects SET rule_overrides = '{"recitation":"recorded"}' WHERE id = ${lhk.id}`;
    expect((await sql`SELECT * FROM missing_recitations(${lhk.id})`).map(m => m.source_ref)).toEqual(['18:25']);
    await expect(sql`INSERT INTO renders (project_id, language, status) VALUES (${lhk.id}, 'en', 'queued')`).rejects.toThrow(/render_blocked/);
    await sql`UPDATE projects SET rule_overrides = '{}' WHERE id = ${lhk.id}`;
    const [r] = await sql`INSERT INTO renders (project_id, language, status) VALUES (${lhk.id}, 'en', 'queued') RETURNING status`;
    expect(r.status).toBe('queued');
  });

  it('knows only the two settings', async () => {
    const { lhk } = await ids();
    await expect(sql`UPDATE projects SET rule_overrides = '{"recitation":"sung"}' WHERE id = ${lhk.id}`).rejects.toThrow(/projects_recitation_override_check/);
    await expect(sql`UPDATE rule_presets SET rules = rules || '{"recitation":"sung"}' WHERE workspace_id = ${lhk.workspace_id}`).rejects.toThrow(/rule_presets_recitation_check/);
  });
});

describe('content rules are per project', () => {
  it('music jobs follow the effective music setting', async () => {
    const { cave, lhk } = await ids();
    await expect(sql`
      INSERT INTO jobs (workspace_id, project_id, capability, provider, model_id, status)
      VALUES (${cave.workspace_id}, ${cave.id}, 'music', 'stub', 'x', 'running')`).rejects.toThrow(/music_not_enabled/);
    const [ok] = await sql`
      INSERT INTO jobs (workspace_id, project_id, capability, provider, model_id, status)
      VALUES (${lhk.workspace_id}, ${lhk.id}, 'music', 'stub', 'x', 'running') RETURNING id`;
    expect(ok.id).toBeTruthy();
    await sql`UPDATE projects SET rule_overrides = '{"music":"generated"}' WHERE id = ${cave.id}`;
    const [ok2] = await sql`
      INSERT INTO jobs (workspace_id, project_id, capability, provider, model_id, status)
      VALUES (${cave.workspace_id}, ${cave.id}, 'music', 'stub', 'x', 'running') RETURNING id`;
    expect(ok2.id).toBeTruthy();
    await sql`UPDATE projects SET rule_overrides = '{}' WHERE id = ${cave.id}`;
  });

  it('a project cannot use another workspace\'s preset', async () => {
    const { cave } = await ids();
    const [other] = await sql`SELECT rp.id FROM rule_presets rp JOIN workspaces w ON w.id = rp.workspace_id WHERE w.slug = 'tidewater' LIMIT 1`;
    await expect(sql`UPDATE projects SET rule_preset_id = ${other.id} WHERE id = ${cave.id}`).rejects.toThrow(/not in workspace/);
  });
});

describe('approvals and memory', () => {
  it('an answered decision must name the person who answered', async () => {
    const [d] = await sql`SELECT id FROM decisions WHERE status = 'pending' LIMIT 1`;
    await expect(sql`UPDATE decisions SET status = 'answered', answered_option = 0, answered_at = now() WHERE id = ${d.id}`)
      .rejects.toThrow(/decisions_check/);
  });

  it('only a person locks a script', async () => {
    const [s] = await sql`SELECT id FROM scripts WHERE status = 'in_review' LIMIT 1`;
    await expect(sql`UPDATE scripts SET status = 'locked' WHERE id = ${s.id}`).rejects.toThrow(/scripts_check/);
  });

  it('the coordinator writes memory only with a person\'s approval, and every write is versioned', async () => {
    const { cave, abu } = await ids();
    await expect(sql`
      INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind)
      VALUES (${cave.workspace_id}, ${cave.id}, 'notes.md', 'x', 'coordinator')`).rejects.toThrow(/memory_files_check/);
    const [f] = await sql`
      INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, approved_by_user_id)
      VALUES (${cave.workspace_id}, ${cave.id}, 'notes.md', 'one', 'coordinator', ${abu}) RETURNING id, version`;
    await sql`UPDATE memory_files SET content = 'two' WHERE id = ${f.id}`;
    const revs = await sql`SELECT version, content FROM memory_revisions WHERE file_id = ${f.id} ORDER BY version`;
    expect(revs.map(r => [r.version, r.content])).toEqual([[1, 'one'], [2, 'two']]);
  });

  it('numbers threads per project without reusing numbers', async () => {
    const { cave } = await ids();
    const [t] = await sql`INSERT INTO threads (project_id, type, title) VALUES (${cave.id}, 'general', 'next') RETURNING number`;
    expect(t.number).toBe(20);
  });
});
