// Provider interfaces. Real providers plug in here: images (gemini.ts, openaiImage.ts), narration and sound
// effects (elevenlabs.ts), and the language model from Settings, Accounts. Without a key, the stub implementations
// in stub.ts answer, so the whole loop still runs.
// Providers never see policy decisions: the job layer (../jobs.ts) checks the rules before calling them.
import type { Billing } from '../../shared/budget';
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

/**
 * What a call came to. `costUsd` on a failure is what it cost anyway (or may have). `billing` says how the call was
 * paid for when that turned out different from the provider's own `billing`.
 */
export type ProviderResult =
  | { status: 'succeeded'; outputs: ProviderOutput[]; costUsd: number; externalId?: string; billing?: Billing }
  | { status: 'running'; externalId: string }
  | { status: 'failed'; error: string; costUsd?: number; billing?: Billing };

/** A call that failed before the provider had the request: nothing to pay. */
const NEVER_SENT = /^(ENOENT|EACCES|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL|UND_ERR_CONNECT_TIMEOUT|CERT_.*|ERR_TLS_.*|DEPTH_ZERO.*|SELF_SIGNED.*|UNABLE_TO_.*)$/;

/**
 * Whether a call that threw may still be on the provider's bill: it got the request, and the answer never came (a
 * timeout, a dropped connection). An error the provider answered with is not charged.
 */
export function mayHaveCharged(e: unknown): boolean {
  for (let x = e as { charged?: unknown; code?: unknown; cause?: unknown } | undefined, i = 0; x && i < 5; x = x.cause as typeof x, i++) {
    if (typeof x.charged === 'boolean') return x.charged;
    if (typeof x.code === 'string' && NEVER_SENT.test(x.code)) return false;
  }
  return true;
}

/** `refs` are asset ids of reference images (character sheets, locations); the job layer hands their bytes to the provider. */
export interface ImageRequest { prompt: string; count?: number; width?: number; height?: number; aspect?: string; seed?: number; refs?: string[]; label?: string }
export interface VideoRequest { prompt: string; keyframeAssetId?: string; durationMs: number; motion?: string; label?: string }
export interface SpeechRequest { text: string; voiceId?: string; language?: string; wordsPerMinute?: number; previousText?: string; nextText?: string }
export interface MusicRequest { prompt: string; durationMs: number }
/** `loop`: an ambience bed that repeats seamlessly under a scene; otherwise a one-shot effect. */
export interface SfxRequest { prompt: string; durationMs: number; loop?: boolean }
/** `purpose` names a call made outside a thread on the job row (the coordinator, the script breakdown); providers ignore it. */
export interface LlmRequest { system?: string; prompt: string; maxTokens?: number; purpose?: string }
export interface RenderRequest { timeline: unknown; language: string; width: number; height: number }

export interface RequestFor {
  image: ImageRequest; video: VideoRequest; speech: SpeechRequest; voice_design: SpeechRequest;
  music: MusicRequest; sfx: SfxRequest; llm: LlmRequest; render: RenderRequest;
  align: { audioAssetId: string; text: string }; transcribe: { audioAssetId: string };
}

/** What the job layer hands a provider besides the request: the bytes of reference images. */
export interface RunContext { refs?: { mime: string; data: Uint8Array }[] }

export interface Provider<C extends Capability = Capability> {
  /** Provider id stored on jobs, e.g. "stub", "fal", "elevenlabs". */
  id: string;
  capability: C;
  model: string;
  /** How its calls are paid for. Left out, they count as billed to the person's own account ('paid'). */
  billing?: Billing;
  /** The most the call should cost in USD, asked before it is made: budgets hold this much until the call ends. */
  estimate(req: RequestFor[C]): number;
  run(req: RequestFor[C], ctx?: RunContext): Promise<ProviderResult>;
  /** For async providers: check a running job (webhooks will replace polling in Workflows). */
  poll?(externalId: string): Promise<ProviderResult>;
}
