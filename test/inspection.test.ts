import { afterAll, beforeAll, expect, it } from 'vitest';
import { keepAsset } from '../src/api/assets';
import type { Sql } from '../src/api/context';
import { createThread } from '../src/api/threadLifecycle';
import { scriptedProviders } from './fakes';
import { api, db, makeEnv, resetDb } from './helpers';

const sql = db() as Sql;
const env = makeEnv({ SQL: sql });
let projectId: string, workspaceId: string, user: { id: string; display_name: string };
const path = (id: string) => '/api/threads/' + id + '/inspection';

beforeAll(async () => {
  await resetDb();
  const [project] = await sql`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`;
  projectId = project.id;
  workspaceId = project.workspace_id;
  [user] = await sql<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE email = 'abu@example.com'`;
});
afterAll(() => sql.end());

async function start(type: 'script' | 'storyboard' | 'edit') {
  const t = await createThread(sql, { projectId, type, title: 'The coastline', brief: 'Keep the sea dark.', startedBy: { kind: 'user', user } });
  if (!t.ok) throw new Error(t.message);
  return t.id;
}

it('limits inspection to project editors and reads legacy decisions and expenses without launching jobs', async () => {
  const [t] = await sql`SELECT id FROM threads WHERE project_id = ${projectId} AND number = 3`;
  expect((await api(env, 'GET', path(t.id), undefined, 'maryam@example.com')).status).toBe(403);
  expect((await api(env, 'GET', path(t.id), undefined, 'hana@example.com')).status).toBe(404);
  expect((await api(env, 'GET', path('bad-id'))).status).toBe(404);
  const result = await api(env, 'GET', path(t.id));
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(result.data).toMatchObject({ ref: 'LHK-3', passes: [], current: { revision: 1 } });
  expect(result.data.jobs).toMatchObject([{ provider: 'stub', recorded: 18, loaded_reference_ids: null }]);
  expect(result.data.decisions).toMatchObject([{ question: expect.stringContaining('Lock script'), status: 'pending' }]);
});

it('keeps the actual prompt and answer attached to the pass even as the current brief changes', async () => {
  const id = await start('script');
  const model = makeEnv({ SQL: sql, PROVIDERS: scriptedProviders({ llm: {
    id: 'fake', capability: 'llm', model: 'test', estimate: () => 0.001,
    async run() { return { status: 'succeeded', costUsd: 0.0007, outputs: [
      { kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: 'A cold evening by the sea.' },
    ] }; },
  } }) });
  const url = '/api/threads/' + id;
  const job = await api(model, 'POST', url + '/run');
  expect(job.status).toBe(200);
  await api(model, 'POST', url + '/transition', { action: 'request_changes', note: 'Hide the beam.' });
  const { data } = await api(model, 'GET', path(id));
  expect(data.current).toMatchObject({ revision: 2, effective_brief: expect.stringContaining('Hide the beam.') });
  expect(data.passes).toMatchObject([{ revision: 1, effective_brief: 'Keep the sea dark.', job_ids: [job.data.outcomes[0].jobId] }]);
  expect(data.jobs).toMatchObject([{ model_id: 'test', estimate: 0.001, recorded: 0.0007, answer: 'A cold evening by the sea.' }]);
  expect(data.jobs[0].prompt).toContain('Keep the sea dark.');
  expect(data.jobs[0].prompt).not.toContain('Hide the beam.');
  expect(data.decisions[0]).toMatchObject({ question: 'Hide the beam.', person: user.display_name });
});

it('records adapter order, repeated inputs, skipped slots, takes and camera versions without raw requests or storage paths', async () => {
  const thread = await start('storyboard');
  const [shot] = await sql`SELECT id FROM current_shots WHERE project_id = ${projectId} AND number = '1.1'`;
  const save = (value: number, mime = 'image/png') => keepAsset(sql, env.MEDIA, { workspaceId, projectId,
    kind: 'image', role: 'character_sheet', body: new Uint8Array([value]), mime, status: 'selected',
    provenance: { private_key: 'hidden-key' }, license: 'generated' });
  const first = await save(1), second = await save(2), skipped = await save(3, 'image/svg+xml');
  const refs = [second.id, skipped.id, first.id, second.id];
  let actual: number[] = [];
  const local = makeEnv({ SQL: sql, MEDIA: env.MEDIA, PROVIDERS: scriptedProviders({ image: {
    id: 'fake', capability: 'image', model: 'fake-image', estimate: () => 0,
    async run(_input, ctx) {
      actual = (ctx?.refs || []).map(r => r.data[0]);
      return { status: 'succeeded', costUsd: 0, outputs: [{ kind: 'image', role: 'keyframe', mime: 'image/png', ext: 'png',
        body: new Uint8Array([9]), meta: { seed: 8, refs: 3, revised_prompt: 'Colder light' } }] };
    },
  } }) });
  const generated = await api(local, 'POST', '/api/jobs', {
    project_id: projectId, thread_id: thread, shot_id: shot.id, capability: 'image',
    request: { prompt: 'Blue light data:image/jpeg;base64,AAAA', refs, secret: 'hidden-key', loaded_reference_ids: [skipped.id] },
  });
  expect(generated.status).toBe(201);
  expect(actual).toEqual([2, 1, 2]);
  const [guide] = await sql`INSERT INTO shot_guide_revisions (shot_id, version, source, source_hash, settings, scene, media_hash)
    VALUES (${shot.id}, 1, '{}', 'shot', '{"preset":"camera_v1","lensMm":41,"move":"push","startFrame":6,"distance":45}',
      '{"fps":24,"frames":72}', 'media') RETURNING id`;
  await sql`INSERT INTO shot_guide_approvals (revision_id, approved_by) VALUES (${guide.id}, ${user.id})`;
  const { data } = await api(local, 'GET', path(thread));
  expect(data.jobs[0]).toMatchObject({ requested: refs, loaded_reference_ids: [second.id, first.id, second.id],
    shot_number: '1.1', prompt: 'Blue light [embedded file]', output_asset_ids: generated.data.assetIds });
  expect(data.assets).toContainEqual(expect.objectContaining({ id: generated.data.assetIds[0], seed: '8', revised_prompt: 'Colder light', ref_count: 3 }));
  expect(data.guides[0]).toMatchObject({ version: 1, frames: 72, settings: { lensMm: 41 }, approved_by: user.display_name });
  expect(JSON.stringify(data)).not.toMatch(/hidden-key|data:image|r2_key|\/image\/|interaction_id/);
});

it('retains the camera move and source that belonged to the export even if the board is changed', async () => {
  const thread = await start('edit');
  const picture = await keepAsset(sql, env.MEDIA, { workspaceId, projectId, kind: 'image', role: 'keyframe',
    mime: 'image/png', body: 'film', status: 'candidate', provenance: {}, license: 'generated' });
  const shot = { asset_id: picture.id, label: '1.1', start_ms: 0, duration_ms: 1500, move: 'pull' };
  const plan = { fps: 24, shots: [shot], subtitles: [{ text: 'private transcript' }] };
  await sql`INSERT INTO renders (project_id, thread_id, language, input_plan)
    VALUES (${projectId}, ${thread}, 'en', ${sql.json(plan)})`;
  const { data } = await api(env, 'GET', path(thread));
  expect(data.renders).toMatchObject([{ shots: [shot], fps: 24, outputs: [] }]);
  expect(data.assets[0].id).toBe(picture.id);
  expect(JSON.stringify(data)).not.toContain('private transcript');
});
