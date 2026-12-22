// Images from Google Gemini ("Nano Banana") through the Interactions API. Reference images (character sheets,
// locations) go in as image parts next to the prompt, which keeps the same faces and places across shots.
// Docs: https://aistudio.google.com/docs/image-generation · API: https://ai.google.dev/api/interactions-api-v1
import { mayHaveCharged, type Provider, type ProviderOutput } from './types';
import { b64, call, extFor, imageSize, ProviderError, unb64, type Endpoint } from './http';

export const GEMINI_API_REVISION = '2026-05-20';

/** List prices per image (USD), by output size. */
const PRICE: Record<string, Partial<Record<'1K' | '2K' | '4K', number>>> = {
  'gemini-nano-banana-2.1': { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 },
  'gemini-3.1-flash-lite-image': { '1K': 0.0336 },
  'gemini-3-pro-image': { '1K': 0.134, '2K': 0.134, '4K': 0.24 },
};
const MAX_REFS: Record<string, number> = { 'gemini-nano-banana-2.1': 14, 'gemini-3.1-flash-lite-image': 4, 'gemini-3-pro-image': 11 };

const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const ratio = (x: string) => { const [a, b] = x.split(':').map(Number); return a / b; };
/** The project's aspect ratio when Gemini supports it, else the nearest one to the requested size. */
export function aspectOf(r: { aspect?: string; width?: number; height?: number }): string {
  if (r.aspect && RATIOS.includes(r.aspect)) return r.aspect;
  const want = (r.width ?? 16) / (r.height ?? 9);
  return RATIOS.reduce((best, x) => Math.abs(ratio(x) - want) < Math.abs(ratio(best) - want) ? x : best, '16:9');
}

function sizeOf(model: string, r: { width?: number; height?: number }): '1K' | '2K' | '4K' {
  const prices = PRICE[model] ?? {};
  const longest = Math.max(r.width ?? 1920, r.height ?? 1080);
  const want = longest <= 1024 ? '1K' : longest <= 2048 ? '2K' : '4K';
  return prices[want] !== undefined ? want : (Object.keys(prices)[0] as '1K') ?? '1K';
}

/** The first image in an Interaction's steps (or in an older generateContent-style answer). */
function findImage(j: any): { mime: string; data: string } | null {
  for (const step of j?.steps ?? []) {
    for (const c of step?.content ?? []) if (c?.type === 'image' && typeof c.data === 'string') return { mime: c.mime_type || 'image/png', data: c.data };
  }
  for (const c of j?.outputs ?? []) if (c?.type === 'image' && typeof c.data === 'string') return { mime: c.mime_type || 'image/png', data: c.data };
  for (const p of j?.candidates?.[0]?.content?.parts ?? []) {
    const d = p?.inlineData ?? p?.inline_data;
    if (d?.data) return { mime: d.mimeType ?? d.mime_type ?? 'image/png', data: d.data };
  }
  return null;
}

/** Text the model said instead of drawing (for example a safety refusal). */
function textOf(j: any): string {
  const out: string[] = [];
  for (const step of j?.steps ?? []) for (const c of step?.content ?? []) if (c?.type === 'text' && c.text) out.push(c.text);
  for (const e of j?.errors ?? []) if (e?.message) out.push(e.message);
  return out.join(' ').slice(0, 300);
}

export function geminiImage(o: { key: string; model: string } & Endpoint): Provider<'image'> {
  const price = (r: { width?: number; height?: number }) => PRICE[o.model]?.[sizeOf(o.model, r)] ?? 0.05;
  return {
    id: 'gemini', capability: 'image', model: o.model, billing: 'paid',
    estimate: r => price(r) * Math.min(Math.max(r.count ?? 1, 1), 4),
    async run(r, ctx) {
      const n = Math.min(Math.max(r.count ?? 1, 1), 4);
      const refs = (ctx?.refs ?? []).slice(0, MAX_REFS[o.model] ?? 4);
      const body = {
        model: o.model,
        input: [
          { type: 'text', text: r.prompt },
          ...refs.map(ref => ({ type: 'image', mime_type: ref.mime, data: b64(ref.data) })),
        ],
        response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: aspectOf(r), image_size: sizeOf(o.model, r) },
      };
      const one = async (): Promise<ProviderOutput> => {
        const res = await call('gemini', o, '/v1beta/interactions', {
          method: 'POST',
          headers: { 'x-goog-api-key': o.key, 'content-type': 'application/json', 'Api-Revision': GEMINI_API_REVISION },
          body: JSON.stringify(body),
        });
        const j = await res.json();
        const img = findImage(j);
        if (!img) {
          const said = textOf(j);
          throw new ProviderError(`Gemini made no image${j?.status && j.status !== 'completed' ? ` (${j.status})` : ''}.${said ? ` It said: ${said}` : ' Try rewording the prompt.'}`);
        }
        const data = unb64(img.data);
        const size = imageSize(data);
        return {
          kind: 'image', role: 'keyframe', mime: img.mime, ext: extFor(img.mime), body: data, width: size?.width, height: size?.height,
          meta: { refs: refs.length, aspect: body.response_format.aspect_ratio, image_size: body.response_format.image_size, interaction_id: j?.id ?? null },
        };
      };
      // Candidates are separate calls, made side by side.
      const settled = await Promise.allSettled(Array.from({ length: n }, one));
      const outputs = settled.flatMap(s => s.status === 'fulfilled' ? [s.value] : []);
      const unanswered = settled.filter(s => s.status === 'rejected' && mayHaveCharged(s.reason)).length;
      const costUsd = price(r) * (outputs.length + unanswered);
      if (!outputs.length) return { status: 'failed', error: (settled[0] as PromiseRejectedResult).reason?.message ?? 'Gemini failed', costUsd };
      return { status: 'succeeded', outputs, costUsd };
    },
  };
}
