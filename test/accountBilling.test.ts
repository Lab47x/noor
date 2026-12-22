// How text work is paid for: a plan costs nothing, a key costs what its tokens cost, and neither turns into the other
// without the person's word.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalAccounts } from '../src/server/accounts';
import { claudeBilling, claudeCodeLlm, claudeCodeStatus, claudeEnv, describeClaudeSignIn, type ClaudeCodeStatus, type PlanSpent } from '../src/server/accounts/claudeCode';
import { costOf, mostItCosts, priceOf } from '../src/server/accounts/prices';
import { FileSecretStore } from '../src/server/store';
import { fakeAnthropic, fakeOpenAI, type FakeAnthropic, type FakeOpenAI } from './fakes';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noor-bill-'));
const isWin = process.platform === 'win32';
const signedIn: ClaudeCodeStatus = { path: '/usr/local/bin/claude', version: '2.1.337', loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'sam@example.com', subscriptionType: 'max', orgName: null, error: null };

describe('how Claude Code is signed in', () => {
  it.skipIf(isWin)('leaves an API key set on the computer out when the person is signed in with a plan', async () => {
    const fake = path.join(tmp(), 'claude');
    // Like the real one: a key in the environment wins over the sign-in, and is billed.
    const script = (own: string) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.337 (Claude Code)"; exit 0; fi
if [ -n "$ANTHROPIC_API_KEY" ]; then echo '{"loggedIn": true, "authMethod": "api_key", "apiProvider": "firstParty", "apiKeySource": "ANTHROPIC_API_KEY"}'; exit 0; fi
echo '${own}'
`;
    const before = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-from-another-tool';
    try {
      fs.writeFileSync(fake, script('{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "email": "sam@example.com", "subscriptionType": "max"}'), { mode: 0o755 });
      const plan = await claudeCodeStatus(fake);
      expect(claudeBilling(plan)).toBe('plan');
      expect(describeClaudeSignIn(plan)).toBe('Signed in as sam@example.com, Claude Max plan. Noor leaves out the Anthropic API key set on this computer, so it is not billed.');
      expect(claudeEnv()).not.toHaveProperty('ANTHROPIC_API_KEY');
      // With no plan, the key is how the person signs in. It works, and counts as paid.
      fs.writeFileSync(fake, script('{"loggedIn": false, "authMethod": "none"}'), { mode: 0o755 });
      const key = await claudeCodeStatus(fake);
      expect(key.loggedIn).toBe(true);
      expect(claudeBilling(key)).toBe('paid');
      expect(describeClaudeSignIn(key)).toBe('Claude Code uses an API key (ANTHROPIC_API_KEY) on this computer, billed to that account.');
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before;
    }
  });

  it('counts a Console account and Bedrock as paid', () => {
    expect(claudeBilling(signedIn)).toBe('plan');
    expect(claudeBilling({ ...signedIn, authMethod: 'console', subscriptionType: null })).toBe('paid');
    expect(claudeBilling({ ...signedIn, apiProvider: 'bedrock' })).toBe('paid');
  });
});

describe('what a Claude Code run costs', () => {
  // A stand-in for the claude program: it speaks the same line protocol and plays back the messages it is given.
  const program = (messages: object[]) => {
    const file = path.join(tmp(), 'claude.js');
    fs.writeFileSync(file, `
const messages = ${JSON.stringify(messages)};
const say = m => process.stdout.write(JSON.stringify(m) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type === 'user') { messages.forEach(say); setTimeout(() => process.exit(0), 50); }
});
`);
    return file;
  };
  const id = { session_id: '00000000-0000-4000-8000-000000000000', uuid: '00000000-0000-4000-8000-000000000001' };
  const init = (apiKeySource: string) => ({ type: 'system', subtype: 'init', apiKeySource, cwd: '/', tools: [], mcp_servers: [], model: 'claude-opus-5-6', permissionMode: 'default', slash_commands: [], output_style: 'default', ...id });
  const limits = (info: object) => ({ type: 'rate_limit_event', rate_limit_info: info, ...id });
  const done = { type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: 'Once upon a time', total_cost_usd: 0.42, usage: {}, permission_denials: [], ...id };
  const run = async (messages: object[], billing: 'plan' | 'paid' = 'plan') => {
    const spent: PlanSpent[] = [];
    let changed = 0;
    const llm = claudeCodeLlm({ program: program(messages), model: null, workDir: tmp(), billing, onPlanSpent: p => spent.push(p), onSignInChanged: () => { changed++; } });
    return { r: await llm.run({ prompt: 'Tell a story' }), spent, changed: () => changed, llm };
  };
  const inAnHour = Math.round(Date.now() / 1000) + 3600;

  it('is $0 on a plan, and the reported price on a key', async () => {
    const plan = await run([init('none'), done]);
    expect(plan.r).toMatchObject({ status: 'succeeded', billing: 'plan', costUsd: 0 });
    expect(plan.llm.estimate({ prompt: 'Tell a story' })).toBe(0);
    const key = await run([init('ANTHROPIC_API_KEY'), done], 'paid');
    expect(key.r).toMatchObject({ status: 'succeeded', billing: 'paid', costUsd: 0.42 });
    expect(key.llm.estimate({ prompt: 'Tell a story' })).toBeGreaterThan(0.42);
  });

  it('stops a run that would bill a key instead of the plan', async () => {
    const { r, changed } = await run([init('ANTHROPIC_API_KEY'), done]);
    expect(r).toMatchObject({ status: 'failed', costUsd: 0 });
    expect(r.status === 'failed' && r.error).toMatch(/about to bill an API key instead of your Claude plan, so Noor stopped it/);
    expect(changed()).toBe(1);
  });

  it('counts a run that went on with paid credits, and reports when the plan comes back', async () => {
    const { r, spent } = await run([init('none'), limits({ status: 'allowed', isUsingOverage: true, resetsAt: inAnHour }), done]);
    expect(r).toMatchObject({ status: 'succeeded', billing: 'paid', costUsd: 0.42 });
    expect(spent).toEqual([{ until: inAnHour * 1000, onCredits: true }]);
  });

  it('a used up plan costs nothing and is reported', async () => {
    const { r, spent } = await run([init('none'), limits({ status: 'rejected', resetsAt: inAnHour }), { ...done, is_error: true, result: 'Claude usage limit reached' }]);
    expect(r).toMatchObject({ status: 'failed', costUsd: 0, error: 'Claude Code has reached a usage limit. Try again later.' });
    expect(spent).toEqual([{ until: inAnHour * 1000, onCredits: false }]);
  });
});

describe('prices', () => {
  it('finds a model with a date after its name, and never another model', () => {
    expect(priceOf('anthropic', 'claude-opus-5-5-20261101')).toMatchObject({ input: 4, output: 20 });
    expect(priceOf('anthropic', 'claude-opus-4-5@20251101')).toMatchObject({ input: 5, output: 25 });
    expect(priceOf('anthropic', 'opus')).toEqual(priceOf('anthropic', 'claude-opus-5-6'));
  });

  it('prices a model it does not know like the dearest one, never as free', () => {
    expect(priceOf('anthropic', 'claude-next')).toEqual({ input: 10, output: 50 });
    expect(costOf('openai', 'gpt-9', { input: 1_000_000, output: 0 })).toBe(16);
  });

  it('charges the long-prompt price for the whole request, and holds at least what a request can cost', () => {
    expect(costOf('anthropic', 'claude-haiku-5-5', { input: 100_000, output: 0 })).toBeCloseTo(0.01, 9);
    expect(costOf('anthropic', 'claude-haiku-5-5', { input: 200_000, output: 0 })).toBeCloseTo(0.1, 9);
    expect(mostItCosts('anthropic', 'claude-opus-5-6', { prompt: 'a'.repeat(3000) }, 1000)).toBeCloseTo((1500 * 4 + 1000 * 20) / 1e6, 9);
  });
});

describe('a plan never turns into a bill by itself', () => {
  let anthropic: FakeAnthropic, openai: FakeOpenAI;
  beforeAll(async () => { anthropic = await fakeAnthropic(); openai = await fakeOpenAI(); });
  afterAll(async () => { await anthropic.close(); await openai.close(); });

  const setUp = (status: () => ClaudeCodeStatus) => {
    const dir = tmp();
    return new LocalAccounts({
      stateDir: dir, secrets: new FileSecretStore(path.join(dir, 'secrets.json'), randomBytes(32)),
      anthropicBaseUrl: anthropic.base, openaiBaseUrl: `${openai.base}/v1`, claudeStatus: async () => status(),
    });
  };

  it('uses the plan before a connected key', async () => {
    const a = setUp(() => signedIn);
    await a.setKey('anthropic_key', 'sk-ant-good-key');
    expect(a.activeLlm()?.id).toBe('anthropic');
    await a.useClaudeCode();
    expect(a.activeLlm()).toMatchObject({ id: 'claude_code', billing: 'plan' });
    expect(a.llmPaused()).toBeNull();
  });

  it('pauses when the plan is signed out, and uses the key only when the person allows it', async () => {
    let status = signedIn;
    const a = setUp(() => status);
    await a.setKey('anthropic_key', 'sk-ant-good-key');
    await a.useClaudeCode();
    status = { ...signedIn, loggedIn: false, email: null };
    await a.check('claude_code');
    expect(a.activeLlm()).toBeNull();
    expect(a.llmPaused()).toBe("Your Claude plan can't be used right now: Claude Code 2.1.337 is installed but not signed in. Noor paused text work instead of spending money on your Anthropic API key. You can allow that in Settings, Budget.");
    expect(await a.overview()).toMatchObject({ active: null, paidFallback: false, paused: expect.stringMatching(/paused text work/) });

    expect(await a.setPaidFallback(true)).toMatchObject({ active: 'anthropic_key', paidFallback: true, paused: null });
    expect(a.activeLlm()).toMatchObject({ id: 'anthropic', billing: 'paid' });
    await a.setPaidFallback(false);
    expect(a.activeLlm()).toBeNull();

    // Picking the key by name is the person's word too.
    expect(await a.setPreferred('anthropic_key')).toMatchObject({ active: 'anthropic_key', paused: null });
    await a.setPreferred('auto');
    status = signedIn;
    await a.check('claude_code');
    expect(a.activeLlm()?.id).toBe('claude_code');
  });

  it('goes on with the key after the person stops using Claude Code', async () => {
    const a = setUp(() => signedIn);
    await a.setKey('anthropic_key', 'sk-ant-good-key');
    await a.useClaudeCode();
    await a.disconnect('claude_code');
    expect(a.activeLlm()?.id).toBe('anthropic');
    expect(a.llmPaused()).toBeNull();
  });

  it('caps an OpenAI answer and counts its tokens', async () => {
    const a = setUp(() => ({ ...signedIn, loggedIn: false }));
    await a.setKey('openai_key', 'sk-good-openai-key');
    const llm = a.activeLlm()!;
    expect(llm.billing).toBe('paid');
    const r = await llm.run({ prompt: 'Say hello', maxTokens: 20_000 });
    expect(r.status === 'succeeded' && r.costUsd).toBeCloseTo((12 * 16 + 4 * 60) / 1e6, 9);
    expect(JSON.parse(openai.seen.filter(s => s.path === '/v1/responses').at(-1)!.body).max_output_tokens).toBe(20_000);
    expect(llm.estimate({ prompt: 'Say hello', maxTokens: 20_000 })).toBeGreaterThan(20_000 * 60 / 1e6);
  });
});
