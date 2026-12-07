// Media providers: which company makes images, narration and sound effects, with which model, at what price.
// The creator adds a key per company in Settings, and each workspace picks a model per job (stored in
// workspaces.default_models.media). Prices are the companies' list API prices, read in December 2026; plan credits
// may make them cheaper. Video generation is not here: it is coming soon (see VIDEO_ENABLED).
import { z } from 'zod';

export const MEDIA_CAPABILITIES = ['image', 'speech', 'sfx'] as const;
export type MediaCapability = (typeof MEDIA_CAPABILITIES)[number];
export const MEDIA_CAPABILITY_LABEL: Record<MediaCapability, string> = { image: 'Images', speech: 'Narration', sfx: 'Ambience and effects' };

/** Keys Settings, Media providers keeps. The OpenAI key lives with the model connections (Settings, Accounts). */
export const MEDIA_KEY_IDS = ['gemini_key', 'elevenlabs_key'] as const;
export type MediaKeyId = (typeof MEDIA_KEY_IDS)[number];
export type ProviderKeyId = MediaKeyId | 'openai_key';

export type MediaProviderId = 'gemini' | 'openai' | 'elevenlabs';
export const PROVIDER_LABEL: Record<MediaProviderId, string> = { gemini: 'Google Gemini', openai: 'OpenAI', elevenlabs: 'ElevenLabs' };
export const PROVIDER_KEY: Record<MediaProviderId, ProviderKeyId> = { gemini: 'gemini_key', openai: 'openai_key', elevenlabs: 'elevenlabs_key' };

export interface MediaModel {
  capability: MediaCapability;
  provider: MediaProviderId;
  /** The provider's model id. */
  model: string;
  label: string;
  note: string;
  /** Price in plain words, shown next to the choice. */
  price: string;
}

export const MEDIA_MODELS: MediaModel[] = [
  { capability: 'image', provider: 'gemini', model: 'gemini-nano-banana-2.1', label: 'Gemini Nano Banana 2.1', note: 'Keeps up to 4 characters consistent from their reference sheets.', price: '$0.05 an image at 2K' },
  { capability: 'image', provider: 'gemini', model: 'gemini-3.1-flash-lite-image', label: 'Gemini Nano Banana 2 Lite', note: 'Cheapest drafts, 1K only.', price: '$0.034 an image' },
  { capability: 'image', provider: 'gemini', model: 'gemini-3-pro-image', label: 'Gemini Nano Banana Pro', note: 'Highest detail, up to 5 characters.', price: '$0.134 an image at 2K' },
  { capability: 'image', provider: 'openai', model: 'gpt-image-2.6-flare', label: 'OpenAI GPT Image 2.6 Flare', note: 'Fast everyday images.', price: 'About $0.04 an image' },
  { capability: 'image', provider: 'openai', model: 'gpt-image-2.6-sunburst', label: 'OpenAI GPT Image 2.6 Sunburst', note: 'Most precise when working from reference images.', price: 'About $0.05 an image' },
  { capability: 'speech', provider: 'elevenlabs', model: 'eleven_v4', label: 'ElevenLabs v4', note: 'Recommended for narration. 90+ languages.', price: '$0.08 per 1,000 characters' },
  { capability: 'speech', provider: 'elevenlabs', model: 'eleven_v4_turbo', label: 'ElevenLabs v4 Turbo', note: 'Half the price, for drafts.', price: '$0.04 per 1,000 characters' },
  { capability: 'speech', provider: 'elevenlabs', model: 'eleven_v3', label: 'ElevenLabs v3', note: 'Expressive, 70+ languages.', price: '$0.08 per 1,000 characters' },
  { capability: 'speech', provider: 'elevenlabs', model: 'eleven_multilingual_v2', label: 'ElevenLabs Multilingual v2', note: 'Steady and proven, 29 languages.', price: '$0.08 per 1,000 characters' },
  { capability: 'speech', provider: 'elevenlabs', model: 'eleven_flash_v2_5', label: 'ElevenLabs Flash v2.5', note: 'Fastest, 32 languages.', price: '$0.04 per 1,000 characters' },
  { capability: 'sfx', provider: 'elevenlabs', model: 'eleven_text_to_sound_v3', label: 'ElevenLabs Sound Effects v3', note: 'Up to 30 seconds a clip; ambience loops seamlessly.', price: '$0.12 a minute of sound' },
];

/** Picks per job: "auto" (the first provider with a key), "<provider>/<model>", or "stub" (placeholders, free). */
export const MediaChoiceSchema = z.string().regex(/^(auto|stub|(gemini|openai|elevenlabs)\/[a-z0-9._-]{2,64})$/);

export const MediaSettingsSchema = z.object({
  image: MediaChoiceSchema.default('auto'),
  speech: MediaChoiceSchema.default('auto'),
  sfx: MediaChoiceSchema.default('auto'),
  /** The ElevenLabs voice that narrates, or null for the first voice in the account. */
  narrator_voice: z.object({ id: z.string().min(1).max(80), name: z.string().max(120) }).nullable().default(null),
  /** Keyframe candidates per shot. Two keeps image costs down; a person picks one. */
  candidates: z.number().int().min(1).max(4).default(2),
});
export type MediaSettings = z.infer<typeof MediaSettingsSchema>;

/** Reads workspaces.default_models.media; anything missing or unreadable falls back to the defaults. */
export function mediaSettings(defaultModels: unknown): MediaSettings {
  const raw = (defaultModels as { media?: unknown } | null)?.media ?? {};
  const r = MediaSettingsSchema.safeParse(raw);
  return r.success ? r.data : MediaSettingsSchema.parse({});
}

/** What "auto" picks, in order: the first of these whose key is present. */
export const AUTO_ORDER: Record<MediaCapability, string[]> = {
  image: ['gemini/gemini-nano-banana-2.1', 'openai/gpt-image-2.6-flare'],
  speech: ['elevenlabs/eleven_v4'],
  sfx: ['elevenlabs/eleven_text_to_sound_v3'],
};

export function parseChoice(choice: string): { provider: MediaProviderId; model: string } | null {
  const m = /^(gemini|openai|elevenlabs)\/(.+)$/.exec(choice);
  return m ? { provider: m[1] as MediaProviderId, model: m[2] } : null;
}

export const modelInfo = (provider: string, model: string) => MEDIA_MODELS.find(m => m.provider === provider && m.model === model);

/** State of one provider key, as Settings shows it. Never carries the key itself. */
export interface MediaKeyStatus {
  id: ProviderKeyId;
  provider: MediaProviderId;
  state: 'connected' | 'not_connected' | 'needs_attention';
  detail: string;
  keyHint: string | null;
  checkedAt: string | null;
}

export interface ProviderVoice { id: string; name: string; description: string; labels: Record<string, string>; preview: boolean }
