import { describe, expect, it } from 'vitest';
import { modeComingSoon, parseThreadRef, threadTypeComingSoon, uiState } from '../src/shared/domain';
import { NO_RULES, RuleOverridesSchema, RuleSetSchema, asksForRecitation, checkJobPolicy, effectiveRules, rulesForPrompt, rulesInBrief, type RuleSet } from '../src/shared/rules';

const open = NO_RULES;
const recorded: RuleSet = { ...NO_RULES, recitation: 'recorded' };

describe('Noor sets no rules of its own', () => {
  it('a new preset limits nothing', () => {
    expect(RuleSetSchema.parse(NO_RULES)).toEqual(NO_RULES);
    expect(rulesInBrief(NO_RULES)).toEqual([]);
    expect(rulesForPrompt(NO_RULES)).toBe('');
    for (const capability of ['image', 'music', 'sfx', 'voice_design', 'llm', 'render', 'align', 'transcribe'] as const) {
      expect(checkJobPolicy({ capability, rules: NO_RULES }).ok, capability).toBe(true);
    }
  });

  it('AI may voice recitation, and prompts may ask for it', () => {
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'recitation', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'music', rules: open, prompt: 'A soft Quran recitation of Surah al-Kahf' }).ok).toBe(true);
  });
});

describe('recordings only, when a project sets it', () => {
  it('refuses every way of making sound for a recitation line', () => {
    for (const capability of ['speech', 'music', 'sfx', 'voice_design', 'video'] as const) {
      expect(checkJobPolicy({ capability, lineKind: 'recitation', rules: recorded }), capability).toMatchObject({ ok: false, code: 'recordings_only' });
    }
    expect(checkJobPolicy({ capability: 'align', lineKind: 'recitation', rules: recorded }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'transcribe', lineKind: 'recitation', rules: recorded }).ok).toBe(true);
  });

  it('refuses free-text sound prompts that ask for recitation, and nothing else', () => {
    expect(checkJobPolicy({ capability: 'music', rules: recorded, prompt: 'A soft Quran recitation of Surah al-Kahf' })).toMatchObject({ code: 'recordings_only' });
    expect(checkJobPolicy({ capability: 'sfx', rules: recorded, prompt: 'tajweed reading in a mosque' })).toMatchObject({ code: 'recordings_only' });
    expect(checkJobPolicy({ capability: 'sfx', rules: recorded, prompt: 'wind across a mountain ridge at night' }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'image', rules: recorded, prompt: 'cave mouth at dawn' }).ok).toBe(true);
    // Narration may say that someone recites.
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'narration', rules: recorded, prompt: 'Her father recited it every night.' }).ok).toBe(true);
  });

  it('spots asks for recitation in chat', () => {
    expect(asksForRecitation('Generate the recitation for 18:25')).toBe(true);
    expect(asksForRecitation('Can you make a recitation of the verse?')).toBe(true);
    expect(asksForRecitation('Which recitation lines need a recording?')).toBe(false);
  });
});

describe('speech and music', () => {
  it('speech voices lines that are spoken', () => {
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'narration', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'dialogue', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'speech', rules: open })).toMatchObject({ code: 'speech_needs_line' });
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'sfx_cue', rules: open })).toMatchObject({ code: 'speech_line_kind' });
  });

  it('music follows the project\'s setting', () => {
    expect(checkJobPolicy({ capability: 'music', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'music', rules: effectiveRules(open, { music: 'none' }) })).toMatchObject({ code: 'music_not_enabled' });
    expect(checkJobPolicy({ capability: 'music', rules: effectiveRules(open, { music: 'imported' }) })).toMatchObject({ code: 'music_not_enabled' });
  });
});

describe('presets and overrides', () => {
  it('overrides replace top-level keys', () => {
    const preset: RuleSet = { ...recorded, custom: ['No faces.'], music: 'none', depiction_default: 'no_face' };
    const r = effectiveRules(preset, { music: 'imported', custom: ['Only the sea.'] });
    expect(r).toMatchObject({ music: 'imported', custom: ['Only the sea.'], recitation: 'recorded', depiction_default: 'no_face' });
  });

  it('an override sets only what it names', () => {
    expect(RuleOverridesSchema.parse({ recitation: 'recorded' })).toEqual({ recitation: 'recorded' });
    expect(() => RuleOverridesSchema.parse({ no_such_rule: true })).toThrow();
    expect(() => RuleOverridesSchema.parse({ music: 'loud' })).toThrow();
    expect(() => RuleOverridesSchema.parse({ custom: ['  '] })).toThrow();
  });

  it('tells models the written rules first, then the settings that limit something', () => {
    const text = rulesForPrompt({ ...recorded, custom: ['Never show the king.', 'Ravens mean bad news.'], music: 'none', gates: ['final'] });
    expect(text).toBe('The creator\'s rules for this project. Follow every one:\n- Never show the king.\n- Ravens mean bad news.\n\n'
      + 'Project settings: No music. Recitation comes only from recordings a person makes or imports; it is never voiced by AI. A person approves at these points: final review.');
    expect(rulesInBrief({ ...recorded, custom: ['a', 'b'] })).toEqual(['2 written rules', 'Recitation: recordings only']);
  });
});

describe('helpers', () => {
  it('parses thread refs', () => {
    expect(parseThreadRef('CAVE-14')).toEqual({ key: 'CAVE', number: 14 });
    expect(parseThreadRef('cave-14')).toBeNull();
    expect(parseThreadRef('CAVE14')).toBeNull();
  });
  it('maps statuses to design-system states', () => {
    expect(uiState('waiting_on_you')).toBe('input');
    expect(uiState('queued', true)).toBe('blocked');
    expect(uiState('resolved')).toBe('done');
  });
});

describe('video generation (coming soon)', () => {
  it('refuses video jobs while video is off, with a plain message', () => {
    const r = checkJobPolicy({ capability: 'video', rules: open, prompt: 'Slow push in on the harbour' });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.code).toBe('coming_soon'); expect(r.message).toMatch(/coming soon/i); }
    expect(checkJobPolicy({ capability: 'image', rules: open, prompt: 'The harbour at dawn' }).ok).toBe(true);
  });

  it('marks animation modes and motion threads as coming soon, never stills', () => {
    expect(modeComingSoon('animation')).toBe(true);
    expect(modeComingSoon('hybrid')).toBe(true);
    expect(modeComingSoon('stills_audio')).toBe(false);
    expect(threadTypeComingSoon('animation')).toBe(true);
    expect(threadTypeComingSoon('motion')).toBe(true);
    expect(threadTypeComingSoon('storyboard')).toBe(false);
  });
});
