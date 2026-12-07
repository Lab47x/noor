// Noor Docs: search, theme, Mac or Windows steps, the mobile sidebar, "On this page" and enlarging screenshots.
(function () {
  'use strict';
  var root = document.documentElement;
  var base = '/docs';
  function $(s, el) { return (el || document).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }

  // ---- theme
  $$('.theme-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      var light = root.getAttribute('data-theme') !== 'light';
      if (light) root.setAttribute('data-theme', 'light'); else root.removeAttribute('data-theme');
      store('noor-docs-theme', light ? 'light' : 'dark');
    });
  });

  // ---- Mac or Windows
  $$('.os-switch button').forEach(function (b) {
    b.addEventListener('click', function () {
      var os = b.getAttribute('data-os');
      root.setAttribute('data-os', os);
      store('noor-docs-os', os);
    });
  });

  // ---- mobile sidebar
  var side = $('#side'), scrim = $('.scrim-nav'), menu = $('.menu-btn');
  function setNav(open) {
    if (!side) return;
    side.classList.toggle('open', open);
    if (scrim) scrim.hidden = !open;
    if (menu) menu.setAttribute('aria-expanded', String(open));
  }
  if (menu) menu.addEventListener('click', function () { setNav(!side.classList.contains('open')); });
  if (scrim) scrim.addEventListener('click', function () { setNav(false); });
  var cur = $('.side a.cur');
  if (cur && side && cur.offsetTop > side.clientHeight - 80) side.scrollTop = cur.offsetTop - side.clientHeight / 3;

  // ---- on this page: mark the section being read
  var tocLinks = $$('.toc a');
  if (tocLinks.length && 'IntersectionObserver' in window) {
    var heads = tocLinks.map(function (a) { return document.getElementById(decodeURIComponent(a.hash.slice(1))); }).filter(Boolean);
    var visible = new Set();
    var mark = function () {
      var first = heads.find(function (h) { return visible.has(h); });
      if (!first) {
        // Between headings: the last one above the fold.
        first = heads.filter(function (h) { return h.getBoundingClientRect().top < 120; }).pop() || heads[0];
      }
      tocLinks.forEach(function (a) { a.classList.toggle('on', a.hash === '#' + first.id); });
    };
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) visible.add(e.target); else visible.delete(e.target); });
      mark();
    }, { rootMargin: '-64px 0px -55% 0px' });
    heads.forEach(function (h) { io.observe(h); });
  }

  // ---- screenshots: click to enlarge
  var lb = $('.lightbox');
  $$('.shot .zoom').forEach(function (b) {
    b.addEventListener('click', function () {
      var img = $('img', b);
      $('img', lb).src = img.currentSrc || img.src;
      $('img', lb).alt = img.alt;
      lb.hidden = false;
    });
  });
  if (lb) lb.addEventListener('click', function () { lb.hidden = true; });

  // ---- search
  var box = $('#search'), input = box && $('input', box), res = box && $('.search-res', box);
  var index = null, items = [], sel = 0, lastFocus = null;

  function load() {
    if (index) return Promise.resolve(index);
    return fetch(base + '/search.json').then(function (r) { return r.json(); }).then(function (d) {
      index = d.map(function (e) { e.lt = e.t.toLowerCase(); e.lh = e.h.toLowerCase(); e.lx = e.x.toLowerCase(); return e; });
      return index;
    });
  }
  // While search is open, the page behind it is inert, so Tab and Shift+Tab stay inside the dialog.
  function setInert(on) {
    Array.prototype.forEach.call(document.body.children, function (el) {
      if (el.contains(box)) return;
      if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
  }
  function open() {
    if (!box) return;
    lastFocus = document.activeElement;
    box.hidden = false;
    setInert(true);
    input.value = '';
    render('');
    input.focus();
    load().then(function () { render(input.value); });
  }
  function close() {
    box.hidden = true;
    setInert(false);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function escHtml(s) { return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function highlight(text, terms) {
    var out = escHtml(text);
    terms.forEach(function (t) {
      if (t.length < 2) return;
      out = out.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>');
    });
    return out;
  }
  function excerpt(text, terms) {
    var lower = text.toLowerCase(), at = -1;
    for (var i = 0; i < terms.length && at < 0; i++) at = lower.indexOf(terms[i]);
    if (at < 0) return text.slice(0, 150);
    var start = Math.max(0, at - 50);
    if (start > 0) { var sp = text.indexOf(' ', start); if (sp > 0 && sp < at) start = sp + 1; }
    return (start > 0 ? '…' : '') + text.slice(start, start + 170) + (start + 170 < text.length ? '…' : '');
  }
  function search(q) {
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !index) return [];
    var scored = [];
    index.forEach(function (e) {
      var score = 0, all = true;
      terms.forEach(function (t) {
        var hit = 0;
        if (e.lt.indexOf(t) >= 0) hit += e.h ? 4 : 12;
        if (e.lh.indexOf(t) >= 0) hit += 9;
        if (e.lx.indexOf(t) >= 0) hit += 2 + Math.min(3, e.lx.split(t).length - 2);
        if (!hit) all = false;
        score += hit;
      });
      if (all && score) {
        if (e.lt.indexOf(q.toLowerCase()) === 0) score += 10;
        if (e.lh.indexOf(q.toLowerCase()) >= 0) score += 6;
        scored.push({ e: e, s: score });
      }
    });
    scored.sort(function (a, b) { return b.s - a.s; });
    return scored.slice(0, 12).map(function (x) { return x.e; });
  }
  function render(q) {
    if (!res) return;
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!q.trim()) {
      res.innerHTML = '<div class="search-g">Popular</div>' + [
        ['/get-started/quickstart/', 'Quickstart: your first story'], ['/projects/coordinator/', 'Work with the coordinator'],
        ['/projects/threads/', 'Threads'], ['/sound/recitation/', 'Recitation recordings'], ['/accounts/overview/', 'Connect a model'],
      ].map(function (p, i) { return '<a class="search-it" role="option" href="' + base + p[0] + '" aria-selected="' + (i === 0) + '"><span class="st">' + p[1] + '</span></a>'; }).join('');
    } else {
      var found = search(q);
      if (!index) res.innerHTML = '<div class="search-empty">Loading…</div>';
      else if (!found.length) res.innerHTML = '<div class="search-empty">No results for “' + escHtml(q) + '”. Try another word.</div>';
      else res.innerHTML = found.map(function (e, i) {
        return '<a class="search-it" role="option" href="' + e.u + '" aria-selected="' + (i === 0) + '"><span class="st">' + highlight(e.t, terms) + (e.h ? ' <span>› ' + highlight(e.h, terms) + '</span>' : '') + '</span>' +
          '<span class="sx">' + highlight(excerpt(e.x, terms), terms) + '</span></a>';
      }).join('');
    }
    items = $$('.search-it', res);
    sel = 0;
  }
  function move(d) {
    if (!items.length) return;
    items[sel].setAttribute('aria-selected', 'false');
    sel = (sel + d + items.length) % items.length;
    items[sel].setAttribute('aria-selected', 'true');
    items[sel].scrollIntoView({ block: 'nearest' });
  }
  if (box) {
    input.addEventListener('input', function () { render(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) { close(); location.href = items[sel].href; } }
    });
    box.addEventListener('mousedown', function (e) { if (e.target === box) close(); });
    box.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.search-it')) close(); });
  }
  $$('[data-open-search]').forEach(function (b) { b.addEventListener('click', open); });
  document.addEventListener('keydown', function (e) {
    var typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); box.hidden ? open() : close(); }
    else if (e.key === '/' && !typing && box.hidden) { e.preventDefault(); open(); }
    else if (e.key === 'Escape') {
      if (!box.hidden) close();
      else if (lb && !lb.hidden) lb.hidden = true;
      else if (side && side.classList.contains('open')) setNav(false);
    }
  });
})();
