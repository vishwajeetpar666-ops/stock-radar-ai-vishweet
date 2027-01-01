/* ====================================================================
   STOCK RADAR — PORTFOLIO BRAIN UI (v1.0)
   Self-contained card mounted after #gpHost in the Trade view.
   Reads /api/autonomous/portfolio (owner-protected). Advisory only.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.PortfolioUI = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var VERSION = '1.0';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function f(v, d) { var x = Number(v); return isFinite(x) ? x.toFixed(d == null ? 2 : d) : '—'; }
  function money(v, cur) {
    var x = n(v);
    var sym = cur === 'USD' ? '$' : '₹';
    var v2 = Math.abs(x).toLocaleString('en-IN', { maximumFractionDigits: 0 });
    return (x < 0 ? '-' : '') + sym + v2;
  }
  function riskColor(lv) {
    lv = String(lv || '').toUpperCase();
    return lv === 'CRITICAL' ? '#ff6b7d' : lv === 'HIGH' ? '#ff9f43' : lv === 'MEDIUM' ? '#f0c14b' : '#0ecb81';
  }
  function scoreColor(sc) { return sc >= 80 ? '#0ecb81' : sc >= 60 ? '#f0c14b' : sc >= 40 ? '#ff9f43' : '#ff6b7d'; }

  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('pbStyle')) return;
    var st = document.createElement('style');
    st.id = 'pbStyle';
    st.textContent =
      '.pb-wrap{margin:14px 0 40px;border:1px solid var(--line,#2a3350);border-radius:14px;background:var(--pnl,#0e1424);color:var(--tx,#e6ebff);padding:14px;font-size:12.5px;line-height:1.5;}' +
      '.pb-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px;}.pb-h b{font-size:15px;letter-spacing:.3px;}' +
      '.pb-sub{color:var(--mut,#8b96b8);font-size:10.5px;width:100%;}' +
      '.pb-badge{font-size:9px;font-weight:900;letter-spacing:.6px;padding:3px 8px;border-radius:999px;border:1px solid #7c6cff;color:#b9aeff;background:rgba(124,108,255,.1);}' +
      '.pb-btn{margin-left:auto;font-size:11px;font-weight:800;padding:7px 12px;border-radius:8px;border:1px solid var(--line,#2a3350);background:var(--pnl2,#161e36);color:var(--tx,#e6ebff);cursor:pointer;}' +
      '.pb-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;}' +
      '.pb-card{border:1px solid var(--line,#2a3350);border-radius:11px;padding:10px 11px;background:rgba(255,255,255,.015);min-width:0;}' +
      '.pb-card h4{margin:0 0 7px;font-size:10.5px;text-transform:uppercase;letter-spacing:.5px;color:var(--mut,#8b96b8);display:flex;align-items:center;gap:7px;flex-wrap:wrap;}' +
      '.pb-score{display:flex;align-items:center;gap:10px;margin-bottom:8px;}' +
      '.pb-score .big{font-size:26px;font-weight:900;line-height:1;}' +
      '.pb-score .lbl{font-size:9px;color:var(--mut,#8b96b8);text-transform:uppercase;letter-spacing:.5px;font-weight:800;}' +
      '.pb-pill{font-size:9px;font-weight:900;padding:2px 8px;border-radius:999px;border:1px solid currentColor;display:inline-block;}' +
      '.pb-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:8px;}' +
      '.pb-kpi{background:var(--pnl2,#161e36);border:1px solid var(--line,#2a3350);border-radius:8px;padding:5px 7px;min-width:0;}' +
      '.pb-kpi small{display:block;font-size:8px;text-transform:uppercase;letter-spacing:.4px;color:var(--mut,#8b96b8);font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.pb-kpi b{font-size:12px;font-weight:900;white-space:nowrap;}' +
      '.pb-bar{height:6px;border-radius:4px;background:rgba(128,140,180,.16);overflow:hidden;margin:3px 0 6px;}' +
      '.pb-bar i{display:block;height:100%;border-radius:4px;background:#7c6cff;}' +
      '.pb-mk{display:flex;justify-content:space-between;font-size:9.5px;color:var(--mut,#8b96b8);text-transform:uppercase;letter-spacing:.4px;font-weight:700;}' +
      '.pb-warn{font-size:10px;padding:4px 0;border-bottom:1px solid rgba(128,140,180,.12);color:var(--mut,#8b96b8);}' +
      '.pb-warn.warn{color:#f0c14b;}.pb-warn.risk{color:#ff6b7d;}.pb-warn.ok{color:#0ecb81;}' +
      '.pb-chips{display:flex;flex-wrap:wrap;gap:5px;}' +
      '.pb-chip{font-size:9.5px;font-weight:700;padding:3px 8px;border-radius:999px;border:1px solid var(--line,#2a3350);color:var(--mut,#8b96b8);}' +
      '.pb-chip b{color:var(--tx,#e6ebff);font-weight:800;}' +
      '.pb-pair{display:flex;justify-content:space-between;font-size:10px;padding:3px 0;border-bottom:1px solid rgba(128,140,180,.12);}' +
      '.pb-g{color:#0ecb81;font-weight:800;}.pb-r{color:#ff6b7d;font-weight:800;}.pb-y{color:#f0c14b;font-weight:800;}' +
      '.pb-msg{font-size:11px;min-height:16px;margin:6px 0;color:#f0c14b;}' +
      '.pb-note{font-size:9.5px;color:var(--mut,#8b96b8);line-height:1.55;margin-top:10px;border-top:1px solid var(--line,#2a3350);padding-top:8px;}' +
      '@media(max-width:900px){.pb-grid2{grid-template-columns:1fr}}' +
      '@media(max-width:560px){.pb-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}';
    document.head.appendChild(st);
  }

  function marketsHTML(h) {
    var shares = (h && h.marketShares) || {};
    var keys = Object.keys(shares).sort(function (a, b) { return shares[b] - shares[a]; });
    if (!keys.length) return '<div style="font-size:10px;color:#8b96b8;">No market exposure yet.</div>';
    return keys.map(function (mk) {
      var pct = Math.round(shares[mk] * 100);
      return '<div class="pb-mk"><span>' + esc(mk) + '</span><span>' + pct + '%</span></div>' +
        '<div class="pb-bar"><i style="width:' + Math.max(2, Math.min(100, pct)) + '%;"></i></div>';
    }).join('');
  }

  function healthHTML(h, book) {
    if (!h) return '<div class="pb-card"><h4>' + esc(book && book.label || 'Book') + '</h4><div class="pb-warn risk">Portfolio state unavailable right now.</div></div>';
    var cur = book && book.currency === 'USD' ? 'USD' : 'INR';
    var sc = Math.round(n(h.diversificationScore));
    var rc = riskColor(h.riskLevel);
    var thr = h.throttle || {};
    var warns = (h.warnings || []).map(function (w) {
      return '<div class="pb-warn ' + esc(w.level) + '">• ' + esc(w.text) + '</div>';
    }).join('') || '<div class="pb-warn ok">• No portfolio warnings — limits respected.</div>';
    return '<div class="pb-card">' +
      '<h4>' + esc(book && book.label || 'Book') + (book && book.paperOnly ? ' <span class="pb-pill" style="color:#f0c14b;">PAPER</span>' : '') + '</h4>' +
      '<div class="pb-score">' +
        '<div><div class="big" style="color:' + scoreColor(sc) + ';">' + sc + '</div><div class="lbl">Diversification /100</div></div>' +
        '<div><span class="pb-pill" style="color:' + rc + ';">' + esc(h.riskLevel || '—') + ' RISK</span>' +
        '<div class="lbl" style="margin-top:4px;">Throttle: <b style="color:' + (thr.multiplier === 0 ? '#ff6b7d' : thr.multiplier < 1 ? '#f0c14b' : '#0ecb81') + ';">' + esc(thr.label || 'NORMAL') + '</b>' + (thr.multiplier != null ? ' (×' + thr.multiplier + ')' : '') + '</div></div>' +
      '</div>' +
      '<div class="pb-kpis">' +
        '<div class="pb-kpi"><small>Equity</small><b>' + money(h.equity, cur) + '</b></div>' +
        '<div class="pb-kpi"><small>Exposure</small><b>' + f(h.exposurePct, 1) + '%</b></div>' +
        '<div class="pb-kpi"><small>Open risk heat</small><b>' + f(h.heatPct, 2) + '% / ' + f(h.heatCapPct, 1) + '%</b></div>' +
        '<div class="pb-kpi"><small>Drawdown</small><b class="' + (h.drawdownPct >= 5 ? 'pb-r' : h.drawdownPct >= 3 ? 'pb-y' : '') + '">' + f(h.drawdownPct, 2) + '%</b></div>' +
        '<div class="pb-kpi"><small>Positions</small><b>' + n(h.positions) + '</b></div>' +
        '<div class="pb-kpi"><small>Effective N</small><b>' + f(h.concentration && h.concentration.effectiveN, 2) + '</b></div>' +
        '<div class="pb-kpi"><small>Top weight</small><b>' + f((h.concentration && h.concentration.top || 0) * 100, 0) + '%</b></div>' +
        '<div class="pb-kpi"><small>Open risk</small><b>' + money(h.openRisk, cur) + '</b></div>' +
      '</div>' +
      '<div style="font-size:9px;text-transform:uppercase;letter-spacing:.5px;color:#8b96b8;font-weight:800;margin-bottom:2px;">Market exposure share</div>' +
      marketsHTML(h) +
      '<div style="margin-top:6px;">' + warns + '</div>' +
    '</div>';
  }

  function learningHTML(l) {
    if (!l) return '<div class="pb-card"><h4>🧪 Self-learning loop</h4><div style="font-size:10.5px;color:#8b96b8;">No closed trades recorded yet — the engine stays conservative until it has evidence.</div></div>';
    var adj = l.adjustments || {};
    var mk = l.byMarket || {};
    var chips = Object.keys(mk).map(function (k) {
      var g = mk[k];
      return '<span class="pb-chip"><b>' + esc(k) + '</b> · ' + (g.n || 0) + ' trades · ' + (g.winRate != null ? g.winRate + '% win' : '—') + ' · ' + (g.avgPct != null ? (g.avgPct > 0 ? '+' : '') + g.avgPct + '%' : '—') + '</span>';
    }).join('');
    var mistakes = (l.mistakes || []).map(function (m) {
      return '<div class="pb-warn ' + (m.severity === 'risk' ? 'risk' : m.severity === 'ok' ? 'ok' : 'warn') + '">• ' + esc(m.text) + '</div>';
    }).join('');
    return '<div class="pb-card">' +
      '<h4>🧪 Self-learning loop <span style="..."></span></h4>' +
      '<div class="pb-kpis" style="grid-template-columns:repeat(5,minmax(0,1fr));">' +
        '<div class="pb-kpi"><small>Trades learned</small><b>' + n(l.n) + '</b></div>' +
        '<div class="pb-kpi"><small>Win rate</small><b>' + f(l.winRate, 1) + '%</b></div>' +
        '<div class="pb-kpi"><small>Expectancy</small><b class="' + (l.expectancyPct > 0 ? 'pb-g' : l.expectancyPct < 0 ? 'pb-r' : '') + '">' + (l.expectancyPct > 0 ? '+' : '') + f(l.expectancyPct, 2) + '%</b></div>' +
        '<div class="pb-kpi"><small>Profit factor</small><b>' + f(l.profitFactor, 2) + '</b></div>' +
        '<div class="pb-kpi"><small>Eff. min conf</small><b>' + (adj.effectiveMinConfidence != null ? adj.effectiveMinConfidence : '—') + '</b></div>' +
      '</div>' +
      '<div style="font-size:10px;color:#8b96b8;margin-bottom:6px;">Only ever makes the engine more cautious: size factor <b>×' + (adj.sizeFactor != null ? adj.sizeFactor : 1) + '</b> · confidence shift <b>' + (adj.minConfAdjust != null ? (adj.minConfAdjust >= 0 ? '+' : '') + adj.minConfAdjust : 0) + '</b> · cooldown extra <b>' + (adj.cooldownExtraMin != null ? adj.cooldownExtraMin : 0) + 'm</b></div>' +
      (chips ? '<div class="pb-chips" style="margin-bottom:6px;">' + chips + '</div>' : '') +
      (mistakes || '<div class="pb-warn ok">• No patterns flagged yet.</div>') +
    '</div>';
  }

  function corrHTML(c, limits) {
    c = c || {};
    var cls = c.clusters || [], pairs = c.pairs || [];
    var clHtml = cls.length ? cls.map(function (g) {
      return '<span class="pb-chip"><b>' + g.map(esc).join(' · ') + '</b></span>';
    }).join('') : '<span style="font-size:10px;color:#8b96b8;">No high-correlation clusters in the global universe right now.</span>';
    var pairHtml = pairs.length ? pairs.map(function (p) {
      var col = p.corr >= 0.75 ? '#ff6b7d' : p.corr >= 0.5 ? '#f0c14b' : p.corr <= -0.6 ? '#0ecb81' : '#8b96b8';
      return '<div class="pb-pair"><span>' + esc(p.a) + ' ↔ ' + esc(p.b) + '</span><b style="color:' + col + ';">' + (p.corr > 0 ? '+' : '') + f(p.corr, 2) + '</b></div>';
    }).join('') : '<div style="font-size:10px;color:#8b96b8;">Correlation data not available yet.</div>';
    return '<div class="pb-grid2">' +
      '<div class="pb-card"><h4>🔗 Correlation clusters <span style="font-weight:600;text-transform:none;letter-spacing:0;font-size:9px;color:#8b96b8;">daily log-returns · ' + n(c.windowBars || 120) + ' bars · cluster ≥ ' + f(c.threshold != null ? c.threshold : (limits && limits.corrThreshold) || 0.65, 2) + '</span></h4>' +
        '<div class="pb-chips" style="margin-bottom:7px;">' + clHtml + '</div>' +
        '<div style="font-size:9.5px;color:#8b96b8;line-height:1.5;">Positions correlated ≥ 0.80 with an open same-side position are blocked by Portfolio Brain; 0.60–0.80 trims risk. Correlation is measured, not causal, and can shift.</div></div>' +
      '<div class="pb-card"><h4>📊 Strongest pairs <span style="font-weight:600;text-transform:none;letter-spacing:0;font-size:9px;color:#8b96b8;">|corr| ranking</span></h4>' + pairHtml + '</div>' +
    '</div>';
  }

  function cardHTML(d) {
    if (!d || !d.ok) return '<div class="pb-wrap"><div class="pb-h"><b>🧠 Portfolio Brain</b></div><div class="pb-msg">Portfolio intelligence unavailable.</div></div>';
    var b = d.books || {};
    var lim = d.limits || {};
    return '<div class="pb-h"><b>🧠 Portfolio Brain</b>' +
        '<span class="pb-badge">CAPITAL-FIRST · ADVISORY</span>' +
        '<span style="font-size:9.5px;color:#8b96b8;">limits: heat ≤ ' + f(lim.heatCapPct, 1) + '% equity · DD halt ' + f(lim.drawdownHaltPct, 1) + '% · corr block ≥ ' + f(lim.corrThreshold, 2) + '</span>' +
        '<button class="pb-btn" data-pb-act="refresh">↻ Refresh</button>' +
      '</div>' +
      '<div class="pb-sub">Cross-book exposure, risk heat, concentration, drawdown throttle and correlation clusters. New-entry risk multipliers can only go down (≤ 1) — never up.</div>' +
      '<div class="pb-msg" id="pbMsg"></div>' +
      '<div class="pb-grid2">' + healthHTML(b.inr && b.inr.health, b.inr) + healthHTML(b.usd && b.usd.health, b.usd) + '</div>' +
      corrHTML(d.correlations, lim) +
      '<div style="margin-top:10px;">' + learningHTML(d.learning) + '</div>' +
      '<div class="pb-note">' + esc(d.note || '') + '</div>';
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var host = null, timer = null;
    function api() { try { return (typeof API_BASE !== 'undefined' && API_BASE) || ''; } catch (e) { return ''; } }
    function mount() {
      if (host) return true;
      var anchor = document.getElementById('gpHost') || document.getElementById('aeHost');
      if (!anchor) return false;
      injectStyle();
      host = document.createElement('section');
      host.id = 'pbHost';
      host.className = 'pb-host-wrap';
      anchor.parentNode.insertBefore(host, anchor.nextSibling);
      host.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('[data-pb-act]') : null;
        if (b && b.getAttribute('data-pb-act') === 'refresh') load(true);
      });
      return true;
    }
    function setMsg(t, bad) { var el = host && host.querySelector('#pbMsg'); if (el) { el.textContent = t || ''; el.style.color = bad ? '#ff6b7d' : '#f0c14b'; } }
    var loadedAt = 0, busy = false, shownView = '';
    function load(force) {
      if (!host || busy) return;
      if (!document.body || document.body.dataset.view !== 'trade') return;
      if (!force && Date.now() - loadedAt < 30000) return;
      busy = true;
      if (force) setMsg('Refreshing portfolio state…');
      fetch(api() + '/api/autonomous/portfolio', { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          busy = false; loadedAt = Date.now();
          if (res.ok && res.j && res.j.ok) { host.innerHTML = cardHTML(res.j); }
          else { host.innerHTML = '<div class="pb-wrap"><div class="pb-h"><b>🧠 Portfolio Brain</b></div><div class="pb-msg">Owner login required to view the portfolio risk book. Sign in on the Trading tab.</div></div>'; }
        })
        .catch(function () { busy = false; loadedAt = Date.now() - 20000; setMsg('Portfolio refresh failed — will retry.', true); });
    }
    function tick() {
      if (!host) return;
      var v = document.body && document.body.dataset ? document.body.dataset.view : '';
      if (v !== 'trade') { shownView = ''; return; }
      if (shownView !== 'trade') { shownView = 'trade'; load(true); return; }
      load(false);
    }
    function boot() {
      var tries = 0;
      var t = setInterval(function () {
        tries++;
        if (mount()) { clearInterval(t); tick(); timer = setInterval(tick, 1200); if (timer.unref) timer.unref(); }
        else if (tries > 80) clearInterval(t);
      }, 500);
      if (t.unref) t.unref();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }

  return { VERSION: VERSION, cardHTML: cardHTML, healthHTML: healthHTML };
});
