// A short queue of Web Audio buffers, each mixed at its original position in the film.
// Seeking or looping through a join preserves the phase of both beds, dip and quiet curves.
import { clipEndFrame, clipStartFrame, duckCurve, hushCurve, mixBlock, SAMPLE_RATE, type Pcm } from '../../api/mix';
import type { PlanClip, RenderPlan } from '../../api/renderPlan';
import { mediaUrl } from './api';
import { playbackPosition, type Range } from '../../shared/filmPlayback';

function stereo(buffer: AudioBuffer): Pcm {
  const frames = buffer.length;
  const data = new Float32Array(frames * 2);
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  const gain = buffer.numberOfChannels === 1 ? Math.SQRT1_2 : 1;
  for (let i = 0; i < frames; i++) {
    data[2 * i] = left[i] * gain;
    data[2 * i + 1] = right[i] * gain;
  }
  return { data, frames };
}

export class FilmAudio {
  private ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  private abort = new AbortController();
  private cached = new Map<string, Pcm | null>();
  private decoderEnds = new Map<PlanClip, number>();
  private duck: Float32Array;
  private hush: Float32Array;
  private samplesPerFrame: number;
  private first: number;
  private loop: Range | null;
  private total: number;
  private zero: number | null = null;
  private queued = 0;
  private loading = false;

  constructor(private plan: RenderPlan, start: number, frames: number, loop: Range | null,
    private onMissing: (id: string) => void) {
    this.samplesPerFrame = SAMPLE_RATE / plan.fps;
    this.first = start * this.samplesPerFrame;
    this.total = frames * this.samplesPerFrame;
    this.loop = loop && { start: loop.start * this.samplesPerFrame, end: loop.end * this.samplesPerFrame };
    this.duck = duckCurve(plan.speech, plan.duration_ms, plan.duck_db);
    this.hush = hushCurve(plan.hush, plan.duration_ms);
    // Skip finished lines on a late seek. Replace the estimated boundary once decoded.
    const speech = new Map(plan.speech);
    for (const clip of plan.clips) {
      const end = clip.end_ms ?? speech.get(clip.start_ms);
      if (end != null) this.decoderEnds.set(clip, Math.round(end * SAMPLE_RATE / 1000));
    }
  }

  private async load(id: string) {
    if (this.cached.has(id)) return;
    try {
      const response = await fetch(mediaUrl(id), { signal: this.abort.signal });
      if (!response.ok) throw new Error('Missing sound');
      const decoded = await this.ctx.decodeAudioData(await response.arrayBuffer());
      if (!this.abort.signal.aborted) this.cached.set(id, stereo(decoded));
    } catch {
      if (!this.abort.signal.aborted) {
        this.cached.set(id, null);
        this.onMissing(id);
      }
    }
  }

  private async prepare(start: number, length: number) {
    const clips = this.plan.clips.filter(c => clipStartFrame(c) < start + length &&
      (this.decoderEnds.get(c) ?? Infinity) > start);
    const active = new Set(clips.map(c => c.asset_id));
    await Promise.all(Array.from(active, id => this.load(id)));
    // Limit inactive decoded media to the smaller of 24 assets and 32 MiB.
    let bytes = 0, count = 0;
    for (const [id, pcm] of Array.from(this.cached).reverse()) {
      if (active.has(id)) continue;
      bytes += pcm?.data.byteLength ?? 0;
      if (++count > 24 || bytes > 32 * 1024 * 1024) this.cached.delete(id);
    }
    return clips.flatMap(clip => {
      const pcm = this.cached.get(clip.asset_id);
      if (!pcm) return [];
      if (!clip.loop) this.decoderEnds.set(clip, Math.min(clipEndFrame(clip), clipStartFrame(clip) + pcm.frames));
      return [{ clip, pcm }];
    });
  }

  private elapsed() {
    if (this.zero === null) return 0;
    return Math.min(this.queued, Math.max(0, Math.floor((this.ctx.currentTime - this.zero) * SAMPLE_RATE)));
  }
  frame() {
    return Math.floor(playbackPosition(this.first, this.elapsed(), this.loop) / this.samplesPerFrame);
  }

  /** Also called on animation frames, without waiting for a pending decode. */
  async fill() {
    if (this.loading || this.abort.signal.aborted) return;
    this.loading = true;
    try {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      while (!this.abort.signal.aborted && this.queued - this.elapsed() < SAMPLE_RATE) {
        const start = playbackPosition(this.first, this.queued, this.loop);
        const length = Math.min(SAMPLE_RATE / 2, (this.loop?.end ?? this.total) - start);
        if (length <= 0) break;
        const items = await this.prepare(start, length);
        if (this.abort.signal.aborted) return;
        const samples = new Float32Array(length * 2);
        mixBlock(samples, start, length, items, this.duck, SAMPLE_RATE, this.hush);
        const buffer = this.ctx.createBuffer(2, length, SAMPLE_RATE);
        const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
        for (let i = 0; i < length; i++) {
          left[i] = samples[2 * i];
          right[i] = samples[2 * i + 1];
        }
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.ctx.destination);
        // A slow decode pauses the picture with the audio instead of dropping a block.
        if (this.zero === null || this.zero + this.queued / SAMPLE_RATE < this.ctx.currentTime)
          this.zero = this.ctx.currentTime + 0.03 - this.queued / SAMPLE_RATE;
        source.start(this.zero + this.queued / SAMPLE_RATE);
        this.queued += length;
        if (this.queued === length) break; // Let the picture start before prefetching later clips.
      }
    } finally { this.loading = false; }
  }

  close() {
    this.abort.abort();
    this.cached.clear();
    void this.ctx.close();
  }
}
