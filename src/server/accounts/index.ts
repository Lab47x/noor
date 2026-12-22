// The desktop implementation of Settings, Accounts (src/api/accounts.ts): four ways to connect a model.
//   claude_code    the person's own Claude Code (they sign in to it; Noor never touches its tokens)
//   anthropic_key  an Anthropic API key
//   chatgpt        Continue with ChatGPT (ChatGPT plan usage)
//   openai_key     an OpenAI API key
// Keys and tokens live in the secret store; preferences in accounts.json next to the database.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  AccountError, CONNECTION_IDS, type AccountsOverview, type AccountsService, type ConnectionId, type ConnectionStatus, type ModelChoice,
} from '../../api/accounts';
import { mayHaveCharged, type LlmRequest, type Provider, type ProviderResult } from '../../api/providers/types';
import { SettingsFile, type SecretStore } from '../store';
import { anthropicLlm, checkAnthropicKey, DEFAULT_CLAUDE_MODEL } from './anthropic';
import { ChatGptAuth, SIWC } from './chatgpt';
import { claudeBilling, claudeCodeLlm, claudeCodeStatus, describeClaudeSignIn, openClaudeSignIn, type ClaudeCodeStatus, type PlanSpent } from './claudeCode';
import { createResponse, defaultOpenAiModel, listModels, UnfinishedAnswer } from './openai';
import { costOf, mostItCosts } from './prices';

type KeyId = 'anthropic_key' | 'openai_key';
type PlanId = 'claude_code' | 'chatgpt';

interface KeyCheck { hint: string; ok: boolean; error: string | null; checkedAt: string }

interface AccountSettings {
  /** Per-install id for ChatGPT sign-in (ext_agent_host_id). Not tied to the person. */
  hostId: string | null;
  preferred: ConnectionId | 'auto';
  claudeEnabled: boolean;
  claudePath: string | null;
  /** The person signed in with ChatGPT and has not signed out: a sign-in that ran out pauses work, it is not gone. */
  chatgptEnabled: boolean;
  /** Go on with paid credits or an API key when a plan is used up or signed out. */
  paidFallback: boolean;
  models: Partial<Record<ConnectionId, string | null>>;
  modelLists: Partial<Record<ConnectionId, ModelChoice[]>>;
  keyChecks: Partial<Record<KeyId, KeyCheck>>;
}

const DEFAULTS: AccountSettings = { hostId: null, preferred: 'auto', claudeEnabled: false, claudePath: null, chatgptEnabled: false, paidFallback: false, models: {}, modelLists: {}, keyChecks: {} };

const CLAUDE_CODE_MODELS: ModelChoice[] = [
  { id: '', label: 'Claude Code default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' },
];

export interface AccountsOptions {
  /** Folder for accounts.json and Claude Code's scratch folder (the app's user data folder). */
  stateDir: string;
  secrets: SecretStore;
  /** Tests point these at local fakes. */
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  chatgptDiscoveryUrl?: string;
  chatgptResource?: string;
  fetch?: typeof fetch;
  /** Tests replace Claude Code detection. */
  claudeStatus?: (override: string | null) => Promise<ClaudeCodeStatus>;
  openClaudeSignIn?: (program: string) => Promise<{ opened: boolean; command: string }>;
}

/** ChatGPT does not say when a plan's usage comes back; Noor asks it again after this long. */
const CHATGPT_RETRY_MS = 15 * 60_000;
const OPENAI_MAX_OUTPUT = 16000;
const PLAN_NAME: Record<PlanId, string> = { claude_code: 'Claude', chatgpt: 'ChatGPT' };
const PAID_NAME: Record<ConnectionId, string> = {
  claude_code: 'paid Claude Code usage', anthropic_key: 'your Anthropic API key', chatgpt: 'ChatGPT credits', openai_key: 'your OpenAI API key',
};

const now = () => new Date().toISOString();
const clock = (at: number) => {
  const d = new Date(at), today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString('en-US', { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
};
const hint = (key: string) => key.slice(-4);

export class LocalAccounts implements AccountsService {
  private settings: SettingsFile<AccountSettings>;
  private s: AccountSettings = DEFAULTS;
  private keys: Partial<Record<KeyId, string>> = {};
  private claude: { status: ClaudeCodeStatus; at: number } | null = null;
  private claudeCheck: Promise<ClaudeCodeStatus> | null = null;
  private chatgptState: ConnectionStatus | null = null;
  private chatgpt: ChatGptAuth;
  /** Plans whose own usage is used up, until when. Kept in memory: after a restart the next request finds out again. */
  private spent: Partial<Record<PlanId, PlanSpent>> = {};
  private ready: Promise<void>;

  constructor(private o: AccountsOptions) {
    this.settings = new SettingsFile(path.join(o.stateDir, 'accounts.json'), DEFAULTS);
    this.chatgpt = new ChatGptAuth({
      secrets: o.secrets,
      hostId: () => this.hostId(),
      onChange: () => { void this.refreshChatGpt(); },
      discoveryUrl: o.chatgptDiscoveryUrl,
      resource: o.chatgptResource,
      fetch: o.fetch,
    });
    this.ready = this.load();
  }

  private async load() {
    this.s = await this.settings.read();
    for (const id of ['anthropic_key', 'openai_key'] as const) {
      const k = await this.o.secrets.get(id);
      if (k) this.keys[id] = k;
    }
    await this.refreshChatGpt();
    if (this.s.claudeEnabled) void this.claudeStatus(0);
  }

  private async save(change: (s: AccountSettings) => AccountSettings) {
    this.s = await this.settings.update(change);
  }

  private async hostId(): Promise<string> {
    if (!this.s.hostId) await this.save(s => ({ ...s, hostId: s.hostId ?? `urn:uuid:${randomUUID()}` }));
    return this.s.hostId!;
  }

  // ---- Claude Code

  /** Claude Code's sign-in, checked at most every `maxAgeMs`. One check runs at a time. */
  private claudeStatus(maxAgeMs = 30_000): Promise<ClaudeCodeStatus> {
    if (this.claude && Date.now() - this.claude.at < maxAgeMs) return Promise.resolve(this.claude.status);
    if (!this.claudeCheck) {
      const check = this.o.claudeStatus ?? claudeCodeStatus;
      this.claudeCheck = check(this.s.claudePath)
        .then(status => { this.claude = { status, at: Date.now() }; return status; })
        .finally(() => { this.claudeCheck = null; });
    }
    return this.claudeCheck;
  }

  private claudeConnection(st: ClaudeCodeStatus | null): ConnectionStatus {
    const base = { id: 'claude_code' as const, account: st?.email ?? null, model: this.s.models.claude_code ?? null, models: CLAUDE_CODE_MODELS,
      path: st?.path ?? null, version: st?.version ?? null, signedIn: !!st?.loggedIn, billing: st?.loggedIn ? claudeBilling(st) : 'plan' as const, spentUntil: this.spentUntil('claude_code'), checkedAt: this.claude ? new Date(this.claude.at).toISOString() : null };
    if (!st) return { ...base, state: 'not_connected', detail: 'Use the Claude Code already signed in on this computer.' };
    if (!st.path) {
      return { ...base, state: this.s.claudeEnabled ? 'needs_attention' : 'not_connected',
        detail: st.error ?? 'Claude Code was not found on this computer. Install it, or tell Noor where it is.' };
    }
    if (st.error) return { ...base, state: 'needs_attention', detail: st.error };
    if (!st.loggedIn) {
      return { ...base, state: this.s.claudeEnabled ? 'needs_attention' : 'not_connected',
        detail: `Claude Code ${st.version} is installed but not signed in.` };
    }
    if (!this.s.claudeEnabled) return { ...base, state: 'not_connected', detail: `Claude Code is signed in on this computer. ${describeClaudeSignIn(st)} Noor is not using it yet.` };
    return { ...base, state: 'connected', detail: describeClaudeSignIn(st) };
  }

  async useClaudeCode(): Promise<ConnectionStatus> {
    await this.ready;
    await this.save(s => ({ ...s, claudeEnabled: true }));
    return this.claudeConnection(await this.claudeStatus(0));
  }

  async claudeSignIn() {
    await this.ready;
    const st = await this.claudeStatus(0);
    if (!st.path) throw new AccountError('Install Claude Code first, then sign in.', 409, 'claude_not_found');
    await this.save(s => ({ ...s, claudeEnabled: true }));
    this.claude = null; // check again after the person signs in
    return (this.o.openClaudeSignIn ?? openClaudeSignIn)(st.path);
  }

  async setClaudePath(p: string | null): Promise<ConnectionStatus> {
    await this.ready;
    if (p && !path.isAbsolute(p)) throw new AccountError('Give the full path to the claude program.', 422, 'invalid_path');
    await this.save(s => ({ ...s, claudePath: p }));
    this.claude = null;
    return this.claudeConnection(await this.claudeStatus(0));
  }

  // ---- API keys

  private keyConnection(id: KeyId): ConnectionStatus {
    const key = this.keys[id];
    const check = this.s.keyChecks[id];
    const vendor = id === 'anthropic_key' ? 'Anthropic' : 'OpenAI';
    const models = this.s.modelLists[id] ?? [];
    const model = this.s.models[id] ?? (id === 'anthropic_key' ? DEFAULT_CLAUDE_MODEL : defaultOpenAiModel(models));
    const base = { id, account: null, model, models, billing: 'paid' as const, keyHint: key ? hint(key) : null, checkedAt: check?.checkedAt ?? null };
    if (!key) {
      return { ...base, state: 'not_connected', detail: id === 'anthropic_key'
        ? 'Paste an API key from the Claude Console. Requests are billed to that account.'
        : 'Paste an API key from the OpenAI platform. Requests are billed to that account.' };
    }
    if (check && !check.ok) return { ...base, state: 'needs_attention', detail: check.error ?? `${vendor} did not accept this key.` };
    return { ...base, state: 'connected', detail: `Key ending in ${hint(key)}. Requests are billed to your ${vendor} account.` };
  }

  async setKey(id: KeyId, key: string): Promise<ConnectionStatus> {
    await this.ready;
    const looksRight = id === 'anthropic_key' ? /^sk-ant-/.test(key) : /^sk-/.test(key);
    if (!looksRight) throw new AccountError(id === 'anthropic_key' ? 'Anthropic keys start with sk-ant-.' : 'OpenAI keys start with sk-.', 422, 'invalid_key');
    const models = id === 'anthropic_key'
      ? await checkAnthropicKey(key, this.o.anthropicBaseUrl)
      : await listModels({ who: 'openai_key', token: key, baseUrl: this.o.openaiBaseUrl, fetch: this.o.fetch });
    await this.o.secrets.set(id, key);
    this.keys[id] = key;
    await this.save(s => ({
      ...s,
      modelLists: { ...s.modelLists, [id]: models },
      keyChecks: { ...s.keyChecks, [id]: { hint: hint(key), ok: true, error: null, checkedAt: now() } },
    }));
    return this.keyConnection(id);
  }

  private async recheckKey(id: KeyId): Promise<ConnectionStatus> {
    const key = this.keys[id];
    if (!key) return this.keyConnection(id);
    try {
      const models = id === 'anthropic_key'
        ? await checkAnthropicKey(key, this.o.anthropicBaseUrl)
        : await listModels({ who: 'openai_key', token: key, baseUrl: this.o.openaiBaseUrl, fetch: this.o.fetch });
      await this.save(s => ({ ...s, modelLists: { ...s.modelLists, [id]: models }, keyChecks: { ...s.keyChecks, [id]: { hint: hint(key), ok: true, error: null, checkedAt: now() } } }));
    } catch (e) {
      const err = e instanceof AccountError ? e : new AccountError('Could not check the key.', 503);
      // Only a rejected key needs attention; being offline does not.
      if (err.status === 401 || err.status === 403) {
        await this.save(s => ({ ...s, keyChecks: { ...s.keyChecks, [id]: { hint: hint(key), ok: false, error: err.message, checkedAt: now() } } }));
      } else throw err;
    }
    return this.keyConnection(id);
  }

  /** A stored API key and whether its provider last accepted it (Settings, Media providers reuses the OpenAI key for images). */
  apiKey(id: KeyId): { key: string | null; ok: boolean } {
    return { key: this.keys[id] ?? null, ok: this.s.keyChecks[id]?.ok !== false };
  }

  /** Resolves once stored keys are read. */
  keysReady() { return this.ready; }

  /** Resolves once activeLlm() can answer: keys are read and Claude Code, when used, has said how it is signed in. */
  async whenReady() {
    await this.ready;
    if (this.s.claudeEnabled && !this.claude) await this.claudeStatus(0).catch(() => undefined);
  }

  // ---- ChatGPT

  private async refreshChatGpt(): Promise<ConnectionStatus> {
    const r = await this.chatgpt.read();
    const models = this.s.modelLists.chatgpt ?? [];
    const base = { id: 'chatgpt' as const, account: r?.email ?? null, model: this.s.models.chatgpt ?? models[0]?.id ?? null, models, billing: 'plan' as const, spentUntil: this.spentUntil('chatgpt'), checkedAt: null };
    let st: ConnectionStatus;
    if (this.chatgpt.signingIn) st = { ...base, state: 'signing_in', detail: 'Finish signing in in your browser. Noor waits up to 10 minutes.' };
    else if (r?.accessToken && !r.scopes.includes(SIWC.planScope)) {
      st = { ...base, state: 'needs_attention', detail: `Signed in${r.email ? ` as ${r.email}` : ''}, but ChatGPT plan usage is off. Sign in again and allow it, or use an OpenAI API key.` };
    } else if (r?.accessToken) {
      st = { ...base, state: 'connected', detail: `Signed in${r.email ? ` as ${r.email}` : ''}. Eligible requests use your ChatGPT plan.` };
    } else if (this.chatgpt.lastError) st = { ...base, state: 'needs_attention', detail: this.chatgpt.lastError };
    else st = { ...base, state: 'not_connected', detail: r?.email ? `Signed out. Continue with ChatGPT to sign in as ${r.email} again.` : 'Use your ChatGPT Plus or Pro plan.' };
    this.chatgptState = st;
    if (st.state === 'connected' && !this.s.chatgptEnabled) await this.save(s => ({ ...s, chatgptEnabled: true }));
    if (st.state === 'connected' && !models.length) void this.loadChatGptModels().catch(() => {});
    return st;
  }

  private async loadChatGptModels(): Promise<ModelChoice[]> {
    const r = await this.chatgpt.access();
    const models = await listModels({ who: 'chatgpt', token: r.accessToken!, baseUrl: this.o.openaiBaseUrl, fetch: this.o.fetch });
    await this.save(s => ({ ...s, modelLists: { ...s.modelLists, chatgpt: models } }));
    if (this.chatgptState) this.chatgptState = { ...this.chatgptState, models, model: this.s.models.chatgpt ?? models[0]?.id ?? null };
    return models;
  }

  async chatgptSignIn(opts: { differentAccount?: boolean }) {
    await this.ready;
    if (opts.differentAccount) await this.save(s => ({ ...s, modelLists: { ...s.modelLists, chatgpt: [] }, models: { ...s.models, chatgpt: null } }));
    const url = await this.chatgpt.start(opts);
    return { url };
  }

  async chatgptCancel() {
    this.chatgpt.cancel();
    await this.refreshChatGpt();
  }

  // ---- overview, models, preference

  async overview(): Promise<AccountsOverview> {
    await this.ready;
    const claude = await this.claudeStatus().catch(() => null);
    const connections: ConnectionStatus[] = [
      this.claudeConnection(claude),
      this.keyConnection('anthropic_key'),
      await this.refreshChatGpt(),
      this.keyConnection('openai_key'),
    ];
    return { connections, preferred: this.s.preferred, paidFallback: this.s.paidFallback, ...this.route(connections) };
  }

  /**
   * Which connection answers, or why none does. A plan the person set up is never swapped for something that costs
   * money unless they allowed it (`paidFallback`): work pauses and says so. Another plan of theirs may step in.
   */
  private route(connections: ConnectionStatus[]): { active: ConnectionId | null; paused: string | null } {
    const get = (id: ConnectionId) => connections.find(c => c.id === id)!;
    const costs = (id: ConnectionId) => get(id).billing === 'paid' || !!this.planSpent(id)?.onCredits;
    const usable = (id: ConnectionId) => {
      const spent = this.planSpent(id);
      return get(id).state === 'connected' && (!spent || (spent.onCredits && this.s.paidFallback));
    };
    const { preferred } = this.s;
    if (preferred !== 'auto' && usable(preferred)) return { active: preferred, paused: null };
    const order = [...CONNECTION_IDS.filter(id => !costs(id)), ...CONNECTION_IDS.filter(costs)];
    const next = order.find(usable) ?? null;
    if (next && !costs(next)) return { active: next, paused: null };
    // What is left costs money, or nothing is left.
    const inUse = { claude_code: this.s.claudeEnabled && get('claude_code').billing === 'plan', chatgpt: this.s.chatgptEnabled };
    const wanted: PlanId[] = preferred === 'auto' ? ['claude_code', 'chatgpt'] : preferred === 'claude_code' || preferred === 'chatgpt' ? [preferred] : [];
    const waiting = wanted.find(id => inUse[id] && !usable(id));
    if (!waiting || (next && this.s.paidFallback)) return { active: next, paused: null };
    const spent = this.planSpent(waiting);
    if (!next && !spent) return { active: null, paused: null };
    const why = spent ? `Your ${PLAN_NAME[waiting]} plan's usage is used up until about ${clock(spent.until)}.` : `Your ${PLAN_NAME[waiting]} plan can't be used right now: ${get(waiting).detail}`;
    const instead = next ?? (spent?.onCredits ? waiting : null);
    return { active: null, paused: instead
      ? `${why} Noor paused text work instead of spending money on ${PAID_NAME[instead]}. You can allow that in Settings, Budget.`
      : `${why} Text work waits until then.` };
  }

  private planSpent(id: ConnectionId): PlanSpent | null {
    const p = id === 'claude_code' || id === 'chatgpt' ? this.spent[id] : undefined;
    return p && p.until > Date.now() ? p : null;
  }

  private spentUntil(id: PlanId): string | null {
    const p = this.planSpent(id);
    return p ? new Date(p.until).toISOString() : null;
  }

  async setPaidFallback(on: boolean): Promise<AccountsOverview> {
    await this.ready;
    await this.save(s => ({ ...s, paidFallback: on }));
    return this.overview();
  }

  async check(id: ConnectionId): Promise<ConnectionStatus> {
    await this.ready;
    // The person asks: a plan that was used up gets another try.
    if (id === 'claude_code' || id === 'chatgpt') delete this.spent[id];
    if (id === 'claude_code') return this.claudeConnection(await this.claudeStatus(0));
    if (id === 'chatgpt') {
      const st = await this.refreshChatGpt();
      if (st.state === 'connected') {
        try { await this.loadChatGptModels(); } catch (e) { if (e instanceof AccountError && e.status === 401) this.chatgpt.lastError = e.message; }
        return this.refreshChatGpt();
      }
      return st;
    }
    return this.recheckKey(id);
  }

  async disconnect(id: ConnectionId): Promise<{ warning?: string }> {
    await this.ready;
    if (id === 'claude_code') {
      // Noor stops using it. The person stays signed in to Claude Code, which is theirs.
      await this.save(s => ({ ...s, claudeEnabled: false }));
      return {};
    }
    if (id === 'chatgpt') {
      const warning = await this.chatgpt.signOut();
      await this.refreshChatGpt();
      await this.save(s => ({ ...s, chatgptEnabled: false }));
      return warning ? { warning } : {};
    }
    await this.o.secrets.delete(id);
    delete this.keys[id];
    await this.save(s => {
      const keyChecks = { ...s.keyChecks }; delete keyChecks[id];
      return { ...s, keyChecks, modelLists: { ...s.modelLists, [id]: [] } };
    });
    return {};
  }

  async setModel(id: ConnectionId, model: string | null): Promise<ConnectionStatus> {
    await this.ready;
    const list = id === 'claude_code' ? CLAUDE_CODE_MODELS : this.s.modelLists[id] ?? [];
    if (model && list.length && !list.some(m => m.id === model)) throw new AccountError('That model is not in the list for this connection.', 422, 'unknown_model');
    await this.save(s => ({ ...s, models: { ...s.models, [id]: model } }));
    if (id === 'claude_code') return this.claudeConnection(this.claude?.status ?? null);
    if (id === 'chatgpt') return this.refreshChatGpt();
    return this.keyConnection(id);
  }

  async setPreferred(id: ConnectionId | 'auto'): Promise<AccountsOverview> {
    await this.ready;
    await this.save(s => ({ ...s, preferred: id }));
    return this.overview();
  }

  // ---- the model the coordinator and agents use

  /** What is known now, without asking anyone. */
  private lastKnown(): ConnectionStatus[] {
    return [
      this.claudeConnection(this.claude?.status ?? null),
      this.keyConnection('anthropic_key'),
      this.chatgptState ?? { id: 'chatgpt', state: 'not_connected' } as ConnectionStatus,
      this.keyConnection('openai_key'),
    ];
  }

  llmPaused(): string | null { return this.route(this.lastKnown()).paused; }

  activeLlm(): Provider<'llm'> | null {
    const { active } = this.route(this.lastKnown());
    switch (active) {
      case 'claude_code': {
        const st = this.claude!.status;
        return claudeCodeLlm({
          program: st.path!, model: this.s.models.claude_code || null, workDir: path.join(this.o.stateDir, 'claude-code'),
          billing: this.planSpent('claude_code')?.onCredits ? 'paid' : claudeBilling(st),
          envKey: /^ANTHROPIC_/.test(st.apiKeySource ?? ''),
          onPlanSpent: p => { this.spent.claude_code = p; },
          onSignInChanged: () => { void this.claudeStatus(0).catch(() => undefined); },
        });
      }
      case 'anthropic_key':
        return anthropicLlm({ key: this.keys.anthropic_key!, model: this.s.models.anthropic_key ?? null, baseURL: this.o.anthropicBaseUrl });
      case 'chatgpt':
        return this.openAiLlm('chatgpt');
      case 'openai_key':
        return this.openAiLlm('openai_key');
      default:
        return null;
    }
  }

  private openAiLlm(id: 'chatgpt' | 'openai_key'): Provider<'llm'> {
    const pickModel = async (): Promise<string> => {
      const chosen = this.s.models[id];
      if (chosen) return chosen;
      const list = this.s.modelLists[id]?.length ? this.s.modelLists[id]! : id === 'chatgpt' ? await this.loadChatGptModels() : [];
      const m = id === 'chatgpt' ? list[0]?.id : defaultOpenAiModel(list);
      if (!m) throw new AccountError('No model is available for this account. Check Settings, Accounts.', 422, 'no_model');
      return m;
    };
    const plan = id === 'chatgpt';
    const known = this.s.models[id] ?? (plan ? this.s.modelLists.chatgpt?.[0]?.id : defaultOpenAiModel(this.s.modelLists.openai_key ?? [])) ?? 'openai-default';
    // Reasoning counts toward the cap, so it is never set lower than this.
    const limit = (req: LlmRequest) => Math.max(req.maxTokens ?? 0, OPENAI_MAX_OUTPUT);
    return {
      id: id === 'chatgpt' ? 'chatgpt' : 'openai',
      capability: 'llm',
      model: known,
      billing: plan ? 'plan' : 'paid',
      estimate: req => (plan ? 0 : mostItCosts('openai', known, req, limit(req))),
      run: async (req: LlmRequest): Promise<ProviderResult> => {
        let model = known;
        try {
          model = await pickModel();
          const token = id === 'chatgpt' ? (await this.chatgpt.access()).accessToken! : this.keys.openai_key!;
          const r = await createResponse({ who: id, token, model, instructions: req.system, input: req.prompt, ...(plan ? {} : { maxOutputTokens: limit(req) }), baseUrl: this.o.openaiBaseUrl, fetch: this.o.fetch });
          return {
            status: 'succeeded',
            costUsd: plan ? 0 : costOf('openai', r.model, { input: r.inputTokens, output: r.outputTokens }),
            outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: r.text,
              meta: { via: id, served_by: r.model, input_tokens: r.inputTokens, output_tokens: r.outputTokens } }],
          };
        } catch (e) {
          if (plan && e instanceof AccountError && e.status === 401) void this.refreshChatGpt();
          if (plan && e instanceof AccountError && e.code === 'subscription_sharing_usage_limit_exceeded') this.spent.chatgpt = { until: Date.now() + CHATGPT_RETRY_MS, onCredits: false };
          const most = () => mostItCosts('openai', model, req, limit(req));
          const costUsd = plan ? 0
            : e instanceof UnfinishedAnswer ? (e.used === 'unknown' ? most() : costOf('openai', model, e.used))
            : e instanceof AccountError || !mayHaveCharged(e) ? 0 : most();
          return { status: 'failed', error: e instanceof AccountError ? e.message : 'Could not reach OpenAI.', costUsd };
        }
      },
    };
  }
}
