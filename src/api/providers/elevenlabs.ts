// Narration and sound from ElevenLabs. Speech uses the with-timestamps endpoint, so every line comes back with
// word timings for subtitles and shot timing. Sound effects make looping ambience beds and one-shot effects.
// Docs: https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps
//       https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert
import type { Provider } from './types';
import { call, unb64, type Endpoint } from './http';

/** List prices: USD per 1,000 characters of speech, and per minute of sound. */
const SPEECH_PER_1K: Record<string, number> = {
  eleven_v4: 0.08, eleven_v4_turbo: 0.04, eleven_v3: 0.08, eleven_multilingual_v2: 0.08, eleven_flash_v2_5: 0.04, eleven_flash_v2: 0.04,
};
const SFX_PER_MINUTE = 0.12;
const FORMAT = 'mp3_44100_128'; // available on every plan

const speechCost = (model: string, text: string) => Math.round(text.length * (SPEECH_PER_1K[model] ?? 0.08) / 1000 * 10000) / 10000;

/** Words with start and end times, from ElevenLabs' per-character alignment. */
export function wordTimings(a: { characters?: string[]; character_start_times_seconds?: number[]; character_end_times_seconds?: number[] } | null | undefined) {
  const words: { word: string; startMs: number; endMs: number }[] = [];
  if (!a?.characters?.length) return words;
  let cur: { word: string; startMs: number; endMs: number } | null = null;
  a.characters.forEach((ch, i) => {
    const s = Math.round((a.character_start_times_seconds?.[i] ?? 0) * 1000), e = Math.round((a.character_end_times_seconds?.[i] ?? 0) * 1000);
    if (/\s/.test(ch)) { if (cur) words.push(cur); cur = null; return; }
    if (!cur) cur = { word: ch, startMs: s, endMs: e };
    else { cur.word += ch; cur.endMs = e; }
  });
  if (cur) words.push(cur);
  return words;
}

export function elevenSpeech(o: { key: string; model: string; defaultVoice: () => Promise<{ id: string; name: string } | null> } & Endpoint): Provider<'speech'> {
  return {
    id: 'elevenlabs', capability: 'speech', model: o.model, billing: 'paid',
    estimate: r => speechCost(o.model, r.text),
    async run(r) {
      const text = r.text.trim();
      if (!text) return { status: 'failed', error: 'Nothing to voice' };
      const voice = r.voiceId ? { id: r.voiceId, name: null as string | null } : await o.defaultVoice();
      if (!voice) return { status: 'failed', error: 'This ElevenLabs account has no voices yet. Add one in ElevenLabs, then pick it in Settings, Media providers.' };
      const res = await call('elevenlabs', o, `/v1/text-to-speech/${encodeURIComponent(voice.id)}/with-timestamps?output_format=${FORMAT}`, {
        method: 'POST',
        headers: { 'xi-api-key': o.key, 'content-type': 'application/json' },
        body: JSON.stringify({
          text, model_id: o.model,
          ...(r.previousText ? { previous_text: r.previousText.slice(-1000) } : {}),
          ...(r.nextText ? { next_text: r.nextText.slice(0, 1000) } : {}),
        }),
      });
      const j = await res.json() as { audio_base64?: string; alignment?: Parameters<typeof wordTimings>[0] };
      if (!j.audio_base64) return { status: 'failed', error: 'ElevenLabs returned no audio.' };
      const timings = wordTimings(j.alignment);
      const ends = j.alignment?.character_end_times_seconds ?? [];
      const durationMs = ends.length ? Math.round(ends[ends.length - 1] * 1000) + 150 : undefined;
      return {
        status: 'succeeded', costUsd: speechCost(o.model, text),
        outputs: [{ kind: 'audio_voice', role: 'narration', mime: 'audio/mpeg', ext: 'mp3', body: unb64(j.audio_base64), durationMs,
          meta: { timings, voice: voice.id, voice_name: voice.name, characters: text.length } }],
      };
    },
  };
}

export function elevenSfx(o: { key: string; model: string } & Endpoint): Provider<'sfx'> {
  const seconds = (ms: number) => Math.min(30, Math.max(0.5, Math.round(ms / 100) / 10));
  return {
    id: 'elevenlabs', capability: 'sfx', model: o.model, billing: 'paid',
    estimate: r => Math.round(seconds(r.durationMs) / 60 * SFX_PER_MINUTE * 10000) / 10000,
    async run(r) {
      const dur = seconds(r.durationMs);
      const res = await call('elevenlabs', o, `/v1/sound-generation?output_format=${FORMAT}`, {
        method: 'POST',
        headers: { 'xi-api-key': o.key, 'content-type': 'application/json' },
        body: JSON.stringify({ text: r.prompt, duration_seconds: dur, loop: !!r.loop, prompt_influence: 0.4, model_id: o.model }),
      });
      const body = new Uint8Array(await res.arrayBuffer());
      if (!body.byteLength) return { status: 'failed', error: 'ElevenLabs returned no sound.' };
      return {
        status: 'succeeded', costUsd: Math.round(dur / 60 * SFX_PER_MINUTE * 10000) / 10000,
        outputs: [{ kind: 'audio_sfx', role: r.loop ? 'ambience' : 'effect', mime: 'audio/mpeg', ext: 'mp3', body, durationMs: Math.round(dur * 1000), meta: { loop: !!r.loop } }],
      };
    },
  };
}
