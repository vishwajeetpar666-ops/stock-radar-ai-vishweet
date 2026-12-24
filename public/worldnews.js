/* ====================================================================
   WORLD MARKET NEWS (Home / Market / Alerts pages)
   - Every country in the world + crypto, share-market / business news
   - Shows where each news came from (TV channel, newspaper, website)
   - Clicking opens the full article inside the app (news reader)
   - Refreshes automatically; the server warms all countries in the
     background so the page never waits.
   ==================================================================== */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const tm = s => { try { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const W = { sel: 'ALL', items: [], shown: [], seen: new Set(), filled: false };

  const visible = () => ['home', 'board', 'fir'].includes(document.body.dataset.view);

  function fillCountries(list) {
    const sel = $('wnCountry');
    if (!sel || W.filled || !list || !list.length) return;
    W.filled = true;
    sel.innerHTML = ['ALL', ...list].map(c => `<option value="${E(c)}">${c === 'ALL' ? 'Whole world' : E(c)}</option>`).join('');
    sel.value = W.sel;
  }

  function render(j) {
    const meta = $('wnMeta');
    if (meta) meta.textContent = (j.warmed || 0) + '/' + (j.totalCountries || 0) + ' countries · ' + new Date(j.at).toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
    fillCountries(j.countries);
    W.items = j.items || [];
    /* Stable list: an item that was ever shown never comes back, and a
       late-discovered old item cannot jump to the top. Max 2 per country
       so the list shows many countries. */
    const norm = s => String(s || '').toLowerCase()
      .replace(/\s+-\s+[^-]{2,40}$/, '')
      .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
    const key = s => norm(s).split(' ').slice(0, 6).join(' ');
    const ts = x => { const v = new Date(x.pubDate || 0).getTime(); return isNaN(v) ? 0 : v; };
    const oldest = W.shown.length >= 10 ? Math.min(...W.shown.map(ts)) : 0;
    const fresh = [];
    for (const x of W.items) {
      const k = key(x.title);
      if (!k || W.seen.has(k)) continue;
      if (oldest && ts(x) <= oldest) { W.seen.add(k); continue; }
      W.seen.add(k);
      fresh.push(x);
    }
    if (fresh.length) {
      const merged = [...fresh, ...W.shown].sort((a, b) => ts(b) - ts(a));
      const per = new Map();
      const out = [];
      for (const x of merged) {
        const c = x.country || '';
        const n = per.get(c) || 0;
        if (n >= 2) continue;
        per.set(c, n + 1);
        out.push(x);
        if (out.length >= 10) break;
      }
      W.shown = out;
    }
    const feed = $('wnFeed');
    if (!feed) return;
    if (!W.shown.length) {
      feed.innerHTML = '<div class="mut">' + ((W.sel && W.sel !== 'ALL') ? 'No news for ' + E(W.sel) + ' right now.' : 'Loading world news…') + '</div>';
      return;
    }
    if (!fresh.length && feed.dataset.count === String(W.shown.length)) return;
    feed.dataset.count = String(W.shown.length);
    feed.innerHTML = W.shown.map(n => `
      <a class="nrow ${E(n.tag || '')}" href="${E(n.link)}" target="_blank" rel="noopener">
        <div class="nt"><span class="tag ${E(n.tag || '')}">${E(n.country)}</span> ${E(n.title)}</div>
        <div class="nm">${E(n.source || 'News')}${n.pubDate ? ' · ' + E(tm(n.pubDate)) : ''}</div>
      </a>`).join('');
  }

  let loading = false;
  async function load() {
    if (!visible() || document.hidden || loading) return;
    loading = true;
    try {
      const r = await fetch('/api/world-news?country=' + encodeURIComponent(W.sel));
      const j = await r.json();
      render(j);
    } catch (e) { /* offline */ }
    finally { loading = false; }
  }

  function bind() {
    const sel = $('wnCountry');
    if (sel) sel.addEventListener('change', () => {
      W.sel = sel.value;
      W.shown = [];
      W.seen = new Set();
      const f = $('wnFeed'); if (f) f.dataset.count = '';
      load();
    });
    /* News checked once every 15-20 seconds - the server keeps it fresh
       in the background itself. Fetching 41KB every second would flood the server
       was and the page got slow. */
    setInterval(load, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    document.addEventListener('click', e => {
      if (e.target.closest('[data-view]')) setTimeout(load, 300);
    }, true);
  }

  function mount() { bind(); load(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
