// An Anthropic API key. Calls go through the official SDK; the key comes only from Noor's secret store
// (an explicit apiKey and baseURL, so nothing in the environment changes where requests go).
import Anthropic from '@anthropic-ai/sdk';
import { AccountError, type ModelChoice } from '../../api/accounts';
import { mayHaveCharged, type LlmRequest, type Provider, type ProviderResult } from '../../api/providers/types';
import { costOf, mostItCosts } from './prices';

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
const API = 'https://api.anthropic.com';

const MAX_OUTPUT = 16000;
const outputLimit = (req: LlmRequest) => Math.min(req.maxTokens ?? MAX_OUTPUT, MAX_OUTPUT);

const client = (key: string, baseURL?: string) => new Anthropic({ apiKey: key, baseURL: baseURL ?? API, maxRetries: 1, timeout: 10 * 60_000 });

function explain(e: unknown): AccountError {
  if (e instanceof Anthropic.AuthenticationError) return new AccountError('Anthropic did not accept this API key.', 401, 'unauthorized');
  if (e instanceof Anthropic.PermissionDeniedError) return new AccountError('This API key is not allowed to use that model.', 403, 'forbidden');
  if (e instanceof Anthropic.RateLimitError) return new AccountError('Anthropic is limiting requests for this key right now. Try again shortly.', 429, 'rate_limited');
  if (e instanceof Anthropic.NotFoundError) return new AccountError('That model is not available to this key. Pick another one in Settings, Accounts.', 422, 'model_not_found');
  if (e instanceof Anthropic.APIConnectionError) return new AccountError('Could not reach Anthropic. Check your connection.', 503, 'unreachable');
  if (e instanceof Anthropic.APIError) return new AccountError(`Anthropic returned an error (${e.status ?? 'no status'}).`, 502, 'anthropic_error');
  return new AccountError('Could not reach Anthropic.', 503, 'unreachable');
}

/** Checks a key by listing models (no tokens spent) and returns the models it can use. */
export async function checkAnthropicKey(key: string, baseURL?: string): Promise<ModelChoice[]> {
  try {
    const out: ModelChoice[] = [];
    for await (const m of client(key, baseURL).models.list({ limit: 100 })) {
      out.push({ id: m.id, label: m.display_name || m.id });
      if (out.length >= 100) break;
    }
    return out;
  } catch (e) {
    throw explain(e);
  }
}

export function anthropicLlm(o: { key: string; model: string | null; baseURL?: string }): Provider<'llm'> {
  const model = o.model || DEFAULT_CLAUDE_MODEL;
  return {
    id: 'anthropic',
    capability: 'llm',
    model,
    billing: 'paid',
    estimate: req => mostItCosts('anthropic', model, req, outputLimit(req)),
    async run(req: LlmRequest): Promise<ProviderResult> {
      try {
        // Server-side fallback: if a safety classifier declines, the API re-runs the request on
        // Anthropic's recommended fallback model inside the same call. Effort is set explicitly.
        const res = await client(o.key, o.baseURL).beta.messages.create({
          model,
          max_tokens: outputLimit(req),
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium' },
          ...(req.system ? { system: req.system } : {}),
          messages: [{ role: 'user', content: req.prompt }],
        });
        const costUsd = costOf('anthropic', res.model || model, { input: res.usage.input_tokens, output: res.usage.output_tokens });
        if (res.stop_reason === 'refusal') return { status: 'failed', error: 'Claude declined this request.', costUsd };
        const text = res.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('');
        return {
          status: 'succeeded',
          costUsd,
          outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: text,
            meta: { via: 'anthropic_key', served_by: res.model, input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens } }],
        };
      } catch (e) {
        // An error Anthropic answered with costs nothing; no answer at all may.
        const answered = e instanceof Anthropic.APIError && e.status !== undefined;
        return { status: 'failed', error: explain(e).message, costUsd: !answered && mayHaveCharged(e) ? mostItCosts('anthropic', model, req, outputLimit(req)) : 0 };
      }
    },
  };
}
