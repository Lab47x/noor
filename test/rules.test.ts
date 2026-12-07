import { describe, expect, it } from 'vitest';
import { modeComingSoon, parseThreadRef, threadTypeComingSoon, uiState } from '../src/shared/domain';
import { PRESET_TEMPLATES, RuleOverridesSchema, asksForRecitation, checkJobPolicy, effectiveRules, type RuleSet } from '../src/shared/rules';

const open: RuleSet = PRESET_TEMPLATES.find(p => p.slug === 'open-fiction')!.rules;
const narrated: RuleSet = PRESET_TEMPLATES.find(p => p.slug === 'narrated-quran-story')!.rules;

describe('fixed recitation rule', () => {
  it('refuses every generative capability on a recitation line, whatever the preset', () => {
    for (const rules of [open, narrated]) {
      for (const capability of ['speech', 'music', 'sfx', 'voice_design', 'video', 'image', 'render'] as const) {
        const r = checkJobPolicy({ capability, lineKind: 'recitation', rules });
        expect(r.ok, capability).toBe(false);
        if (!r.ok) expect(r.code).toBe('recitation_never_generated');
      }
    }
  });

  it('allows analysing a recording of a recitation line (alignment, transcription)', () => {
    expect(checkJobPolicy({ capability: 'align', lineKind: 'recitation', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'transcribe', lineKind: 'recitation', rules: open }).ok).toBe(true);
  });

  it('refuses free-text audio prompts that ask for recitation', () => {
    const r = checkJobPolicy({ capability: 'music', rules: open, prompt: 'A soft Quran recitation of Surah al-Kahf' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('recitation_never_generated');
    const s = checkJobPolicy({ capability: 'sfx', rules: open, prompt: 'tajweed reading in a mosque' });
    expect(s.ok).toBe(false);
  });

  it('does not refuse ordinary prompts', () => {
    expect(checkJobPolicy({ capability: 'sfx', rules: open, prompt: 'wind across a mountain ridge at night' }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'image', rules: narrated, prompt: 'cave mouth at dawn' }).ok).toBe(true);
  });

  it('speech only voices narration or dialogue lines', () => {
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'narration', rules: open }).ok).toBe(true);
    expect(checkJobPolicy({ capability: 'speech', lineKind: 'dialogue', rules: open }).ok).toBe(true);
    const none = checkJobPolicy({ capability: 'speech', rules: open });
    expect(none.ok).toBe(false);
    const cue = checkJobPolicy({ capability: 'speech', lineKind: 'sfx_cue', rules: open });
    expect(cue.ok).toBe(false);
  });

  it('spots asks for recitation in chat', () => {
    expect(asksForRecitation('Generate the recitation for 18:25')).toBe(true);
    expect(asksForRecitation('Can you make a recitation of the verse?')).toBe(true);
    expect(asksForRecitation('Which recitation lines need a recording?')).toBe(false);
  });
});

describe('music is a per-project setting', () => {
  it('generated music only when the effective rules say generated', () => {
    expect(checkJobPolicy({ capability: 'music', rules: open }).ok).toBe(true);
    const none = checkJobPolicy({ capability: 'music', rules: narrated });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.code).toBe('music_not_enabled');
    const imported = checkJobPolicy({ capability: 'music', rules: effectiveRules(open, { music: 'imported' }) });
    expect(imported.ok).toBe(false);
  });
});

describe('presets and overrides', () => {
  it('overrides replace top-level keys', () => {
    const r = effectiveRules(narrated, { music: 'imported', source_review: { enabled: false, approvers: [] } });
    expect(r.music).toBe('imported');
    expect(r.source_review.enabled).toBe(false);
    expect(r.depiction_default).toBe('no_face');
  });

  it('rejects unknown override keys, including any attempt to switch the recitation rule', () => {
    expect(() => RuleOverridesSchema.parse({ allow_ai_recitation: true })).toThrow();
    expect(() => RuleOverridesSchema.parse({ music: 'loud' })).toThrow();
  });

  it('no preset template sets music for everyone: each one is just an example', () => {
    expect(new Set(PRESET_TEMPLATES.map(p => p.rules.music)).size).toBeGreaterThan(1);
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
