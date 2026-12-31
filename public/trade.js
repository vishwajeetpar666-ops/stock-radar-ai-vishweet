/* ====================================================================
   TRADING TAB — one switch, live log, honest limits.

   What this really does:
   - It scans NSE and BSE, asks every AI that has a key, and works out
     entry / stop-loss / target for the best setup.
   - It CANNOT place a real order unless the owner connects their own
     SEBI-registered broker account (Zerodha Kite or Upstox). Without a
     connected broker it writes SIGNALs to the screen instead of
     pretending a trade happened. Money always stays with the broker.
   - No fake balance, no fake fills, no promised profit.
   ==================================================================== */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const T = {
    status: null, auth: null, auto: null, ledger: null, log: [],
    cc: null, ccAt: 0, ccBusy: false, ccMsg: '',
    ai: { providers: [], ready: 0, note: '' },
    upx: null, upxFunds: null, upxPos: null, upxHold: null, upxMsg: '',
    upx2: null, upx2Funds: null, upx2Pos: null, upx2Hold: null, upx2Msg: '',
    crypto: null, cryptoAuto: null, cryptoAt: 0, cryptoMsg: '',
    brain: null, brainAt: 0, aiVotes: null, aiVotesAt: 0, aiVotesFor: '',
    stmtStock: { range: '6y', from: '', to: '', data: null, at: 0, err: '' },
    stmtCrypto: { range: '6y', from: '', to: '', data: null, at: 0, err: '' },
    stmtOpen: false, stmtKind: '',
    fundsMsg: '', fundsAmt: '',
    selfUpd: null, selfUpdAt: 0,
    aiSearch: null, aiSearchBusy: false, aiDebateBusy: false, cryptoDebateBusy: false, aiEvolveBusy: false, aiWorkBusy: false,
    cx: null, cxAt: 0, cxMsg: '', cxMsgBad: false, cxEdit: false, cxBusy: false, cxLast: null, cxPick: '',
    upxSetup: false, upx2Setup: false,
    cxSide: 'BUY', cxType: 'MARKET', cxConfirm: 0, cxCoin: 'BTC',
    refreshing: false, refreshAgain: false, selfRunBusy: false,
    tk: {
      seg: 'EQ', product: 'MIS', side: 'BUY', otype: 'MARKET', q: '', results: [], resultsKey: '',
      sel: null, qty: '1', price: '', trigger: '', ltp: null, ltpAt: 0, ltpFor: '', ltpErr: '', ltpBusy: false,
      busy: false, result: null, err: '', confirmAt: 0, searchTimer: null, searchSeq: 0
    },
    oauth: null,
    busy: false, started: false, timer: null, reauthed: false,
    gateStep: 'login', challenge: '', gateChannels: null, gateNote: '',
    gateFallback: '', gateMobileFallback: '', gateCreds: null, gateExp: 0, gateTimer: null,
    gateStage: 1, gateResChallenge: '', gateResChannels: null, gateResFallback: ''
  };

  const money = n => (n == null || !isFinite(n)) ? '—' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const num = (n, d = 2) => (n == null || !isFinite(n)) ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
  const rs = n => (n == null || !isFinite(n)) ? '—' : (Number(n) >= 0 ? '+₹' : '-₹') + Math.abs(Number(n)).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const pc = (n, d = 2) => (n == null || !isFinite(n)) ? '—' : (Number(n) > 0 ? '+' : '') + Number(n).toFixed(d) + '%';
  const usd = n => (n == null || !isFinite(n)) ? '—' : (Number(n) >= 0 ? '+$' : '-$') + Math.abs(Number(n)).toFixed(2);
  const tm = ms => { try { return new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const istTm = ms => { try { return new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }); } catch (e) { return ''; } };
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const apiGet = u => (typeof api === 'function' ? api(u) : Promise.reject(new Error('app not ready')));

  /* v224: DOM-preserving morph renderer. Reuses existing nodes by data-key / id
     (or same-tag order), keeps <details open>, focused/dirty inputs, <select>
     dropdowns and scroll position intact while live prices update every second. */
  const nodeKey = el => (el && el.dataset && el.dataset.key) || (el && el.id) || '';
  const sameNodeType = (a, b) => a.nodeType === b.nodeType && (a.nodeType !== 1 || a.tagName === b.tagName);
  function morphAttrs(from, to) {
    const fa = from.attributes || [], ta = to.attributes || [];
    for (let i = fa.length - 1; i >= 0; i--) {
      const a = fa[i];
      if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    }
    const focused = document.activeElement === from;
    const dirty = from.dataset && from.dataset.srDirty === '1';
    for (let i = 0; i < ta.length; i++) {
      const a = ta[i];
      const isLiveField = (from.tagName === 'INPUT' || from.tagName === 'SELECT') && (a.name === 'value' || a.name === 'checked' || a.name === 'selected');
      if (isLiveField && (focused || dirty)) continue;
      if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    }
    if (from.tagName === 'INPUT' && !focused && !dirty && from.getAttribute('type') !== 'checkbox' && from.getAttribute('type') !== 'radio') {
      const want = to.getAttribute('value');
      if (want !== null && from.value !== want) from.value = want;
    }
    if (from.tagName === 'SELECT') {
      const w = to.getAttribute('value');
      if (w !== null && !focused && from.value !== w) from.value = w;
    }
    if (from.tagName === 'INPUT' && (from.getAttribute('type') === 'checkbox' || from.getAttribute('type') === 'radio')) {
      const want = to.hasAttribute('checked');
      if (from.checked !== want && !dirty) from.checked = want;
    }
  }
  function morphChildren(from, to) {
    const fc = Array.from(from.childNodes), tc = Array.from(to.childNodes);
    const used = new Set();
    for (let i = 0; i < tc.length; i++) {
      const want = tc[i], key = nodeKey(want);
      let got = null, idx = -1;
      if (key) {
        idx = fc.findIndex((c, j) => !used.has(j) && sameNodeType(c, want) && nodeKey(c) === key);
      }
      if (idx < 0) {
        idx = fc.findIndex((c, j) => !used.has(j) && sameNodeType(c, want) && (!nodeKey(c) || !key));
      }
      if (idx >= 0) {
        used.add(idx); got = fc[idx];
        morphNode(got, want);
        if (from.childNodes[i] !== got) from.insertBefore(got, from.childNodes[i] || null);
      } else {
        from.insertBefore(want.cloneNode(true), from.childNodes[i] || null);
      }
    }
    for (let j = fc.length - 1; j >= 0; j--) if (!used.has(j) && fc[j].parentNode === from) from.removeChild(fc[j]);
  }
  function morphNode(from, to) {
    if (from.nodeType !== to.nodeType) return to.cloneNode(true);
    if (from.nodeType === 3 || from.nodeType === 8) {
      if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
      return from;
    }
    morphAttrs(from, to);
    if (from.tagName === 'SELECT' && document.activeElement === from) return from;
    if (from.tagName === 'INPUT' || from.tagName === 'TEXTAREA') return from;
    if (from.tagName === 'DETAILS' && to.tagName === 'DETAILS' && from.open && !to.hasAttribute('open')) to.setAttribute('open', '');
    morphChildren(from, to);
    return from;
  }
  function paint(el, html) {
    if (!el) return;
    if (el.__srHtml === html) return;
    const tpl = document.createElement('div');
    tpl.innerHTML = html;
    const snapshot = captureInputs(el);
    const kids = Array.from(tpl.childNodes);
    morphChildren(el, tpl);
    restoreInputs(el, snapshot);
    el.__srHtml = html;
  }
  function captureInputs(root) {
    const vals = {};
    root.querySelectorAll('input,select,textarea').forEach(el => { if (el.id) vals[el.id] = el.value; });
    const a = document.activeElement;
    const act = (a && root.contains(a) && a.id) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
    return { vals, act };
  }
  function restoreInputs(root, snap) {
    if (!snap) return;
    root.querySelectorAll('input,select,textarea').forEach(el => {
      if (el.id && snap.vals[el.id] !== undefined && snap.vals[el.id] !== el.value && (el.dataset.srDirty === '1' || document.activeElement !== el)) el.value = snap.vals[el.id];
    });
    if (snap.act) {
      const el = $(snap.act.id);
      if (el && root.contains(el) && document.activeElement !== el) {
        try { el.focus(); if (snap.act.s != null && el.setSelectionRange) el.setSelectionRange(snap.act.s, snap.act.e); } catch (e) { /* ignore */ }
      }
    }
  }
  document.addEventListener('input', e => {
    const el = e.target;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) el.dataset.srDirty = '1';
  }, true);
  document.addEventListener('change', e => {
    const el = e.target;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) el.dataset.srDirty = '1';
  }, true);

  async function post(url, body) {
    let r;
    try {
      r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
    } catch (e) {
      // The free cloud plan wakes on the first request (~30-60s); the connection may fail until then.
      const err = new Error('Cannot reach the server. Check your internet, or wait 30 seconds and try again (the free cloud app may be waking up).');
      err.code = 'NETWORK';
      throw err;
    }
    const j = await r.json().catch(() => ({ error: 'Bad server response' }));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.code = j.code; throw e; }
    return j;
  }

  function flash(text, ok) {
    const el = $('trFlash');
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? 'var(--grn)' : 'var(--red)';
    setTimeout(() => { if (el.textContent === text) { el.textContent = ''; el.style.color = ''; } }, 8000);
  }

  function skeleton() {
    const box = $('trBody');
    if (!box || box.dataset.built === '1') return;
    box.dataset.built = '1';
    box.innerHTML = `
      <div class="tr-card wide" id="trGate">
        <div class="tr-h"><span id="trGateTitle">MOBILE OTP LOGIN</span> <span class="sp"></span><em id="trGateSub">trading tab lock</em></div>
        <div id="trGateBody"></div>
      </div>

      <div class="tr-card wide" id="trStmtBar">
        <div class="tr-stmtbar">
          <button class="tr-btn" id="trStmtOpen" type="button">▤ STATEMENT ▼</button>
          <span class="tr-note">6-year record — Stock Market (stock + option) or Crypto Currency → choose dates → download PDF / Excel.</span>
        </div>
        <div id="trStmtPanel" style="display:none"></div>
      </div>

      <div class="tr-card wide" id="trCC">
        <div class="tr-h">AI TRADER · MISSION CONTROL <span class="sp"></span><span class="tr-pill" id="trCCPill">…</span></div>
        <div class="tr-cc-top" id="trCCControls">
          <button class="tr-cc-switch" id="trCCSwitch" type="button"><span class="tr-cc-dot" id="trCCDot"></span><b id="trCCSwitchTxt">AI AUTONOMOUS TRADING</b></button>
          <div class="tr-cc-modes">
            <button class="tr-mini" id="trCCStocks" type="button">STOCKS + OPTIONS</button>
            <button class="tr-mini" id="trCCCrypto" type="button">CRYPTO</button>
            <span class="tr-cc-sep"></span>
            <button class="tr-mini" data-cc-opt="0" type="button">CASH</button>
            <button class="tr-mini" data-cc-opt="1" type="button">OPTIONS</button>
            <button class="tr-mini" data-cc-opt="mix" type="button">MIX</button>
            <button class="tr-mini" id="trCCBasket" type="button">BASKET</button>
          </div>
          <div class="tr-cc-actions">
            <button class="tr-btn ghost" id="trCCOne" type="button">EXIT LATEST</button>
            <button class="tr-btn stop" id="trCCAll" type="button">CLOSE ALL + STOP</button>
          </div>
        </div>
        <div class="tr-cc-pnl" id="trCCPnl"></div>
        <div class="tr-mission" id="trCCMission"></div>
        <div id="trCCPos"></div>
        <div class="tr-cc-council" id="trCCCouncil"></div>
        <div class="tr-cc-journal" id="trCCJournal"></div>
        <div class="tr-note" id="trCCFlash" style="margin-top:6px"></div>
      </div>

      <div class="tr-card wide" id="trPicks">
        <div class="tr-h">AI WAR ROOM · DAILY GAME PLAN <span class="sp"></span><em>ranked top 5 stocks/options + crypto · real AI votes + quant</em></div>
        <div id="trPicksBody"></div>
      </div>

      <div class="tr-cols" id="trCols">
        <div class="tr-col" id="trStockCol">
          <div class="tr-sec-h"><span class="tr-sec-dot"></span>STOCK MARKET · NSE / BSE</div>

          <div class="tr-card" id="trUpxCard">
            <div class="tr-h">KITE <span class="sp"></span><span class="tr-pill" id="trUpxPill">…</span></div>
            <div id="trUpxBody"></div>
          </div>

          <div class="tr-card" id="trUpx2Card">
            <div class="tr-h">UPSTOX <span class="sp"></span><span class="tr-pill" id="trUpx2Pill">…</span></div>
            <div id="trUpx2Body"></div>
          </div>

          <div class="tr-card" id="trBrokersCard">
            <div class="tr-h">BROKERS <span class="sp"></span><em>Indian broking accounts</em></div>
            <div id="trBrokersBody"></div>
          </div>

          <div class="tr-card" id="trFundsCard">
            <div class="tr-h">AI TRADING FUNDS <span class="sp"></span><em>how much of your broker money the AI may use</em></div>
            <div id="trFundsBody"></div>
          </div>

          <div class="tr-card" id="trMainCard">
            <div class="tr-h">TRADING SETTINGS · CAPITAL &amp; LIMITS <span class="sp"></span><span class="tr-pill" id="trPill">…</span></div>
            <div class="tr-funds" style="margin:0 0 8px">
              <div><span>Mode</span><b id="trModeVal">SIGNAL</b></div>
              <div><span>Market</span><b id="trMktVal">—</b></div>
            </div>
            <div id="trAuthLine" class="tr-day-f" style="margin:0 0 10px"></div>
            <div class="tr-auto-grid" style="margin:0 0 8px">
              <label>Capital (₹) — signal mode / AI limit<input id="trCap" type="number" min="500" step="500" placeholder="e.g. 10000"></label>
              <label>&nbsp;<button class="tr-btn ghost" id="trCapSave" type="button">SET CAPITAL</button></label>
            </div>
            <div class="tr-ai-search">
              <button class="tr-btn ghost" id="trAiSearch" type="button">AI SEARCH · ASK ALL AIs NOW</button>
              <div class="tr-note" id="trAiSearchNote">Every connected AI searches the live scan and picks today's strongest stock, option or crypto idea. Runs by itself while AI TRADE is ON.</div>
            </div>
            <button class="tr-btn tr-switch" id="trSwitch" type="button">AI TRADE ON</button>
            <div class="tr-mode" id="trMode">
              <button type="button" data-opt="0">STOCK</button>
              <button type="button" data-opt="1">CE / PE (OPTIONS)</button>
              <button type="button" data-opt="mix">MIX (STOCK + OPTIONS)</button>
              <button type="button" id="trBasket">BASKET (3)</button>
            </div>
            <div class="tr-actions">
              <button class="tr-btn ghost" id="trStop" type="button">STOP</button>
              <button class="tr-btn stop" id="trKill" type="button">KILL ALL</button>
            </div>
            <div id="trSignal"></div>
            <div class="tr-warn" style="margin-top:9px">
              <b>Honest limit:</b> no system can give 99% profit, 7% every day, or zero loss.
              Options can lose the full premium. Real orders need your own SEBI-registered broker (Kite or Upstox) —
              this app never holds money.
            </div>
            <div class="tr-note" id="trFlash" style="margin-top:7px"></div>
            <div class="tr-note" style="margin-top:6px"><a class="tr-mini" href="/aisetup">AI keys (separate page)</a></div>
          </div>

          <div class="tr-card brain" id="trBrainCard">
            <div class="tr-h">AI BRAIN · LIVE ANALYSIS <span class="sp"></span><span class="tr-pill" id="trBrainPill">…</span></div>
            <div id="trBrainBody"></div>
          </div>

          <div class="tr-card tr-desk" id="trDeskCard">
            <div class="tr-h">LIVE DESK <span class="sp"></span><em>what I am doing now</em></div>
            <div class="tr-now"><span class="tr-dot" id="trDot"></span><b id="trNow">Loading…</b></div>
            <div class="tr-flow" id="trFlow">
              <span data-st="find">Find</span>
              <span data-st="analyse">Analyse</span>
              <span data-st="stop">Stop</span>
              <span data-st="entry">Entry</span>
              <span data-st="track">Track</span>
              <span data-st="exit">Exit</span>
            </div>
            <div class="tr-scan" id="trScanInfo"></div>
            <div id="trDeskPick"></div>
            <div class="tr-desk-log" id="trDeskLog"></div>
            <div class="tr-note" id="trAutoInfo" style="margin-top:6px"></div>
          </div>

          <div class="tr-card" id="trLogCard">
            <div class="tr-h">LIVE ACTIVITY <span class="sp"></span><em>every step on screen</em></div>
            <div class="tr-log" id="trLog"></div>
          </div>
        </div>

        <div class="tr-col crypto" id="trCryptoCol">
          <div class="tr-sec-h"><span class="tr-sec-dot crypto"></span>CRYPTO · LIVE</div>
          <div class="tr-card" id="trCryptoExCard">
            <div class="tr-h">CRYPTO EXCHANGE · REAL SPOT <span class="sp"></span><span class="tr-pill" id="trCxPill">…</span></div>
            <div id="trCxBody"></div>
          </div>
          <div class="tr-card" id="trCryptoCard">
            <div class="tr-h">CRYPTO MARKET <span class="sp"></span><span class="tr-pill" id="trCryptoPill">…</span></div>
            <div id="trCryptoBody"></div>
          </div>
        </div>
      </div>`;
    bind();
  }

  function renderAuth() {
    const a = T.auth || {};
    const line = $('trAuthLine');
    if (!line) return;
    paint(line, a.authenticated
      ? `<span class="tr-pill on">SIGNED IN</span> <button class="tr-mini" data-act="logout" type="button">Logout</button>`
      : `<span class="tr-pill off">NOT SIGNED IN</span> <a class="tr-mini" href="/">LOGIN</a>`);
  }

  function oauthBanner() {
    const o = T.oauth;
    if (!o) return '';
    const name = o.broker === 'kite' ? 'Zerodha Kite' : 'Upstox';
    const savedRedir = o.broker === 'kite'
      ? ((T.upx && T.upx.upstox && T.upx.upstox.redirectUrl) || '')
      : ((T.upx2 && T.upx2.upstox && T.upx2.upstox.redirectUrl) || '');
    const expected = savedRedir || (location.origin + '/api/' + o.broker + '/callback');
    const consoleUrl = o.broker === 'kite' ? 'https://developers.kite.trade' : 'https://account.upstox.com/developer/apps';
    if (o.res === 'ok') {
      return `<div class="tr-oauth ok"><b>${name} connected ✓</b> Your broker login finished on ${name}'s own page. Enter your gate details below once to open Trading — your ${name} account stays connected. Every AI vote and auto trade now uses this account.</div>`;
    }
    if (o.res === 'fail') {
      return `<div class="tr-oauth bad"><b>${name} login did not finish.</b> ${E(o.why || 'Unknown error')}
        <div class="tr-oauth-url">Check in your ${name} app console (<a href="${consoleUrl}" target="_blank" rel="noopener">OPEN CONSOLE ↗</a>):
        1) Redirect URL is exactly <code>${E(expected)}</code> <button class="tr-mini" id="trGateCopyRedir" type="button" data-copy-url="${E(expected)}">COPY</button>
        2) API key &amp; secret pasted here are from the same app
        3) The app is active / subscribed, then press CONNECT again.</div></div>`;
    }
    return `<div class="tr-oauth warn"><b>${name} login was not completed.</b> If you cancelled, press CONNECT again. If you did log in, check that the Redirect URL in your ${name} app is exactly <code>${E(expected)}</code>
      <button class="tr-mini" id="trGateCopyRedir" type="button" data-copy-url="${E(expected)}">COPY</button>
      · <a href="${consoleUrl}" target="_blank" rel="noopener">OPEN ${name.toUpperCase()} CONSOLE ↗</a></div>`;
  }

  /* Trading tab lock: full login (email + mobile + password) and then
     both OTPs before the tab opens. Nothing inside can be clicked
     until this is done. */
  function renderGate() {
    const gate = $('trGate');
    if (!gate) return;
    const authed = !!(T.auth && T.auth.authenticated);
    const locked = !authed || !T.reauthed;
    document.body.dataset.trUnlocked = locked ? '0' : '1';
    gate.style.display = locked ? '' : 'none';
    // v224 PRIVACY: before login the page shows ONLY the login form — no desk
    // status, no profit, no game plan, no AI brain, no technical text at all.
    ['trCC', 'trPicks', 'trCols', 'trMainCard', 'trDeskCard', 'trTicketCard', 'trUpxCard', 'trUpx2Card',
      'trBrokersCard', 'trFundsCard', 'trCryptoCard', 'trCryptoExCard', 'trBrainCard',
      'trLogCard', 'trStmtBar', 'trPicksCard', 'trCCControls'].forEach(id => {
      const el = $(id); if (el) el.style.display = locked ? 'none' : '';
    });
    const trTitle = document.querySelector('#trade .sec-title');
    if (trTitle) trTitle.style.display = locked ? 'none' : '';
    const body = $('trGateBody');
    if (!body || !locked) return;
    const titles = {
      login: ['LOGIN', 'email + mobile + password'],
      otpstart: ['MOBILE OTP ONLY', 'no password needed'],
      otp: ['ENTER OTP', 'verify to open'],
      pass: ['PASSWORD LOGIN', 'trading tab lock'],
      reset: ['RESET PASSWORD', 'mobile OTP verification'],
      email: ['CHANGE EMAIL ID', 'mobile OTP verification']
    };
    const tt = titles[T.gateStep] || titles.login;
    const gt = $('trGateTitle'), gs = $('trGateSub');
    if (gt) gt.textContent = tt[0];
    if (gs) gs.textContent = tt[1];
    const sig = T.gateStep + ':' + (T.gateStage || '') + ':' + (T.challenge || '') + ':' + (authed ? 'a' : 'n') + ':' + (T.oauth ? T.oauth.broker + T.oauth.res + (T.oauth.why || '') : '');
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    if (T.gateStep === 'otp') gateOtpUI(body);
    else if (T.gateStep === 'otpstart') gateOtpStartUI(body, authed);
    else if (T.gateStep === 'pass') gatePassUI(body, authed);
    else if (T.gateStep === 'reset') gateResetUI(body);
    else if (T.gateStep === 'email') gateEmailUI(body);
    else gateLoginUI(body, authed);
    const cp = $('trGateCopyRedir');
    if (cp) cp.addEventListener('click', () => {
      const url = cp.dataset.copyUrl || '';
      const done = () => { cp.textContent = 'COPIED ✓'; setTimeout(() => { cp.textContent = 'COPY'; }, 2500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => { window.prompt('Copy this redirect URL', url); });
      else window.prompt('Copy this redirect URL', url);
    });
    // Smooth return from the broker's own login page: put the cursor in the
    // first gate field. The password + OTP gate is still required.
    if (T.oauth && T.oauth.res === 'ok') {
      const f = $(T.gateStep === 'otp' ? 'trGateOtp' : T.gateStep === 'otpstart' ? 'trGateMobile' : 'trGateEmail');
      if (f) { try { f.focus(); } catch (e) { /* ignore */ } }
    }
  }

  /* ---------- v206: CoinDCX-style mobile OTP gate ---------- */
  function gateCountries() {
    return [['+91', 'India'], ['+1', 'USA'], ['+44', 'UK'], ['+971', 'UAE'], ['+61', 'Australia'], ['+65', 'Singapore'], ['+977', 'Nepal'], ['+92', 'Pakistan'], ['+880', 'Bangladesh'], ['+94', 'Sri Lanka']]
      .map(([v, n]) => `<option value="${v}">${v} ${n}</option>`).join('');
  }
  function gateLoginUI(body, authed) {
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">${authed ? 'To open Trading enter your registered details - the login OTP comes after that.' : 'Login required to use Trading · enter your registered email + mobile, then the OTP.'}</div>
      <label>Email ID<input id="trGateEmail" type="email" placeholder="you@example.com" autocomplete="username"></label>
      <label>Mobile number
        <div class="tr-row"><select id="trGateCc">${gateCountries()}</select><input id="trGateMobile" inputmode="numeric" placeholder="10-digit mobile" autocomplete="tel"></div>
      </label>
      <label>Password<input id="trGatePass" type="password" placeholder="your password" autocomplete="current-password"></label>
      <button class="tr-btn" id="trGateBtn" type="button">LOGIN</button>
      <div class="tr-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
        <button class="tr-mini" id="trGateOtpLink" type="button">Mobile OTP only (no password)</button>
        <button class="tr-mini" id="trGateResetLink" type="button">Forgot password?</button>
        <button class="tr-mini" id="trGateEmailLink" type="button">Change email ID</button>
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateLogin);
    ['trGateEmail', 'trGateMobile', 'trGatePass'].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') gateLogin(); });
    });
    if ( $('trGateMobile') ) { try { $('trGateEmail').focus(); } catch (e) { /* ignore */ } }
    const to = (step) => () => { T.gateStep = step; T.gateStage = 1; renderGate(); };
    $('trGateOtpLink').addEventListener('click', to('otpstart'));
    $('trGateResetLink').addEventListener('click', to('reset'));
    $('trGateEmailLink').addEventListener('click', to('email'));
  }

  /* Mobile-only OTP path (CoinDCX style): no password needed. */
  function gateOtpStartUI(body, authed) {
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">MOBILE OTP ONLY · enter your registered mobile - the login OTP is sent to your email + mobile. No password needed.</div>
      <label>Mobile number
        <div class="tr-row"><select id="trGateCc">${gateCountries()}</select><input id="trGateMobile" inputmode="numeric" placeholder="10-digit mobile" autocomplete="tel"></div>
      </label>
      <button class="tr-btn" id="trGateBtn" type="button">GET OTP</button>
      <div class="tr-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
        <button class="tr-mini" id="trGateBack2" type="button">← Back to login</button>
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateMobileLogin);
    const mob = $('trGateMobile');
    if (mob) mob.addEventListener('keydown', e => { if (e.key === 'Enter') gateMobileLogin(); });
    if (mob) { try { mob.focus(); } catch (e) { /* ignore */ } }
    $('trGateBack2').addEventListener('click', () => { T.gateStep = 'login'; T.gateStage = 1; renderGate(); });
  }

  /* Password login (alternative path) */
  function gatePassUI(body, authed) {
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">${authed ? 'Open Trading with your password.' : 'Log in with your password.'}</div>
      <label>Email<input id="trGateEmail" type="email" autocomplete="username"></label>
      <label>Mobile number
        <div class="tr-row"><select id="trGateCc">${gateCountries()}</select><input id="trGateMobile" inputmode="numeric" placeholder="10-digit mobile" autocomplete="tel"></div>
      </label>
      <label>Password<input id="trGatePass" type="password" autocomplete="current-password"></label>
      <button class="tr-btn" id="trGateBtn" type="button">LOGIN</button>
      <div class="tr-row" style="margin-top:7px;gap:6px;flex-wrap:wrap">
        <button class="tr-mini" id="trGateBack2" type="button">← Back to OTP login</button>
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateLogin);
    ['trGateEmail', 'trGateMobile', 'trGatePass'].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') gateLogin(); });
    });
    $('trGateBack2').addEventListener('click', () => { T.gateStep = 'login'; renderGate(); });
  }

  /* Forgot password: mobile → OTP → new password */
  function gateResetUI(body) {
    const stage = T.gateStage || 1;
    const sms = !!(T.gateResChannels && (T.gateResChannels.sms || T.gateResChannels.mobileEmail));
    const fb = T.gateResFallback || '';
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">FORGOT PASSWORD · enter your registered mobile - the OTP sets a new password.</div>
      <label>Mobile number
        <div class="tr-row"><select id="trGateCc">${gateCountries()}</select><input id="trGateMobile" inputmode="numeric" placeholder="10-digit mobile" autocomplete="tel"></div>
      </label>
      ${stage === 2 ? `
        <label>OTP (email or authenticator)<input id="trGateOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="6 or 7 digits" autocomplete="one-time-code" value="${fb ? E(fb) : ''}"></label>
        ${sms ? '<label>Mobile OTP (SMS / emailed code)<input id="trGateMobileOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="7 digits"></label>' : ''}
        <label>New password<input id="trGateNewPass" type="password" autocomplete="new-password" placeholder="min 8 characters"></label>
      ` : ''}
      ${fb ? `<div class="tr-otp-fb">EMAIL/SMS NOT DELIVERED · OTP<b>${E(fb)}</b></div>` : ''}
      <button class="tr-btn" id="trGateBtn" type="button">${stage === 2 ? 'SET NEW PASSWORD' : 'SEND OTP'}</button>
      <div class="tr-row" style="margin-top:7px;gap:6px;flex-wrap:wrap">
        <button class="tr-mini" id="trGateBack2" type="button">← Back to OTP login</button>
        ${stage === 2 ? '<button class="tr-mini" id="trGateRestart" type="button">Resend OTP</button>' : ''}
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateResetStep);
    $('trGateBack2').addEventListener('click', () => { T.gateStep = 'login'; T.gateStage = 1; renderGate(); });
    const rs = $('trGateRestart');
    if (rs) rs.addEventListener('click', () => { T.gateStage = 1; renderGate(); });
  }

  async function gateResetStep() {
    const err = $('trGateErr');
    const btn = $('trGateBtn');
    if (btn) btn.disabled = true;
    try {
      if ((T.gateStage || 1) === 1) {
        const cc = (($('trGateCc') || {}).value || '+91').replace(/\D/g, '');
        const mobile = ((($('trGateMobile') || {}).value) || '').replace(/\D/g, '');
        if (!mobile) throw new Error('Enter the mobile number.');
        const r = await post('/api/auth/reset/start', { mobile: cc + mobile });
        T.gateResChallenge = r.challenge;
        T.gateResChannels = r.channels || {};
        T.gateResFallback = r.fallbackOtp || '';
        T.gateResNote = r.note || '';
        T.gateStage = 2;
        renderGate();
      } else {
        const otp = (($('trGateOtp') || {}).value || '').trim();
        const mobileOtp = (($('trGateMobileOtp') || {}).value || '').trim();
        const password = ($('trGateNewPass') || {}).value || '';
        if (!/^\d{6,7}$/.test(otp)) throw new Error('Enter the full OTP.');
        if (String(password || '').length < 8) throw new Error('The new password must be at least 8 characters.');
        await post('/api/auth/reset/finish', { challenge: T.gateResChallenge, otp, mobileOtp, password });
        T.gateStep = 'login'; T.gateStage = 1;
        T.gateResChallenge = ''; T.gateResFallback = ''; T.gateResChannels = null;
        renderGate();
        const e2 = $('trGateErr');
        if (e2) { e2.style.color = 'var(--grn)'; e2.textContent = '✓ Password changed! Now log in with your mobile.'; }
      }
    } catch (e) {
      if (err) { err.style.color = 'var(--red)'; err.textContent = e.message; }
      if (btn) btn.disabled = false;
    }
  }

  /* Change email ID: mobile → OTP → new email */
  function gateEmailUI(body) {
    const stage = T.gateStage || 1;
    const sms = !!(T.gateResChannels && (T.gateResChannels.sms || T.gateResChannels.mobileEmail));
    const fb = T.gateResFallback || '';
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">CHANGE EMAIL ID · first verify your registered mobile (OTP), then the new email is set.</div>
      <label>Mobile number
        <div class="tr-row"><select id="trGateCc">${gateCountries()}</select><input id="trGateMobile" inputmode="numeric" placeholder="10-digit mobile" autocomplete="tel"></div>
      </label>
      ${stage === 2 ? `
        <label>OTP (email or authenticator)<input id="trGateOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="6 or 7 digits" autocomplete="one-time-code" value="${fb ? E(fb) : ''}"></label>
        ${sms ? '<label>Mobile OTP (SMS / emailed code)<input id="trGateMobileOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="7 digits"></label>' : ''}
        <label>New email ID<input id="trGateNewEmail" type="email" placeholder="new@email.com"></label>
      ` : ''}
      ${fb ? `<div class="tr-otp-fb">EMAIL/SMS NOT DELIVERED · OTP<b>${E(fb)}</b></div>` : ''}
      <button class="tr-btn" id="trGateBtn" type="button">${stage === 2 ? 'CHANGE EMAIL NOW' : 'SEND OTP'}</button>
      <div class="tr-row" style="margin-top:7px;gap:6px;flex-wrap:wrap">
        <button class="tr-mini" id="trGateBack2" type="button">← Back to OTP login</button>
        ${stage === 2 ? '<button class="tr-mini" id="trGateRestart" type="button">Resend OTP</button>' : ''}
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateEmailStep);
    $('trGateBack2').addEventListener('click', () => { T.gateStep = 'login'; T.gateStage = 1; renderGate(); });
    const rs = $('trGateRestart');
    if (rs) rs.addEventListener('click', () => { T.gateStage = 1; renderGate(); });
  }

  async function gateEmailStep() {
    const err = $('trGateErr');
    const btn = $('trGateBtn');
    if (btn) btn.disabled = true;
    try {
      if ((T.gateStage || 1) === 1) {
        const cc = (($('trGateCc') || {}).value || '+91').replace(/\D/g, '');
        const mobile = ((($('trGateMobile') || {}).value) || '').replace(/\D/g, '');
        if (!mobile) throw new Error('Enter the mobile number.');
        const r = await post('/api/auth/email/start', { mobile: cc + mobile });
        T.gateResChallenge = r.challenge;
        T.gateResChannels = r.channels || {};
        T.gateResFallback = r.fallbackOtp || '';
        T.gateStage = 2;
        renderGate();
      } else {
        const otp = (($('trGateOtp') || {}).value || '').trim();
        const mobileOtp = (($('trGateMobileOtp') || {}).value || '').trim();
        const newEmail = (($('trGateNewEmail') || {}).value || '').trim();
        if (!/^\d{6,7}$/.test(otp)) throw new Error('Enter the full OTP.');
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) throw new Error('Enter a valid new email (example@email.com).');
        await post('/api/auth/email/finish', { challenge: T.gateResChallenge, otp, mobileOtp, newEmail });
        T.gateStep = 'login'; T.gateStage = 1;
        T.gateResChallenge = ''; T.gateResFallback = ''; T.gateResChannels = null;
        renderGate();
        const e2 = $('trGateErr');
        if (e2) { e2.style.color = 'var(--grn)'; e2.textContent = '✓ Email changed! Now log in with your mobile.'; }
      }
    } catch (e) {
      if (err) { err.style.color = 'var(--red)'; err.textContent = e.message; }
      if (btn) btn.disabled = false;
    }
  }

  /* Mobile OTP login (CoinDCX style): mobile → OTP → session */
  async function gateMobileLogin() {
    const err = $('trGateErr');
    const cc = (($('trGateCc') || {}).value || '+91').replace(/\D/g, '');
    const mobile = ((($('trGateMobile') || {}).value) || '').replace(/\D/g, '');
    if (!mobile) { if (err) err.textContent = 'Enter the mobile number.'; return; }
    const btn = $('trGateBtn');
    if (btn) btn.disabled = true;
    try {
      const creds = { mobile: cc + mobile };
      const r = await post('/api/auth/otp/start', creds);
      T.gateCreds = creds;   // kept in memory for resend
      T.challenge = r.challenge;
      T.gateChannels = r.channels || {};
      T.gateNote = r.note || '';
      T.gateFallback = r.fallbackOtp || '';
      T.gateMobileFallback = r.fallbackMobileOtp || '';
      T.gateExp = Date.now() + 10 * 60 * 1000;
      T.gateStep = 'otp';
      renderGate();
    } catch (e) {
      if (err) err.textContent = e.message;
      if (btn) btn.disabled = false;
    }
  }

  function gateOtpUI(body) {
    const sms = !!(T.gateChannels && T.gateChannels.sms);
    const mobileEmailed = !!(T.gateChannels && T.gateChannels.mobileEmail);
    const showMobile = sms || mobileEmailed || !!T.gateMobileFallback;
    const fb = T.gateFallback || '';
    const otpLabel = sms ? 'Email OTP' : (T.gateChannels && T.gateChannels.email ? 'Email OTP (check your inbox)' : 'OTP (email or authenticator)');
    const mobileLabel = sms ? 'Mobile OTP (SMS)' : mobileEmailed ? 'Mobile code (sent to your EMAIL)' : 'Mobile OTP (shown on screen)';
    body.innerHTML = `
      ${oauthBanner()}
      <div class="tr-note" style="margin-bottom:8px">${E(T.gateNote || 'Enter the OTPs.')}</div>
      ${mobileEmailed ? `<div class="tr-otp-fb" style="border-color:var(--acc)">SMS unavailable · the MOBILE code was emailed to your registered email (subject “mobile verification code”).</div>` : ''}
      ${fb ? `<div class="tr-otp-fb">EMAIL/SMS NOT DELIVERED · OTP<b>${E(fb)}</b></div>` : ''}
      ${!sms && !mobileEmailed && T.gateMobileFallback ? `<div class="tr-otp-fb">MOBILE OTP NOT DELIVERED · OTP<b>${E(T.gateMobileFallback)}</b></div>` : ''}
      <label>${otpLabel}<input id="trGateOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="6 or 7 digits" autocomplete="one-time-code" value="${fb ? E(fb) : ''}"></label>
      ${showMobile ? '<label>' + mobileLabel + '<input id="trGateMobileOtp" class="tr-otp" inputmode="numeric" maxlength="7" placeholder="7 digits"' + (T.gateMobileFallback ? ' value="' + E(T.gateMobileFallback) + '"' : '') + '></label>' : ''}
      <button class="tr-btn" id="trGateBtn" type="button">VERIFY &amp; OPEN</button>
      <div class="tr-row" style="margin-top:7px;gap:6px;align-items:center">
        <button class="tr-mini" id="trGateResend" type="button">Resend OTP</button>
        <button class="tr-mini" id="trGateBack" type="button">Back to login</button>
        <a class="tr-mini" href="/mailsetup" target="_blank" rel="noopener" style="text-decoration:none">Email / SMS OTP setup</a>
        <span class="tr-otp-exp" id="trGateExp"></span>
      </div>
      <div class="tr-note" id="trGateErr" style="color:var(--red)"></div>`;
    $('trGateBtn').addEventListener('click', gateVerify);
    $('trGateResend').addEventListener('click', gateResend);
    $('trGateBack').addEventListener('click', () => {
      clearInterval(T.gateTimer);
      T.gateStep = 'login'; T.challenge = ''; T.gateChannels = null; T.gateNote = ''; T.gateFallback = '';
      renderGate();
    });
    ['trGateOtp', 'trGateMobileOtp'].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') gateVerify(); });
    });
    clearInterval(T.gateTimer);
    const tick = () => {
      const el = $('trGateExp');
      if (!el) { clearInterval(T.gateTimer); return; }
      const left = Math.max(0, Math.round((T.gateExp - Date.now()) / 1000));
      el.textContent = left ? ('OTP valid ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')) : 'OTP expired · Resend';
      el.style.color = left ? '' : 'var(--red)';
    };
    T.gateTimer = setInterval(tick, 1000);
    tick();
  }

  async function gateLogin() {
    const err = $('trGateErr');
    const email = (($('trGateEmail') || {}).value || '').trim();
    const cc = (($('trGateCc') || {}).value || '+91').replace(/\D/g, '');
    const mobile = ((($('trGateMobile') || {}).value) || '').replace(/\D/g, '');
    const password = ($('trGatePass') || {}).value || '';
    if (!email || !mobile || !password) { if (err) err.textContent = 'Fill email, mobile and password.'; return; }
    const btn = $('trGateBtn');
    if (btn) btn.disabled = true;
    try {
      const creds = { email, mobile: cc + mobile, password };
      const r = await post('/api/auth/login', creds);
      T.gateCreds = creds;   // memory only (for resend), never saved
      T.challenge = r.challenge;
      T.gateChannels = r.channels || {};
      T.gateNote = r.note || '';
      T.gateFallback = r.fallbackOtp || '';
      T.gateMobileFallback = r.fallbackMobileOtp || '';
      T.gateExp = Date.now() + 10 * 60 * 1000;
      T.gateStep = 'otp';
      renderGate();
    } catch (e) {
      if (err) err.textContent = e.message;
      if (btn) btn.disabled = false;
    }
  }

  async function gateResend() {
    const err = $('trGateErr');
    if (!T.gateCreds) { if (err) err.textContent = 'Go back and enter your details again.'; return; }
    const btn = $('trGateResend');
    if (btn) btn.disabled = true;
    try {
      // v206: mobile-only creds → /api/auth/otp/start; password creds → /api/auth/login
      const r = T.gateCreds.password
        ? await post('/api/auth/login', T.gateCreds)
        : await post('/api/auth/otp/start', { mobile: T.gateCreds.mobile });
      T.challenge = r.challenge;
      T.gateChannels = r.channels || {};
      T.gateNote = r.note || '';
      T.gateFallback = r.fallbackOtp || '';
      T.gateMobileFallback = r.fallbackMobileOtp || '';
      T.gateExp = Date.now() + 10 * 60 * 1000;
      renderGate();
    } catch (e) {
      if (err) err.textContent = e.message;
      if (btn) btn.disabled = false;
    }
  }

  async function gateVerify() {
    const err = $('trGateErr');
    const otp = (($('trGateOtp') || {}).value || '').trim();
    const mobileOtp = (($('trGateMobileOtp') || {}).value || '').trim();
    if (!/^\d{6,7}$/.test(otp)) { if (err) err.textContent = 'Enter the 6-digit authenticator code or 7-digit email OTP.'; return; }
    const btn = $('trGateBtn');
    if (btn) btn.disabled = true;
    try {
      await post('/api/auth/verify', { challenge: T.challenge, otp, mobileOtp });
      T.reauthed = true;
      const oa = T.oauth;
      T.oauth = null;
      if (oa && oa.res === 'ok') {
        if (oa.broker === 'kite') T.upxMsg = 'Kite connected ✓ — your Zerodha account is linked.';
        else T.upx2Msg = 'Upstox connected ✓ — your Upstox account is linked.';
      }
      T.challenge = ''; T.gateStep = 'login'; T.gateChannels = null; T.gateNote = '';
      T.gateFallback = ''; T.gateCreds = null;
      clearInterval(T.gateTimer);
      await refresh(true);
    } catch (e) {
      if (err) err.textContent = e.message + (/expired|start again/i.test(e.message) ? ' → press Resend OTP.' : '');
      if (btn) btn.disabled = false;
    }
  }

  const optLine = (sig, real) => {
    if (!sig.opt) return '';
    return `<div class="tr-pick-m"><span>${E(sig.opt.type)} <b>${sig.opt.strike}</b></span><span>expiry <b>${E(sig.opt.expiry)}</b></span><span>lot <b>${sig.opt.lotSize}</b></span>${real && real.opt ? `<span>premium <b>₹${num(real.lastPremium || real.entry)}</b></span><span>opt move <b style="color:${(sig.optPct || 0) >= 0 ? 'var(--grn)' : 'var(--red)'}">${(sig.optPct || 0) > 0 ? '+' : ''}${num(sig.optPct || 0)}%</b></span>` : ''}</div>`;
  };

  function renderMain() {
    const a = T.auto || {};
    const s = T.status || {};
    const authed = !!(T.auth && T.auth.authenticated);
    const pill = $('trPill'), sw = $('trSwitch');
    if (!pill || !sw) return;
    const cc = T.cc;
    const ccOn = !!(cc && cc.center && cc.center.master);
    pill.className = 'tr-pill ' + (ccOn ? 'on' : (a.halted ? 'warn' : 'off'));
    pill.textContent = ccOn ? 'CENTER ON' : a.halted ? 'HALTED' : 'OFF';
    sw.textContent = ccOn ? 'AI TRADE ON ✓ (command center at top)' : 'AI TRADE ON';
    sw.disabled = !authed || !!T.busy || T.ccBusy;
    sw.title = authed ? 'Or use the big switch on the AI TRADER COMMAND CENTER above.' : 'Login first';
    const sb = $('trAiSearch');
    if (sb) {
      sb.disabled = !authed || !!T.busy || T.aiSearchBusy;
      sb.textContent = T.aiSearchBusy ? 'AI SEARCH RUNNING… (up to 25s)' : 'AI SEARCH · ASK ALL AIs NOW';
      sb.title = authed ? '' : 'Login first';
    }
    const sn = $('trAiSearchNote');
    if (sn) {
      const s = T.aiSearch;
      if (s && s.best) {
        const okN = (s.providers || []).filter(p => p.ok).length;
        paint(sn, 'Last AI search <b>' + tm(s.at) + '</b> · ' + (s.available ? okN + ' AI voter' + (okN > 1 ? 's' : '') : 'built-in quant engine only (no AI keys)') +
          ' → BEST: <b>' + E(s.best.symbol) + ' ' + E(s.best.decision === 'LONG' ? 'LONG' : 'SHORT') + '</b> · ' + E(String(s.best.conf || 0)) + '% quant' +
          (s.best.consensus ? ' · AI says ' + E(s.best.consensus.view) + ' ' + E(String(s.best.consensus.confidence)) + '%' : '') +
          ' — full list in AI BRAIN below.');
      } else if (s) {
        sn.textContent = 'Last AI search ' + tm(s.at) + ': no clean candidate right now. ' + (s.note || '');
      } else {
        sn.textContent = "Every connected AI searches the live scan and picks today's strongest stock, option or crypto idea. Runs by itself while AI TRADE is ON.";
      }
      const aiCfg = ((T.brain && T.brain.ai) || []).filter(x => x.configured);
      const noAi = (s && s.available === false) || (T.brain && Array.isArray(T.brain.ai) && T.brain.ai.length && !aiCfg.length);
      if (noAi) { sn.innerHTML += ' <a class="tr-mini" href="/aisetup" target="_blank" rel="noopener">ADD AI KEY (FREE) →</a>'; sn.__srHtml = sn.innerHTML; }
    }
    const optMode = a.opt === 'mix' ? 'mix' : a.opt ? '1' : '0';
    document.querySelectorAll('#trMode button[data-opt]').forEach(b => {
      b.classList.toggle('on', b.dataset.opt === optMode);
      b.disabled = !authed || !!T.busy;
    });
    const bk = $('trBasket');
    if (bk) {
      bk.classList.toggle('on', !!a.basket);
      bk.textContent = a.basket ? 'BASKET (' + (a.maxOpen || 3) + ') ✓' : 'BASKET (3)';
      bk.disabled = !authed || !!T.busy;
    }
    $('trStop').disabled = !authed || !!T.busy;
    $('trKill').disabled = !authed || !!T.busy;

    const mode = s.mode === 'live' ? 'LIVE · ' + String(s.brokerLabel || (s.broker === 'upstox' ? 'UPSTOX' : 'KITE')).toUpperCase() : 'SIGNAL ONLY';
    const el = $('trSignal');
    if (el) {
      const sig = a.openSignal;
      const positions = Array.isArray(a.positions) && a.positions.length ? a.positions : (sig ? [sig] : []);
      const pl = a.pnl || { realized: a.realizedPnl || 0, unrealized: 0, total: a.realizedPnl || 0, pct: 0, wins: 0, losses: 0, base: a.capital || 0, invested: 0, openCount: positions.length, lossCapRs: 0, targetRs: 0 };
      const tot = Number(pl.total) || 0;
      const ct = Array.isArray(a.closedTrades) ? a.closedTrades : [];
      const aiLimit = Number(a.capital) || Number(pl.base) || 0;
      const invNow = Number(pl.invested) || 0;
      const curValAll = invNow + (Number(pl.unrealized) || 0);
      const cashLeft = Math.max(0, aiLimit - invNow);
      const winsArr = ct.filter(x => (Number(x.pnl) || 0) > 0);
      const lossArr = ct.filter(x => (Number(x.pnl) || 0) < 0);
      const bestT = ct.slice().sort((x, y) => (Number(y.pnl) || 0) - (Number(x.pnl) || 0))[0];
      const worstT = ct.slice().sort((x, y) => (Number(x.pnl) || 0) - (Number(y.pnl) || 0))[0];
      const avgWin = winsArr.length ? winsArr.reduce((s, x) => s + (Number(x.pnl) || 0), 0) / winsArr.length : 0;
      const avgLoss = lossArr.length ? lossArr.reduce((s, x) => s + (Number(x.pnl) || 0), 0) / lossArr.length : 0;
      const winRate = ct.length ? Math.round(winsArr.length / ct.length * 100) : 0;
      const pnlBlock = `<div class="tr-pnl">
          <div class="tr-pnl-main ${tot >= 0 ? 'up' : 'down'}">
            <em>TODAY'S PROFIT / LOSS (STOCK + OPTION)</em>
            <b>${rs(tot)}</b>
            <span>${pc(pl.pct)} on ₹${num(pl.base || a.capital || 0, 0)} starting capital</span>
          </div>
          <div class="tr-pnl-cells">
            <div class="tr-pnl-c ${(pl.realized || 0) >= 0 ? 'up' : 'down'}"><em>PROFIT BOOKED (closed)</em><b>${rs(pl.realized)}</b><span>${pl.wins || 0} win · ${pl.losses || 0} loss</span></div>
            <div class="tr-pnl-c ${(pl.unrealized || 0) >= 0 ? 'up' : 'down'}"><em>OPEN (running)</em><b>${rs(pl.unrealized)}</b><span>${pl.openCount || 0} open · ₹${num(pl.invested || 0, 0)} in</span></div>
            <div class="tr-pnl-c"><em>TODAY'S LIMITS</em><b class="up">${rs(pl.targetRs || 0)}</b><span class="down">${rs(-(Number(pl.lossCapRs) || 0))} loss cap</span></div>
          </div>
        </div>
        <div class="tr-pnl-sum">
          <span>CAPITAL USED: <b>₹${num(invNow, 2)}</b> in <b>${pl.openCount || 0}</b> position${(pl.openCount || 0) === 1 ? '' : 's'}</span>
          <span>CURRENT VALUE: <b>₹${num(curValAll, 2)}</b></span>
          <span>AI LIMIT: <b>₹${num(aiLimit, 2)}</b> · CASH LEFT: <b>₹${num(cashLeft, 2)}</b></span>
        </div>
        ${ct.length ? `<div class="tr-pnl-sum">
          <span>BEST TRADE: <b class="up">${E(bestT.symbol)} ${rs(bestT.pnl)}</b></span>
          <span>WORST TRADE: <b class="down">${E(worstT.symbol)} ${rs(worstT.pnl)}</b></span>
          <span>AVG WIN: <b class="up">${rs(avgWin)}</b> · AVG LOSS: <b class="down">${rs(avgLoss)}</b></span>
          <span>WIN RATE: <b>${winRate}%</b></span>
        </div>` : ''}`;
      const closedBlock = `<div class="tr-closed">
          <div class="tr-closed-h">BOOKED TODAY — PROFIT / LOSS PER TRADE</div>
          ${ct.length ? ct.map(x => `<div class="tr-closed-row">
            <span class="tr-closed-sym"><b>${E(x.symbol)}</b>${x.opt ? ' <em>OPT</em>' : ''} <span class="side ${x.side === 'LONG' ? 'long' : 'short'}">${E(x.side)}</span></span>
            <span class="${(Number(x.pnl) || 0) >= 0 ? 'up' : 'down'}"><b>${rs(x.pnl)}</b> (${pc(x.pct)})</span>
            <time>${tm(x.at)}</time>
          </div>`).join('') : '<div class="tr-note" style="margin-top:3px">No trade closed yet today. When a trade exits (target / stop / profit lock / rotation), its exact ₹ profit or loss appears here.</div>'}
        </div>`;
      paint(el, !authed
        ? `<div class="tr-empty">Login to use the trading tab.</div>`
        : `${pnlBlock}
           <div class="tr-note" style="margin-top:8px">
             ${a.on ? 'FULL AUTO: the AI decides entry, stop, target, exit and size by itself — you do not need to press anything. It scans NSE + BSE, checks every indicator, news, sector, market regime and Vishwajeet levels, and keeps trading day after day until you press STOP.' : a.halted ? 'Stopped: ' + E(a.haltReason || 'limit hit') + '.' : 'Switch is OFF.'}
             Signals today: <b>${a.signalsToday || 0}</b> · closed: <b>${a.tradesClosed || 0}</b>.
             ${a.basket ? 'Basket mode: up to ' + (a.maxOpen || 3) + ' stocks at once, capital split equally.' : ''}
             ${a.rotate !== false ? 'Rotation ON: when a trade closes (target / stop / profit lock / no momentum in 30 min), the freed slot is refilled with the next strong pick automatically.' : ''}
             ${a.marketOpen ? '' : (a.marketInfo && a.marketInfo.reason ? 'Market is closed — ' + E(a.marketInfo.reason) + ', so it waits.' : 'Market is closed, so it waits.')}
             ${!s.connected ? `<div style="margin-top:6px"><button class="tr-mini" type="button" data-goto-brokers="1">CONNECT BROKER (KITE / UPSTOX) →</button></div>` : ''}
           </div>
           ${closedBlock}
           ${positions.map(sig => {
             const optReal = !!(sig.real && sig.real.opt);
             const long = sig.side === 'LONG';
             const entryPx = Number(sig.entry) || 0;
             const tgtPx = Number(sig.t2 || sig.t1) || 0;
             const stopPx = Number(sig.stop) || 0;
             const inv = Number(sig.invested) || (Number(sig.qty) || 0) * entryPx;
             const tgtPct = (!optReal && entryPx > 0 && tgtPx > 0) ? ((long ? (tgtPx - entryPx) : (entryPx - tgtPx)) / entryPx) * 100 : null;
             const stopPct = (!optReal && entryPx > 0 && stopPx > 0) ? ((long ? (stopPx - entryPx) : (entryPx - stopPx)) / entryPx) * 100 : null;
             const lock = Number(sig.lockPct) || 0;
             const peakPct = Number(sig.peakPct) || 0;
             const lockTxt = lock > 0
               ? 'LOCKED at +' + num(lock) + '% (peak +' + num(peakPct) + '%) — auto exit if profit falls back to +' + num(lock) + '%'
               : 'AUTO BOOK AT +7% PROFIT — as soon as this trade is up +7%, it books automatically and the slot moves to the next pick. Before that, trailing exit starts after peak +0.5% (35% give-back, 25% once peak is +3.5%).';
             const profitAt7 = inv * 0.07;
             const profitAtTgt = (!optReal && tgtPct != null) ? inv * tgtPct / 100 : null;
             const lossTxt = optReal
               ? 'Disaster stop at ₹' + num(sig.real.slTrigger || (Number(sig.real.entry) * 0.75)) + ' premium (−25%) · most you can lose ≈ ₹' + num(inv * 0.25, 0) + ' (premium paid)'
               : (entryPx > 0 && stopPx > 0
                 ? 'Hard stop at ₹' + num(stopPx) + (stopPct != null ? ' (' + pc(stopPct) + ')' : '') + ' — auto exit, max loss on this trade ≈ ' + rs(-Math.abs(inv * (stopPct || 0) / 100))
                 : 'Hard stop order is placed with the broker');
             const tgtTxt = (tgtPx > 0 ? (optReal ? 'Underlying target ₹' : 'Target ₹') + num(tgtPx) + (tgtPct != null ? ' (' + pc(tgtPct) + ')' : '') + ' — auto books when hit' : 'Target follows the trend');
             const isOpt = !!(sig.opt || (sig.real && sig.real.opt));
             const curVal = optReal
               ? (Number(sig.qty) || 0) * (Number(sig.real.lastPremium) || Number(sig.real.entry) || 0)
               : inv * (1 + (Number(sig.pnlPct) || 0) / 100);
             const qtyLabel = optReal
               ? (sig.qty + ' qty (' + (sig.lots || 1) + ' lot' + ((sig.lots || 1) > 1 ? 's' : '') + (sig.lotSize ? ' × ' + sig.lotSize : '') + ')')
               : (sig.qty + (isOpt ? ' units' : ' shares'));
             return `<div class="tr-pick" style="margin-top:8px">
             <div class="tr-pick-h"><b>${E(sig.symbol)}</b><span class="ex">${E(sig.exchange)}</span>
               <span class="side ${sig.side === 'LONG' ? 'long' : 'short'}">${E(sig.side)}</span>
               <span class="tr-pill ${sig.real ? 'on' : 'warn'}" style="margin-left:auto">${sig.real ? String(s.brokerLabel || 'KITE').toUpperCase() + ' LIVE' : 'NO ORDER SENT'}</span></div>
             ${optLine(sig, sig.real)}
             <div class="tr-pos">
               <div class="tr-pos-r"><span>INVESTED <b>₹${num(inv, 2)}</b></span><span>QTY <b>${E(qtyLabel)}</b></span><span>BUY <b>₹${num(sig.entry)}</b></span></div>
               <div class="tr-pos-r"><span>NOW <b>₹${num(sig.last || sig.entry)}</b></span><span>STOP <b class="down">₹${num(stopPx)}${stopPct != null ? ' (' + pc(stopPct) + ')' : ''}</b></span><span>TARGET <b class="up">₹${num(tgtPx)}${tgtPct != null ? ' (' + pc(tgtPct) + ')' : ''}</b></span></div>
               <div class="tr-pos-r"><span>VALUE <b>₹${num(curVal, 2)}</b></span><span>P&amp;L <b class="${(Number(sig.pnlRs) || 0) >= 0 ? 'up' : 'down'}">${rs(sig.pnlRs || 0)} (${pc(sig.pnlPct || 0)})</b></span><span>PEAK <b>${sig.peak ? '₹' + num(sig.peak) : '—'}${sig.peakPct != null ? ' (' + pc(sig.peakPct) + ')' : ''}</b></span></div>
               <div class="tr-pos-r"><span>AT +7% BOOK <b class="up">+₹${num(profitAt7, 2)}</b></span>${profitAtTgt != null ? `<span>AT TARGET <b class="up">+₹${num(profitAtTgt, 2)} (${pc(tgtPct)})</b></span>` : ''}<span>CONF <b>${sig.conf == null ? '—' : sig.conf + '%'}</b></span><span>${tm(sig.at)}</span></div>
             </div>
             <div class="tr-rules">
               <span class="tr-rule up">AUTO BOOK +7%</span>
               <span class="tr-rule">TRAIL +0.5% PEAK</span>
               <span class="tr-rule ${peakPct >= 3 ? 'up' : ''}">${peakPct >= 3 ? 'BREAKEVEN ARMED' : 'BREAKEVEN +3%'}</span>
               <span class="tr-rule down">STOP ₹${num(stopPx)}</span>
               <span class="tr-rule">NO OVERNIGHT · 15:08 IST</span>
               ${(() => { const av = Array.isArray(sig.aiVotes) ? sig.aiVotes : []; if (!av.length) return ''; const want = sig.side === 'LONG' ? 'BUY' : 'SELL'; const yes = av.filter(v => v.view === want).length; return `<span class="tr-rule ${yes ? 'up' : ''}">AI ${yes}/${av.length} CONFIRM</span>`; })()}
               ${lock > 0 ? `<span class="tr-rule up">LOCKED +${num(lock)}%</span>` : ''}
               ${optReal && sig.optPct != null ? `<span class="tr-rule">OPT ${pc(sig.optPct)}</span>` : ''}
             </div>
             <div class="tr-actions" style="margin-top:6px">
               <button class="tr-btn stop" type="button" data-exit="${E(sig.symbol)}">BOOK PROFIT / EXIT NOW</button>
             </div>
           </div>`;
           }).join('')}
           <div class="tr-note" style="margin-top:7px">${E(s.note || '')}</div>`);
    }

    $('trModeVal').textContent = mode;
    $('trModeVal').style.color = 'var(--org)';
    const minfo = s.marketInfo || {};
    const mshort = minfo.short || (s.marketOpen ? 'OPEN' : 'CLOSED');
    $('trMktVal').textContent = mshort;
    $('trMktVal').style.color = s.marketOpen ? 'var(--grn)' : 'var(--org)';
    $('trMktVal').title = minfo.reason || (s.marketOpen ? 'NSE/BSE open · 09:15–15:30 IST' : 'Market is closed');
  }

  function renderLog() {
    const el = $('trLog');
    if (!el) return;
    if (!T.log.length) { paint(el, `<div class="tr-empty">No activity yet.</div>`); return; }
    paint(el, T.log.slice(0, 40).map(l => {
      const txt = l.text || '';
      const bad = /FAIL|HALT|BLOCK|NO ORDER|disabled/i.test(txt);
      const ok = /ENTRY|EXIT|SIGNAL|AUTO ON|ON\b/i.test(txt) && !bad;
      return `<div class="tr-log-row ${bad ? 'bad' : ok ? 'ok' : ''}"><time>${tm(l.at)}</time><span>${E(txt)}</span></div>`;
    }).join(''));
  }

  function renderDesk() {
    const a = T.auto || {};
    const stage = a.stage || { key: 'off', text: 'Switch is OFF. Press AI TRADE ON.' };
    const now = $('trNow'), dot = $('trDot');
    if (now) now.textContent = stage.text;
    if (dot) dot.className = 'tr-dot ' + (stage.key === 'track' ? 'run' : stage.key === 'scan' ? 'scan' : stage.key === 'wait' || stage.key === 'halted' ? 'warn' : '');
    const at = stage.key === 'scan' ? 1 : stage.key === 'track' ? 4 : -1;
    document.querySelectorAll('#trFlow span').forEach((el, i) => {
      el.classList.toggle('on', i === at);
      el.classList.toggle('done', at >= 0 && i < at);
    });
    const pick = $('trDeskPick');
    const sig = a.openSignal;
    if (pick) {
      paint(pick, sig ? `<div class="tr-pick" style="margin-top:8px">
          <div class="tr-pick-h"><b>${E(sig.symbol)}</b><span class="ex">${E(sig.exchange)}</span>
            <span class="side ${sig.side === 'LONG' ? 'long' : 'short'}">${E(sig.side)}</span></div>
          <div class="tr-pick-m"><span>entry <b>₹${num(sig.entry)}</b></span><span>stop <b>₹${num(sig.stop)}</b></span><span>target <b>₹${num(sig.t2 || sig.t1)}</b></span></div>
          ${optLine(sig, sig.real)}
          <div class="tr-pick-m"><span>last <b>₹${num(sig.last || sig.entry)}</b></span><span>move <b style="color:${(sig.pnlPct || 0) >= 0 ? 'var(--grn)' : 'var(--red)'}">${pc(sig.pnlPct || 0)}</b></span><span>peak <b>${sig.peak ? '₹' + num(sig.peak) : '—'}</b></span>${sig.lockPct ? `<span>profit lock <b style="color:var(--grn)">+${num(sig.lockPct)}%</b></span>` : ''}</div>
          <div class="tr-pick-pnl ${(Number(sig.pnlRs) || 0) >= 0 ? 'up' : 'down'}"><em>${(Number(sig.pnlRs) || 0) >= 0 ? 'RUNNING PROFIT' : 'RUNNING LOSS'}</em><b>${rs(sig.pnlRs || 0)}</b><span>${pc(sig.pnlPct || 0)} on ₹${num(sig.invested || 0, 0)}</span></div>
          <div class="tr-note" style="margin-top:4px">Profit lock: ${sig.lockPct ? '<b style="color:var(--grn)">LOCKED +' + num(sig.lockPct) + '%</b>' : 'not active yet (starts at peak +7%)'} · Hard stop ₹${num(sig.stop)} · Target ₹${num(sig.t2 || sig.t1)} · Auto exit 15:08 IST</div>
        </div>` : '');
    }
    const si = $('trScanInfo');
    if (si) {
      const ls = a.lastScan;
      si.textContent = ls
        ? 'Whole-market scan: ' + (ls.scanned || 0) + ' stock checks (NSE + BSE) — NSE ' + (ls.nse || 0) + ' setups · BSE ' + (ls.bse || 0) +
          ' setups · best: ' + (ls.best || 'no clean setup right now')
        : 'Whole-market NSE + BSE analysis starts on the first scan.';
    }
    const log = $('trDeskLog');
    if (log) {
      const rows = (a.log || []).slice(-6).reverse();
      paint(log, rows.length ? rows.map(l =>
        `<div class="tr-log-row"><time>${tm(l.at)}</time><span>${E(l.text)}</span></div>`).join('')
        : '<div class="tr-empty">Nothing yet.</div>');
    }
    const ai = $('trAutoInfo');
    if (ai) {
      const su = T.selfUpd;
      if (su && (su.lastCheck || (su.evolution && su.evolution.at))) {
        const tn = su.tuning || {};
        const tuneLine = 'SELF-TUNE: min confidence ' + (tn.minConf ? tn.minConf + '%' : 'off') +
          ' · trail give-back ' + Math.round((Number(tn.trailGive) || 0.35) * 100) + '%' +
          ' · ATR ' + (Number(tn.atrMin) || 0.8) + '–' + (Number(tn.maxAtr) || 12) + '%' +
          ' · stall rotate ' + (Number(tn.stallMin) || 30) + 'm' +
          (tn.updatedAt ? ' · updated ' + tm(tn.updatedAt) + ' by ' + (tn.by || 'auto') : '');
        const up = (su.modelUpgrades || []).slice(-3).map(x => x.id + ': ' + x.from + ' → ' + x.to).join(' · ');
        const les = Array.isArray(su.lessons) ? su.lessons : [];
        const lesLine = les.length ? `<div><b>AI lessons (${E(su.lessonsBy || 'auto')}):</b> ${E(les.slice(-3).join(' | ').slice(0, 260))}</div>` : '';
        const uni = su.scanUniverse && su.scanUniverse.count ? `<div>Scan universe: <b>${su.scanUniverse.count}</b> saved movers${su.scanUniverse.at ? ' · refreshed ' + tm(su.scanUniverse.at) : ''}</div>` : '';
        const evo = su.evolution || null;
        const evoLine = evo && evo.winner
          ? `<div><b>AI EVOLUTION winner (${E(evo.winner.by || 'AI')}):</b> ${E(evo.winner.title || '')} — ${E((evo.applied && evo.applied.text) || '')}${evo.roadmap && evo.roadmap.length ? ' · roadmap: ' + evo.roadmap.length + ' idea(s) need next code deploy' : ''}</div>`
          : (evo && evo.last && evo.last.available ? `<div><b>AI EVOLUTION:</b> ${Number(evo.last.answered) || 0} AI(s) proposed ideas — no winning idea yet.</div>`
            : (evo && evo.canRun ? `<div><b>AI EVOLUTION SABHA:</b> ready — full panel in AI BRAIN (ASK ALL AIs · SELF-UPDATE NOW).</div>` : ''));
        const wk = su.aiWork || null;
        const wkLine = wk && wk.configured ? `<div><b>AI at work:</b> ${wk.working}/${wk.configured} configured AI(s) have done a task (stock ${wk.stock} · crypto ${wk.crypto} · evolution ${wk.evolution})${wk.idle ? ' · idle: ' + E((wk.idleNames || []).join(', ')) : ''}</div>` : '';
        paint(ai, `<div><b>Auto-update:</b> checked ${tm(su.lastCheck)} · latest version ${E(su.lastSha || '—')} · next check ${su.nextCheckAt ? tm(su.nextCheckAt) : '—'}</div>
          <div>${E(tuneLine)}</div>
          ${up ? `<div><b>AI model auto-upgrade:</b> ${E(up)}</div>` : ''}
          ${lesLine}
          ${uni}
          ${evoLine}
          ${wkLine}
          ${su.aiReview && su.aiReview.text ? `<div><b>AI review (${E(su.aiReview.provider || 'AI')}):</b> ${E(String(su.aiReview.text).slice(0, 220))}</div>` : ''}
          <div style="margin-top:5px"><button class="tr-mini" id="trSelfRun" type="button">RUN SELF-UPDATE NOW</button></div>
          <div class="tr-note" style="margin-top:4px">Data, caches, instrument lists, scan universe, AI models, AI lessons and trading parameters update themselves every 6 h. AI EVOLUTION SABHA asks every configured AI for ideas, has them debate + vote, auto-applies the safe winner (tuning / lesson) and saves code-level ideas honestly to the roadmap (app cannot rewrite or push its own code — code updates come from GitHub).</div>`);
      } else {
        ai.textContent = 'Auto-update: data, caches, AI models, AI lessons and trading parameters refresh themselves automatically every 6 hours. AI EVOLUTION SABHA asks every configured AI for ideas, has them debate + vote, and auto-applies the safe winner (full panel in AI BRAIN).';
      }
    }
  }

  function renderUpx() {
    const pill = $('trUpxPill'), body = $('trUpxBody');
    if (!pill || !body) return;
    const k = (T.upx && T.upx.upstox) || {};
    const live = !!k.authenticated;
    pill.className = 'tr-pill ' + (live ? 'on' : 'off');
    pill.textContent = live ? 'LIVE' : k.configured ? 'NEEDS LOGIN' : 'NOT SET';
    const f = T.upxFunds;
    const msg = T.upxMsg ? `<div class="tr-note" style="margin-top:6px">${E(T.upxMsg)}</div>` : '';
    // v226: when the broker credentials are pre-set on the server, hide the API
    // key form completely — one click opens the broker's own login page.
    if (k.serverConfigured) {
      paint(body, `
        <div class="tr-note"><b>Zerodha Kite</b> — press <b>CONNECT KITE</b> → Kite's own login page opens → log in there with your Zerodha ID / password / TOTP → you come straight back here connected. No API key to type; this app never sees your password or TOTP.</div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpxConnect" type="button">CONNECT KITE</button>
        </div>${msg}`);
      return;
    }
    if (!k.configured) {
      if (!T.upxSetup) {
        paint(body, `
          <div class="tr-note"><b>Zerodha Kite</b> — click <b>CONNECT KITE</b> → Kite's own login page opens → log in there with your Zerodha ID / password / TOTP → you come straight back here connected. This app never sees or stores your password or TOTP.</div>
          <div class="tr-actions" style="margin-top:8px">
            <button class="tr-btn" id="trUpxConnect" type="button">CONNECT KITE</button>
          </div>
          <div class="tr-note" style="margin-top:5px">Redirect URL for this site (paste it in your Kite app): <code>${E((k.redirectUrl || (location.origin + '/api/kite/callback')))}</code> <button class="tr-mini" type="button" data-copy-redir="/api/kite/callback">COPY</button> · <a href="https://developers.kite.trade" target="_blank" rel="noopener">OPEN KITE APP CONSOLE ↗</a></div>
          <div class="tr-note" style="margin-top:5px">First time only: Kite needs a one-time API key from <a href="https://developers.kite.trade" target="_blank" rel="noopener">developers.kite.trade</a> (Kite Connect subscription). CONNECT will ask for it once. No API can connect with only a login ID / password — the broker's API key is required.</div>${msg}`);
        return;
      }
      paint(body, `
        <div class="tr-note">
          <b>One-time setup (2 min):</b> paste your own Zerodha Kite API key &amp; secret from <a href="https://developers.kite.trade" target="_blank" rel="noopener">developers.kite.trade</a> (Kite Connect subscription needed).
          Then press <b>SAVE &amp; CONNECT</b> — Kite's own login page opens, you log in there, and you come straight back here connected.
          This app never sees or stores your Zerodha password or TOTP.
        </div>
        <div class="tr-note" style="margin-top:5px">Redirect URL for this site: <code>${E(location.origin + '/api/kite/callback')}</code> <button class="tr-mini" type="button" data-copy-redir="/api/kite/callback">COPY</button></div>
        <div class="tr-auto-grid" style="margin-top:8px">
          <label>API key<input id="trUpxKey" autocomplete="off" placeholder="kite api key"></label>
          <label>API secret<input id="trUpxSecret" type="password" autocomplete="off" placeholder="api secret"></label>
        </div>
        <div class="tr-auto-grid" style="margin-top:6px">
          <label>Redirect URL in your Kite app (optional — only if you set a different one there)<input id="trUpxRedir" autocomplete="off" placeholder="${E(location.origin + '/api/kite/callback')}"></label>
          <label>&nbsp;</label>
        </div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpxSave" type="button">SAVE &amp; CONNECT TO KITE</button>
          <button class="tr-btn ghost" id="trUpxBack" type="button">BACK</button>
        </div>${msg}`);
      return;
    }
    if (!live) {
      paint(body, `
        <div class="tr-note">
          <b>Kite is linked.</b> Press <b>CONNECT KITE</b> → Kite's own login page opens → enter your Zerodha user id / password / TOTP there → you come straight back here connected.
          This app never sees or stores your password or TOTP. A fresh login is needed once a day (Kite tokens expire every morning).
        </div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpxConnect" type="button">CONNECT KITE</button>
          <button class="tr-btn ghost" id="trUpxReset" type="button">CHANGE KEYS</button>
        </div>
        <details style="margin-top:8px"><summary class="tr-mini" style="cursor:pointer">Or paste today's access token</summary>
          <div class="tr-auto-grid" style="margin-top:6px">
            <label>Access token<input id="trUpxToken" type="password" autocomplete="off" placeholder="Kite access token"></label>
            <label>&nbsp;<button class="tr-btn ghost" id="trUpxTokenSave" type="button">SAVE TOKEN</button></label>
          </div>
        </details>${msg}`);
      return;
    }
    const funds = f ? `<div class="tr-funds" style="margin-top:7px">
        <div><span>Kite available</span><b>${money(f.cash)}</b></div>
        <div><span>Net balance</span><b>${money(f.liveBalance)}</b></div>
      </div>` : '';
    const pos = Array.isArray(T.upxPos) ? T.upxPos.filter(p => Number(p.quantity)) : [];
    const hold = Array.isArray(T.upxHold) ? T.upxHold : [];
    const name = p => p.trading_symbol || p.tradingsymbol || '';
    const ex = p => p.exchange || p.segment || '';
    const other = !!(T.upx2 && T.upx2.upstox && T.upx2.upstox.authenticated);
    const isActive = !!(T.status && T.status.broker === 'kite');
    const useLine = other
      ? (isActive
        ? `<div class="tr-note" style="margin-top:6px"><span class="tr-pill on">AI TRADING USES KITE</span></div>`
        : `<div class="tr-actions" style="margin-top:6px"><button class="tr-btn ghost" id="trUpxUse" type="button">USE KITE FOR AI TRADING</button></div>`)
      : '';
    paint(body, `
      <div class="tr-note">Connected as <b>${E(k.userName || k.userId || 'Kite user')}</b>. Orders go to your own Zerodha account; money stays with Zerodha.</div>
      ${funds}
      <div class="tr-day-f" style="margin-top:7px">
        <span>Open positions <b>${pos.length}</b></span>
        <span>Holdings <b>${hold.length}</b></span>
        <span>Token ends <b>${k.tokenExpiresAt ? tm(k.tokenExpiresAt) + ' IST' : '—'}</b></span>
      </div>
      ${pos.length ? `<div class="tr-log" style="margin-top:7px">${pos.slice(0, 6).map(p =>
        `<div class="tr-log-row"><time>${E(ex(p))}</time><span>${E(name(p))} · qty ${p.quantity} · avg ₹${num(p.average_price)} · LTP ₹${num(p.last_price)} · P&L ₹${num(p.pnl)}</span></div>`).join('')}</div>` : ''}
      ${useLine}
      <div class="tr-actions" style="margin-top:8px">
        <button class="tr-btn ghost" id="trUpxRefresh" type="button">REFRESH FUNDS</button>
        <button class="tr-btn stop" id="trUpxLogout" type="button">DISCONNECT</button>
      </div>${msg}`);
  }

  function renderUpx2() {
    const pill = $('trUpx2Pill'), body = $('trUpx2Body');
    if (!pill || !body) return;
    const k = (T.upx2 && T.upx2.upstox) || {};
    const live = !!k.authenticated;
    pill.className = 'tr-pill ' + (live ? 'on' : 'off');
    pill.textContent = live ? 'LIVE' : k.configured ? 'NEEDS LOGIN' : 'NOT SET';
    const f = T.upx2Funds;
    const msg = T.upx2Msg ? `<div class="tr-note" style="margin-top:6px">${E(T.upx2Msg)}</div>` : '';
    // v226: server-preconfigured Upstox credentials → hide the API key form.
    if (k.serverConfigured) {
      paint(body, `
        <div class="tr-note"><b>Upstox</b> — press <b>CONNECT UPSTOX</b> → Upstox's own login page opens → log in there with your Upstox mobile / user id, PIN and TOTP → you come straight back here connected. No API key to type; this app never sees your password, PIN or TOTP.</div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpx2Connect" type="button">CONNECT UPSTOX</button>
        </div>${msg}`);
      return;
    }
    if (!k.configured) {
      if (!T.upx2Setup) {
        paint(body, `
          <div class="tr-note"><b>Upstox</b> — click <b>CONNECT UPSTOX</b> → Upstox's own login page opens → log in there with your Upstox mobile / user id, PIN and TOTP → you come straight back here connected. This app never sees or stores your password, PIN or TOTP.</div>
          <div class="tr-actions" style="margin-top:8px">
            <button class="tr-btn" id="trUpx2Connect" type="button">CONNECT UPSTOX</button>
          </div>
          <div class="tr-note" style="margin-top:5px">Redirect URL for this site (paste it in your Upstox app): <code>${E((k.redirectUrl || (location.origin + '/api/upstox/callback')))}</code> <button class="tr-mini" type="button" data-copy-redir="/api/upstox/callback">COPY</button> · <a href="https://account.upstox.com/developer/apps" target="_blank" rel="noopener">OPEN UPSTOX APP CONSOLE ↗</a></div>
          <div class="tr-note" style="margin-top:5px">First time only: Upstox needs a one-time API key from <a href="https://account.upstox.com/developer/apps" target="_blank" rel="noopener">account.upstox.com/developer/apps</a> (free app). CONNECT will ask for it once. No API can connect with only a login ID / password — the broker's API key is required.</div>${msg}`);
        return;
      }
      paint(body, `
        <div class="tr-note">
          <b>One-time setup (2 min):</b> paste your own Upstox API key &amp; secret from <a href="https://account.upstox.com/developer/apps" target="_blank" rel="noopener">account.upstox.com/developer/apps</a> (free app).
          Then press <b>SAVE &amp; CONNECT</b> — Upstox's own login page opens, you log in there, and you come straight back here connected.
          This app never sees or stores your Upstox password, PIN or TOTP.
        </div>
        <div class="tr-note" style="margin-top:5px">Redirect URL for this site: <code>${E(location.origin + '/api/upstox/callback')}</code> <button class="tr-mini" type="button" data-copy-redir="/api/upstox/callback">COPY</button> · <a href="https://account.upstox.com/developer/apps" target="_blank" rel="noopener">OPEN UPSTOX APP CONSOLE ↗</a></div>
        <div class="tr-auto-grid" style="margin-top:8px">
          <label>API key<input id="trUpx2Key" autocomplete="off" placeholder="upstox api key"></label>
          <label>API secret<input id="trUpx2Secret" type="password" autocomplete="off" placeholder="api secret"></label>
        </div>
        <div class="tr-auto-grid" style="margin-top:6px">
          <label>Redirect URL in your Upstox app (optional — only if you set a different one there)<input id="trUpx2Redir" autocomplete="off" placeholder="${E(location.origin + '/api/upstox/callback')}"></label>
          <label>&nbsp;</label>
        </div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpx2Save" type="button">SAVE &amp; CONNECT TO UPSTOX</button>
          <button class="tr-btn ghost" id="trUpx2Back" type="button">BACK</button>
        </div>${msg}`);
      return;
    }
    if (!live) {
      paint(body, `
        <div class="tr-note">
          <b>Upstox is linked.</b> Press <b>CONNECT UPSTOX</b> → Upstox's own login page opens → enter your Upstox mobile / user id, PIN and TOTP there → you come straight back here connected.
          This app never sees or stores your password, PIN or TOTP. A fresh login is needed once a day (Upstox tokens expire every morning around 3:30 AM IST).
        </div>
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn" id="trUpx2Connect" type="button">CONNECT UPSTOX</button>
          <button class="tr-btn ghost" id="trUpx2Reset" type="button">CHANGE KEYS</button>
        </div>
        <details style="margin-top:8px"><summary class="tr-mini" style="cursor:pointer">Or paste today's access token</summary>
          <div class="tr-auto-grid" style="margin-top:6px">
            <label>Access token<input id="trUpx2Token" type="password" autocomplete="off" placeholder="Upstox access token"></label>
            <label>&nbsp;<button class="tr-btn ghost" id="trUpx2TokenSave" type="button">SAVE TOKEN</button></label>
          </div>
        </details>${msg}`);
      return;
    }
    const funds = f ? `<div class="tr-funds" style="margin-top:7px">
        <div><span>Upstox available</span><b>${money(f.cash)}</b></div>
        <div><span>Net balance</span><b>${money(f.liveBalance)}</b></div>
      </div>` : '';
    const pos = Array.isArray(T.upx2Pos) ? T.upx2Pos.filter(p => Number(p.quantity)) : [];
    const hold = Array.isArray(T.upx2Hold) ? T.upx2Hold : [];
    const name = p => p.trading_symbol || p.tradingsymbol || '';
    const ex = p => p.exchange || p.segment || '';
    const other = !!(T.upx && T.upx.upstox && T.upx.upstox.authenticated);
    const isActive = !!(T.status && T.status.broker === 'upstox');
    const useLine = other
      ? (isActive
        ? `<div class="tr-note" style="margin-top:6px"><span class="tr-pill on">AI TRADING USES UPSTOX</span></div>`
        : `<div class="tr-actions" style="margin-top:6px"><button class="tr-btn ghost" id="trUpx2Use" type="button">USE UPSTOX FOR AI TRADING</button></div>`)
      : '';
    paint(body, `
      <div class="tr-note">Connected as <b>${E(k.userName || k.userId || 'Upstox user')}</b>. Orders go to your own Upstox account; money stays with Upstox. Deposits and withdrawals happen inside Upstox / your bank — this app never holds funds.</div>
      ${funds}
      <div class="tr-day-f" style="margin-top:7px">
        <span>Open positions <b>${pos.length}</b></span>
        <span>Holdings <b>${hold.length}</b></span>
        <span>Token ends <b>${k.tokenExpiresAt ? tm(k.tokenExpiresAt) + ' IST' : '—'}</b></span>
      </div>
      ${pos.length ? `<div class="tr-log" style="margin-top:7px">${pos.slice(0, 6).map(p =>
        `<div class="tr-log-row"><time>${E(ex(p))}</time><span>${E(name(p))} · qty ${p.quantity} · avg ₹${num(p.average_price)} · LTP ₹${num(p.last_price)} · P&L ₹${num(p.pnl)}</span></div>`).join('')}</div>` : ''}
      ${useLine}
      <div class="tr-actions" style="margin-top:8px">
        <button class="tr-btn ghost" id="trUpx2Refresh" type="button">REFRESH FUNDS</button>
        <button class="tr-btn stop" id="trUpx2Logout" type="button">DISCONNECT</button>
      </div>${msg}`);
  }

  const BROKER_DIR = [
    { id: 'kite', name: 'Zerodha Kite' },
    { id: 'upstox', name: 'Upstox' },
    { id: 'angel', name: 'Angel One', url: 'https://www.angelone.in/' },
    { id: 'groww', name: 'Groww', url: 'https://groww.in/' },
    { id: 'icici', name: 'ICICI Direct', url: 'https://www.icicidirect.com/' },
    { id: 'hdfc', name: 'HDFC Securities', url: 'https://www.hdfcsec.com/' },
    { id: 'kotak', name: 'Kotak Securities', url: 'https://www.kotaksecurities.com/' },
    { id: '5paisa', name: '5paisa', url: 'https://www.5paisa.com/' },
    { id: 'dhan', name: 'Dhan', url: 'https://dhan.co/' },
    { id: 'fyers', name: 'Fyers', url: 'https://fyers.in/' },
    { id: 'aliceblue', name: 'Alice Blue', url: 'https://aliceblueonline.com/' },
    { id: 'iifl', name: 'IIFL Capital', url: 'https://www.indiainfoline.com/' },
    { id: 'motilal', name: 'Motilal Oswal', url: 'https://www.motilaloswal.com/' },
    { id: 'sharekhan', name: 'Sharekhan', url: 'https://www.sharekhan.com/' },
    { id: 'sbi', name: 'SBI Securities', url: 'https://www.sbisecurities.in/' },
    { id: 'axis', name: 'Axis Securities', url: 'https://www.axissecurities.in/' },
    { id: 'mirae', name: 'Mirae Asset Securities', url: 'https://www.miraeassetsec.com/' },
    { id: 'paytm', name: 'Paytm Money', url: 'https://www.paytmmoney.com/' },
    { id: 'indmoney', name: 'INDmoney', url: 'https://www.indmoney.com/' }
  ];

  function renderBrokers() {
    const body = $('trBrokersBody');
    if (!body) return;
    const k = (T.upx && T.upx.upstox) || {};
    const u = (T.upx2 && T.upx2.upstox) || {};
    const rows = BROKER_DIR.map(b => {
      if (b.id === 'kite') {
        const live = !!k.authenticated;
        return `<div class="tr-log-row"><time>${live ? 'LIVE' : k.configured ? 'LOGIN' : 'SET'}</time><span><b>${E(b.name)}</b> — ${live ? 'connected' : k.configured ? 'press CONNECT → Kite login page opens (no key needed)' : 'one-time API key needed'} · <button class="tr-mini" type="button" data-broker-go="trUpxCard">${live ? 'OPEN' : 'CONNECT'}</button></span></div>`;
      }
      if (b.id === 'upstox') {
        const live = !!u.authenticated;
        return `<div class="tr-log-row"><time>${live ? 'LIVE' : u.configured ? 'LOGIN' : 'SET'}</time><span><b>${E(b.name)}</b> — ${live ? 'connected' : u.configured ? 'press CONNECT → Upstox login page opens (no key needed)' : 'one-time API key needed'} · <button class="tr-mini" type="button" data-broker-go="trUpx2Card">${live ? 'OPEN' : 'CONNECT'}</button></span></div>`;
      }
      return `<div class="tr-log-row"><time>NO API</time><span><b>${E(b.name)}</b> — not integrated (no public trading API for this app) · <a class="tr-mini" href="${E(b.url)}" target="_blank" rel="noopener">OFFICIAL SITE</a></span></div>`;
    }).join('');
    paint(body, `<div class="tr-note"><b>How connecting works:</b> 1) one-time API key from the broker's developer page (Kite: <a href="https://developers.kite.trade" target="_blank" rel="noopener">developers.kite.trade</a> — subscription needed; Upstox: <a href="https://account.upstox.com/developer/apps" target="_blank" rel="noopener">account.upstox.com/developer/apps</a> — free) → 2) press <b>CONNECT</b> → the broker's own login page opens → log in there with your password / PIN / TOTP → 3) you come straight back here connected; funds, positions and AI trading start showing automatically. This app never sees your broker password / PIN / TOTP.</div>
      <div class="tr-note" style="margin-top:5px"><b>Only Zerodha Kite and Upstox are integrated right now.</b> Other brokers are listed for reference — they either have no public trading API or need a separate integration that is not built yet. No fake CONNECT button.</div>
      <div class="tr-log" style="margin-top:7px">${rows}</div>`);
  }

  /* AI TRADING FUNDS — the owner chooses how much of the broker cash the AI
     may use (e.g. ₹10,000 / ₹20,000 / ₹30,000 out of ₹1,00,000). The server
     clamps it to the cash actually available and never sends an order bigger
     than the broker cash. */
  function renderFunds() {
    const body = $('trFundsBody');
    if (!body) return;
    const st = T.status || {};
    const a = T.auto || {};
    const k = (T.upx && T.upx.upstox) || {};
    const u = (T.upx2 && T.upx2.upstox) || {};
    const liveK = !!k.authenticated, liveU = !!u.authenticated;
    const broker = st.connected ? (st.broker || '') : (liveK ? 'kite' : liveU ? 'upstox' : '');
    const label = broker === 'kite' ? 'Zerodha Kite' : broker === 'upstox' ? 'Upstox' : '';
    const f = broker === 'kite' ? T.upxFunds : broker === 'upstox' ? T.upx2Funds : null;
    const cash = f && f.cash != null && isFinite(Number(f.cash)) ? Number(f.cash) : null;
    const noCash = cash != null && cash <= 0;
    const cap = Number(a.capital) || Number(T.ledger && T.ledger.capital) || 0;
    const sig = JSON.stringify([broker, cash, cap, Number(a.capitalLimit) || 0, a.on ? 1 : 0, T.fundsMsg || '', T.busy ? 1 : 0]);
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    if (!broker) {
      paint(body, `<div class="tr-note"><b>No broker connected yet.</b> The AI is running in <b>SIGNAL mode</b> (analysis only, no real order). Connect Zerodha Kite or Upstox above — after connecting, your broker cash appears here and you can choose how much of it the AI may use (for example ₹10,000 / ₹20,000 / ₹30,000 out of ₹1,00,000).</div>
        <div class="tr-funds" style="margin-top:7px"><div><span>Signal capital now</span><b>${money(cap)}</b></div><div><span>Mode</span><b>SIGNAL ONLY</b></div></div>`);
      return;
    }
    const pct = cash && cash > 0 ? Math.round((cap / cash) * 1000) / 10 : null;
    const quick = [10000, 20000, 30000, 50000].map(v => `<button type="button" class="tr-mini${Math.abs(cap - v) < 1 ? ' on' : ''}" data-funds="${v}">₹${v.toLocaleString('en-IN')}</button>`).join('');
    const allBtn = cash ? `<button type="button" class="tr-mini${Math.abs(cap - cash) < 1 ? ' on' : ''}" data-funds="all">ALL (${money(cash)})</button>` : '';
    paint(body, `<div class="tr-funds">
        <div><span>${E(label)} cash available</span><b>${cash != null ? money(cash) : '…'}</b></div>
        <div><span>AI limit now</span><b>${money(cap)}</b></div>
        <div><span>Share of cash</span><b>${pct != null ? pct + '%' : '—'}</b></div>
      </div>
      ${noCash ? `<div class="tr-note" style="margin-top:6px;color:var(--red)"><b>NO CASH</b> — ${E(label)} account has ₹0 cash. Add money to the broker account first, then AI trading can start. No order will be sent now.</div>` : ''}
      <div class="tr-note" style="margin-top:6px"><b>How much should the AI use?</b> Pick an amount — the AI will never use more than this limit. Each trade is sized by stop-loss risk (2% daily loss cap), and an order is skipped if broker cash is not enough.</div>
      <div class="tr-funds-quick">${quick}${allBtn}</div>
      <div class="tr-auto-grid" style="margin-top:6px">
        <label>Custom amount (₹)<input id="trFundsAmt" type="number" min="500" step="500" inputmode="numeric" placeholder="e.g. 20000" value="${E(T.fundsAmt || '')}"></label>
        <label>&nbsp;<button class="tr-btn" id="trFundsSet" type="button">SET AI LIMIT</button></label>
      </div>
      <div class="tr-note" id="trFundsMsg" style="margin-top:5px">${T.fundsMsg ? E(T.fundsMsg) : (a.on ? 'AI TRADE is ON — new entries will use this limit.' : 'Set the limit, then press AI TRADE ON.')}</div>`);
  }

  function cryptoSpark(arr, up, w, h) {
    const a = (arr || []).filter(x => Number.isFinite(x));
    if (a.length < 2) return '';
    const W = w || 62, H = h || 18;
    const min = Math.min(...a), max = Math.max(...a);
    const span = (max - min) || 1;
    const pts = a.map((v, i) => (i / (a.length - 1) * W).toFixed(1) + ',' + (H - 2 - ((v - min) / span) * (H - 4)).toFixed(1)).join(' ');
    const col = up ? 'var(--grn)' : 'var(--red)';
    const area = `0,${H} ` + pts + ` ${W},${H}`;
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="display:block;width:100%;height:${H}px"><polygon points="${area}" fill="${col}" opacity=".10"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }
  function cryptoPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const inr = n * 88;
    if (inr >= 1000) return '₹' + inr.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (inr >= 1) return '₹' + inr.toLocaleString('en-IN', { maximumFractionDigits: 4 });
    return '₹' + inr.toPrecision(4);
  }
  function cryptoUsd(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n >= 1 ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '$' + n.toPrecision(4);
  }
  function renderCrypto() {
    const pill = $('trCryptoPill'), body = $('trCryptoBody');
    if (!pill || !body) return;
    const b = T.crypto || {};
    const auto = T.cryptoAuto || {};
    const coins = Array.isArray(b.coins) ? b.coins : [];
    pill.className = 'tr-pill ' + (auto.on ? 'on' : coins.length ? 'on' : 'off');
    pill.textContent = auto.on ? 'AUTO ON' : coins.length ? 'LIVE' : '…';
    const msg = T.cryptoMsg ? `<div class="tr-note" style="margin-top:6px">${E(T.cryptoMsg)}</div>` : '';
    if (!coins.length) {
      const na = (T.cryptoAuto && Array.isArray(T.cryptoAuto.ai) && T.cryptoAuto.ai.length) ? T.cryptoAuto.ai : ((T.brain && Array.isArray(T.brain.ai)) ? T.brain.ai : []);
      paint(body, `<div class="tr-empty">Loading crypto prices…</div>
        <div class="br-sec">CRYPTO AI SABHA · EVERY AI BY NAME</div>
        <div class="br-chips">${aiRosterChips(na)}</div>${msg}`);
      return;
    }
    const sort = T.cryptoSort || 'cap';
    const q = String(T.cryptoQ || '').trim().toLowerCase();
    const sig = JSON.stringify([b.at || 0, T.cryptoSel || '', sort, q, auto.on ? 1 : 0,
      auto.open ? { s: auto.open.sym, p: auto.open.pnlPct, u: auto.open.pnlUsd, i: auto.open.pnlInr, l: auto.open.last, k: auto.open.lockPct, pk: auto.open.peakPct, r: auto.open.real ? 1 : 0, e: auto.open.exitPending ? 1 : 0, n: auto.open.notional, c: auto.open.notionalCcy } : null,
      auto.pnl || null, (auto.closed || []).length, T.cryptoMsg || '', T.busy ? 1 : 0,
      (auto.ai || []).filter(x => x.configured).length, (auto.ai || []).map(x => (x.configured ? 1 : 0) + (x.label || x.name)).join(','),
      auto.aiDebate && auto.aiDebate.at, auto.aiDebate && auto.aiDebate.ok, (auto.aiVotes || []).length, T.cryptoDebateBusy ? 1 : 0,
      T.selfUpd && T.selfUpd.aiWork && T.selfUpd.aiWork.working, T.selfUpd && T.selfUpd.aiWork && T.selfUpd.aiWork.crypto]);
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    const upN = coins.filter(c => (c.changePct || 0) > 0).length;
    const dnN = coins.filter(c => (c.changePct || 0) < 0).length;
    const top = coins.slice().sort((a, c) => (c.changePct || 0) - (a.changePct || 0))[0];
    const sel = coins.find(c => c.sym === T.cryptoSel) || coins[0];
    const s = sel.signal || {};
    const side = s.side || 'WAIT';
    const sideCls = side === 'BUY' ? 'on' : side === 'SELL' ? 'off' : '';
    let list = coins.slice();
    if (q) list = list.filter(c => (c.short || '').toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q));
    if (sort === 'gain') list.sort((a, c) => (c.changePct || 0) - (a.changePct || 0));
    else if (sort === 'sig') list.sort((a, c) => {
      const sa = (a.signal && a.signal.side !== 'WAIT') ? (a.signal.conf || 0) : -1;
      const sc = (c.signal && c.signal.side !== 'WAIT') ? (c.signal.conf || 0) : -1;
      return sc - sa;
    });
    const rows = list.map(c => {
      const sg = c.signal || {};
      const sd = sg.side || 'WAIT';
      const cls = sd === 'BUY' ? 'on' : sd === 'SELL' ? 'off' : '';
      const pct = c.changePct == null ? '—' : (c.changePct > 0 ? '+' : '') + Number(c.changePct).toFixed(2) + '%';
      const on = c.sym === sel.sym ? ' on' : '';
      return `<div class="cr-row${on}" data-coin="${E(c.sym)}" role="button" tabindex="0">
        <span class="cr-sym"><b>${E(c.short)}</b><em>${E(c.name)}</em></span>
        <span class="cr-px"><b>${cryptoPx(c.price)}</b><em class="${(c.changePct || 0) >= 0 ? 'up' : 'down'}">${pct}</em></span>
        <span class="cr-spark">${cryptoSpark(c.spark, (c.changePct || 0) >= 0, 64, 20)}</span>
        <span class="tr-pill ${cls}">${E(sd)}${sg.conf ? ' ' + sg.conf + '%' : ''}</span>
      </div>`;
    }).join('');
    const cp = auto.pnl || { realizedUsd: 0, openUsd: 0, totalUsd: 0, totalInr: 0, realizedInr: 0, openInr: 0, usdInr: 88 };
    const ctotInr = Number(cp.totalInr) || 0;
    const crPnl = `<div class="tr-pnl cr-pnl">
        <div class="tr-pnl-main ${ctotInr >= 0 ? 'up' : 'down'}"><em>CRYPTO TODAY P&amp;L</em><b>${rs(ctotInr)}</b><span>${usd(cp.totalUsd || 0)} · 1 USD = ₹${cp.usdInr || 88}</span></div>
        <div class="tr-pnl-cells">
          <div class="tr-pnl-c ${(cp.realizedInr || 0) >= 0 ? 'up' : 'down'}"><em>BOOKED (closed)</em><b>${rs(cp.realizedInr || 0)}</b><span>${usd(cp.realizedUsd || 0)}</span></div>
          <div class="tr-pnl-c ${(cp.openInr || 0) >= 0 ? 'up' : 'down'}"><em>OPEN (running)</em><b>${rs(cp.openInr || 0)}</b><span>${usd(cp.openUsd || 0)}</span></div>
        </div>
      </div>`;
    const oUsd = auto.open ? (Number(auto.open.pnlUsd) || 0) : 0;
    const oInr = auto.open ? (auto.open.pnlInr != null ? Number(auto.open.pnlInr) : oUsd * 88) : 0;
    const oLock = auto.open ? (Number(auto.open.lockPct) || 0) : 0;
    const oPeak = auto.open ? (Number(auto.open.peakPct) || 0) : 0;
    const oNotional = auto.open ? (Number(auto.open.notional) || 0) : 0;
    const oCcy = auto.open ? (auto.open.notionalCcy || (auto.open.real && auto.open.real.quote && auto.open.real.quote !== 'INR' ? 'USD' : 'INR')) : 'INR';
    const oInvestedInr = oCcy === 'INR' ? oNotional : oNotional * 88;
    const oQtyReal = auto.open && auto.open.real && Number(auto.open.real.qty) > 0 ? Number(auto.open.real.qty) : null;
    const oQty = oQtyReal || (auto.open && Number(auto.open.entry) > 0 && oNotional > 0 ? oNotional / Number(auto.open.entry) : null);
    const oQtyEst = !oQtyReal && oQty != null;
    const oCurVal = oInvestedInr + oInr;
    const oTgtMove = auto.open && Number(auto.open.entry) > 0 && Number(auto.open.target) > 0
      ? ((auto.open.side === 'BUY' ? (Number(auto.open.target) - Number(auto.open.entry)) : (Number(auto.open.entry) - Number(auto.open.target))) / Number(auto.open.entry)) * 100
      : null;
    const oProfitAt7 = oInvestedInr * 0.07;
    const oProfitAtTgt = oTgtMove != null ? oInvestedInr * oTgtMove / 100 : null;
    const open = auto.open ? `<div class="cr-open">
        <div class="cr-open-h"><span class="tr-pill ${auto.open.side === 'BUY' ? 'on' : 'off'}">AUTO ${E(auto.open.side)}</span><b>${E(auto.open.short)}</b>
          ${auto.open.real ? `<span class="tr-pill on">REAL · ${E(auto.open.real.exchangeLabel || auto.open.real.exchange || '')}</span>` : ''}
          <span style="margin-left:auto;color:${(auto.open.pnlPct || 0) >= 0 ? 'var(--grn)' : 'var(--red)'}">${auto.open.pnlPct == null ? '—' : (auto.open.pnlPct > 0 ? '+' : '') + auto.open.pnlPct + '%'}</span></div>
        <div class="tr-pos">
          <div class="tr-pos-r"><span>INVESTED <b>₹${num(oInvestedInr, 2)}</b></span><span>QTY <b>${oQty != null ? num(oQty, 6) + ' ' + E(auto.open.short) + (oQtyEst ? ' (est.)' : '') : '—'}</b></span><span>BUY <b>${cryptoPx(auto.open.entry)}</b></span></div>
          <div class="tr-pos-r"><span>NOW <b>${cryptoPx(auto.open.last || auto.open.entry)}</b></span><span>STOP <b class="down">${cryptoPx(auto.open.stop)}</b></span><span>TARGET <b class="up">${cryptoPx(auto.open.target)}</b></span></div>
          <div class="tr-pos-r"><span>VALUE <b>₹${num(oCurVal, 2)}</b></span><span>P&amp;L <b class="${oInr >= 0 ? 'up' : 'down'}">${rs(oInr)} (${pc(auto.open.pnlPct || 0)})</b></span><span>PEAK <b>${cryptoPx(auto.open.peak || auto.open.entry)}${oPeak ? ' (' + pc(oPeak) + ')' : ''}</b></span></div>
          <div class="tr-pos-r"><span>AT +7% BOOK <b class="up">+₹${num(oProfitAt7, 2)}</b></span>${oProfitAtTgt != null ? `<span>AT TARGET <b class="up">+₹${num(oProfitAtTgt, 2)} (${pc(oTgtMove)})</b></span>` : ''}<span>${usd(oUsd)}</span></div>
        </div>
        <div class="tr-rules">
          <span class="tr-rule up">AUTO BOOK +7%</span>
          <span class="tr-rule">TRAIL +0.8% PEAK</span>
          <span class="tr-rule ${oPeak >= 3 ? 'up' : ''}">${oPeak >= 3 ? 'BREAKEVEN ARMED' : 'BREAKEVEN +3%'}</span>
          <span class="tr-rule down">STOP ${cryptoPx(auto.open.stop)}</span>
          <span class="tr-rule">NO OVERNIGHT · 23:30 IST</span>
          ${(() => { const av = Array.isArray(auto.open.aiVotes) ? auto.open.aiVotes : []; if (!av.length) return ''; const want = auto.open.side === 'BUY' ? 'BUY' : 'SELL'; const yes = av.filter(v => v.view === want).length; return `<span class="tr-rule ${yes ? 'up' : ''}">AI ${yes}/${av.length} CONFIRM</span>`; })()}
          ${oLock > 0 ? `<span class="tr-rule up">LOCKED +${num(oLock)}%</span>` : ''}
          ${auto.open.real ? '<span class="tr-rule">REAL SPOT</span>' : '<span class="tr-rule">SIGNAL</span>'}
        </div>
        ${auto.open.exitPending ? '<div class="tr-note" style="margin-top:5px">Exit is pending — waiting for the exchange / next tick.</div>' : ''}
        <div class="tr-actions" style="margin-top:6px"><button class="tr-btn stop" id="trCryptoExit" type="button">BOOK PROFIT / EXIT NOW</button></div>
      </div>` : '';
    const bg = auto.budget || null;
    const budgetLine = bg ? `<div class="tr-pnl-sum">
        <span>AI LIMIT: <b>₹${num(bg.aiLimit || 0, 0)}</b></span>
        <span>STOCKS USING: <b>₹${num(bg.stockUsed || 0, 0)}</b></span>
        <span>CRYPTO USING: <b>₹${num(bg.cryptoUsed || 0, 0)}</b></span>
        <span>FREE: <b>₹${num(bg.free || 0, 0)}</b></span>
      </div>` : '';
    const cclosed = Array.isArray(auto.closed) ? auto.closed : [];
    const crClosed = `<div class="tr-closed cr-closed">
        <div class="tr-closed-h">CRYPTO BOOKED TODAY — PROFIT / LOSS PER TRADE</div>
        ${cclosed.length ? cclosed.map(x => {
          const xInr = x.pnlInr != null ? Number(x.pnlInr) : (Number(x.pnlUsd) || 0) * (cp.usdInr || 88);
          return `<div class="tr-closed-row">
          <span class="tr-closed-sym"><b>${E(x.short)}</b> <span class="side ${x.side === 'BUY' ? 'long' : 'short'}">${E(x.side)}</span>${x.real ? ' <em>REAL</em>' : ''}</span>
          <span class="${xInr >= 0 ? 'up' : 'down'}"><b>${rs(xInr)}</b> (${pc(x.pct)}) · ${usd(x.pnlUsd)}</span>
          <time>${tm(x.at)}${x.why ? ' · ' + E(String(x.why).slice(0, 46)) : ''}</time>
        </div>`;
        }).join('') : '<div class="tr-note" style="margin-top:3px">No crypto trade booked yet today. When a crypto position exits (target / stop / trail / profit lock / 23:30 IST daily close), its exact profit or loss appears here.</div>'}
      </div>`;
    const crAi = Array.isArray(auto.ai) && auto.ai.length ? auto.ai : ((T.brain && Array.isArray(T.brain.ai)) ? T.brain.ai : []);
    const crCfg = crAi.filter(x => x.configured).length;
    const crDb = auto.aiDebate || (auto.open && auto.open.aiDebate) || null;
    const crVotes = Array.isArray(auto.aiVotes) && auto.aiVotes.length ? auto.aiVotes : ((auto.open && Array.isArray(auto.open.aiVotes)) ? auto.open.aiVotes : []);
    const crCan = !!(T.auth && T.auth.authenticated && T.reauthed);
    const crRosterRows = crAi.map(p => {
      const pill = p.configured ? '<span class="tr-pill on">READY</span>' : '<span class="tr-pill off">NO KEY</span>';
      return `<div class="br-vote"><b>${E(p.label || p.name)}</b>${pill}<em>${p.configured ? E(p.model || '') + ' · votes on crypto too' : 'no key — add one on /aisetup (free: Gemini, Groq, OpenRouter)'}</em></div>`;
    }).join('');
    const crVoteRows = crVotes.map(v => {
      const cls = v.view === 'BUY' ? 'on' : v.view === 'SELL' ? 'off' : 'warn';
      const r1 = v.r1 && v.r1 !== v.view ? `R1 ${E(v.r1)} ${E(String(v.r1Confidence || 0))}% → ` : '';
      return `<div class="br-vote"><b>${E(v.name)}</b><span class="tr-pill ${cls}">${r1}${E(v.view)} ${E(String(v.confidence || 0))}%</span><em>${E(String(v.reply || v.reason || '').slice(0, 190))}</em></div>`;
    }).join('');
    const cryptoAiBlock = `<div class="cr-ai" style="margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
      <div class="br-sec">CRYPTO AI SABHA · EVERY AI BY NAME <small>${crCfg ? crCfg + ' AI connected' : 'no AI keys'}</small></div>
      <div class="tr-note" style="margin-bottom:5px">Like stocks, every configured AI's name is shown live for crypto too. Before a crypto BUY all AIs debate for 2 rounds (Round 1 separate votes, Round 2 reply to each other + final vote) - if no AI confirms, the trade is blocked.</div>
      <div class="br-chips" style="margin-bottom:5px">${aiRosterChips(crAi)}</div>
      <div class="br-votes">${crRosterRows || '<div class="tr-empty">AI list loading…</div>'}</div>
      <div class="tr-actions" style="margin:6px 0">
        <button class="tr-btn ghost" id="trCryptoDebate" type="button"${crCan && !T.cryptoDebateBusy ? '' : ' disabled'}>${T.cryptoDebateBusy ? 'CRYPTO AI SABHA DEBATING…' : 'ASK ALL AIs NOW · CRYPTO DEBATE'}</button>
      </div>
      ${crDb ? aiDebateBody(crDb) : (crVoteRows ? `<div class="br-votes">${crVoteRows}</div>` : `<div class="tr-note">${crCfg ? 'No crypto AI debate saved yet - press the button or turn CRYPTO AUTO on.' : 'No AI keys - add a key on /aisetup so all AIs vote on crypto too.'}</div>`)}
      ${(() => {
        const w = T.selfUpd && T.selfUpd.aiWork;
        const rows = w && Array.isArray(w.rows) ? w.rows.filter(r => r.configured) : [];
        if (!rows.length) return '';
        const sch = T.selfUpd && T.selfUpd.aiWorkScheduler;
        const schTxt = sch && sch.lastRun ? ' · last AI WORK ROUND ' + tm(sch.lastRun) : ' · AI WORK ROUND auto every 5 min';
        return `<div class="tr-note" style="margin-top:6px"><b>AI kaam par (stock + crypto + evolution):</b> ${E(rows.map(r => r.name + ' — ' + (r.cryptoDone ? 'crypto ✓' : 'crypto waiting') + ' / ' + (r.stockDone ? 'stock ✓' : 'stock waiting') + ' / ' + (r.evolveDone ? 'evolution ✓' : 'evolution waiting')).join(' · ').slice(0, 340))}${E(schTxt)}</div>`;
      })()}
    </div>`;
    const log = (auto.log || []).slice(-3).reverse().map(l => `<div class="tr-log-row"><time>${tm(l.at)}</time><span>${E(l.text)}</span></div>`).join('');
    paint(body, `
      <div class="cr-top">
        <div class="cr-mood"><b>${coins.length}</b> coins · <span class="up">${upN} up</span> · <span class="down">${dnN} down</span>${top ? ` · top <b>${E(top.short)}</b> <span class="${(top.changePct || 0) >= 0 ? 'up' : 'down'}">${(top.changePct || 0) > 0 ? '+' : ''}${Number(top.changePct || 0).toFixed(2)}%</span>` : ''}</div>
        <button class="tr-btn ${auto.on ? 'stop' : ''}" id="trCryptoAuto" type="button">${auto.on ? 'CRYPTO AUTO ON ✓' : 'CRYPTO AUTO ON'}</button>
      </div>
      ${crPnl}
      ${budgetLine}
      ${open}
      ${cryptoAiBlock}
      ${crClosed}
      <div class="cr-detail">
        <div class="cr-detail-h">
          <span class="cr-detail-name"><b>${E(sel.short)}</b> <em>${E(sel.name)}</em></span>
          <span class="cr-detail-px"><b>${cryptoPx(sel.price)}</b> <em class="${(sel.changePct || 0) >= 0 ? 'up' : 'down'}">${(sel.changePct || 0) > 0 ? '+' : ''}${Number(sel.changePct || 0).toFixed(2)}%</em></span>
        </div>
        <div class="cr-chart">${cryptoSpark(sel.spark, (sel.changePct || 0) >= 0, 300, 64)}</div>
        <div class="cr-sig">
          <span class="tr-pill ${sideCls}">${E(side)}${s.conf ? ' ' + s.conf + '%' : ''}</span>
          <span class="cr-sig-txt">${E(s.reason || 'Waiting for a clean setup')}</span>
        </div>
        ${side !== 'WAIT' ? `<div class="cr-open-g"><span>entry <b>${cryptoPx(s.entry)}</b></span><span>stop <b>${cryptoPx(s.stop)}</b></span><span>target <b>${cryptoPx(s.target)}</b></span></div>` : ''}
      </div>
      <div class="cr-search-wrap"><input id="trCryptoSearch" class="cr-search" type="search" placeholder="Search coin — BTC, DOGE, SHIB, PEPE…" value="${E(T.cryptoQ || '')}" autocomplete="off"></div>
      <div class="cr-sorts">
        <button type="button" class="tr-mini${sort === 'cap' ? ' on' : ''}" data-csort="cap">TOP ${list.length}</button>
        <button type="button" class="tr-mini${sort === 'gain' ? ' on' : ''}" data-csort="gain">TOP GAINERS</button>
        <button type="button" class="tr-mini${sort === 'sig' ? ' on' : ''}" data-csort="sig">BEST SIGNALS</button>
      </div>
      <div class="cr-list">${rows || '<div class="tr-empty">No coin matches "' + E(T.cryptoQ || '') + '".</div>'}</div>
      ${log ? `<div class="tr-log" style="margin-top:7px">${log}</div>` : ''}
      <div class="tr-note" style="margin-top:8px">
        <b>All crypto prices are shown in Indian rupees (₹)</b> — converted at 1 USD = ₹88; the $ value is shown small next to P&amp;L.
        <b>Shared AI limit:</b> stocks + crypto together never invest more than your AI limit (set it in AI TRADING FUNDS) — crypto trade size is capped to the free part of that limit.
        <b>AI search:</b> top 120 coins are checked, ranked by signal + move potential, and the same coin is <b>not bought again for 24 hours</b> (just-closed coin rests 30 min) — after an exit the engine searches the next best coin. When AI keys are configured, every AI is asked before buying.
        <b>Honest limit:</b> crypto spot is legal in India via KYC exchanges (30% tax + 1% TDS).
        Crypto options/derivatives are <b>not permitted</b> for Indian residents under FEMA.
        This panel shows live prices + AI signals. To place <b>real spot orders</b>, connect your own exchange API key in <b>CRYPTO EXCHANGE · REAL SPOT</b> above.
      </div>${msg}`);
  }

  /* Keep typed values and cursor position across live re-renders. */
  function captureInputs(root) {
    const vals = {};
    root.querySelectorAll('input,select').forEach(el => { if (el.id) vals[el.id] = el.value; });
    const a = document.activeElement;
    const act = (a && root.contains(a) && a.id) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
    return { vals, act };
  }
  function restoreInputs(root, snap) {
    if (!snap) return;
    root.querySelectorAll('input,select').forEach(el => {
      if (el.id && snap.vals[el.id] !== undefined && snap.vals[el.id] !== el.value) el.value = snap.vals[el.id];
    });
    if (snap.act) {
      const el = $(snap.act.id);
      if (el && root.contains(el)) {
        try { el.focus(); if (snap.act.s != null && el.setSelectionRange) el.setSelectionRange(snap.act.s, snap.act.e); } catch (e) { /* ignore */ }
      }
    }
  }

  /* ====================================================================
     STOCK ORDER TICKET — real orders on the connected broker (Kite / Upstox)
     Equity: intraday (MIS) or delivery / DP (CNC on Kite, D on Upstox).
     Options: CE / PE contracts, intraday (MIS) or carry (NRML on Kite, D on Upstox).
     ==================================================================== */
  function ticketQty() {
    const tk = T.tk;
    const n = Math.floor(Number(tk.qty) || 0);
    if (!(n > 0)) return 0;
    if (tk.seg === 'OPT') return n * (Number(tk.sel && tk.sel.lot) || 1);
    return n;
  }

  function renderTicket() {
    const tk = T.tk;
    const pill = $('tkPill');
    if (!pill) return;
    const s = T.status || {};
    const live = !!s.connected;
    pill.className = 'tr-pill ' + (live ? 'on' : 'off');
    pill.textContent = live ? String(s.brokerLabel || s.broker || 'BROKER').toUpperCase() + ' LIVE' : 'NO BROKER';
    document.querySelectorAll('#tkSegRow [data-tk-seg]').forEach(b => b.classList.toggle('on', b.dataset.tkSeg === tk.seg));
    const prods = tk.seg === 'OPT'
      ? [['MIS', 'INTRADAY (MIS)'], ['NRML', 'CARRY (NRML)']]
      : [['MIS', 'INTRADAY (MIS)'], ['CNC', 'DELIVERY / DP (CNC)']];
    if (!prods.some(p => p[0] === tk.product)) tk.product = 'MIS';
    const pr = $('tkProdRow');
    if (pr) {
      const psig = tk.seg + '|' + tk.product;
      if (pr.dataset.sig !== psig) {
        pr.dataset.sig = psig;
        paint(pr, prods.map(([v, l]) => `<button type="button" class="tr-mini${tk.product === v ? ' on' : ''}" data-tk-prod="${v}">${l}</button>`).join(''));
      }
    }
    document.querySelectorAll('#tkSideRow [data-tk-side]').forEach(b => {
      b.classList.toggle('on', b.dataset.tkSide === tk.side);
      b.classList.toggle('sell', b.dataset.tkSide === 'SELL' && tk.side === 'SELL');
    });
    const bl = $('tkBrokerLine');
    if (bl) paint(bl, live
      ? `Active broker: <b>${E(s.brokerLabel || s.broker)}</b> · market <b style="color:${s.marketOpen ? 'var(--grn)' : 'var(--org)'}">${s.marketOpen ? 'OPEN' : 'CLOSED'}</b>${(s.marketInfo && s.marketInfo.reason) ? ` <span style="color:var(--mut)">(${E(s.marketInfo.reason)})</span>` : ''}`
      : 'Connect Kite or Upstox below to send real orders.');
    const si = $('tkSearch');
    if (si) si.placeholder = tk.seg === 'OPT' ? 'Search option — RELIANCE 2500 CE, NIFTY 26000 PE…' : 'Search stock — RELIANCE, TCS, INFY, BSE…';
    const res = $('tkResults');
    if (res) {
      const rsig = tk.resultsKey || '';
      if (res.dataset.sig !== rsig) {
        res.dataset.sig = rsig;
        paint(res, !tk.results.length ? '' : tk.results.map((r, i) =>
          `<div class="tk-res" data-tk-i="${i}" role="button" tabindex="0"><b>${E(r.symbol)}</b><span class="ex">${E(r.exchange)}</span><span>${E(r.type === 'EQ' ? 'EQ' : r.type + ' ' + r.strike + ' · ' + r.expiry + ' · lot ' + r.lot)}</span></div>`).join(''));
      }
    }
    const sel = $('tkSel');
    if (sel) {
      const ssig = tk.sel ? JSON.stringify(tk.sel) : '';
      if (sel.dataset.sig !== ssig) {
        sel.dataset.sig = ssig;
        paint(sel, tk.sel
          ? `<div class="tk-sel"><b>${E(tk.sel.symbol)}</b> <span class="ex">${E(tk.sel.exchange)}</span> <span class="tr-pill">${E(tk.sel.type === 'EQ' ? 'EQUITY' : tk.sel.type + ' · ' + tk.sel.strike + ' · ' + tk.sel.expiry + ' · lot ' + tk.sel.lot)}</span> <button class="tr-mini" type="button" id="tkClearSel">CHANGE</button></div>`
          : `<div class="tr-note" style="margin-top:5px">Search and pick a ${tk.seg === 'OPT' ? 'CE / PE option contract' : 'stock (NSE or BSE)'} above.</div>`);
      }
    }
    const ql = $('tkQtyLbl');
    if (ql) ql.textContent = tk.seg === 'OPT' ? 'Lots (1 lot = ' + ((tk.sel && tk.sel.lot) || '?') + ' shares)' : 'Quantity (shares)';
    const ot = $('tkOtype');
    if (ot && ot.value !== tk.otype) ot.value = tk.otype;
    const showPx = tk.otype === 'LIMIT' || tk.otype === 'SL';
    const showTr = tk.otype === 'SL' || tk.otype === 'SL-M';
    const pl = $('tkPriceLbl'), tl = $('tkTrigLbl');
    if (pl) pl.style.display = showPx ? '' : 'none';
    if (tl) tl.style.display = showTr ? '' : 'none';
    const ll = $('tkLtpLine');
    if (ll) {
      const qty = ticketQty();
      const px = (tk.otype === 'LIMIT' || tk.otype === 'SL') ? (Number(tk.price) || 0)
        : tk.otype === 'SL-M' ? (Number(tk.trigger) || 0) : (Number(tk.ltp) || 0);
      const est = qty > 0 && px > 0 ? qty * px : 0;
      const cap = Number(s.maxOrderValue) || 100000;
      paint(ll, tk.sel
        ? `<span>LTP <b>${tk.ltp != null ? '₹' + num(tk.ltp) : (tk.ltpErr ? '—' : '…')}</b></span><span>Qty <b>${qty > 0 ? qty : '—'}</b></span><span>Est. value <b style="color:${est > cap ? 'var(--red)' : 'var(--tx)'}">${est > 0 ? money(est) : '—'}</b></span>${tk.ltpErr && tk.ltp == null ? `<span style="color:var(--org)">${E(tk.ltpErr)}</span>` : ''}`
        : `<span>Pick a contract to see live LTP and order value.</span>`);
    }
    const capEl = $('tkCap');
    if (capEl) capEl.textContent = money(Number(s.maxOrderValue) || 100000);
    const sb = $('tkSend');
    if (sb) {
      sb.disabled = !!tk.busy;
      sb.className = 'tr-btn' + (tk.side === 'SELL' ? ' stop' : '');
      const confirming = tk.confirmAt && Date.now() - tk.confirmAt < 8000;
      sb.textContent = tk.busy ? 'SENDING…' : confirming ? 'CONFIRM · SEND REAL ' + tk.side + ' ORDER' : (tk.side === 'SELL' ? 'REVIEW SELL ORDER' : 'REVIEW BUY ORDER');
    }
    const cb = $('tkCancel');
    if (cb) {
      const r = tk.result;
      const open = r && r.order && r.order.orderId && r.fill && !/COMPLETE|REJECTED|CANCEL/i.test(String(r.fill.status || ''));
      cb.style.display = open ? '' : 'none';
    }
    const rr = $('tkResult');
    if (rr) {
      const rs = tk.err ? 'E:' + tk.err : (tk.result ? JSON.stringify(tk.result) : '');
      if (rr.dataset.sig !== rs) {
        rr.dataset.sig = rs;
        if (tk.err) paint(rr, `<div class="tr-note" style="margin-top:7px;color:var(--red)"><b>Order not sent:</b> ${E(tk.err)}</div>`);
        else if (tk.result) {
          const r = tk.result, f = r.fill || {};
          const stt = f.status || 'SENT';
          const ok = !/REJECTED|CANCELLED/i.test(stt);
          paint(rr, `<div class="tr-note" style="margin-top:7px;color:${ok ? 'var(--grn)' : 'var(--red)'}"><b>${E(r.brokerLabel || r.broker || 'Broker')} order ${E((r.order && r.order.orderId) || '')} → ${E(stt)}</b>${f.filled ? ' · filled ' + f.filled : ''}${f.average ? ' @ ₹' + num(f.average) : ''}${f.message ? ' · ' + E(f.message) : ''}</div>`);
        } else paint(rr, '');
      }
    }
  }

  async function ticketSearch() {
    const tk = T.tk;
    const q = String(tk.q || '').trim();
    const seq = ++tk.searchSeq;
    if (!q) { tk.results = []; tk.resultsKey = 'empty'; renderTicket(); return; }
    try {
      const ex = tk.seg === 'OPT' ? '&exchange=FO' : '';
      const d = await apiGet('/api/broker/search?q=' + encodeURIComponent(q) + ex);
      if (seq !== tk.searchSeq) return;
      let list = Array.isArray(d.results) ? d.results : [];
      list = tk.seg === 'OPT' ? list.filter(r => r.type === 'CE' || r.type === 'PE') : list.filter(r => r.type === 'EQ');
      tk.results = list.slice(0, 20);
      tk.resultsKey = q + '|' + tk.seg + '|' + tk.results.map(r => r.symbol + r.exchange).join(',');
    } catch (e) {
      if (seq !== tk.searchSeq) return;
      tk.results = [];
      tk.resultsKey = 'err|' + q + '|' + (e.message || '');
    }
    renderTicket();
  }

  async function ticketLtp(force) {
    const tk = T.tk;
    const sel = tk.sel;
    if (!sel) return;
    const s = T.status || {};
    if (!s.connected) { tk.ltp = null; tk.ltpErr = 'No broker connected'; return; }
    const key = sel.exchange + ':' + sel.symbol;
    const now = Date.now();
    if (!force && tk.ltpFor === key && now - tk.ltpAt < 5000) return;
    if (tk.ltpBusy) return;
    tk.ltpBusy = true;
    try {
      const d = await apiGet('/api/broker/ltp?exchange=' + encodeURIComponent(sel.exchange) + '&symbol=' + encodeURIComponent(sel.symbol));
      if (tk.sel !== sel) { tk.ltpBusy = false; return; }
      tk.ltpFor = key; tk.ltpAt = Date.now();
      tk.ltp = d && d.ltp != null ? Number(d.ltp) : null;
      tk.ltpErr = tk.ltp == null ? 'LTP not available' : '';
    } catch (e) {
      if (tk.sel === sel) { tk.ltpFor = key; tk.ltpAt = Date.now(); tk.ltp = null; tk.ltpErr = e.message || 'LTP failed'; }
    }
    tk.ltpBusy = false;
    renderTicket();
  }

  async function ticketSend() {
    const tk = T.tk;
    if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
    if (tk.busy) return;
    tk.err = '';
    const s = T.status || {};
    if (!s.connected) { tk.err = 'No broker connected. Connect Zerodha Kite or Upstox first.'; tk.result = null; renderTicket(); return; }
    if (!tk.sel) { tk.err = 'Pick a stock or option contract first.'; renderTicket(); return; }
    const qty = ticketQty();
    if (!(qty > 0)) { tk.err = tk.seg === 'OPT' ? 'Enter lots (at least 1).' : 'Enter quantity (at least 1 share).'; renderTicket(); return; }
    const price = Number(tk.price) || 0, trigger = Number(tk.trigger) || 0;
    if ((tk.otype === 'LIMIT' || tk.otype === 'SL') && !(price > 0)) { tk.err = 'Enter a price greater than 0.'; renderTicket(); return; }
    if ((tk.otype === 'SL' || tk.otype === 'SL-M') && !(trigger > 0)) { tk.err = 'Enter a trigger price greater than 0.'; renderTicket(); return; }
    const now = Date.now();
    if (!tk.confirmAt || now - tk.confirmAt > 8000) {
      tk.confirmAt = now;
      renderTicket();
      setTimeout(() => { if (T.tk.confirmAt === now) { T.tk.confirmAt = 0; renderTicket(); } }, 8200);
      return;
    }
    tk.confirmAt = 0;
    tk.busy = true; tk.result = null; renderTicket();
    try {
      const body = { symbol: tk.sel.symbol, exchange: tk.sel.exchange, side: tk.side, qty, orderType: tk.otype, product: tk.product };
      if (tk.otype === 'LIMIT' || tk.otype === 'SL') body.price = price;
      if (tk.otype === 'SL' || tk.otype === 'SL-M') body.triggerPrice = trigger;
      const r = await post('/api/broker/order', body);
      tk.result = r;
      flash((r.brokerLabel || 'Broker') + ' ' + tk.side + ' ' + tk.sel.symbol + ' sent — order ' + ((r.order && r.order.orderId) || ''), true);
    } catch (e) { tk.err = e.message || 'Order failed'; }
    tk.busy = false;
    renderTicket();
    refresh(true);
  }

  async function ticketCancel() {
    const tk = T.tk;
    const r = tk.result;
    if (!r || !r.order || !r.order.orderId) return;
    tk.busy = true; tk.err = ''; renderTicket();
    try {
      await post('/api/broker/cancel', { orderId: r.order.orderId });
      tk.result = Object.assign({}, r, { fill: { status: 'CANCEL SENT', message: 'Cancel request sent for order ' + r.order.orderId } });
      flash('Cancel sent for order ' + r.order.orderId, true);
    } catch (e) { tk.err = 'Cancel: ' + e.message; }
    tk.busy = false;
    renderTicket();
  }

  /* ====================================================================
     CRYPTO EXCHANGE · REAL SPOT — the owner's own exchange account.
     ==================================================================== */
  function cxLivePrice() {
    const inp = $('cxCoin');
    const coin = String((inp && inp.value) || 'BTC').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const coins = (T.crypto && Array.isArray(T.crypto.coins)) ? T.crypto.coins : [];
    const c = coins.find(x => x.short === coin);
    return c ? { coin, price: c.price } : { coin, price: null };
  }
  function updateCxLivePx() {
    const el = $('cxLivePx');
    if (!el) return;
    const lp = cxLivePrice();
    paint(el, lp.price != null ? `Live ${E(lp.coin)} ≈ <b>${cryptoPx(lp.price)}</b>` : '');
  }

  function renderCryptoEx() {
    const pill = $('trCxPill'), body = $('trCxBody');
    if (!pill || !body) return;
    const st = T.cx || {};
    const conn = !!st.connected;
    pill.className = 'tr-pill ' + (conn ? (st.autoReal ? 'on' : 'warn') : 'off');
    pill.textContent = conn ? (st.autoReal ? 'REAL AUTO ON' : 'CONNECTED') : (st.configured ? 'NOT VERIFIED' : 'NOT CONNECTED');
    const exs = Array.isArray(st.exchanges) ? st.exchanges : [];
    const cur = exs.find(x => x.id === st.exchange) || {
      id: st.exchange || 'coindcx', label: st.label || 'CoinDCX', quote: st.quote || 'INR', quoteLabel: st.quoteLabel || '₹',
      apiPage: st.apiPage || '', steps: st.steps || '', fields: st.fields || ['apiKey', 'apiSecret']
    };
    const bal = st.balances || null;
    const assets = (bal && Array.isArray(bal.assets)) ? bal.assets : [];
    const last = T.cxLast || (Array.isArray(st.recent) && st.recent[0]) || null;
    const sig = JSON.stringify([
      st.exchange, conn, st.autoReal, st.tradeQuote, st.maxQuote, st.maskedKey, st.quote, st.quoteLabel, st.label,
      bal && bal.at, bal && bal.quoteFree, bal && bal.quoteLocked, assets.length, assets[0] && assets[0].coin,
      last && last.orderId, last && last.status, T.cxEdit, T.cxPick, T.cxMsg, T.cxMsgBad, T.cxBusy, T.cxSide, T.cxType,
      T.cxConfirm && (Date.now() - T.cxConfirm < 8000), st.lastError, T.crypto && T.crypto.at
    ]);
    if (body.dataset.sig === sig) { updateCxLivePx(); return; }
    const snap = captureInputs(body);
    body.dataset.sig = sig;
    const msg = T.cxMsg ? `<div class="tr-note" style="margin-top:6px;color:${T.cxMsgBad ? 'var(--red)' : 'var(--grn)'}">${E(T.cxMsg)}</div>` : '';
    const qfmt = v => st.quote === 'INR' ? money(v) : num(v, 2) + ' USDT';
    let html = '';
    if (!conn && !T.cxEdit && !T.cxPick) {
      // Exchange list with CONNECT buttons (same idea as the broker list).
      html += `
        <div class="tr-note">Choose your crypto exchange → click <b>CONNECT</b> → open the exchange's own API page (log in there), create a key with <b>Spot Trade ON</b> and <b>Withdrawals OFF</b>, then paste it once. Your key stays on the server and is never shown again. Crypto exchanges do not offer a browser login for trading APIs, so the one-time API key is required.</div>
        <div class="tr-log" style="margin-top:7px">${exs.map(x => `<div class="tr-log-row"><time>${x.connected ? 'LIVE' : 'SPOT'}</time><span><b>${E(x.label)}</b> — ${x.connected ? 'connected' : 'not connected'} · <button class="tr-mini" type="button" data-cx-pick="${E(x.id)}">${x.connected ? 'OPEN' : 'CONNECT'}</button></span></div>`).join('')}</div>
        ${st.lastError ? `<div class="tr-note" style="margin-top:6px;color:var(--red)">Last error: ${E(st.lastError)}</div>` : ''}
        ${msg}`;
    } else if (!conn || T.cxEdit) {
      const pick = exs.find(x => x.id === T.cxPick) || cur;
      html += `
        <div class="tr-note">${E(pick.steps || '')}</div>
        <div class="tr-note" style="margin-top:5px">Crypto exchanges do not offer a browser login for trading APIs. Open your exchange's own API page, log in there, create a key with <b>Spot Trade ON</b> and <b>Withdrawals OFF</b>, then paste it here. Your key stays on the server and is never shown again.</div>
        <div class="tk-row" style="margin-top:7px">${exs.map(x => `<button type="button" class="tr-mini${x.id === pick.id ? ' on' : ''}" data-cx-ex="${E(x.id)}">${E(x.label)}${x.connected ? ' ✓' : ''}</button>`).join('')}</div>
        <div class="tr-actions" style="margin-top:7px">
          <a class="tr-btn ghost" href="${E(pick.apiPage || '#')}" target="_blank" rel="noopener" style="text-decoration:none;text-align:center">OPEN ${E(String(pick.label || '').toUpperCase())} API PAGE ↗</a>
        </div>
        <div class="tr-auto-grid" style="margin-top:7px">
          <label>API key<input id="cxKey" autocomplete="off" placeholder="${E(pick.label)} API key"></label>
          <label>API secret<input id="cxSecret" type="password" autocomplete="off" placeholder="API secret"></label>
        </div>
        ${(pick.fields || []).includes('passphrase') ? `<div class="tr-auto-grid" style="margin-top:6px"><label>Passphrase (OKX)<input id="cxPass" type="password" autocomplete="off" placeholder="API passphrase"></label><label>&nbsp;</label></div>` : ''}
        <div class="tr-actions" style="margin-top:7px">
          <button class="tr-btn" id="cxConnect" type="button" ${T.cxBusy ? 'disabled' : ''}>${T.cxBusy ? 'TESTING…' : 'CONNECT & TEST'}</button>
          <button class="tr-btn ghost" id="cxCancelEdit" type="button">BACK</button>
        </div>
        ${st.lastError ? `<div class="tr-note" style="margin-top:6px;color:var(--red)">Last error: ${E(st.lastError)}</div>` : ''}
        ${msg}`;
    } else {
      html += `
        <div class="tr-note">Connected to <b>${E(st.label)}</b> · key <b>${E(st.maskedKey || '••••')}</b> · quote currency <b>${E(st.quote)}</b>. Money stays on ${E(st.label)} — this app never holds funds and has no deposit / withdrawal / KYC.</div>
        ${bal ? `<div class="tr-funds" style="margin-top:7px">
            <div><span>${E(st.label)} ${E(st.quote)} available</span><b>${qfmt(bal.quoteFree)}</b></div>
            <div><span>Locked</span><b>${qfmt(bal.quoteLocked)}</b></div>
          </div>
          ${assets.length ? `<div class="tr-log" style="margin-top:6px">${assets.slice(0, 6).map(a => `<div class="tr-log-row"><time>${E(a.coin)}</time><span>free ${num(a.free, 6)}${a.locked ? ' · locked ' + num(a.locked, 6) : ''}</span></div>`).join('')}</div>` : ''}`
          : '<div class="tr-note" style="margin-top:6px">Balance not loaded yet.</div>'}
        <div class="tr-auto-grid" style="margin-top:8px">
          <label>Amount per AI trade (${E(st.quoteLabel)})<input id="cxTradeAmt" type="number" min="1" step="1" value="${E(st.tradeQuote)}"></label>
          <label>&nbsp;<button class="tr-btn ghost" id="cxAmtSave" type="button">SAVE AMOUNT</button></label>
        </div>
        <div class="tr-actions" style="margin-top:6px">
          <button class="tr-btn ${st.autoReal ? 'stop' : ''}" id="cxAutoBtn" type="button">${st.autoReal ? 'AUTO REAL TRADES ON ✓ — TAP TO TURN OFF' : 'AUTO REAL TRADES OFF — TAP TO TURN ON'}</button>
        </div>
        <div class="tr-note" style="margin-top:5px">When ON, each AI BUY signal on the top 120 coins places a real spot market buy of ${E(st.quoteLabel)}${E(st.tradeQuote)} on ${E(st.label)}, and sells automatically on target / stop / trail. SELL signals without a holding stay analysis-only (spot cannot short).</div>
        <div class="tr-h" style="margin-top:10px">MANUAL SPOT ORDER <span class="sp"></span><em>real order on ${E(st.label)}</em></div>
        <div class="tr-auto-grid" style="margin-top:6px">
          <label>Coin (e.g. BTC, ETH, SOL)<input id="cxCoin" autocomplete="off" placeholder="BTC" value="${E(T.cxCoin || 'BTC')}"></label>
          <label>Order type<select id="cxType"><option value="MARKET"${T.cxType === 'MARKET' ? ' selected' : ''}>MARKET</option><option value="LIMIT"${T.cxType === 'LIMIT' ? ' selected' : ''}>LIMIT</option></select></label>
        </div>
        <div class="tk-row" style="margin-top:6px">
          <button type="button" class="tr-mini${T.cxSide === 'BUY' ? ' on' : ''}" data-cx-side="BUY">BUY</button>
          <button type="button" class="tr-mini${T.cxSide === 'SELL' ? ' on' : ''}" data-cx-side="SELL">SELL</button>
          <span class="sp"></span><span class="tr-note" id="cxLivePx"></span>
        </div>
        <div class="tr-auto-grid" style="margin-top:6px">
          ${T.cxSide === 'BUY'
            ? `<label>Amount to spend (${E(st.quoteLabel)})<input id="cxBuyAmt" type="number" min="0" step="any" inputmode="decimal" placeholder="e.g. 500"></label>`
            : `<label>Coin quantity to sell<input id="cxSellQty" type="number" min="0" step="any" inputmode="decimal" placeholder="e.g. 0.001"></label>`}
          ${T.cxType === 'LIMIT' ? `<label>Limit price (${E(st.quoteLabel)})<input id="cxLimit" type="number" min="0" step="any" inputmode="decimal" placeholder="limit price"></label>` : ''}
        </div>
        <div class="tr-actions" style="margin-top:7px">
          <button class="tr-btn${T.cxSide === 'SELL' ? ' stop' : ''}" id="cxSend" type="button" ${T.cxBusy ? 'disabled' : ''}>${T.cxBusy ? 'SENDING…' : (T.cxConfirm && Date.now() - T.cxConfirm < 8000 ? 'CONFIRM · SEND REAL ' + T.cxSide + ' ORDER' : 'REVIEW ' + T.cxSide + ' ORDER')}</button>
          ${last && last.orderId && (last.status === 'OPEN' || last.status === 'PARTIAL') ? `<button class="tr-btn ghost" id="cxCancelOrder" type="button">CANCEL ORDER ${E(last.orderId)}</button>` : ''}
        </div>
        ${last ? `<div class="tr-note" style="margin-top:6px">Last order: <b>${E(last.side)} ${E(last.coin)}</b> · ${E(last.status)} · ${E(last.filledQty || 0)} ${E(last.coin)}${last.avgPrice ? ' @ ' + num(last.avgPrice, 6) + ' ' + E(last.quote || st.quote) : ''}${last.price ? ' · limit ' + num(last.price, 6) : ''} · order ${E(last.orderId)}${last.note ? ' · ' + E(last.note) : ''}</div>` : ''}
        <div class="tr-actions" style="margin-top:8px">
          <button class="tr-btn ghost" id="cxEdit" type="button">CHANGE EXCHANGE / KEYS</button>
          <button class="tr-btn stop" id="cxDisconnect" type="button">DISCONNECT</button>
        </div>
        ${msg}`;
    }
    const recent = Array.isArray(st.recent) ? st.recent.slice(0, 4) : [];
    const log = Array.isArray(st.log) ? st.log.slice(0, 5) : [];
    html += `${recent.length ? `<div class="tr-log" style="margin-top:7px">${recent.map(r => `<div class="tr-log-row"><time>${tm(r.at)}</time><span>${E(r.side)} ${E(r.coin)} · ${E(r.status)} · ${E(r.filledQty || 0)} ${E(r.coin)}${r.avgPrice ? ' @ ' + num(r.avgPrice, 6) : ''} · ${E(r.label || '')}</span></div>`).join('')}</div>` : ''}
      ${log.length ? `<div class="tr-log" style="margin-top:6px">${log.map(l => `<div class="tr-log-row"><time>${tm(l.at)}</time><span>${E(l.text)}</span></div>`).join('')}</div>` : ''}
      <div class="tr-note" style="margin-top:8px"><b>Honest limit:</b> ${E(st.note || 'Your own exchange account, SPOT only. No futures, options or leverage. Money stays on the exchange — this app never holds funds. Crypto gains: 30% tax + 1% TDS.')}</div>`;
    paint(body, html);
    restoreInputs(body, snap);
    updateCxLivePx();
  }

  /* ====================================================================
     AI BRAIN — the live analysis behind the auto-pilot's next decision.
     Shows the top pick, confidence, every factor (+/- points), indicators,
     news, sector, market regime, Vishwajeet model, backtest and AI votes.
     ==================================================================== */
  /* ---------------- AI SABHA helpers (every AI's name, vote, reply) ----------------
     The trading UI shows every configured AI by name on BOTH sides: the stock /
     option AI BRAIN and the crypto panel. Each vote carries the AI's round-1
     view, its reply to the other AIs (round 2) and its final view. */
  function aiRosterChips(list) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return '<span class="tr-mini">No AI list loaded yet.</span>';
    return arr.map(p => {
      const nm = p.configured ? (p.label || p.name) : p.name;
      return `<span class="tr-mini${p.configured ? ' on' : ''}" title="${E(p.configured ? (p.label || p.name) + ' · model: ' + (p.model || '') : 'No key saved — add a key on /aisetup (free options exist)')}">${E(nm)}${p.configured ? ' ✓' : ' · NO KEY'}</span>`;
    }).join(' ');
  }
  function aiDebateBody(d) {
    if (!d) return '';
    const r1 = Array.isArray(d.round1) ? d.round1 : [];
    const fin = Array.isArray(d.final) ? d.final : [];
    const ok1 = r1.filter(p => p.ok);
    const finalBy = new Map(fin.map(v => [v.id, v]));
    const rows = ok1.map(p => {
      const v = finalBy.get(p.id) || {};
      const fv = v.view || p.view || 'WAIT';
      const fc = v.confidence != null ? v.confidence : (p.confidence || 0);
      const changed = !!(v.changed || (p.view && v.view && p.view !== v.view));
      const cls = fv === 'BUY' ? 'on' : fv === 'SELL' ? 'off' : 'warn';
      const why = v.reason || p.reason || '';
      const reply = v.reply || '';
      const msg = reply ? ('"' + reply + '"' + (why && why !== reply ? ' — ' + why : '')) : why;
      const pill = changed
        ? `<span class="tr-pill warn">R1 ${E(p.view)} ${E(String(p.confidence || 0))}% → ${E(fv)} ${E(String(fc))}%</span>`
        : `<span class="tr-pill ${cls}">${E(fv)} ${E(String(fc))}%</span>`;
      const why1 = p.reason && changed && p.reason !== why ? `round 1: "${E(String(p.reason).slice(0, 110))}" · ` : '';
      return `<div class="br-vote"><b>${E(p.name)}</b>${pill}<em>${why1}${msg ? E(String(msg).slice(0, 220)) : '—'}</em></div>`;
    }).join('');
    const errors = (d.errors || []).length
      ? `<div class="tr-note" style="margin-top:4px">No answer: ${E((d.errors || []).join(' · ').slice(0, 260))}</div>` : '';
    const changedN = (d.changed || []).length ? ` · view changed after hearing others: <b>${E((d.changed || []).join(', '))}</b>` : '';
    const cons = d.consensus ? ` · weighted consensus <b>${E(d.consensus.view)} ${E(String(d.consensus.confidence))}%</b>` : '';
    const status = d.ok === false ? ' · <span class="down">BLOCKED</span>' : d.ok ? ' · <span class="up">CONFIRMED</span>' : '';
    return `<div class="tr-note" style="margin-bottom:5px"><b>${E(d.symbol || '')} ${E(d.decision || '')}</b> · ${tm(d.at)} · ${E(String(d.rounds || 1))} round${(d.rounds || 1) > 1 ? 's' : ''}${status}${changedN}${cons}${d.note ? ' · ' + E(d.note) : ''}</div>
      ${rows ? `<div class="br-votes">${rows}</div>` : ''}
      ${ok1.length > 1 ? '<div class="tr-note" style="margin-top:4px">Round 1: every AI answered alone. Round 2: each AI read the others and replied above before its final vote. Opinions only — stop-loss and daily loss cap always win.</div>' : ''}
      ${errors}`;
  }

  /* AI EVOLUTION SABHA (v200): every configured AI proposes one improvement
     idea, all AIs discuss + vote, the winner is auto-applied when runtime-safe
     (tuning / lesson) and code-level ideas are saved honestly to the roadmap.
     Also shows EVERY AI AT WORK on stock + crypto + evolution. */
  function aiEvolutionBlock(aiList, su, canRun) {
    const evo = (su && su.evolution) || null;
    const work = (su && su.aiWork) || null;
    const cfgN = (aiList || []).filter(p => p.configured).length;
    const busy = !!T.aiEvolveBusy;
    const workBusy = !!T.aiWorkBusy;
    const btn = `<button class="tr-btn ghost" id="trAiEvolve" type="button"${canRun && cfgN && !busy ? '' : ' disabled'}>${busy ? 'ALL AIs THINKING · PROPOSING + VOTING…' : 'ASK ALL AIs · SELF-UPDATE NOW'}</button>`;
    const workBtn = `<button class="tr-btn ghost" id="trAiWork" type="button"${canRun && cfgN && !workBusy ? '' : ' disabled'}>${workBusy ? 'PUTTING ALL AIs TO WORK…' : 'PUT ALL AIs TO WORK NOW · STOCK + CRYPTO'}</button>`;
    let body = '';
    if (evo && evo.last && evo.last.available) {
      const last = evo.last;
      const props = Array.isArray(last.proposals) ? last.proposals : [];
      const votes = Array.isArray(last.votes) ? last.votes : [];
      const win = evo.winner || last.winner || null;
      const winnerPid = win && win.pid;
      const applied = evo.applied || null;
      const tallyByPid = {};
      (last.tally || []).forEach(t => { tallyByPid[t.pid] = t; });
      const propRows = props.map(p => {
        const t = tallyByPid[p.pid] || { votes: 0, weight: 0 };
        const isWin = p.pid === winnerPid;
        const badge = isWin
          ? (applied && applied.runtime ? `<span class="tr-pill on">APPLIED · ${E(String(applied.kind || 'runtime').toUpperCase())}</span>` : `<span class="tr-pill warn">ROADMAP · NEEDS CODE DEPLOY</span>`)
          : `<span class="tr-pill off">NOT CHOSEN</span>`;
        const voteTxt = t.votes ? (t.votes + ' vote' + (t.votes > 1 ? 's' : '') + ' · weight ' + Number(t.weight || 0).toFixed(1)) : 'no vote';
        return `<div class="br-vote"><b>${E(p.pid)} · ${E(p.title || '')}</b>${badge}<em>by ${E(p.by || 'AI')} · ${E(p.area || 'other')} · risk ${E(p.risk || 'low')} · ${E(voteTxt)} — ${E(String(p.change || '').slice(0, 200))}${p.why ? ' · why: ' + E(String(p.why).slice(0, 120)) : ''}${p.unsafe ? ' · <b class="down">SAFETY FLAG: not auto-applied</b>' : ''}</em></div>`;
      }).join('');
      const voteRows = votes.filter(v => v.ok).map(v => `<div class="br-vote"><b>${E(v.name || v.id || 'AI')}</b><span class="tr-pill ${v.vote === winnerPid ? 'on' : 'warn'}">voted ${E(v.vote || '—')} · ${E(String(v.confidence || 0))}%</span><em>${E(String(v.reply || v.reason || '').slice(0, 190))}${v.amend ? ' · amend: ' + E(String(v.amend).slice(0, 110)) : ''}</em></div>`).join('');
      const errs = votes.filter(v => !v.ok || v.error);
      body = `<div class="tr-note" style="margin-bottom:5px"><b>${win ? 'Winner: ' + E(win.pid) + ' · ' + E(win.title || '') + ' — by ' + E(win.by || 'AI') : 'No winning idea'}</b> · ${tm(evo.at || last.at)} · ${props.length} idea(s) from ${E(String(last.answered || 0))} AI(s) · ${votes.filter(v => v.ok).length} vote(s)</div>
        ${applied ? `<div class="tr-note" style="margin-bottom:5px"><b>Auto-applied now:</b> ${E(applied.text || (applied.runtime ? 'runtime update' : 'saved as roadmap'))}${evo.appliedLesson ? '<br><b>Lesson injected into every AI prompt:</b> ' + E(evo.appliedLesson) : ''}</div>` : ''}
        <div class="br-votes">${propRows || '<div class="tr-empty">No proposal came back.</div>'}</div>
        ${voteRows ? `<div class="br-sec" style="margin-top:8px">ROUND 2 · AI DISCUSSION &amp; VOTES</div><div class="br-votes">${voteRows}</div>` : ''}
        ${errs.length ? `<div class="tr-note" style="margin-top:4px">Some AIs did not answer: ${E(errs.map(v => (v.name || v.id) + ' (' + (v.error || 'failed') + ')').join(' · ').slice(0, 240))}</div>` : ''}`;
    } else if (evo && evo.last && evo.last.available === false) {
      body = `<div class="tr-note">All AI calls failed last time — check keys/models on <a class="tr-mini" href="/aisetup" target="_blank" rel="noopener">/aisetup</a>. Nothing was applied.</div>`;
    } else {
      body = `<div class="tr-note">${cfgN ? 'AI EVOLUTION SABHA has not run yet - press the button or it runs itself on the 6-hour self-update.' : 'No AI keys — add a key on /aisetup (free: Google Gemini, Groq, OpenRouter) so all AIs give ideas, discuss and pick the best one.'}</div>`;
    }
    const roadmap = (evo && Array.isArray(evo.roadmap)) ? evo.roadmap.slice(-6).reverse() : [];
    const roadmapBlock = roadmap.length ? `<div class="br-sec" style="margin-top:8px">ROADMAP · IDEAS THAT NEED THE NEXT CODE DEPLOY (advisory — NOT self-applied)</div>
      <div class="br-votes">${roadmap.map(r => `<div class="br-vote"><b>${E(r.title || '')}</b><span class="tr-pill warn">NEEDS CODE DEPLOY</span><em>by ${E(r.by || 'AI')} · ${E(r.area || 'other')} · risk ${E(r.risk || 'low')} — ${E(String(r.change || '').slice(0, 160))}</em></div>`).join('')}</div>` : '';
    const workRows = work && Array.isArray(work.rows) ? work.rows.filter(r => r.configured).map(r => {
      const hasTask = !!(r.tasks && r.tasks.length);
      const pillCls = hasTask ? 'on' : (r.lastError ? 'off' : 'warn');
      const pillTxt = hasTask ? 'WORKING' : (r.lastError ? 'ERROR' : 'READY');
      const times = [
        r.lastStockAt ? 'stock ' + tm(r.lastStockAt) : 'stock —',
        r.lastCryptoAt ? 'crypto ' + tm(r.lastCryptoAt) : 'crypto —',
        r.lastEvolveAt ? 'evolution ' + tm(r.lastEvolveAt) : 'evolution —'
      ].join(' · ');
      const need = [r.needsStock ? 'stock' : '', r.needsCrypto ? 'crypto' : '', r.needsEvolution ? 'evolution' : ''].filter(Boolean).join(' + ');
      const detail = hasTask
        ? r.tasks.join(' · ').slice(0, 220) + ' · last: ' + times + (need ? ' · next work round: ' + need : '')
        : (r.lastError ? 'last error: ' + r.lastError + ' · check the key/model on /aisetup' : 'No task yet - the AI WORK ROUND (every 5 min) will give it stock + crypto + evolution work');
      return `<div class="br-vote"><b>${E(r.name)}</b><span class="tr-pill ${pillCls}">${pillTxt}</span><em>${E(detail)}</em></div>`;
    }).join('') : '';
    const sched = (work && work.scheduler) || (su && su.aiWorkScheduler) || null;
    const schedLine = sched && sched.lastRun
      ? `<div class="tr-note" style="margin-bottom:5px"><b>Last AI WORK ROUND:</b> ${tm(sched.lastRun)}${sched.lastResult && sched.lastResult.ran ? ' — ' + E(sched.lastResult.ran.join(' · ').slice(0, 260)) : ''}</div>`
      : '';
    const workBlock = workRows ? `<div class="br-sec" style="margin-top:8px">EVERY AI AT WORK · STOCK + CRYPTO + EVOLUTION <small>${Math.max(0, Number(work.working) || 0)}/${Math.max(0, Number(work.configured) || 0)} working · auto every 5 min</small></div>
      <div class="tr-note" style="margin-bottom:5px">Every configured AI gets work in three places: stock/option debate + AI search, crypto debate/search (24x7), and AI evolution. <b>The AI WORK ROUND every 5 minutes</b> checks by itself which AI is idle/stale and gives it stock + crypto + evolution work - even when AI TRADE or CRYPTO AUTO is off (analysis only, no order). A failing AI shows its error here.</div>
      ${schedLine}
      <div class="br-votes">${workRows}</div>` : '';
    return `<div class="br-sec">AI EVOLUTION SABHA · SELF-UPDATE BY ALL AIs <small>every AI proposes · debates · votes · winner auto-applied safely</small></div>
      <div class="tr-note" style="margin-bottom:5px"><b>How it works:</b> each configured AI is asked for one concrete improvement idea (safe tuning parameter, lesson, scan/crypto rule or code-level idea). In <b>Round 2</b> all read each other's ideas, reply, and vote for the best idea (accuracy-weighted). If the winning idea is runtime-safe it is applied right away by itself (tuning / lesson / future prompts); an idea that needs a code change is honestly saved to the roadmap - <b>the app cannot rewrite its own code or push to GitHub</b>. The AI can never override safety rules (stop-loss, daily loss cap, no leverage/derivatives, no guaranteed profit).</div>
      <div class="br-chips" style="margin-bottom:5px">${aiRosterChips(aiList || [])}</div>
      <div class="tr-actions" style="margin-bottom:6px">${btn} ${workBtn}</div>
      ${body}
      ${roadmapBlock}
      ${workBlock}`;
  }

  function renderBrain() {
    const pill = $('trBrainPill'), body = $('trBrainBody');
    if (!pill || !body) return;
    const b = T.brain || {};
    const scan = b.scan || null;
    const auto = b.auto || {};
    const picks = (scan && Array.isArray(scan.picks)) ? scan.picks : [];
    const top = picks[0] || null;
    pill.className = 'tr-pill ' + (top ? (top.decision === 'LONG' ? 'on' : top.decision === 'SHORT' ? 'off' : 'warn') : '');
    pill.textContent = top ? (top.decision === 'LONG' ? 'BULLISH SETUP' : top.decision === 'SHORT' ? 'BEARISH SETUP' : 'SCANNING') : 'WAITING';
    const srch = T.aiSearch || b.aiSearch || null;
    const sig = JSON.stringify([scan && scan.at, top && top.symbol, top && top.decision, top && top.ai && top.ai.confidence, top && top.movePotentialPct, auto.on, auto.halted, auto.opt, auto.basket, auto.maxOpen, auto.signalsToday, auto.realizedPct, auto.pnl && auto.pnl.total, b.broker && b.broker.connected, (b.ai || []).filter(x => x.configured).length, (b.ai || []).map(x => (x.configured ? 1 : 0) + (x.label || x.name)).join(','), T.aiVotes && T.aiVotes.symbol, T.aiVotes && T.aiVotes.consensus && T.aiVotes.consensus.view, (T.aiVotes && T.aiVotes.providers || []).length, srch && srch.at, srch && srch.best && srch.best.symbol, srch && srch.candidates && srch.candidates.length, srch && srch.available, b.aiDebate && b.aiDebate.at, b.aiDebate && b.aiDebate.ok, T.aiDebateBusy ? 1 : 0, T.selfUpd && T.selfUpd.evolution && T.selfUpd.evolution.at, T.selfUpd && T.selfUpd.evolution && T.selfUpd.evolution.applied && T.selfUpd.evolution.applied.text, T.selfUpd && T.selfUpd.aiWork && T.selfUpd.aiWork.working, T.aiEvolveBusy ? 1 : 0, T.aiWorkBusy ? 1 : 0, T.selfUpd && T.selfUpd.aiWorkScheduler && T.selfUpd.aiWorkScheduler.lastRun]);
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    if (!top) {
      const noAiList = Array.isArray(b.ai) ? b.ai : [];
      const noAiCfg = noAiList.filter(x => x.configured).length;
      const noDb = b.aiDebate || null;
      const noCan = !!(T.auth && T.auth.authenticated && T.reauthed);
      const noRoster = noAiList.map(p => {
        const pill = p.configured ? '<span class="tr-pill on">READY</span>' : '<span class="tr-pill off">NO KEY</span>';
        return `<div class="br-vote"><b>${E(p.label || p.name)}</b>${pill}<em>${p.configured ? E(p.model || '') : 'no key — add one on /aisetup (free: Gemini, Groq, OpenRouter)'}</em></div>`;
      }).join('');
      paint(body, `<div class="tr-empty">The AI is waiting for the first market scan. It scans NSE + BSE automatically every 45 seconds during market hours (pre-market from 8:00 IST).</div>
        <div class="br-sec">AI SABHA — EVERY AI BY NAME <small>${noAiCfg ? noAiCfg + ' AI connected' : 'no AI keys'}</small></div>
        <div class="br-chips" style="margin-bottom:5px">${aiRosterChips(noAiList)}</div>
        <div class="br-votes">${noRoster || '<div class="tr-empty">AI list loading…</div>'}</div>
        <div class="br-sec">AI SABHA — LIVE COMMITTEE DEBATE</div>
        <div class="tr-actions" style="margin-bottom:6px"><button class="tr-btn ghost" id="trAiDebate" type="button"${noCan && !T.aiDebateBusy ? '' : ' disabled'}>${T.aiDebateBusy ? 'AI SABHA DEBATING…' : 'ASK ALL AIs NOW · STOCK DEBATE'}</button></div>
        ${noDb ? aiDebateBody(noDb) : `<div class="tr-note">${noAiCfg ? 'Waiting for the market scan - the AI SABHA debate will start soon.' : 'First add an AI key on /aisetup (free: Gemini, Groq, OpenRouter).'}</div>`}
        ${aiEvolutionBlock(noAiList, T.selfUpd, noCan)}
        <div class="tr-note" style="margin-top:7px">Engine: EMA 9/20/50/200 · Supertrend · MACD · RSI · Stochastic · Bollinger · ADX · ATR · OBV · volume surge · 20-bar breakout · 52-week high/low · relative strength vs NIFTY · candlestick patterns (hammer, engulfing, marubozu, stars) · news sentiment · sector strength · market regime · Vishwajeet model · backtest · learning from closed trades.</div>`);
      return;
    }
    const ai = top.ai || {};
    const lv = top.levels || {};
    const conf = Number(ai.confidence) || 0;
    const factors = Array.isArray(ai.factors) ? ai.factors : [];
    const maxPts = Math.max(1, ...factors.map(f => Math.abs(Number(f.pts) || 0)));
    const decCls = top.decision === 'LONG' ? 'long' : top.decision === 'SHORT' ? 'short' : '';
    const riskPct = lv.entry ? Math.abs((lv.entry - lv.stop) / lv.entry) * 100 : 0;
    const rewPct = lv.entry && lv.t2 ? Math.abs((lv.t2 - lv.entry) / lv.entry) * 100 : 0;
    const factorRows = factors.map(f => {
      const pts = Number(f.pts) || 0;
      const w = Math.min(100, Math.round((Math.abs(pts) / maxPts) * 100));
      return `<div class="br-fac"><span class="br-fac-n">${E(f.name)}</span><span class="br-fac-bar"><i class="${pts >= 0 ? 'up' : 'down'}" style="width:${w}%"></i></span><b class="${pts >= 0 ? 'up' : 'down'}">${pts > 0 ? '+' : ''}${pts}</b><em>${E(f.text || '')}</em></div>`;
    }).join('');
    const vish = ai.vishwajeet || {};
    const bt = top.backtest || {};
    const news = top.news || {};
    const sec = top.sector || null;
    const mkt = top.market || {};
    const ic = top.intraday || {};
    const fText = re => { const f = factors.find(x => re.test(x.name)); return f ? f.text : '—'; };
    const chips = [
      ['RSI', fText(/RSI/i)],
      ['MACD', fText(/MACD/i)],
      ['ADX', fText(/ADX/i)],
      ['ATR', ai.atrPct != null ? ai.atrPct + '%' : '—'],
      ['Move potential', top.movePotentialPct != null ? '~' + top.movePotentialPct + '% (ATR est., not a promise)' : '—'],
      ['Vishwajeet', (vish.signal || '—') + (vish.strength ? ' · ' + vish.strength : '')],
      ['Backtest', bt.trades ? (bt.winRate != null ? bt.winRate + '% win · ' + bt.trades + ' trades' : bt.trades + ' trades') : '—'],
      ['News', (news.label || 'NEUTRAL') + (news.score ? ' (' + news.score + ')' : '')],
      ['Sector', sec ? sec.name + ' ' + (sec.avgPct >= 0 ? '+' : '') + sec.avgPct + '%' : '—'],
      ['Market', mkt.note || (mkt.bias > 0 ? 'Bullish' : mkt.bias < 0 ? 'Bearish' : 'Neutral')],
      ['Intraday', ic.note || '—']
    ].map(([k, v]) => `<span class="br-chip"><em>${E(k)}</em><b>${E(v)}</b></span>`).join('');
    const others = picks.slice(1, 5).map(p => {
      const c = p.ai ? p.ai.confidence : 0;
      const l = p.levels || {};
      return `<div class="br-other"><b>${E(p.symbol)}</b><span class="ex">${E(p.exchange)}</span><span class="side ${p.decision === 'LONG' ? 'long' : 'short'}">${E(p.decision)}</span><span class="br-other-l">E ₹${num(l.entry)} · S ₹${num(l.stop)} · T ₹${num(l.t2)}${p.movePotentialPct != null ? ' · ~' + p.movePotentialPct + '% move est.' : ''}</span><span class="br-other-c">${c}%</span></div>`;
    }).join('');
    const aiCfg = (b.ai || []).filter(x => x.configured).map(x => x.name);
    const aiLine = aiCfg.length ? 'External AIs voting: ' + aiCfg.join(', ') : 'External AI keys: none configured — using the built-in quant engine (add keys on the AI setup page to add GPT / Claude / Gemini / DeepSeek / Sarvam votes).';
    const av = (T.aiVotes && T.aiVotes.symbol === top.symbol) ? T.aiVotes : null;
    const votes = av && Array.isArray(av.providers) ? av.providers : [];
    const voteRows = votes.map(v => `<div class="br-vote"><b>${E(v.name)}</b><span class="tr-pill ${v.ok ? (v.view === 'BUY' ? 'on' : v.view === 'SELL' ? 'off' : 'warn') : 'off'}">${v.ok ? E(v.view) + ' ' + v.confidence + '%' : 'ERROR'}</span><em>${E(v.ok ? (v.reason || '') : (v.error || ''))}</em></div>`).join('');
    const voteBlock = votes.length
      ? `<div class="br-votes">${voteRows}</div>${av.consensus ? `<div class="tr-note" style="margin-top:5px">Consensus: <b>${E(av.consensus.view)} ${av.consensus.confidence}%</b> · ${E(av.consensus.note || '')}</div>` : ''}`
      : `<div class="tr-note">${av && av.available === false ? 'No AI keys configured — add keys on the AI setup page to make GPT / Claude / Gemini / Grok / Llama vote on this pick. <a class="tr-mini" href="/aisetup" target="_blank" rel="noopener">ADD AI KEY (FREE) →</a>' : 'Asking the AIs for their vote…'}</div>`;
    let searchBlock = '';
    if (srch) {
      const sc = Array.isArray(srch.candidates) ? srch.candidates : [];
      const okProv = (srch.providers || []).filter(p => p.ok);
      const badProv = (srch.providers || []).filter(p => !p.ok);
      const rows = sc.map(c => {
        const cons = c.consensus;
        const isBest = srch.best && srch.best.symbol === c.symbol;
        const vs = (c.votes || []).map(v => `<span class="br-sv" title="${E(v.reason || '')}">${E(v.name || '')} <b class="${v.view === 'BUY' ? 'up' : v.view === 'SELL' ? 'down' : ''}">${E(v.view)} ${E(String(v.confidence))}%</b>${v.best ? ' ★' : ''}</span>`).join('');
        return `<div class="br-sr${isBest ? ' best' : ''}">
          <div class="br-sr-h"><b>${isBest ? '★ ' : ''}${E(c.symbol)}</b><span class="ex">${E(c.exchange)}</span><span class="side ${c.decision === 'LONG' ? 'long' : 'short'}">${E(c.decision)}</span><span class="br-sr-c">${E(c.kind === 'CRYPTO' ? 'CRYPTO' : 'STOCK')} · quant ${E(String(c.conf || 0))}%${cons ? ' · AI ' + E(cons.view) + ' ' + E(String(cons.confidence)) + '%' : ''}${c.aiAgree === false ? ' · <em class="down">AIs disagree</em>' : ''}</span></div>
          <div class="br-sr-v">${vs || '<em>no AI vote</em>'}</div>
        </div>`;
      }).join('');
      searchBlock = `<div class="br-sec">AI SEARCH · ALL AIs · BEST FOR TODAY <small>${srch.at ? tm(srch.at) : ''}</small></div>
        <div class="tr-note" style="margin-bottom:5px">${srch.available
          ? E(okProv.map(p => p.name + ' → best: ' + (p.best || '—') + ' (' + p.confidence + '%)').join(' · '))
          : 'No AI keys configured yet — the built-in quant engine ranked this list. Add keys on the AI setup page (one OpenRouter key can run GPT-6.3 Astra, Claude Fable 5.2 / Opus 5.5, Gemini 4 Neon / Carbon, Grok and Llama). <a class="tr-mini" href="/aisetup" target="_blank" rel="noopener">ADD AI KEY (FREE) →</a>'}</div>
        <div class="br-search">${rows || '<div class="tr-empty">No clean candidate in the scan right now.</div>'}</div>
        ${badProv.length ? `<div class="tr-note" style="margin-top:4px">Skipped with error: ${E(badProv.map(p => p.name + ' (' + (p.error || 'error') + ')').join(' · '))}</div>` : ''}
        ${srch.note ? `<div class="tr-note" style="margin-top:4px">${E(srch.note)}</div>` : ''}`;
    }
    const aiList = Array.isArray(b.ai) ? b.ai : [];
    const srchProv = (srch && Array.isArray(srch.providers)) ? srch.providers : [];
    const voterRows = aiList.map(p => {
      const sp = srchProv.find(x => x.id === p.id || (x.id && String(x.id).startsWith(p.id + ':')));
      let pill;
      if (!p.configured) pill = '<span class="tr-pill off">NO KEY</span>';
      else if (sp) pill = sp.ok ? `<span class="tr-pill on">${E(sp.best || '—')} ${E(String(sp.confidence || 0))}%</span>` : '<span class="tr-pill warn">ERROR</span>';
      else pill = '<span class="tr-pill warn">READY</span>';
      return `<div class="br-vote"><b>${E(p.label || p.name)}</b>${pill}<em>${p.configured ? E(p.model || '') : 'no key — add one on /aisetup (free options: Gemini, Groq, OpenRouter)'}</em></div>`;
    }).join('');
    const notApiRows = [
      ['TradingAgents', 'open-source framework (GitHub) - no API, cannot be called directly'],
      ['AI Hedge Fund', 'open-source framework (GitHub) - no API, cannot be called directly'],
      ['TrendSpider', 'paid platform - no public API'],
      ['Trade Ideas (Holly AI)', 'paid platform - no public API']
    ].map(([n, d]) => `<div class="br-vote"><b>${E(n)}</b><span class="tr-pill off">NOT CALLABLE</span><em>${E(d)}</em></div>`).join('');
    const voterBlock = `<div class="br-sec">AI SEARCH · LIVE VOTERS — STOCK + OPTION + CRYPTO</div>
      <div class="tr-note" style="margin-bottom:5px">${aiCfg.length ? 'As soon as AI TRADE is ON, all these AIs are asked by themselves (stock, option and crypto - both sides).' : 'There is not a single AI key yet - so no AI is voting. Below is every AI\'s status.'}</div>
      <div class="br-votes">${voterRows}${notApiRows}</div>`;
    const aiStats = (b && b.aiStats && typeof b.aiStats === 'object') ? b.aiStats : {};
    const statRows = Object.keys(aiStats).map(id => {
      const s = aiStats[id] || {};
      const nm = (aiList.find(x => x.id === id) || {}).name || id;
      const w = Number(s.weight) || 1;
      const pillCls = s.n >= 5 ? (s.winRate >= 55 ? 'on' : s.winRate < 45 ? 'off' : 'warn') : 'warn';
      return `<div class="br-vote"><b>${E(nm)}</b><span class="tr-pill ${pillCls}">${s.n || 0} votes · ${s.winRate || 0}% right</span><em>weight ×${w.toFixed(2)} — ${s.n >= 5 ? 'used in AI consensus' : 'needs 5 closed trades to get a weight'}</em></div>`;
    }).join('');
    const trackBlock = `<div class="br-sec">AI TRACK RECORD — WHICH AI HAS BEEN RIGHT</div>
      <div class="tr-note" style="margin-bottom:5px">After every closed trade the app checks which AI was right. The AI that is right more often gets a heavier vote weight (×0.7-×1.3).</div>
      <div class="br-votes">${statRows || '<div class="tr-empty">No AI-voted trade has closed yet - the track record appears here once the first trade closes.</div>'}</div>`;
    const db = b.aiDebate || null;
    const canDebate = !!(T.auth && T.auth.authenticated && T.reauthed);
    const debateBlock = `<div class="br-sec">AI SABHA — LIVE COMMITTEE DEBATE <small>all AIs talk before any trade</small></div>
      <div class="tr-note" style="margin-bottom:5px">Before every trade, all configured AIs talk for 2 rounds: <b>Round 1</b> each AI votes separately, <b>Round 2</b> each AI reads the others' answers, replies to them and gives its final vote. Below is the record of the last debate.</div>
      <div class="br-chips" style="margin-bottom:5px">${aiRosterChips(aiList)}</div>
      <div class="tr-actions" style="margin-bottom:6px">
        <button class="tr-btn ghost" id="trAiDebate" type="button"${canDebate && !T.aiDebateBusy ? '' : ' disabled'}>${T.aiDebateBusy ? 'AI SABHA DEBATING…' : 'ASK ALL AIs NOW · STOCK DEBATE'}</button>
      </div>
      ${db ? aiDebateBody(db) : `<div class="tr-note">No AI SABHA debate saved yet. ${aiCfg.length ? aiCfg.length + ' AI(s) connected - press the button or turn AI TRADE ON.' : 'First add an AI key on /aisetup (free: Gemini, Groq, OpenRouter).'}</div>`}`;
    const noAiBanner = aiCfg.length ? '' : `<div class="tr-warn" style="margin-bottom:7px"><b>NO AI KEYS:</b> no AI (GPT / Claude / Gemini / Grok / Llama) is voting right now - only the built-in quant engine is running. <a class="tr-mini" href="/aisetup" target="_blank" rel="noopener">ADD AI KEY (FREE) →</a></div>`;
    paint(body, `
      ${noAiBanner}
      <div class="br-top">
        <div class="br-pick">
          <div class="br-pick-h"><b>${E(top.symbol)}</b><span class="ex">${E(top.exchange)}</span><span class="side ${decCls}">${E(top.decision)}</span><span class="br-regime">${E(top.regime || '')}</span></div>
          <div class="br-pick-p">₹${num(top.price)} <em class="${(top.changePercent || 0) >= 0 ? 'up' : 'down'}">${(top.changePercent || 0) > 0 ? '+' : ''}${num(top.changePercent || 0)}%</em></div>
        </div>
        <div class="br-conf"><div class="br-conf-n">${conf}<small>%</small></div><div class="br-conf-l">AI confidence</div><div class="br-conf-bar"><i style="width:${Math.max(4, Math.min(100, conf))}%"></i></div></div>
      </div>
      <div class="br-lv">
        <span>Entry <b>₹${num(lv.entry)}</b></span><span>Stop <b class="down">₹${num(lv.stop)}</b></span><span>Target 1 <b class="up">₹${num(lv.t1)}</b></span><span>Target 2 <b class="up">₹${num(lv.t2)}</b></span><span>Risk <b>${num(riskPct)}%</b></span><span>Reward <b>${num(rewPct)}%</b></span>
      </div>
      <div class="tr-book" style="margin-top:6px">
        <div class="tr-book-h">PROFIT BOOKING &amp; LOSS PLAN — BEFORE ENTRY (if this setup is taken)</div>
        <div class="tr-book-r"><em>PROFIT LOCK</em><b>AUTO BOOK AT +7% PROFIT — as soon as the trade is up +7%, profit is booked automatically and the slot moves to the next pick. Before that, trailing exit starts after peak +0.5% (35% give-back; 25% once peak is +3.5%).</b></div>
        <div class="tr-book-r"><em>BREAKEVEN</em><b>Once the trade is up +3%, the stop moves to entry — it will not be allowed to become a loss.</b></div>
        <div class="tr-book-r"><em>LOSS LIMIT</em><b class="down">Hard stop ₹${num(lv.stop)} (−${num(riskPct)}%) — exits automatically; size is set so this loss stays inside the per-slot risk budget</b></div>
        <div class="tr-book-r"><em>PROFIT TARGET</em><b class="up">₹${num(lv.t2)} (+${num(rewPct)}%) — auto books when hit</b></div>
        <div class="tr-book-r"><em>NO OVERNIGHT HOLD</em><b>Stocks / options auto exit by 15:08 IST · crypto booked at 23:30 IST — nothing carried overnight</b></div>
      </div>
      <div class="br-sec">WHY THE AI LIKES THIS SETUP</div>
      <div class="br-facs">${factorRows || '<div class="tr-empty">No factor breakdown.</div>'}</div>
      <div class="br-sec">INDICATORS &amp; CONTEXT</div>
      <div class="br-chips">${chips}</div>
      ${others ? `<div class="br-sec">TOP PICKS FOR TODAY · MORE CANDIDATES</div><div class="br-others">${others}</div>` : ''}
      ${searchBlock}
      ${debateBlock}
      ${aiEvolutionBlock(aiList, T.selfUpd, canDebate)}
      ${voterBlock}
      ${trackBlock}
      <div class="br-sec">AI VOTES ON THIS PICK</div>
      ${voteBlock}
      <div class="tr-note" style="margin-top:8px">${E(aiLine)}</div>
      <div class="tr-note" style="margin-top:5px"><b>Honest limit:</b> this is analysis, not a guarantee. Even a perfect-looking setup can fail — the stop-loss and the daily loss cap protect the capital.</div>`);
  }

  /* ====================================================================
     TWO SEPARATE STATEMENTS · 6 YEARS
     1) STOCK MARKET STATEMENT (stock + option) — left column
     2) CRYPTO CURRENCY STATEMENT (crypto spot) — right column
     Each has its own period, custom dates, summary, open/HOLD positions,
     day-wise record and its own CSV / PDF / JSON download. Nothing is
     mixed between the two statements.
     ==================================================================== */
  const istDate = at => { try { return new Date(Number(at) + 19800000).toISOString().slice(0, 10); } catch (e) { return ''; } };
  const istClock = at => { try { return new Date(Number(at) + 19800000).toISOString().slice(11, 16); } catch (e) { return ''; } };
  const holdText = min => {
    if (min == null || !isFinite(min)) return '—';
    const m = Math.max(0, Math.floor(Number(min)));
    if (m < 1) return 'under 1m';
    if (m < 60) return m + 'm';
    if (m < 1440) return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
    return Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h';
  };
  const stmtState = kind => kind === 'crypto' ? T.stmtCrypto : T.stmtStock;
  function stmtQuery(kind) {
    const s = stmtState(kind);
    const p = new URLSearchParams();
    p.set('market', kind === 'crypto' ? 'crypto' : 'stock');
    if (s.range === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(s.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(s.to || '')) {
      p.set('from', s.from); p.set('to', s.to);
    } else p.set('range', s.range || '6y');
    return p.toString();
  }
  async function fetchStmt(kind, force) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    const s = stmtState(kind);
    const now = Date.now();
    if (!force && s.at && now - s.at < 10000) return;
    s.at = now;
    try {
      s.data = await apiGet('/api/statement?' + stmtQuery(kind));
      s.err = '';
    } catch (e) {
      s.err = e.message || 'Statement could not load.';
    }
    if (T.stmtKind === kind) renderStmt();
  }
  function renderStmt() {
    const panel = $('trStmtPanel');
    if (!panel) return;
    const openBtn = $('trStmtOpen');
    if (openBtn) openBtn.textContent = T.stmtOpen ? '▤ STATEMENT ▲' : '▤ STATEMENT ▼';
    if (!T.auth || !T.auth.authenticated || !T.reauthed) { paint(panel, ''); panel.dataset.sig = ''; panel.style.display = 'none'; return; }
    if (!T.stmtOpen) { panel.style.display = 'none'; panel.dataset.sig = ''; return; }
    panel.style.display = '';
    if (!T.stmtKind) {
      if (panel.dataset.sig === 'chooser') return;
      panel.dataset.sig = 'chooser';
      paint(panel, `<div class="tr-stmt-choose">
          <div class="tr-stmt-choose-h">WHICH STATEMENT DO YOU WANT? · 6-YEAR RECORD</div>
          <div class="tr-stmt-choose-btns">
            <button class="tr-stmt-choice" type="button" data-stmt-kind="stock"><b>STOCK MARKET STATEMENT</b><span>Stock + option · 6 years · buy/sell price, qty, lots, P&amp;L, holding</span></button>
            <button class="tr-stmt-choice crypto" type="button" data-stmt-kind="crypto"><b>CRYPTO CURRENCY STATEMENT</b><span>Crypto spot · 6 years · coin qty, $ and ₹ P&amp;L, holding</span></button>
          </div>
          <div class="tr-note" style="margin-top:6px">Click one → choose period (1 day / 7 days / 30 days / 1 year / 6 years or custom dates) → download PDF or Excel.</div>
        </div>`);
      return;
    }
    const kind = T.stmtKind;
    const isCrypto = kind === 'crypto';
    const s = stmtState(kind);
    const d = s.data;
    const act = document.activeElement && document.activeElement.id;
    if (act === 'trStmtFrom' || act === 'trStmtTo') return; // don't wipe the date while typing
    const sig = JSON.stringify(['panel', kind, s.range, s.from, s.to, d ? d.generatedAt : 0, s.err, T.reauthed ? 1 : 0]);
    if (panel.dataset.sig === sig) return;
    panel.dataset.sig = sig;
    const q = stmtQuery(kind);
    const range = s.range || '6y';
    const rBtn = (k, label) => `<button type="button" class="tr-mini${range === k ? ' on' : ''}" data-srange="${k}">${label}</button>`;
    const controls = `<div class="tr-stmt-head">
        <div class="tr-stmt-title">${isCrypto ? 'CRYPTO CURRENCY STATEMENT' : 'STOCK MARKET STATEMENT'} <span>· 6 YEARS</span></div>
        <div class="tr-stmt-head-btns">
          <button type="button" class="tr-mini" data-stmt-back="1">← CHANGE (STOCK / CRYPTO)</button>
          <button type="button" class="tr-mini" data-stmt-close="1">CLOSE ✕</button>
        </div>
      </div>
      <div class="tr-stmt-ctl">
        <div class="tr-stmt-row"><em>PERIOD</em>${rBtn('today', '1 DAY')}${rBtn('7d', '7 DAYS')}${rBtn('30d', '30 DAYS')}${rBtn('1y', '1 YEAR')}${rBtn('6y', '6 YEARS')}</div>
        <div class="tr-stmt-row"><em>CUSTOM DATES</em><input id="trStmtFrom" type="date" value="${E(s.from || '')}" aria-label="Statement from date"><span>to</span><input id="trStmtTo" type="date" value="${E(s.to || '')}" aria-label="Statement to date"><button type="button" class="tr-mini${range === 'custom' ? ' on' : ''}" id="trStmtView">VIEW THESE DATES</button></div>
        <div class="tr-stmt-dl">
          <a class="tr-btn" href="/api/statement.html?${E(q)}&print=1" target="_blank" rel="noopener">DOWNLOAD PDF</a>
          <a class="tr-btn" href="/api/statement.csv?${E(q)}">DOWNLOAD EXCEL (CSV)</a>
          <a class="tr-btn ghost" href="/api/statement.json?${E(q)}">JSON</a>
        </div>
        <div class="tr-note" style="margin-top:3px">PDF: the print window opens → choose <b>Save as PDF</b> as destination. Excel: a CSV file downloads that opens in Excel.</div>
      </div>`;
    if (s.err) { paint(panel, controls + `<div class="tr-note" style="margin-top:6px;color:var(--red)">Statement: ${E(s.err)}</div>`); return; }
    if (!d) { paint(panel, controls + `<div class="tr-empty" style="margin-top:6px">Loading statement…</div>`); return; }
    const sum = d.summary || {};
    const badge = m => m === 'CRYPTO' ? '<span class="tr-mk cr">CRYPTO</span>' : m === 'OPTION' ? '<span class="tr-mk op">OPTION</span>' : '<span class="tr-mk st">STOCK</span>';
    const pxTxt = (v, m) => v == null || !isFinite(v) ? '—' : (m === 'CRYPTO' ? '$' : '₹') + num(v, m === 'CRYPTO' ? 4 : 2);
    const lotsTxt = (qty, lots, lotSize, est) => `${qty == null ? '—' : E(qty)}${lots != null ? '<br><small>' + lots + ' lot' + (lotSize && Number(lots) > 0 ? ' × ' + lotSize : '') + '</small>' : ''}${est ? '<br><small>est. (signal)</small>' : ''}`;
    const sumCards = isCrypto ? `<div class="tr-stmt-sum">
        <div class="tr-stmt-c ${(sum.netPnl || 0) >= 0 ? 'up' : 'down'}"><em>CRYPTO NET PROFIT / LOSS (closed)</em><b>${rs(sum.netPnl || 0)}</b><span>${usd(sum.cryptoPnlUsd || 0)} · ${sum.trades || 0} trades · ${sum.wins || 0} win / ${sum.losses || 0} loss</span></div>
        <div class="tr-stmt-c up"><em>PROFIT DAYS</em><b>${sum.profitDays || 0}</b><span>${sum.bestDay ? 'best ' + E(sum.bestDay.date) + ' ' + rs(sum.bestDay.pnl) : 'no profit day yet'}</span></div>
        <div class="tr-stmt-c down"><em>LOSS DAYS</em><b>${sum.lossDays || 0}</b><span>${sum.worstDay ? 'worst ' + E(sum.worstDay.date) + ' ' + rs(sum.worstDay.pnl) : 'no loss day yet'}</span></div>
        <div class="tr-stmt-c"><em>CAPITAL IN / OUT (record)</em><b>${money(sum.capitalNow || 0)}</b><span>put in ${money(sum.totalIn || 0)} · taken out ${money(sum.totalOut || 0)}</span></div>
        <div class="tr-stmt-c ${(sum.openPnl || 0) >= 0 ? 'up' : 'down'}"><em>OPEN / HOLD NOW</em><b>${rs(sum.openPnl || 0)}</b><span>${sum.openCount || 0} open · ${usd(sum.openPnlUsd || 0)}</span></div>
        <div class="tr-stmt-c"><em>RANGE SHOWN</em><b style="font-size:12px">${E(sum.from || '')} → ${E(sum.to || '')}</b><span>${sum.tradingDays || 0} trading day${sum.tradingDays === 1 ? '' : 's'} · avg ${rs(sum.avgDayPnl || 0)}/day</span></div>
      </div>` : `<div class="tr-stmt-sum">
        <div class="tr-stmt-c ${(sum.netPnl || 0) >= 0 ? 'up' : 'down'}"><em>STOCK MARKET NET PROFIT / LOSS (closed)</em><b>${rs(sum.netPnl || 0)}</b><span>${sum.trades || 0} trades · ${sum.wins || 0} win / ${sum.losses || 0} loss · win rate ${sum.winRate || 0}%</span></div>
        <div class="tr-stmt-c up"><em>PROFIT DAYS</em><b>${sum.profitDays || 0}</b><span>${sum.bestDay ? 'best ' + E(sum.bestDay.date) + ' ' + rs(sum.bestDay.pnl) : 'no profit day yet'}</span></div>
        <div class="tr-stmt-c down"><em>LOSS DAYS</em><b>${sum.lossDays || 0}</b><span>${sum.worstDay ? 'worst ' + E(sum.worstDay.date) + ' ' + rs(sum.worstDay.pnl) : 'no loss day yet'}</span></div>
        <div class="tr-stmt-c ${(sum.stockPnl || 0) >= 0 ? 'up' : 'down'}"><em>STOCK P&amp;L</em><b>${rs(sum.stockPnl || 0)}</b><span>cash / intraday equity trades</span></div>
        <div class="tr-stmt-c ${(sum.optionPnl || 0) >= 0 ? 'up' : 'down'}"><em>OPTION P&amp;L</em><b>${rs(sum.optionPnl || 0)}</b><span>CE / PE trades</span></div>
        <div class="tr-stmt-c"><em>CAPITAL IN / OUT (record)</em><b>${money(sum.capitalNow || 0)}</b><span>put in ${money(sum.totalIn || 0)} · taken out ${money(sum.totalOut || 0)}</span></div>
        <div class="tr-stmt-c ${(sum.openPnl || 0) >= 0 ? 'up' : 'down'}"><em>OPEN / HOLD NOW</em><b>${rs(sum.openPnl || 0)}</b><span>${sum.openCount || 0} open</span></div>
        <div class="tr-stmt-c"><em>RANGE SHOWN</em><b style="font-size:12px">${E(sum.from || '')} → ${E(sum.to || '')}</b><span>${sum.tradingDays || 0} trading day${sum.tradingDays === 1 ? '' : 's'} · avg ${rs(sum.avgDayPnl || 0)}/day</span></div>
      </div>`;
    const openSec = (d.open && d.open.length) ? `<div class="tr-stmt-sec">${isCrypto ? 'OPEN / HOLD CRYPTO POSITIONS' : 'OPEN / HOLD STOCK + OPTION POSITIONS'} — running profit / loss (live)</div>
      <div class="tr-stmt-tblwrap"><table class="tr-stmt-tbl"><thead><tr><th>Bought (IST)</th><th>Market</th><th>Symbol / Contract</th><th>Action</th><th>Qty / Lots</th><th>Buy</th><th>Now</th><th>Invested</th><th>Running P&amp;L</th><th>%</th><th>Holding</th><th>Status</th></tr></thead><tbody>
      ${d.open.map(o => `<tr>
        <td>${o.entryAt ? istDate(o.entryAt) + ' ' + istClock(o.entryAt) : '—'}</td>
        <td>${badge(o.market)}</td>
        <td><b>${E(o.symbol)}</b>${o.name && o.name !== o.symbol ? '<br><small>' + E(o.name) + '</small>' : ''}${o.contract ? '<br><small>' + E(o.contract) + '</small>' : ''}</td>
        <td>${E(o.action || o.side || '')}</td>
        <td>${lotsTxt(o.qty, o.lots, o.lotSize, o.qtyEst)}</td>
        <td>${pxTxt(o.entry, o.market)}</td><td>${pxTxt(o.last, o.market)}</td>
        <td>${money(o.invested || 0)}</td>
        <td class="${(o.pnl || 0) >= 0 ? 'up' : 'down'}"><b>${rs(o.pnl || 0)}</b>${o.pnlUsd != null ? '<br><small>' + usd(o.pnlUsd) + '</small>' : ''}</td>
        <td class="${(o.pnl || 0) >= 0 ? 'up' : 'down'}">${pc(o.pct || 0)}</td>
        <td>${E(o.holdText || '—')}${o.status === 'HOLD' ? ' <span class="tr-hold">HOLD &gt; 1 DAY</span>' : ''}</td>
        <td>${o.real ? 'REAL' : 'SIGNAL'}</td>
      </tr>`).join('')}
      </tbody></table></div>` : '';
    const fundsSec = (d.funds && d.funds.length) ? `<div class="tr-stmt-sec">CAPITAL RECORD — when money was put in / taken out (record only)</div>
      <div class="tr-stmt-tblwrap"><table class="tr-stmt-tbl"><thead><tr><th>Date &amp; time (IST)</th><th>Action</th><th>Amount</th><th>Recorded capital after</th></tr></thead><tbody>
      ${d.funds.map(x => `<tr><td>${istDate(x.at)} ${istClock(x.at)}</td><td>${E(String(x.action || '').toUpperCase())}</td><td class="${x.action === 'withdraw' ? 'down' : 'up'}">${x.action === 'withdraw' ? '−' : '+'}${money(x.amount || 0)}</td><td>${money(x.capitalAfter || 0)}</td></tr>`).join('')}
      </tbody></table></div>` : '';
    const daySec = (d.days && d.days.length) ? `<div class="tr-stmt-sec">DAY-BY-DAY — which day profit, which day loss (newest first)</div>
      ${d.days.map(day => `<div class="tr-stmt-day">
        <div class="tr-stmt-dayh"><b>${E(day.date)}</b><span class="${(day.total || 0) >= 0 ? 'up' : 'down'}"><b>${rs(day.total || 0)}</b></span>
          <small>${isCrypto ? 'crypto ' + rs(day.crypto || 0) + (day.cryptoUsd ? ' (' + usd(day.cryptoUsd) + ')' : '') : 'stock ' + rs(day.stock || 0) + ' · option ' + rs(day.option || 0)} · ${day.trades || 0} trade${day.trades === 1 ? '' : 's'} · ${day.wins || 0} win / ${day.losses || 0} loss</small></div>
        <div class="tr-stmt-tblwrap"><table class="tr-stmt-tbl"><thead><tr><th>Bought (IST)</th><th>Sold (IST)</th><th>Market</th><th>Symbol / Contract</th><th>Action</th><th>Qty / Lots</th><th>Buy</th><th>Sell</th><th>Invested</th><th>P&amp;L</th><th>P&amp;L %</th><th>Holding</th><th>Real / Signal</th><th>Exit reason</th></tr></thead><tbody>
        ${day.rows.map(t => `<tr>
          <td>${t.entryAt ? istDate(t.entryAt) + ' ' + istClock(t.entryAt) : '—'}</td>
          <td>${istDate(t.exitAt)} ${istClock(t.exitAt)}</td>
          <td>${badge(t.market)}</td>
          <td><b>${E(t.symbol)}</b>${t.name && t.name !== t.symbol ? '<br><small>' + E(t.name) + '</small>' : ''}${t.contract ? '<br><small>' + E(t.contract) + '</small>' : ''}</td>
          <td>${E(t.action || t.side || '')}</td>
          <td>${lotsTxt(t.qty, t.lots, t.lotSize, t.qtyEst)}</td>
          <td>${pxTxt(t.entry, t.market)}</td><td>${pxTxt(t.exit, t.market)}</td>
          <td>${t.invested ? money(t.invested) : '—'}</td>
          <td class="${(t.pnl || 0) >= 0 ? 'up' : 'down'}"><b>${rs(t.pnl || 0)}</b>${t.pnlUsd != null ? '<br><small>' + usd(t.pnlUsd) + '</small>' : ''}</td>
          <td class="${(t.pnl || 0) >= 0 ? 'up' : 'down'}">${pc(t.pct || 0)}</td>
          <td>${t.holdMin == null ? '—' : holdText(t.holdMin)}${t.holdMin != null && t.holdMin >= 1440 ? ' <span class="tr-hold">HOLD</span>' : ''}</td>
          <td>${t.real ? 'REAL' : 'SIGNAL'}</td>
          <td><small>${E(t.reason || '')}</small></td>
        </tr>`).join('')}
        </tbody></table></div>
      </div>`).join('')}` : `<div class="tr-stmt-sec">DAY-BY-DAY</div><div class="tr-note">No closed ${isCrypto ? 'crypto' : 'stock / option'} trades in this period yet. Every closed ${isCrypto ? 'crypto' : 'stock / option'} trade is saved automatically from now on.</div>`;
    const note = isCrypto
      ? `<b>Saved record:</b> ${E(d.note || '')}<br><b>Honest limit:</b> this is the separate CRYPTO statement (stock trades are in the Stock Market Statement). The permanent record starts from today onward — no old history is invented. Crypto ₹ = USD × 88. SIGNAL = analysis only (no real coin bought); REAL = spot order placed on your own exchange. Not a bank statement or exchange contract note.`
      : `<b>Saved record:</b> ${E(d.note || '')}<br><b>Honest limit:</b> this is the separate STOCK MARKET statement (stock + option; crypto trades are in the Crypto Currency Statement). The permanent record starts from today onward — no old history is invented. SIGNAL = analysis only (no order sent); REAL = order placed in your own broker account. Not a bank statement or broker contract note.`;
    paint(panel, `${controls}${sumCards}${openSec}${fundsSec}${daySec}
      <div class="tr-note" style="margin-top:7px">${note}</div>`);
  }

  function render() { renderAuth(); renderGate(); renderCC(); renderPicks(); renderMain(); renderDesk(); renderUpx(); renderUpx2(); renderBrokers(); renderFunds(); renderTicket(); renderCryptoEx(); renderBrain(); renderCrypto(); renderLog(); renderStmt(); }

  /* ---------- AI TRADER COMMAND CENTER ---------- */
  function ccBusy_(fn) {
    if (T.ccBusy) return;
    T.ccBusy = true; renderCC();
    const done = (ok, msg) => { T.ccBusy = false; T.ccMsg = msg || ''; if (msg) setTimeout(() => { if (T.ccMsg === msg) T.ccMsg = ''; }, 9000); };
    fn().then(() => done(true, ''), e => done(false, e.message || String(e))).finally(() => { renderCC(); refresh(true); });
  }
  function ccMaster(on) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    ccBusy_(async () => {
      await post('/api/aitrader/switch', { master: on ? 'on' : 'off' });
      T.ccMsg = on
        ? 'AI TRADER CENTER ON — stocks/options + crypto run fully by themselves. No entry button needed from now on.'
        : 'AI TRADER CENTER OFF — no new trades; open real positions are still managed to their exits.';
    });
  }
  function ccMarket(kind) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    const cur = T.cc && T.cc.center ? !!T.cc.center[kind] : true;
    ccBusy_(async () => { await post('/api/aitrader/switch', kind === 'stocks' ? { stocks: !cur } : { crypto: !cur }); });
  }
  function ccOpt(v) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    const opt = v === '0' ? false : v === '1' ? true : 'mix';
    ccBusy_(async () => { await post('/api/aitrader/config', { opt }); });
  }
  function ccBasket() {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    const b = T.cc && T.cc.stocks ? !T.cc.stocks.basket : true;
    ccBusy_(async () => { await post('/api/aitrader/config', { basket: b, maxOpen: 5 }); });
  }
  function ccExitOne() {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    const c = T.cc || {};
    const st = c.stocks || {}, cy = c.crypto || {};
    const lastSym = Array.isArray(st.positions) && st.positions.length ? st.positions[st.positions.length - 1].symbol : '';
    ccBusy_(async () => {
      if (lastSym) await post('/api/autopilot/exit', { symbol: lastSym });
      if (cy.open) await post('/api/crypto/auto/exit', {});
      if (!lastSym && !cy.open) throw new Error('No open position to exit.');
      T.ccMsg = 'Latest position exited (booked).';
    });
  }
  function ccCloseAll() {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    if (!window.confirm('CLOSE ALL + STOP: exit every open stock/option AND crypto position right now, then switch the AI trader OFF. Continue?')) return;
    ccBusy_(async () => {
      await post('/api/aitrader/switch', { master: 'panic' });
      T.ccMsg = 'All positions closed and the AI trader is now OFF.';
    });
  }
  function ccExitPos(kind, symbol) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
    ccBusy_(async () => {
      if (kind === 'crypto') await post('/api/crypto/auto/exit', {});
      else await post('/api/autopilot/exit', { symbol });
      T.ccMsg = (kind === 'crypto' ? 'Crypto position' : symbol) + ' exit sent (booked at the next tick).';
    });
  }

  function renderCC() {
    const c = T.cc || {};
    const loaded = !!(T.cc && T.cc.center);
    const center = c.center || {};
    const authed = !!(T.auth && T.auth.authenticated && T.reauthed);
    const sw = $('trCCSwitch'), txt = $('trCCSwitchTxt'), dot = $('trCCDot'), pill = $('trCCPill');
    if (sw) {
      sw.classList.toggle('on', !!center.master);
      sw.classList.toggle('off', !center.master);
      sw.disabled = !authed || T.ccBusy;
      txt.textContent = !loaded ? 'AI AUTONOMOUS TRADING · LOADING…' : center.master ? 'AI AUTONOMOUS TRADING · RUNNING' : 'AI AUTONOMOUS TRADING · OFF';
      dot.textContent = center.master ? '●' : '○';
      sw.title = !authed ? 'Unlock the trading tab first' : (center.master ? 'Press to STOP the AI trader' : 'Press to let the AI trade by itself');
    }
    if (pill) {
      const both = center.master && center.stocks !== false && center.crypto !== false;
      pill.className = 'tr-pill ' + (!loaded ? '' : (center.master ? (both ? 'on' : 'warn') : 'off'));
      pill.textContent = !loaded ? 'LOADING…' : (center.master ? (both ? 'ALL MARKETS' : 'PARTIAL') : 'STOPPED');
    }
    const ms = $('trCCStocks'), mc = $('trCCCrypto');
    if (ms) { ms.classList.toggle('on', center.stocks !== false); ms.disabled = !authed || T.ccBusy; }
    if (mc) { mc.classList.toggle('on', center.crypto !== false); mc.disabled = !authed || T.ccBusy; }
    const optV = (c.stocks && c.stocks.opt) === 'mix' ? 'mix' : (c.stocks && c.stocks.opt) ? '1' : '0';
    document.querySelectorAll('[data-cc-opt]').forEach(b => {
      b.classList.toggle('on', b.dataset.ccOpt === optV);
      b.disabled = !authed || T.ccBusy;
    });
    const bk = $('trCCBasket');
    if (bk) { bk.classList.toggle('on', !!(c.stocks && c.stocks.basket)); bk.disabled = !authed || T.ccBusy; }
    ['trCCOne', 'trCCAll'].forEach(id => { const el = $(id); if (el) el.disabled = !authed || T.ccBusy; });

    const pnl = $('trCCPnl');
    if (pnl) {
      const cb = c.combined || { todayInr: 0, stocksInr: 0, cryptoInr: 0, openStocks: 0, openCrypto: 0 };
      const tot = Number(cb.todayInr) || 0;
      const sp = Number(cb.stocksInr) || 0;
      const cp = Number(cb.cryptoInr) || 0;
      const cls = v => v >= 0 ? 'up' : 'down';
      paint(pnl, `
        <div class="tr-cc-cell main ${cls(tot)}"><em>TODAY · ALL MARKETS</em><b>${rs(tot)}</b><span>stock+option ${rs(sp)} · crypto ${rs(cp)}</span></div>
        <div class="tr-cc-cell"><em>OPEN POSITIONS</em><b>${(cb.openStocks || 0) + (cb.openCrypto || 0)}</b><span>${cb.openStocks || 0} stock · ${cb.openCrypto || 0} crypto</span></div>
        <div class="tr-cc-cell"><em>STOCK MODE</em><b>${c.stocks && c.stocks.liveEnabled ? String(c.stocks.broker || 'LIVE').toUpperCase() : 'SIGNAL'}</b><span>${(() => {
          const mi = c.stocks && c.stocks.marketInfo;
          if (!c.stocks || c.stocks.marketOpen) return 'market open';
          if (mi && mi.reason) return 'market closed — ' + E(mi.reason.split('—')[0].trim());
          return 'market closed';
        })()}</span></div>
        <div class="tr-cc-cell"><em>CRYPTO MODE</em><b>${c.crypto && c.crypto.real && c.crypto.real.enabled ? String(c.crypto.exchange || 'REAL').toUpperCase() : 'SIGNAL'}</b><span>${c.crypto && c.crypto.real && c.crypto.real.connected ? 'exchange connected' : 'exchange not connected'}</span></div>`);
    }
    const pos = $('trCCPos');
    if (pos) {
      const chips = [];
      ((c.stocks && c.stocks.positions) || []).forEach(p => {
        chips.push(`<div class="tr-cc-pos ${Number(p.pnlPct || 0) >= 0 ? 'up' : 'down'}">
          <b>${E(p.symbol)}</b><span class="side ${p.side === 'LONG' ? 'long' : 'short'}">${E(p.side)}</span>
          <span>entry ${p.entry}</span><span>now <b>${p.last != null ? p.last : p.entry}</b></span>
          <span>SL ${p.stop}</span><span>T ${p.t2 || p.t1}</span>
          <span class="${(Number(p.pnlPct) || 0) >= 0 ? 'up' : 'down'}">${pc(p.pnlPct)}</span>
          <button class="tr-mini" type="button" data-cc-exit="stock:${E(p.symbol)}">EXIT</button></div>`);
      });
      if (c.crypto && c.crypto.open) {
        const o = c.crypto.open;
        chips.push(`<div class="tr-cc-pos ${Number(o.pnlPct || 0) >= 0 ? 'up' : 'down'}">
          <b>${E(o.short)}</b><span class="side long">CRYPTO${o.real ? ' · REAL' : ''}</span>
          <span>entry ${o.entry}</span><span>now <b>${o.last != null ? o.last : o.entry}</b></span>
          <span>SL ${o.stop}</span><span>T ${o.target}</span>
          <span class="${(Number(o.pnlPct) || 0) >= 0 ? 'up' : 'down'}">${pc(o.pnlPct)}</span>
          <button class="tr-mini" type="button" data-cc-exit="crypto:">EXIT</button></div>`);
      }
      paint(pos, chips.length
        ? '<div class="tr-cc-rows">' + chips.join('') + '</div>'
        : '<div class="tr-note" style="margin:4px 0 0">No open position right now — the AI opens the next one when a clean setup passes every check.</div>');
    }
    const missionEl = $('trCCMission');
    if (missionEl) {
      const m = c.mission;
      if (!m || !Array.isArray(m.steps)) {
        paint(missionEl, '<div class="tr-note" style="margin:4px 0 0">Mission timeline loads with the autonomous desk status — read-only on this screen until you unlock trading.</div>');
      } else {
        const stTxt = { done: 'DONE', active: 'ACTIVE', wait: 'WAIT' };
        const steps = m.steps.map((s, i) => `<div class="tr-mstep ${E(s.status || 'wait')}">
          <span class="tr-mstep-no">${i + 1}</span><em>${E(s.label || '')}</em><b>${E(stTxt[s.status] || String(s.status || '').toUpperCase())}</b>
          <p>${E(s.detail || '')}</p></div>`).join('');
        paint(missionEl, `<div class="tr-mission-head">
            <span class="tr-mission-phase">AI DESK NOW</span>
            <b>${E(m.phaseLabel || m.phase || '')}</b>
            <time>${E(m.timeIst || '')} IST</time>
            ${m.paused ? '<span class="tr-mission-warn">MASTER OFF — no new entries</span>' : '<span class="tr-mission-ok">AUTONOMOUS · ALWAYS ON</span>'}
          </div>
          <div class="tr-mission-steps">${steps}</div>
          <div class="tr-mission-next"><em>NEXT</em><span>${E(m.next || '')}</span></div>`);
      }
    }
    const co = $('trCCCouncil');
    if (co && !(c.center || c.council)) {
      paint(co, '<div class="tr-cc-crow"><span class="tr-cc-clabel">AI COUNCIL</span><span>Unlock the trading tab to load the live AI council, brain health, market pulse and closed-trade edge.</span></div>');
    } else if (co) {
      const council = c.council || {};
      const live = council.live || [];
      const stats = council.stats || {};
      const health = council.health || null;
      const hp = health && Array.isArray(health.providers) ? health.providers : [];
      const statNames = Object.keys(stats).map(id => {
        const s = stats[id];
        return { id, wr: s.winRate || 0, n: s.n || 0 };
      }).sort((a, b) => b.wr - a.wr).slice(0, 4);
      const ls = council.lastSearch;
      const mkt = c.market;
      const e = c.edge;
      const brainChips = hp.length ? hp.map(h => {
        const cls = h.state === 'live' ? 'on' : h.state === 'cooling' ? 'cool' : 'idle';
        const txt = h.state === 'live' ? 'LIVE' : h.state === 'cooling' ? String(h.label || 'error').toUpperCase() + (h.retryInSec ? ' · retry ' + h.retryInSec + 's' : '') : (h.state === 'retry' ? 'RETRYING' : 'WAIT');
        return `<span class="tr-ai-chip ${cls}" title="${E(h.name + (h.model ? ' (' + h.model + ')' : '') + (h.lastError ? ' — ' + h.lastError : ''))}">${E(h.name)}<em>${E(txt)}</em></span>`;
      }).join('') : (live.length ? live.map(x => `<span class="tr-ai-chip idle">${E(x.label)}<em>WAIT</em></span>`).join('') : '');
      const liveN = health ? health.live : (council.liveCount || 0);
      const coolN = health ? health.cooling : 0;
      paint(co, `
        <div class="tr-cc-crow">
          <span class="tr-cc-clabel">AI COUNCIL</span>
          <b>${liveN} answering${coolN ? ' · ' + coolN + ' cooling' : ''}</b>
          <span class="tr-ai-chips">${brainChips || 'No AI keys configured yet — <a href="/aisetup" target="_blank" rel="noopener">add them (free) →</a>'}</span>
        </div>
        ${mkt ? `<div class="tr-cc-crow"><span class="tr-cc-clabel">MARKET PULSE</span><b class="${mkt.bias > 0 ? 'up' : mkt.bias < 0 ? 'down' : ''}">${E(mkt.label || '')}</b><span>${E(mkt.note || '')}</span></div>` : ''}
        ${c.sentinel && c.sentinel.guard ? `<div class="tr-cc-crow"><span class="tr-cc-clabel">RISK SENTINEL</span><b class="${c.sentinel.guard.block ? 'down' : 'up'}">${c.sentinel.guard.block ? 'NEW ENTRIES BLOCKED' : 'ARMED'}</b><span>${E(c.sentinel.guard.block ? c.sentinel.guard.reason : 'combined stock + crypto day P&L ' + rs(Number(c.sentinel.guard.combinedPnl) || 0) + ' vs daily loss cap -' + (Number(c.sentinel.guard.lossCapPct) || 0) + '% · stop-loss, 7% auto-book and no-overnight always win')}</span></div>` : ''}
        ${e && e.n ? `<div class="tr-cc-crow"><span class="tr-cc-clabel">EDGE · CLOSED</span><span><b>${e.winRate}% win rate</b> (${e.wins}W/${e.losses}L)</span><span>profit factor <b>${e.profitFactor != null ? e.profitFactor : '—'}</b></span><span>expectancy <b class="${e.expectancyPct >= 0 ? 'up' : 'down'}">${e.expectancyPct >= 0 ? '+' : ''}${e.expectancyPct}%</b>/trade</span><span>net <b class="${e.netPnl >= 0 ? 'up' : 'down'}">${rs(e.netPnl)}</b></span><span>avg win <b class="up">+${e.avgWinPct}%</b> · avg loss <b class="down">${e.avgLossPct}%</b>${e.maxLossStreak ? ' · max loss streak ' + e.maxLossStreak : ''}</span></div>` : '<div class="tr-cc-crow"><span class="tr-cc-clabel">EDGE · CLOSED</span><span>no closed trade yet — win rate, profit factor and expectancy appear after the first real exits (booked results only)</span></div>'}
        ${ls ? `<div class="tr-cc-crow"><span class="tr-cc-clabel">LAST FULL SEARCH</span><span>${tm(ls.at)} · ${ls.best ? 'best: ' + E(ls.best.symbol) + ' ' + E(ls.best.decision === 'LONG' ? 'LONG' : 'SHORT') + (ls.best.conf != null ? ' (' + ls.best.conf + '%)' : '') : 'no clean candidate'}${(ls.bestSource === 'quant' || ls.available === false) ? ' · quant engine only (no AI vote on that search)' : ''}</span></div>` : ''}
        ${statNames.length ? `<div class="tr-cc-crow"><span class="tr-cc-clabel">ACCURACY</span>${statNames.map(s => `<span>${E((live.find(x => x.id === s.id) || {}).label || s.id)} <b class="${s.wr >= 50 ? 'up' : 'down'}">${s.wr}%</b> (${s.n})</span>`).join('')}</div>` : ''}
        <div class="tr-note" style="margin-top:4px">Opinions only — no system guarantees profit. The stop-loss, daily loss cap and no-overnight rule always win. This app never holds your money.</div>`);
    }
    const jr = $('trCCJournal');
    if (jr) {
      const items = Array.isArray(c.journal) ? c.journal : [];
      const head = `<div class="tr-cc-crow"><span class="tr-cc-clabel">DECISION JOURNAL</span><span>${items.length
        ? `${c.journalTotal || items.length} recorded decision(s) · newest first · real plan updates, entries and exits only`
        : 'No decisions recorded yet — plan updates, entries and exits appear here as they happen.'}</span></div>`;
      const rows = items.slice(0, 12).map(j => {
        const kind = String(j.kind || 'note').toLowerCase();
        const kcls = kind === 'entry' ? 'entry' : kind === 'exit' ? 'exit' : 'plan';
        const kl = kind === 'plan' ? 'PLAN' : kind === 'entry' ? 'ENTRY' : kind === 'exit' ? 'EXIT' : kind.toUpperCase();
        const pnlTxt = j.pnl != null ? ` <b class="${Number(j.pnl) >= 0 ? 'up' : 'down'}">${rs(j.pnl)}</b>` : '';
        const pctTxt = j.pct != null ? ` <span class="${Number(j.pct) >= 0 ? 'up' : 'down'}">${pc(j.pct)}</span>` : '';
        return `<div class="tr-jr-row"><span class="tr-jr-kind ${kcls}">${E(kl)}</span><time>${tm(j.at)}</time>${j.symbol ? `<b>${E(j.symbol)}</b>` : ''}${j.action ? `<span class="tr-jr-act">${E(j.action)}</span>` : ''}<span class="tr-jr-txt">${E(j.text || j.title || '')}${pctTxt}${pnlTxt}</span></div>`;
      }).join('');
      paint(jr, head + (rows ? `<div class="tr-jr-list">${rows}</div>` : ''));
    }
    const fl = $('trCCFlash');
    if (fl) fl.textContent = T.ccMsg || (!authed
      ? 'READ-ONLY preview — the autonomous AI desk runs on the server. Unlock Trading with OTP login to control it or connect your broker/exchange.'
      : '');
  }

  function renderPicks() {
    const c = T.cc || {};
    const plan = c.gameplan || null;
    const p = c.picks || {};
    const body = $('trPicksBody');
    if (!body) return;
    const cpx = v => (v == null || !isFinite(v)) ? '—' : (Math.abs(Number(v)) < 1 ? Number(v).toFixed(6) : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 }));
    const srcBadge = r => `<span class="tr-pk-src ${r && r.source === 'ai+quant' ? 'ai' : 'quant'}">${r && r.source === 'ai+quant' ? 'AI + QUANT' : 'QUANT'}</span>`;
    const confTxt = r => `${r && r.aiScore != null ? 'AI score ' + r.aiScore : (r && r.conf != null ? r.conf + '% quant' : '—')}${r && r.aiView ? ' · AI ' + E(r.aiView) + (r.aiConfidence != null ? ' ' + r.aiConfidence + '%' : '') + (r.aiAgree === true ? ' ✓' : r.aiAgree === false ? ' · split' : '') : ''}`;
    let stockRows = '', cyRows = '';
    if (plan) {
      const st = Array.isArray(plan.stocks) ? plan.stocks : [];
      const cy = Array.isArray(plan.crypto) ? plan.crypto : [];
      stockRows = st.length ? st.map(s => `<div class="tr-pk-row">
        <span class="tr-pk-rank">${s.rank || ''}</span>
        <div class="tr-pk-main"><b>${E(s.symbol)}</b><span class="ex">${E(s.exchange || '')}</span>${s.sector ? '<span class="tr-pk-sec">' + E(s.sector) + '</span>' : ''}<span class="tr-pk-inst">${E(s.instrument || 'STOCK CASH')}</span></div>
        <span class="side ${s.decision === 'LONG' ? 'long' : 'short'}">${E(s.decision)}</span>
        <span class="tr-pk-px">${s.price != null ? '₹' + num(s.price) : '—'}</span>
        <span class="tr-pk-lv">in ₹${num(s.entry)} · SL ₹${num(s.stop)} · T1 ₹${num(s.t1)} · T2 ₹${num(s.t2)}</span>
        ${srcBadge(s)}
        <span class="tr-pk-conf">${confTxt(s)}</span>
        ${s.reason ? `<span class="tr-pk-why">${E(s.reason)}</span>` : ''}
        ${s.fit && Array.isArray(s.fit.tags) && s.fit.tags.length ? `<span class="tr-pk-fit">risk-fit ${Number(s.fit.bonus) >= 0 ? '+' : ''}${E(s.fit.bonus)} · ${E(s.fit.tags.join(' · '))}</span>` : ''}
      </div>`).join('') : '<div class="tr-note" style="padding:6px 0">No clean stock/option setup passed the scan filters right now — nothing is forced. The AI desk keeps scanning every 45s in pre-market/market hours.</div>';
      cyRows = cy.length ? cy.map(r => {
        const cls = r.watch ? 'warn' : (r.action === 'BUY' ? 'long' : 'short');
        return `<div class="tr-pk-row">
          <span class="tr-pk-rank">${r.rank || ''}</span>
          <div class="tr-pk-main"><b>${E(r.symbol)}</b><span class="ex">${E(r.sym || 'CRYPTO SPOT')}</span>${r.name ? '<span class="tr-pk-sec">' + E(r.name) + '</span>' : ''}</div>
          <span class="side ${cls}">${E(r.action || r.side || '')}</span>
          <span class="tr-pk-px">$${cpx(r.price)}</span>
          <span class="tr-pk-lv">in $${cpx(r.entry)} · SL $${cpx(r.stop)} · T $${cpx(r.target)}</span>
          ${srcBadge(r)}
          <span class="tr-pk-conf">${confTxt(r)}</span>
          ${r.reason ? `<span class="tr-pk-why">${E(r.reason)}</span>` : ''}
          ${r.fit && Array.isArray(r.fit.tags) && r.fit.tags.length ? `<span class="tr-pk-fit">risk-fit ${Number(r.fit.bonus) >= 0 ? '+' : ''}${E(r.fit.bonus)} · ${E(r.fit.tags.join(' · '))}</span>` : ''}
        </div>`;
      }).join('') : '<div class="tr-note" style="padding:6px 0">No clean crypto spot setup passed the confidence check right now — the engine waits, it does not force a trade.</div>';
    } else {
      stockRows = '<div class="tr-note" style="padding:6px 0">AI War Room game plan is loading — the desk publishes it from the latest real scan + AI search.</div>';
      cyRows = stockRows;
    }
    const q = (plan && plan.quorum) || {};
    const qTxt = q.configured ? `${q.answered}/${q.configured} AI answered${q.cooling ? ' · ' + q.cooling + ' cooling' : ''}${q.asked != null && q.asked !== q.configured ? ' · ' + q.asked + ' asked this round' : ''}` : 'No AI keys configured — quant engine only';
    const meta = plan ? `<div class="tr-pk-quorum">
        <span class="tr-pk-src ${q.source === 'ai+quant' ? 'ai' : 'quant'}">${q.source === 'ai+quant' ? 'AI + QUANT PLAN' : 'QUANT-ONLY PLAN'}</span>
        <span>${E(qTxt)}</span>
        <span>plan v${Number(plan.version) || 1} · ${plan.dataAt ? istTm(plan.dataAt) + ' IST' : 'waiting for live data'}</span>
        ${plan.market ? `<span>${E(plan.market.label || '')}${plan.market.reason ? ' — ' + E(plan.market.reason) : ''}</span>` : ''}
      </div>` : '';
    const brief = plan ? `<details class="tr-pk-brief"><summary>CIO brief &amp; risk guard</summary>
        <div>${E(plan.brief || '')}</div>
        <div class="tr-note" style="margin-top:5px">${E(plan.disclaimer || 'AI opinions + quant rules only — no guarantee of profit. Safety rules always win.')}</div>
      </details>` : '';
    paint(body, `${meta}<div class="tr-pk-grid">
      <div class="tr-pk-col"><div class="tr-pk-h">STOCKS + OPTIONS · TOP 5 ${plan && plan.dataAt ? '<time>' + istTm(plan.dataAt) + ' IST</time>' : (p.scanAt ? '<time>' + istTm(p.scanAt) + ' IST</time>' : '')}</div>${stockRows}</div>
      <div class="tr-pk-col"><div class="tr-pk-h">CRYPTO SPOT · TOP 5 · 24x7 ${plan && plan.boardAt ? '<time>live ' + istTm(plan.boardAt) + ' IST</time>' : (p.boardAt ? '<time>live ' + istTm(p.boardAt) + ' IST</time>' : '')}</div>${cyRows}</div>
    </div>${brief}`);
  }



  async function refresh(force) {
    if (!force && document.body.dataset.view !== 'trade') return;
    if (T.refreshing) { T.refreshAgain = true; return; }
    T.refreshing = true; T.refreshAgain = false;
    try { T.auth = await apiGet('/api/auth/status'); }
    catch (e) { T.auth = T.auth || { authenticated: false }; }
    const unlocked = !!(T.auth && T.auth.authenticated && T.reauthed);
    if (unlocked) {
      // Heavy calls are throttled: the 1-second tick must not flood the API.
      const now = Date.now();
      const heavy = force || !T.heavyAt || now - T.heavyAt > 2000;
      if (heavy) {
        T.heavyAt = now;
        await Promise.allSettled([
          apiGet('/api/execution/status').then(d => { T.status = d; }),
          apiGet('/api/autopilot').then(d => { T.auto = d; }),
          apiGet('/api/ledger').then(d => { T.ledger = d; }),
          apiGet('/api/trade/log').then(d => { T.log = (d.items || []).slice().reverse(); })
        ]);
      }
      if (force || !T.upxAt || now - T.upxAt > 5000) {
        T.upxAt = now;
        apiGet('/api/kite/status').then(d => { T.upx = d; }).catch(() => {});
        apiGet('/api/upstox/status').then(d => { T.upx2 = d; }).catch(() => {});
      }
      const k = T.upx && T.upx.upstox;
      const k2 = T.upx2 && T.upx2.upstox;
      if ((k && k.authenticated) || (k2 && k2.authenticated)) {
        if (!T.upxFundsAt || now - T.upxFundsAt > 15000) {
          T.upxFundsAt = now;
          const jobs = [];
          if (k && k.authenticated) {
            jobs.push(
              apiGet('/api/kite/funds').then(d => { T.upxFunds = d.funds; }),
              apiGet('/api/kite/positions').then(d => { T.upxPos = d.positions; }),
              apiGet('/api/kite/holdings').then(d => { T.upxHold = d.holdings; })
            );
          }
          if (k2 && k2.authenticated) {
            jobs.push(
              apiGet('/api/upstox/funds').then(d => { T.upx2Funds = d.funds; }),
              apiGet('/api/upstox/positions').then(d => { T.upx2Pos = d.positions; }),
              apiGet('/api/upstox/holdings').then(d => { T.upx2Hold = d.holdings; })
            );
          }
          await Promise.allSettled(jobs);
        }
      }
      if (!(k && k.authenticated)) { T.upxFunds = null; T.upxPos = null; T.upxHold = null; }
      if (!(k2 && k2.authenticated)) { T.upx2Funds = null; T.upx2Pos = null; T.upx2Hold = null; }
      if (force || !T.cryptoAt || now - T.cryptoAt > 10000) {
        T.cryptoAt = now;
        apiGet('/api/crypto/board').then(d => { T.crypto = d; }).catch(() => {});
        apiGet('/api/crypto/auto').then(d => { T.cryptoAuto = d; }).catch(() => {});
        apiGet('/api/crypto/exchange/status').then(d => { T.cx = d; }).catch(() => {});
      }
      if (force || !T.ccAt || now - T.ccAt > 8000) {
        T.ccAt = now;
        apiGet('/api/aitrader/status').then(d => { T.cc = d; }).catch(() => {});
      }
      if (force || !T.brainAt || now - T.brainAt > 15000) {
        T.brainAt = now;
        apiGet('/api/autopilot/brain').then(d => { T.brain = d; if (d && d.aiSearch) T.aiSearch = d.aiSearch; }).catch(() => {});
      }
      // Statement panel: fetch only the selected statement while it is open.
      if (T.stmtOpen && T.stmtKind) fetchStmt(T.stmtKind, force);
      if (force || !T.selfUpdAt || now - T.selfUpdAt > 300000) {
        T.selfUpdAt = now;
        apiGet('/api/self-update').then(d => { T.selfUpd = d; }).catch(() => {});
      }
      const topPick = T.brain && T.brain.scan && Array.isArray(T.brain.scan.picks) ? T.brain.scan.picks[0] : null;
      if (topPick) {
        const vkey = topPick.symbol + ':' + topPick.exchange;
        if (force || T.aiVotesFor !== vkey || now - T.aiVotesAt > 60000) {
          T.aiVotesFor = vkey; T.aiVotesAt = now;
          apiGet('/api/ai/consensus/' + encodeURIComponent(topPick.symbol) + '?ex=' + encodeURIComponent(topPick.exchange))
            .then(d => { T.aiVotes = d; }).catch(() => {});
        }
      }
      if (T.tk.sel) ticketLtp(false);
    } else {
      // Gate locked: do not poll the trading APIs at all.
      T.status = { mode: 'signal', marketOpen: false, marketInfo: { reason: 'Closed' }, note: '' };
      T.auto = { on: false, halted: false, signalsToday: 0, maxTrades: 2, log: [], openSignal: null, opt: false };
      T.ledger = { capital: 0, entries: [] };
      T.log = [];
      T.upx = null; T.upxFunds = null; T.upxPos = null; T.upxHold = null;
      T.upx2 = null; T.upx2Funds = null; T.upx2Pos = null; T.upx2Hold = null;
      T.crypto = null; T.cryptoAuto = null;
      // Public read-only status: the autonomous desk keeps running without a
      // login, so show its real state/plan/timeline. Controls stay disabled
      // until the trading tab is unlocked. Only the public status endpoint is
      // polled here; no account, order or private endpoint is touched.
      T.ccMsg = '';
      const nowLocked = Date.now();
      if (!T.ccAt || nowLocked - T.ccAt > 15000) {
        T.ccAt = nowLocked;
        apiGet('/api/aitrader/status').then(d => { T.cc = d; }).catch(() => {});
      }
      T.cx = null; T.cxLast = null; T.cxMsg = ''; T.cxEdit = false; T.cxBusy = false;
      T.brain = null; T.brainAt = 0; T.aiVotes = null; T.aiVotesAt = 0; T.aiVotesFor = '';
      T.aiSearch = null; T.aiSearchBusy = false; T.aiDebateBusy = false; T.cryptoDebateBusy = false; T.aiEvolveBusy = false; T.aiWorkBusy = false;
      T.stmtStock.data = null; T.stmtStock.at = 0; T.stmtStock.err = '';
      T.stmtCrypto.data = null; T.stmtCrypto.at = 0; T.stmtCrypto.err = '';
      T.stmtOpen = false; T.stmtKind = '';
      T.tk.sel = null; T.tk.results = []; T.tk.resultsKey = ''; T.tk.result = null; T.tk.err = ''; T.tk.ltp = null; T.tk.ltpFor = '';
    }
    T.refreshing = false;
    if (T.refreshAgain) { T.refreshAgain = false; refresh(true); }
    render();
  }

  async function autoAction(action) {
    if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
    if (T.busy) return;
    T.busy = true; render();
    try {
      // One click only: the switch reads the recorded capital on its own and
      // starts the engine. Nothing else has to be typed or clicked.
      const cap = (T.ledger && T.ledger.capital) || (T.auto && T.auto.capital) || 0;
      const upxLive = !!(T.upx && T.upx.upstox && T.upx.upstox.authenticated) ||
        !!(T.upx2 && T.upx2.upstox && T.upx2.upstox.authenticated);
      if (action === 'on' && !(cap > 0) && !upxLive) {
        T.busy = false;
        flash('Connect Zerodha Kite or Upstox (or set a capital in autopilot settings), then press AI TRADE ON.', false);
        return;
      }
      const body = {
        action: action === 'kill' ? 'panic' : action,
        profile: 'balanced', maxTrades: 4, dailyLossPct: 2, dailyTargetPct: 7
      };
      if (action === 'on' && cap > 0) body.capital = Math.max(500, cap);
      T.auto = await post('/api/autopilot', body);
      if (action === 'on' && !upxLive) {
        flash('AI TRADE ON — SIGNAL ONLY: no broker connected, so no real order will be sent. Connect Kite or Upstox to trade live.', false);
      } else {
        flash(action === 'on' ? 'AI TRADE ON — scanning started.' : action === 'off' ? 'Auto-pilot OFF.' : 'STOP ALL sent.', true);
      }
    } catch (e) { flash('Auto-pilot: ' + e.message, false); }
    T.busy = false;
    await refresh(true);
  }

  function bind() {
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
    on('trBody', 'click', async e => {
      if (e.target.closest('#trCCSwitch')) { ccMaster(!(T.cc && T.cc.center && T.cc.center.master)); return; }
      if (e.target.closest('#trCCStocks')) { ccMarket('stocks'); return; }
      if (e.target.closest('#trCCCrypto')) { ccMarket('crypto'); return; }
      const cco = e.target.closest('[data-cc-opt]');
      if (cco) { ccOpt(cco.dataset.ccOpt); return; }
      if (e.target.closest('#trCCBasket')) { ccBasket(); return; }
      if (e.target.closest('#trCCOne')) { ccExitOne(); return; }
      if (e.target.closest('#trCCAll')) { ccCloseAll(); return; }
      const ccx = e.target.closest('[data-cc-exit]');
      if (ccx) { const k = (ccx.dataset.ccExit || '').split(':'); ccExitPos(k[0], k[1] || ''); return; }
      if (e.target.closest('#trSelfRun')) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
        const btn = e.target.closest('#trSelfRun');
        btn.disabled = true; btn.textContent = 'RUNNING…';
        try {
          const r = await post('/api/self-update/run', {});
          T.selfUpd = r; T.selfUpdAt = Date.now();
          flash('Self-update done — data, AI models and tuning refreshed.', true);
        } catch (err) { flash('Self-update: ' + err.message, false); }
        render();
        return;
      }
      if (e.target.closest('#trStmtOpen')) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
        T.stmtOpen = !T.stmtOpen;
        if (!T.stmtOpen) T.stmtKind = '';
        renderStmt();
        if (T.stmtOpen && T.stmtKind) fetchStmt(T.stmtKind, true);
        return;
      }
      const sk = e.target.closest('[data-stmt-kind]');
      if (sk) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) return;
        T.stmtKind = sk.dataset.stmtKind === 'crypto' ? 'crypto' : 'stock';
        T.stmtOpen = true;
        renderStmt();
        fetchStmt(T.stmtKind, true);
        return;
      }
      if (e.target.closest('[data-stmt-back]')) { T.stmtKind = ''; renderStmt(); return; }
      if (e.target.closest('[data-stmt-close]')) { T.stmtOpen = false; T.stmtKind = ''; renderStmt(); return; }
      const sr = e.target.closest('#trStmtPanel [data-srange]');
      if (sr && T.stmtKind) {
        const s = stmtState(T.stmtKind);
        s.range = sr.dataset.srange; s.from = ''; s.to = ''; s.data = null; s.err = '';
        renderStmt(); fetchStmt(T.stmtKind, true); return;
      }
      if (e.target.closest('#trStmtView') && T.stmtKind) {
        const from = ($('trStmtFrom') || {}).value || '';
        const to = ($('trStmtTo') || {}).value || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) { flash('Pick both dates (from and to) for a custom statement.', false); return; }
        if (from > to) { flash('The from date must be before the to date.', false); return; }
        const s = stmtState(T.stmtKind);
        s.range = 'custom'; s.from = from; s.to = to; s.data = null; s.err = '';
        renderStmt(); fetchStmt(T.stmtKind, true); return;
      }
      const gb = e.target.closest('[data-goto-brokers]');
      if (gb) {
        const el = $('trBrokersCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      const cp = e.target.closest('[data-copy-redir]');
      if (cp) {
        const url = location.origin + cp.dataset.copyRedir;
        const done = () => { cp.textContent = 'COPIED ✓'; setTimeout(() => { cp.textContent = 'COPY'; }, 2500); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => { window.prompt('Copy this redirect URL', url); });
        else window.prompt('Copy this redirect URL', url);
        return;
      }
      const ex = e.target.closest('[data-exit]');
      if (ex) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
        if (T.busy) return;
        T.busy = true;
        try {
          const r = await post('/api/autopilot/exit', { symbol: ex.dataset.exit });
          T.auto = r;
          flash('Exit sent for ' + ex.dataset.exit + (r.failed ? ' — some exit failed, check the log.' : ' — profit booked.'), !r.failed);
        } catch (err) { flash('Exit: ' + err.message, false); }
        T.busy = false;
        await refresh(true);
        return;
      }
      const b = e.target.closest('[data-act="logout"]');
      if (!b) return;
      post('/api/auth/logout', {}).then(() => refresh(true)).catch(() => {});
    });
    on('trSwitch', 'click', () => { if (!T.cc || !T.cc.center || !T.cc.center.master) ccMaster(true); else autoAction('off'); });
    on('trAiSearch', 'click', async () => {
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      if (T.aiSearchBusy) return;
      T.aiSearchBusy = true;
      renderMain();
      try {
        const r = await post('/api/ai/search', {});
        T.aiSearch = r;
        if (T.brain) T.brain.aiSearch = r;
        const okN = (r.providers || []).filter(p => p.ok).length;
        flash(r.best
          ? 'AI search done: BEST ' + r.best.symbol + ' · ' + (r.best.decision === 'LONG' ? 'LONG' : 'SHORT') + ' · ' + (r.available ? okN + ' AIs answered' : 'quant engine only') + ' — full list in AI BRAIN.'
          : 'AI search done: ' + (r.note || 'no clean candidate right now.'), true);
      } catch (err) { flash('AI search: ' + err.message, false); }
      T.aiSearchBusy = false;
      renderMain(); renderBrain();
      try { T.log = ((await apiGet('/api/trade/log')).items || []).slice().reverse(); renderLog(); } catch (e) { /* ignore */ }
    });
    on('trBrainCard', 'click', async e => {
      const workBtn = e.target.closest('#trAiWork');
      if (workBtn) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
        if (T.aiWorkBusy) return;
        T.aiWorkBusy = true;
        renderBrain();
        try {
          const r = await post('/api/ai/work', {});
          if (r.selfUpdate) { T.selfUpd = r.selfUpdate; T.selfUpdAt = Date.now(); }
          const wk = r.aiWork || {};
          flash(r.ok
            ? 'AI WORK ROUND: ' + (r.ran || []).join(' · ').slice(0, 180) + ' — working ' + (wk.working || 0) + '/' + (wk.configured || 0) + ' AI(s).'
            : (r.note || 'AI work round could not run.'), !!r.ok);
        } catch (err) { flash('AI work round: ' + err.message, false); }
        T.aiWorkBusy = false;
        renderBrain(); renderMain();
        try { T.log = ((await apiGet('/api/trade/log')).items || []).slice().reverse(); renderLog(); } catch (err) { /* ignore */ }
        return;
      }
      const evoBtn = e.target.closest('#trAiEvolve');
      if (evoBtn) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
        if (T.aiEvolveBusy) return;
        T.aiEvolveBusy = true;
        renderBrain();
        try {
          const r = await post('/api/self-update/evolve', {});
          T.selfUpd = r; T.selfUpdAt = Date.now();
          const ev = r.evolution || {};
          const w = ev.winner || {};
          const ap = ev.applied || {};
          flash(w.title
            ? 'AI EVOLUTION: winner ' + (w.by || 'AI') + ' — ' + w.title + ' → ' + String(ap.text || (ap.runtime ? 'applied' : 'saved as roadmap')).slice(0, 150)
            : 'AI EVOLUTION: no winning idea came back — check AI keys / log.', !!(w.title && ap.runtime));
        } catch (err) { flash('AI evolution: ' + err.message, false); }
        T.aiEvolveBusy = false;
        renderBrain(); renderMain();
        try { T.log = ((await apiGet('/api/trade/log')).items || []).slice().reverse(); renderLog(); } catch (err) { /* ignore */ }
        return;
      }
      const btn = e.target.closest('#trAiDebate');
      if (!btn) return;
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      if (T.aiDebateBusy) return;
      T.aiDebateBusy = true;
      renderBrain();
      try {
        const r = await post('/api/ai/debate', { kind: 'STOCK' });
        if (T.brain) {
          T.brain.aiDebate = r.debate;
          if (r.gate && r.gate.votes) T.brain.aiVotes = r.gate.votes;
        }
        const voted = (r.debate && Array.isArray(r.debate.final)) ? r.debate.final.length : 0;
        flash('AI SABHA debate done on ' + r.symbol + ' — ' + voted + ' AI(s) voted in ' + ((r.debate && r.debate.rounds) || 1) + ' round(s) · ' + (r.gate && r.gate.ok ? 'CONFIRMED' : 'BLOCKED') + '.', r.gate && r.gate.ok);
      } catch (err) { flash('AI SABHA: ' + err.message, false); }
      T.aiDebateBusy = false;
      renderBrain();
      try { T.log = ((await apiGet('/api/trade/log')).items || []).slice().reverse(); renderLog(); } catch (err) { /* ignore */ }
    });
    on('trBasket', 'click', async () => {
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      if (T.busy) return;
      try {
        const cur = T.auto && T.auto.basket ? (T.auto.maxOpen || 3) : 0;
        const next = cur === 0 ? 3 : cur < 5 ? cur + 1 : 0;
        T.auto = await post('/api/autopilot', { action: 'basket', basket: next > 0, maxOpen: next || 3 });
        flash(T.auto.basket ? 'Basket mode ON: up to ' + T.auto.maxOpen + ' stocks, capital split equally.' : 'Basket mode OFF: one position at a time.', true);
      } catch (err) { flash('Basket: ' + err.message, false); }
      renderMain();
    });
    on('trBrokersCard', 'click', async e => {
      const b = e.target.closest('[data-broker-go]');
      if (!b) return;
      const cardId = b.dataset.brokerGo;
      const isKite = cardId === 'trUpxCard';
      const st = isKite ? ((T.upx && T.upx.upstox) || {}) : ((T.upx2 && T.upx2.upstox) || {});
      if (st.authenticated) {
        const el = $(cardId); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (st.configured) {
        // Keys already saved → go straight to the broker's own login page.
        try {
          const r = await apiGet(isKite ? '/api/kite/login' : '/api/upstox/login');
          if (r && r.url) {
            try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: isKite ? 'kite' : 'upstox', at: Date.now() })); } catch (err) { /* ignore */ }
            window.location.href = r.url; return;
          }
        } catch (err) { /* fall through to scroll */ }
      }
      // One-time setup: scroll to the broker card, open the setup form and focus the API key box.
      const el = $(cardId); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (isKite) { T.upxSetup = true; T.upxMsg = 'One-time setup: paste your Kite API key & secret, then press SAVE & CONNECT TO KITE.'; renderUpx(); }
      else { T.upx2Setup = true; T.upx2Msg = 'One-time setup: paste your Upstox API key & secret, then press SAVE & CONNECT TO UPSTOX.'; renderUpx2(); }
      setTimeout(() => { const inp = $(isKite ? 'trUpxKey' : 'trUpx2Key'); if (inp) { try { inp.focus(); } catch (err) { /* ignore */ } } }, 450);
    });
    on('trCryptoCard', 'click', async e => {
      const cs = e.target.closest('[data-csort]');
      if (cs) { T.cryptoSort = cs.dataset.csort; renderCrypto(); return; }
      const coin = e.target.closest('[data-coin]');
      if (coin) { T.cryptoSel = coin.dataset.coin; renderCrypto(); return; }
      if (e.target.closest('#trCryptoDebate')) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
        if (T.cryptoDebateBusy) return;
        T.cryptoDebateBusy = true;
        renderCrypto();
        try {
          const r = await post('/api/ai/debate', { kind: 'CRYPTO' });
          T.cryptoAuto = Object.assign({}, T.cryptoAuto || {}, {
            aiDebate: r.debate || null,
            aiVotes: (r.gate && r.gate.votes) || []
          });
          const voted = (r.debate && Array.isArray(r.debate.final)) ? r.debate.final.length : 0;
          T.cryptoMsg = 'Crypto AI SABHA done on ' + r.symbol + ' — ' + voted + ' AI(s) voted in ' + ((r.debate && r.debate.rounds) || 1) + ' round(s) · ' + (r.gate && r.gate.ok ? 'CONFIRMED' : 'BLOCKED') + '.';
          flash(T.cryptoMsg, r.gate && r.gate.ok);
        } catch (err) { T.cryptoMsg = 'CRYPTO AI SABHA: ' + err.message; flash(T.cryptoMsg, false); }
        T.cryptoDebateBusy = false;
        renderCrypto();
        try { T.log = ((await apiGet('/api/trade/log')).items || []).slice().reverse(); renderLog(); } catch (err) { /* ignore */ }
        return;
      }
      if (e.target.closest('#trCryptoExit')) {
        if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
        if (T.busy) return;
        T.busy = true;
        try {
          const r = await post('/api/crypto/auto/exit', {});
          T.cryptoAuto = r;
          T.cryptoMsg = r.message || (r.exited ? 'Crypto position booked.' : 'Exit is pending.');
          T.cryptoAt = 0;
        } catch (err) { T.cryptoMsg = 'Crypto exit: ' + err.message; }
        T.busy = false;
        renderCrypto();
        apiGet('/api/crypto/auto').then(d => { T.cryptoAuto = d; }).catch(() => {});
        return;
      }
      const b = e.target.closest('#trCryptoAuto');
      if (!b) return;
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      if (T.busy) return;
      T.busy = true;
      try {
        const on = !(T.cryptoAuto && T.cryptoAuto.on);
        T.cryptoAuto = await post('/api/crypto/auto', { on });
        const real = T.cryptoAuto && T.cryptoAuto.real;
        T.cryptoMsg = on
          ? (real && real.enabled
            ? 'Crypto auto ON — AI signals will place REAL SPOT orders on ' + real.label + ' (up to ' + real.quoteLabel + real.tradeQuote + ' per signal).'
            : 'Crypto auto signals ON — scanning top coins every 20s (analysis only). Connect your exchange and switch AUTO REAL TRADES ON to trade real.')
          : 'Crypto auto signals OFF.';
      } catch (err) { T.cryptoMsg = 'Crypto auto: ' + err.message; }
      T.busy = false;
      renderCrypto();
    });
    on('trCryptoCard', 'input', e => {
      if (e.target && e.target.id === 'trCryptoSearch') {
        T.cryptoQ = e.target.value;
        renderCrypto();
        const inp = $('trCryptoSearch');
        if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (err) { /* ignore */ } }
      }
    });
    on('trMode', 'click', async e => {
      const b = e.target.closest('[data-opt]');
      if (!b) return;
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      try {
        const v = b.dataset.opt;
        T.auto = await post('/api/autopilot', { action: 'opt', opt: v === 'mix' ? 'mix' : v === '1' });
        flash(v === 'mix' ? 'MIX mode ON: the AI trades both stocks and CE/PE options.' : v === '1' ? 'CE/PE mode ON: up move buys CE, down move buys PE.' : 'Stock mode ON.', true);
      } catch (err) { flash('Mode: ' + err.message, false); }
      renderMain();
    });
    on('trStop', 'click', () => autoAction('off'));
    on('trKill', 'click', () => ccCloseAll());
    on('trBody', 'input', e => {
      if (!T.stmtKind) return;
      if (e.target && e.target.id === 'trStmtFrom') stmtState(T.stmtKind).from = e.target.value;
      if (e.target && e.target.id === 'trStmtTo') stmtState(T.stmtKind).to = e.target.value;
    });
    on('trCapSave', 'click', async () => {
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      const inp = $('trCap');
      const amt = Number(inp && inp.value);
      if (!(amt >= 500)) { flash('Capital must be at least ₹500.', false); return; }
      try {
        T.auto = await post('/api/autopilot', { action: 'capital', capital: amt });
        T.ledger = { capital: T.auto.capital, entries: (T.ledger && T.ledger.entries) || [] };
        flash('AI limit set to ₹' + Number(T.auto.capital).toLocaleString('en-IN') + (T.auto.brokerConnected ? ' (never more than broker cash).' : ' (signal mode — no real order).'), true);
        await refresh(true);
      } catch (err) { flash('Capital: ' + err.message, false); }
    });
    on('trFundsCard', 'click', async e => {
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      if (T.busy) return;
      const q = e.target.closest('[data-funds]');
      const setBtn = e.target.closest('#trFundsSet');
      if (!q && !setBtn) return;
      let amt = 0;
      if (q) {
        const v = q.dataset.funds;
        if (v === 'all') {
          const st = T.status || {};
          const f = st.broker === 'kite' ? T.upxFunds : st.broker === 'upstox' ? T.upx2Funds : null;
          amt = f && Number(f.cash) > 0 ? Math.floor(Number(f.cash)) : 0;
        } else amt = Number(v) || 0;
      } else {
        amt = Number(($('trFundsAmt') || {}).value) || 0;
      }
      if (!(amt >= 500)) { T.fundsMsg = 'Enter an amount of at least ₹500.'; renderFunds(); return; }
      T.busy = true;
      try {
        const r = await post('/api/autopilot', { action: 'capital', capital: amt });
        T.auto = r;
        T.ledger = { capital: r.capital, entries: (T.ledger && T.ledger.entries) || [] };
        T.fundsMsg = 'AI limit set to ₹' + Number(r.capital).toLocaleString('en-IN') + (amt > r.capital ? ' (broker cash is only ₹' + Number(r.capital).toLocaleString('en-IN') + ')' : '') + '. The AI will use at most this much.';
        T.fundsAmt = '';
      } catch (err) { T.fundsMsg = 'Funds: ' + err.message; }
      T.busy = false;
      renderFunds(); renderMain();
    });
    on('trFundsCard', 'input', e => {
      if (e.target && e.target.id === 'trFundsAmt') T.fundsAmt = e.target.value;
    });
    on('trUpxCard', 'click', async e => {
      const b = e.target.closest('#trUpxSave,#trUpxConnect,#trUpxReset,#trUpxLogout,#trUpxRefresh,#trUpxTokenSave,#trUpxUse,#trUpxBack');
      if (!b) return;
      T.upxMsg = '';
      try {
        if (b.id === 'trUpxBack') { T.upxSetup = false; renderUpx(); return; }
        if (b.id === 'trUpxUse') {
          await post('/api/broker/active', { broker: 'kite' });
          T.status = await apiGet('/api/execution/status');
          T.upxMsg = 'AI trading will now send real orders to Kite.';
        } else if (b.id === 'trUpxSave') {
          const body = {
            apiKey: (($('trUpxKey') || {}).value || '').trim(),
            apiSecret: (($('trUpxSecret') || {}).value || '').trim()
          };
          const redir = (($('trUpxRedir') || {}).value || '').trim();
          if (redir) body.redirectUrl = redir;
          if (!body.apiKey || !body.apiSecret) { T.upxMsg = 'API key and secret both needed.'; renderUpx(); return; }
          await post('/api/kite/config', body);
          T.upx = await apiGet('/api/kite/status');
          T.upxMsg = 'Keys saved. Opening Kite login page…';
          renderUpx();
          const r = await apiGet('/api/kite/login');
          if (r && r.url) {
            try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: 'kite', at: Date.now() })); } catch (e) { /* ignore */ }
            window.location.href = r.url; return;
          }
          T.upxMsg = 'Keys saved. Press CONNECT KITE to open the login page.';
        } else if (b.id === 'trUpxReset') {
          await post('/api/kite/config', { apiKey: '', apiSecret: '', redirectUrl: '' });
          T.upx = await apiGet('/api/kite/status');
        } else if (b.id === 'trUpxConnect') {
          const st = (T.upx && T.upx.upstox) || {};
          if (!st.configured) { T.upxSetup = true; renderUpx(); return; }
          const r = await apiGet('/api/kite/login');
          if (r && r.url) {
            try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: 'kite', at: Date.now() })); } catch (e) { /* ignore */ }
            window.location.href = r.url; return;
          }
          T.upxMsg = 'Could not build the Kite login link.';
        } else if (b.id === 'trUpxTokenSave') {
          const token = (($('trUpxToken') || {}).value || '').trim();
          if (!token) { T.upxMsg = 'Paste the access token first.'; renderUpx(); return; }
          const r = await post('/api/kite/token', { accessToken: token });
          T.upx = { upstox: r.upstox };
          T.upxMsg = 'Token accepted. Funds and positions are read from your Kite account.';
        } else if (b.id === 'trUpxLogout') {
          await post('/api/kite/logout', {});
          T.upx = await apiGet('/api/kite/status');
          T.upxFunds = null; T.upxPos = null; T.upxHold = null;
        } else if (b.id === 'trUpxRefresh') {
          T.upxAt = 0; T.upxFundsAt = 0;
        }
      } catch (err) { T.upxMsg = 'Kite: ' + err.message; }
      renderUpx();
      if (b.id === 'trUpxRefresh') await refresh(true);
    });
    on('trUpx2Card', 'click', async e => {
      const b = e.target.closest('#trUpx2Save,#trUpx2Connect,#trUpx2Reset,#trUpx2Logout,#trUpx2Refresh,#trUpx2TokenSave,#trUpx2Use,#trUpx2Back');
      if (!b) return;
      T.upx2Msg = '';
      try {
        if (b.id === 'trUpx2Back') { T.upx2Setup = false; renderUpx2(); return; }
        if (b.id === 'trUpx2Use') {
          await post('/api/broker/active', { broker: 'upstox' });
          T.status = await apiGet('/api/execution/status');
          T.upx2Msg = 'AI trading will now send real orders to Upstox.';
        } else if (b.id === 'trUpx2Save') {
          const body = {
            apiKey: (($('trUpx2Key') || {}).value || '').trim(),
            apiSecret: (($('trUpx2Secret') || {}).value || '').trim()
          };
          const redir2 = (($('trUpx2Redir') || {}).value || '').trim();
          if (redir2) body.redirectUrl = redir2;
          if (!body.apiKey || !body.apiSecret) { T.upx2Msg = 'API key and secret both needed.'; renderUpx2(); return; }
          await post('/api/upstox/config', body);
          T.upx2 = await apiGet('/api/upstox/status');
          T.upx2Msg = 'Keys saved. Opening Upstox login page…';
          renderUpx2();
          const r = await apiGet('/api/upstox/login');
          if (r && r.url) {
            try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: 'upstox', at: Date.now() })); } catch (e) { /* ignore */ }
            window.location.href = r.url; return;
          }
          T.upx2Msg = 'Keys saved. Press CONNECT UPSTOX to open the login page.';
        } else if (b.id === 'trUpx2Reset') {
          await post('/api/upstox/config', { apiKey: '', apiSecret: '', redirectUrl: '' });
          T.upx2 = await apiGet('/api/upstox/status');
        } else if (b.id === 'trUpx2Connect') {
          const st = (T.upx2 && T.upx2.upstox) || {};
          if (!st.configured) { T.upx2Setup = true; renderUpx2(); return; }
          const r = await apiGet('/api/upstox/login');
          if (r && r.url) {
            try { sessionStorage.setItem('sr_oauth', JSON.stringify({ broker: 'upstox', at: Date.now() })); } catch (e) { /* ignore */ }
            window.location.href = r.url; return;
          }
          T.upx2Msg = 'Could not build the Upstox login link.';
        } else if (b.id === 'trUpx2TokenSave') {
          const token = (($('trUpx2Token') || {}).value || '').trim();
          if (!token) { T.upx2Msg = 'Paste the access token first.'; renderUpx2(); return; }
          const r = await post('/api/upstox/token', { accessToken: token });
          T.upx2 = { upstox: r.upstox };
          T.upx2Msg = 'Token accepted. Funds and positions are read from your Upstox account.';
        } else if (b.id === 'trUpx2Logout') {
          await post('/api/upstox/logout', {});
          T.upx2 = await apiGet('/api/upstox/status');
          T.upx2Funds = null; T.upx2Pos = null; T.upx2Hold = null;
        } else if (b.id === 'trUpx2Refresh') {
          T.upxAt = 0; T.upxFundsAt = 0;
        }
      } catch (err) { T.upx2Msg = 'Upstox: ' + err.message; }
      renderUpx2();
      if (b.id === 'trUpx2Refresh') await refresh(true);
    });

    /* ---------- stock order ticket ---------- */
    on('trTicketCard', 'click', e => {
      const tk = T.tk;
      const seg = e.target.closest('[data-tk-seg]');
      if (seg) {
        if (tk.seg === seg.dataset.tkSeg) return;
        tk.seg = seg.dataset.tkSeg; tk.product = 'MIS'; tk.sel = null; tk.results = []; tk.resultsKey = ''; tk.q = '';
        tk.qty = '1'; tk.price = ''; tk.trigger = ''; tk.otype = 'MARKET'; tk.ltp = null; tk.ltpFor = ''; tk.ltpErr = '';
        tk.result = null; tk.err = ''; tk.confirmAt = 0;
        const si = $('tkSearch'); if (si) si.value = '';
        const qi = $('tkQty'); if (qi) qi.value = '1';
        const pi = $('tkPrice'); if (pi) pi.value = '';
        const ti = $('tkTrigger'); if (ti) ti.value = '';
        renderTicket();
        return;
      }
      const prod = e.target.closest('[data-tk-prod]');
      if (prod) { tk.product = prod.dataset.tkProd; tk.confirmAt = 0; renderTicket(); return; }
      const side = e.target.closest('[data-tk-side]');
      if (side) { tk.side = side.dataset.tkSide; tk.confirmAt = 0; renderTicket(); return; }
      const pick = e.target.closest('[data-tk-i]');
      if (pick) {
        const r = tk.results[Number(pick.dataset.tkI)];
        if (!r) return;
        tk.sel = r; tk.results = []; tk.resultsKey = ''; tk.q = '';
        const si = $('tkSearch'); if (si) si.value = '';
        tk.qty = '1'; tk.price = ''; tk.trigger = ''; tk.otype = 'MARKET'; tk.ltp = null; tk.ltpFor = ''; tk.ltpErr = '';
        tk.result = null; tk.err = ''; tk.confirmAt = 0;
        const qi = $('tkQty'); if (qi) qi.value = '1';
        const pi = $('tkPrice'); if (pi) pi.value = '';
        const ti = $('tkTrigger'); if (ti) ti.value = '';
        renderTicket();
        ticketLtp(true);
        return;
      }
      if (e.target.closest('#tkClearSel')) {
        tk.sel = null; tk.ltp = null; tk.ltpFor = ''; tk.ltpErr = ''; tk.result = null; tk.err = ''; tk.confirmAt = 0;
        renderTicket();
        return;
      }
      if (e.target.closest('#tkSend')) { ticketSend(); return; }
      if (e.target.closest('#tkCancel')) { ticketCancel(); return; }
    });
    on('trTicketCard', 'input', e => {
      const tk = T.tk, id = e.target && e.target.id;
      if (id === 'tkQty') { tk.qty = e.target.value; tk.confirmAt = 0; renderTicket(); }
      else if (id === 'tkPrice') { tk.price = e.target.value; tk.confirmAt = 0; renderTicket(); }
      else if (id === 'tkTrigger') { tk.trigger = e.target.value; tk.confirmAt = 0; renderTicket(); }
      else if (id === 'tkSearch') {
        tk.q = e.target.value;
        clearTimeout(tk.searchTimer);
        tk.searchTimer = setTimeout(() => { ticketSearch(); }, 220);
      }
    });
    on('trTicketCard', 'change', e => {
      const tk = T.tk, id = e.target && e.target.id;
      if (id === 'tkOtype') { tk.otype = e.target.value; tk.confirmAt = 0; renderTicket(); }
    });

    /* ---------- crypto exchange (real spot) ---------- */
    on('trCryptoExCard', 'click', async e => {
      if (!T.auth || !T.auth.authenticated || !T.reauthed) { flash('Unlock the Trading tab first.', false); return; }
      const pickBtn = e.target.closest('[data-cx-pick]');
      const exBtn = e.target.closest('[data-cx-ex]');
      const sideBtn = e.target.closest('[data-cx-side]');
      const btn = e.target.closest('#cxConnect,#cxCancelEdit,#cxAmtSave,#cxAutoBtn,#cxEdit,#cxDisconnect,#cxSend,#cxCancelOrder');
      if (!pickBtn && !exBtn && !sideBtn && !btn) return;
      if (T.cxBusy) return;
      T.cxMsg = ''; T.cxMsgBad = false;
      try {
        if (pickBtn) {
          T.cxPick = pickBtn.dataset.cxPick || '';
          T.cxEdit = false;
          renderCryptoEx(); return;
        }
        if (exBtn) {
          T.cxBusy = true; renderCryptoEx();
          try {
            T.cx = await post('/api/crypto/exchange/config', { exchange: exBtn.dataset.cxEx });
            T.cxEdit = true; T.cxPick = exBtn.dataset.cxEx; T.cxLast = null;
          } catch (err) {
            T.cx = await apiGet('/api/crypto/exchange/status').catch(() => T.cx);
            T.cxMsg = err.message; T.cxMsgBad = true;
          }
          T.cxBusy = false; renderCryptoEx(); return;
        }
        if (sideBtn) { T.cxSide = sideBtn.dataset.cxSide; T.cxConfirm = 0; renderCryptoEx(); return; }
        if (btn.id === 'cxCancelEdit') { T.cxEdit = false; T.cxPick = ''; renderCryptoEx(); return; }
        if (btn.id === 'cxEdit') { T.cxEdit = true; T.cxPick = (T.cx && T.cx.exchange) || ''; renderCryptoEx(); return; }
        if (btn.id === 'cxConnect') {
          const apiKey = (($('cxKey') || {}).value || '').trim();
          const apiSecret = (($('cxSecret') || {}).value || '').trim();
          const passphrase = (($('cxPass') || {}).value || '').trim();
          if (!apiKey || !apiSecret) { T.cxMsg = 'API key and secret both needed.'; T.cxMsgBad = true; renderCryptoEx(); return; }
          T.cxBusy = true; renderCryptoEx();
          try {
            const r = await post('/api/crypto/exchange/config', { exchange: T.cxPick || (T.cx && T.cx.exchange) || 'coindcx', apiKey, apiSecret, passphrase });
            T.cx = r; T.cxEdit = false; T.cxPick = ''; T.cxAt = 0;
            T.cxMsg = 'Connected to ' + (r.label || 'exchange') + ' ✓ — API key verified.';
            T.cxMsgBad = false;
            apiGet('/api/crypto/auto').then(d => { T.cryptoAuto = d; }).catch(() => {});
          } catch (err) {
            T.cx = await apiGet('/api/crypto/exchange/status').catch(() => T.cx);
            T.cxMsg = err.message || 'Connection failed'; T.cxMsgBad = true;
          }
          T.cxBusy = false; renderCryptoEx(); return;
        }
        if (btn.id === 'cxAmtSave') {
          const v = Number(($('cxTradeAmt') || {}).value);
          if (!(v > 0)) { T.cxMsg = 'Amount per trade must be greater than 0.'; T.cxMsgBad = true; renderCryptoEx(); return; }
          T.cx = await post('/api/crypto/exchange/auto', { tradeQuote: v });
          T.cxMsg = 'Amount per AI trade saved: ' + (T.cx.quoteLabel || '') + T.cx.tradeQuote + '.'; T.cxMsgBad = false;
          renderCryptoEx(); return;
        }
        if (btn.id === 'cxAutoBtn') {
          const want = !(T.cx && T.cx.autoReal);
          T.cx = await post('/api/crypto/exchange/auto', { real: want });
          T.cxMsg = T.cx.autoReal
            ? 'AUTO REAL TRADES ON — AI BUY signals will place real spot orders on ' + T.cx.label + '.'
            : 'AUTO REAL TRADES OFF — crypto auto is signal-only again.';
          T.cxMsgBad = false;
          apiGet('/api/crypto/auto').then(d => { T.cryptoAuto = d; }).catch(() => {});
          renderCryptoEx(); return;
        }
        if (btn.id === 'cxDisconnect') {
          T.cx = await post('/api/crypto/exchange/disconnect', {});
          T.cxLast = null; T.cxEdit = false; T.cxPick = '';
          T.cxMsg = 'Disconnected — API keys removed from this app.'; T.cxMsgBad = false;
          apiGet('/api/crypto/auto').then(d => { T.cryptoAuto = d; }).catch(() => {});
          renderCryptoEx(); return;
        }
        if (btn.id === 'cxSend') {
          const coin = (($('cxCoin') || {}).value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
          const type = (($('cxType') || {}).value || 'MARKET').toUpperCase();
          const side = T.cxSide;
          if (!coin) { T.cxMsg = 'Enter a coin symbol (e.g. BTC).'; T.cxMsgBad = true; renderCryptoEx(); return; }
          const body = { side, coin, orderType: type };
          if (side === 'BUY') {
            const amt = Number(($('cxBuyAmt') || {}).value);
            if (!(amt > 0)) { T.cxMsg = 'Enter the amount to spend.'; T.cxMsgBad = true; renderCryptoEx(); return; }
            body.quoteAmount = amt;
          } else {
            const q = Number(($('cxSellQty') || {}).value);
            if (!(q > 0)) { T.cxMsg = 'Enter the coin quantity to sell.'; T.cxMsgBad = true; renderCryptoEx(); return; }
            body.qty = q;
          }
          if (type === 'LIMIT') {
            const px = Number(($('cxLimit') || {}).value);
            if (!(px > 0)) { T.cxMsg = 'Enter a limit price greater than 0.'; T.cxMsgBad = true; renderCryptoEx(); return; }
            body.price = px;
          }
          const now = Date.now();
          if (!T.cxConfirm || now - T.cxConfirm > 8000) {
            T.cxConfirm = now; renderCryptoEx();
            setTimeout(() => { if (T.cxConfirm === now) { T.cxConfirm = 0; renderCryptoEx(); } }, 8200);
            return;
          }
          T.cxConfirm = 0; T.cxBusy = true; renderCryptoEx();
          try {
            const r = await post('/api/crypto/exchange/order', body);
            T.cxLast = r.order || null;
            if (r.status) T.cx = r.status;
            T.cxMsg = 'Order ' + ((r.order && r.order.orderId) || '') + ' → ' + ((r.order && r.order.status) || 'SENT') + (r.order && r.order.filledQty ? ' · filled ' + r.order.filledQty + ' ' + r.order.coin : '') + (r.order && r.order.avgPrice ? ' @ ' + r.order.avgPrice : '');
            T.cxMsgBad = !(r.order && !/REJECTED|CANCELED/i.test(r.order.status || ''));
          } catch (err) {
            T.cxMsg = 'Order not sent: ' + (err.message || 'failed'); T.cxMsgBad = true;
            T.cx = await apiGet('/api/crypto/exchange/status').catch(() => T.cx);
          }
          T.cxBusy = false; renderCryptoEx(); return;
        }
        if (btn.id === 'cxCancelOrder') {
          const last = T.cxLast || (T.cx && T.cx.recent && T.cx.recent[0]);
          if (!last || !last.orderId) return;
          T.cxBusy = true; renderCryptoEx();
          try {
            const r = await post('/api/crypto/exchange/cancel', { orderId: last.orderId, coin: last.coin });
            if (T.cxLast && T.cxLast.orderId === last.orderId) T.cxLast = Object.assign({}, T.cxLast, { status: 'CANCELED' });
            if (r.status) T.cx = r.status;
            T.cxMsg = 'Cancel sent for order ' + last.orderId + '.'; T.cxMsgBad = false;
          } catch (err) { T.cxMsg = 'Cancel: ' + err.message; T.cxMsgBad = true; }
          T.cxBusy = false; renderCryptoEx(); return;
        }
      } catch (err) {
        T.cxBusy = false;
        T.cxMsg = err.message || 'Request failed'; T.cxMsgBad = true;
        renderCryptoEx();
      }
    });
    on('trCryptoExCard', 'input', e => {
      if (e.target && e.target.id === 'cxCoin') updateCxLivePx();
    });
    on('trCryptoExCard', 'change', e => {
      if (e.target && e.target.id === 'cxType') { T.cxType = e.target.value === 'LIMIT' ? 'LIMIT' : 'MARKET'; T.cxConfirm = 0; renderCryptoEx(); }
    });
  }

  function mount() {
    skeleton();
    if (T.started) return;
    T.started = true;
    try {
      const q = new URLSearchParams(location.search);
      const k = q.get('kite'), u = q.get('upstox');
      if (k || u) {
        const broker = k ? 'kite' : 'upstox';
        const res = k || u;
        T.oauth = { broker, res, why: q.get('why') || '' };
        try { sessionStorage.removeItem('sr_oauth'); } catch (e) { /* ignore */ }
        if (res === 'ok') { T.upxAt = 0; T.upxFundsAt = 0; }
        // Clean the query string so the message does not repeat on reload.
        try { history.replaceState(null, '', location.pathname + '#trade'); } catch (e) { /* ignore */ }
      } else {
        let st = null;
        try { st = JSON.parse(sessionStorage.getItem('sr_oauth') || 'null'); } catch (e) { st = null; }
        if (st && st.broker) {
          try { sessionStorage.removeItem('sr_oauth'); } catch (e) { /* ignore */ }
          T.oauth = { broker: st.broker === 'upstox' ? 'upstox' : 'kite', res: 'lost', why: '' };
        }
      }
    } catch (e) { /* old browser */ }
    refresh(true);
    T.timer = setInterval(() => { if (!document.hidden) refresh(); }, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-view]');
    if (!el) return;
    const view = el.dataset.view || '';
    const inGateFlow = T.gateStep && T.gateStep !== 'trade';
    if (view !== 'trade' && !inGateFlow) {
      T.reauthed = false; T.gateStep = 'login'; T.challenge = ''; T.gateChannels = null; T.gateNote = ''; T.oauth = null;
    } else if (view === 'trade') setTimeout(() => refresh(true), 150);
  }, true);
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace('#', '');
    const inGateFlow = T.gateStep && T.gateStep !== 'trade';
    if (h !== 'trade' && !inGateFlow) {
      T.reauthed = false; T.gateStep = 'login'; T.challenge = ''; T.gateChannels = null; T.gateNote = ''; T.oauth = null;
    }
  });
})();
