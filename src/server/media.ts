// The desktop implementation of Settings, Media providers (src/api/mediaKeys.ts): the creator's own keys for
// Google Gemini (images) and ElevenLabs (narration, ambience, effects). OpenAI images reuse the OpenAI key from
// Settings, Accounts. Keys are sealed in the secret store; key checks and the voice list live in media.json.
// Every check talks to the provider once, with the creator's key, and nothing else leaves the computer.
import path from 'node:path';
import { AccountError } from '../api/accounts';
import type { MediaKeysService } from '../api/mediaKeys';
import type { Endpoint } from '../api/providers/http';
import type { MediaKeyId, MediaKeyStatus, ProviderKeyId, ProviderVoice } from '../shared/media';
import { SettingsFile, type SecretStore } from './store';

export const MEDIA_API = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com',
  elevenlabs: 'https://api.elevenlabs.io',
} as const;

interface KeyCheck { ok: boolean; detail: string; checkedAt: string }
interface StoredVoice extends ProviderVoice { previewUrl: string | null }

interface MediaFile {
  checks: Partial<Record<MediaKeyId, KeyCheck>>;
  voices: { list: StoredVoice[]; at: string } | null;
}

const DEFAULTS: MediaFile = { checks: {}, voices: null };
const VOICES_MAX_AGE_MS = 10 * 60_000;
const now = () => new Date().toISOString();
const hint = (key: string) => key.slice(-4);

export interface MediaKeysOptions {
  stateDir: string;
  secrets: SecretStore;
  /** The OpenAI key from Settings, Accounts, and whether OpenAI last accepted it. */
  openai: () => { key: string | null; ok: boolean };
  /** Resolves when the OpenAI key above is loaded. */
  openaiReady?: Promise<unknown>;
  /** Tests point these at local fakes. */
  baseUrls?: Partial<Record<keyof typeof MEDIA_API, string>>;
  fetch?: typeof fetch;
}

async function readText(res: Response) { return res.text().catch(() => ''); }

/** The provider's words from an error body ({error:{message}} for Google, {detail:{status,message}} for ElevenLabs). */
function said(text: string): { status: string | null; message: string | null } {
  try {
    const j = JSON.parse(text) as Record<string, any>;
    const status = j.detail?.status ?? j.error?.status ?? null;
    const message = j.detail?.message ?? j.error?.message ?? (typeof j.detail === 'string' ? j.detail : null);
    return { status: typeof status === 'string' ? status : null, message: typeof message === 'string' ? message.slice(0, 240) : null };
  } catch {
    return { status: null, message: null };
  }
}

export class LocalMediaKeys implements MediaKeysService {
  private settings: SettingsFile<MediaFile>;
  private s: MediaFile = DEFAULTS;
  private keys: Partial<Record<MediaKeyId, string>> = {};
  private ready: Promise<void>;
  private voiceLoad: Promise<StoredVoice[]> | null = null;
  readonly endpoints: Record<'gemini' | 'openai' | 'elevenlabs', Endpoint>;

  constructor(private o: MediaKeysOptions) {
    this.settings = new SettingsFile(path.join(o.stateDir, 'media.json'), DEFAULTS);
    const f = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.endpoints = {
      gemini: { base: o.baseUrls?.gemini ?? MEDIA_API.gemini, fetch: f },
      openai: { base: o.baseUrls?.openai ?? MEDIA_API.openai, fetch: f },
      elevenlabs: { base: o.baseUrls?.elevenlabs ?? MEDIA_API.elevenlabs, fetch: f },
    };
    this.ready = this.load();
  }

  private async load() {
    await this.o.openaiReady?.catch(() => {});
    this.s = await this.settings.read();
    for (const id of ['gemini_key', 'elevenlabs_key'] as const) {
      const k = await this.o.secrets.get(id);
      if (k) this.keys[id] = k;
    }
  }

  /** Resolves once the stored keys are loaded (key() is synchronous and reads what is loaded). */
  whenReady() { return this.ready; }

  private async save(change: (s: MediaFile) => MediaFile) {
    this.s = await this.settings.update(change);
  }

  key(id: ProviderKeyId): string | null {
    if (id === 'openai_key') return this.o.openai().key;
    const k = this.keys[id];
    if (!k) return null;
    // A key the provider refused stays stored (so the creator sees which one), but jobs fall back to placeholders.
    return this.s.checks[id]?.ok === false ? null : k;
  }

  private status(id: MediaKeyId): MediaKeyStatus {
    const key = this.keys[id];
    const check = this.s.checks[id];
    const provider = id === 'gemini_key' ? 'gemini' : 'elevenlabs';
    const base = { id, provider, keyHint: key ? hint(key) : null, checkedAt: check?.checkedAt ?? null } as const;
    if (!key) {
      return { ...base, state: 'not_connected', detail: id === 'gemini_key'
        ? 'Paste an API key from Google AI Studio. Images are billed to that Google account.'
        : 'Paste an API key from ElevenLabs. Narration and sound are billed to that ElevenLabs account.' };
    }
    if (check && !check.ok) return { ...base, state: 'needs_attention', detail: check.detail };
    return { ...base, state: 'connected', detail: check?.detail ?? `Key ending in ${hint(key)}.` };
  }

  private openaiStatus(): MediaKeyStatus {
    const { key, ok } = this.o.openai();
    const base = { id: 'openai_key' as const, provider: 'openai' as const, keyHint: key ? hint(key) : null, checkedAt: null };
    if (!key) return { ...base, state: 'not_connected', detail: 'OpenAI images use the OpenAI API key in Settings, Accounts. A ChatGPT sign-in cannot make images.' };
    if (!ok) return { ...base, state: 'needs_attention', detail: 'OpenAI did not accept the key in Settings, Accounts. Check it there.' };
    return { ...base, state: 'connected', detail: `Uses the OpenAI API key ending in ${hint(key)} from Settings, Accounts.` };
  }

  async overview(): Promise<MediaKeyStatus[]> {
    await this.ready;
    return [this.status('gemini_key'), this.status('elevenlabs_key'), this.openaiStatus()];
  }

  async setKey(id: MediaKeyId, raw: string): Promise<MediaKeyStatus> {
    await this.ready;
    const key = raw.trim();
    if (/\s/.test(key) || key.length < 20) throw new AccountError('That does not look like an API key. Copy the whole key and paste it again.', 422, 'invalid_key');
    const detail = id === 'gemini_key' ? await this.checkGemini(key) : await this.checkEleven(key);
    await this.o.secrets.set(id, key);
    this.keys[id] = key;
    await this.save(s => ({
      ...s,
      checks: { ...s.checks, [id]: { ok: true, detail, checkedAt: now() } },
      ...(id === 'elevenlabs_key' ? { voices: null } : {}),
    }));
    return this.status(id);
  }

  async removeKey(id: MediaKeyId): Promise<void> {
    await this.ready;
    await this.o.secrets.delete(id);
    delete this.keys[id];
    await this.save(s => {
      const checks = { ...s.checks }; delete checks[id];
      return { ...s, checks, ...(id === 'elevenlabs_key' ? { voices: null } : {}) };
    });
  }

  /** Checks a stored key again; only a refusal marks it as needing attention (being offline does not). */
  async recheck(id: MediaKeyId): Promise<MediaKeyStatus> {
    await this.ready;
    const key = this.keys[id];
    if (!key) return this.status(id);
    try {
      const detail = id === 'gemini_key' ? await this.checkGemini(key) : await this.checkEleven(key);
      await this.save(s => ({ ...s, checks: { ...s.checks, [id]: { ok: true, detail, checkedAt: now() } } }));
    } catch (e) {
      if (!(e instanceof AccountError) || e.code !== 'key_refused') throw e;
      await this.save(s => ({ ...s, checks: { ...s.checks, [id]: { ok: false, detail: e.message, checkedAt: now() } } }));
    }
    return this.status(id);
  }

  // ---- provider checks

  private async get(ep: Endpoint, p: string, headers: Record<string, string>, who: string): Promise<Response> {
    try {
      return await ep.fetch(ep.base + p, { headers, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new AccountError(`Could not reach ${who}. Check the internet connection and try again.`, 503, 'unreachable');
    }
  }

  /** Lists one model: the cheapest call that proves the key works. */
  private async checkGemini(key: string): Promise<string> {
    const res = await this.get(this.endpoints.gemini, '/v1beta/models?pageSize=1', { 'x-goog-api-key': key }, 'Google');
    if (res.ok) return `Key ending in ${hint(key)}. Images are billed to its Google Cloud project.`;
    const e = said(await readText(res));
    // Google answers 400 API_KEY_INVALID for a wrong key, 403 for a key without the Gemini API enabled.
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new AccountError(`Google did not accept this key.${e.message ? ` (${e.message})` : ''}`, 422, 'key_refused');
    }
    if (res.status === 429) throw new AccountError('Google is limiting requests for this key right now. Try again in a minute.', 429, 'rate_limited');
    throw new AccountError(`Google could not check the key (${res.status}). Try again.`, 502, 'check_failed');
  }

  /** Reads the plan and credits used; keys limited to some permissions fall back to listing voices. */
  private async checkEleven(key: string): Promise<string> {
    const ep = this.endpoints.elevenlabs;
    const res = await this.get(ep, '/v1/user/subscription', { 'xi-api-key': key }, 'ElevenLabs');
    if (res.ok) {
      const j = await res.json().catch(() => ({})) as { tier?: string; character_count?: number; character_limit?: number };
      const plan = j.tier ? `${j.tier.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} plan` : 'ElevenLabs plan';
      const used = typeof j.character_count === 'number' && typeof j.character_limit === 'number'
        ? `, ${j.character_count.toLocaleString('en-US')} of ${j.character_limit.toLocaleString('en-US')} credits used this month` : '';
      return `Key ending in ${hint(key)}. ${plan}${used}.`;
    }
    const e = said(await readText(res));
    if (res.status === 401 && e.status === 'missing_permissions') {
      const v = await this.get(ep, '/v2/voices?page_size=1', { 'xi-api-key': key }, 'ElevenLabs');
      if (v.ok) return `Key ending in ${hint(key)}. It cannot read the plan, so Noor shows no credit count.`;
      const ve = said(await readText(v));
      if (v.status === 401 && ve.status === 'missing_permissions') {
        throw new AccountError('This ElevenLabs key is missing permissions. Give it Text to Speech, Sound Effects and Voices (read) in ElevenLabs, then paste it again.', 422, 'key_refused');
      }
    }
    if (res.status === 401 || res.status === 403) {
      throw new AccountError(`ElevenLabs did not accept this key.${e.message ? ` (${e.message})` : ''}`, 422, 'key_refused');
    }
    if (res.status === 429) throw new AccountError('ElevenLabs is limiting requests right now. Try again in a minute.', 429, 'rate_limited');
    throw new AccountError(`ElevenLabs could not check the key (${res.status}). Try again.`, 502, 'check_failed');
  }

  // ---- voices

  private loadVoices(force = false): Promise<StoredVoice[]> {
    const cached = this.s.voices;
    if (!force && cached && Date.now() - Date.parse(cached.at) < VOICES_MAX_AGE_MS) return Promise.resolve(cached.list);
    if (this.voiceLoad) return this.voiceLoad;
    const key = this.key('elevenlabs_key');
    if (!key) return Promise.resolve([]);
    this.voiceLoad = (async () => {
      const ep = this.endpoints.elevenlabs;
      const list: StoredVoice[] = [];
      let token: string | null = null;
      for (let page = 0; page < 5; page++) {
        const res = await this.get(ep, `/v2/voices?page_size=100${token ? `&next_page_token=${encodeURIComponent(token)}` : ''}`, { 'xi-api-key': key }, 'ElevenLabs');
        if (!res.ok) {
          const e = said(await readText(res));
          if (res.status === 401 && e.status === 'missing_permissions') throw new AccountError('This ElevenLabs key cannot read voices. Allow Voices (read) for it in ElevenLabs.', 422, 'missing_permissions');
          throw new AccountError(`ElevenLabs could not list voices (${res.status}).${e.message ? ` ${e.message}` : ''}`, res.status === 401 ? 422 : 502, 'voices_failed');
        }
        const j = await res.json() as { voices?: { voice_id: string; name?: string; description?: string | null; labels?: Record<string, string> | null; preview_url?: string | null }[]; has_more?: boolean; next_page_token?: string | null };
        for (const v of j.voices ?? []) {
          if (!v.voice_id) continue;
          list.push({
            id: v.voice_id, name: v.name ?? v.voice_id, description: (v.description ?? '').slice(0, 300),
            labels: Object.fromEntries(Object.entries(v.labels ?? {}).filter(([, x]) => typeof x === 'string').slice(0, 8)),
            preview: !!v.preview_url, previewUrl: v.preview_url ?? null,
          });
        }
        token = j.has_more ? j.next_page_token ?? null : null;
        if (!token) break;
      }
      await this.save(s => ({ ...s, voices: { list, at: now() } }));
      return list;
    })().finally(() => { this.voiceLoad = null; });
    return this.voiceLoad;
  }

  async voices(force = false): Promise<ProviderVoice[]> {
    await this.ready;
    return (await this.loadVoices(force)).map(({ previewUrl: _, ...v }) => v);
  }

  async voicePreview(id: string): Promise<{ body: Uint8Array; type: string } | null> {
    await this.ready;
    // Only preview addresses ElevenLabs gave us for this account are fetched, and only from ElevenLabs' own hosts.
    const ep = this.endpoints.elevenlabs;
    const v = (await this.loadVoices()).find(x => x.id === id);
    if (!v?.previewUrl || !previewAllowed(v.previewUrl, ep.base)) return null;
    const res = await ep.fetch(v.previewUrl, { signal: AbortSignal.timeout(20_000), redirect: 'error' }).catch(() => null);
    if (!res?.ok) return null;
    const type = res.headers.get('content-type') ?? 'audio/mpeg';
    if (!/^audio\//.test(type)) return null;
    const body = await readCapped(res, MAX_PREVIEW_BYTES);
    return body ? { body, type } : null;
  }

  async defaultVoice(): Promise<{ id: string; name: string } | null> {
    await this.ready;
    const list = await this.loadVoices().catch(() => [] as StoredVoice[]);
    // Prefer a voice labelled for narration, else the first one.
    const pick = list.find(v => /narrat|audiobook|storytell/i.test(`${v.labels.use_case ?? ''} ${v.description}`)) ?? list[0];
    return pick ? { id: pick.id, name: pick.name } : null;
  }
}

/** A voice preview is a short clip: anything larger is refused. */
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;

/**
 * True for a preview address on ElevenLabs' own hosts: its API's address, https on elevenlabs.io, or its public
 * bucket on Google Cloud Storage (where its voice previews live). Nothing else is fetched, so a preview address can
 * never point the backend at this computer or the local network.
 */
export function previewAllowed(raw: string, apiBase: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.origin === new URL(apiBase).origin) return true;
  if (u.protocol !== 'https:' || u.port) return false;
  const host = u.hostname.toLowerCase();
  return host === 'elevenlabs.io' || host.endsWith('.elevenlabs.io') || (host === 'storage.googleapis.com' && u.pathname.startsWith('/eleven-'));
}

/** Reads a response body, or null when it is larger than `max` bytes. */
export async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length') || 0) > max) { await res.body?.cancel().catch(() => undefined); return null; }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
