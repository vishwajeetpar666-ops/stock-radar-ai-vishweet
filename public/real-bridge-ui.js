/* ====================================================================
   STOCK RADAR — REAL TRADING BRIDGE UI (v1.0)
   Self-contained card mounted after the Portfolio Brain card in the Trade
   view. Shows:
     - Go-live readiness checklist for Stocks (Kite/Upstox) and Crypto spot
     - Live broker sync (funds, positions, orders, engine-vs-broker reconcile)
     - Real-order audit ledger (order IDs, fills, reasons)
   Read-only: this card never places or cancels orders. All endpoints are
   owner-protected + Auto-Safe gated on the server.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.RealBridgeUI = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var VERSION = '1.0';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function f(v, d) { var x = Number(v); return isFinite(x) ? x.toFixed(d == null ? 2 : d) : '—'; }
  function money(v, cur) {
    var x = n(v); var sym = cur === 'USD' ? '$' : '₹';
    var body = Math.abs(x).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return (x < 0 ? '-' : '') + sym + body;
  }
  function clock(at) {
    var x = n(at); if (!x) return '—';
    try {
      var d = new Date(x + 19800000);
      var hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0'), ss = String(d.getUTCSeconds()).padStart(2, '0');
      return hh + ':' + mm + ':' + ss + ' IST';
    } catch (e) { return '—'; }
  }
  function pill(mode) {
    var m = String(mode || 'paper');
    if (m === 'live') return { cls: 'rb-live', text: 'LIVE' };
    if (m === 'armed') return { cls: 'rb-armed', text: 'ARMED' };
    if (m === 'blocked') return { cls: 'rb-block', text: 'BLOCKED' };
    return { cls: 'rb-paper', text: 'PAPER' };
  }
  function statusCls(st) {
    var s = String(st || '').toUpperCase();
    if (/COMPLETE|FILLED/.test(s)) return 'rb-g';
    if (/REJECT|CANCEL|FAIL|NOT_FILLED|NO_REPLY|ERROR/.test(s)) return 'rb-r';
    if (/PLACED|OPEN/.test(s)) return 'rb-y';
    return '';
  }

  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('rbStyle')) return;
    var st = document.createElement('style');
    st.id = 'rbStyle';
    st.textContent =
      '.rb-wrap{margin:14px 0 40px;border:1px solid var(--line,#2a3350);border-radius:14px;background:var(--pnl,#0e1424);color:var(--tx,#e6ebff);padding:14px;font-size:12.5px;line-height:1.5;}' +
      '.rb-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px;}.rb-h b{font-size:15px;letter-spacing:.3px;}' +
      '.rb-badge{font-size:9px;font-weight:900;letter-spacing:.6px;padding:3px 8px;border-radius:999px;border:1px solid #5ad1c8;color:#8ff0e6;background:rgba(90,209,200,.1);}' +
      '.rb-sub{color:var(--mut,#8b96b8);font-size:10.5px;width:100%;}' +
      '.rb-btn{margin-left:0;font-size:11px;font-weight:800;padding:7px 12px;border-radius:8px;border:1px solid var(--line,#2a3350);background:var(--pnl2,#161e36);color:var(--tx,#e6ebff);cursor:pointer;}' +
      '.rb-btn:first-of-type{margin-left:auto;}.rb-btn[disabled]{opacity:.55;cursor:wait;}' +
      '.rb-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;}' +
      '.rb-card{border:1px solid var(--line,#2a3350);border-radius:11px;padding:10px 11px;background:rgba(255,255,255,.015);min-width:0;}' +
      '.rb-card h4{margin:0 0 7px;font-size:10.5px;text-transform:uppercase;letter-spacing:.5px;color:var(--mut,#8b96b8);display:flex;align-items:center;gap:7px;flex-wrap:wrap;}' +
      '.rb-pill{font-size:9px;font-weight:900;padding:2px 8px;border-radius:999px;border:1px solid currentColor;display:inline-block;}' +
      '.rb-live{color:#0ecb81;}.rb-armed{color:#f0c14b;}.rb-block{color:#ff6b7d;}.rb-paper{color:#8b96b8;}' +
      '.rb-score{font-size:10px;color:var(--mut,#8b96b8);margin-left:auto;font-weight:800;}' +
      '.rb-next{font-size:11px;line-height:1.5;padding:6px 8px;border-radius:8px;background:var(--pnl2,#161e36);border:1px solid var(--line,#2a3350);margin-bottom:7px;}' +
      '.rb-chk{display:flex;gap:7px;align-items:flex-start;padding:3px 0;border-bottom:1px solid rgba(128,140,180,.1);font-size:10.5px;}' +
      '.rb-chk:last-child{border-bottom:none;}' +
      '.rb-chk .mk{flex:0 0 14px;font-weight:900;}' +
      '.rb-chk.ok .mk{color:#0ecb81;}.rb-chk.bad .mk{color:#ff6b7d;}.rb-chk.wait .mk{color:#f0c14b;}' +
      '.rb-chk .lb{display:block;font-weight:700;}.rb-chk .dt{display:block;font-size:9.5px;color:var(--mut,#8b96b8);line-height:1.45;}' +
      '.rb-chips{display:flex;flex-wrap:wrap;gap:5px;margin:5px 0 7px;}' +
      '.rb-chip{font-size:9.5px;font-weight:700;padding:3px 8px;border-radius:999px;border:1px solid var(--line,#2a3350);color:var(--mut,#8b96b8);}' +
      '.rb-chip b{color:var(--tx,#e6ebff);font-weight:800;}' +
      '.rb-warn{font-size:10px;padding:4px 0;border-bottom:1px solid rgba(128,140,180,.12);color:var(--mut,#8b96b8);line-height:1.45;}' +
      '.rb-warn.warn{color:#f0c14b;}.rb-warn.risk{color:#ff6b7d;}.rb-warn.ok{color:#0ecb81;}' +
      '.rb-tbl{width:100%;border-collapse:collapse;font-size:10px;margin-top:3px;}' +
      '.rb-tbl th{text-align:left;font-size:8.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--mut,#8b96b8);padding:3px 5px;border-bottom:1px solid var(--line,#2a3350);white-space:nowrap;}' +
      '.rb-tbl td{padding:4px 5px;border-bottom:1px solid rgba(128,140,180,.1);vertical-align:top;}' +
      '.rb-tbl tr:last-child td{border-bottom:none;}' +
      '.rb-g{color:#0ecb81;font-weight:800;}.rb-r{color:#ff6b7d;font-weight:800;}.rb-y{color:#f0c14b;font-weight:800;}' +
      '.rb-scroll{overflow-x:auto;}' +
      '.rb-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:9.5px;color:var(--mut,#8b96b8);}' +
      '.rb-reason{max-width:280px;color:var(--mut,#8b96b8);font-size:9.5px;line-height:1.4;}' +
      '.rb-msg{font-size:11px;min-height:16px;margin:6px 0;color:#f0c14b;}' +
      '.rb-note{font-size:9.5px;color:var(--mut,#8b96b8);line-height:1.55;margin-top:10px;border-top:1px solid var(--line,#2a3350);padding-top:8px;}' +
      '@media(max-width:900px){.rb-grid2{grid-template-columns:1fr}}';
    document.head.appendChild(st);
  }

  function preflightHTML(pf, label, icon) {
    if (!pf || typeof pf !== 'object') return '<div class="rb-card"><h4>' + esc(label) + '</h4><div class="rb-warn">Readiness unavailable.</div></div>';
    var p = pill(pf.mode);
    var checks = Array.isArray(pf.checks) ? pf.checks : [];
    var rows = checks.map(function (c) {
      var cls = c.ok ? 'ok' : (c.critical ? 'bad' : 'wait');
      var mk = c.ok ? '✓' : (c.critical ? '✗' : '•');
      return '<div class="rb-chk ' + cls + '"><span class="mk">' + mk + '</span><span><span class="lb">' + esc(c.label) + '</span><span class="dt">' + esc(c.detail) + '</span></span></div>';
    }).join('');
    return '<div class="rb-card">' +
      '<h4>' + icon + ' ' + esc(label) + '<span class="rb-pill ' + p.cls + '">' + p.text + '</span>' +
        '<span class="rb-score">' + n(pf.passed) + '/' + n(pf.total) + ' checks</span></h4>' +
      '<div class="rb-next"><b>Next step:</b> ' + esc(pf.nextStep || '') + '</div>' +
      '<div>' + rows + '</div>' +
    '</div>';
  }

  function syncHTML(sync) {
    sync = sync || {};
    if (!sync.connected) {
      return '<div class="rb-card"><h4>⚡ Broker sync &amp; reconciliation <span class="rb-pill rb-paper">NOT CONNECTED</span></h4>' +
        '<div class="rb-empty" style="font-size:10.5px;color:#8b96b8;line-height:1.55;">No stock broker connected yet. Use <b>Trading accounts · secure login connect</b> above: save Kite/Upstox API key + secret (encrypted at rest) and finish the broker\'s own OAuth login. Once connected, this panel shows live funds, broker positions, recent orders and any engine-vs-broker mismatch.</div>' +
        cryptoBlock(sync.crypto) + '</div>';
    }
    var rc = sync.reconcile || { counts: {}, matched: [], mismatch: [], engineOnly: [], brokerOnly: [], ok: true, note: '' };
    var c = rc.counts || {};
    var fund = sync.funds || null;
    var warns = '';
    if (c.mismatch > 0) warns += '<div class="rb-warn risk">• ' + c.mismatch + ' position mismatch(es) between engine book and broker net book — review before relying on auto exits.</div>';
    if (c.engineOnly > 0) warns += '<div class="rb-warn warn">• ' + c.engineOnly + ' engine-tracked real position(s) are flat at the broker — the next auto tick marks them closed (no blind order).</div>';
    if (c.brokerOnly > 0) warns += '<div class="rb-warn warn">• ' + c.brokerOnly + ' broker position(s) were not opened by this engine — left untouched (no auto exit, no auto adoption).</div>';
    if (!warns) warns = '<div class="rb-warn ok">• ' + esc(rc.ok === false ? 'Review reconciliation rows below.' : (rc.note || 'Engine book and broker net book match.')) + '</div>';
    (sync.errors || []).forEach(function (e) { warns += '<div class="rb-warn warn">• ' + esc(e) + '</div>'; });

    var posRows = (sync.brokerPositions || []).map(function (p) {
      var untracked = (rc.brokerOnly || []).some(function (x) { return x.symbol === p.symbol && x.exchange === p.exchange; });
      var mm = (rc.mismatch || []).some(function (x) { return x.symbol === p.symbol; });
      var tag = mm ? '<span class="rb-pill rb-block">MISMATCH</span>' : untracked ? '<span class="rb-pill rb-armed">UNTRACKED</span>' : '<span class="rb-pill rb-live">TRACKED</span>';
      return '<tr><td><b>' + esc(p.symbol) + '</b></td><td>' + esc(p.exchange) + '</td><td>' + esc(p.side) + '</td><td>' + esc(p.qty) + '</td><td>' + f(p.avgPrice, 2) + '</td><td>' + esc(p.product) + '</td><td>' + tag + '</td></tr>';
    }).join('');
    var engRows = (rc.engineOnly || []).map(function (p) {
      return '<tr><td><b>' + esc(p.symbol) + '</b></td><td>' + esc(p.exchange) + '</td><td>' + esc(p.side) + '</td><td>' + esc(p.qty) + '</td><td class="rb-reason">' + esc(p.note) + '</td></tr>';
    }).join('');
    var ordRows = (sync.brokerOrders || []).slice(0, 8).map(function (o) {
      return '<tr><td><b>' + esc(o.symbol) + '</b></td><td>' + esc(o.side) + '</td><td>' + esc(o.qty) + (o.filledQty ? ' / ' + esc(o.filledQty) : '') + '</td><td class="' + statusCls(o.status) + '">' + esc(o.status) + '</td><td>' + (o.avgPrice ? f(o.avgPrice, 2) : '—') + '</td><td class="rb-mono">' + esc(o.orderId) + '</td></tr>';
    }).join('');

    return '<div class="rb-card"><h4>⚡ Broker sync &amp; reconciliation <span class="rb-pill ' + (sync.ok === false ? 'rb-block' : 'rb-live') + '">' + esc(sync.broker || 'Broker') + ' · ' + esc(sync.mode || 'live') + '</span>' +
      '<span class="rb-score">synced ' + esc(clock(sync.at)) + '</span></h4>' +
      '<div class="rb-chips">' +
        '<span class="rb-chip">Broker cash <b>' + (fund ? money(fund.cash) : '—') + '</b></span>' +
        '<span class="rb-chip">Net balance <b>' + (fund ? money(fund.net != null ? fund.net : fund.liveBalance) : '—') + '</b></span>' +
        '<span class="rb-chip">Engine real <b>' + n(c.engine) + '</b></span>' +
        '<span class="rb-chip">Broker positions <b>' + n(c.broker) + '</b></span>' +
        '<span class="rb-chip">Matched <b class="rb-g">' + n(c.matched) + '</b></span>' +
        '<span class="rb-chip">Broker-only <b class="rb-y">' + n(c.brokerOnly) + '</b></span>' +
        '<span class="rb-chip">Mismatch <b class="rb-r">' + n(c.mismatch) + '</b></span>' +
        '<span class="rb-chip">Holdings <b>' + n(sync.brokerHoldings) + '</b></span>' +
      '</div>' + warns +
      (posRows ? '<div class="rb-scroll"><table class="rb-tbl"><tr><th>Broker position</th><th>Exch</th><th>Side</th><th>Net qty</th><th>Avg</th><th>Product</th><th>Tag</th></tr>' + posRows + '</table></div>'
        : '<div class="rb-warn">• Broker net positions: flat (none).</div>') +
      (engRows ? '<div class="rb-scroll" style="margin-top:6px;"><table class="rb-tbl"><tr><th>Engine-only</th><th>Exch</th><th>Side</th><th>Qty</th><th>What it means</th></tr>' + engRows + '</table></div>' : '') +
      (ordRows ? '<div style="font-size:9px;text-transform:uppercase;letter-spacing:.5px;color:#8b96b8;font-weight:800;margin:8px 0 2px;">Recent broker orders</div><div class="rb-scroll"><table class="rb-tbl"><tr><th>Symbol</th><th>Side</th><th>Qty / filled</th><th>Status</th><th>Avg</th><th>Order ID</th></tr>' + ordRows + '</table></div>'
        : '<div class="rb-warn">• No broker orders found today.</div>') +
      cryptoBlock(sync.crypto) +
    '</div>';
  }

  function cryptoBlock(cx) {
    cx = cx || {};
    if (!cx.connected) return '';
    if (!cx.open) return '<div class="rb-warn" style="margin-top:6px;">• Crypto: ' + esc(cx.exchange || 'Exchange') + ' connected (' + (cx.autoReal ? 'real auto ON' : 'real auto OFF — analysis/paper') + ') · no open crypto position.</div>';
    var o = cx.open;
    return '<div class="rb-warn" style="margin-top:6px;">• Crypto open: <b>' + esc(o.short) + '</b> · ' + (o.real ? '<span class="rb-pill rb-live">REAL</span>' : '<span class="rb-pill rb-paper">PAPER</span>') +
      ' · entry $' + f(o.entry, 4) + ' · qty ' + esc(o.qty) + (o.orderId ? ' · order <span class="rb-mono">' + esc(o.orderId) + '</span>' : '') + (o.exitPending ? ' · <span class="rb-y">exit pending</span>' : '') + '</div>';
  }

  function ledgerHTML(ledger) {
    ledger = ledger || { stats: {}, items: [] };
    var s = ledger.stats || {};
    var items = Array.isArray(ledger.items) ? ledger.items : [];
    var rows = items.map(function (e) {
      return '<tr>' +
        '<td>' + esc(clock(e.at)) + '</td>' +
        '<td>' + esc(e.venue) + '</td>' +
        '<td><b>' + esc(e.action) + '</b></td>' +
        '<td><b>' + esc(e.symbol) + '</b>' + (e.exchange ? ' <span class="rb-mono">' + esc(e.exchange) + '</span>' : '') + '</td>' +
        '<td>' + esc(e.qty) + '</td>' +
        '<td>' + (e.price ? f(e.price, e.venue === 'crypto' ? 4 : 2) : '—') + (e.venue === 'crypto' && e.price ? ' ' + esc(e.quote || '') : '') + '</td>' +
        '<td class="' + statusCls(e.status) + '">' + esc(e.status) + '</td>' +
        '<td class="rb-mono">' + esc(e.orderId || '—') + '</td>' +
        '<td class="rb-reason">' + esc(e.reason || '') + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="rb-card" style="margin-top:10px;"><h4>🧾 Real-order audit ledger <span class="rb-score">every real order + broker ID + reason</span></h4>' +
      '<div class="rb-chips">' +
        '<span class="rb-chip">Total <b>' + n(s.total) + '</b></span>' +
        '<span class="rb-chip">Filled <b class="rb-g">' + n(s.filled) + '</b></span>' +
        '<span class="rb-chip">Stops placed <b>' + n(s.placed) + '</b></span>' +
        '<span class="rb-chip">Failed <b class="rb-r">' + n(s.failed) + '</b></span>' +
        '<span class="rb-chip">Rejected <b class="rb-r">' + n(s.rejected) + '</b></span>' +
        '<span class="rb-chip">Notional <b>' + money(s.notionalInr) + '</b></span>' +
        '<span class="rb-chip">Crypto <b>' + n(s.byVenue && s.byVenue.crypto) + '</b></span>' +
        '<span class="rb-chip">Stocks <b>' + n(s.byVenue && s.byVenue.stocks) + '</b></span>' +
      '</div>' +
      (rows ? '<div class="rb-scroll"><table class="rb-tbl"><tr><th>Time</th><th>Venue</th><th>Action</th><th>Symbol</th><th>Qty</th><th>Price</th><th>Status</th><th>Order ID</th><th>Reason</th></tr>' + rows + '</table></div>'
        : '<div style="font-size:10.5px;color:#8b96b8;line-height:1.55;">No real orders sent yet. Every real order will be recorded here with its broker order ID, fill and full reason. Paper trades are never written here.</div>') +
    '</div>';
  }

  function cardHTML(d) {
    d = d || {};
    var r = d.readiness || null;
    if (!r || !r.ok) return '<div class="rb-wrap"><div class="rb-h"><b>🔌 Real Trading Bridge</b><span class="rb-badge">GO-LIVE · READINESS · BROKER SYNC</span></div><div class="rb-msg">Real Trading Bridge unavailable right now.</div></div>';
    var sum = r.summary || {};
    var anyLive = !!sum.anyLive;
    var anyArmed = sum.stocksMode === 'armed' || sum.cryptoMode === 'armed';
    var anyBlocked = sum.stocksMode === 'blocked' || sum.cryptoMode === 'blocked';
    var head = anyLive ? { cls: 'rb-live', text: 'LIVE · ORDERS ARMED' } : anyArmed ? { cls: 'rb-armed', text: 'ARMED · WAITING WINDOW' } : anyBlocked ? { cls: 'rb-block', text: 'CHECKLIST INCOMPLETE' } : { cls: 'rb-paper', text: 'PAPER MODE' };
    var led = d.ledger || { stats: r.ledger || {}, items: [] };
    var w = r.watch || {};
    var watchLine = '🛡 Drift watchdog: every ' + n(w.everyMin || 5) + ' min · scans ' + n(w.scans) + ' · alerts ' + n(w.alerts) +
      ' · last scan ' + (w.at ? clock(w.at) : 'not yet') +
      (w.last && w.last.counts ? ' · engine ' + n(w.last.counts.engine) + ' vs broker ' + n(w.last.counts.broker) : '');
    return '<div class="rb-h"><b>🔌 Real Trading Bridge</b>' +
        '<span class="rb-badge">GO-LIVE · READINESS · BROKER SYNC</span>' +
        '<span class="rb-pill ' + head.cls + '">' + head.text + '</span>' +
        '<button class="rb-btn" type="button" data-rb-act="refresh">↻ Refresh</button>' +
        '<button class="rb-btn" type="button" data-rb-act="sync">⇄ Sync broker</button>' +
      '</div>' +
      '<div class="rb-sub">Exactly what stands between you and real orders on your own broker / exchange account — checked live against server-side safety gates. Read-only panel: it never places or cancels orders.</div>' +
      '<div class="rb-sub" style="margin-top:3px;color:#f0c14b;">' + esc(watchLine) + '</div>' +
      '<div class="rb-msg" id="rbMsg"></div>' +
      '<div class="rb-grid2">' +
        preflightHTML(r.stocks, 'Stocks · Kite / Upstox', '🇮🇳') +
        preflightHTML(r.crypto, 'Crypto spot · Exchange', '₿') +
      '</div>' +
      '<div style="margin-top:10px;">' + syncHTML(d.sync || {}) + '</div>' +
      ledgerHTML(led) +
      '<div class="rb-note">' + esc(r.withdrawalPolicy || 'No withdrawal API is called anywhere. Broker keys are trade-only; crypto API keys must be created with withdrawals disabled.') +
        ' Real orders require: account connected + owner consent + Auto Trading ON + every risk gate passed (max capital, daily loss cap, 15:08 / 23:00 cutoffs, Auto-Safe Mode clear). Even then a loss is possible — no profit is guaranteed.</div>';
  }

  function msgHTML(title, text) {
    return '<div class="rb-wrap"><div class="rb-h"><b>' + esc(title) + '</b></div><div class="rb-msg">' + esc(text) + '</div></div>';
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var host = null, timer = null, busy = false, shownView = '', loadedAt = 0, syncAt = 0, lastData = null;
    function api() { try { return (typeof API_BASE !== 'undefined' && API_BASE) || ''; } catch (e) { return ''; } }
    function mount() {
      if (host) return true;
      var anchor = document.getElementById('pbHost') || document.getElementById('gpHost') || document.getElementById('aeHost');
      if (!anchor) return false;
      injectStyle();
      host = document.createElement('section');
      host.id = 'rbHost';
      host.className = 'rb-host-wrap';
      anchor.parentNode.insertBefore(host, anchor.nextSibling);
      host.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('[data-rb-act]') : null;
        if (!b) return;
        var act = b.getAttribute('data-rb-act');
        if (act === 'refresh') load(true, false);
        else if (act === 'sync') load(true, true);
      });
      return true;
    }
    function setMsg(t, bad) { var el = host && host.querySelector('#rbMsg'); if (el) { el.textContent = t || ''; el.style.color = bad ? '#ff6b7d' : '#f0c14b'; } }
    function getJ(url) {
      return fetch(api() + url, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, body: j }; });
      });
    }
    function load(force, syncOnly) {
      if (!host || busy) return;
      if (!document.body || document.body.dataset.view !== 'trade') return;
      if (!force && Date.now() - loadedAt < 30000) return;
      busy = true;
      if (force) setMsg(syncOnly ? 'Syncing broker book…' : 'Refreshing readiness, broker sync and ledger…');
      var wantSync = force || Date.now() - syncAt > 40000;
      var pRead = getJ('/api/autonomous/readiness');
      var pLed = getJ('/api/autonomous/real-ledger?limit=25');
      var pSync = wantSync ? getJ('/api/autonomous/broker-sync' + (syncOnly ? '?force=1' : '')) : Promise.resolve({ ok: true, status: 200, body: lastData && lastData.sync });
      Promise.all([pRead, pLed, pSync]).then(function (arr) {
        busy = false; loadedAt = Date.now();
        var rr = arr[0], ll = arr[1], ss = arr[2];
        if (!rr.ok) {
          if (rr.status === 401) { host.innerHTML = msgHTML('🔌 Real Trading Bridge', 'Owner login required to view go-live readiness, broker sync and the real-order ledger. Sign in on the Trading tab.'); }
          else if (rr.status === 423) { host.innerHTML = msgHTML('🔌 Real Trading Bridge', 'Auto-Safe Mode is active — sensitive trading APIs are paused. Clear it in Security Center (Settings → 🛡 Security Center) to view live readiness.'); }
          else { host.innerHTML = msgHTML('🔌 Real Trading Bridge', 'Readiness check unavailable — ' + ((rr.body && (rr.body.error || rr.body.code)) || ('HTTP ' + rr.status))); }
          return;
        }
        var syncBody = ss && ss.ok && ss.body && ss.body.ok ? ss.body : (lastData && lastData.sync) || { connected: false };
        if (ss && ss.ok && ss.body && ss.body.ok) { syncAt = Date.now(); }
        var ledgerBody = ll && ll.ok && ll.body && ll.body.ok ? ll.body : { stats: rr.body.ledger || {}, items: [] };
        lastData = { readiness: rr.body, sync: syncBody, ledger: ledgerBody };
        host.innerHTML = cardHTML(lastData);
      }).catch(function () {
        busy = false; loadedAt = Date.now() - 20000;
        if (!lastData) host.innerHTML = msgHTML('🔌 Real Trading Bridge', 'Real Trading Bridge unavailable — will retry shortly.');
        else setMsg('Refresh failed — will retry.', true);
      });
    }
    function tick() {
      if (!host) return;
      var v = document.body && document.body.dataset ? document.body.dataset.view : '';
      if (v !== 'trade') { shownView = ''; return; }
      if (shownView !== 'trade') { shownView = 'trade'; load(true, false); return; }
      load(false, false);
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

  return {
    VERSION: VERSION, cardHTML: cardHTML, preflightHTML: preflightHTML, syncHTML: syncHTML,
    ledgerHTML: ledgerHTML, msgHTML: msgHTML
  };
});
