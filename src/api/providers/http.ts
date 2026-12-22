// Calls to media providers: one place for timeouts and for turning their errors into sentences a creator can act on.
import { Buffer } from 'node:buffer';
import { PROVIDER_LABEL, type MediaProviderId } from '../../shared/media';
import { mayHaveCharged } from './types';

export interface Endpoint { base: string; fetch: typeof fetch }

export class ProviderError extends Error {
  /** `charged`: the provider may have charged for the call although it failed (it got the request and never answered). */
  constructor(message: string, public status = 0, public charged = false) { super(message); }
}

const b64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
export { b64, unb64 };

/** The provider's own words about a failure, from the usual JSON error shapes. */
function detail(text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, any>;
    const d = j.error?.message ?? j.detail?.message ?? (typeof j.detail === 'string' ? j.detail : null) ?? j.message ?? j.errors?.[0]?.message;
    if (typeof d === 'string') return d.slice(0, 300);
  } catch { /* not JSON */ }
  return text.slice(0, 200);
}

export async function call(who: MediaProviderId, ep: Endpoint, path: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const name = PROVIDER_LABEL[who];
  let res: Response;
  try {
    res = await ep.fetch(ep.base + path, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 180_000) });
  } catch (e) {
    const err = e as Error;
    throw new ProviderError(err.name === 'TimeoutError' ? `${name} took too long to answer. Try again.` : `Could not reach ${name}. Check the internet connection. (${err.message})`, 0, mayHaveCharged(e));
  }
  if (res.ok) return res;
  const text = await res.text().catch(() => '');
  const said = detail(text);
  if (res.status === 401 || res.status === 403) throw new ProviderError(`${name} refused the key. Check it in Settings, Media providers.${said ? ` (${said})` : ''}`, res.status);
  if (res.status === 402) throw new ProviderError(`${name} says the account is out of credits.${said ? ` (${said})` : ''}`, res.status);
  if (res.status === 429) throw new ProviderError(`${name} is limiting requests right now. Wait a minute and run again.${said ? ` (${said})` : ''}`, res.status);
  throw new ProviderError(`${name} could not do this (${res.status}).${said ? ` ${said}` : ''}`, res.status);
}

/** Width and height of a PNG, JPEG or WebP, from its header. */
export function imageSize(d: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (d.length > 24 && d[0] === 0x89 && d[1] === 0x50) return { width: v.getUint32(16), height: v.getUint32(20) };
  if (d.length > 30 && d[0] === 0x52 && d[1] === 0x49 && d[8] === 0x57 && d[9] === 0x45) {
    const kind = String.fromCharCode(d[12], d[13], d[14], d[15]);
    if (kind === 'VP8X') return { width: 1 + (d[24] | d[25] << 8 | d[26] << 16), height: 1 + (d[27] | d[28] << 8 | d[29] << 16) };
    if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
    if (kind === 'VP8L') { const b = v.getUint32(21, true); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
  }
  if (d[0] === 0xff && d[1] === 0xd8) {
    let i = 2;
    while (i + 9 < d.length) {
      if (d[i] !== 0xff) { i++; continue; }
      const marker = d[i + 1];
      const len = v.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

export const extFor = (mime: string) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' } as Record<string, string>)[mime] ?? 'bin';
