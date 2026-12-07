// Picks the provider for a capability. The language model comes from the person's connected account
// (Settings, Accounts: Claude Code, an Anthropic key, ChatGPT or an OpenAI key). Image, video and voice
// providers register here when their keys arrive. Stubs are the fallback.
import { VIDEO_ENABLED, type Capability } from '../../shared/domain';
import type { Env } from '../context';
import type { Provider } from './types';
import { stubImage, stubLlm, stubMusic, stubRender, stubSfx, stubSpeech, stubVideo } from './stub';

const STUBS: Partial<Record<Capability, Provider>> = {
  image: stubImage as Provider,
  video: stubVideo as Provider,
  speech: stubSpeech as Provider,
  sfx: stubSfx as Provider,
  music: stubMusic as Provider,
  llm: stubLlm as Provider,
  render: stubRender as Provider,
};

/** The connected language model, or null when Noor runs offline. */
export function connectedLlm(env?: Env): Provider<'llm'> | null {
  return env?.ACCOUNTS?.activeLlm() ?? null;
}

export function providerFor(capability: Capability, env?: Env): Provider {
  if (capability === 'llm') {
    const llm = connectedLlm(env);
    if (llm) return llm as Provider;
  }
  const p = STUBS[capability];
  if (!p) throw new Error(`No provider for ${capability}`);
  return p;
}

export function providerStatus(env?: Env) {
  return (Object.keys(STUBS) as Capability[]).map(cap => {
    const p = providerFor(cap, env);
    return { capability: cap, provider: p.id, model: p.model, stub: p.id === 'stub', coming_soon: cap === 'video' && !VIDEO_ENABLED };
  });
}
