// Picks the provider for a capability. Real providers register here when keys are configured,
// e.g. `if (env.FAL_KEY) register(falImage(env.FAL_KEY))`. Stubs are the fallback.
import type { Capability } from '../../shared/domain';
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

export function providerFor(capability: Capability, _env?: Env): Provider {
  const p = STUBS[capability];
  if (!p) throw new Error(`No provider for ${capability}`);
  return p;
}

export function providerStatus(_env?: Env) {
  return (Object.keys(STUBS) as Capability[]).map(cap => ({ capability: cap, provider: STUBS[cap]!.id, model: STUBS[cap]!.model, stub: true }));
}
