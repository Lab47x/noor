// "Continue with ChatGPT": OpenAI's Sign in with ChatGPT for open-source, locally run apps, with ChatGPT
// plan usage (token sharing). Modelled on codenine's CodexChatGptAuth.ts and OpenAI's guide:
//   developers.openai.com/siwc/token-sharing-open-source (sign-in, accounts and sessions, errors)
// Flow: dynamic client registration on first sign-in (client_id dynamic_agent_client, issued oaiapp_ id
// comes back on the callback), PKCE S256, loopback redirect on 127.0.0.1, ID token checked against
// OpenAI's JWKS and our nonce, tokens sealed in the secret store, rotating refresh, revocation on sign-out.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { AccountError } from '../../api/accounts';
import type { SecretStore } from '../store';

export const SIWC = {
  discovery: 'https://auth.openai.com/.well-known/openid-configuration',
  issuer: 'https://auth.openai.com',
  resource: 'https://api.openai.com/v1',
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  planScope: 'chatgpt.tokens.use.direct',
  appName: 'Noor',
} as const;

const SECRET = 'chatgpt';
const SIGN_IN_WINDOW_MS = 10 * 60_000;

/** One ChatGPT account. Kept after sign-out (without tokens) so the next sign-in reuses the issued client. */
export interface ChatGptRecord {
  clientId: string;
  subject: string;
  email: string | null;
  redirectUri: string;
  /** For id_token_hint on the next sign-in. Dropped on sign-out. */
  idToken: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number;
  earliestRefreshAt: number | null;
  scopes: string[];
}

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; revocation_endpoint?: string }
interface TokenResponse { access_token: string; refresh_token?: string; id_token?: string; token_type: string; expires_in: number; scope?: string; earliest_refresh_at?: number | string }

const b64url = (b: Buffer) => b.toString('base64url');
const token = (bytes: number) => b64url(randomBytes(bytes));

const TERMINAL_REFRESH = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'];

function callbackPage(ok: boolean, message: string) {
  const title = ok ? 'Signed in to Noor' : 'Sign-in did not finish';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px/1.5 system-ui,sans-serif;background:#12100e;color:#ece6dc;display:grid;place-items:center;height:100vh;margin:0}
main{max-width:420px;padding:32px}h1{font-size:20px;margin:0 0 8px}p{color:#b9b0a3;margin:0}</style></head>
<body><main><h1>${title}</h1><p>${message.replace(/[<>&"]/g, c => `&#${c.charCodeAt(0)};`)}</p></main></body></html>`;
}

export interface ChatGptState {
  record: ChatGptRecord | null;
  signingIn: boolean;
  lastError: string | null;
}

export class ChatGptAuth {
  private discovery: Discovery | null = null;
  private jwks: JWTVerifyGetKey | null = null;
  private pending: { server: http.Server; timer: NodeJS.Timeout; state: string } | null = null;
  private refreshing: Promise<ChatGptRecord> | null = null;
  lastError: string | null = null;

  constructor(private o: {
    secrets: SecretStore;
    /** Stable per install, `urn:uuid:...`. Never an email or user id. */
    hostId: () => Promise<string>;
    onChange: () => void;
    /** Tests point these at a local fake. */
    discoveryUrl?: string;
    resource?: string;
    fetch?: typeof fetch;
  }) {}

  private get fetch() { return this.o.fetch ?? fetch; }
  private get resource() { return this.o.resource ?? SIWC.resource; }

  async read(): Promise<ChatGptRecord | null> {
    const raw = await this.o.secrets.get(SECRET);
    if (!raw) return null;
    try { return JSON.parse(raw) as ChatGptRecord; } catch { return null; }
  }

  private async save(r: ChatGptRecord) {
    await this.o.secrets.set(SECRET, JSON.stringify(r));
    this.o.onChange();
  }

  get signingIn() { return !!this.pending; }

  private async discover(): Promise<Discovery> {
    if (this.discovery) return this.discovery;
    let d: Discovery;
    try {
      const res = await this.fetch(this.o.discoveryUrl ?? SIWC.discovery, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(String(res.status));
      d = (await res.json()) as Discovery;
    } catch {
      throw new AccountError('Could not reach ChatGPT sign-in. Check your connection and try again.', 503, 'chatgpt_unreachable');
    }
    if (!this.o.discoveryUrl) {
      const urls = [d.authorization_endpoint, d.token_endpoint, d.jwks_uri, ...(d.revocation_endpoint ? [d.revocation_endpoint] : [])];
      if (d.issuer !== SIWC.issuer || urls.some(u => new URL(u).origin !== SIWC.issuer)) {
        throw new AccountError('ChatGPT sign-in settings could not be verified.', 502, 'chatgpt_discovery');
      }
    }
    this.discovery = d;
    this.jwks = createRemoteJWKSet(new URL(d.jwks_uri), { timeoutDuration: 5000 });
    return d;
  }

  private async exchange(body: URLSearchParams): Promise<TokenResponse> {
    const d = await this.discover();
    let res: Response;
    try {
      res = await this.fetch(d.token_endpoint, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new AccountError('ChatGPT sign-in is not reachable right now. Try again.', 503, 'chatgpt_unreachable');
    }
    const raw = (await res.json().catch(() => ({}))) as TokenResponse & { error?: string };
    if (res.ok && raw.access_token && raw.token_type && raw.expires_in > 0) return raw;
    const error = raw.error ?? '';
    const refresh = body.get('grant_type') === 'refresh_token';
    if (refresh && TERMINAL_REFRESH.includes(error)) throw new AccountError('Your ChatGPT sign-in expired or was disconnected. Sign in again.', 401, 'chatgpt_expired');
    if (error === 'invalid_client') throw new AccountError('OpenAI did not accept Noor\'s registration for this account. Use "Sign in with a different account".', 401, 'chatgpt_invalid_client');
    if (!refresh && error === 'invalid_grant') throw new AccountError('This sign-in code expired. Start again.', 400, 'chatgpt_code_expired');
    if (error === 'access_denied') throw new AccountError('ChatGPT sign-in was declined.', 403, 'chatgpt_declined');
    throw new AccountError(refresh ? 'Could not renew the ChatGPT sign-in. Try again, or sign in again.' : 'ChatGPT could not complete sign-in. Try again.', 502, 'chatgpt_exchange');
  }

  cancel() {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.server.closeAllConnections();
    this.pending.server.close();
    this.pending = null;
    this.o.onChange();
  }

  /** Starts sign-in and returns the URL to open in the system browser. The callback finishes it. */
  async start(opts: { differentAccount?: boolean } = {}): Promise<string> {
    this.cancel();
    this.lastError = null;
    const d = await this.discover();
    const saved = opts.differentAccount ? null : await this.read();
    const clientId = saved?.clientId ?? null;
    const state = token(32), nonce = token(32), verifier = token(64);
    const challenge = b64url(createHash('sha256').update(verifier).digest());

    // Listen before the browser opens. Only the port may change between sign-ins.
    let finish: (url: URL, res: http.ServerResponse) => void = () => {};
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== '/auth/callback') { res.writeHead(404).end(); return; }
      finish(url, res);
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); })
      .catch(() => { throw new AccountError('Could not start the local sign-in listener. Try again.', 503, 'chatgpt_listener'); });
    const port = (server.address() as { port: number }).port;
    const redirectUri = `http://127.0.0.1:${port}/auth/callback`;

    const url = new URL(d.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: clientId ?? 'dynamic_agent_client',
      ...(clientId
        ? {
            ...(saved?.email ? { login_hint: saved.email } : {}),
            ...(saved?.idToken ? { id_token_hint: saved.idToken } : {}),
            ...(saved && !saved.scopes.includes(SIWC.planScope) ? { prompt: 'consent' } : {}),
          }
        : { agent_name_hint: SIWC.appName }),
      ext_agent_host_id: await this.o.hostId(),
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SIWC.scope,
      resource: this.resource,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    }).toString();

    const timer = setTimeout(() => { this.lastError = 'Sign-in timed out. Start again when you are ready.'; this.cancel(); }, SIGN_IN_WINDOW_MS);
    this.pending = { server, timer, state };
    let used = false;
    finish = (cb, res) => {
      if (used) { res.writeHead(410).end('This sign-in is no longer active.'); return; }
      used = true;
      void this.complete(cb, { state, nonce, verifier, redirectUri, clientId, previous: saved })
        .then(() => ({ ok: true, message: 'You can close this tab and go back to Noor.' }),
              (e: unknown) => {
                this.lastError = e instanceof AccountError ? e.message : 'ChatGPT sign-in could not be completed. Start again.';
                return { ok: false, message: this.lastError };
              })
        .then(({ ok, message }) => {
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
            'x-content-type-options': 'nosniff',
          }).end(callbackPage(ok, message), () => this.cancel());
        });
    };
    this.o.onChange();
    return url.toString();
  }

  private async complete(cb: URL, p: { state: string; nonce: string; verifier: string; redirectUri: string; clientId: string | null; previous: ChatGptRecord | null }) {
    if (cb.searchParams.get('state') !== p.state) throw new AccountError('ChatGPT sign-in could not be verified. Start again.', 400, 'chatgpt_state');
    const err = cb.searchParams.get('error');
    if (err) throw new AccountError(err === 'access_denied' ? 'ChatGPT sign-in was declined. Sign in again when you are ready.' : 'ChatGPT sign-in could not be completed. Start again.', 403, 'chatgpt_declined');
    const code = cb.searchParams.get('code');
    const returnedClient = cb.searchParams.get('client_id');
    const clientId = p.clientId ?? returnedClient;
    if (!code || !clientId || !clientId.startsWith('oaiapp_') || (p.clientId && returnedClient && returnedClient !== p.clientId)) {
      throw new AccountError('ChatGPT registration is incomplete. Start sign-in again.', 400, 'chatgpt_registration');
    }
    const tokens = await this.exchange(new URLSearchParams({
      grant_type: 'authorization_code', client_id: clientId, code, code_verifier: p.verifier, redirect_uri: p.redirectUri, resource: this.resource,
    }));
    if (!tokens.id_token) throw new AccountError('ChatGPT did not return a verified identity. Sign in again.', 502, 'chatgpt_identity');
    if (tokens.token_type.toLowerCase() !== 'bearer') throw new AccountError('ChatGPT returned an unsupported sign-in. Sign in again.', 502, 'chatgpt_token_type');

    const d = await this.discover();
    let subject: string, email: string | null;
    try {
      const { payload } = await jwtVerify(tokens.id_token, this.jwks!, {
        issuer: d.issuer, audience: clientId, algorithms: ['RS256', 'ES256'], clockTolerance: 5, requiredClaims: ['exp', 'sub'],
      });
      if (payload.nonce !== p.nonce) throw new Error('nonce');
      subject = payload.sub!;
      email = typeof payload.email === 'string' ? payload.email : null;
    } catch {
      throw new AccountError('ChatGPT sign-in could not be verified. Start again.', 400, 'chatgpt_verify');
    }
    // Reauthorizing a saved account must come back as that account.
    if (p.clientId && p.previous && p.previous.subject !== subject) {
      throw new AccountError('This sign-in returned a different ChatGPT account. Use "Sign in with a different account" instead. Your saved sign-in is unchanged.', 409, 'chatgpt_other_account');
    }
    const scopes = (tokens.scope ?? '').split(/\s+/).filter(Boolean);
    await this.save({
      clientId, subject, email, redirectUri: p.redirectUri, idToken: tokens.id_token,
      accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? null,
      expiresAt: Date.now() + tokens.expires_in * 1000, earliestRefreshAt: earliest(tokens.earliest_refresh_at), scopes,
    });
    if (!scopes.includes(SIWC.planScope)) {
      throw new AccountError('Signed in, but ChatGPT plan usage was not turned on. Sign in again and allow it, or use an OpenAI API key.', 403, 'chatgpt_plan_off');
    }
  }

  /** A usable access token, renewed when it is about to expire. Renewals run one at a time. */
  async access(): Promise<ChatGptRecord> {
    if (this.refreshing) return this.refreshing;
    const r = await this.read();
    if (!r?.accessToken) throw new AccountError('Sign in with ChatGPT in Settings, Accounts.', 401, 'chatgpt_signed_out');
    if (!r.scopes.includes(SIWC.planScope)) throw new AccountError('ChatGPT plan usage is off for this sign-in. Sign in again and allow it.', 403, 'chatgpt_plan_off');
    const now = Date.now();
    if (r.expiresAt - now > 60_000) return r;
    if (r.earliestRefreshAt && r.earliestRefreshAt > now) {
      if (r.expiresAt > now) return r;
      throw new AccountError('ChatGPT cannot renew this sign-in yet. Try again shortly.', 503, 'chatgpt_refresh_later');
    }
    // Another caller may have started the renewal while this one read the record.
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.refresh(r).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async refresh(r: ChatGptRecord): Promise<ChatGptRecord> {
    if (!r.refreshToken) {
      await this.save({ ...r, accessToken: null });
      throw new AccountError('Your ChatGPT sign-in expired. Sign in again.', 401, 'chatgpt_expired');
    }
    let tokens: TokenResponse;
    try {
      tokens = await this.exchange(new URLSearchParams({ grant_type: 'refresh_token', client_id: r.clientId, refresh_token: r.refreshToken, resource: this.resource }));
    } catch (e) {
      // A dead refresh token: clear the tokens, keep the registration for the next sign-in.
      if (e instanceof AccountError && e.code === 'chatgpt_expired') await this.save({ ...r, accessToken: null, refreshToken: null });
      throw e;
    }
    if (!tokens.refresh_token || tokens.token_type.toLowerCase() !== 'bearer') {
      throw new AccountError('ChatGPT returned an invalid renewal. Sign in again.', 502, 'chatgpt_refresh_invalid');
    }
    const next: ChatGptRecord = {
      ...r, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + tokens.expires_in * 1000, earliestRefreshAt: earliest(tokens.earliest_refresh_at),
      scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : r.scopes,
    };
    await this.save(next);
    return next;
  }

  /** Revokes the refresh token, then forgets the tokens. Returns a warning if revocation was not confirmed. */
  async signOut(): Promise<string | undefined> {
    this.cancel();
    const r = await this.read();
    if (!r) return undefined;
    let confirmed = !r.refreshToken;
    if (r.refreshToken) {
      for (let attempt = 0; attempt < 3 && !confirmed; attempt++) {
        try {
          const d = await this.discover();
          if (!d.revocation_endpoint) break;
          const res = await this.fetch(d.revocation_endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: r.refreshToken, token_type_hint: 'refresh_token', client_id: r.clientId }).toString(),
            signal: AbortSignal.timeout(10_000),
          });
          confirmed = res.status === 200;
          if (!confirmed && res.status < 500) break;
        } catch { /* retry */ }
        if (!confirmed && attempt < 2) await new Promise(f => setTimeout(f, attempt === 0 ? 250 : 1000));
      }
    }
    await this.save({ ...r, accessToken: null, refreshToken: null, idToken: null });
    this.lastError = null;
    return confirmed ? undefined : 'Signed out on this computer. OpenAI did not confirm the sign-out, so you can also disconnect Noor in ChatGPT Settings.';
  }
}

function earliest(v: number | string | undefined): number | null {
  if (v === undefined) return null;
  const t = typeof v === 'number' ? v * 1000 : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}
