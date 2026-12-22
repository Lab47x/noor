// Upgrading a Noor that still had rules of its own: 0006 removes them and keeps what people chose or wrote.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/server/database';
import { NO_RULES, RuleOverridesSchema, RuleSetSchema } from '../src/shared/rules';

const from = path.resolve(__dirname, '../db/migrations');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-upgrade-'));
let pg: PGlite;

// The presets Noor used to add to every workspace.
const OPEN = { depiction_default: 'full', depiction_notes: ['Full depiction for every character, faces and lip sync included.'], music: 'generated', source_review: { enabled: false, approvers: [] }, gates: ['script_lock', 'cast_style', 'final'], narration_only: false, lip_sync: true };
const QURAN = { depiction_default: 'no_face', depiction_notes: ['Prophets appear only as light.', 'Companions are never shown.', 'Other people: no face unless their character sheet says otherwise.'], music: 'none', source_review: { enabled: true, approvers: [] }, gates: ['sources', 'script_lock', 'cast_style', 'board', 'final'], narration_only: true, lip_sync: false };
const DOCUMENTARY = { depiction_default: 'full', depiction_notes: ['Real people only from licensed footage or stills.'], music: 'imported', source_review: { enabled: true, approvers: [] }, gates: ['sources', 'script_lock', 'final'], narration_only: true, lip_sync: false };

const rows = async <T>(q: string, args: unknown[] = []) => (await pg.query<T>(q, args)).rows;
const one = async <T>(q: string, args: unknown[] = []) => (await rows<T>(q, args))[0];

beforeAll(async () => {
  const files = fs.readdirSync(from).filter(f => f.endsWith('.sql')).sort();
  const copy = (f: string) => fs.copyFileSync(path.join(from, f), path.join(dir, f));
  files.filter(f => f < '0006').forEach(copy);
  pg = new PGlite('memory://');
  await migrate(pg, dir);

  const { id: user } = await one<{ id: string }>(`INSERT INTO users (email, display_name) VALUES ('sam@example.com', 'Sam') RETURNING id`);
  const { id: ws } = await one<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Sam studio', 'sam-studio') RETURNING id`);
  await pg.query(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, user]);
  const preset = async (slug: string, name: string, rules: object, is_default = false) => (await one<{ id: string }>(
    `INSERT INTO rule_presets (workspace_id, slug, name, description, is_default, rules) VALUES ($1, $2, $3, '', $4, $5) RETURNING id`, [ws, slug, name, is_default, rules])).id;
  await preset('open-fiction', 'Open fiction', OPEN, true);
  const quran = await preset('narrated-quran-story', 'Narrated Quran story', QURAN);
  await preset('documentary', 'Documentary', { ...DOCUMENTARY, music: 'none' }); // changed by hand, so it stays
  const project = (key: string, overrides: object) => pg.query(
    `INSERT INTO projects (workspace_id, key, name, rule_preset_id, rule_overrides) VALUES ($1, $2, $2, $3, $4)`, [ws, key, quran, overrides]);
  await project('CAVE', {});
  await project('SEA', { depiction_notes: ['Only the sea.'], music: 'imported' });

  files.filter(f => f >= '0006').forEach(copy);
  await migrate(pg, dir);
}, 60_000);

afterAll(async () => {
  await pg?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('upgrading to 0006', () => {
  it('drops an unused built-in preset, keeps the ones in use or changed, and adds an empty default', async () => {
    const presets = await rows<{ name: string; is_default: boolean; rules: unknown }>('SELECT name, is_default, rules FROM rule_presets ORDER BY name');
    expect(presets.map(p => [p.name, p.is_default])).toEqual([['Documentary', false], ['My rules', true], ['Narrated Quran story', false]]);
    expect(presets[1].rules).toEqual(NO_RULES);
    for (const p of presets) expect(RuleSetSchema.parse(p.rules)).toEqual(p.rules);
  });

  it('keeps what a project was set up with as rules people can edit, recordings only and silence around recitation included', async () => {
    const of = async (key: string) => RuleSetSchema.parse((await one<{ rules: unknown }>(
      `SELECT e.rules FROM project_effective_rules e JOIN projects p ON p.id = e.project_id WHERE p.key = $1`, [key])).rules);
    expect(await of('CAVE')).toMatchObject({ custom: QURAN.depiction_notes, music: 'none', depiction_default: 'no_face', recitation: 'recorded', recitation_quiet: true, gates: QURAN.gates });
    expect(await of('SEA')).toMatchObject({ custom: ['Only the sea.'], music: 'imported', depiction_default: 'no_face', recitation: 'recorded', recitation_quiet: true });
    const { rule_overrides } = await one<{ rule_overrides: unknown }>(`SELECT rule_overrides FROM projects WHERE key = 'SEA'`);
    expect(RuleOverridesSchema.parse(rule_overrides)).toEqual({ custom: ['Only the sea.'], music: 'imported' });
  });

  it('each project chooses from there: an existing one can allow AI voice, and a new one starts with it allowed', async () => {
    const recordingsOnly = async (key: string) => (await one<{ r: boolean }>('SELECT noor_recordings_only(id) AS r FROM projects WHERE key = $1', [key])).r;
    expect(await recordingsOnly('CAVE')).toBe(true);
    await pg.query(`UPDATE projects SET rule_overrides = '{"recitation":"any"}' WHERE key = 'CAVE'`);
    expect(await recordingsOnly('CAVE')).toBe(false);
    expect(await recordingsOnly('SEA')).toBe(true);
    await pg.query(`INSERT INTO projects (workspace_id, key, name, rule_preset_id) SELECT workspace_id, 'NEW', 'New', id FROM rule_presets WHERE is_default`);
    expect(await recordingsOnly('NEW')).toBe(false);
  });

  it('no agent is told a rule of Noor\'s', async () => {
    const agents = await rows<{ slug: string; text: string }>(`SELECT slug, description || ' ' || system_prompt AS text FROM agent_definitions`);
    expect(agents.length).toBeGreaterThan(5);
    for (const a of agents) expect(a.text, a.slug).not.toMatch(/never (generate|create|voice|make)|recitation is never|AI never/i);
  });
});
