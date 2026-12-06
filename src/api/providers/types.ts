// Provider interfaces. Real providers (image, video, voice, music, sound, render, LLM) plug in here
// when their API keys arrive; until then the stub implementations in stub.ts answer every call.
// Providers never see policy decisions: the job layer (../jobs.ts) checks the rules before calling them.
import type { AssetKind, Capability } from '../../shared/domain';

export interface ProviderOutput {
  kind: AssetKind;
  role: string;
  mime: string;
  ext: string;
  body: Uint8Array | string;
  width?: number;
  height?: number;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

export type ProviderResult =
  | { status: 'succeeded'; outputs: ProviderOutput[]; costUsd: number; externalId?: string }
  | { status: 'running'; externalId: string }
  | { status: 'failed'; error: string; costUsd?: number };

export interface ImageRequest { prompt: string; count?: number; width?: number; height?: number; seed?: number; refs?: string[]; label?: string }
export interface VideoRequest { prompt: string; keyframeAssetId?: string; durationMs: number; motion?: string; label?: string }
export interface SpeechRequest { text: string; voiceId?: string; language?: string; wordsPerMinute?: number }
export interface MusicRequest { prompt: string; durationMs: number }
export interface SfxRequest { prompt: string; durationMs: number }
export interface LlmRequest { system?: string; prompt: string; maxTokens?: number }
export interface RenderRequest { timeline: unknown; language: string; width: number; height: number }

export interface RequestFor {
  image: ImageRequest; video: VideoRequest; speech: SpeechRequest; voice_design: SpeechRequest;
  music: MusicRequest; sfx: SfxRequest; llm: LlmRequest; render: RenderRequest;
  align: { audioAssetId: string; text: string }; transcribe: { audioAssetId: string };
}

export interface Provider<C extends Capability = Capability> {
  /** Provider id stored on jobs, e.g. "stub", "fal", "elevenlabs". */
  id: string;
  capability: C;
  model: string;
  /** Cost estimate in USD before the call, used for budgets. */
  estimate(req: RequestFor[C]): number;
  run(req: RequestFor[C]): Promise<ProviderResult>;
  /** For async providers: check a running job (webhooks will replace polling in Workflows). */
  poll?(externalId: string): Promise<ProviderResult>;
}
