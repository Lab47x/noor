// Picks the provider for a capability. The language model comes from the person's connected account (Settings,
// Accounts). Images, narration and sound effects come from the workspace's choice in Settings, Media providers,
// when that provider's key is present; "auto" takes the first provider with a key. Stubs are the fallback, so the
// whole loop runs without keys and every placeholder says so.
import { VIDEO_ENABLED, type Capability } from '../../shared/domain';
import { AUTO_ORDER, MEDIA_CAPABILITIES, PROVIDER_KEY, PROVIDER_LABEL, modelInfo, parseChoice, type MediaCapability, type MediaSettings } from '../../shared/media';
import type { Env } from '../context';
import { elevenSfx, elevenSpeech } from './elevenlabs';
import { geminiImage } from './gemini';
import { openaiImage } from './openaiImage';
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

const isMedia = (c: Capability): c is MediaCapability => (MEDIA_CAPABILITIES as readonly string[]).includes(c);

/** The real provider a workspace's choice resolves to, or null (no key, or placeholders chosen). */
function mediaProvider(capability: MediaCapability, settings: MediaSettings | undefined, env?: Env): Provider | null {
  const keys = env?.MEDIA_KEYS;
  if (!keys) return null;
  const choice = settings?.[capability] ?? 'auto';
  const order = choice === 'auto' ? AUTO_ORDER[capability] : choice === 'stub' ? [] : [choice];
  for (const c of order) {
    const pick = parseChoice(c);
    if (!pick || !modelInfo(pick.provider, pick.model) || modelInfo(pick.provider, pick.model)!.capability !== capability) continue;
    const key = keys.key(PROVIDER_KEY[pick.provider]);
    if (!key) continue;
    const ep = keys.endpoints[pick.provider];
    if (capability === 'image') return (pick.provider === 'gemini' ? geminiImage({ key, model: pick.model, ...ep }) : openaiImage({ key, model: pick.model, ...ep })) as Provider;
    if (capability === 'speech') return elevenSpeech({ key, model: pick.model, ...ep, defaultVoice: () => keys.defaultVoice() }) as Provider;
    return elevenSfx({ key, model: pick.model, ...ep }) as Provider;
  }
  return null;
}

export function providerFor(capability: Capability, env?: Env, settings?: MediaSettings): Provider {
  if (capability === 'llm') {
    const llm = connectedLlm(env);
    if (llm) return llm as Provider;
  }
  if (isMedia(capability)) {
    const real = mediaProvider(capability, settings, env);
    if (real) return real;
  }
  const p = STUBS[capability];
  if (!p) throw new Error(`No provider for ${capability}`);
  return p;
}

/** Why a media job would use a placeholder, in a sentence; null when a real provider answers. */
export function placeholderReason(capability: MediaCapability, settings: MediaSettings | undefined, env?: Env): string | null {
  if (mediaProvider(capability, settings, env)) return null;
  const choice = settings?.[capability] ?? 'auto';
  if (choice === 'stub') return 'This workspace uses placeholders for this.';
  const pick = parseChoice(choice);
  if (pick) {
    const name = PROVIDER_LABEL[pick.provider];
    return `Add ${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name} key in Settings, Media providers.`;
  }
  return capability === 'image' ? 'Add a Google Gemini or OpenAI key in Settings, Media providers.' : 'Add an ElevenLabs key in Settings, Media providers.';
}

export function providerStatus(env?: Env, settings?: MediaSettings) {
  return (Object.keys(STUBS) as Capability[]).map(cap => {
    const p = providerFor(cap, env, settings);
    const label = p.id === 'stub' ? 'Placeholder' : (modelInfo(p.id, p.model)?.label ?? p.model);
    return {
      capability: cap, provider: p.id, model: p.model, label, stub: p.id === 'stub',
      coming_soon: cap === 'video' && !VIDEO_ENABLED,
      ...(isMedia(cap) ? { reason: placeholderReason(cap, settings, env) } : {}),
    };
  });
}
