// Local stand-ins for OpenAI (sign-in, models, Responses) and Anthropic (models, messages), so the
// account flows run end to end in tests without the network.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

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
