// Settings, Media providers: the creator's Gemini and ElevenLabs keys (kept on this computer), and each workspace's
// choice of model for images, narration and sound. Keys go in, status lines come out; keys never do.
import { Hono } from 'hono';
import { z } from 'zod';
import {
  MEDIA_CAPABILITIES, MEDIA_KEY_IDS, MEDIA_MODELS, MediaChoiceSchema, MediaSettingsSchema, mediaSettings, modelInfo, parseChoice,
  type MediaKeyId, type MediaSettings,
} from '../../shared/media';
import { fail, json, workspaceAccess, type AppEnv } from '../context';
import type { MediaKeysService } from '../mediaKeys';
import { providerStatus } from '../providers/registry';

export const mediaProviders = new Hono<AppEnv>();

function service(c: { env: { MEDIA_KEYS?: MediaKeysService } }): MediaKeysService {
  if (!c.env.MEDIA_KEYS) fail(501, 'Media provider keys are set up in the Noor desktop app.', 'media_keys_unavailable');
  return c.env.MEDIA_KEYS!;
}

function keyId(raw: string): MediaKeyId {
  const r = z.enum(MEDIA_KEY_IDS).safeParse(raw);
  if (!r.success) fail(404, raw === 'openai_key' ? 'The OpenAI key is set in Settings, Accounts.' : 'No such key');
  return r.data!;
}

mediaProviders.get('/media/keys', async c => c.json({ keys: await service(c).overview() }));

mediaProviders.put('/media/keys/:id', async c => {
  const id = keyId(c.req.param('id'));
  const { key } = await json(c, z.object({ key: z.string().trim().min(8).max(512) }));
  return c.json(await service(c).setKey(id, key));
});

mediaProviders.post('/media/keys/:id/check', async c => c.json(await service(c).recheck(keyId(c.req.param('id')))));

mediaProviders.delete('/media/keys/:id', async c => {
  await service(c).removeKey(keyId(c.req.param('id')));
  return c.json({ ok: true });
});

mediaProviders.get('/media/voices', async c => {
  const keys = service(c);
  if (!keys.key('elevenlabs_key')) return c.json({ voices: [], needs_key: true });
  return c.json({ voices: await keys.voices(c.req.query('refresh') === '1') });
});

mediaProviders.get('/media/voices/:id/preview', async c => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) fail(404, 'Voice not found');
  const clip = await service(c).voicePreview(id);
  if (!clip) fail(404, 'This voice has no preview');
  return new Response(clip!.body as Uint8Array<ArrayBuffer>, {
    headers: { 'content-type': clip!.type, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' },
  });
});

export async function workspaceSettings(c: Parameters<typeof workspaceAccess>[0], ref: string, min: 'viewer' | 'admin' = 'viewer') {
  const ws = await workspaceAccess(c, ref, min);
  const [w] = await c.get('sql')<{ default_models: unknown }[]>`SELECT default_models FROM workspaces WHERE id = ${ws.id}`;
  return { ws, settings: mediaSettings(w?.default_models) };
}

function view(env: AppEnv['Bindings'], settings: MediaSettings) {
  return {
    settings,
    models: MEDIA_MODELS,
    providers: providerStatus(env, settings).filter(p => (MEDIA_CAPABILITIES as readonly string[]).includes(p.capability)),
  };
}

mediaProviders.get('/workspaces/:ws/media', async c => {
  const { settings } = await workspaceSettings(c, c.req.param('ws'));
  await c.env.MEDIA_KEYS?.whenReady();
  return c.json(view(c.env, settings));
});

const SettingsPatch = z.object({
  image: MediaChoiceSchema.optional(),
  speech: MediaChoiceSchema.optional(),
  sfx: MediaChoiceSchema.optional(),
  narrator_voice: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,80}$/), name: z.string().trim().max(120) }).nullable().optional(),
  candidates: z.number().int().min(1).max(4).optional(),
});

mediaProviders.put('/workspaces/:ws/media', async c => {
  const { ws, settings } = await workspaceSettings(c, c.req.param('ws'), 'admin');
  const patch = await json(c, SettingsPatch);
  for (const cap of MEDIA_CAPABILITIES) {
    const choice = patch[cap];
    if (!choice || choice === 'auto' || choice === 'stub') continue;
    const pick = parseChoice(choice)!;
    if (modelInfo(pick.provider, pick.model)?.capability !== cap) fail(422, `${choice} is not a model Noor offers for this.`, 'unknown_model');
  }
  const next = MediaSettingsSchema.parse({ ...settings, ...patch });
  const sql = c.get('sql');
  await sql`
    UPDATE workspaces SET default_models = jsonb_set(coalesce(default_models, '{}'::jsonb), '{media}', ${sql.json(next as never)}, true)
    WHERE id = ${ws.id}`;
  await c.env.MEDIA_KEYS?.whenReady();
  return c.json(view(c.env, next));
});
