// Content rules belong to the people who use Noor. Noor ships none of its own: a new workspace starts with one empty
// preset, people write their rules in it (in their own words, or with the settings below), and a project can override
// any of them. The job layer and the database hold a project to the rules its people set, and to nothing else.
import { z } from 'zod';
import { DEPICTIONS, DEPICTION_LABEL, SPOKEN_KINDS, VIDEO_COMING_SOON, VIDEO_ENABLED, type Capability, type LineKind } from './domain';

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

/** Where the sound of a recitation line may come from. */
export const RECITATION_SETTINGS = ['any', 'recorded'] as const;
export type RecitationSetting = (typeof RECITATION_SETTINGS)[number];
export const RECITATION_LABEL: Record<RecitationSetting, string> = {
  any: 'AI voice or recordings', recorded: 'Recordings only',
};

export const MAX_CUSTOM_RULES = 30;
export const MAX_RULE_LENGTH = 300;

export const RuleSetSchema = z.object({
  /** Rules in people's own words. The coordinator, the writing agents and every picture get them. */
  custom: z.array(z.string().trim().min(1).max(MAX_RULE_LENGTH)).max(MAX_CUSTOM_RULES),
  /** What a new character starts with. */
  depiction_default: z.enum(DEPICTIONS),
  music: z.enum(MUSIC_SETTINGS),
  recitation: z.enum(RECITATION_SETTINGS),
  /** Ambience, effects and music fall silent around recitation. */
  recitation_quiet: z.boolean(),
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

/** Nothing set: what a new preset starts from, and the preset a new workspace gets. */
export const NO_RULES: RuleSet = {
  custom: [], depiction_default: 'full', music: 'generated', recitation: 'any', recitation_quiet: false,
  source_review: { enabled: false, approvers: [] }, gates: [], narration_only: false, lip_sync: true,
};
export const FIRST_PRESET = { slug: 'my-rules', name: 'My rules' };

/** The rules a preset sets, in a few words each, for a one-line summary. Empty when nothing is set. */
export function rulesInBrief(r: RuleSet): string[] {
  return [
    r.custom.length ? `${r.custom.length} written rule${r.custom.length === 1 ? '' : 's'}` : '',
    r.depiction_default !== NO_RULES.depiction_default ? `New characters: ${DEPICTION_LABEL[r.depiction_default].toLowerCase()}` : '',
    r.music !== NO_RULES.music ? `Music: ${MUSIC_LABEL[r.music].toLowerCase()}` : '',
    r.recitation !== NO_RULES.recitation ? `Recitation: ${RECITATION_LABEL[r.recitation].toLowerCase()}` : '',
    r.recitation_quiet ? 'Silence around recitation' : '',
    r.source_review.enabled ? 'Source review' : '',
    r.gates.length ? `${r.gates.length} approval gate${r.gates.length === 1 ? '' : 's'}` : '',
    r.narration_only ? 'Narration only' : '',
    r.lip_sync ? '' : 'No lip sync',
  ].filter(Boolean);
}

/** The project's rules for a model that writes or plans: people's own words first, then the settings that limit something. */
export function rulesForPrompt(r: RuleSet): string {
  const settings = [
    r.music === 'none' ? 'No music.' : r.music === 'imported' ? 'Music comes only from tracks a person imports.' : '',
    r.recitation === 'recorded' ? 'Recitation comes only from recordings a person makes or imports; it is never voiced by AI.' : '',
    r.recitation_quiet ? 'Nothing else sounds during recitation.' : '',
    r.source_review.enabled ? `Sources are reviewed${r.source_review.approvers.length ? ` and approved by ${r.source_review.approvers.join(' and ')}` : ''}.` : '',
    r.gates.length ? `A person approves at these points: ${r.gates.map(g => GATE_LABEL[g].toLowerCase()).join(', ')}.` : '',
    r.narration_only ? 'Narration only: nobody speaks on screen.' : '',
  ].filter(Boolean);
  return [
    r.custom.length ? `The creator's rules for this project. Follow every one:\n${r.custom.map(x => `- ${x}`).join('\n')}` : '',
    settings.length ? `Project settings: ${settings.join(' ')}` : '',
  ].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- holding jobs to the project's rules

/** Capabilities that make sound. A project set to recordings only refuses them for recitation. */
const MAKES_SOUND: ReadonlySet<Capability> = new Set(['speech', 'voice_design', 'music', 'sfx', 'video']);

/** Words that signal a request to make recitation, used on free-text prompts where a project takes recordings only. */
const RECITATION_WORDS = /\b(recit(e|es|ed|ing|ation|ations)|tilawa(h)?|tajw[ie]ed|qira'?a(h|t)?|qari|quran(ic)?\s+(audio|voice|chant|reading)|chant(ing)?\s+(the\s+)?(quran|surah|ayah|verse))\b/i;

export type PolicyResult =
  | { ok: true }
  | { ok: false; code: 'recordings_only' | 'music_not_enabled' | 'speech_needs_line' | 'speech_line_kind' | 'coming_soon'; message: string };

export interface JobPolicyInput {
  capability: Capability;
  lineKind?: LineKind | null;
  rules: RuleSet;
  /** Free text the provider would receive (prompt, script text, style notes). */
  prompt?: string;
}

/** Holds a job to the project's own rules. Runs before any provider call; the database repeats the hard parts. */
export function checkJobPolicy({ capability, lineKind, rules, prompt }: JobPolicyInput): PolicyResult {
  // Speech always names its line, so its words are not searched: narration may say that someone recites.
  const recites = lineKind === 'recitation' || (capability !== 'speech' && !!prompt && RECITATION_WORDS.test(prompt));
  if (rules.recitation === 'recorded' && MAKES_SOUND.has(capability) && recites) {
    return {
      ok: false, code: 'recordings_only',
      message: 'This project takes recordings only for recitation. Record or upload the line, or change Recitation in the project rules.',
    };
  }
  if (capability === 'video' && !VIDEO_ENABLED) {
    return { ok: false, code: 'coming_soon', message: VIDEO_COMING_SOON };
  }
  if (capability === 'speech') {
    if (!lineKind) return { ok: false, code: 'speech_needs_line', message: 'A speech job must name the line it voices.' };
    if (!SPOKEN_KINDS.includes(lineKind)) {
      return { ok: false, code: 'speech_line_kind', message: `Speech jobs voice narration, dialogue and recitation lines, not ${lineKind}.` };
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

/** True when a free-text ask is about producing recitation (for the coordinator, where a project takes recordings only). */
export const asksForRecitation = (text: string) => RECITATION_WORDS.test(text) && /\b(make|generate|create|produce|synthes|voice|sing|read|do|add)\w*/i.test(text);
