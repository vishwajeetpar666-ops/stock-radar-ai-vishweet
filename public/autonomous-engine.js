/* ====================================================================
   STOCK RADAR — AUTONOMOUS AI TRADING ENGINE · DASHBOARD (v1.0)
   Owner control plane + live decision desk for the autonomous engine.

   - Pure helpers are UMD-exported for tests.
   - The UI mounts into #aeHost (Trade view). It only talks to
     /api/autonomous/* (owner-login protected, Auto-Safe Mode sensitive).
   - It never places orders itself: Enable/Disable, consent, limits,
     permissions, Emergency Stop, Disconnect and Evaluate Now are the
     only actions — the server gate + existing execution engines do the
     rest and every entry still passes every risk rule.
   - Reads the shared AutonomousCore math when present (window).
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(root && root.AutonomousCore ? root.AutonomousCore : null);
  else root.AutonomousEngine = factory(root.AutonomousCore || null);
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (CORE) {
  var VERSION = '1.1';

  /* ---------------- pure helpers (tested) ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtMoney(v, cur) {
    var n = Number(v); if (!isFinite(n)) n = 0;
    var sym = cur || '₹';
    var neg = n < 0; var a = Math.abs(n);
    var s = a >= 10000000 ? (a / 10000000).toFixed(2) + 'Cr' : a >= 100000 ? (a / 100000).toFixed(2) + 'L' : a.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return (neg ? '-' : '') + sym + s;
  }
  function fmtNum(v, d) { var n = Number(v); if (!isFinite(n)) return '—'; return n.toFixed(d == null ? 2 : d); }
  function sg(v, d) { var n = Number(v); if (!isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toFixed(d == null ? 2 : d); }
  function istClock(at, withDate) {
    var t = Number(at) || 0; if (!(t > 0)) return '—';
    var iso = new Date(t + 19800000).toISOString();
    return withDate ? (iso.slice(5, 10) + ' ' + iso.slice(11, 19)) : iso.slice(11, 19);
  }
  function timeAgo(at, now) {
    var t = Number(at) || 0; if (!(t > 0)) return '—';
    var s = Math.max(0, Math.round(((Number(now) || Date.now()) - t) / 1000));
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }
  function riskColor(key) {
    return key === 'critical' ? 'var(--red)' : key === 'high' ? 'var(--red)' : key === 'elevated' ? 'var(--org)' : key === 'moderate' ? 'var(--acc)' : 'var(--grn)';
  }
  function pnlColor(v) { return Number(v) >= 0 ? 'var(--grn)' : 'var(--red)'; }
  function actionColor(a) {
    a = String(a || '').toUpperCase();
    if (a === 'TRADE' || a === 'ENTER' || a === 'ENABLE') return 'var(--grn)';
    if (a === 'HALTED' || a === 'SKIP' || a === 'EMERGENCY-STOP' || a === 'AUTO-HALT' || a === 'DISABLE' || a === 'DISCONNECT') return 'var(--red)';
    if (a === 'SELECTIVE' || a === 'CONFIG' || a === 'CONSENT GRANTED') return 'var(--acc)';
    return 'var(--mut)';
  }
  /* Turn a status document into the short "what is the engine doing" sentence. */
  function engineLine(st) {
    if (!st || !st.engine) return 'Waiting for status…';
    var e = st.engine, t = st.today || {};
    if (e.emergencyStop) return 'EMERGENCY STOP — new entries frozen. Clear the stop, then enable Auto Trading again.';
    if (!e.enabled) return 'Auto Trading is OFF. ' + (t.openCount ? ('Still managing ' + t.openCount + ' open position(s) to their exits.') : 'No positions open. Nothing is traded until you enable it.');
    if (t.halted) return 'HALTED for today — ' + (t.haltReason || 'risk guard') + '. Open positions are still managed.';
    if (t.targetHit) return 'Daily profit target reached (+' + fmtNum(t.profitPct, 2) + '%) — protecting gains, no new entries.';
    var blocks = st.pass && st.pass.globalBlocks ? st.pass.globalBlocks : [];
    if (blocks.length) return 'NO-TRADE — ' + blocks[0];
    return (st.pass && st.pass.headline) || 'Scanning…';
  }
  /* Compact per-market analysis rows from the status markets list. */
  function marketRows(st) {
    var ms = (st && st.markets) || [];
    return ms.map(function (m) {
      return {
        id: m.id, label: m.label, icon: m.icon, state: !m.executable ? 'blocked' : m.connected ? (m.permission ? 'live' : 'connected') : (m.permission ? 'paper' : 'off'),
        permission: !!m.permission, connected: !!m.connected, note: m.blocked || m.venueNote || m.note || ''
      };
    });
  }
  function diffSummary(before, after) {
    var out = [];
    if (!before || !after) return out;
    Object.keys(after).forEach(function (k) {
      if (k === 'markets' || typeof after[k] === 'object') return;
      if (before[k] !== after[k]) out.push(k + ': ' + before[k] + ' → ' + after[k]);
    });
    return out;
  }

  /* ---------------- UI ---------------- */
  var _st = null, _authNeeded = false, _err = '', _busy = false, _mounted = false, _timer = null, _host = null, _lastDynSig = '', _sigSeen = false, _toast = '', _toastAt = 0;

  function apiBase() {
    try { if (typeof API_BASE !== 'undefined' && API_BASE) return API_BASE; } catch (e) { /* local */ }
    return '';
  }
  function getStatus() {
    return fetch(apiBase() + '/api/autonomous/status', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function post(url, body) {
    return fetch(apiBase() + url, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function toast(msg, ms) { _toast = String(msg || ''); _toastAt = Date.now(); renderToast(); if (ms !== 0) setTimeout(function () { if (Date.now() - _toastAt >= (ms || 4000)) { _toast = ''; renderToast(); } }, ms || 4000); }
  function renderToast() {
    if (!_host) return;
    var el = _host.querySelector('#aeToast'); if (!el) return;
    el.textContent = _toast || '';
    el.style.display = _toast ? 'block' : 'none';
  }

  function mountSkeleton(host) {
    host.innerHTML =
      '<div class="ae-head">' +
        '<div class="ae-title"><span class="ae-dot" id="aeDot"></span><b>AUTONOMOUS AI TRADING ENGINE</b>' +
          '<span class="ae-sub">capital-first · multi-market · self-learning · owner-controlled · no withdrawal permission</span></div>' +
        '<div class="ae-head-r"><span id="aeErr" class="ae-err" style="display:none;"></span><span id="aeToast" class="ae-toast" style="display:none;"></span>' +
          '<button type="button" class="ae-btn" data-ae-act="selftest" title="Run the built-in 100+ assertion engine test in your browser and on the server">🧪 Self-test</button>' +
          '<button type="button" class="ae-btn" data-ae-act="refresh">↻ Refresh</button></div>' +
      '</div>' +
      '<div id="aeDyn" class="ae-dyn"><div class="ae-empty">Loading autonomous engine status…</div></div>' +
      '<div id="aeTest" class="ae-test-wrap" style="display:none;"></div>' +
      '<div id="aeCtl" class="ae-ctl">' +
        '<div class="ae-sec-h"><span>OWNER CONTROLS</span><span class="ae-hint">Always available · server-enforced · hard caps cannot be raised</span></div>' +
        '<div class="ae-ctl-row" id="aeSwitchRow"></div>' +
        '<div class="ae-grid2">' +
          '<div class="ae-card">' +
            '<div class="ae-card-h">Capital &amp; risk limits</div>' +
            '<div class="ae-form">' +
              formRow('maxCapital', 'Max capital allocation (₹)', 'number', 'The engine never deploys more than this. 0 = no real orders.') +
              formRow('dailyLossPct', 'Daily loss cap (%)', 'number', 'Hard maximum 2% of the day-start capital.') +
              formRow('autoBookPct', 'Auto-book profit level (%)', 'number', 'Hard maximum 7%. Books + ratchets the profit lock.') +
              formRow('maxDrawdownPct', 'Max drawdown halt (%)', 'number', 'No new entries once equity is this far off its peak.') +
              formRow('maxRiskPerTradePct', 'Risk per trade (%)', 'number', 'Capital risked if the stop is hit (≤ daily loss cap, max 1%).') +
              formRow('maxExposurePct', 'Max exposure (% of capital)', 'number', 'Total deployed capital ceiling.') +
              formRow('maxPortfolioRiskPct', 'Max portfolio open risk (%)', 'number', 'Sum of stop-risk across all open positions.') +
              formRow('minConfidence', 'Min confidence (%)', 'number', 'Entries below this (learning-adjusted) confidence are skipped.') +
              formRow('minRR', 'Min reward:risk (R)', 'number', 'Hard minimum 1.2R. Thin setups are skipped.') +
              formRow('maxTradesPerDay', 'Max trades per day', 'number', 'Anti-overtrading cap, 1–10.') +
              formRow('maxOpen', 'Max open positions', 'number', 'Portfolio cap, 1–5.') +
              formRow('cooldownMin', 'Loss cooldown (min)', 'number', 'Wait this long after a losing close before a new entry.') +
              formRow('abnormalAtrPct', 'Abnormal volatility halt (ATR %)', 'number', 'Skip new entries when ATR% exceeds this (abnormal market).') +
              '<div class="ae-form-act"><button type="button" class="ae-btn primary" data-ae-act="save">Save limits</button><span class="ae-hint" id="aeCfgHint"></span></div>' +
            '</div>' +
          '</div>' +
          '<div class="ae-card">' +
            '<div class="ae-card-h">Trading permissions &amp; accounts</div>' +
            '<div id="aePermBox" class="ae-perm-box"></div>' +
            '<div class="ae-card-h" style="margin-top:10px;">Consent &amp; emergency</div>' +
            '<div id="aeConsentBox" class="ae-consent-box"></div>' +
            '<div class="ae-note">The AI never receives withdrawal, deposit, KYC or bank permissions. Connect accounts from the <b>Trading accounts · secure login connect</b> card above (Kite/Upstox OAuth, crypto exchange API keys with withdrawals disabled), or from the broker cards on the Trading tab. Real orders require: account connected + explicit consent + Auto Trading enabled + every risk gate passed.</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    host.addEventListener('click', onClick);
    host.addEventListener('submit', function (e) { e.preventDefault(); });
    host.addEventListener('change', function (e) {
      var el = e.target; if (el && el.id === 'aeConsentChk') { /* handled via button */ }
    });
  }
  function formRow(key, label, type, hint) {
    return '<label class="ae-frow"><span class="ae-fl">' + esc(label) + '<small>' + esc(hint || '') + '</small></span>' +
      '<input id="aeCfg_' + key + '" type="' + type + '" step="any" inputmode="decimal" autocomplete="off"></label>';
  }
  var FORM_KEYS = ['maxCapital', 'dailyLossPct', 'autoBookPct', 'maxDrawdownPct', 'maxRiskPerTradePct', 'maxExposurePct', 'maxPortfolioRiskPct', 'minConfidence', 'minRR', 'maxTradesPerDay', 'maxOpen', 'cooldownMin', 'abnormalAtrPct'];

  function syncForm(st) {
    if (!_host || !st || !st.config) return;
    var cfg = st.config;
    FORM_KEYS.forEach(function (k) {
      var el = _host.querySelector('#aeCfg_' + k); if (!el) return;
      if (document.activeElement === el) return;
      el.value = cfg[k] == null ? '' : cfg[k];
    });
    var hint = _host.querySelector('#aeCfgHint');
    if (hint) hint.textContent = 'Hard caps: daily loss ≤ ' + ((st.hardLimits && st.hardLimits.maxDailyLossPct) || 2) + '% · auto-book ≤ ' + ((st.hardLimits && st.hardLimits.autoBookPct) || 7) + '% · no leverage / derivatives · no withdrawals';
    // switch + consent + permissions
    var sw = _host.querySelector('#aeSwitchRow');
    if (sw) {
      var e = st.engine, canOn = e.canEnable;
      sw.innerHTML =
        '<button type="button" class="ae-btn ' + (e.enabled ? 'danger' : 'primary') + '" data-ae-act="' + (e.enabled ? 'disable' : 'enable') + '"' + (!e.enabled && !canOn ? ' disabled title="' + esc(e.enableBlock || '') + '"' : '') + '>' + (e.enabled ? '■ Disable Auto Trading' : '▶ Enable Auto Trading') + '</button>' +
        '<button type="button" class="ae-btn danger" data-ae-act="emg"' + (e.emergencyStop ? ' disabled' : '') + '>⛔ EMERGENCY STOP' + (e.emergencyStop ? ' (ACTIVE)' : '') + '</button>' +
        (e.emergencyStop ? '<button type="button" class="ae-btn" data-ae-act="emg-clear">Clear emergency stop</button>' : '') +
        '<button type="button" class="ae-btn" data-ae-act="eval"' + (_busy ? ' disabled' : '') + '>' + (_busy ? 'Thinking…' : '🧠 Evaluate now') + '</button>' +
        '<span class="ae-pill ' + (e.enabled ? 'on' : 'off') + '">AUTO TRADING ' + (e.enabled ? 'ON' : 'OFF') + '</span>' +
        '<span class="ae-pill ' + (e.consent && e.consent.granted ? 'on' : 'warn') + '">CONSENT ' + (e.consent && e.consent.granted ? 'GRANTED' : 'NOT GRANTED') + '</span>' +
        (e.emergencyStop ? '<span class="ae-pill bad">EMERGENCY STOP</span>' : '');
    }
    var cb = _host.querySelector('#aeConsentBox');
    if (cb) {
      var granted = !!(st.engine.consent && st.engine.consent.granted);
      cb.innerHTML =
        '<div class="ae-consent-state ' + (granted ? 'ok' : 'no') + '">' + (granted
          ? '✓ Owner consent GRANTED ' + (st.engine.consent.at ? '(' + esc(istClock(st.engine.consent.at, true)) + ' IST)' : '') + ' — real orders may be placed on connected accounts inside your limits.'
          : '✗ Owner consent NOT granted — the AI can only analyse (paper). No real order can be placed.') + '</div>' +
        '<div class="ae-ctl-row">' +
          (granted ? '<button type="button" class="ae-btn" data-ae-act="consent-off">Revoke consent</button>'
                   : '<button type="button" class="ae-btn primary" data-ae-act="consent-on">I consent to real autonomous orders (no withdrawals)</button>') +
          '<button type="button" class="ae-btn" data-ae-act="disconnect-stocks">Disconnect stocks</button>' +
          '<button type="button" class="ae-btn" data-ae-act="disconnect-crypto">Disconnect crypto</button>' +
        '</div>';
    }
    var pb = _host.querySelector('#aePermBox');
    if (pb) {
      var ms = st.markets || [];
      pb.innerHTML = ms.map(function (m) {
        if (!m.executable) return '<div class="ae-perm locked"><span>' + esc(m.icon) + ' ' + esc(m.label) + '</span><span class="ae-tag locked">LOCKED</span><small>' + esc(m.blocked || m.note) + '</small></div>';
        var on = !!m.permission;
        return '<div class="ae-perm ' + (on ? 'on' : 'off') + '">' +
          '<span>' + esc(m.icon) + ' ' + esc(m.label) + '</span>' +
          '<button type="button" class="ae-toggle ' + (on ? 'on' : '') + '" data-ae-act="perm" data-market="' + esc(m.id) + '" data-on="' + (on ? '0' : '1') + '">' + (on ? 'PERMISSION ON' : 'PERMISSION OFF') + '</button>' +
          '<small>' + esc(m.venueNote || '') + '</small></div>';
      }).join('');
    }
  }

  function kpi(label, value, sub, col) {
    return '<div class="ae-kpi"><div class="ae-k">' + esc(label) + '</div><div class="ae-v"' + (col ? ' style="color:' + col + ';"' : '') + '>' + value + '</div>' + (sub ? '<div class="ae-s">' + sub + '</div>' : '') + '</div>';
  }

  /* ---------------- multi-platform account hub ---------------- */
  var CRYPTO_EXCHANGES = [
    { id: 'coindcx', label: 'CoinDCX (INR)' },
    { id: 'wazirx', label: 'WazirX (INR)' },
    { id: 'binance', label: 'Binance (USDT)' },
    { id: 'bybit', label: 'Bybit (USDT)' },
    { id: 'okx', label: 'OKX (USDT)' }
  ];
  function brokerPill(b) {
    if (!b) return { cls: 'off', text: 'STATUS UNKNOWN' };
    if (b.authenticated) return { cls: 'on', text: '✓ CONNECTED' };
    if (b.configured) return { cls: 'warn', text: 'KEYS SAVED · LOGIN PENDING' };
    return { cls: 'off', text: 'NOT CONNECTED' };
  }
  function brokerRow(kind, icon, name, b) {
    var p = brokerPill(b);
    var who = (b && (b.userName || b.userId)) ? ' <span class="ae-acct-who">· ' + esc(b.userName || b.userId) + '</span>' : '';
    var detail = (b && b.note) ? b.note
      : (b && b.configured ? 'API key/secret saved (encrypted at rest). Complete the secure broker login to authorise trading.'
        : 'One-time API key/secret setup, then the broker’s own OAuth login page. This app never sees your broker password or OTP.');
    var formId = 'aeBrokerForm_' + kind;
    return '<div class="ae-acct">' +
      '<div class="ae-acct-h"><span class="ae-acct-name">' + icon + ' <b>' + esc(name) + '</b>' + who + '</span>' +
        '<span class="ae-tag ' + p.cls + '">' + p.text + '</span></div>' +
      '<small class="ae-acct-d">' + esc(detail) + '</small>' +
      '<div class="ae-acct-act">' +
        '<button type="button" class="ae-btn primary" data-ae-act="connect-broker" data-broker="' + kind + '">' +
          (b && b.authenticated ? 'Manage / re-login' : (b && b.configured ? 'Continue secure login →' : 'Connect ' + esc(name))) + '</button>' +
        '<button type="button" class="ae-btn" data-ae-act="toggle-form" data-form="' + formId + '">🔑 API keys</button>' +
      '</div>' +
      '<div class="ae-conn-form" id="' + formId + '" hidden>' +
        '<label class="ae-frow"><span class="ae-fl">API key</span><input id="aeBrokerKey_' + kind + '" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="paste API key"></label>' +
        '<label class="ae-frow"><span class="ae-fl">API secret</span><input id="aeBrokerSecret_' + kind + '" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="paste API secret"></label>' +
        '<div class="ae-acct-act"><button type="button" class="ae-btn primary" data-ae-act="save-broker" data-broker="' + kind + '">Save encrypted &amp; continue →</button>' +
        '<span class="ae-hint">AES-256-GCM encrypted in data/ (0600). Never returned to the browser. Trade permission only — no withdrawal scope exists.</span></div>' +
      '</div>' +
    '</div>';
  }
  function cryptoAcct(cx) {
    cx = cx || {};
    var p = cx.connected ? { cls: 'on', text: cx.autoReal ? '✓ LIVE · REAL AUTO ON' : '✓ KEYS VERIFIED · REAL AUTO OFF' } : { cls: 'off', text: 'NOT CONNECTED' };
    var exId = cx.exchange || 'coindcx';
    var opts = CRYPTO_EXCHANGES.map(function (x) {
      return '<option value="' + x.id + '"' + (x.id === exId ? ' selected' : '') + '>' + esc(x.label) + '</option>';
    }).join('');
    var detail = cx.connected
      ? esc(cx.exchangeLabel || 'Exchange') + (cx.maskedKey ? ' · key ' + esc(cx.maskedKey) : '') + (cx.autoReal ? ' · real spot auto-trading is ON' : ' · real auto-trading is OFF (analysis/paper only)')
      : 'Create a read+trade API key on your exchange with WITHDRAWALS DISABLED, then paste it here. Spot only — no leverage, no derivatives.';
    return '<div class="ae-acct">' +
      '<div class="ae-acct-h"><span class="ae-acct-name">₿ <b>Crypto spot exchange</b>' + (cx.exchangeLabel ? ' <span class="ae-acct-who">· ' + esc(cx.exchangeLabel) + '</span>' : '') + '</span>' +
        '<span class="ae-tag ' + p.cls + '">' + p.text + '</span></div>' +
      '<small class="ae-acct-d">' + detail + '</small>' +
      '<div class="ae-acct-act">' +
        '<button type="button" class="ae-btn primary" data-ae-act="toggle-form" data-form="aeCryptoForm">' + (cx.connected ? 'Manage / rotate keys' : 'Connect exchange') + '</button>' +
        (cx.connected ? '<button type="button" class="ae-btn' + (cx.autoReal ? ' danger' : '') + '" data-ae-act="crypto-real" data-on="' + (cx.autoReal ? '0' : '1') + '">' + (cx.autoReal ? 'Turn real auto OFF (paper)' : 'Turn real auto ON') + '</button>' : '') +
        (cx.connected ? '<button type="button" class="ae-btn danger" data-ae-act="disconnect-crypto">Disconnect</button>' : '') +
      '</div>' +
      '<div class="ae-conn-form" id="aeCryptoForm" hidden>' +
        '<label class="ae-frow"><span class="ae-fl">Exchange</span><select id="aeCxExchange" class="ae-sel">' + opts + '</select></label>' +
        '<label class="ae-frow"><span class="ae-fl">API key</span><input id="aeCxKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="paste API key"></label>' +
        '<label class="ae-frow"><span class="ae-fl">API secret</span><input id="aeCxSecret" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="paste API secret"></label>' +
        '<label class="ae-frow"><span class="ae-fl">Passphrase <small>(OKX only — leave blank otherwise)</small></span><input id="aeCxPass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="OKX passphrase"></label>' +
        '<div class="ae-acct-act"><button type="button" class="ae-btn primary" data-ae-act="save-crypto">Save encrypted, verify &amp; connect</button>' +
        '<span class="ae-hint">The server verifies the key with a signed request. Withdrawals must stay disabled on the exchange. Keys are AES-256-GCM encrypted at rest.</span></div>' +
      '</div>' +
    '</div>';
  }
  function accountsCard(st) {
    var conn = (st && st.connections) || {};
    var stocks = conn.stocks || {};
    var brokers = stocks.brokers || {};
    var locked = ((st && st.markets) || []).filter(function (m) { return !m.executable; });
    var lockHtml = locked.map(function (m) {
      return '<div class="ae-lock"><div class="ae-lock-h"><span>' + esc(m.icon) + ' <b>' + esc(m.label) + '</b></span><span class="ae-tag locked">NO BRIDGE</span></div>' +
        '<small>' + esc(m.blocked || m.note || 'Analysis only.') + '</small></div>';
    }).join('');
    return '<div class="ae-card ae-accts-card"><div class="ae-card-h">🔗 Trading accounts · secure login connect <span class="ae-hint">official OAuth / exchange API · encrypted credentials · AI never gets withdrawal permission</span></div>' +
      '<div class="ae-accts">' +
        brokerRow('kite', '🪁', 'Zerodha Kite (NSE/BSE cash)', brokers.kite) +
        brokerRow('upstox', '📈', 'Upstox (NSE/BSE cash)', brokers.upstox) +
        cryptoAcct(conn.crypto) +
      '</div>' +
      '<div class="ae-sub-h">Forex · Commodities · Indices · Options</div>' +
      '<div class="ae-lockgrid">' + lockHtml + '</div>' +
      '<div class="ae-note">🔒 Credentials are stored server-side only: broker OAuth tokens and exchange API secrets are AES-256-GCM encrypted at rest (data/ directory, 0600). The AI’s order scope is limited to cash/spot trades inside your configured limits — there is <b>no withdrawal, deposit, KYC or bank-transfer permission</b> anywhere in this app. Forex/Commodities/Indices stay analysis-only until a real regulated broker adapter is installed; nothing is faked.</div>' +
    '</div>';
  }

  /* ---------------- built-in self-test panel ---------------- */
  function testGroup(title, r, version) {
    if (!r) return '<div class="ae-test-g"><div class="ae-test-h"><b>' + esc(title) + '</b><span class="ae-tag off">no result</span></div></div>';
    if (r.ok === false && r.failed == null) {
      return '<div class="ae-test-g"><div class="ae-test-h"><b>' + esc(title) + '</b><span class="ae-tag bad">ERROR</span></div><div class="ae-test-err">' + esc(r.error || r.detail || 'self-test unavailable') + '</div></div>';
    }
    var failed = r.failed || 0, passed = r.passed || 0, total = r.total || (passed + failed);
    var rows = (r.results || []).map(function (x) {
      return '<div class="ae-st-row ' + (x.ok ? 'ok' : 'bad') + '"><span class="ae-st-ic">' + (x.ok ? '✓' : '✗') + '</span><span>' + esc(x.n) + (x.ok ? '' : (x.d ? ' <em>— ' + esc(x.d) + '</em>' : '')) + '</span></div>';
    }).join('');
    return '<div class="ae-test-g">' +
      '<div class="ae-test-h"><b>' + esc(title) + (version ? ' <small>v' + esc(version) + '</small>' : '') + '</b>' +
        '<span class="ae-tag ' + (failed ? 'bad' : 'on') + '">' + (failed ? failed + ' FAILED' : 'ALL ' + passed + ' PASSED') + ' · ' + total + ' checks</span></div>' +
      '<details class="ae-st-details"' + (failed ? ' open' : '') + '><summary>' + (failed ? 'Show failed checks' : 'Show all ' + total + ' checks') + '</summary><div class="ae-st-list">' + rows + '</div></details>' +
    '</div>';
  }
  function renderSelfTest(client, server) {
    var box = _host ? _host.querySelector('#aeTest') : null;
    if (!box) return;
    var cVer = (client && client.version) || (CORE && CORE.version) || '';
    var sVer = (server && server.serverVersion) || (server && server.version) || '';
    var cFail = client ? (client.failed != null ? client.failed : 1) : 1;
    var sFail = server ? (server.failed != null ? server.failed : (server.ok === false ? 1 : 0)) : 1;
    var allOk = cFail === 0 && sFail === 0;
    box.innerHTML = '<div class="ae-card ae-test-card">' +
      '<div class="ae-card-h">🧪 Engine self-test <span class="ae-hint">the same 116-check safety suite runs in your browser and on the deployed server</span>' +
        '<button type="button" class="ae-btn" data-ae-act="selftest-close" style="margin-left:auto;">✕ Close</button></div>' +
      '<div class="ae-test-summary ' + (allOk ? 'ok' : 'bad') + '">' + (allOk
        ? '✓ ALL CHECKS PASSED — hard limits, gates, exits, learning and the decision pass are behaving correctly on both client and server.'
        : '⚠ Some checks failed — do not enable real autonomous trading until this is resolved. Details below.') + '</div>' +
      testGroup('Browser core (this tab)', client, cVer) +
      testGroup('Server core (deployed API)', server, sVer) +
    '</div>';
  }
  function runSelfTest() {
    if (!_host) return;
    var box = _host.querySelector('#aeTest');
    if (box) { box.style.display = 'block'; box.innerHTML = '<div class="ae-card"><div class="ae-card-h">🧪 Engine self-test</div><div class="ae-empty-s">Running 116 deterministic checks in browser + server…</div></div>'; }
    var client = null;
    try { client = CORE && CORE.selfTest ? CORE.selfTest() : (typeof window !== 'undefined' && window.AutonomousCore && window.AutonomousCore.selfTest ? window.AutonomousCore.selfTest() : null); }
    catch (e) { client = { ok: false, failed: 1, error: (e && e.message) || String(e) }; }
    getJSON('/api/autonomous/self-test').then(function (r) {
      renderSelfTest(client, r.ok ? r.body : { ok: false, error: (r.body && (r.body.error || r.body.detail)) || ('HTTP ' + r.status) });
    }).catch(function (e) {
      renderSelfTest(client, { ok: false, error: 'Network error: ' + ((e && e.message) || e) });
    });
  }
  function getJSON(url) {
    return fetch(apiBase() + url, { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function toggleForm(id) {
    var el = _host && _host.querySelector('#' + id);
    if (!el) return;
    var show = el.hasAttribute('hidden');
    if (show) el.removeAttribute('hidden'); else el.setAttribute('hidden', '');
    if (show) {
      var inp = el.querySelector('input');
      if (inp) setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60);
    }
  }
  function connectBroker(kind) {
    var b = _st && _st.connections && _st.connections.stocks && _st.connections.stocks.brokers && _st.connections.stocks.brokers[kind];
    if (b && (b.configured || b.authenticated)) {
      var url = kind === 'kite' ? '/api/kite/login' : '/api/upstox/login';
      getJSON(url).then(function (r) {
        if (r.ok && r.body && r.body.url) { try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: kind, at: Date.now() })); } catch (e) {} window.location.href = r.body.url; }
        else { toast((r.body && (r.body.error || r.body.code)) || 'Broker login unavailable — use the API keys form.'); toggleForm('aeBrokerForm_' + kind); }
      }).catch(function (e) { toast('Login request failed: ' + ((e && e.message) || e)); });
    } else {
      toggleForm('aeBrokerForm_' + kind);
      toast('One-time setup: paste your ' + (kind === 'kite' ? 'Kite' : 'Upstox') + ' API key & secret, then Save & connect.');
    }
  }
  function saveBrokerKeys(kind, btn) {
    var keyEl = _host.querySelector('#aeBrokerKey_' + kind);
    var secEl = _host.querySelector('#aeBrokerSecret_' + kind);
    var apiKey = keyEl ? keyEl.value.trim() : '';
    var apiSecret = secEl ? secEl.value.trim() : '';
    if (!apiKey || !apiSecret) { toast('Enter both API key and API secret.'); return; }
    if (btn) btn.disabled = true;
    var url = kind === 'kite' ? '/api/kite/config' : '/api/upstox/config';
    post(url, { apiKey: apiKey, apiSecret: apiSecret }).then(function (r) {
      if (!r.ok) { if (btn) btn.disabled = false; toast((r.body && r.body.error) || 'Could not save keys (HTTP ' + r.status + ')', 7000); return; }
      try { keyEl.value = ''; secEl.value = ''; } catch (e) {}
      toast('Keys saved encrypted. Opening secure ' + (kind === 'kite' ? 'Kite' : 'Upstox') + ' login…');
      return getJSON(kind === 'kite' ? '/api/kite/login' : '/api/upstox/login').then(function (lr) {
        if (lr.ok && lr.body && lr.body.url) { try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: kind, at: Date.now() })); } catch (e) {} window.location.href = lr.body.url; }
        else { load(true); toast('Keys saved. Press Connect to continue OAuth.'); }
      });
    }).catch(function (e) { if (btn) btn.disabled = false; toast('Save failed: ' + ((e && e.message) || e)); });
  }
  function saveCryptoKeys(btn) {
    var exEl = _host.querySelector('#aeCxExchange');
    var keyEl = _host.querySelector('#aeCxKey');
    var secEl = _host.querySelector('#aeCxSecret');
    var passEl = _host.querySelector('#aeCxPass');
    var exchange = exEl ? exEl.value : 'coindcx';
    var apiKey = keyEl ? keyEl.value.trim() : '';
    var apiSecret = secEl ? secEl.value.trim() : '';
    var passphrase = passEl ? passEl.value.trim() : '';
    if (!apiKey || !apiSecret) { toast('Enter both API key and API secret.'); return; }
    if (exchange === 'okx' && !passphrase) { toast('OKX requires the passphrase you set when creating the key.'); return; }
    if (btn) btn.disabled = true;
    post('/api/crypto/exchange/config', { exchange: exchange, apiKey: apiKey, apiSecret: apiSecret, passphrase: passphrase }).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r.ok) { toast((r.body && r.body.error) || 'Connection/verification failed (HTTP ' + r.status + '). Keys may still be saved — check the Trading tab.', 8000); load(true); return; }
      try { keyEl.value = ''; secEl.value = ''; if (passEl) passEl.value = ''; } catch (e) {}
      toast('Exchange connected and key verified ✓');
      load(true);
    }).catch(function (e) { if (btn) btn.disabled = false; toast('Save failed: ' + ((e && e.message) || e)); });
  }

  function renderDyn(st, force) {
    if (!_host) return;
    var box = _host.querySelector('#aeDyn'); if (!box) return;
    if (_authNeeded) {
      if (_lastDynSig !== 'auth' || force) {
        _lastDynSig = 'auth';
        box.innerHTML = '<div class="ae-auth">🔒 Owner login required — sign in on the Trading tab, then come back. The Autonomous Engine controls are owner-only.</div>';
      }
      return;
    }
    if (!st || !st.ok) {
      if (_lastDynSig !== 'err' + _err || force) {
        _lastDynSig = 'err' + _err;
        box.innerHTML = '<div class="ae-auth">⚠ ' + esc(_err || 'Autonomous engine status unavailable.') + '</div>';
      }
      return;
    }
    var sig = [st.at ? 1 : 0, st.engine.enabled, st.engine.emergencyStop, st.engine.consent.granted, st.pass && st.pass.action, st.pass && st.pass.headline,
      st.today.realizedPnl, st.today.openPnl, st.today.trades, st.today.halted, st.today.risk && st.today.risk.key, st.portfolio.openCount,
      st.portfolio.open.length, st.journal && st.journal[0] && st.journal[0].at, st.journal && st.journal[0] && st.journal[0].title,
      st.learning.n, st.learning.winRate, (st.config && st.config.enabled), (st.connections && st.connections.stocks.connected), (st.connections && st.connections.crypto.connected),
      st.today.lossPct, st.today.drawdownPct, st.pass && st.pass.allowedCount, st.pass && (st.pass.thinking || []).join('|')].join('~');
    if (!force && sig === _lastDynSig) return;
    _lastDynSig = sig;

    var e = st.engine, t = st.today, p = st.portfolio, pnl = st.pnl, pass = st.pass || {}, lr = st.learning || {};
    var risk = t.risk || { key: 'low', label: 'LOW' };
    var h = '';

    /* headline strip */
    h += '<div class="ae-hero ' + (e.emergencyStop ? 'emg' : e.enabled ? 'on' : 'off') + '">' +
      '<div class="ae-hero-l"><div class="ae-hero-t">' + esc(engineLine(st)) + '</div>' +
      '<div class="ae-hero-s">Action: <b style="color:' + actionColor(pass.action) + ';">' + esc(pass.action || '—') + '</b> · Risk level: <b style="color:' + riskColor(risk.key) + ';">' + esc(risk.label || '—') + '</b> · Zip: ' +
      (st.connections && (st.connections.stocks.connected || st.connections.crypto.connected) ? (e.consent.granted ? 'REAL ORDERS ARMED where connected' : 'CONNECTED but consent missing → PAPER only') : 'PAPER mode — no trading account connected') +
      ' · Engine capital: ' + fmtMoney(p.capital) + ' of ' + fmtMoney(st.config.maxCapital) + ' max</div></div>' +
      '<div class="ae-hero-r"><span class="ae-pill ' + (e.enabled ? 'on' : 'off') + '">' + (e.enabled ? 'AUTO TRADING ON' : 'AUTO TRADING OFF') + '</span>' +
      '<span class="ae-pill ' + (risk.key === 'low' ? 'on' : risk.key === 'moderate' || risk.key === 'elevated' ? 'warn' : 'bad') + '">RISK ' + esc(risk.label || '') + '</span></div></div>';

    /* KPI strip */
    h += '<div class="ae-kpis">' +
      kpi('Today P&L', '<span style="color:' + pnlColor(pnl.todayInr) + ';">' + (pnl.todayInr > 0 ? '+' : '') + fmtMoney(pnl.todayInr) + '</span>', sg(pnl.todayInr && t.startCapital ? (pnl.todayInr / t.startCapital) * 100 : 0) + '% of day-start capital') +
      kpi('Total P&L (closed)', '<span style="color:' + pnlColor(pnl.totalPnl) + ';">' + (pnl.totalPnl > 0 ? '+' : '') + fmtMoney(pnl.totalPnl) + '</span>', (pnl.closedTrades || 0) + ' closed trade(s) analysed' + (lr.excluded ? ' · ' + lr.excluded + ' corrupt row(s) excluded' : '')) +
      kpi('Win rate', fmtNum(pnl.winRate, 1) + '%', (lr.wins || 0) + 'W / ' + (lr.losses || 0) + 'L · expectancy ' + sg(lr.expectancyPct) + '%/trade') +
      kpi('Daily loss used', fmtNum(t.lossPct) + '% / ' + fmtNum(t.lossCapPct) + '%', t.lossCapHit ? 'CAP HIT — halted' : 'Hard max 2%', t.lossCapHit ? 'var(--red)' : t.lossPct >= t.lossCapPct * 0.6 ? 'var(--org)' : 'var(--tx)') +
      kpi('Drawdown', fmtNum(t.drawdownPct) + '% / ' + fmtNum(t.maxDrawdownPct) + '%', t.drawdownHit ? 'PROTECTION TRIGGERED' : 'off peak equity ' + fmtMoney(t.peakEquity), t.drawdownHit ? 'var(--red)' : 'var(--tx)') +
      kpi('Available capital', fmtMoney(p.freeCapital), 'deployed ' + fmtMoney(p.invested) + ' (' + fmtNum(p.exposurePct, 1) + '% exposure)') +
      kpi('Open risk', fmtMoney(t.openRisk) + ' / ' + fmtNum(t.openRiskPct) + '%', 'limit ' + fmtNum(st.config.maxPortfolioRiskPct) + '% of capital at stop across ' + p.openCount + ' position(s)') +
      kpi('Trades today', t.trades + ' / ' + t.maxTradesPerDay, 'open ' + p.openCount + ' / ' + t.maxOpen + ' · cooldown ' + (lr.cooldownUntil > Date.now() ? Math.ceil((lr.cooldownUntil - Date.now()) / 60000) + 'm left' : 'clear')) +
      kpi('Realised today', '<span style="color:' + pnlColor(t.realizedPnl) + ';">' + (t.realizedPnl > 0 ? '+' : '') + fmtMoney(t.realizedPnl) + '</span>', 'stocks ' + fmtMoney(t.stockPnl) + ' · crypto ' + fmtMoney(t.cryptoPnl) + ' · target +' + fmtNum(t.targetPct) + '%' + (t.targetHit ? ' REACHED' : '')) +
      '</div>';

    /* thinking + strategies */
    h += '<div class="ae-grid2">';
    h += '<div class="ae-card"><div class="ae-card-h">🧠 AI currently thinking <span class="ae-hint">' + (st.engine.lastEvalAt ? 'updated ' + timeAgo(st.engine.lastEvalAt, st.at) : '') + '</span></div>' +
      '<ul class="ae-think">' + (st.thinking || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' +
      (st.pass && st.pass.decisions && st.pass.decisions.length
        ? '<div class="ae-sub-h">Candidate evaluation · ' + (st.pass.candidateCount || 0) + ' checked, ' + (st.pass.allowedCount || 0) + ' approved</div>' +
          '<table class="ae-tbl"><tr><th>Symbol</th><th>Mkt</th><th>Side</th><th>Conf</th><th>R:R</th><th>Verdict</th><th>Why</th></tr>' +
          st.pass.decisions.map(function (d) {
            return '<tr><td><b>' + esc(d.symbol) + '</b></td><td>' + esc(d.market) + '</td><td>' + esc(d.side) + '</td><td>' + fmtNum(d.confidence, 0) + '%</td><td>' + fmtNum(d.rr) + 'R</td>' +
              '<td><span class="ae-verdict ' + (d.allow ? 'ok' : 'no') + '">' + (d.allow ? 'ENTER' + (d.willBeReal ? ' · REAL' : ' · PAPER') : 'SKIP') + '</span></td>' +
              '<td class="ae-why">' + esc(d.reason) + (d.allow ? '' : '') + '</td></tr>';
          }).join('') + '</table>'
        : '') +
      '</div>';
    h += '<div class="ae-card"><div class="ae-card-h">⚙ Active strategies <span class="ae-hint">all exits/safety remain locked</span></div>' +
      '<div class="ae-strat">' + (st.strategies || []).map(function (s) {
        return '<div class="ae-strat-row"><span class="ae-strat-n">' + esc(s.name) + '</span><span class="ae-tag ' + (s.status === 'active' || s.status === 'armed' ? 'on' : 'off') + '">' + esc(String(s.status || '').toUpperCase()) + '</span><small>' + esc(s.detail) + '</small></div>';
      }).join('') + '</div></div>';
    h += '</div>';

    /* market analysis */
    h += '<div class="ae-card"><div class="ae-card-h">🌐 Market analysis &amp; permissions <span class="ae-hint">' +
      (st.connections && st.connections.stocks.marketInfo ? esc('NSE/BSE: ' + ((st.connections.stocks.marketOpen ? 'OPEN' : 'CLOSED') + (st.connections.stocks.marketInfo.reason ? ' — ' + st.connections.stocks.marketInfo.reason : ''))) : '') +
      ' · crypto 24×7 (no new entry after 23:00 IST, auto-close 23:30 IST)</span></div>' +
      '<div class="ae-mkts">' + marketRows(st).map(function (m) {
        var col = m.state === 'live' ? 'var(--grn)' : m.state === 'connected' || m.state === 'paper' ? 'var(--acc)' : m.state === 'blocked' ? 'var(--mut)' : 'var(--mut)';
        var lab = m.state === 'live' ? 'LIVE TRADING' : m.state === 'connected' ? 'CONNECTED · PERMISSION OFF' : m.state === 'paper' ? 'PAPER (no account)' : m.state === 'blocked' ? 'BLOCKED' : 'OFF';
        return '<div class="ae-mkt"><div class="ae-mkt-h"><span>' + esc(m.icon) + ' <b>' + esc(m.label) + '</b></span><span class="ae-tag" style="color:' + col + ';border-color:' + col + ';">' + lab + '</span></div><small>' + esc(m.note) + '</small></div>';
      }).join('') + '</div></div>';

    /* multi-platform account integration hub (real connect flows) */
    h += accountsCard(st);

    /* open positions + executed trades */
    h += '<div class="ae-grid2">';
    h += '<div class="ae-card"><div class="ae-card-h">📌 Open positions <span class="ae-hint">' + p.openCount + ' open · stop-loss always active</span></div>';
    if (!p.open.length) h += '<div class="ae-empty-s">Flat — no open positions. Cash is a position too.</div>';
    else {
      h += '<div style="overflow-x:auto;"><table class="ae-tbl"><tr><th>Symbol</th><th>Mkt</th><th>Side</th><th>Qty</th><th>Entry</th><th>Stop</th><th>Target</th><th>Last</th><th>P&amp;L</th><th>Mode</th></tr>' +
        p.open.map(function (o) {
          return '<tr><td><b>' + esc(o.symbol) + '</b></td><td>' + esc(o.market) + '</td><td>' + esc(o.side) + '</td><td>' + esc(o.qty) + (o.qtyEst ? ' <small>est</small>' : '') + '</td>' +
            '<td>' + fmtNum(o.entry, 2) + '</td><td>' + fmtNum(o.stop, 2) + '</td><td>' + fmtNum(o.target, 2) + '</td><td>' + fmtNum(o.last, 2) + '</td>' +
            '<td style="color:' + pnlColor(o.pnl) + ';"><b>' + sg(o.pnlPct) + '%</b> · ' + (o.pnl > 0 ? '+' : '') + fmtMoney(o.pnl) + '</td>' +
            '<td><span class="ae-tag ' + (o.real ? 'on' : 'off') + '">' + (o.real ? 'REAL' : 'PAPER') + '</span></td></tr>';
        }).join('') + '</table></div>';
    }
    h += '</div>';
    h += '<div class="ae-card"><div class="ae-card-h">🧾 Executed trades <span class="ae-hint">' + ((st.recentClosed || []).length) + ' most recent closes</span></div>';
    if (!(st.recentClosed || []).length) h += '<div class="ae-empty-s">No closed trades recorded yet.</div>';
    else {
      h += '<div style="overflow-x:auto;"><table class="ae-tbl"><tr><th>Time (IST)</th><th>Symbol</th><th>Mkt</th><th>Side</th><th>Result</th><th>P&amp;L</th><th>Mode</th><th>Exit reason</th></tr>' +
        st.recentClosed.map(function (c) {
          return '<tr><td>' + esc(istClock(c.at, true)) + '</td><td><b>' + esc(c.symbol) + '</b></td><td>' + esc(c.market) + '</td><td>' + esc(c.side || '') + '</td>' +
            '<td style="color:' + pnlColor(c.pct) + ';"><b>' + sg(c.pct) + '%</b></td><td style="color:' + pnlColor(c.pnl) + ';">' + (c.pnl > 0 ? '+' : '') + fmtMoney(c.pnl) + '</td>' +
            '<td><span class="ae-tag ' + (c.real ? 'on' : 'off') + '">' + (c.real ? 'REAL' : 'PAPER') + '</span></td><td class="ae-why">' + esc(c.why || '') + '</td></tr>';
        }).join('') + '</table></div>';
    }
    h += '</div></div>';

    /* self-learning */
    h += '<div class="ae-card"><div class="ae-card-h">🧬 Self-learning review <span class="ae-hint">' + esc(lr.note || '') + '</span></div>';
    if (!lr.n) h += '<div class="ae-empty-s">No closed trades yet — the engine runs on hard rules only. Adjustments start after 6 closed trades and can only make it more cautious.</div>';
    else {
      h += '<div class="ae-learn-grid">' +
        '<div><b>' + fmtNum(lr.winRate, 1) + '%</b><small>win rate · ' + lr.n + ' trades</small></div>' +
        '<div><b>' + sg(lr.avgWinPct) + '% / ' + sg(lr.avgLossPct) + '%</b><small>avg win / avg loss</small></div>' +
        '<div><b>' + fmtNum(lr.profitFactor) + '</b><small>profit factor (₹)</small></div>' +
        '<div><b>' + sg(lr.expectancyPct) + '%</b><small>expectancy per trade</small></div>' +
        '<div><b>' + ((lr.adjustments && lr.adjustments.effectiveMinConfidence) != null ? lr.adjustments.effectiveMinConfidence + '%' : fmtNum(st.config.minConfidence, 0) + '%') + '</b><small>effective confidence floor (' + sg(lr.minConfAdjust || 0, 0) + ')</small></div>' +
        '<div><b>' + fmtNum(lr.sizeFactor == null ? 1 : lr.sizeFactor) + '×</b><small>size factor (never &gt; 1)</small></div>' +
        '</div>';
      var mk = lr.mistakes || [];
      if (mk.length) h += '<div class="ae-mistakes">' + mk.map(function (m) {
        var col = m.severity === 'high' ? 'var(--red)' : m.severity === 'med' ? 'var(--org)' : m.severity === 'ok' ? 'var(--grn)' : 'var(--mut)';
        return '<div class="ae-mistake" style="border-left-color:' + col + ';"><b>' + esc(m.code) + '</b> ' + esc(m.text) + '</div>';
      }).join('') + '</div>';
      var gm = lr.byMarket || {};
      if (Object.keys(gm).length) h += '<div class="ae-sub-h">By market</div><table class="ae-tbl"><tr><th>Market</th><th>Trades</th><th>Win rate</th><th>Avg %</th><th>Sum %</th></tr>' +
        Object.keys(gm).map(function (k) { var g = gm[k]; return '<tr><td>' + esc(k) + '</td><td>' + g.n + '</td><td>' + g.winRate + '%</td><td style="color:' + pnlColor(g.avgPct) + ';">' + sg(g.avgPct) + '%</td><td style="color:' + pnlColor(g.sumPct) + ';">' + sg(g.sumPct) + '%</td></tr>'; }).join('') + '</table>';
    }
    h += '</div>';

    /* decision history */
    h += '<div class="ae-card"><div class="ae-card-h">📜 Decision history <span class="ae-hint">' + (st.journalTotal || 0) + ' recorded · every decision with full reasons</span></div>';
    if (!(st.journal || []).length) h += '<div class="ae-empty-s">No decisions recorded yet. The engine records every gate result, control change and risk event.</div>';
    else {
      h += '<div class="ae-journal">' + st.journal.slice(0, 30).map(function (j) {
        var col = actionColor(j.action) === 'var(--mut)' && j.allowed ? 'var(--grn)' : (j.kind === 'gate' ? (j.allowed ? 'var(--grn)' : 'var(--red)') : actionColor(j.action));
        return '<div class="ae-jrow"><div class="ae-jtop"><span class="ae-jt">' + esc(istClock(j.at, true)) + '</span>' +
          '<span class="ae-jact" style="color:' + col + ';border-color:' + col + ';">' + esc(j.action || j.kind) + '</span>' +
          '<b>' + esc(j.title || '') + '</b>' +
          (j.rr != null ? '<span class="ae-jmeta">' + (j.conf != null ? j.conf + '% conf · ' : '') + fmtNum(j.rr) + 'R' + (j.qty != null ? ' · qty ' + j.qty : '') + '</span>' : '') +
          '</div>' + (j.reason ? '<div class="ae-jr">' + esc(j.reason) + '</div>' : '') +
          (j.reasons && j.reasons.length ? '<ul class="ae-jlist">' + j.reasons.slice(0, 6).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + '</div>';
      }).join('') + '</div>';
    }
    h += '</div>';

    h += '<div class="ae-note">' + esc(st.note || '') + ' <b>Risk level:</b> computed from daily loss used, drawdown, open risk and trade count against your configured limits. Not investment advice.</div>';

    box.innerHTML = h;

    /* error row is rendered through the toast element */
    var errEl = _host.querySelector('#aeErr');
    if (errEl) { errEl.textContent = _err || ''; errEl.style.display = _err ? 'block' : 'none'; }
  }

  function onClick(e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-ae-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-ae-act');
    if (_busy) return;
    if (act === 'refresh') { load(true); return; }
    if (act === 'enable') { run(post('/api/autonomous/enable', { enable: true }), 'Auto Trading enabled'); return; }
    if (act === 'disable') { run(post('/api/autonomous/enable', { enable: false }), 'Auto Trading disabled — open positions still managed'); return; }
    if (act === 'consent-on') {
      if (typeof confirm === 'function' && !confirm('Grant explicit consent: allow the AI to place REAL spot/cash orders on your connected broker/exchange accounts inside your configured risk limits? No withdrawals, no leverage, no derivatives. You can revoke this any time.')) return;
      run(post('/api/autonomous/consent', { grant: true }), 'Consent granted — you can now enable Auto Trading'); return;
    }
    if (act === 'consent-off') { run(post('/api/autonomous/consent', { grant: false }), 'Consent revoked — real orders are blocked'); return; }
    if (act === 'emg') {
      if (typeof confirm === 'function' && !confirm('EMERGENCY STOP: immediately disable Auto Trading and close all open positions (real orders where connected)?')) return;
      run(post('/api/autonomous/emergency-stop', { closeAll: true }), 'EMERGENCY STOP activated', true); return;
    }
    if (act === 'emg-clear') { run(post('/api/autonomous/emergency-clear', {}), 'Emergency stop cleared — Auto Trading stays OFF until you enable it'); return; }
    if (act === 'disconnect-stocks') {
      if (typeof confirm === 'function' && !confirm('Disconnect stock broker(s) (Kite + Upstox tokens cleared) and turn OFF stocks permission?')) return;
      run(post('/api/autonomous/disconnect', { market: 'stocks' }), 'Stock broker disconnected'); return;
    }
    if (act === 'disconnect-crypto') {
      if (typeof confirm === 'function' && !confirm('Disconnect crypto exchange (API keys removed from this app) and turn OFF crypto permission?')) return;
      run(post('/api/autonomous/disconnect', { market: 'crypto' }), 'Crypto exchange disconnected'); return;
    }
    if (act === 'eval') { run(post('/api/autonomous/evaluate', {}), 'Fresh evaluation complete'); return; }
    if (act === 'selftest') { runSelfTest(); return; }
    if (act === 'selftest-close') { var tb = _host.querySelector('#aeTest'); if (tb) { tb.style.display = 'none'; tb.innerHTML = ''; } return; }
    if (act === 'toggle-form') { toggleForm(b.getAttribute('data-form')); return; }
    if (act === 'connect-broker') { connectBroker(b.getAttribute('data-broker')); return; }
    if (act === 'save-broker') { saveBrokerKeys(b.getAttribute('data-broker'), b); return; }
    if (act === 'save-crypto') { saveCryptoKeys(b); return; }
    if (act === 'crypto-real') {
      var cOn = b.getAttribute('data-on') === '1';
      if (cOn && typeof confirm === 'function' && !confirm('Allow the crypto engine to place REAL spot BUY/SELL orders on your connected exchange (withdrawals disabled) up to the configured trade size? Still gated by owner consent, Auto Trading ON, risk limits and 23:00/23:30 IST cutoffs. No leverage, no shorts.')) return;
      if (_busy) return;
      _busy = true;
      post('/api/crypto/exchange/auto', { real: cOn }).then(function (r) {
        _busy = false;
        if (r.status === 401) { _authNeeded = true; _st = null; renderDyn(null, true); return; }
        if (!r.ok) { _err = (r.body && (r.body.error || r.body.code)) || ('Request failed (HTTP ' + r.status + ')'); toast(_err, 6000); return; }
        toast(cOn ? 'Crypto REAL auto-trading ON — enter/exit orders will be live on the exchange' : 'Crypto real auto OFF — crypto engine is analysis/paper only');
        load(true);
      }).catch(function (e) { _busy = false; toast('Network error: ' + ((e && e.message) || e), 6000); });
      return;
    }
    if (act === 'perm') {
      var mkt = b.getAttribute('data-market'), on = b.getAttribute('data-on') === '1';
      var body = { markets: {} }; body.markets[mkt] = on;
      run(post('/api/autonomous/config', body), mkt + ' permission ' + (on ? 'ON' : 'OFF')); return;
    }
    if (act === 'save') {
      var body = {}; var bad = '';
      FORM_KEYS.forEach(function (k) {
        var el = _host.querySelector('#aeCfg_' + k); if (!el) return;
        var v = Number(el.value);
        if (!isFinite(v)) { bad = k; return; }
        body[k] = v;
      });
      if (bad) { toast('Enter a valid number for ' + bad); return; }
      run(post('/api/autonomous/config', body), 'Limits saved (hard caps enforced on the server)', false, true); return;
    }
  }
  function run(promise, okMsg, keepBusy, fromForm) {
    _busy = true; _err = '';
    if (!fromForm) { /* re-render switch row disabled state next tick */ }
    promise.then(function (r) {
      _busy = false;
      if (r.status === 401) { _authNeeded = true; _st = null; renderDyn(null, true); return; }
      if (!r.ok) { _err = (r.body && (r.body.error || r.body.code)) || ('Request failed (HTTP ' + r.status + ')'); toast(_err, 6000); if (_st) { syncForm(_st); renderDyn(_st, true); } return; }
      _st = r.body; _authNeeded = false;
      syncForm(_st); renderDyn(_st, true);
      if (okMsg) toast(okMsg);
    }).catch(function (e) {
      _busy = false; _err = 'Network error: ' + ((e && e.message) || e); toast(_err, 6000);
      if (_st) renderDyn(_st, true);
    });
  }

  function load(force) {
    if (!_mounted) return;
    getStatus().then(function (r) {
      if (r.status === 401) { _authNeeded = true; _st = null; _mounted && renderDyn(null, force); return; }
      if (!r.ok || !r.body || !r.body.ok) { _err = (r.body && r.body.error) || ('Status failed (HTTP ' + r.status + ')'); if (_st) return; renderDyn(null, true); return; }
      _err = ''; _authNeeded = false; _st = r.body;
      syncForm(_st);
      /* do not clobber a field the owner is editing */
      var ae = document.activeElement;
      var typing = ae && ae.closest && ae.closest('#aeHost') && /INPUT|TEXTAREA|SELECT/.test(ae.tagName || '');
      if (!typing) renderDyn(_st, force);
    }).catch(function (e) { _err = 'Status error: ' + ((e && e.message) || e); if (_st && !force) return; renderDyn(null, true); });
  }

  function boot() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      _host = document.getElementById('aeHost');
      if (!_host) { if (tries > 60) clearInterval(t); return; }
      clearInterval(t);
      if (!_mounted) { _mounted = true; mountSkeleton(_host); }
      load(true);
      if (_timer) clearInterval(_timer);
      _timer = setInterval(function () {
        var v = (document.body && document.body.dataset) ? document.body.dataset.view : '';
        if (v === 'trade' && document.visibilityState !== 'hidden') load(false);
      }, 4000);
      if (_timer && _timer.unref) _timer.unref();
    }, 600);
    if (t && t.unref) t.unref();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return {
    version: VERSION,
    esc: esc, fmtMoney: fmtMoney, fmtNum: fmtNum, sg: sg, istClock: istClock, timeAgo: timeAgo,
    riskColor: riskColor, pnlColor: pnlColor, actionColor: actionColor, engineLine: engineLine,
    marketRows: marketRows, diffSummary: diffSummary,
    accountsCard: accountsCard, brokerPill: brokerPill,
    selfTest: function () { return CORE && CORE.selfTest ? CORE.selfTest() : null; },
    FORM_KEYS: FORM_KEYS,
    getStatus: function () { return _st; },
    refresh: function () { load(true); },
    _core: CORE || null
  };
});
