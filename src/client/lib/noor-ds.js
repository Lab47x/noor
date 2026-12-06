/* Noor theme generator v1.0
 * Three inputs make a whole theme: a base colour (the chrome behind everything),
 * an accent colour (where a human's attention or action is needed) and a contrast
 * level (0-100). All maths is done in OKLCH so equal lightness steps look equal.
 * Text, line and status colours are SOLVED for a target WCAG contrast against every
 * ground they can sit on, so no generated theme can produce unreadable text.
 *
 * Browser: load theme.js with a classic script tag, then
 *   NoorTheme.apply(NoorTheme.generate({ base:{l:.16,c:.006,h:70}, accent:{l:.80,c:.15,h:75}, contrast:50 }))
 * Node:    const NoorTheme = require('./theme.js')
 */
(function (root) {
  'use strict';

  // ---------- colour maths ----------
  function oklchToLinear(L, C, H) {
    const h = (H * Math.PI) / 180;
    const a = C * Math.cos(h), b = C * Math.sin(h);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }
  const inGamut = (rgb) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);
  // Reduce chroma until the colour fits sRGB (keeps lightness and hue).
  function fit(L, C, H) {
    L = Math.min(1, Math.max(0, L));
    if (inGamut(oklchToLinear(L, C, H))) return { l: L, c: C, h: H };
    let lo = 0, hi = C;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, H))) lo = mid; else hi = mid;
    }
    return { l: L, c: lo, h: H };
  }
  const enc = (v) => {
    v = Math.min(1, Math.max(0, v));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  };
  function toHex(col, alpha) {
    const f = fit(col.l, col.c, col.h);
    const rgb = oklchToLinear(f.l, f.c, f.h).map(enc);
    let hex = '#' + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    if (alpha !== undefined && alpha < 1) hex += Math.round(alpha * 255).toString(16).padStart(2, '0');
    return hex;
  }
  function hexToLinear(hex) {
    const n = hex.replace('#', '').slice(0, 6);
    return [0, 2, 4].map((i) => {
      const v = parseInt(n.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
  }
  const luminance = (hex) => { const [r, g, b] = hexToLinear(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  // Find the lightness closest to the grounds that reaches `target` contrast on all of them.
  function solve(C, H, grounds, target, dir) {
    const ok = (L) => grounds.every((g) => contrast(toHex({ l: L, c: C, h: H }), g) >= target);
    let near = dir > 0 ? 0 : 1, far = dir > 0 ? 1 : 0;
    if (!ok(far)) return { l: far, c: C, h: H };
    for (let i = 0; i < 30; i++) {
      const mid = (near + far) / 2;
      if (ok(mid)) far = mid; else near = mid;
    }
    return { l: far, c: C, h: H };
  }

  // ---------- the recipe ----------
  const HUES = {
    success: { c: 0.13, h: 152 }, danger: { c: 0.17, h: 20 }, warning: { c: 0.15, h: 48 }, info: { c: 0.12, h: 245 },
    waiting: { c: 0.035, h: 255 },
    'kind-script': { c: 0.1, h: 240 }, 'kind-character': { c: 0.1, h: 355 }, 'kind-image': { c: 0.1, h: 165 },
    'kind-sound': { c: 0.1, h: 110 }, 'kind-video': { c: 0.11, h: 35 }, 'kind-agent': { c: 0.1, h: 295 },
    guard: { c: 0.075, h: 200 },
  };

  function generate(opts) {
    const base = opts.base, accent = opts.accent;
    const contrastLevel = Math.min(100, Math.max(0, opts.contrast == null ? 50 : opts.contrast));
    const dark = base.l <= 0.5;
    const dir = dark ? 1 : -1; // direction text moves away from the grounds
    const k = 0.7 + 0.006 * contrastLevel; // 0 -> 0.7, 50 -> 1.0, 100 -> 1.3
    const t = (x, floor) => Math.max(floor || 1, x * k);
    const N = (dl, cMul) => ({ l: base.l + dl, c: base.c * (cMul == null ? 1 : cMul), h: base.h });
    const out = {};
    const put = (name, col, alpha) => { out[name] = typeof col === 'string' ? col : toHex(col, alpha); };

    // Surfaces. The chrome (sidebar, tab bar) is the base; the content panel sits one step brighter
    // in both modes so the work is lit and the chrome recedes.
    if (dark) {
      put('bg-chrome', N(0));
      put('bg-chrome-hover', N(0.035 * k));
      put('bg-chrome-active', N(0.06 * k));
      put('bg-surface', N(0.028 * k));
      put('bg-surface-2', N(0.048 * k));
      put('bg-raised', N(0.062 * k));
      put('bg-overlay', N(0.08 * k));
      put('bg-hover', N(0.062 * k));
      put('bg-active', N(0.115 * k));
      put('bg-inset', N(-0.035, 1));
    } else {
      put('bg-chrome', N(0));
      put('bg-chrome-hover', N(-0.025 * k));
      put('bg-chrome-active', N(-0.045 * k));
      put('bg-surface', { l: Math.min(0.997, base.l + 0.032), c: base.c * 0.4, h: base.h });
      put('bg-surface-2', N(0.014, 0.8));
      put('bg-raised', { l: 1, c: 0, h: base.h });
      put('bg-overlay', { l: 1, c: 0, h: base.h });
      put('bg-hover', N(-0.012 * k, 1.2));
      put('bg-active', N(-0.032 * k, 1.4));
      put('bg-inset', N(-0.02, 1.4));
    }
    const grounds = ['bg-chrome', 'bg-surface', 'bg-surface-2', 'bg-raised', 'bg-overlay', 'bg-hover', 'bg-active'].map((n) => out[n]);
    const surf = [out['bg-surface'], out['bg-raised']];

    // Lines: faint and default are decoration; strong is solved to 3:1 for control boundaries.
    put('line-faint', solve(base.c, base.h, [out['bg-surface']], t(1.22, 1.12), dir));
    put('line', solve(base.c, base.h, [out['bg-surface']], t(1.5, 1.3), dir));
    put('line-strong', solve(base.c, base.h, surf.concat(out['bg-chrome'], out['bg-surface-2']), Math.max(3, t(3.2)), dir));

    // Ink. ink-3 must hold 4.5:1 on every ground; ink-4 is for disabled and decoration only.
    const ic = base.c * 0.8;
    put('ink-1', solve(ic, base.h, grounds, Math.min(19, t(15, 12)), dir));
    put('ink-2', solve(ic, base.h, grounds, t(8.5, 7), dir));
    put('ink-3', solve(ic, base.h, grounds, Math.max(4.6, t(5.2)), dir));
    put('ink-4', solve(ic, base.h, [out['bg-surface']], t(2.4, 2), dir));

    // Accent: fill, its label, its readable ink, soft tint.
    const A = fit(accent.l, accent.c, accent.h);
    put('accent', A);
    put('accent-hover', { l: A.l + 0.035 * (dark ? 1 : -1), c: A.c, h: A.h });
    put('accent-press', { l: A.l - 0.05, c: A.c, h: A.h });
    const onDark = toHex({ l: 0.2, c: 0.02, h: A.h }), onLight = '#ffffff';
    put('on-accent', contrast(onDark, out.accent) >= contrast(onLight, out.accent) ? onDark : onLight);
    // In dark themes the readable accent never drops below the fill's own brightness (no muddy amber).
    const ai = solve(Math.min(A.c, 0.14), A.h, grounds, Math.max(4.6, t(5)), dir);
    put('accent-ink', dark ? fit(Math.max(ai.l, A.l), A.c, A.h) : ai);
    put('accent-soft', dark ? { l: base.l + 0.075 * k, c: 0.04, h: A.h } : { l: 0.955, c: 0.045, h: A.h });
    put('accent-line', dark ? { l: base.l + 0.25 * k, c: 0.08, h: A.h } : { l: 0.8, c: 0.09, h: A.h });
    put('selection', A, dark ? 0.28 : 0.35);

    // Status colours, solved as text (4.6:1) so one token serves icons, labels and links.
    for (const name of ['success', 'danger', 'warning', 'info']) {
      const s = HUES[name];
      put(name, solve(s.c, s.h, grounds, Math.max(4.6, t(dark ? 6.2 : 5)), dir));
      put(name + '-soft', dark ? { l: base.l + 0.07 * k, c: s.c * 0.35, h: s.h } : { l: 0.955, c: s.c * 0.3, h: s.h });
    }
    put('waiting', solve(HUES.waiting.c, HUES.waiting.h, grounds, Math.max(4.6, t(dark ? 6.2 : 5)), dir));

    // Content kinds: icon tints only (3:1).
    for (const name of ['kind-script', 'kind-character', 'kind-image', 'kind-sound', 'kind-video', 'kind-agent']) {
      const s = HUES[name];
      put(name, solve(s.c, s.h, surf.concat(out['bg-overlay'], out['bg-active']), Math.max(3.2, t(dark ? 5 : 3.5)), dir));
    }

    // Depiction guard badges (story content rules on characters).
    const G = HUES.guard;
    put('guard-ink', solve(G.c, G.h, grounds, Math.max(4.6, t(dark ? 6.2 : 5)), dir));
    put('guard-soft', dark ? { l: base.l + 0.075 * k, c: G.c * 0.45, h: G.h } : { l: 0.95, c: G.c * 0.4, h: G.h });
    put('guard-solid', dark ? { l: 0.82, c: G.c, h: G.h } : { l: 0.42, c: G.c, h: G.h });
    put('on-guard-solid', dark ? toHex({ l: 0.2, c: 0.02, h: G.h }) : '#ffffff');

    // Scrim and shadows.
    const sh = (a) => toHex({ l: dark ? 0 : 0.18, c: dark ? 0 : 0.01, h: base.h }, a);
    put('scrim', sh(dark ? 0.6 : 0.28));
    const rim = dark ? toHex({ l: 1, c: 0, h: 0 }, 0.06 * k) : toHex({ l: 0.18, c: 0.01, h: base.h }, 0.09 * k);
    const shadows = {
      'shadow-raised': dark ? `0 1px 2px ${sh(0.5)}` : `0 1px 2px ${sh(0.08)}, 0 0 0 1px ${rim}`,
      'shadow-overlay': `0 0 0 1px ${rim}, 0 4px 12px ${sh(dark ? 0.45 : 0.1)}, 0 16px 40px ${sh(dark ? 0.5 : 0.12)}`,
      'shadow-dialog': `0 0 0 1px ${rim}, 0 8px 24px ${sh(dark ? 0.5 : 0.12)}, 0 32px 80px ${sh(dark ? 0.6 : 0.18)}`,
      'shadow-focus': `0 0 0 2px ${out['accent-ink']}`,
    };

    // Aliases: state colours used by threads, agents and work items.
    const aliases = {
      'focus-ring': 'accent-ink',
      'state-queued': 'ink-3',
      'state-waiting': 'waiting',
      'state-working': 'info',
      'state-input': 'accent-ink',
      'state-review': 'accent-ink',
      'state-blocked': 'warning',
      'state-done': 'success',
      'state-failed': 'danger',
    };
    return { mode: dark ? 'dark' : 'light', colors: out, aliases, shadows };
  }

  // Write a generated theme onto an element as CSS custom properties.
  function apply(theme, el) {
    el = el || document.documentElement;
    for (const [n, v] of Object.entries(theme.colors)) el.style.setProperty('--' + n, v);
    for (const [n, v] of Object.entries(theme.aliases)) el.style.setProperty('--' + n, 'var(--' + v + ')');
    for (const [n, v] of Object.entries(theme.shadows)) el.style.setProperty('--' + n, v);
    el.style.colorScheme = theme.mode;
    return theme;
  }

  const PRESETS = {
    dark: { base: { l: 0.175, c: 0.006, h: 70 }, accent: { l: 0.8, c: 0.15, h: 75 }, contrast: 50 },
    light: { base: { l: 0.962, c: 0.005, h: 80 }, accent: { l: 0.78, c: 0.155, h: 72 }, contrast: 50 },
  };

  const api = { generate, apply, contrast, toHex, fit, solve, PRESETS, version: '1.0.0' };
  root.NoorTheme = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);

/* Noor helpers: icons (a Lucide subset, ISC licence, (c) Lucide Icons and Contributors) and Noor's own state glyphs. */
(function (root) {
  'use strict';
  var ICONS = {"inbox":"<polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\" /><path d=\"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z\" />","user-round":"<circle cx=\"12\" cy=\"8\" r=\"5\" /><path d=\"M20 21a8 8 0 0 0-16 0\" />","search":"<path d=\"m21 21-4.34-4.34\" /><circle cx=\"11\" cy=\"11\" r=\"8\" />","square-pen":"<path d=\"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7\" /><path d=\"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z\" />","panel-left":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M9 3v18\" />","chevron-down":"<path d=\"m6 9 6 6 6-6\" />","chevron-right":"<path d=\"m9 18 6-6-6-6\" />","plus":"<path d=\"M5 12h14\" /><path d=\"M12 5v14\" />","ellipsis":"<circle cx=\"12\" cy=\"12\" r=\"1\" /><circle cx=\"19\" cy=\"12\" r=\"1\" /><circle cx=\"5\" cy=\"12\" r=\"1\" />","settings":"<path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915\" /><circle cx=\"12\" cy=\"12\" r=\"3\" />","star":"<path d=\"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z\" />","folder-kanban":"<path d=\"M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z\" /><path d=\"M8 10v4\" /><path d=\"M12 10v2\" /><path d=\"M16 10v6\" />","layers":"<path d=\"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z\" /><path d=\"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12\" /><path d=\"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17\" />","bot":"<path d=\"M12 8V4H8\" /><rect width=\"16\" height=\"12\" x=\"4\" y=\"8\" rx=\"2\" /><path d=\"M2 14h2\" /><path d=\"M20 14h2\" /><path d=\"M15 13v2\" /><path d=\"M9 13v2\" />","users":"<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" /><path d=\"M16 3.128a4 4 0 0 1 0 7.744\" /><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\" /><circle cx=\"9\" cy=\"7\" r=\"4\" />","file-text":"<path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\" /><path d=\"M14 2v5a1 1 0 0 0 1 1h5\" /><path d=\"M10 9H8\" /><path d=\"M16 13H8\" /><path d=\"M16 17H8\" />","clapperboard":"<path d=\"m12.296 3.464 3.02 3.956\" /><path d=\"M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z\" /><path d=\"M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\" /><path d=\"m6.18 5.276 3.1 3.899\" />","image":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" ry=\"2\" /><circle cx=\"9\" cy=\"9\" r=\"2\" /><path d=\"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21\" />","audio-lines":"<path d=\"M2 10v3\" /><path d=\"M6 6v11\" /><path d=\"M10 3v18\" /><path d=\"M14 8v7\" /><path d=\"M18 5v13\" /><path d=\"M22 10v3\" />","music":"<path d=\"M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19\" /><circle cx=\"18\" cy=\"16\" r=\"3\" /><circle cx=\"6\" cy=\"19\" r=\"3\" />","mic":"<path d=\"M12 19v3\" /><path d=\"M19 10v2a7 7 0 0 1-14 0v-2\" /><rect x=\"9\" y=\"2\" width=\"6\" height=\"13\" rx=\"3\" />","film":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M7 3v18\" /><path d=\"M3 7.5h4\" /><path d=\"M3 12h18\" /><path d=\"M3 16.5h4\" /><path d=\"M17 3v18\" /><path d=\"M17 7.5h4\" /><path d=\"M17 16.5h4\" />","wand-sparkles":"<path d=\"m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72\" /><path d=\"m14 7 3 3\" /><path d=\"M5 6v4\" /><path d=\"M19 14v4\" /><path d=\"M10 2v2\" /><path d=\"M7 8H3\" /><path d=\"M21 16h-4\" /><path d=\"M11 3H9\" />","list":"<path d=\"M3 5h.01\" /><path d=\"M3 12h.01\" /><path d=\"M3 19h.01\" /><path d=\"M8 5h13\" /><path d=\"M8 12h13\" /><path d=\"M8 19h13\" />","square-kanban":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M8 7v7\" /><path d=\"M12 7v4\" /><path d=\"M16 7v9\" />","chart-gantt":"<path d=\"M10 6h8\" /><path d=\"M12 16h6\" /><path d=\"M3 3v16a2 2 0 0 0 2 2h16\" /><path d=\"M8 11h7\" />","sliders-horizontal":"<path d=\"M10 5H3\" /><path d=\"M12 19H3\" /><path d=\"M14 3v4\" /><path d=\"M16 17v4\" /><path d=\"M21 12h-9\" /><path d=\"M21 19h-5\" /><path d=\"M21 5h-7\" /><path d=\"M8 10v4\" /><path d=\"M8 12H3\" />","list-filter":"<path d=\"M2 5h20\" /><path d=\"M6 12h12\" /><path d=\"M9 19h6\" />","command":"<path d=\"M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3\" />","corner-down-left":"<path d=\"M20 4v7a4 4 0 0 1-4 4H4\" /><path d=\"m9 10-5 5 5 5\" />","x":"<path d=\"M18 6 6 18\" /><path d=\"m6 6 12 12\" />","check":"<path d=\"M20 6 9 17l-5-5\" />","clock":"<circle cx=\"12\" cy=\"12\" r=\"10\" /><path d=\"M12 6v6l4 2\" />","trash-2":"<path d=\"M10 11v6\" /><path d=\"M14 11v6\" /><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6\" /><path d=\"M3 6h18\" /><path d=\"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\" />","copy":"<rect width=\"14\" height=\"14\" x=\"8\" y=\"8\" rx=\"2\" ry=\"2\" /><path d=\"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2\" />","link":"<path d=\"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71\" /><path d=\"M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71\" />","eye-off":"<path d=\"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49\" /><path d=\"M14.084 14.158a3 3 0 0 1-4.242-4.242\" /><path d=\"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143\" /><path d=\"m2 2 20 20\" />","play":"<path d=\"M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z\" />","pause":"<rect x=\"14\" y=\"3\" width=\"5\" height=\"18\" rx=\"1\" /><rect x=\"5\" y=\"3\" width=\"5\" height=\"18\" rx=\"1\" />","messages-square":"<path d=\"M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z\" /><path d=\"M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1\" />","message-square":"<path d=\"M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z\" />","brain":"<path d=\"M12 18V5\" /><path d=\"M15 13a4.17 4.17 0 01-3-4 4.17 4.17 0 01-3 4\" /><path d=\"M17.707 6.294A3 3 0 1012 5a3 3 0 10-5.707 1.294\" /><path d=\"M17.996 5.125a4 4 0 012.526 5.77\" /><path d=\"M18 18a4 4 0 002-7.465\" /><path d=\"M19.967 17.482a4 4 0 11-7.967.517 4 4 0 11-7.967-.517\" /><path d=\"M6 18a4 4 0 01-2-7.465\" /><path d=\"M6.004 5.125a4 4 0 00-2.526 5.77\" />","book-open":"<path d=\"M12 5v16\" /><path d=\"M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z\" />","languages":"<path d=\"m5 8 6 6\" /><path d=\"m4 14 6-6 2-3\" /><path d=\"M2 5h12\" /><path d=\"M7 2h1\" /><path d=\"m22 22-5-10-5 10\" /><path d=\"M14 18h6\" />","history":"<path d=\"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8\" /><path d=\"M3 3v5h5\" /><path d=\"M12 7v5l4 2\" />","refresh-cw":"<path d=\"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8\" /><path d=\"M21 3v5h-5\" /><path d=\"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16\" /><path d=\"M8 16H3v5\" />","square":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" />","external-link":"<path d=\"M15 3h6v6\" /><path d=\"M10 14 21 3\" /><path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\" />","maximize-2":"<path d=\"M15 3h6v6\" /><path d=\"m21 3-7 7\" /><path d=\"m3 21 7-7\" /><path d=\"M9 21H3v-6\" />","at-sign":"<circle cx=\"12\" cy=\"12\" r=\"4\" /><path d=\"M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8\" />","paperclip":"<path d=\"m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551\" />","arrow-up":"<path d=\"m5 12 7-7 7 7\" /><path d=\"M12 19V5\" />","hash":"<line x1=\"4\" x2=\"20\" y1=\"9\" y2=\"9\" /><line x1=\"4\" x2=\"20\" y1=\"15\" y2=\"15\" /><line x1=\"10\" x2=\"8\" y1=\"3\" y2=\"21\" /><line x1=\"16\" x2=\"14\" y1=\"3\" y2=\"21\" />","tag":"<path d=\"M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z\" /><circle cx=\"7.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\" />","calendar":"<path d=\"M8 2v3\" /><path d=\"M16 2v3\" /><rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\" /><path d=\"M3 9h18\" />","layout-dashboard":"<rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\" /><rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\" /><rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\" />","sun":"<circle cx=\"12\" cy=\"12\" r=\"4\" /><path d=\"M12 2v2\" /><path d=\"M12 20v2\" /><path d=\"m4.93 4.93 1.41 1.41\" /><path d=\"m17.66 17.66 1.41 1.41\" /><path d=\"M2 12h2\" /><path d=\"M20 12h2\" /><path d=\"m6.34 17.66-1.41 1.41\" /><path d=\"m19.07 4.93-1.41 1.41\" />","moon":"<path d=\"M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401\" />","keyboard":"<path d=\"M10 8h.01\" /><path d=\"M12 12h.01\" /><path d=\"M14 8h.01\" /><path d=\"M16 12h.01\" /><path d=\"M18 8h.01\" /><path d=\"M6 8h.01\" /><path d=\"M7 16h10\" /><path d=\"M8 12h.01\" /><rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\" />","bell":"<path d=\"M10.268 21a2 2 0 0 0 3.464 0\" /><path d=\"M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326\" />","arrow-left":"<path d=\"m12 19-7-7 7-7\" /><path d=\"M19 12H5\" />","arrow-right":"<path d=\"M5 12h14\" /><path d=\"m12 5 7 7-7 7\" />","undo-2":"<path d=\"M9 14 4 9l5-5\" /><path d=\"M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11\" />","git-branch":"<path d=\"M15 6a9 9 0 0 0-9 9V3\" /><circle cx=\"18\" cy=\"6\" r=\"3\" /><circle cx=\"6\" cy=\"18\" r=\"3\" />","circle-stop":"<circle cx=\"12\" cy=\"12\" r=\"10\" /><rect x=\"9\" y=\"9\" width=\"6\" height=\"6\" rx=\"1\" />","user-round-x":"<path d=\"m16.5 16.5 5 5\" /><path d=\"M2 21a8 8 0 0 1 11.531-7.18\" /><path d=\"m21.5 16.5-5 5\" /><circle cx=\"10\" cy=\"8\" r=\"5\" />","house":"<path d=\"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8\" /><path d=\"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\" />","bell-off":"<path d=\"M10.268 21a2 2 0 0 0 3.464 0\" /><path d=\"M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742\" /><path d=\"m2 2 20 20\" /><path d=\"M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05\" />","alarm-clock":"<circle cx=\"12\" cy=\"13\" r=\"8\" /><path d=\"M12 9v4l2 2\" /><path d=\"M5 3 2 6\" /><path d=\"m22 6-3-3\" /><path d=\"M6.38 18.7 4 21\" /><path d=\"M17.64 18.67 20 21\" />"};
  var STATE_LABELS = { queued: 'Queued', working: 'Working', input: 'Waiting on you', review: 'Ready for review', waiting: 'Idle', blocked: 'Blocked', done: 'Resolved', failed: 'Failed', planned: 'Planned', progress: 'In progress', cut: 'Cut' };
  var CUT = 'var(--nr-cutout, var(--bg-surface))';
  function ring(extra) { return '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"' + (extra || '') + '/>'; }
  function pie(p) {
    p = Math.max(0, Math.min(1, p == null ? 0.5 : p));
    if (p >= 0.999) return '<circle cx="8" cy="8" r="3.5" fill="currentColor"/>';
    if (p <= 0.001) return '';
    var a = p * 2 * Math.PI, x = 8 + 3.5 * Math.sin(a), y = 8 - 3.5 * Math.cos(a);
    return '<path d="M8 8V4.5A3.5 3.5 0 ' + (p > 0.5 ? 1 : 0) + ' 1 ' + x.toFixed(2) + ' ' + y.toFixed(2) + 'Z" fill="currentColor"/>';
  }
  var GLYPHS = {
    queued: function () { return ring(' stroke-dasharray="2.1 2.09"'); },
    planned: function () { return ring(); },
    progress: function (o) { return ring() + pie(o.progress); },
    waiting: function () { return ring() + '<path d="M8 5.3V8l1.9 1.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'; },
    working: function () { return '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.3"/><circle class="nr-state__arc" cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="11 27"/>'; },
    review: function () { return ring() + '<circle cx="8" cy="8" r="2.5" fill="currentColor"/>'; },
    input: function () { return '<circle cx="8" cy="8" r="7" fill="currentColor"/><g fill="' + CUT + '"><circle cx="5.1" cy="8" r="1.05"/><circle cx="8" cy="8" r="1.05"/><circle cx="10.9" cy="8" r="1.05"/></g>'; },
    blocked: function () { return ring() + '<path d="M5.3 8h5.4" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>'; },
    done: function () { return '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.1 8.2l2 2 3.8-4" fill="none" stroke="' + CUT + '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'; },
    failed: function () { return '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" fill="none" stroke="' + CUT + '" stroke-width="1.6" stroke-linecap="round"/>'; },
    cut: function () { return ring() + '<path d="M4.6 11.4l6.8-6.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'; }
  };
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function icon(name, opts) {
    opts = opts || {};
    var inner = ICONS[name];
    if (!inner) return '';
    var cls = 'nr-icon' + (opts.size === 'sm' ? ' nr-icon--sm' : '') + (opts.className ? ' ' + esc(opts.className) : '');
    var label = opts.label ? ' role="img" aria-label="' + esc(opts.label) + '"' : ' aria-hidden="true"';
    return '<svg class="' + cls + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' + label + '>' + inner + '</svg>';
  }
  function stateIcon(state, opts) {
    opts = opts || {};
    var g = GLYPHS[state] || GLYPHS.queued;
    var label = opts.label === false ? ' aria-hidden="true"' : ' role="img" aria-label="' + esc(opts.label || STATE_LABELS[state] || state) + '"';
    return '<svg class="nr-state' + (opts.className ? ' ' + esc(opts.className) : '') + '" data-state="' + esc(state) + '" viewBox="0 0 16 16"' + label + '>' + g(opts) + '</svg>';
  }
  // Replace <i data-icon="name"> and <i data-state="name" data-progress="0.5"> placeholders inside root.
  function mount(rootEl) {
    rootEl = rootEl || document;
    rootEl.querySelectorAll('i[data-icon]').forEach(function (el) {
      var t = document.createElement('template');
      t.innerHTML = icon(el.getAttribute('data-icon'), { size: el.getAttribute('data-size'), className: el.className, label: el.getAttribute('aria-label') });
      var svg = t.content.firstChild;
      if (svg) { if (el.getAttribute('style')) svg.setAttribute('style', el.getAttribute('style')); el.replaceWith(svg); }
    });
    rootEl.querySelectorAll('i[data-state]').forEach(function (el) {
      var t = document.createElement('template');
      var p = el.getAttribute('data-progress');
      t.innerHTML = stateIcon(el.getAttribute('data-state'), { progress: p == null ? undefined : parseFloat(p), className: el.className, label: el.hasAttribute('data-decorative') ? false : el.getAttribute('aria-label') || undefined });
      var svg = t.content.firstChild;
      if (svg) { if (el.getAttribute('style')) svg.setAttribute('style', el.getAttribute('style')); el.replaceWith(svg); }
    });
  }
  root.Noor = { version: '1.0.0', theme: root.NoorTheme, icons: ICONS, icon: icon, stateIcon: stateIcon, states: STATE_LABELS, mount: mount };
})(typeof self !== 'undefined' ? self : this);
