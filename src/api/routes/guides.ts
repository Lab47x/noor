import { createReadStream } from 'node:fs';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { stream } from 'hono/streaming';
import { z } from 'zod';
import { GuideSceneSchema } from '../../shared/guide';
import { fail, json, projectAccess, type AppEnv } from '../context';
import { shotGuides } from './shotGuides';

export const guides = new Hono<AppEnv>();
guides.route('/', shotGuides);
const path = '/projects/:id/guide';
const limit = bodyLimit({ maxSize: 2 * 1024 * 1024 });

guides.get(path, async c => {
  await projectAccess(c, c.req.param('id'));
  return c.json(await c.env.GUIDE?.status() ?? { ok: false, message: 'The native guide is unavailable on this computer.' });
});

guides.post(`${path}/preview`, limit, async c => {
  await projectAccess(c, c.req.param('id'), 'editor');
  const { scene, frame } = await json(c, z.strictObject({ scene: GuideSceneSchema, frame: z.int().nonnegative() }));
  if (frame >= scene.frames) return fail(422, 'Frame outside the shot.');
  if (!c.env.GUIDE) return fail(501, 'Native guide unavailable.');
  try {
    const image = await c.env.GUIDE.preview(scene, frame, c.req.raw.signal);
    return c.body(new Uint8Array(image), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  } catch {
    return fail(422, 'Noor could not preview the guide. Check the native renderer and camera settings.');
  }
});

guides.post(`${path}/render`, limit, async c => {
  await projectAccess(c, c.req.param('id'), 'editor');
  const { scene } = await json(c, z.strictObject({ scene: GuideSceneSchema }));
  if (!c.env.GUIDE) return fail(501, 'Native guide unavailable.');
  const result = await c.env.GUIDE.render(scene, c.req.raw.signal).catch(() =>
    fail(422, 'Noor could not encode the guide. Check the native renderer and FFmpeg.'));
  c.header('Content-Type', 'video/mp4');
  c.header('Cache-Control', 'no-store');
  c.header('Content-Disposition', 'attachment; filename="noor-motion-guide.mp4"');
  return stream(c, async out => {
    const file = createReadStream(result.mp4);
    out.onAbort(() => { file.destroy(); });
    try {
      for await (const chunk of file) await out.write(chunk);
    } finally {
      file.destroy();
      await result.cleanup();
    }
  });
});
