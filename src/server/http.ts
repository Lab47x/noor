// The backend's HTTP surface: the API under /api and the built React app, on 127.0.0.1 only.
// In the desktop app every request must carry the launch secret that the Electron main process made for this
// run (first as ?k= on /__launch, then as a cookie), so other programs and web pages cannot use the API.
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { Env } from '../api/context';
import { app as api } from '../api/index';

export const LAUNCH_COOKIE = 'noor_launch';

export interface HttpOptions {
  env: Env;
  /** The built React app (vite build). Leave out in development, where Vite serves it. */
  staticDir?: string;
  /** Required in the desktop app. Leave out only for development and tests. */
  launchSecret?: string;
}

const STATIC_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', json: 'application/json',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', txt: 'text/plain; charset=utf-8',
};

function same(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function createHttpApp(o: HttpOptions) {
  const root = new Hono();

  if (o.launchSecret) {
    const secret = o.launchSecret;
    root.get('/__launch', c => {
      if (!same(c.req.query('k'), secret)) return c.text('Open Noor from the app.', 403);
      setCookie(c, LAUNCH_COOKIE, secret, { httpOnly: true, sameSite: 'Strict', path: '/' });
      return c.redirect('/');
    });
    root.use('*', async (c, next) => {
      if (!same(getCookie(c, LAUNCH_COOKIE), secret)) return c.text('Open Noor from the app.', 403);
      await next();
    });
  }

  root.all('/api/*', c => api.fetch(c.req.raw, o.env));

  if (o.staticDir) {
    const dir = path.resolve(o.staticDir);
    root.get('*', async c => {
      const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, '');
      const file = path.resolve(dir, rel || 'index.html');
      const inside = file === dir || file.startsWith(dir + path.sep);
      const found = inside ? await fsp.readFile(file).catch(() => null) : null;
      // Client routes such as /w/al-noor-studio/inbox get the app shell.
      const body = found ?? (path.extname(rel) ? null : await fsp.readFile(path.join(dir, 'index.html')).catch(() => null));
      if (!body) return c.text('Not found', 404);
      const servedFile = found ? file : path.join(dir, 'index.html');
      const ext = path.extname(servedFile).slice(1).toLowerCase();
      return c.body(new Uint8Array(body), 200, {
        'content-type': STATIC_TYPES[ext] || 'application/octet-stream',
        'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
      });
    });
  }

  return root;
}
