// Where providers come from. Callers ask a ProviderSource for a capability and get a provider that is ready to call,
// with its label, or the placeholder and the reason in a sentence the person can act on. Keys, endpoints, the order
// "auto" tries, the default voice and waiting for stored keys to load all stay behind this seam.
//
// Two adapters: keyedProviders (the desktop backend: the language model from Settings, Accounts, and images,
// narration and sound effects from the workspace's choice in Settings, Media providers when that provider's key is
// present) and, in tests, test/fakes.ts scriptedProviders. Stubs are the fallback, so the whole loop runs without keys.
import { VIDEO_COMING_SOON, VIDEO_ENABLED, type Capability } from '../../shared/domain';
import { AUTO_ORDER, MEDIA_CAPABILITIES, PROVIDER_KEY, PROVIDER_LABEL, modelInfo, parseChoice, type MediaCapability, type MediaSettings } from '../../shared/media';
import type { AccountsService } from '../accounts';
import type { Env } from '../context';
import type { MediaKeysService } from '../mediaKeys';
import { elevenSfx, elevenSpeech } from './elevenlabs';
import { geminiImage } from './gemini';
import { openaiImage } from './openaiImage';
import type { Provider } from './types';
import { stubImage, stubLlm, stubMusic, stubRender, stubSfx, stubSpeech, stubVideo } from './stub';

export interface ProviderPick<C extends Capability = Capability> {
  provider: Provider<C>;
  /** What to call it: the model's name, or "Placeholder". */
  label: string;
  /** Why a placeholder answers, in a sentence; null when a real provider does. */
  placeholder: string | null;
  /** The person's plan can't be used and nothing may cost money unasked: work waits instead of using the placeholder. */
  paused?: boolean;
}

export interface ProviderSource {
  /**
   * The provider for a capability, under a workspace's Media providers settings. Resolves once stored keys and
   * accounts are loaded, so the first call after launch gets the same answer as every later one.
   */
  pick<C extends Capability>(capability: C, settings?: MediaSettings): Promise<ProviderPick<C>>;
}

const STUBS: Partial<Record<Capability, Provider>> = {
  image: stubImage as Provider,
  video: stubVideo as Provider,
  speech: stubSpeech as Provider,
  sfx: stubSfx as Provider,
  music: stubMusic as Provider,
  llm: stubLlm as Provider,
  render: stubRender as Provider,
};

export const NO_MODEL = 'No language model is connected. Connect one in Settings, Accounts.';

const isMedia = (c: Capability): c is MediaCapability => (MEDIA_CAPABILITIES as readonly string[]).includes(c);

/** The placeholder for a capability, and why it answers when nothing else does. */
export function placeholder<C extends Capability>(capability: C, why: string): ProviderPick<C> {
  const p = STUBS[capability];
  if (!p) throw new Error(`No provider for ${capability}`);
  return { provider: p as Provider<C>, label: 'Placeholder', placeholder: why };
}

const labelOf = (p: Provider) => modelInfo(p.id, p.model)?.label ?? p.model;

/** A real provider, labelled. */
export const real = <C extends Capability>(p: Provider<C>): ProviderPick<C> => ({ provider: p, label: labelOf(p as Provider), placeholder: null });

function mediaReason(capability: MediaCapability, settings: MediaSettings | undefined): string {
  const choice = settings?.[capability] ?? 'auto';
  if (choice === 'stub') return 'This workspace uses placeholders for this.';
  const pick = parseChoice(choice);
  if (pick) {
    const name = PROVIDER_LABEL[pick.provider];
    return `Add ${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name} key in Settings, Media providers.`;
  }
  return capability === 'image' ? 'Add a Google Gemini or OpenAI key in Settings, Media providers.' : 'Add an ElevenLabs key in Settings, Media providers.';
}

/** The real provider a workspace's choice resolves to, or null (no key, or placeholders chosen). Keys must be loaded. */
function mediaProvider(capability: MediaCapability, settings: MediaSettings | undefined, keys: MediaKeysService): Provider | null {
  const choice = settings?.[capability] ?? 'auto';
  const order = choice === 'auto' ? AUTO_ORDER[capability] : choice === 'stub' ? [] : [choice];
  for (const c of order) {
    const pick = parseChoice(c);
    if (!pick || modelInfo(pick.provider, pick.model)?.capability !== capability) continue;
    const key = keys.key(PROVIDER_KEY[pick.provider]);
    if (!key) continue;
    const ep = keys.endpoints[pick.provider];
    if (capability === 'image') return (pick.provider === 'gemini' ? geminiImage({ key, model: pick.model, ...ep }) : openaiImage({ key, model: pick.model, ...ep })) as Provider;
    if (capability === 'speech') return elevenSpeech({ key, model: pick.model, ...ep, defaultVoice: () => keys.defaultVoice() }) as Provider;
    return elevenSfx({ key, model: pick.model, ...ep }) as Provider;
  }
  return null;
}

/** The desktop backend's adapter: the person's connected model and the workspace's media keys. */
export function keyedProviders(o: { ACCOUNTS?: AccountsService; MEDIA_KEYS?: MediaKeysService }): ProviderSource {
  return {
    async pick<C extends Capability>(capability: C, settings?: MediaSettings): Promise<ProviderPick<C>> {
      if (capability === 'llm') {
        await o.ACCOUNTS?.whenReady?.();
        const llm = o.ACCOUNTS?.activeLlm() ?? null;
        if (llm) return real(llm as Provider<C>);
        const paused = o.ACCOUNTS?.llmPaused?.() ?? null;
        return { ...placeholder(capability, paused ?? NO_MODEL), paused: !!paused };
      }
      if (isMedia(capability)) {
        if (!o.MEDIA_KEYS) return placeholder(capability, mediaReason(capability, settings));
        await o.MEDIA_KEYS.whenReady();
        const p = mediaProvider(capability, settings, o.MEDIA_KEYS);
        return p ? real(p as Provider<C>) : placeholder(capability, mediaReason(capability, settings));
      }
      if (capability === 'video' && !VIDEO_ENABLED) return placeholder(capability, VIDEO_COMING_SOON);
      return placeholder(capability, 'Noor has no provider for this yet.');
    },
  };
}

/** The provider source for a request: the one set on Env (tests), else the desktop backend's keys and accounts. */
export const providersOf = (env?: Env): ProviderSource => env?.PROVIDERS ?? keyedProviders(env ?? {});

/** The connected language model, or null when Noor runs offline. */
export async function connectedLlm(env?: Env): Promise<Provider<'llm'> | null> {
  const p = await providersOf(env).pick('llm');
  return p.placeholder ? null : p.provider;
}

/** Why text work waits for the person (their plan is used up or signed out), or null. */
export async function pausedLlm(env?: Env): Promise<string | null> {
  const p = await providersOf(env).pick('llm');
  return p.paused ? p.placeholder : null;
}

/** One status line per capability, for Settings and the project overview. */
export async function providerStatus(env?: Env, settings?: MediaSettings) {
  const source = providersOf(env);
  return Promise.all((Object.keys(STUBS) as Capability[]).map(async cap => {
    const { provider: p, label, placeholder: why, paused } = await source.pick(cap, settings);
    return {
      capability: cap, provider: p.id, model: p.model, label, stub: p.id === 'stub', billing: p.billing ?? 'paid', paused: !!paused,
      coming_soon: cap === 'video' && !VIDEO_ENABLED,
      ...(isMedia(cap) ? { reason: why } : {}),
    };
  }));
}
