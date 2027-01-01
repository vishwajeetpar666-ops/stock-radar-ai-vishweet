/* ====================================================================
   STOCK RADAR — GLOBAL MARKETS PAPER SLEEVE UI (v1.0)
   Self-contained card mounted after #aeHost in the Trade view.
   Talks only to /api/autonomous/global* (owner-protected). PAPER only.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.GlobalPaperUI = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var VERSION = '1.0';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function n(v, d) { var x = Number(v); return isFinite(x) ? x : 0; }
  function f(v, d) { var x = Number(v); return isFinite(x) ? x.toFixed(d == null ? 2 : d) : '—'; }
  function money(v) { var x = n(v); return (x < 0 ? '-$' : '$') + Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
  function rCls(r) { return n(r) > 0 ? 'gp-g' : n(r) < 0 ? 'gp-r' : ''; }

  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('gpStyle')) return;
    var st = document.createElement('style');
    st.id = 'gpStyle';
    st.textContent =
      '.gp-wrap{margin:14px 0 40px;border:1px solid var(--line,#2a3350);border-radius:14px;background:var(--pnl,#0e1424);color:var(--tx,#e6ebff);padding:14px;font-size:12.5px;line-height:1.5;}' +
      '.gp-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px;}' +
      '.gp-h b{font-size:15px;letter-spacing:.3px;}' +
      '.gp-sub{color:var(--mut,#8b96b8);font-size:10.5px;width:100%;}' +
      '.gp-badge{font-size:9px;font-weight:900;letter-spacing:.6px;padding:3px 8px;border-radius:999px;border:1px solid #b8860b;color:#f0c14b;background:rgba(240,193,75,.1);}' +
      '.gp-badge.on{color:#0ecb81;border-color:rgba(14,203,129,.5);background:rgba(14,203,129,.1);}' +
      '.gp-badge.off{color:#8b96b8;border-color:var(--line,#2a3350);}' +
      '.gp-acts{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;}' +
      '.gp-btn{font-size:11px;font-weight:800;padding:7px 12px;border-radius:8px;border:1px solid var(--line,#2a3350);background:var(--pnl2,#161e36);color:var(--tx,#e6ebff);cursor:pointer;}' +
      '.gp-btn:hover{border-color:#7c6cff;}' +
      '.gp-btn.primary{background:#7c6cff;border-color:#7c6cff;color:#fff;}' +
      '.gp-btn.danger{color:#ff6b7d;border-color:rgba(255,107,125,.5);}' +
      '.gp-msg{font-size:11px;min-height:16px;margin:6px 0;color:#f0c14b;}' +
      '.gp-kpis{display:grid;grid-template-columns:repeat(8,1fr);gap:7px;margin:8px 0 12px;}' +
      '.gp-kpi{background:var(--pnl2,#161e36);border:1px solid var(--line,#2a3350);border-radius:9px;padding:7px 9px;min-width:0;}' +
      '.gp-kpi small{display:block;font-size:8.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--mut,#8b96b8);font-weight:800;}' +
      '.gp-kpi b{font-size:14px;font-weight:900;white-space:nowrap;}' +
      '.gp-grid{display:grid;grid-template-columns:1.2fr 1fr;gap:10px;}' +
      '.gp-card{border:1px solid var(--line,#2a3350);border-radius:10px;padding:9px 10px;background:rgba(255,255,255,.015);min-width:0;}' +
      '.gp-card h4{margin:0 0 7px;font-size:10.5px;text-transform:uppercase;letter-spacing:.5px;color:var(--mut,#8b96b8);}' +
      '.gp-tbl{width:100%;border-collapse:collapse;font-size:10.5px;}' +
      '.gp-tbl th{text-align:left;color:var(--mut,#8b96b8);font-size:8.5px;text-transform:uppercase;letter-spacing:.4px;padding:3px 5px;border-bottom:1px solid var(--line,#2a3350);}' +
      '.gp-tbl td{padding:5px;border-bottom:1px solid rgba(128,140,180,.12);white-space:nowrap;}' +
      '.gp-tbl .gp-scroll{max-height:260px;overflow:auto;}' +
      '.gp-side-LONG{color:#0ecb81;font-weight:900;}.gp-side-SHORT{color:#ff6b7d;font-weight:900;}' +
      '.gp-g{color:#0ecb81;font-weight:800;}.gp-r{color:#ff6b7d;font-weight:800;}' +
      '.gp-chips{display:flex;flex-wrap:wrap;gap:5px;}' +
      '.gp-chip{font-size:9.5px;font-weight:700;padding:3px 8px;border-radius:999px;border:1px solid var(--line,#2a3350);color:var(--mut,#8b96b8);}' +
      '.gp-chip.open{color:#0ecb81;border-color:rgba(14,203,129,.5);background:rgba(14,203,129,.08);}' +
      '.gp-chip b{color:var(--tx,#e6ebff);font-weight:800;}' +
      '.gp-events{list-style:none;margin:0;padding:0;max-height:170px;overflow:auto;}' +
      '.gp-events li{font-size:10.5px;padding:4px 0;border-bottom:1px solid rgba(128,140,180,.12);}' +
      '.gp-events .t{color:var(--mut,#8b96b8);font-size:9px;margin-right:6px;}' +
      '.gp-note{font-size:9.5px;color:var(--mut,#8b96b8);line-height:1.55;margin-top:9px;border-top:1px solid var(--line,#2a3350);padding-top:8px;}' +
      '@media(max-width:1100px){.gp-kpis{grid-template-columns:repeat(4,1fr)}.gp-grid{grid-template-columns:1fr}}' +
      '@media(max-width:640px){.gp-kpis{grid-template-columns:repeat(2,1fr)}}';
    document.head.appendChild(st);
  }

  function kpi(label, value, cls) {
    return '<div class="gp-kpi"><small>' + label + '</small><b class="' + (cls || '') + '">' + value + '</b></div>';
  }

  function spark(curve, startEq) {
    var pts = (Array.isArray(curve) ? curve : []).map(function (p) { return n(p && p.equity); }).filter(function (v) { return v > 0; });
    if (pts.length < 2) return '';
    var w = 560, h = 58, pad = 4;
    var mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts);
    if (mx - mn < 1e-6) { mx += 1; mn -= 1; }
    var poly = pts.map(function (v, i) {
      var x = pad + (w - pad * 2) * (i / (pts.length - 1));
      var y = h - pad - (h - pad * 2) * ((v - mn) / (mx - mn));
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var up = pts[pts.length - 1] >= (startEq || pts[0]);
    var col = up ? '#0ecb81' : '#ff6b7d';
    return '<div class="gp-card" style="margin-bottom:10px;"><h4>Paper equity curve · ' + pts.length + ' points</h4>' +
      '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" style="width:100%;height:58px;display:block;">' +
      '<polyline points="' + poly + '" fill="none" stroke="' + col + '" stroke-width="2" stroke-linejoin="round"/></svg>' +
      '<div style="display:flex;justify-content:space-between;font-size:9px;color:#8b96b8;"><span>low ' + money(mn) + '</span><span>high ' + money(mx) + '</span></div></div>';
  }

  function cardHTML(d) {
    if (!d || !d.ok) return '<div class="gp-wrap"><div class="gp-h"><b>🌍 Global Markets Paper Sleeve</b></div><div class="gp-msg">Global paper engine unavailable.</div></div>';
    var m = d.metrics || {}, pos = d.positions || [], closed = d.closed || [], ev = d.events || [], uni = d.universe || [];
    var curve = Array.isArray(d.equityCurve) ? d.equityCurve : [];
    var openIds = {}; pos.forEach(function (p) { openIds[p.id] = p.side; });
    var kpis =
      kpi('Paper Equity', money(m.equityUsd)) +
      kpi('Total P&L', money(m.totalPnlUsd), rCls(m.totalPnlUsd)) +
      kpi('Return', f(m.totalReturnPct, 2) + '%', rCls(m.totalReturnPct)) +
      kpi('Total R', (m.totalR > 0 ? '+' : '') + f(m.totalR, 1) + 'R', rCls(m.totalR)) +
      kpi('Win Rate', f(m.winRate, 0) + '%') +
      kpi('Profit Factor', f(m.profitFactor, 2)) +
      kpi('Max DD', money(m.maxDrawdownUsd), 'gp-r') +
      kpi('Open Risk', money(m.openRiskUsd));

    var posRows = pos.length ? pos.map(function (p) {
      return '<tr><td><b>' + esc(p.label || p.id) + '</b><br><small style="color:#8b96b8">' + esc(p.market) + '</small></td>' +
        '<td class="gp-side-' + p.side + '">' + p.side + '</td>' +
        '<td>' + f(p.qty, p.decimals != null ? 4 : 2) + '</td>' +
        '<td>' + f(p.entry, 4) + '</td><td>' + f(p.stop, 4) + '</td><td>' + f(p.target, 4) + '</td>' +
        '<td>' + f(p.last, 4) + '</td><td>' + (p.barsHeld || 0) + 'b</td></tr>';
    }).join('') : '<tr><td colspan="8" style="color:#8b96b8;padding:10px 4px;">Flat — no open paper positions. Start the sleeve and it will trade real daily trends within risk limits.</td></tr>';

    var closedRows = closed.length ? closed.map(function (t) {
      return '<tr><td><b>' + esc(t.label || t.id) + '</b></td><td class="gp-side-' + t.side + '">' + t.side + '</td>' +
        '<td>' + f(t.entry, 4) + ' → ' + f(t.exit, 4) + '</td>' +
        '<td class="' + rCls(t.r) + '">' + (t.r > 0 ? '+' : '') + f(t.r, 2) + 'R</td>' +
        '<td class="' + rCls(t.pnlUsd) + '">' + money(t.pnlUsd) + '</td><td>' + esc(t.reason) + '</td></tr>';
    }).join('') : '<tr><td colspan="6" style="color:#8b96b8;padding:8px 4px;">No closed paper trades yet.</td></tr>';

    var chips = ['forex', 'commodities', 'indices'].map(function (mk) {
      var items = uni.filter(function (u) { return u.market === mk; }).map(function (u) {
        var side = openIds[u.id];
        return '<span class="gp-chip' + (side ? ' open' : '') + '">' + (side ? '<b>' + side + ' · </b>' : '') + esc(u.label.split(' (')[0]) + '</span>';
      }).join('');
      return '<div style="margin-bottom:6px;"><div style="font-size:9px;text-transform:uppercase;letter-spacing:.5px;color:#8b96b8;margin-bottom:3px;">' + mk + '</div><div class="gp-chips">' + items + '</div></div>';
    }).join('');

    var events = ev.length ? '<ul class="gp-events">' + ev.map(function (e) {
      return '<li><span class="t">' + new Date(e.t).toLocaleTimeString('en-IN', { hour12: false }) + '</span>' + esc(e.msg) + '</li>';
    }).join('') + '</ul>' : '<div style="color:#8b96b8;font-size:10.5px;">No events yet.</div>';

    return '<div class="gp-h">' +
        '<b>🌍 Global Markets Paper Sleeve</b>' +
        '<span class="gp-badge">PAPER · NO REAL ORDERS</span>' +
        '<span class="gp-badge ' + (d.enabled ? 'on' : 'off') + '">' + (d.enabled ? '● SIM RUNNING' : '○ PAUSED') + '</span>' +
        '<span class="gp-acts">' +
          '<button class="gp-btn primary" data-gp-act="toggle" data-on="' + (d.enabled ? '0' : '1') + '">' + (d.enabled ? '⏸ Pause' : '▶ Start paper sleeve') + '</button>' +
          '<button class="gp-btn" data-gp-act="run">↻ Run now</button>' +
          '<button class="gp-btn danger" data-gp-act="reset">Reset</button>' +
        '</span>' +
      '</div>' +
      '<div class="gp-sub">Forex · Commodities · Indices — real Yahoo daily prices, same capital-first risk math, simulated fills only. This is research, not a broker connection.</div>' +
      '<div class="gp-msg" id="gpMsg"></div>' +
      '<div class="gp-kpis">' + kpis + '</div>' +
      spark(curve, m.equityUsd - (m.totalPnlUsd || 0)) +
      '<div class="gp-grid">' +
        '<div class="gp-card"><h4>Open paper positions</h4><div class="gp-scroll"><table class="gp-tbl"><tr><th>Instrument</th><th>Side</th><th>Qty</th><th>Entry</th><th>Stop</th><th>Target</th><th>Last</th><th>Age</th></tr>' + posRows + '</table></div></div>' +
        '<div class="gp-card"><h4>Recent closed trades</h4><div class="gp-scroll"><table class="gp-tbl"><tr><th>Instrument</th><th>Side</th><th>Entry→Exit</th><th>R</th><th>P&amp;L</th><th>Exit</th></tr>' + closedRows + '</table></div></div>' +
      '</div>' +
      '<div class="gp-grid" style="margin-top:10px;">' +
        '<div class="gp-card"><h4>Universe</h4>' + chips + '</div>' +
        '<div class="gp-card"><h4>AI paper activity</h4>' + events + '</div>' +
      '</div>' +
      '<div class="gp-note">Static approximate FX factors are used only to normalise paper P&amp;L to USD. Daily-bar simulation has coarse exits and no intraday slippage beyond a fixed cost — treat results as strategy research, never as a profit guarantee. Real Forex/Commodity/Index trading needs a regulated broker adapter and your explicit consent.</div>';
  }

  /* browser controller */
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var host = null, timer = null, busy = false;
    function api() { try { return (typeof API_BASE !== 'undefined' && API_BASE) || ''; } catch (e) { return ''; } }
    function mount() {
      if (host) return true;
      var ae = document.getElementById('aeHost');
      if (!ae) return false;
      injectStyle();
      host = document.createElement('section');
      host.id = 'gpHost';
      host.className = 'gp-host-wrap';
      ae.parentNode.insertBefore(host, ae.nextSibling);
      host.addEventListener('click', onClick);
      return true;
    }
    function setMsg(t, bad) { var el = host && host.querySelector('#gpMsg'); if (el) { el.textContent = t || ''; el.style.color = bad ? '#ff6b7d' : '#f0c14b'; } }
    function load() {
      if (!host) return;
      if (!document.body || document.body.dataset.view !== 'trade') return;
      fetch(api() + '/api/autonomous/global', { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (res.ok && res.j && res.j.ok) { host.innerHTML = cardHTML(res.j); }
          else { host.innerHTML = '<div class="gp-wrap"><div class="gp-h"><b>🌍 Global Markets Paper Sleeve</b></div><div class="gp-msg">Owner login required to view/control the paper sleeve. Sign in on the Trading tab.</div></div>'; }
        })
        .catch(function () { /* transient */ });
    }
    function post(url, body, okMsg) {
      if (busy) return; busy = true; setMsg('Working…');
      fetch(api() + url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          busy = false;
          if (!res.ok) { setMsg((res.j && res.j.error) || 'Request failed', true); return; }
          if (res.j && res.j.ok !== false && res.j.metrics) { host.innerHTML = cardHTML(res.j); setMsg(okMsg || 'Updated'); setTimeout(function () { setMsg(''); }, 2500); }
          else load();
        })
        .catch(function (e) { busy = false; setMsg('Network error: ' + e.message, true); });
    }
    function onClick(e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-gp-act]') : null;
      if (!b || !host.contains(b)) return;
      var act = b.getAttribute('data-gp-act');
      if (act === 'toggle') post('/api/autonomous/global/toggle', { enabled: b.getAttribute('data-on') === '1' }, 'Paper sleeve ' + (b.getAttribute('data-on') === '1' ? 'started' : 'paused'));
      else if (act === 'run') post('/api/autonomous/global/run', {}, 'Fresh paper evaluation complete');
      else if (act === 'reset') { if (typeof confirm === 'function' && !confirm('Reset all global paper positions and history?')) return; post('/api/autonomous/global/reset', {}, 'Paper sleeve reset'); }
    }
    function boot() {
      var tries = 0;
      var t = setInterval(function () {
        tries++;
        if (mount()) { clearInterval(t); load(); timer = setInterval(load, 20000); if (timer.unref) timer.unref(); }
        else if (tries > 80) clearInterval(t);
      }, 600);
      if (t.unref) t.unref();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }

  return { VERSION: VERSION, cardHTML: cardHTML };
});
