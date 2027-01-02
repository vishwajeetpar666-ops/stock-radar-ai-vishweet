/* ====================================================================
   STOCK RADAR — REAL TRADING BRIDGE CORE (v1.0)
   Pure, deterministic helpers shared by the server, the dashboard and the
   test-suite:
     - preflight(market, input)   go-live readiness checklist (stocks/crypto)
     - orderGuard(input)          final hard guard right before a real entry
     - normalizeBrokerPositions() / normalizeBrokerOrders()  Kite + Upstox
     - reconcile(engine, broker)  engine real positions vs broker net book
     - summarizeLedger(entries)   real-order audit statistics

   Design rules (non-negotiable):
     - Cash / spot ONLY. No leverage, no derivatives, no shorting spot crypto.
     - Exit / protective orders are NEVER blocked by entry gates.
     - Real entries need: consent + enabled + permission + no emergency +
       no Auto-Safe + market session + limits. Every check returns a plain
       reason string so the decision journal can record exactly why.
     - This module never places orders and has NO withdrawal capability.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.RealBridgeCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var VERSION = '1.0';
  var HARD = {
    stockCutoffMin: 15 * 60 + 8,      /* 15:08 IST */
    cryptoNoNewMin: 23 * 60,          /* 23:00 IST */
    cryptoCloseMin: 23 * 60 + 30,     /* 23:30 IST */
    maxDailyLossPct: 2,
    autoBookPct: 7
  };
  var ALLOWED_PRODUCTS = ['MIS', 'CNC', 'D'];

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d == null ? 0 : d); }
  function round(v, d) { var f = Math.pow(10, d == null ? 2 : d); return Math.round(num(v, 0) * f) / f; }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function up(s) { return String(s == null ? '' : s).trim().toUpperCase(); }

  function normExchange(exchange, broker) {
    var ex = up(exchange);
    if (ex === 'NSE_FO') return 'NFO';
    if (ex === 'BSE_FO') return 'BFO';
    if (/^NSE_EQ$/.test(ex)) return 'NSE';
    if (/^BSE_EQ$/.test(ex)) return 'BSE';
    if (/^NSE_FO/.test(ex)) return 'NFO';
    if (/^BSE_FO/.test(ex)) return 'BFO';
    if (!ex && broker === 'upstox') return 'NSE';
    return ex || (broker === 'kite' || broker === 'upstox' ? 'NSE' : '');
  }

  /* ---------------- 1. Go-live readiness preflight ---------------- */
  function preflight(market, input) {
    var i = input || {};
    var mkt = String(market || '').toLowerCase() === 'crypto' ? 'crypto' : 'stocks';
    var cfg = i.cfg || {};
    var consent = i.consent || {};
    var conn = i.connections || {};
    var checks = [];
    function chk(id, label, ok, critical, detail) {
      checks.push({ id: id, label: label, ok: !!ok, critical: critical !== false, detail: String(detail || '') });
    }
    var minute = i.minute == null ? -1 : num(i.minute, -1);
    var at = num(i.at, 0);

    /* shared hard gates */
    chk('emergency', 'Emergency stop is OFF', !i.emergencyStop, true,
      i.emergencyStop ? 'Emergency stop is active — clear it in the Autonomous Engine panel first.' : 'No emergency stop active.');
    chk('autosafe', 'Auto-Safe Mode is OFF', !i.autoSafe, true,
      i.autoSafe ? 'Auto-Safe incident isolation is active — sensitive trading paused. Open 🛡 Security in Settings and use "Verify & Resume trading". AI Defense stays ON.' : 'Security layer clear.');
    chk('consent', 'Owner consent granted for real orders', !!consent.granted, true,
      consent.granted ? 'Consent granted — real orders allowed inside your limits (no withdrawals).' : 'Grant consent in the Autonomous Engine panel (one-time owner confirmation).');
    chk('enabled', 'Auto Trading switch is ON', !!cfg.enabled, true,
      cfg.enabled ? 'Auto Trading enable switch is ON.' : 'Turn ON Auto Trading after consent (or press Enable Auto Trading).');
    chk('permission', (mkt === 'crypto' ? 'Crypto spot' : 'Stocks') + ' permission is ON', !!(cfg.markets && cfg.markets[mkt]), true,
      (cfg.markets && cfg.markets[mkt]) ? 'Market permission is enabled.' : 'Enable the ' + mkt + ' permission toggle.');
    var cap = num(cfg.maxCapital, 0);
    chk('capital', 'Capital limit configured', cap > 0, true,
      cap > 0 ? 'Max capital ₹' + round(cap, 0) + ' — orders above this are blocked.' : 'Set Max Capital above 0 (this is the hard exposure ceiling).');
    var dLoss = num(cfg.dailyLossPct, HARD.maxDailyLossPct);
    var aBook = num(cfg.autoBookPct, HARD.autoBookPct);
    var envOk = dLoss > 0 && dLoss <= HARD.maxDailyLossPct + 1e-9 && aBook > 0 && aBook <= HARD.autoBookPct + 1e-9;
    chk('limits', 'Hard safety envelope intact', envOk, true,
      envOk ? 'Daily loss cap ' + dLoss + '% (max 2%) · auto-book ' + aBook + '% (max 7%) · no leverage / derivatives.'
        : 'Risk settings exceed the hard envelope (daily loss ≤ 2%, auto-book ≤ 7%) — reset them.');

    if (mkt === 'stocks') {
      var st = conn.stocks || {};
      chk('broker', 'Stock broker connected (Zerodha Kite / Upstox)', !!st.connected, true,
        st.connected ? (st.brokerLabel || 'Broker') + ' connected — orders route only to your own broker account.'
          : 'Connect Kite or Upstox: save API key/secret (AES-256-GCM encrypted) then log in on the broker OAuth page.');
      var expAt = num(st.tokenExpiresAt, 0);
      var tokenOk = !(expAt > 0 && at > 0 && expAt <= at);
      chk('token', 'Broker session valid today', tokenOk, true,
        tokenOk ? 'Broker token valid. Kite/Upstox tokens expire every morning — re-login daily.' : 'Broker token expired — press Manage / re-login to get today\'s token.');
      var mo = i.marketOpen != null ? !!i.marketOpen : !!st.marketOpen;
      chk('session', 'NSE/BSE market session open', mo, false,
        mo ? 'Market session is open.' : 'Market closed — no stock orders until 09:15 IST (Mon–Fri, holidays excluded).');
      var cutOk = minute >= 0 && minute < HARD.stockCutoffMin;
      chk('cutoff', 'Before 15:08 IST stock entry cutoff', cutOk, false,
        cutOk ? 'Inside the entry window.' : '15:08 IST cutoff passed — no new stock entries today; exits still run.');
      var fk = !!i.fundsKnown;
      var fOk = !fk || num(i.fundsCash, 0) > 0;
      chk('funds', 'Broker funds available', fOk, fk,
        fk ? (fOk ? 'Broker cash available.' : 'Broker cash is ₹0 — add funds to your broker account.')
          : 'Checked live at order time (the engine refuses to send an unfunded order).');
    } else {
      var cx = conn.crypto || {};
      chk('exchange', 'Crypto exchange connected', !!cx.connected, true,
        cx.connected ? (cx.exchangeLabel || 'Exchange') + ' API key verified.' : 'Paste a read+trade API key (withdrawals DISABLED) in the accounts hub.');
      chk('autoreal', 'Crypto real auto-trading is ON', !!cx.autoReal, true,
        cx.autoReal ? 'Real spot auto-trading is enabled for this exchange.' : 'Set the exchange auto-trading toggle to REAL (paper until then).');
      var cCut = minute >= 0 && minute < HARD.cryptoNoNewMin;
      chk('cutoff', 'Before 23:00 IST crypto no-new-entry cutoff', cCut, false,
        cCut ? 'Crypto entries allowed (24×7).' : '23:00 IST cutoff — nothing new before the 23:30 IST auto-close.');
      var cClose = minute >= 0 && minute < HARD.cryptoCloseMin;
      chk('close', 'Before 23:30 IST crypto auto-close', cClose, false,
        cClose ? 'Auto-close window is ahead.' : '23:30 IST auto-close window — open spot positions are exited, no new entries.');
    }
    chk('withdraw', 'No withdrawal permission exists', true, false,
      'This app never calls any withdrawal / bank / KYC endpoint. API keys are trade-only.');

    var blockers = [], waiting = [];
    for (var k = 0; k < checks.length; k++) {
      var c = checks[k];
      if (c.ok) continue;
      if (c.critical) blockers.push(c);
      else waiting.push(c);
    }
    var ready = blockers.length === 0;
    var liveNow = ready && waiting.length === 0;
    var connected = mkt === 'stocks' ? !!(conn.stocks && conn.stocks.connected) : !!(conn.crypto && conn.crypto.connected);
    var mode = liveNow ? 'live' : (ready ? 'armed' : (connected ? 'blocked' : 'paper'));
    var nextStep = '';
    if (blockers.length) nextStep = blockers[0].detail || ('Complete: ' + blockers[0].label);
    else if (waiting.length) nextStep = waiting[0].detail || ('Waiting: ' + waiting[0].label);
    else nextStep = 'All checks passed — real ' + (mkt === 'crypto' ? 'spot ' : '') + 'orders may be placed inside your limits.';
    return {
      market: mkt, ready: ready, liveNow: liveNow, mode: mode,
      checks: checks,
      blockers: blockers.map(function (x) { return x.label + ' — ' + x.detail; }),
      waiting: waiting.map(function (x) { return x.label + ' — ' + x.detail; }),
      nextStep: nextStep,
      passed: checks.length - blockers.length - waiting.length,
      total: checks.length
    };
  }

  function preflightAll(input) {
    var stocks = preflight('stocks', input);
    var crypto = preflight('crypto', input);
    function headline(r) {
      return r.mode === 'live' ? 'LIVE — armed and inside window'
        : r.mode === 'armed' ? 'ARMED — waiting for market window'
          : r.mode === 'blocked' ? 'BLOCKED — finish the checklist'
            : 'PAPER MODE — no account connected';
    }
    return {
      ok: true, version: VERSION,
      stocks: stocks, crypto: crypto,
      summary: { stocksMode: stocks.mode, cryptoMode: crypto.mode, headlineStocks: headline(stocks), headlineCrypto: headline(crypto), anyLive: stocks.liveNow || crypto.liveNow }
    };
  }

  /* ---------------- 2. Final order guard (right before a real entry) ---------------- */
  function orderGuard(input) {
    var i = input || {};
    var o = i.order || {};
    var cfg = i.cfg || {};
    var blockers = [];
    var market = String(i.market || '').toLowerCase();
    var exit = i.exit === true;
    var qty = num(o.qty, 0);
    if (!(qty > 0)) blockers.push('Order quantity must be greater than 0.');
    if (exit) {
      /* Protective exits must never be blocked by entry gates. */
      return { allow: blockers.length === 0, exit: true, reasons: blockers.slice(), blockers: blockers.slice() };
    }
    if (market !== 'stocks' && market !== 'crypto') blockers.push('Only cash/spot markets (stocks, crypto) are executable — derivatives and leverage are blocked by policy.');
    if (!cfg.enabled) blockers.push('Auto Trading is OFF.');
    if (!(cfg.markets && cfg.markets[market])) blockers.push(market + ' permission is OFF.');
    if (i.emergencyStop) blockers.push('Emergency stop is active.');
    if (i.autoSafe) blockers.push('Auto-Safe Mode is active — sensitive trading paused.');
    if (!(i.consent && i.consent.granted)) blockers.push('Owner consent for real orders has not been granted.');
    var minute = i.minute == null ? -1 : num(i.minute, -1);
    if (minute < 0) blockers.push('Session clock unavailable — refusing to trade blind.');
    else if (market === 'stocks') {
      if (i.marketOpen === false) blockers.push('Stock market is closed.');
      if (minute >= HARD.stockCutoffMin) blockers.push('15:08 IST stock entry cutoff has passed.');
    } else if (market === 'crypto') {
      if (minute >= HARD.cryptoNoNewMin) blockers.push('23:00 IST crypto no-new-entry cutoff.');
      if (up(o.side) === 'SELL') blockers.push('Spot crypto cannot short — a real SELL is only allowed as an exit.');
    }
    var product = up(o.product) || 'MIS';
    if (market === 'stocks' && ALLOWED_PRODUCTS.indexOf(product) < 0) {
      blockers.push('Product "' + product + '" is not allowed — only cash / intraday (MIS, CNC); no leverage or derivatives.');
    }
    var cap = Math.max(0, num(cfg.maxCapital, 0));
    if (cap <= 0) blockers.push('Max capital allocation is 0 — real orders are disabled.');
    var notional = num(o.notionalInr, 0);
    if (cap > 0 && notional > cap + 0.01) blockers.push('Order value ₹' + round(notional, 2) + ' exceeds configured max capital ₹' + round(cap, 2) + '.');
    var mol = num(i.maxOrderValue, 0);
    if (mol > 0 && notional > mol + 0.01) blockers.push('Order value ₹' + round(notional, 2) + ' exceeds the broker safety cap ₹' + round(mol, 2) + '.');
    return { allow: blockers.length === 0, exit: false, reasons: blockers.slice(), blockers: blockers.slice() };
  }

  /* ---------------- 3. Broker payload normalisation ---------------- */
  function normalizeBrokerPositions(raw, broker) {
    var list = Array.isArray(raw) ? raw : [];
    var out = [];
    var b = String(broker || '').toLowerCase();
    for (var k = 0; k < list.length; k++) {
      var r = list[k];
      if (!r || typeof r !== 'object') continue;
      var sym = up(r.tradingsymbol || r.trading_symbol || r.tradingSymbol || r.symbol);
      var qty = num(r.quantity, num(r.net_quantity, num(r.netQty, 0)));
      if (!sym || qty === 0) continue;
      out.push({
        symbol: sym,
        exchange: normExchange(r.exchange || r.exchange_segment || r.exchangeSegment, b),
        qty: qty,
        side: qty > 0 ? 'LONG' : 'SHORT',
        avgPrice: num(r.average_price, num(r.avg_price, num(r.buy_price, 0))),
        product: up(r.product || r.product_type),
        broker: b
      });
    }
    return out;
  }

  function normOrderStatus(s) {
    var st = up(s);
    if (!st) return 'UNKNOWN';
    if (st === 'COMPLETE' || st === 'FILLED') return 'COMPLETE';
    if (st === 'REJECTED') return 'REJECTED';
    if (st === 'CANCELLED' || st === 'CANCELED') return 'CANCELLED';
    if (st === 'OPEN' || st === 'PENDING' || st === 'TRIGGER PENDING' || st === 'TRIGGER_PENDING' || st === 'VALIDATION PENDING') return 'OPEN';
    return st;
  }

  function normalizeBrokerOrders(raw, broker) {
    var list = Array.isArray(raw) ? raw : [];
    var out = [];
    var b = String(broker || '').toLowerCase();
    for (var k = 0; k < list.length; k++) {
      var r = list[k];
      if (!r || typeof r !== 'object') continue;
      var id = String(r.order_id || r.orderId || r.exchange_order_id || '');
      var sym = up(r.tradingsymbol || r.trading_symbol || r.tradingSymbol || r.symbol);
      if (!id && !sym) continue;
      out.push({
        orderId: id,
        symbol: sym,
        exchange: normExchange(r.exchange || r.exchange_segment, b),
        side: up(r.transaction_type || r.transactionType || r.side) === 'SELL' ? 'SELL' : 'BUY',
        orderType: up(r.order_type || r.orderType),
        product: up(r.product || r.product_type || r.productType),
        qty: num(r.quantity, 0),
        filledQty: num(r.filled_quantity, num(r.filledQty, 0)),
        avgPrice: num(r.average_price, num(r.avgPrice, 0)),
        status: normOrderStatus(r.status),
        statusMessage: String(r.status_message || r.statusMessage || '').slice(0, 120),
        at: String(r.order_timestamp || r.exchange_timestamp || r.orderTimestamp || r.at || ''),
        broker: b
      });
    }
    return out;
  }

  /* ---------------- 4. Engine vs broker reconciliation ---------------- */
  function reconcile(enginePositions, brokerPositions) {
    var eng = Array.isArray(enginePositions) ? enginePositions : [];
    var brk = Array.isArray(brokerPositions) ? brokerPositions : [];
    var byKey = {}, bySym = {};
    var bList = [];
    for (var b = 0; b < brk.length; b++) {
      var p = brk[b];
      if (!p || typeof p !== 'object') continue;
      var sym = up(p.symbol || p.tradingsymbol || p.trading_symbol);
      var qty = num(p.qty != null ? p.qty : p.quantity, 0);
      if (!sym || qty === 0) continue;
      var ex = normExchange(p.exchange, p.broker);
      var item = {
        symbol: sym, exchange: ex, qty: qty, side: qty > 0 ? 'LONG' : 'SHORT',
        avgPrice: num(p.avgPrice != null ? p.avgPrice : p.average_price, 0),
        product: up(p.product || p.product_type), broker: p.broker || ''
      };
      bList.push(item);
      var key = sym + '|' + ex;
      if (!byKey[key]) byKey[key] = item;
      if (!bySym[sym]) bySym[sym] = item;
    }
    var matched = [], mismatch = [], engineOnly = [], brokerOnly = [];
    var usedBroker = [];
    for (var e = 0; e < eng.length; e++) {
      var ep = eng[e];
      if (!ep || typeof ep !== 'object') continue;
      var esym = up(ep.symbol);
      var eex = normExchange(ep.exchange, '');
      var eqty = Math.abs(num(ep.qty, 0));
      var eside = up(ep.side) === 'SHORT' ? 'SHORT' : 'LONG';
      var esigned = eside === 'SHORT' ? -eqty : eqty;
      var bp = byKey[esym + '|' + eex] || bySym[esym];
      if (!bp) {
        engineOnly.push({
          symbol: esym, exchange: eex, side: eside, qty: eqty,
          entry: num(ep.entry, 0), stop: num(ep.stop, 0), target: num(ep.target, 0),
          orderId: ep.orderId || '', slOrderId: ep.slOrderId || '',
          note: 'Engine tracks a real position here but the broker net book is flat — a broker stop or manual square-off probably closed it. The next engine tick detects this and books the trade closed (no blind order).'
        });
        continue;
      }
      usedBroker.push(bp);
      var sameSign = (bp.qty > 0 ? 'LONG' : 'SHORT') === eside;
      var sameQty = Math.abs(Math.abs(bp.qty) - eqty) <= 1e-6;
      if (sameSign && sameQty) {
        matched.push({
          symbol: esym, exchange: bp.exchange, side: eside, qty: eqty,
          brokerQty: bp.qty, entry: num(ep.entry, 0), avgPrice: bp.avgPrice, product: bp.product
        });
      } else {
        mismatch.push({
          symbol: esym, exchange: bp.exchange, side: eside, qty: eqty, brokerQty: bp.qty, brokerSide: bp.qty > 0 ? 'LONG' : 'SHORT',
          note: !sameSign ? ('Side differs — engine ' + eside + ' vs broker ' + (bp.qty > 0 ? 'LONG' : 'SHORT') + '. Check manually before acting.')
            : ('Quantity differs — engine ' + eqty + ' vs broker ' + Math.abs(bp.qty) + '. Partial fill / manual trade detected; exits size from the live broker net position.')
        });
      }
    }
    for (var x = 0; x < bList.length; x++) {
      if (usedBroker.indexOf(bList[x]) >= 0) continue;
      brokerOnly.push({
        symbol: bList[x].symbol, exchange: bList[x].exchange, side: bList[x].side, qty: bList[x].qty,
        avgPrice: bList[x].avgPrice, product: bList[x].product,
        note: 'Not opened by this engine — left untouched (no auto exit, no auto adoption).'
      });
    }
    return {
      matched: matched, mismatch: mismatch, engineOnly: engineOnly, brokerOnly: brokerOnly,
      counts: { engine: eng.length, broker: bList.length, matched: matched.length, mismatch: mismatch.length, engineOnly: engineOnly.length, brokerOnly: brokerOnly.length },
      ok: mismatch.length === 0 && engineOnly.length === 0,
      note: !eng.length && !bList.length ? 'No real stock positions and broker book is flat.'
        : (mismatch.length || engineOnly.length) ? 'Discrepancies found — review the rows below before trusting the engine book.'
          : brokerOnly.length ? 'Engine positions match the broker. Broker-only positions are left untouched.'
            : 'Engine book and broker net book match.'
    };
  }

  /* ---------------- 5. Real-order ledger statistics ---------------- */
  function summarizeLedger(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var st = {
      total: 0, filled: 0, placed: 0, failed: 0, rejected: 0,
      byVenue: { stocks: 0, crypto: 0, other: 0 },
      byAction: { BUY: 0, SELL: 0, SL: 0, EXIT: 0, OTHER: 0 },
      notionalInr: 0, pnlBookedInr: 0, lastAt: 0
    };
    for (var k = 0; k < list.length; k++) {
      var e = list[k];
      if (!e || typeof e !== 'object') continue;
      st.total++;
      var venue = String(e.venue || '').toLowerCase();
      if (venue === 'stocks' || venue === 'crypto') st.byVenue[venue]++; else st.byVenue.other++;
      var act = up(e.action);
      if (act === 'BUY') st.byAction.BUY++;
      else if (act === 'SELL') st.byAction.SELL++;
      else if (act === 'SL' || act === 'SL-M' || act === 'STOP') st.byAction.SL++;
      else if (act === 'EXIT' || act === 'EXIT-CHECK' || act === 'SQUARE-OFF') st.byAction.EXIT++;
      else st.byAction.OTHER++;
      var status = up(e.status);
      if (/COMPLETE|FILLED/.test(status)) {
        st.filled++;
        var notional = num(e.price, 0) * Math.abs(num(e.qty, 0));
        if (notional > 0 && e.venue !== 'crypto') st.notionalInr += notional;
        if (e.venue === 'crypto' && e.quote === 'INR') st.notionalInr += notional;
      } else if (status === 'PLACED') st.placed++;
      else if (/REJECT|CANCEL/.test(status)) st.rejected++;
      else if (/FAIL|NOT_FILLED|NO_REPLY|ERROR|NOTFILLED/.test(status)) st.failed++;
      st.pnlBookedInr += num(e.pnlInr, 0);
      var at = num(e.at, 0);
      if (at > st.lastAt) st.lastAt = at;
    }
    st.notionalInr = round(st.notionalInr, 2);
    st.pnlBookedInr = round(st.pnlBookedInr, 2);
    return st;
  }

  return {
    VERSION: VERSION, HARD: HARD, ALLOWED_PRODUCTS: ALLOWED_PRODUCTS.slice(),
    preflight: preflight, preflightAll: preflightAll, orderGuard: orderGuard,
    normalizeBrokerPositions: normalizeBrokerPositions, normalizeBrokerOrders: normalizeBrokerOrders,
    reconcile: reconcile, summarizeLedger: summarizeLedger
  };
});
