// Content rules: presets per workspace, overrides per project, and the one fixed platform rule.
// Depiction, music, source review and approval gates are settings. Recitation is not a setting:
// AI never generates Quran recitation, in any project, and that is enforced here, in the job
// layer and in the database (see db/migrations/0001_core.sql).
import { z } from 'zod';
import { VIDEO_COMING_SOON, VIDEO_ENABLED, type Capability, type LineKind } from './domain';

export const GATES = ['sources', 'script_lock', 'cast_style', 'board', 'final'] as const;
export type Gate = (typeof GATES)[number];
export const GATE_LABEL: Record<Gate, string> = {
  sources: 'Sources', script_lock: 'Script lock', cast_style: 'Cast and style', board: 'Board approval', final: 'Final review',
};

export const MUSIC_SETTINGS = ['none', 'imported', 'generated'] as const;
export type MusicSetting = (typeof MUSIC_SETTINGS)[number];
export const MUSIC_LABEL: Record<MusicSetting, string> = {
  none: 'None', imported: 'Imported tracks only', generated: 'Generated',
};

export const RuleSetSchema = z.object({
  depiction_default: z.enum(['full', 'no_face', 'light_only', 'silhouette', 'offscreen']),
  depiction_notes: z.array(z.string().max(300)).max(20),
  music: z.enum(MUSIC_SETTINGS),
  source_review: z.object({
    enabled: z.boolean(),
    approvers: z.array(z.string().min(1).max(80)).max(10),
  }),
  gates: z.array(z.enum(GATES)).max(GATES.length),
  narration_only: z.boolean(),
  lip_sync: z.boolean(),
});
export type RuleSet = z.infer<typeof RuleSetSchema>;

/** Overrides are top-level keys that replace the preset's value (shallow merge, as in the SQL view). */
export const RuleOverridesSchema = RuleSetSchema.partial().strict();
export type RuleOverrides = z.infer<typeof RuleOverridesSchema>;

export function effectiveRules(preset: RuleSet, overrides: RuleOverrides = {}): RuleSet {
  return RuleSetSchema.parse({ ...preset, ...overrides });
}

/** Built-in preset templates copied into a new workspace. The first preset is one example, not a default for everyone. */
export const PRESET_TEMPLATES: { slug: string; name: string; description: string; rules: RuleSet }[] = [
  {
    slug: 'open-fiction', name: 'Open fiction', description: 'For original stories. Everything is allowed unless you add a rule.',
    rules: {
      depiction_default: 'full', depiction_notes: ['Full depiction for every character, faces and lip sync included.'],
      music: 'generated', source_review: { enabled: false, approvers: [] }, gates: ['script_lock', 'cast_style', 'final'],
      narration_only: false, lip_sync: true,
    },
  },
  {
    slug: 'narrated-quran-story', name: 'Narrated Quran story',
    description: 'Example preset modelled on a narrator-led reference episode: a narrator tells everything and sources are reviewed.',
    rules: {
      depiction_default: 'no_face',
      depiction_notes: ['Prophets appear only as light.', 'Companions are never shown.', 'Other people: no face unless their character sheet says otherwise.'],
      music: 'none', source_review: { enabled: true, approvers: [] }, gates: ['sources', 'script_lock', 'cast_style', 'board', 'final'],
      narration_only: true, lip_sync: false,
    },
  },
  {
    slug: 'documentary', name: 'Documentary', description: 'Narrator-led. Every claim is checked against sources before the script locks.',
    rules: {
      depiction_default: 'full', depiction_notes: ['Real people only from licensed footage or stills.'],
      music: 'imported', source_review: { enabled: true, approvers: [] }, gates: ['sources', 'script_lock', 'final'],
      narration_only: true, lip_sync: false,
    },
  },
];

// ---------------------------------------------------------------- the fixed rule

export const RECITATION_RULE =
  'AI never generates Quran recitation. Recitation lines use only recordings a person makes in Noor or imports.';

/** Capabilities that may touch a recitation line: analysing a person's recording, never making one. */
const RECITATION_SAFE: ReadonlySet<Capability> = new Set(['align', 'transcribe', 'llm']);

/** Words that signal a request to synthesise recitation, used on free-text prompts (belt and braces). */
const RECITATION_WORDS = /\b(recit(e|es|ed|ing|ation|ations)|tilawa(h)?|tajw[ie]ed|qira'?a(h|t)?|qari|quran(ic)?\s+(audio|voice|chant|reading)|chant(ing)?\s+(the\s+)?(quran|surah|ayah|verse))\b/i;

export type PolicyResult =
  | { ok: true }
  | { ok: false; code: 'recitation_never_generated' | 'music_not_enabled' | 'speech_needs_line' | 'speech_line_kind' | 'coming_soon'; message: string };

export interface JobPolicyInput {
  capability: Capability;
  lineKind?: LineKind | null;
  rules: RuleSet;
  /** Free text the provider would receive (prompt, script text, style notes). */
  prompt?: string;
}

/** The job layer's policy check. Runs before any provider call; the database repeats the hard parts. */
export function checkJobPolicy({ capability, lineKind, rules, prompt }: JobPolicyInput): PolicyResult {
  if (lineKind === 'recitation' && !RECITATION_SAFE.has(capability)) {
    return { ok: false, code: 'recitation_never_generated', message: `${RECITATION_RULE} Record or upload this line instead.` };
  }
  const audio = capability === 'speech' || capability === 'music' || capability === 'sfx' || capability === 'voice_design' || capability === 'video';
  if (audio && prompt && RECITATION_WORDS.test(prompt)) {
    return { ok: false, code: 'recitation_never_generated', message: `${RECITATION_RULE} This request asks for recitation audio.` };
  }
  if (capability === 'video' && !VIDEO_ENABLED) {
    return { ok: false, code: 'coming_soon', message: VIDEO_COMING_SOON };
  }
  if (capability === 'speech') {
    if (!lineKind) return { ok: false, code: 'speech_needs_line', message: 'A speech job must name the narration or dialogue line it voices.' };
    if (lineKind !== 'narration' && lineKind !== 'dialogue') {
      return { ok: false, code: 'speech_line_kind', message: `Speech jobs only voice narration or dialogue lines, not ${lineKind}.` };
    }
  }
  if (capability === 'music' && rules.music !== 'generated') {
    return {
      ok: false, code: 'music_not_enabled',
      message: rules.music === 'none'
        ? 'Music is off for this project. A person can change it in the project rules.'
        : 'This project uses imported music only. Upload a track instead of generating one.',
    };
  }
  return { ok: true };
}

/** True when a free-text ask is about producing recitation (for the coordinator's replies). */
export const asksForRecitation = (text: string) => RECITATION_WORDS.test(text) && /\b(make|generate|create|produce|synthes|voice|sing|read|do|add)\w*/i.test(text);
