// Media provider keys (Settings, Media providers). The desktop backend (src/server/media.ts) implements this; the
// API reads keys only to call providers and returns status lines, never a key.
import type { MediaKeyId, MediaKeyStatus, ProviderKeyId, ProviderVoice } from '../shared/media';
import type { Endpoint } from './providers/http';

export interface MediaKeysService {
  /** Gemini, ElevenLabs and OpenAI (whose key lives in Settings, Accounts). */
  overview(): Promise<MediaKeyStatus[]>;
  /** Checks the key with the provider, then seals and keeps it. Throws AccountError when the provider refuses it. */
  setKey(id: MediaKeyId, key: string): Promise<MediaKeyStatus>;
  removeKey(id: MediaKeyId): Promise<void>;
  /** Checks a stored key with the provider again. */
  recheck(id: MediaKeyId): Promise<MediaKeyStatus>;
  /** Resolves once stored keys are loaded, so key() sees them. */
  whenReady(): Promise<void>;
  /** The key for a provider, or null. Synchronous: it reads the keys loaded at start. */
  key(id: ProviderKeyId): string | null;
  /** Voices in the creator's ElevenLabs account. */
  voices(force?: boolean): Promise<ProviderVoice[]>;
  /** A voice's preview clip, fetched through the backend. */
  voicePreview(id: string): Promise<{ body: Uint8Array; type: string } | null>;
  /** The first voice in the account, used when a workspace has not picked a narrator. */
  defaultVoice(): Promise<{ id: string; name: string } | null>;
  /** Where each provider's API lives (tests point these at local fakes). */
  endpoints: Record<'gemini' | 'openai' | 'elevenlabs', Endpoint>;
}
