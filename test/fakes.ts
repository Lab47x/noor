// Local stand-ins for OpenAI (sign-in, models, Responses), Anthropic (models, messages) and the media providers, so the
// account flows run end to end in tests without the network.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Capability } from '../src/shared/domain';
import { NO_MODEL, placeholder, real, type ProviderSource } from '../src/api/providers/registry';
import type { Provider } from '../src/api/providers/types';

export interface Seen { method: string; path: string; headers: http.IncomingHttpHeaders; body: string }

export interface FakeOpenAI {
  base: string;
  seen: Seen[];
  /** What the next authorize call would return for this state, set by the test that plays the browser. */
  authorize(url: string, o?: { clientId?: string; email?: string; sub?: string; nonce?: string; scope?: string; deny?: boolean }): Promise<Response>;
  refreshes: number;
  revoked: string[];
  failNextResponse: string | null;
  close(): Promise<void>;
}

const read = (req: http.IncomingMessage) => new Promise<string>(r => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => r(b)); });

export async function fakeOpenAI(): Promise<FakeOpenAI> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { clientId: string; challenge: string; redirectUri: string; nonce: string; email: string; sub: string; scope: string }>();
  const fake: FakeOpenAI = {
    base: '', seen: [], refreshes: 0, revoked: [], failNextResponse: null,
    async authorize(url, o = {}) {
      const u = new URL(url);
      const p = u.searchParams;
      const redirect = new URL(p.get('redirect_uri')!);
      if (o.deny) {
        redirect.search = new URLSearchParams({ error: 'access_denied', state: p.get('state')! }).toString();
        return fetch(redirect);
      }
      const clientId = p.get('client_id') === 'dynamic_agent_client' ? (o.clientId ?? 'oaiapp_test123') : p.get('client_id')!;
      const code = `code-${codes.size + 1}`;
      codes.set(code, {
        clientId, challenge: p.get('code_challenge')!, redirectUri: p.get('redirect_uri')!, nonce: o.nonce ?? p.get('nonce')!,
        email: o.email ?? 'sam@example.com', sub: o.sub ?? 'user-sam', scope: o.scope ?? p.get('scope')!,
      });
      redirect.search = new URLSearchParams({ code, state: p.get('state')!, ...(p.get('client_id') === 'dynamic_agent_client' ? { client_id: clientId } : {}) }).toString();
      return fetch(redirect);
    },
    close: async () => {},
  };

  const idToken = (c: { clientId: string; sub: string; email: string; nonce: string }) =>
    new SignJWT({ email: c.email, nonce: c.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(fake.base).setAudience(c.clientId).setSubject(c.sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);

  const server = http.createServer(async (req, res) => {
    const body = await read(req);
    const url = new URL(req.url ?? '/', fake.base);
    fake.seen.push({ method: req.method!, path: url.pathname, headers: req.headers, body });
    const json = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, { issuer: fake.base, authorization_endpoint: `${fake.base}/authorize`, token_endpoint: `${fake.base}/token`, jwks_uri: `${fake.base}/jwks`, revocation_endpoint: `${fake.base}/revoke` });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/token' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code') ?? '');
        if (!c) return json(400, { error: 'invalid_grant' });
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (challenge !== c.challenge || f.get('redirect_uri') !== c.redirectUri || f.get('client_id') !== c.clientId) return json(400, { error: 'invalid_grant' });
        codes.delete(f.get('code')!);
        return json(200, { access_token: 'access-1', refresh_token: 'refresh-1', id_token: await idToken(c), token_type: 'Bearer', expires_in: 3600, scope: c.scope });
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (f.get('refresh_token') === 'dead') return json(400, { error: 'refresh_token_expired' });
        fake.refreshes++;
        return json(200, { access_token: `access-${fake.refreshes + 1}`, refresh_token: `refresh-${fake.refreshes + 1}`, token_type: 'Bearer', expires_in: 3600, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' });
      }
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/revoke') { fake.revoked.push(new URLSearchParams(body).get('token') ?? ''); return res.writeHead(200).end(); }
    const auth = req.headers.authorization ?? '';
    if (url.pathname === '/v1/models') {
      if (auth === 'Bearer sk-bad-openai-key') return json(401, { error: { code: 'invalid_api_key', message: 'Incorrect API key' } });
      if (auth.startsWith('Bearer sk-')) {
        return json(200, { object: 'list', data: [
          { id: 'gpt-old', created: 1 }, { id: 'gpt-9-mini', created: 30 }, { id: 'gpt-9', created: 20 }, { id: 'gpt-9-audio', created: 40 }, { id: 'text-embedding-9', created: 50 },
        ] });
      }
      return json(200, { models: [{ slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list' }, { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' }] });
    }
    if (url.pathname === '/v1/responses' && req.method === 'POST') {
      const b = JSON.parse(body);
      if (fake.failNextResponse) {
        const code = fake.failNextResponse; fake.failNextResponse = null;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', response: { error: { code, message: 'limit' } } })}\n\n`);
        return;
      }
      if (b.store !== false || b.stream !== true) return json(400, { error: { code: 'bad_request', message: 'store false and stream true are required' } });
      if (b.input?.some((i: { role: string }) => i.role === 'system')) return json(400, { error: { code: 'bad_request', message: 'system items are rejected' } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (v: object) => `event: ${(v as { type: string }).type}\ndata: ${JSON.stringify(v)}\n\n`;
      res.write(ev({ type: 'response.created', response: { model: b.model } }));
      res.write(ev({ type: 'response.output_text.delta', delta: 'Hello from ' }));
      res.write(ev({ type: 'response.output_text.delta', delta: b.model }));
      res.end(ev({ type: 'response.completed', response: { model: b.model, usage: { input_tokens: 12, output_tokens: 4 } } }));
      return;
    }
    json(404, { error: 'not found' });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  fake.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fake.close = () => new Promise(r => { server.closeAllConnections(); server.close(() => r()); });
  return fake;
}

export interface FakeAnthropic { base: string; seen: Seen[]; reply: string; close(): Promise<void> }

export async function fakeAnthropic(): Promise<FakeAnthropic> {
  const fake: FakeAnthropic = { base: '', seen: [], reply: 'Hello from Claude', close: async () => {} };
  const server = http.createServer(async (req, res) => {
    const body = await read(req);
    const url = new URL(req.url ?? '/', 'http://x');
    fake.seen.push({ method: req.method!, path: url.pathname, headers: req.headers, body });
    const json = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    // The SDK sends the key as a bearer token (API version 2026-10-21); older ones used x-api-key.
    const key = req.headers['x-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (key !== 'sk-ant-good-key') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    if (url.pathname === '/v1/models') {
      return json(200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-11-01T00:00:00Z' }], has_more: false, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' });
    }
    if (url.pathname === '/v1/messages') {
      const b = JSON.parse(body);
      return json(200, { id: 'msg_1', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: fake.reply }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 500 } });
    }
    json(404, { type: 'error', error: { type: 'not_found_error', message: 'not found' } });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  fake.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fake.close = () => new Promise(r => { server.closeAllConnections(); server.close(() => r()); });
  return fake;
}

/** A PNG header with the given size: enough for Noor to read width and height. */
export function pngOf(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  return b;
}

/** A JPEG start with a SOF0 frame of the given size. */
export function jpegOf(width: number, height: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
}

export const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...Array(60).fill(0)]);

/**
 * Google Gemini (models, Interactions), OpenAI's Image API and ElevenLabs (subscription, voices, speech, sound
 * effects) on one local server. Good keys: GEMINI_GOOD, OPENAI_GOOD, ELEVEN_GOOD; ELEVEN_LIMITED lacks user_read.
 */
export const GEMINI_GOOD = 'AIzaSy-test-gemini-key-000000000000';
export const ELEVEN_GOOD = 'sk_test_eleven_key_0000000000000000';
export const ELEVEN_LIMITED = 'sk_test_eleven_limited_00000000000';
export const OPENAI_GOOD = 'sk-good-key';

export interface FakeMedia { base: string; seen: Seen[]; geminiSays: string | null; revoked: string[]; close(): Promise<void> }

export async function fakeMedia(): Promise<FakeMedia> {
  const fake: FakeMedia = { base: '', seen: [], geminiSays: null, revoked: [], close: async () => {} };
  let interactions = 0;
  const server = http.createServer(async (req, res) => {
    const body = await read(req);
    const url = new URL(req.url ?? '/', 'http://x');
    fake.seen.push({ method: req.method!, path: url.pathname + url.search, headers: req.headers, body });
    const json = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    const p = url.pathname;

    if (p.startsWith('/v1beta/')) {
      if (req.headers['x-goog-api-key'] !== GEMINI_GOOD || fake.revoked.includes(GEMINI_GOOD)) {
        return json(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } });
      }
      if (p === '/v1beta/models') return json(200, { models: [{ name: 'models/gemini-nano-banana-2.1' }], nextPageToken: 'x' });
      if (p === '/v1beta/interactions' && req.method === 'POST') {
        const b = JSON.parse(body);
        if (fake.geminiSays) return json(200, { id: `int_${++interactions}`, status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: fake.geminiSays }] }] });
        const wide = b.response_format?.aspect_ratio === '16:9';
        const img = wide ? pngOf(1376, 768) : pngOf(1024, 1024);
        return json(200, { id: `int_${++interactions}`, status: 'completed', model: b.model,
          steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: img.toString('base64') }] }] });
      }
    }

    if (p.startsWith('/v1/images/')) {
      if (req.headers.authorization !== `Bearer ${OPENAI_GOOD}`) return json(401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } });
      const b = JSON.parse(body);
      const [w, h] = String(b.size ?? '1024x1024').split('x').map(Number);
      return json(200, {
        created: 1, data: Array.from({ length: b.n ?? 1 }, () => ({ b64_json: jpegOf(w, h).toString('base64') })),
        usage: { input_tokens: 500, output_tokens: 1000 * (b.n ?? 1), input_tokens_details: { text_tokens: 100, image_tokens: 400 } },
      });
    }

    if (p === '/preview/voice_narr.mp3') return res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(MP3);

    const key = req.headers['xi-api-key'];
    if (key !== ELEVEN_GOOD && key !== ELEVEN_LIMITED) return json(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });
    if (p === '/v1/user/subscription') {
      if (key === ELEVEN_LIMITED) return json(401, { detail: { status: 'missing_permissions', message: 'The API key you used is missing the permission user_read to execute this operation.' } });
      return json(200, { tier: 'creator', character_count: 12000, character_limit: 100000, status: 'active' });
    }
    if (p === '/v2/voices') {
      return json(200, { has_more: false, total_count: 2, next_page_token: null, voices: [
        { voice_id: 'voice_plain', name: 'Omar', category: 'premade', labels: { accent: 'american', gender: 'male' }, description: 'Calm and clear', preview_url: null },
        { voice_id: 'voice_narr', name: 'Amina', category: 'generated', labels: { accent: 'british', gender: 'female', use_case: 'narrative_story' }, description: 'Warm storyteller', preview_url: `${fake.base}/preview/voice_narr.mp3` },
      ] });
    }
    const tts = /^\/v1\/text-to-speech\/([^/]+)\/with-timestamps$/.exec(p);
    if (tts && req.method === 'POST') {
      const b = JSON.parse(body);
      const chars = [...String(b.text)];
      return json(200, {
        audio_base64: MP3.toString('base64'),
        alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i * 0.06), character_end_times_seconds: chars.map((_, i) => (i + 1) * 0.06) },
        normalized_alignment: null,
      });
    }
    if (p === '/v1/sound-generation' && req.method === 'POST') return res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(MP3);
    json(404, { detail: { status: 'not_found', message: 'not found' } });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  fake.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fake.close = () => new Promise(r => { server.closeAllConnections(); server.close(() => r()); });
  return fake;
}

/**
 * The tests' provider source: each capability answers with the provider given, or the placeholder when none is.
 * `llm: null` (or leaving it out) runs Noor offline. The other adapter is the desktop backend's keyedProviders.
 */
export function scriptedProviders(o: Partial<Record<Capability, Provider | null>> = {}): ProviderSource {
  return {
    async pick<C extends Capability>(capability: C) {
      const p = o[capability];
      return p ? real(p as Provider<C>) : placeholder(capability, capability === 'llm' ? NO_MODEL : 'Scripted placeholder.');
    },
  };
}
