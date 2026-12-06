// Settings, Accounts: the secret store, Claude Code, API keys and Continue with ChatGPT, against local fakes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalAccounts } from '../src/server/accounts';
import { claudeCodeStatus, claudeEnv, describeClaudeSignIn, resolveCmdShim, type ClaudeCodeStatus } from '../src/server/accounts/claudeCode';
import { FileSecretStore, SettingsFile } from '../src/server/store';
import { api, makeEnv, resetDb } from './helpers';
import { fakeAnthropic, fakeOpenAI, type FakeAnthropic, type FakeOpenAI } from './fakes';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noor-acct-'));
const isWin = process.platform === 'win32';

describe('secret store', () => {
  it('seals each value, keeps the file owner-only, and reads nothing with another key', async () => {
    const dir = tmp();
    const file = path.join(dir, 'secrets.json');
    const key = randomBytes(32);
    const s = new FileSecretStore(file, Promise.resolve(key));
    await s.set('openai_key', 'sk-very-secret-value');
    await s.set('anthropic_key', 'sk-ant-another');
    expect(await s.get('openai_key')).toBe('sk-very-secret-value');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('sk-very-secret-value');
    if (!isWin) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(await new FileSecretStore(file, randomBytes(32)).get('openai_key')).toBeNull();
    // A value moved to another name does not open (the name is bound to the value).
    const j = JSON.parse(raw); j.secrets.swapped = j.secrets.openai_key; fs.writeFileSync(file, JSON.stringify(j));
    expect(await s.get('swapped')).toBeNull();
    await s.delete('openai_key');
    expect(await s.get('openai_key')).toBeNull();
    expect(await s.get('anthropic_key')).toBe('sk-ant-another');
  });

  it('settings survive a restart and concurrent updates do not lose writes', async () => {
    const file = path.join(tmp(), 'a.json');
    const s = new SettingsFile(file, { n: 0, tags: [] as string[] });
    await Promise.all([1, 2, 3, 4, 5].map(i => s.update(v => ({ n: v.n + 1, tags: [...v.tags, String(i)] }))));
    const back = await new SettingsFile(file, { n: 0, tags: [] as string[] }).read();
    expect(back.n).toBe(5);
    expect(back.tags).toHaveLength(5);
  });
});

describe('Claude Code on this computer', () => {
  const signedIn: ClaudeCodeStatus = { path: '/usr/local/bin/claude', version: '2.1.337', loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'sam@example.com', subscriptionType: 'max', orgName: null, error: null };

  it('never hands Noor secrets or a parent Claude session to the claude process', () => {
    const env = claudeEnv({ PATH: '/bin', HOME: '/home/sam', NOOR_LAUNCH_SECRET: 'x', NOOR_DATA_DIR: '/d', AUTH_MODE: 'local', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_BASE_URL: 'https://example.com' });
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_BASE_URL', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'HOME', 'PATH']);
  });

  it('describes the sign-in in a sentence', () => {
    expect(describeClaudeSignIn(signedIn)).toBe('Signed in as sam@example.com, Claude Max plan.');
    expect(describeClaudeSignIn({ ...signedIn, apiProvider: 'bedrock' })).toMatch(/Amazon Bedrock/);
  });

  it('reads an npm .cmd shim to find the real program', async () => {
    const dir = tmp();
    const target = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'binary', { mode: 0o755 });
    const shim = path.join(dir, 'claude.cmd');
    fs.writeFileSync(shim, '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n'.replace(/\\\\/g, '\\'));
    const found = await resolveCmdShim(shim);
    expect(found && path.normalize(found)).toBe(path.normalize(target));
  });

  it.skipIf(isWin)('reads version and sign-in from a claude program', async () => {
    const dir = tmp();
    const fake = path.join(dir, 'claude');
    fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.337 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ -n "$NOOR_LAUNCH_SECRET" ]; then echo "leaked"; exit 3; fi
  echo '{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "email": "sam@example.com", "subscriptionType": "pro"}'; exit 0
fi
exit 2
`, { mode: 0o755 });
    process.env.NOOR_LAUNCH_SECRET = 'must-not-reach-claude';
    try {
      const st = await claudeCodeStatus(fake);
      expect(st).toMatchObject({ path: fake, version: '2.1.337', loggedIn: true, email: 'sam@example.com', subscriptionType: 'pro', error: null });
    } finally {
      delete process.env.NOOR_LAUNCH_SECRET;
    }
    const missing = await claudeCodeStatus(path.join(dir, 'nope'));
    expect(missing.path).toBeNull();
    expect(missing.error).toMatch(/Nothing that runs/);
  });

  it('is used only after the person turns it on, and stops when they turn it off', async () => {
    const opened: string[] = [];
    const a = new LocalAccounts({
      stateDir: tmp(), secrets: new FileSecretStore(path.join(tmp(), 's.json'), randomBytes(32)),
      claudeStatus: async () => signedIn,
      openClaudeSignIn: async p => { opened.push(p); return { opened: true, command: 'claude auth login' }; },
    });
    let o = await a.overview();
    expect(o.connections[0]).toMatchObject({ id: 'claude_code', state: 'not_connected', signedIn: true });
    expect(o.active).toBeNull();
    expect(a.activeLlm()).toBeNull();
    const used = await a.useClaudeCode();
    expect(used.state).toBe('connected');
    expect(used.detail).toBe('Signed in as sam@example.com, Claude Max plan.');
    expect(a.activeLlm()?.id).toBe('claude_code');
    await a.setModel('claude_code', 'sonnet');
    expect(a.activeLlm()?.model).toBe('sonnet');
    await expect(a.setModel('claude_code', 'gpt-9')).rejects.toThrow(/not in the list/);
    await a.claudeSignIn();
    expect(opened).toEqual(['/usr/local/bin/claude']);
    await a.disconnect('claude_code');
    o = await a.overview();
    expect(o.connections[0].state).toBe('not_connected');
    expect(o.active).toBeNull();
  });

  it('asks for a sign-in when Claude Code is installed but signed out', async () => {
    const a = new LocalAccounts({ stateDir: tmp(), secrets: new FileSecretStore(path.join(tmp(), 's.json'), randomBytes(32)), claudeStatus: async () => ({ ...signedIn, loggedIn: false, email: null }) });
    const st = await a.useClaudeCode();
    expect(st.state).toBe('needs_attention');
    expect(st.detail).toMatch(/installed but not signed in/);
    expect(a.activeLlm()).toBeNull();
  });
});

describe('API keys', () => {
  let anthropic: FakeAnthropic, openai: FakeOpenAI;
  beforeAll(async () => { anthropic = await fakeAnthropic(); openai = await fakeOpenAI(); });
  afterAll(async () => { await anthropic.close(); await openai.close(); });

  const accounts = (dir = tmp(), key = randomBytes(32)) => new LocalAccounts({
    stateDir: dir, secrets: new FileSecretStore(path.join(dir, 'secrets.json'), key),
    anthropicBaseUrl: anthropic.base, openaiBaseUrl: `${openai.base}/v1`, claudeStatus: async () => ({ path: null, version: null, loggedIn: false, authMethod: null, apiProvider: null, email: null, subscriptionType: null, orgName: null, error: null }),
  });

  it('checks an Anthropic key before saving it and writes with Opus 5.5, server-side fallback and explicit effort', async () => {
    const a = accounts();
    await expect(a.setKey('anthropic_key', 'sk-ant-wrong-key')).rejects.toThrow('Anthropic did not accept this API key.');
    await expect(a.setKey('anthropic_key', 'not-a-key-at-all')).rejects.toThrow(/start with sk-ant-/);
    const st = await a.setKey('anthropic_key', 'sk-ant-good-key');
    expect(st).toMatchObject({ state: 'connected', keyHint: '-key', model: 'claude-opus-5-5' });
    expect(st.models).toEqual([{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]);
    const llm = a.activeLlm()!;
    expect(llm.id).toBe('anthropic');
    const r = await llm.run({ system: 'Be brief.', prompt: 'Say hello' });
    expect(r.status).toBe('succeeded');
    if (r.status !== 'succeeded') return;
    expect(r.outputs[0].body).toBe('Hello from Claude');
    expect(r.costUsd).toBeCloseTo((1000 * 4 + 500 * 20) / 1e6, 6);
    const call = anthropic.seen.find(s => s.path === '/v1/messages')!;
    const body = JSON.parse(call.body);
    expect(body).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', output_config: { effort: 'medium' }, system: 'Be brief.' });
    expect(String(call.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
  });

  it('keeps an OpenAI key, lists text models newest first, and calls Responses with store false and stream true', async () => {
    const dir = tmp(), key = randomBytes(32);
    const a = accounts(dir, key);
    await expect(a.setKey('openai_key', 'sk-bad-openai-key')).rejects.toThrow('OpenAI did not accept this API key.');
    const st = await a.setKey('openai_key', 'sk-good-openai-key');
    expect(st.models.map(m => m.id)).toEqual(['gpt-9-mini', 'gpt-9', 'gpt-old']);
    expect(st.model).toBe('gpt-9');
    // A restart reads the key back from the secret store.
    const again = accounts(dir, key);
    const llm = again.activeLlm() ?? (await again.overview(), again.activeLlm())!;
    expect(llm.id).toBe('openai');
    const r = await llm.run({ system: 'Be brief.', prompt: 'Say hello' });
    expect(r.status === 'succeeded' && r.outputs[0].body).toBe('Hello from gpt-9');
    const call = JSON.parse(openai.seen.filter(s => s.path === '/v1/responses').at(-1)!.body);
    expect(call).toMatchObject({ model: 'gpt-9', store: false, stream: true, instructions: 'Be brief.' });
    const removed = await again.disconnect('openai_key');
    expect(removed).toEqual({});
    expect((await again.overview()).connections[3].state).toBe('not_connected');
  });

  it('turns a ChatGPT usage limit into a plain sentence', async () => {
    const a = accounts();
    await a.setKey('openai_key', 'sk-good-openai-key');
    openai.failNextResponse = 'subscription_sharing_usage_limit_exceeded';
    const r = await a.activeLlm()!.run({ prompt: 'hi' });
    expect(r.status === 'failed' && r.error).toMatch(/reached its limit/);
  });
});

describe('Continue with ChatGPT', () => {
  let openai: FakeOpenAI;
  beforeAll(async () => { openai = await fakeOpenAI(); });
  afterAll(() => openai.close());

  const accounts = (dir: string, key: Buffer) => new LocalAccounts({
    stateDir: dir, secrets: new FileSecretStore(path.join(dir, 'secrets.json'), key),
    chatgptDiscoveryUrl: `${openai.base}/.well-known/openid-configuration`, openaiBaseUrl: `${openai.base}/v1`,
    claudeStatus: async () => ({ path: null, version: null, loggedIn: false, authMethod: null, apiProvider: null, email: null, subscriptionType: null, orgName: null, error: null }),
  });
  const waitFor = async (f: () => Promise<boolean>) => { for (let i = 0; i < 50; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 40)); } throw new Error('timed out'); };

  it('registers on first sign-in, verifies the ID token, uses the plan, renews, signs out and reuses the client', async () => {
    const dir = tmp(), key = randomBytes(32);
    const a = accounts(dir, key);
    const { url } = await a.chatgptSignIn({});
    const p = new URL(url).searchParams;
    expect(url.startsWith(`${openai.base}/authorize?`)).toBe(true);
    expect(p.get('client_id')).toBe('dynamic_agent_client');
    expect(p.get('agent_name_hint')).toBe('Noor');
    expect(p.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(p.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(p.get('scope')).toBe('openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
    expect(p.get('resource')).toBe('https://api.openai.com/v1');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect((await a.overview()).connections[2].state).toBe('signing_in');

    const page = await openai.authorize(url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Signed in to Noor');
    await waitFor(async () => (await a.overview()).connections[2].models.length > 0);
    const o = await a.overview();
    expect(o.connections[2]).toMatchObject({ state: 'connected', account: 'sam@example.com', model: 'gpt-test', models: [{ id: 'gpt-test', label: 'GPT Test' }] });
    expect(o.active).toBe('chatgpt');
    expect(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).not.toContain('access-1');

    const llm = a.activeLlm()!;
    const r1 = await llm.run({ prompt: 'hello', system: 'Be brief.' });
    expect(r1.status === 'succeeded' && r1.outputs[0].body).toBe('Hello from gpt-test');
    const call = openai.seen.filter(s => s.path === '/v1/responses').at(-1)!;
    expect(call.headers.authorization).toBe('Bearer access-1');

    // An access token about to expire is renewed once, with the issued client id and the resource.
    const store = new FileSecretStore(path.join(dir, 'secrets.json'), key);
    const rec = JSON.parse((await store.get('chatgpt'))!);
    await store.set('chatgpt', JSON.stringify({ ...rec, expiresAt: Date.now() + 1000 }));
    const [r2, r3] = await Promise.all([llm.run({ prompt: 'a' }), llm.run({ prompt: 'b' })]);
    expect(r2.status).toBe('succeeded');
    expect(r3.status).toBe('succeeded');
    expect(openai.refreshes).toBe(1);
    const refresh = new URLSearchParams(openai.seen.find(s => s.path === '/token' && s.body.includes('refresh_token'))!.body);
    expect(refresh.get('client_id')).toBe('oaiapp_test123');
    expect(refresh.get('resource')).toBe('https://api.openai.com/v1');
    expect(openai.seen.filter(s => s.path === '/v1/responses').at(-1)!.headers.authorization).toBe('Bearer access-2');

    // Sign out revokes the refresh token and keeps the registration for next time.
    expect(await a.disconnect('chatgpt')).toEqual({});
    expect(openai.revoked).toEqual(['refresh-2']);
    const out = (await a.overview()).connections[2];
    expect(out.state).toBe('not_connected');
    expect(out.detail).toMatch(/sign in as sam@example.com again/);
    const again = new URL((await a.chatgptSignIn({})).url).searchParams;
    expect(again.get('client_id')).toBe('oaiapp_test123');
    expect(again.get('login_hint')).toBe('sam@example.com');
    expect(again.has('agent_name_hint')).toBe(false);
    expect(again.has('id_token_hint')).toBe(false);
    await a.chatgptCancel();
  });

  it('refuses a callback with the wrong nonce, a declined consent, or plan usage turned off', async () => {
    const dir = tmp(), key = randomBytes(32);
    const a = accounts(dir, key);
    let { url } = await a.chatgptSignIn({});
    let page = await openai.authorize(url, { nonce: 'someone-else' });
    expect(await page.text()).toContain('could not be verified');
    expect((await a.overview()).connections[2].state).toBe('needs_attention');

    ({ url } = await a.chatgptSignIn({}));
    page = await openai.authorize(url, { deny: true });
    expect(await page.text()).toContain('declined');

    ({ url } = await a.chatgptSignIn({}));
    page = await openai.authorize(url, { scope: 'openid profile email offline_access' });
    expect(await page.text()).toContain('plan usage was not turned on');
    const st = (await a.overview()).connections[2];
    expect(st.state).toBe('needs_attention');
    expect(a.activeLlm()).toBeNull();
    // The next sign-in asks for consent again with the issued client.
    const next = new URL((await a.chatgptSignIn({})).url).searchParams;
    expect(next.get('prompt')).toBe('consent');
    await a.chatgptCancel();
  });

  it('a dead refresh token signs out but keeps the account for the next sign-in', async () => {
    const dir = tmp(), key = randomBytes(32);
    const a = accounts(dir, key);
    const page = await openai.authorize((await a.chatgptSignIn({})).url, { clientId: 'oaiapp_other', email: 'kim@example.com', sub: 'user-kim' });
    expect(page.status).toBe(200);
    await waitFor(async () => (await a.overview()).active === 'chatgpt');
    const store = new FileSecretStore(path.join(dir, 'secrets.json'), key);
    const rec = JSON.parse((await store.get('chatgpt'))!);
    await store.set('chatgpt', JSON.stringify({ ...rec, expiresAt: Date.now() - 1, refreshToken: 'dead' }));
    const r = await a.activeLlm()!.run({ prompt: 'x' });
    expect(r.status === 'failed' && r.error).toMatch(/expired or was disconnected/);
    const st = (await a.overview()).connections[2];
    expect(st.state).toBe('not_connected');
    expect(st.account).toBe('kim@example.com');
  });
});

describe('accounts API', () => {
  beforeAll(() => resetDb());

  it('says accounts live in the desktop app when the backend has none', async () => {
    const r = await api(makeEnv(), 'GET', '/api/accounts');
    expect(r.status).toBe(501);
  });

  it('routes to the service, validates input, and never returns a key', async () => {
    const dir = tmp();
    const a = new LocalAccounts({ stateDir: dir, secrets: new FileSecretStore(path.join(dir, 's.json'), randomBytes(32)), claudeStatus: async () => ({ path: null, version: null, loggedIn: false, authMethod: null, apiProvider: null, email: null, subscriptionType: null, orgName: null, error: null }) });
    const env = makeEnv({ ACCOUNTS: a });
    const o = await api(env, 'GET', '/api/accounts');
    expect(o.status).toBe(200);
    expect(o.data.connections.map((c: { id: string }) => c.id)).toEqual(['claude_code', 'anthropic_key', 'chatgpt', 'openai_key']);
    expect((await api(env, 'PUT', '/api/accounts/chatgpt/key', { key: 'sk-whatever-123' })).status).toBe(404);
    expect((await api(env, 'PUT', '/api/accounts/openai_key/key', { key: 'nope' })).status).toBe(422);
    const bad = await api(env, 'PUT', '/api/accounts/openai_key/key', { key: 'pk-not-openai' });
    expect(bad.status).toBe(422);
    expect(bad.data.error).toMatch(/start with sk-/);
    expect((await api(env, 'POST', '/api/accounts/nothing/check')).status).toBe(404);
    expect((await api(env, 'PUT', '/api/accounts/preferred', { id: 'openai_key' })).data.preferred).toBe('openai_key');
    const cc = await api(env, 'POST', '/api/accounts/claude_code/sign-in');
    expect(cc.status).toBe(409);
    expect(cc.data.error).toMatch(/Install Claude Code first/);
  });
});
