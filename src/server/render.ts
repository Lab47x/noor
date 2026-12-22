// FFmpeg on this computer turns a render plan into files:
//   1. each sound is decoded to 48 kHz stereo, and the mix is built in blocks (src/api/mix.ts), the same way
//      Play scene plays it, into a 32-bit float WAV;
//   2. loudness: measured, then brought to -14 LUFS (two-pass loudnorm), giving the WAV mix;
//   3. the picture: the shots' images in order through one zoompan, each with its slow camera move, encoded with
//      the computer's own H.264 encoder (VideoToolbox on a Mac, Media Foundation on Windows) where there is one;
//   4. the MP4 gets the picture, the mix (AAC) and the subtitles as a track; the SRT is kept beside it.
// The app ships an LGPL build of FFmpeg (NOOR_FFMPEG, set by the Electron main process); in development the
// ffmpeg on the PATH is used.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SAMPLE_RATE, clipEndFrame, clipStartFrame, duckCurve, hushCurve, mixBlock, type Pcm } from '../api/mix';
import type { MediaSource, RenderJob, RenderResult, RenderService, RendererStatus } from '../api/render';
import { shotFrames, toSrt, type PlanClip, type PlanShot, type RenderPlan } from '../api/renderPlan';

/** Video encoders to try, best first, per system. The first that encodes a test frame is used. */
const ENCODERS: Record<string, string[]> = {
  darwin: ['h264_videotoolbox', 'libx264', 'libopenh264', 'mpeg4'],
  win32: ['h264_mf', 'libx264', 'libopenh264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'mpeg4'],
  linux: ['libx264', 'libopenh264', 'mpeg4'],
};
const ENCODER_ARGS: Record<string, string[]> = {
  h264_videotoolbox: ['-b:v', '10M', '-allow_sw', '1', '-profile:v', 'high'],
  h264_mf: ['-b:v', '10M'],
  libx264: ['-crf', '20', '-preset', 'medium', '-profile:v', 'high'],
  libopenh264: ['-b:v', '10M'],
  h264_nvenc: ['-b:v', '10M'], h264_qsv: ['-b:v', '10M'], h264_amf: ['-b:v', '10M'],
  mpeg4: ['-q:v', '3'],
};
/** Two-letter language codes to the three-letter ones MP4 subtitle tracks use. */
const LANG3: Record<string, string> = {
  en: 'eng', ar: 'ara', fr: 'fra', ur: 'urd', tr: 'tur', id: 'ind', ms: 'msa', es: 'spa', de: 'deu', it: 'ita', pt: 'por', ru: 'rus',
  bn: 'ben', hi: 'hin', fa: 'fas', so: 'som', sw: 'swa', ha: 'hau', zh: 'zho', ja: 'jpn', ko: 'kor', nl: 'nld', sv: 'swe', pl: 'pol',
};
const BLOCK = SAMPLE_RATE; // one second of sound at a time
const GRAPH_OPTION = '\u0000graph';

interface Run { code: number; stderr: string; stdout: string }

export class FfmpegRenderer implements RenderService {
  private checked: Promise<RendererStatus> | null = null;
  constructor(private o: { ffmpeg?: string; tmpDir?: string; platform?: string } = {}) {}

  get bin() { return this.o.ffmpeg || process.env.NOOR_FFMPEG || 'ffmpeg'; }

  /** Runs FFmpeg. `stdin` gets a writer; stdout is collected unless `onStdout` takes it. */
  private run(args: string[], o: { onStdout?: (chunk: Buffer) => void; feed?: (stdin: NodeJS.WritableStream) => Promise<void>; binaryOut?: boolean } = {}): Promise<Run & { out?: Buffer }> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.bin, args, { stdio: [o.feed ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
      let stderr = '';
      const outs: Buffer[] = [];
      p.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-200_000); });
      p.stdout!.on('data', (d: Buffer) => { if (o.onStdout) o.onStdout(d); else outs.push(d); });
      p.on('error', e => reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`FFmpeg was not found (${this.bin}).`) : e));
      p.on('close', code => {
        const out = Buffer.concat(outs);
        resolve({ code: code ?? 1, stderr, stdout: o.binaryOut ? '' : out.toString(), out: o.binaryOut ? out : undefined });
      });
      if (o.feed) {
        p.stdin!.on('error', () => undefined);
        o.feed(p.stdin!).then(() => p.stdin!.end(), e => { p.kill(); reject(e); });
      }
    });
  }

  private async must(args: string[], what: string) {
    const r = await this.run(['-hide_banner', '-nostdin', '-y', ...args]);
    if (r.code !== 0) throw new Error(`${what} failed: ${lastLines(r.stderr)}`);
    return r;
  }

  status(): Promise<RendererStatus> {
    this.checked ??= this.check().catch(e => ({ ok: false, ffmpeg: this.bin, version: null, encoder: null, message: (e as Error).message }));
    return this.checked;
  }

  private async check(): Promise<RendererStatus> {
    const v = await this.run(['-hide_banner', '-version']);
    const version = /ffmpeg version (\S+)/.exec(v.stdout)?.[1] ?? null;
    if (v.code !== 0 || !version) return { ok: false, ffmpeg: this.bin, version: null, encoder: null, message: 'FFmpeg did not start.' };
    const list = (await this.run(['-hide_banner', '-encoders'])).stdout;
    const missing = ['zoompan', 'loudnorm'];
    const filters = (await this.run(['-hide_banner', '-filters'])).stdout;
    const lacks = missing.filter(f => !new RegExp(`\\s${f}\\s`).test(filters));
    if (lacks.length) return { ok: false, ffmpeg: this.bin, version, encoder: null, message: `This FFmpeg has no ${lacks.join(' or ')} filter.` };
    for (const enc of ENCODERS[this.o.platform ?? process.platform] ?? ENCODERS.linux) {
      if (!new RegExp(`\\s${enc}\\s`).test(list)) continue;
      const t = await this.run(['-hide_banner', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x144:r=30:d=0.2',
        '-c:v', enc, ...ENCODER_ARGS[enc], '-pix_fmt', 'yuv420p', '-f', 'null', '-']);
      if (t.code === 0) return { ok: true, ffmpeg: this.bin, version, encoder: enc, message: null };
    }
    return { ok: false, ffmpeg: this.bin, version, encoder: null, message: 'This FFmpeg has no video encoder that works on this computer.' };
  }

  private major(version: string | null) { return Number(/^n?(\d+)/.exec(version ?? '')?.[1] ?? 0); }

  async render(job: RenderJob): Promise<RenderResult> {
    const st = await this.status();
    if (!st.ok || !st.encoder) throw new Error(st.message || 'FFmpeg is not ready.');
    const dir = await fsp.mkdtemp(path.join(this.o.tmpDir ?? os.tmpdir(), 'noor-render-'));
    const cleanup = () => fsp.rm(dir, { recursive: true, force: true });
    try {
      const { plan } = job;
      let n = 0;
      const files = new Map<string, Promise<string | null>>();
      /** A media file on disk for FFmpeg to read: in place when the library is a folder, else a copy here. */
      const fileOf = (assetId: string) => {
        let f = files.get(assetId);
        if (!f) {
          f = job.read(assetId).then(async (src: MediaSource | null) => {
            if (!src) return null;
            // Windows FFmpeg can report a valid library file as missing past MAX_PATH.
            // Use the extended path for both sound decoding and picture preparation.
            if ('path' in src) return path.toNamespacedPath(src.path);
            const file = path.join(dir, `in-${n++}.${src.ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`);
            await fsp.writeFile(file, src.bytes);
            return file;
          });
          files.set(assetId, f);
        }
        return f;
      };

      // 1. The mix, as 32-bit float, then loudness.
      job.onProgress(2, 'Mixing the sound');
      const raw = path.join(dir, 'mix-raw.wav');
      await this.mix(plan, fileOf, raw, pct => job.onProgress(2 + pct * 0.33, 'Mixing the sound'));
      job.onProgress(36, 'Setting the loudness');
      const wav = path.join(dir, 'mix.wav');
      const loudness = await this.normalise(raw, wav);
      await fsp.rm(raw, { force: true });

      // 2. Subtitles.
      let srt: string | null = null;
      if (plan.subtitles.length) {
        srt = path.join(dir, 'subtitles.srt');
        await fsp.writeFile(srt, toSrt(plan.subtitles), 'utf8');
      }

      // 3. The picture, with the mix and subtitles, into the MP4.
      job.onProgress(42, 'Drawing the picture');
      const mp4 = path.join(dir, 'render.mp4');
      await this.picture(plan, fileOf, dir, wav, srt, mp4, st.encoder, this.major(st.version), pct => job.onProgress(42 + pct * 0.56, 'Drawing the picture'));
      return { mp4, wav, srt, loudness_lufs: loudness, encoder: st.encoder, cleanup };
    } catch (e) {
      await cleanup();
      throw e;
    }
  }

  /** Decodes a sound to interleaved 48 kHz stereo floats. */
  private async decode(file: string): Promise<Pcm | null> {
    const r = await this.run(['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), 'pipe:1'], { binaryOut: true });
    if (r.code !== 0 || !r.out || r.out.length < 8) return null;
    const ab = new ArrayBuffer(r.out.length - (r.out.length % 8));
    new Uint8Array(ab).set(r.out.subarray(0, ab.byteLength));
    const data = new Float32Array(ab);
    return { data, frames: data.length / 2 };
  }

  private async mix(plan: RenderPlan, fileOf: (id: string) => Promise<string | null>, out: string, onPct: (p: number) => void) {
    const total = Math.max(1, Math.round((plan.duration_ms * SAMPLE_RATE) / 1000));
    const duck = duckCurve(plan.speech, plan.duration_ms, plan.duck_db);
    const hush = hushCurve(plan.hush ?? [], plan.duration_ms);
    const clips = [...plan.clips].sort((a, b) => a.start_ms - b.start_ms);
    const uses = new Map<string, number>();
    for (const c of clips) uses.set(c.asset_id, (uses.get(c.asset_id) ?? 0) + 1);
    const cache = new Map<string, Promise<Pcm | null>>();
    const load = (id: string) => {
      let p = cache.get(id);
      if (!p) { p = fileOf(id).then(f => (f ? this.decode(f) : null)); cache.set(id, p); }
      return p;
    };
    const release = (id: string) => { const left = (uses.get(id) ?? 1) - 1; uses.set(id, left); if (left <= 0) cache.delete(id); };
    const live: { clip: PlanClip; pcm: Pcm; end: number }[] = [];
    let next = 0;
    const r = await this.run(['-hide_banner', '-nostdin', '-y', '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', 'pipe:0', '-c:a', 'pcm_f32le', out], {
      feed: async stdin => {
        for (let from = 0; from < total; from += BLOCK) {
          const frames = Math.min(BLOCK, total - from);
          while (next < clips.length && clipStartFrame(clips[next]) < from + frames) {
            const clip = clips[next++];
            const pcm = await load(clip.asset_id);
            if (!pcm) {
              // A recitation is never left out: the render stops rather than play silence where the recording belongs.
              if (clip.layer === 'recitation') {
                throw new Error(`The recitation recording${clip.label ? ` for ${clip.label}` : ''} is missing or cannot be read. Record or import it again, then render.`);
              }
              // Unvoiced lines have no scheduled clip. A selected clip must survive export.
              const layer = clip.layer === 'effects' ? 'sound effect' : clip.layer;
              throw new Error(`The ${layer} clip at ${(clip.start_ms / 1000).toFixed(2)} s is missing or cannot be read. Restore the file or choose another take, then render again.`);
            }
            const end = Math.min(clipEndFrame(clip), clip.loop ? Infinity : clipStartFrame(clip) + pcm.frames);
            live.push({ clip, pcm, end });
          }
          const buf = new Float32Array(frames * 2);
          mixBlock(buf, from, frames, live, duck, SAMPLE_RATE, hush);
          if (!stdin.write(Buffer.from(buf.buffer))) await once(stdin, 'drain');
          for (let i = live.length - 1; i >= 0; i--) {
            if (live[i].end <= from + frames) { release(live[i].clip.asset_id); live.splice(i, 1); }
          }
          onPct(((from + frames) / total) * 100);
        }
      },
    });
    if (r.code !== 0) throw new Error(`Mixing the sound failed: ${lastLines(r.stderr)}`);
  }

  /** Two-pass loudnorm to -14 LUFS integrated, -1.5 dBTP. Returns the loudness reached (null for silence). */
  private async normalise(raw: string, wav: string): Promise<number | null> {
    const target = 'I=-14:TP=-1.5:LRA=11';
    const m = await this.must(['-nostats', '-i', raw, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], 'Measuring the loudness');
    const a = lastJson(m.stderr);
    const silent = !a || !Number.isFinite(Number(a.input_i)) || Number(a.input_i) < -70;
    if (silent) {
      await this.must(['-i', raw, '-c:a', 'pcm_s24le', '-ar', String(SAMPLE_RATE), wav], 'Writing the mix');
      return null;
    }
    // Some encoders cannot infer the stereo layout after loudnorm switches sample rates.
    const second = `loudnorm=${target}:measured_I=${a.input_i}:measured_TP=${a.input_tp}:measured_LRA=${a.input_lra}:measured_thresh=${a.input_thresh}:offset=${a.target_offset}:linear=true:print_format=json,aformat=channel_layouts=stereo:sample_rates=${SAMPLE_RATE}`;
    const b = await this.must(['-nostats', '-i', raw, '-af', second, '-c:a', 'pcm_s24le', '-ar', String(SAMPLE_RATE), wav], 'Setting the loudness');
    const out = Number(lastJson(b.stderr)?.output_i);
    return Number.isFinite(out) ? Math.round(out * 100) / 100 : null;
  }

  private async picture(plan: RenderPlan, fileOf: (id: string) => Promise<string | null>, dir: string, wav: string, srt: string | null,
    mp4: string, encoder: string, major: number, onPct: (p: number) => void) {
    const { width: W, height: H, fps } = plan;
    const W2 = W * 2, H2 = H * 2;
    const counts = shotFrames(plan);
    // Every image becomes a JPEG of twice the frame size first (the concat input needs one size and one codec,
    // and the extra pixels keep the slow camera moves smooth).
    const norm = new Map<string, Promise<string>>();
    let k = 0;
    const prepared = (key: string, src: () => Promise<string[]>) => {
      let p = norm.get(key);
      if (!p) {
        const out = path.join(dir, `shot-${k++}.jpg`);
        p = src().then(input => this.must([...input, '-vf', `scale=${W2}:${H2}:force_original_aspect_ratio=increase,crop=${W2}:${H2},setsar=1`,
          '-frames:v', '1', '-q:v', '2', out], 'Preparing an image')).then(() => out);
        norm.set(key, p);
      }
      return p;
    };
    const blank = () => prepared('blank', async () => ['-f', 'lavfi', '-i', `color=c=0x0e0e10:s=${W2}x${H2}`]);
    const shots: { shot: PlanShot; frames: number; file: string }[] = [];
    const todo = plan.shots.map((shot, i) => ({ shot, frames: counts[i] })).filter(x => x.frames > 0);
    let done = 0;
    for (const { shot, frames } of todo) {
      const src = shot.asset_id ? await fileOf(shot.asset_id) : null;
      // A shot without an image (or a gap between scenes) holds a dark frame. An image FFmpeg cannot read (the
      // SVG placeholders made without an image provider) becomes a gradient in its sky colours.
      const file = await (src
        ? prepared(shot.asset_id!, async () => ['-i', src]).catch(async () => {
          const sky = await svgSky(src);
          return sky ? prepared(`sky-${shot.asset_id}`, async () => ['-f', 'lavfi', '-i', `gradients=s=${W2}x${H2}:c0=0x${sky[0]}:c1=0x${sky[1]}:x0=0:y0=0:x1=0:y1=${H2}:n=2:speed=0`]).catch(() => blank()) : blank();
        })
        : blank());
      shots.push({ shot, frames, file });
      onPct((++done / todo.length) * 10);
    }
    if (!shots.length) throw new Error('There is no picture to render.');
    const totalFrames = shots.reduce((s, x) => s + x.frames, 0);
    const T = totalFrames / fps;

    // One image per shot, in order; zoompan makes each shot's frames with its camera move.
    const list = path.join(dir, 'shots.ffconcat');
    await fsp.writeFile(list, ['ffconcat version 1.0', ...shots.map(s => `file '${s.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${(s.frames / fps).toFixed(3)}`)].join('\n') + '\n');
    const terms = { d: [] as string[], z: [] as string[], x: [] as string[], y: [] as string[] };
    let start = 0;
    shots.forEach(({ shot, frames }, k) => {
      const D = Math.max(frames - 1, 1);
      const t = `(on-${start})/${D}`;
      const e = `eq(in,${k})`;
      const cx = '(iw-iw/zoom)/2', cy = '(ih-ih/zoom)/2';
      const [z, x, y] = (() => {
        switch (shot.move) {
          case 'pull': return [`(1.1-0.1*${t})`, cx, cy];
          case 'static': return ['1.02', cx, cy];
          case 'pan-l': return ['1.08', `${cx}*(1+0.9*(1-2*${t}))`, cy];
          case 'pan-r': return ['1.08', `${cx}*(1-0.9*(1-2*${t}))`, cy];
          case 'tilt': return ['1.08', cx, `${cy}*(1-0.9*(1-2*${t}))`];
          default: return [`(1+0.1*${t})`, cx, cy];
        }
      })();
      terms.d.push(`${frames}*${e}`); terms.z.push(`${z}*${e}`); terms.x.push(`${x}*${e}`); terms.y.push(`${y}*${e}`);
      start += frames;
    });
    const graph = `[0:v]setsar=1,` +
      `zoompan=z='${terms.z.join('+')}':x='${terms.x.join('+')}':y='${terms.y.join('+')}':d='${terms.d.join('+')}':s=${W}x${H}:fps=${fps},` +
      `setsar=1,fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(0, T - 0.6).toFixed(3)}:d=0.6,format=yuv420p[vout]`;
    const graphFile = path.join(dir, 'graph.txt');
    await fsp.writeFile(graphFile, graph);
    const lang = LANG3[plan.language.slice(0, 2).toLowerCase()] ?? 'und';
    const args = [
      '-hide_banner', '-nostdin', '-y', '-nostats', '-progress', 'pipe:1', '-reinit_filter', '0',
      '-f', 'concat', '-safe', '0', '-i', list, '-i', wav, ...(srt ? ['-i', srt] : []),
      GRAPH_OPTION,
      '-map', '[vout]', '-map', '1:a', ...(srt ? ['-map', '2:s'] : []),
      '-c:v', encoder, ...ENCODER_ARGS[encoder], '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2),
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(SAMPLE_RATE),
      ...(srt ? ['-c:s', 'mov_text', '-metadata:s:s:0', `language=${lang}`] : []),
      '-metadata:s:a:0', `language=${lang}`,
      '-t', T.toFixed(3), '-movflags', '+faststart', mp4,
    ];
    // FFmpeg 7 reads an option's value from a file with -/option; older versions only have -filter_complex_script.
    const styles = major >= 7 ? [['-/filter_complex', graphFile], ['-filter_complex_script', graphFile]] : [['-filter_complex_script', graphFile], ['-/filter_complex', graphFile]];
    let r: Run = { code: 1, stderr: '', stdout: '' };
    for (const style of styles) {
      r = await this.encode(args.flatMap(a => (a === GRAPH_OPTION ? style : [a])), onPct);
      if (r.code === 0 || !/Unrecognized option|Option not found|Error splitting the argument list/i.test(r.stderr)) break;
    }
    if (r.code !== 0) throw new Error(`Drawing the picture failed: ${lastLines(r.stderr)}`);
  }

  private encode(args: string[], onPct: (p: number) => void) {
    const T = Number(args[args.indexOf('-t') + 1]);
    let partial = '';
    return this.run(args, {
      onStdout: chunk => {
        partial += chunk.toString();
        const lines = partial.split('\n');
        partial = lines.pop() ?? '';
        for (const l of lines) {
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
          if (m) onPct(10 + Math.min(90, (Number(m[1]) / 1e6 / T) * 90));
        }
      },
    });
  }
}

/** The two sky colours of a placeholder SVG, if the file is one. */
async function svgSky(file: string): Promise<[string, string] | null> {
  if (!/\.svg$/i.test(file)) return null;
  const text = await fsp.readFile(file, 'utf8').catch(() => '');
  const colours = [...text.matchAll(/stop-color="#([0-9a-f]{6})"/gi)].map(m => m[1]);
  return colours.length >= 2 ? [colours[0], colours[1]] : null;
}

function lastLines(s: string, n = 6) {
  return s.trim().split('\n').filter(l => l.trim()).slice(-n).join(' | ').slice(0, 1200);
}

function lastJson(s: string): Record<string, string> | null {
  const end = s.lastIndexOf('}');
  const start = s.lastIndexOf('{', end);
  if (start < 0 || end < 0) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}
