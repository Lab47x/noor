// Images from OpenAI's Image API with the creator's OpenAI API key (the same key as Settings, Accounts).
// Without reference images: /v1/images/generations. With them (character sheets, locations): /v1/images/edits,
// which takes up to 16 input images. Docs: https://developers.openai.com/api/docs/guides/image-generation
import type { Provider, ProviderOutput } from './types';
import { b64, call, imageSize, unb64, type Endpoint } from './http';

/** Token prices for the GPT Image 2.6 models (USD per token), and a per-image estimate at medium quality. */
const PER_TOKEN = { text_in: 2.5e-6, image_in: 4e-6, image_out: 15e-6 };
const ESTIMATE = 0.045;
/** What one reference image may add: at most about 5,000 input tokens. */
const ESTIMATE_REF = 0.02;

/** OpenAI's fixed sizes: landscape, portrait or square, nearest to the project's frame. The edit crops to fit. */
export function openaiSize(r: { aspect?: string; width?: number; height?: number }): string {
  const [a, b] = (r.aspect ?? '').split(':').map(Number);
  const ratio = a && b ? a / b : (r.width ?? 16) / (r.height ?? 9);
  return ratio > 1.15 ? '1536x1024' : ratio < 0.87 ? '1024x1536' : '1024x1024';
}

export function openaiImage(o: { key: string; model: string } & Endpoint): Provider<'image'> {
  return {
    id: 'openai', capability: 'image', model: o.model, billing: 'paid',
    estimate: r => ESTIMATE * Math.min(Math.max(r.count ?? 1, 1), 4) + ESTIMATE_REF * Math.min(r.refs?.length ?? 0, 16),
    async run(r, ctx) {
      const n = Math.min(Math.max(r.count ?? 1, 1), 4);
      const refs = (ctx?.refs ?? []).slice(0, 16);
      const common = { model: o.model, prompt: r.prompt, n, size: openaiSize(r), quality: 'medium', output_format: 'jpeg', output_compression: 92 };
      const body = refs.length
        ? { ...common, images: refs.map(ref => ({ image_url: `data:${ref.mime};base64,${b64(ref.data)}` })) }
        : common;
      const res = await call('openai', o, refs.length ? '/v1/images/edits' : '/v1/images/generations', {
        method: 'POST',
        headers: { authorization: `Bearer ${o.key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json() as { data?: { b64_json?: string; revised_prompt?: string }[]; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } } };
      const outputs: ProviderOutput[] = (j.data ?? []).filter(d => d.b64_json).map(d => {
        const data = unb64(d.b64_json!);
        const size = imageSize(data);
        return {
          kind: 'image', role: 'keyframe', mime: 'image/jpeg', ext: 'jpg', body: data, width: size?.width, height: size?.height,
          meta: { refs: refs.length, size: common.size, quality: common.quality, ...(d.revised_prompt ? { revised_prompt: d.revised_prompt } : {}) },
        };
      });
      const u = j.usage;
      const cost = u
        ? (u.input_tokens_details?.text_tokens ?? u.input_tokens ?? 0) * PER_TOKEN.text_in + (u.input_tokens_details?.image_tokens ?? 0) * PER_TOKEN.image_in + (u.output_tokens ?? 0) * PER_TOKEN.image_out
        : ESTIMATE * outputs.length;
      const costUsd = Math.round(cost * 1e6) / 1e6;
      if (!outputs.length) return { status: 'failed', error: 'OpenAI returned no image. Try rewording the prompt.', costUsd };
      return { status: 'succeeded', outputs, costUsd };
    },
  };
}
