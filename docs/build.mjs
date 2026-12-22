// Builds the Noor user docs into dist/, served at https://noor.labmise.com/docs by the Worker in wrangler.jsonc.
//   node build.mjs           build, then check every link (fails on a broken one)
//   node build.mjs --serve   build and serve on http://127.0.0.1:4321/docs/, rebuilding when a file changes
//   node build.mjs --check   the same as a plain build; kept for CI readability
// Pages are Markdown in content/, listed in site.mjs. The look comes from the app's own design tokens
// (src/client/styles/tokens.css) and icons (src/client/lib/noor-ds.js), so the docs match Noor.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { nav, site, topLinks } from './site.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(ROOT, '..');
const DIST = path.join(ROOT, 'dist');
const B = site.base; // "/docs"
const url = p => (p ? `${B}/${p}/` : `${B}/`);

// ------------------------------------------------------------------ icons (the app's Lucide subset, plus a few)

function loadIcons() {
  const sandbox = {}; sandbox.self = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(APP, 'src/client/lib/noor-ds.js'), 'utf8'), sandbox);
  const Noor = sandbox.Noor;
  // Icons the app adds in components/ui.tsx, read from there so the two never drift.
  const ui = fs.readFileSync(path.join(APP, 'src/client/components/ui.tsx'), 'utf8');
  for (const [, name, body] of ui.matchAll(/^\s+'([a-z0-9-]+)': '(<[^']+)',$/gm)) Noor.icons[name] = body;
  Object.assign(Noor.icons, {
    'info': '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    'lightbulb': '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    'menu': '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
    'arrow-up-right': '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    'download': '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    'monitor': '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
    'key-round': '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
    'hourglass': '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
    'life-buoy': '<circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/><path d="m14.83 14.83 4.24 4.24"/><path d="m9.17 14.83-4.24 4.24"/><circle cx="12" cy="12" r="4"/>',
    'rocket': '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  });
  return Noor;
}
const Noor = loadIcons();
const icon = (name, cls = '') => {
  if (!Noor.icons[name]) throw new Error(`Unknown icon "${name}"`);
  return Noor.icon(name).replace('class="nr-icon"', `class="nr-icon${cls ? ' ' + cls : ''}"`);
};
const stateIcon = s => Noor.stateIcon(s, { label: false });
const STATE_WORD = { ...Noor.states };

const LOGO = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="#E5A03C"/><path d="M10.5 22.5v-13l11 13v-13" fill="none" stroke="#120D07" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ------------------------------------------------------------------ helpers

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Block tags become spaces; inline tags (a, strong, code, kbd, span…) vanish so "See <a>Budgets</a>." stays one word.
const BLOCK_TAG = /<\/?(?:p|div|li|ul|ol|dl|dt|dd|h[1-6]|tr|td|th|table|thead|tbody|section|figure|figcaption|br|pre|blockquote|button|kbd)\b[^>]*>|<span class="(?:k-mac|k-win|os-mac|os-win)">/gi;
const strip = html => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(BLOCK_TAG, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const slugify = s => strip(s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const hash = buf => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);

function frontmatter(src) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { data, body: src.slice(m[0].length) };
}

/** Keys: "Mod" is ⌘ on a Mac and Ctrl on Windows; the page shows the visitor's system and can switch. */
const PIPE = '\uE000';

function kbd(spec) {
  const one = k => {
    const map = { Mod: ['⌘', 'Ctrl'], Shift: ['⇧', 'Shift'], Alt: ['⌥', 'Alt'], Enter: ['↵', 'Enter'], Esc: ['Esc', 'Esc'], Up: ['↑', '↑'], Down: ['↓', '↓'], Left: ['←', '←'], Right: ['→', '→'] };
    const m = map[k];
    return m ? (m[0] === m[1] ? `<kbd>${esc(m[0])}</kbd>` : `<kbd><span class="k-mac">${m[0]}</span><span class="k-win">${m[1]}</span></kbd>`) : `<kbd>${esc(k)}</kbd>`;
  };
  return `<span class="keys">${spec.split(/\s*\+\s*|\s+/).filter(Boolean).map(one).join('')}</span>`;
}

/** Inline shortcodes, applied outside code: {icon:name} {state:name} {state:name|Label} {kbd:Mod+K} {soon} {os:mac text|win text} */
function shortcodes(html) {
  return html.split(/(<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>)/).map((part, i) => i % 2 ? part : part
    .replace(/\{icon:([a-z0-9-]+)\}/g, (_, n) => icon(n, 'inl'))
    .replace(/\{state:([a-z]+)(?:[|\uE000]([^}]+))?\}/g, (_, s, label) => `<span class="state state--${s}">${stateIcon(s)}${esc(label || STATE_WORD[s] || s)}</span>`)
    .replace(/\{kbd:([^}]+)\}/g, (_, k) => kbd(k))
    .replace(/\{soon(?::([^}]+))?\}/g, (_, t) => `<span class="badge-soon">${icon('clock')}${esc(t || 'Coming soon')}</span>`)
    .replace(/\{os:([^|\uE000}]+)[|\uE000]([^}]+)\}/g, (_, mac, win) => `<span class="os-mac">${mac}</span><span class="os-win">${win}</span>`)
  ).join('');
}

// ------------------------------------------------------------------ Markdown

// Read again on every build, so retaken screenshots get their new sizes in the dev server.
let manifest = {};
const loadManifest = () => { manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/img/manifest.json'), 'utf8')); };
const CALLOUT = {
  NOTE: ['note', 'info', 'Note'], TIP: ['tip', 'lightbulb', 'Tip'], WARNING: ['warning', 'triangle-alert', 'Important'],
  RULE: ['rule', 'lock', 'Platform rule'], SOON: ['soon', 'clock', 'Coming soon'],
};

function makeMarked(page) {
  const headings = [];
  const marked = new Marked({
    gfm: true,
    extensions: [{
      // Definition lists: a term on one line, then ": definition" on the next. Used by the glossary.
      name: 'deflist', level: 'block',
      start: src => src.match(/^[^\n]+\n: /m)?.index,
      tokenizer(src) {
        const m = /^(?:[^\n]+\n: [^\n]+(?:\n|$)(?:\n(?=[^\n]+\n: ))?)+/.exec(src);
        if (!m) return;
        const items = [...m[0].matchAll(/^([^\n]+)\n: ([^\n]+)/gm)].map(([, term, def]) => ({
          term: this.lexer.inlineTokens(term.trim()), def: this.lexer.inlineTokens(def.trim()), plain: term.replace(/[*_`]/g, '').trim(),
        }));
        return { type: 'deflist', raw: m[0], items };
      },
      renderer(token) {
        return `<dl class="deflist">${token.items.map(it => `<dt id="${slugify(it.plain)}">${this.parser.parseInline(it.term)}</dt><dd>${this.parser.parseInline(it.def)}</dd>`).join('\n')}</dl>\n`;
      },
    }],
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        if (depth === 1) return `<h1>${html}</h1>\n`;
        const plain = html.replace(/\{[a-z]+(?::[^}]*)?\}/g, '');
        let id = slugify(plain), n = 2;
        while (headings.some(h => h.id === id)) id = `${slugify(plain)}-${n++}`;
        headings.push({ depth, id, text: strip(plain) });
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${html}</h${depth}>\n`;
      },
      image({ href, title, text }) {
        const file = href.replace(`${B}/img/`, '');
        const dims = manifest[file];
        if (!dims) throw new Error(`${page}: no size for image ${href} in public/img/manifest.json`);
        const [w, h] = dims;
        const kind = w >= 1200 ? 'window' : 'panel';
        const style = kind === 'panel' ? ` style="max-inline-size:${w}px"` : '';
        return `<figure class="shot shot--${kind}"${style}><button class="zoom" type="button" aria-label="Enlarge: ${esc(text)}"><img src="${esc(href)}" alt="${esc(text)}" width="${w}" height="${h}" loading="lazy" decoding="async"></button>${title ? `<figcaption>${this.parser.parseInline(new Marked().lexer(title, { gfm: true })[0]?.tokens || [])}</figcaption>` : ''}</figure>`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        const ext = /^https?:\/\//.test(href);
        return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}${ext ? ' target="_blank" rel="noopener" class="ext"' : ''}>${text}${ext ? icon('arrow-up-right', 'ext-i') : ''}</a>`;
      },
      table(token) {
        const head = token.header.map((c, i) => `<th${token.align[i] ? ` style="text-align:${token.align[i]}"` : ''}>${this.parser.parseInline(c.tokens)}</th>`).join('');
        const rows = token.rows.map(r => `<tr>${r.map((c, i) => `<td${token.align[i] ? ` style="text-align:${token.align[i]}"` : ''}>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('\n');
        return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
      },
      blockquote({ tokens }) {
        const html = this.parser.parse(tokens);
        const m = /^<p>\[!([A-Z]+)\][ \t]*([^\n<]*)\n?/.exec(html);
        if (!m || !CALLOUT[m[1]]) return `<blockquote>${html}</blockquote>\n`;
        const [cls, ic, word] = CALLOUT[m[1]];
        let rest = html.slice(m[0].length);
        if (rest.startsWith('</p>')) rest = rest.slice(4);
        else rest = '<p>' + rest;
        return `<div class="callout callout--${cls}" role="note">${icon(ic, 'callout-i')}<div><p class="callout-t">${esc(m[2].trim() || word)}</p>${rest}</div></div>\n`;
      },
      code({ text, lang }) {
        return `<pre class="code"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(text)}</code></pre>\n`;
      },
    },
  });
  return { marked, headings };
}

/** :::steps and :::cards blocks around ordinary Markdown, marked with comments that survive Markdown. */
function containers(md) {
  return md.replace(/^:::(steps|cards)\s*\n([\s\S]*?)^:::\s*$/gm, (_, kind, inner) => `<!--${kind}:start-->\n\n${inner}\n\n<!--${kind}:end-->\n`);
}

function postContainers(html) {
  // Steps: each h3 starts a numbered step; the line between the circles comes from CSS.
  html = html.replace(/<!--steps:start-->([\s\S]*?)<!--steps:end-->/g, (_, inner) => {
    const parts = inner.split(/(?=<h3 )/).filter(s => s.trim());
    return `<div class="steps">${parts.map(p => p.startsWith('<h3') ? `<section class="step">${p}</section>` : p).join('')}</div>\n`;
  });
  // Cards: a list of "[Title](href) text" items becomes a grid of linked cards.
  html = html.replace(/<!--cards:start-->\s*<ul>([\s\S]*?)<\/ul>\s*<!--cards:end-->/g, (_, items) => {
    const cards = [...items.matchAll(/<li>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*([\s\S]*?)<\/li>/g)]
      .map(([, href, title, text]) => `<a class="card" href="${href}"><span class="card-t">${title}</span><span class="card-d">${text.replace(/^[:\s\u2013-]+/, '')}</span></a>`);
    return `<div class="cards">${cards.join('')}</div>`;
  });
  return html;
}

// ------------------------------------------------------------------ pages

function collectPages() {
  const pages = [];
  for (const section of nav) for (const [p, title] of section.pages) pages.push({ path: p, navTitle: title, section: section.title });
  const seen = new Set(pages.map(p => p.path));
  // Every Markdown file must be in the nav, so nothing is written that nobody can find.
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of walk(path.join(ROOT, 'content'))) {
    const rel = path.relative(path.join(ROOT, 'content'), f).replace(/\\/g, '/').replace(/\.md$/, '');
    const p = rel === 'index' ? '' : rel;
    if (!seen.has(p)) throw new Error(`content/${rel}.md is not listed in site.mjs`);
  }
  return pages;
}

function renderPage(page) {
  const file = path.join(ROOT, 'content', (page.path || 'index') + '.md');
  if (!fs.existsSync(file)) throw new Error(`Missing content/${page.path || 'index'}.md`);
  const { data, body } = frontmatter(fs.readFileSync(file, 'utf8'));
  const { marked, headings } = makeMarked(page.path);
  // A | inside {state:…|…} or {os:…|…} would split a table cell, so it travels as U+E000 until shortcodes() runs.
  let html = marked.parse(containers(body.replace(/\{(?:state|os):[^}]*\}/g, m => m.replace(/\|/g, PIPE))));
  html = shortcodes(postContainers(html));
  return { ...page, title: data.title || page.navTitle, description: data.description || '', badge: data.badge || '', layout: data.layout || 'doc', html, headings };
}

// ------------------------------------------------------------------ layout

function sidebar(cur) {
  return nav.map(s => `<div class="side-sec"><p class="side-h">${esc(s.title)}</p><ul>${s.pages.map(([p, t]) => {
    const on = p === cur.path;
    const pg = pagesByPath.get(p);
    return `<li><a href="${url(p)}"${on ? ' aria-current="page" class="cur"' : ''}>${esc(t)}${pg?.badge ? '<span class="side-soon">Soon</span>' : ''}</a></li>`;
  }).join('')}</ul></div>`).join('');
}

function toc(page) {
  const hs = page.headings.filter(h => h.depth === 2 || h.depth === 3);
  if (hs.length < 2) return '';
  return `<nav class="toc" aria-label="On this page"><p class="toc-h">On this page</p><ul>${hs.map(h => `<li class="d${h.depth}"><a href="#${h.id}">${esc(h.text)}</a></li>`).join('')}</ul></nav>`;
}

function pager(page) {
  const i = order.indexOf(page.path);
  const prev = i > 0 ? pagesByPath.get(order[i - 1]) : null;
  const next = i < order.length - 1 ? pagesByPath.get(order[i + 1]) : null;
  const a = (p, dir) => p ? `<a class="pg pg--${dir}" href="${url(p.path)}"><span class="pg-l">${dir === 'prev' ? 'Previous' : 'Next'}</span><span class="pg-t">${esc(p.navTitle)}</span></a>` : '<span></span>';
  return `<nav class="pager" aria-label="More pages">${a(prev, 'prev')}${a(next, 'next')}</nav>`;
}

const THEME_SCRIPT = `(function(){try{var d=document.documentElement,t=localStorage.getItem('noor-docs-theme')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');if(t==='light')d.setAttribute('data-theme','light');var o=localStorage.getItem('noor-docs-os')||(/Win/i.test(navigator.userAgent)?'win':'mac');d.setAttribute('data-os',o)}catch(e){}})();`;
const THEME_HASH = crypto.createHash('sha256').update(THEME_SCRIPT).digest('base64');

function layout(page, assets) {
  const canonical = site.origin + url(page.path);
  const usesOs = /class="os-(mac|win)"/.test(page.html);
  const osSwitch = usesOs ? `<div class="os-switch" role="group" aria-label="Show steps for"><button type="button" data-os="mac">Mac</button><button type="button" data-os="win">Windows</button></div>` : '';
  const title = page.path === '' ? `${site.name}: make stories with Noor` : `${page.title} | ${site.name}`;
  const desc = page.description || site.description;
  const head = page.layout === 'home' ? '' : `<p class="crumb">${esc(page.section)}</p>
<div class="h1row"><h1>${esc(page.title)}</h1>${page.badge ? `<span class="badge-soon">${icon('clock')}${esc(page.badge)}</span>` : ''}${osSwitch}</div>
${page.description ? `<p class="lead">${esc(page.description)}</p>` : ''}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta name="color-scheme" content="dark light">
<link rel="icon" href="${B}/favicon.svg" type="image/svg+xml">
<link rel="preload" href="${B}/assets/fonts/ibm-plex-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${B}/assets/fonts/ibm-plex-sans-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin>
<script>${THEME_SCRIPT}</script>
<link rel="stylesheet" href="${B}/assets/${assets.css}">
<script src="${B}/assets/${assets.js}" defer></script>
</head>
<body class="${page.layout === 'home' ? 'is-home' : 'is-doc'}">
<a class="skip" href="#content">Skip to content</a>
<header class="top">
  <button class="ib menu-btn" type="button" aria-label="Open the navigation" aria-controls="side" aria-expanded="false">${icon('menu')}</button>
  <a class="brand" href="${B}/" aria-label="${esc(site.name)} home">${LOGO}<span class="brand-n">${esc(site.product)}</span><span class="brand-d">Docs</span></a>
  <button class="search-btn" type="button" data-open-search aria-label="Search the docs">${icon('search')}<span class="search-ph">Search the docs</span>${kbd('Mod+K')}</button>
  <nav class="top-links" aria-label="Sections">${topLinks.map(([p, t]) => {
    const sec = pagesByPath.get(p)?.section;
    return `<a href="${url(p)}"${sec === page.section && page.path !== '' ? ' class="on"' : ''}>${esc(t)}</a>`;
  }).join('')}</nav>
  <button class="ib theme-btn" type="button" aria-label="Switch between light and dark">${icon('sun', 'when-dark')}${icon('moon', 'when-light')}</button>
</header>
<div class="shell">
  <aside class="side" id="side" aria-label="Docs navigation"><nav>${sidebar(page)}</nav></aside>
  <div class="scrim-nav" hidden></div>
  <main id="content" class="main${page.layout === 'home' ? ' main--home' : ''}">
    <article class="doc">
${head}
${page.html}
${page.layout === 'home' ? '' : pager(page)}
    </article>
    ${page.layout === 'home' ? '' : toc(page)}
  </main>
</div>
<footer class="foot"><div class="foot-in"><span class="brand-s">${LOGO}${esc(site.product)}</span><span>Noor is a desktop app for macOS and Windows. These docs describe the current release; features marked Coming soon are on the way.</span></div></footer>
<div class="search" id="search" role="dialog" aria-modal="true" aria-label="Search the docs" hidden>
  <div class="search-box">
    <div class="search-in">${icon('search')}<input type="search" placeholder="Search the docs" autocomplete="off" spellcheck="false" aria-label="Search the docs" aria-controls="search-results"></div>
    <div class="search-res" id="search-results" role="listbox"></div>
    <div class="search-foot"><span>${kbd('Up')}${kbd('Down')} to move</span><span>${kbd('Enter')} to open</span><span>${kbd('Esc')} to close</span></div>
  </div>
</div>
<div class="lightbox" hidden><img alt=""></div>
</body>
</html>
`;
}

// ------------------------------------------------------------------ build

let pagesByPath, order;

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name === 'manifest.json') continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    e.isDirectory() ? copyDir(a, b) : fs.copyFileSync(a, b);
  }
}

function build() {
  loadManifest();
  const t0 = Date.now();
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(path.join(DIST, 'assets/fonts'), { recursive: true });

  // Fonts: IBM Plex Sans and Mono from Fontsource (SIL Open Font License), Latin subsets only.
  const fonts = [
    ['ibm-plex-sans', 'IBM Plex Sans', [[400, 'normal'], [400, 'italic'], [500, 'normal'], [600, 'normal']]],
    ['ibm-plex-mono', 'IBM Plex Mono', [[400, 'normal'], [500, 'normal']]],
  ];
  let fontCss = '';
  for (const [pkg, family, faces] of fonts) {
    for (const [w, style] of faces) for (const sub of ['latin', 'latin-ext']) {
      const f = `${pkg}-${sub}-${w}-${style}.woff2`;
      fs.copyFileSync(path.join(ROOT, 'node_modules/@fontsource', pkg, 'files', f), path.join(DIST, 'assets/fonts', f));
      const range = sub === 'latin'
        ? 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
        : 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
      fontCss += `@font-face{font-family:'${family}';font-style:${style};font-weight:${w};font-display:swap;src:url(fonts/${f}) format('woff2');unicode-range:${range}}\n`;
    }
  }
  for (const pkg of ['ibm-plex-sans', 'ibm-plex-mono']) {
    const lic = path.join(ROOT, 'node_modules/@fontsource', pkg, 'LICENSE');
    if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(DIST, 'assets/fonts', `${pkg}-LICENSE.txt`));
  }

  const tokens = fs.readFileSync(path.join(APP, 'src/client/styles/tokens.css'), 'utf8');
  const css = `${fontCss}\n${tokens}\n${fs.readFileSync(path.join(ROOT, 'theme/docs.css'), 'utf8')}`;
  const js = fs.readFileSync(path.join(ROOT, 'theme/docs.js'), 'utf8');
  const assets = { css: `docs.${hash(css)}.css`, js: `docs.${hash(js)}.js` };
  fs.writeFileSync(path.join(DIST, 'assets', assets.css), css);
  fs.writeFileSync(path.join(DIST, 'assets', assets.js), js);

  copyDir(path.join(ROOT, 'public'), DIST);
  fs.writeFileSync(path.join(DIST, 'favicon.svg'), LOGO.replace('class="logo" ', 'xmlns="http://www.w3.org/2000/svg" '));
  fs.copyFileSync(path.join(APP, 'licenses/lucide.txt'), path.join(DIST, 'assets/LICENSE-lucide.txt'));

  // Render every page first (the sidebar needs each page's badge), then write them.
  const list = collectPages();
  order = list.map(p => p.path);
  pagesByPath = new Map(list.map(p => [p.path, p]));
  const rendered = list.map(renderPage);
  for (const r of rendered) pagesByPath.set(r.path, r);
  const search = [];
  for (const page of rendered) {
    const out = path.join(DIST, page.path, 'index.html');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, layout(page, assets));
    // Search: one entry for the page's opening text, then one per h2 and h3 section.
    const parts = page.html.split(/(?=<h[23] id=")/);
    parts.forEach((part, i) => {
      const hm = /^<h[23] id="([^"]+)">([\s\S]*?)<\/h[23]>/.exec(part);
      const text = strip(hm ? part.slice(hm[0].length) : part).slice(0, 900);
      if (!hm && i > 0) return;
      search.push({ u: url(page.path) + (hm ? `#${hm[1]}` : ''), t: page.title, h: hm ? strip(hm[2]).replace(/^#\s*/, '') : '', s: page.section, x: hm ? text : `${page.description} ${text}`.trim() });
    });
  }
  fs.writeFileSync(path.join(DIST, 'search.json'), JSON.stringify(search));

  // 404, served by Workers static assets for any /docs/ path that has no page.
  const nf = { path: '__404', navTitle: 'Page not found', section: 'Help', title: 'Page not found', description: '', badge: '', layout: 'doc', headings: [],
    html: `<p class="lead">That page isn't in the docs. It may have moved.</p><p><a href="${B}/">Go to the docs home</a>, or press ${kbd('Mod+K')} to search.</p>` };
  order.push('__404'); pagesByPath.set('__404', nf);
  fs.writeFileSync(path.join(DIST, '404.html'), layout(nf, assets).replace('<nav class="pager"', '<nav hidden class="pager"'));
  order.pop(); pagesByPath.delete('__404');

  // Headers: long cache for fingerprinted files, a strict content security policy for every page.
  const csp = [
    "default-src 'self'", `script-src 'self' 'sha256-${THEME_HASH}'`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "font-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'none'", "object-src 'none'",
  ].join('; ');
  fs.writeFileSync(path.join(DIST, '_headers'), `${B}/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
${B}/assets/*
  Cache-Control: public, max-age=31536000, immutable
${B}/img/*
  Cache-Control: public, max-age=86400
`);

  const sitemap = rendered.map(p => `<url><loc>${site.origin}${url(p.path)}</loc></url>`).join('');
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemap}</urlset>\n`);

  const problems = checkLinks();
  console.log(`Built ${rendered.length} pages in ${Date.now() - t0} ms${problems.length ? `, ${problems.length} broken link(s)` : ', all links good'}`);
  for (const p of problems) console.log('  ' + p);
  return problems.length === 0;
}

/** Every /docs/ link and image in every page must point at a file, and every #anchor at an id on that page. */
function checkLinks() {
  const problems = [];
  const ids = new Map();
  const htmlFiles = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.html')) htmlFiles.push(f); } };
  walk(DIST);
  for (const f of htmlFiles) ids.set(f, new Set([...fs.readFileSync(f, 'utf8').matchAll(/\sid="([^"]+)"/g)].map(m => m[1])));
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, 'utf8');
    const rel = path.relative(DIST, f);
    for (const [, attr, ref] of html.matchAll(/\s(href|src)="([^"]+)"/g)) {
      if (/^(https?:|mailto:)/.test(ref)) continue;
      const [p, anchor] = ref.split('#');
      let target = f;
      if (p) {
        if (!p.startsWith(B + '/')) { problems.push(`${rel}: ${attr}="${ref}" does not start with ${B}/`); continue; }
        let file = path.join(DIST, p.slice(B.length + 1));
        if (p.endsWith('/')) file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) { problems.push(`${rel}: ${ref} not found`); continue; }
        target = file;
      }
      if (anchor && target.endsWith('.html') && !ids.get(target)?.has(anchor)) problems.push(`${rel}: #${anchor} not found in ${path.relative(DIST, target)}`);
    }
  }
  return problems;
}

// ------------------------------------------------------------------ local server

function serve() {
  const port = Number(process.env.PORT || 4321);
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain' };
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith(B)) { res.writeHead(302, { location: `${B}/` }); return res.end(); }
    let file = path.join(DIST, decodeURIComponent(u.pathname.slice(B.length)));
    if (!file.startsWith(DIST)) { res.writeHead(400); return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      if (!u.pathname.endsWith('/')) { res.writeHead(307, { location: u.pathname + '/' }); return res.end(); }
      file = path.join(file, 'index.html');
    }
    if (!fs.existsSync(file)) { res.writeHead(404, { 'content-type': types['.html'] }); return res.end(fs.readFileSync(path.join(DIST, '404.html'))); }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`Docs on http://127.0.0.1:${port}${B}/`));
  let timer = null;
  for (const d of ['content', 'theme', 'public']) fs.watch(path.join(ROOT, d), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 150);
  });
}

/**
 * `--serve` runs the server in a child process. The navigation, the icons and this script are loaded once, so when
 * one of them changes, this parent stops the child and starts a fresh one. Only the parent watches these files.
 */
function supervise() {
  const restartOn = [path.join(ROOT, 'site.mjs'), path.join(ROOT, 'build.mjs'), path.join(APP, 'src/client/lib/noor-ds.js'), path.join(APP, 'src/client/components/ui.tsx')];
  let child = null, timer = null;
  const start = () => { child = spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NOOR_DOCS_CHILD: '1' } }); };
  const restart = () => {
    if (child.exitCode !== null || child.signalCode !== null) return start();
    child.once('exit', start);
    child.kill();
  };
  for (const f of restartOn) fs.watch(f, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { console.log(`${path.basename(f)} changed: restarting`); restart(); }, 150);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { child.kill(); process.exit(0); });
  start();
}

const serving = process.argv.includes('--serve');
if (serving && !process.env.NOOR_DOCS_CHILD) supervise();
else {
  const ok = build();
  if (serving) serve();
  else if (!ok) process.exit(1);
}
