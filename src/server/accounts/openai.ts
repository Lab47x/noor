// OpenAI calls shared by "Continue with ChatGPT" and an OpenAI API key: the Responses API with
// stream: true and store: false (both required for ChatGPT plan usage), and the model list.
// Docs: developers.openai.com/siwc/token-sharing-open-source/models-and-inference
import { AccountError, type ModelChoice } from '../../api/accounts';

/** The model started on an answer and did not finish it: the tokens OpenAI counted, or 'unknown' when it never said. */
export class UnfinishedAnswer extends AccountError {
  constructor(e: AccountError, public used: { input: number; output: number } | 'unknown') { super(e.message, e.status, e.code); }
}

export const OPENAI_API = 'https://api.openai.com/v1';

export interface ResponsesResult { text: string; model: string; inputTokens: number; outputTokens: number }

type Who = 'chatgpt' | 'openai_key';

/** Turns an OpenAI error into a sentence for the person. */
function explain(who: Who, status: number, code: string | undefined, message: string | undefined): AccountError {
  const plan = who === 'chatgpt';
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return new AccountError('Your ChatGPT plan has reached its limit for apps like Noor. See ChatGPT Settings, Usage. Noor will not retry until you ask.', 429, code);
    case 'subscription_sharing_usage_unavailable':
      return new AccountError('ChatGPT could not check your plan usage just now. Your sign-in is kept. Try again in a minute.', 503, code);
    case 'subscription_sharing_user_not_eligible':
      return new AccountError('This ChatGPT account cannot use its plan in other apps. Use an OpenAI API key instead.', 403, code);
    case 'subscription_sharing_invalid_user':
      return new AccountError('ChatGPT could not confirm this account. Check you picked the right account, or sign in again.', 401, code);
    case 'model_not_found':
      return new AccountError('That model is not available to this account. Pick another one in Settings, Accounts.', 422, code);
  }
  if (status === 401) {
    return plan
      ? new AccountError('ChatGPT did not accept the sign-in. Sign in again in Settings, Accounts.', 401, 'unauthorized')
      : new AccountError('OpenAI did not accept this API key.', 401, 'unauthorized');
  }
  if (status === 429) return new AccountError(plan ? 'ChatGPT is limiting requests right now. Try again shortly.' : 'OpenAI is limiting requests for this key right now. Try again shortly.', 429, code ?? 'rate_limited');
  if (status >= 500) return new AccountError('OpenAI had a problem on its side. Try again shortly.', 503, code ?? 'server_error');
  return new AccountError(message ? `OpenAI: ${message}` : `OpenAI returned an error (${status}).`, 502, code ?? 'openai_error');
}

async function failure(who: Who, res: Response): Promise<AccountError> {
  let code: string | undefined, message: string | undefined;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; type?: string } | string };
    if (typeof body.error === 'string') code = body.error;
    else { code = body.error?.code ?? body.error?.type; message = body.error?.message; }
  } catch { /* not JSON */ }
  return explain(who, res.status, code, message);
}

/** Reads a server-sent event stream and yields each event's JSON payload. */
async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, any>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    buf += decoder.decode(value, { stream: !done });
    let cut: number;
    while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut).replace(/^\r?\n\r?\n/, '');
      const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch { /* skip a malformed event */ }
    }
    if (done) return;
  }
}

export async function createResponse(o: {
  who: Who; token: string; model: string; instructions?: string; input: string;
  /** Caps what the answer may use, reasoning included, for requests billed by the token. */
  maxOutputTokens?: number;
  baseUrl?: string; fetch?: typeof fetch; signal?: AbortSignal;
}): Promise<ResponsesResult> {
  const doFetch = o.fetch ?? fetch;
  const res = await doFetch(`${o.baseUrl ?? OPENAI_API}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      model: o.model,
      ...(o.instructions ? { instructions: o.instructions } : {}),
      input: [{ role: 'user', content: o.input }],
      ...(o.maxOutputTokens ? { max_output_tokens: o.maxOutputTokens } : {}),
      store: false,
      stream: true,
    }),
    signal: o.signal ?? AbortSignal.timeout(10 * 60_000),
  });
  if (!res.ok || !res.body) throw await failure(o.who, res);

  const usedBy = (r: any) => (r?.usage ? { input: r.usage.input_tokens ?? 0, output: r.usage.output_tokens ?? 0 } : 'unknown' as const);
  let text = '';
  for await (const ev of sse(res.body)) {
    switch (ev.type) {
      case 'response.output_text.delta':
        text += typeof ev.delta === 'string' ? ev.delta : '';
        break;
      case 'response.completed': {
        const r = ev.response ?? {};
        return { text, model: r.model ?? o.model, inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 };
      }
      case 'response.failed': {
        const e = ev.response?.error ?? {};
        // A request OpenAI turned away has no usage; one that broke off half way says what it used.
        const err = explain(o.who, e.code === 'subscription_sharing_usage_limit_exceeded' ? 429 : 502, e.code, e.message);
        throw ev.response?.usage ? new UnfinishedAnswer(err, usedBy(ev.response)) : err;
      }
      case 'response.incomplete': {
        const why = ev.response?.incomplete_details?.reason;
        throw new UnfinishedAnswer(new AccountError(`The model stopped before finishing${why ? ` (${String(why).replace(/_/g, ' ')})` : ''}.`, 502, 'incomplete'), usedBy(ev.response));
      }
      case 'error':
        throw explain(o.who, 502, ev.code ?? ev.error?.code, ev.message ?? ev.error?.message);
    }
  }
  throw new UnfinishedAnswer(new AccountError('The connection to OpenAI ended before the answer was complete. Try again.', 502, 'interrupted'), 'unknown');
}

const NOT_TEXT = /(audio|realtime|tts|transcribe|image|dall-e|embedding|moderation|search|whisper|instruct|davinci|babbage|codex|computer-use|deep-research)/i;

/**
 * Models this sign-in can use. ChatGPT sign-ins get an account-specific list (`models` with `slug`,
 * `display_name`, `visibility`; keep `visibility: "list"` in server order). API keys get the usual
 * `data` list, newest first, text models only.
 */
export async function listModels(o: { who: Who; token: string; baseUrl?: string; fetch?: typeof fetch }): Promise<ModelChoice[]> {
  const res = await (o.fetch ?? fetch)(`${o.baseUrl ?? OPENAI_API}/models`, {
    headers: { authorization: `Bearer ${o.token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw await failure(o.who, res);
  const body = (await res.json()) as {
    models?: { slug: string; display_name?: string; visibility?: string }[];
    data?: { id: string; created?: number }[];
  };
  if (Array.isArray(body.models)) {
    return body.models.filter(m => m.visibility === 'list' && m.slug).map(m => ({ id: m.slug, label: m.display_name || m.slug }));
  }
  return (body.data ?? [])
    .filter(m => /^(gpt-|o\d|chatgpt-)/i.test(m.id) && !NOT_TEXT.test(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map(m => ({ id: m.id, label: m.id }));
}

/** The default for an API key: the newest full-size GPT model, else the newest text model. */
export function defaultOpenAiModel(models: ModelChoice[]): string | null {
  return (models.find(m => /^gpt-\d/.test(m.id) && !/(mini|nano|latest|preview)/.test(m.id)) ?? models[0])?.id ?? null;
}
