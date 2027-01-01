/* ====================================================================
   STOCK RADAR — GLOBAL MARKETS PAPER SLEEVE (v1.0)
   Forex · Commodities · Indices — research-only autonomous simulator.

   These markets have NO real broker/order bridge in this app, so this is
   a PAPER engine: real Yahoo daily prices, the same capital-first risk
   math, simulated fills only. It never sends a real order.

   Pure UMD core (no fs/network): the server feeds normalized candles and
   persists the returned state. Currency P&L is normalized to USD with an
   approximate static factor (research accuracy, not accounting).
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.GlobalPaper = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';

  /* usdFactor = value of 1 quote-currency unit in USD (approx, static). */
  var UNIVERSE = [
    { id: 'EURUSD', yahoo: 'EURUSD=X', market: 'forex', label: 'Euro / US Dollar', qccy: 'USD', usdFactor: 1, decimals: 5 },
    { id: 'GBPUSD', yahoo: 'GBPUSD=X', market: 'forex', label: 'Pound / US Dollar', qccy: 'USD', usdFactor: 1.27, decimals: 5 },
    { id: 'USDJPY', yahoo: 'USDJPY=X', market: 'forex', label: 'US Dollar / Japanese Yen', qccy: 'JPY', usdFactor: 1 / 155, decimals: 3 },
    { id: 'USDINR', yahoo: 'USDINR=X', market: 'forex', label: 'US Dollar / Indian Rupee', qccy: 'INR', usdFactor: 1 / 88, decimals: 3 },
    { id: 'GOLD', yahoo: 'GC=F', market: 'commodities', label: 'Gold Futures (oz)', qccy: 'USD', usdFactor: 1, decimals: 2 },
    { id: 'SILVER', yahoo: 'SI=F', market: 'commodities', label: 'Silver Futures (oz)', qccy: 'USD', usdFactor: 1, decimals: 3 },
    { id: 'WTI', yahoo: 'CL=F', market: 'commodities', label: 'WTI Crude Oil', qccy: 'USD', usdFactor: 1, decimals: 2 },
    { id: 'SP500', yahoo: '^GSPC', market: 'indices', label: 'S&P 500', qccy: 'USD', usdFactor: 1, decimals: 2 },
    { id: 'NIFTY50', yahoo: '^NSEI', market: 'indices', label: 'Nifty 50', qccy: 'INR', usdFactor: 1 / 88, decimals: 2 },
    { id: 'FTSE100', yahoo: '^FTSE', market: 'indices', label: 'FTSE 100', qccy: 'GBP', usdFactor: 1.27, decimals: 2 },
    { id: 'NIKKEI225', yahoo: '^N225', market: 'indices', label: 'Nikkei 225', qccy: 'JPY', usdFactor: 1 / 155, decimals: 2 }
  ];
  var BY_ID = {}; UNIVERSE.forEach(function (u) { BY_ID[u.id] = u; });

  var DEFAULTS = {
    startEquityUsd: 100000,
    riskPct: 0.5,          // % of equity risked per trade
    maxConcurrent: 4,
    maxNewPerDay: 3,
    dailyLossPct: 3,       // paper sleeve halt for the day
    atrStopMult: 1.8,
    targetAtrMult: 3.0,    // ~1.67R
    minRR: 1.4,
    maxHoldBars: 15,
    minBars: 45,
    costPct: 0.0004        // 0.04% per side paper cost
  };

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function rnd(v, d) { var p = Math.pow(10, d == null ? 2 : d); return Math.round(num(v) * p) / p; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function ema(values, period) {
    var out = new Array(values.length).fill(null);
    if (!values.length) return out;
    var k = 2 / (period + 1), e = values[0];
    for (var i = 0; i < values.length; i++) { e = i === 0 ? values[0] : values[i] * k + e * (1 - k); out[i] = e; }
    return out;
  }
  function atr(bars, period) {
    period = period || 14;
    var n = bars.length, tr = new Array(n).fill(0), a = null;
    for (var i = 0; i < n; i++) {
      if (i === 0) tr[i] = bars[i].h - bars[i].l;
      else tr[i] = Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c));
    }
    if (n <= period) return null;
    var s = 0; for (var j = 1; j <= period; j++) s += tr[j];
    a = s / period;
    for (var k = period + 1; k < n; k++) a = (a * (period - 1) + tr[k]) / period;
    return a;
  }
  function rsi(closes, period) {
    period = period || 14;
    if (closes.length <= period) return 50;
    var g = 0, l = 0;
    for (var i = 1; i <= period; i++) { var d = closes[i] - closes[i - 1]; if (d >= 0) g += d; else l -= d; }
    var ag = g / period, al = l / period;
    for (var j = period + 1; j < closes.length; j++) {
      var dd = closes[j] - closes[j - 1], gg = dd > 0 ? dd : 0, ll = dd < 0 ? -dd : 0;
      ag = (ag * (period - 1) + gg) / period; al = (al * (period - 1) + ll) / period;
    }
    return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }

  /* Signal from CLOSED bars only (caller excludes the forming bar). */
  function signal(bars, cfg) {
    cfg = cfg || DEFAULTS;
    var n = bars.length;
    if (n < cfg.minBars) return { side: 'NONE', score: 0, reason: 'not enough bars' };
    var closes = bars.map(function (b) { return b.c; });
    var e20 = ema(closes, 20), e50 = ema(closes, 50);
    var a = atr(bars, 14);
    if (!(a > 0)) return { side: 'NONE', score: 0, reason: 'ATR unavailable' };
    var i = n - 1, c = closes[i];
    var r = rsi(closes, 14);
    var hi20 = Math.max.apply(null, bars.slice(-21, -1).map(function (b) { return b.h; }));
    var lo20 = Math.min.apply(null, bars.slice(-21, -1).map(function (b) { return b.l; }));
    /* Trend-quality gate: EMAs must be separated by a meaningful fraction of
       ATR AND the fast EMA must slope in the trade direction — this filters
       tangled EMA whipsaws in a sideways range (anti-overtrading). */
    var trendStrength = Math.abs(e20[i] - e50[i]) / (a || 1e-9);
    var separationPct = c > 0 ? Math.abs(e20[i] - e50[i]) / c : 0;
    var slopeUp = e20[i] > (e20[Math.max(0, i - 3)] || e20[i]);
    var slopeDn = e20[i] < (e20[Math.max(0, i - 3)] || e20[i]);
    var trending = trendStrength >= 0.55 && separationPct >= 0.0008;
    var upTrend = e20[i] > e50[i] && c > e20[i] && trending && slopeUp;
    var dnTrend = e20[i] < e50[i] && c < e20[i] && trending && slopeDn;
    var breakoutUp = c >= hi20;
    var breakoutDn = c <= lo20;
    var pullUp = c <= e20[i] * 1.004 && c >= e20[i] * 0.985 && r >= 40 && r <= 66;
    var pullDn = c >= e20[i] * 0.996 && c <= e20[i] * 1.015 && r <= 60 && r >= 34;
    var side = 'NONE', score = 0, why = '';
    if (upTrend && (breakoutUp || pullUp)) {
      side = 'LONG';
      score = clamp(55 + (breakoutUp ? 14 : 0) + (r > 45 && r < 62 ? 10 : 4) + (e20[i] > e50[i] ? 8 : 0) + 8, 0, 92);
      why = breakoutUp ? '20-bar breakout in EMA uptrend' : 'pullback to EMA20 in uptrend';
    } else if (dnTrend && (breakoutDn || pullDn)) {
      side = 'SHORT';
      score = clamp(55 + (breakoutDn ? 14 : 0) + (r < 55 && r > 38 ? 10 : 4) + (e20[i] < e50[i] ? 8 : 0) + 8, 0, 92);
      why = breakoutDn ? '20-bar breakdown in EMA downtrend' : 'rally to EMA20 in downtrend';
    }
    if (side === 'NONE') return { side: 'NONE', score: 0, atr: a, reason: 'no aligned trend/entry' };
    var stopDist = cfg.atrStopMult * a;
    var stop = side === 'LONG' ? c - stopDist : c + stopDist;
    var target = side === 'LONG' ? c + cfg.targetAtrMult * a : c - cfg.targetAtrMult * a;
    var rr = Math.abs(target - c) / stopDist;
    if (rr < cfg.minRR) return { side: 'NONE', score: 0, atr: a, reason: 'R:R below minimum' };
    return { side: side, score: Math.round(score), atr: rnd(a, 6), refClose: c, stop: rnd(stop, 6), target: rnd(target, 6), rr: rnd(rr, 2), reason: why };
  }

  function createState(cfg) {
    var c = Object.assign({}, DEFAULTS, cfg || {});
    return {
      version: VERSION,
      enabled: false,
      createdAt: Date.now(), updatedAt: Date.now(),
      startEquityUsd: c.startEquityUsd, equityUsd: c.startEquityUsd,
      dayKey: '', dayStartEquity: c.startEquityUsd, tradesToday: 0, halted: false,
      positions: {}, closed: [], events: [], equityCurve: [{ t: Date.now(), equity: c.startEquityUsd }],
      cursor: {}, cfg: c
    };
  }

  function dayKeyOf(t) { return new Date(t).toISOString().slice(0, 10); }

  function addEvent(st, type, id, msg, extra) {
    st.events.unshift(Object.assign({ t: Date.now(), type: type, id: id || '', msg: msg }, extra || {}));
    if (st.events.length > 80) st.events.length = 80;
  }

  /* feed: { [id]: { candles:[{time,o,h,l,c,volume}] } }
     Processes ONE new daily bar per instrument (idempotent via cursor). */
  function step(st, feed, opts) {
    opts = opts || {};
    var cfg = Object.assign({}, DEFAULTS, st.cfg || {}, opts.cfg || {});
    st.cfg = cfg;
    var now = opts.now || Date.now();
    var dk = dayKeyOf(now);
    if (st.dayKey !== dk) { st.dayKey = dk; st.dayStartEquity = st.equityUsd; st.tradesToday = 0; st.halted = false; }
    var allowEntries = opts.allowEntries !== false && st.enabled && !st.halted;

    UNIVERSE.forEach(function (meta) {
      var f = feed[meta.id];
      if (!f || !Array.isArray(f.candles) || f.candles.length < cfg.minBars + 1) return;
      var bars = f.candles.map(function (b) {
        return { time: b.time || b.t, o: num(b.open != null ? b.open : b.o, 0), h: num(b.high != null ? b.high : b.h, 0), l: num(b.low != null ? b.low : b.l, 0), c: num(b.close != null ? b.close : b.c, 0) };
      }).filter(function (b) { return b.o > 0 && b.c > 0; });
      if (bars.length < cfg.minBars + 1) return;
      var entryBar = bars[bars.length - 1];
      var closedBars = bars.slice(0, -1);
      var barKey = String(entryBar.time || bars.length - 1);
      if (st.cursor[meta.id] === barKey) return;   // already processed this bar
      st.cursor[meta.id] = barKey;

      var pos = st.positions[meta.id];

      /* 1) manage an existing position against the new bar */
      if (pos && String(pos.entryBarTime) !== barKey) {
        var exit = null, reason = 'time';
        var held = (pos.barsHeld || 0) + 1; pos.barsHeld = held;
        if (pos.side === 'LONG') {
          if (entryBar.l <= pos.stop) { exit = pos.stop; reason = 'stop'; }
          else if (entryBar.h >= pos.target) { exit = pos.target; reason = 'target'; }
          else if (held >= cfg.maxHoldBars) { exit = entryBar.c; reason = 'time'; }
        } else {
          if (entryBar.h >= pos.stop) { exit = pos.stop; reason = 'stop'; }
          else if (entryBar.l <= pos.target) { exit = pos.target; reason = 'target'; }
          else if (held >= cfg.maxHoldBars) { exit = entryBar.c; reason = 'time'; }
        }
        if (exit != null) closePosition(st, meta, pos, exit, reason, entryBar.time);
      }

      /* 2) open a new position on this bar's open from the closed-bar signal */
      pos = st.positions[meta.id];
      var liveOpen = Object.keys(st.positions).length;
      if (!pos && allowEntries && liveOpen < cfg.maxConcurrent && st.tradesToday < cfg.maxNewPerDay) {
        var sig = signal(closedBars, cfg);
        if (sig.side !== 'NONE' && sig.score >= 60) {
          var fill = entryBar.o > 0 ? entryBar.o : sig.refClose;
          var riskDist = Math.abs(fill - sig.stop);
          if (riskDist > 0) {
            var riskUsd = st.equityUsd * cfg.riskPct / 100;
            var riskMult = 1, reviewed = false, reviewRejected = false;
            /* optional Portfolio Brain hook: can block or trim risk (never increase it) */
            if (typeof opts.portfolioReview === 'function') {
              var rev = null;
              try {
                rev = opts.portfolioReview({
                  id: meta.id, market: meta.market, symbol: meta.yahoo, side: sig.side,
                  riskUsd: riskUsd, price: fill, stop: sig.stop, target: sig.target, score: sig.score
                }, st);
              } catch (e) { rev = null; }
              if (rev && rev.allow === false) {
                reviewRejected = true;
                addEvent(st, 'SKIP', meta.id, sig.side + ' ' + meta.label + ' skipped by Portfolio Brain · ' + String((rev.reasons && rev.reasons[0]) || 'risk budget'));
              } else if (rev && isFinite(Number(rev.riskMultiplier))) {
                riskMult = Math.max(0.1, Math.min(1, Number(rev.riskMultiplier)));
                reviewed = true;
              }
            }
            if (!reviewRejected) {
              var riskUsdFinal = riskUsd * riskMult;
              var riskQuote = riskUsdFinal / meta.usdFactor;
              var qty = riskQuote / riskDist;
              var costQuote = qty * fill * cfg.costPct;
              var p = {
                id: meta.id, market: meta.market, symbol: meta.yahoo, label: meta.label,
                side: sig.side, qty: rnd(qty, 6), entry: rnd(fill, meta.decimals),
                stop: sig.stop, target: sig.target, riskDist: rnd(riskDist, 6),
                score: sig.score, reason: sig.reason, openedAt: now, entryBarTime: barKey,
                barsHeld: 0, costQuote: rnd(costQuote, 4), last: rnd(fill, meta.decimals),
                riskMult: reviewed ? rnd(riskMult, 2) : 1
              };
              st.positions[meta.id] = p;
              st.tradesToday++;
              addEvent(st, 'OPEN', meta.id, sig.side + ' ' + meta.label + ' @ ' + p.entry + ' · ' + sig.reason + (riskMult < 1 ? ' · risk ×' + p.riskMult : ''), { side: sig.side, score: sig.score, riskMult: p.riskMult });
            }
          }
        }
      }

      /* mark latest price for open positions */
      if (st.positions[meta.id]) st.positions[meta.id].last = rnd(entryBar.c, meta.decimals);
    });

    /* daily loss halt */
    var ddPct = st.dayStartEquity > 0 ? (st.equityUsd - st.dayStartEquity) / st.dayStartEquity * 100 : 0;
    if (ddPct <= -cfg.dailyLossPct) { st.halted = true; addEvent(st, 'HALT', '', 'Daily paper loss cap reached (' + rnd(ddPct, 2) + '%) — new entries paused until next day'); }
    st.updatedAt = now;
    return st;
  }

  function closePosition(st, meta, pos, exitPrice, reason, barTime) {
    var diff = pos.side === 'LONG' ? exitPrice - pos.entry : pos.entry - exitPrice;
    var rawPnlQuote = pos.qty * diff - (pos.costQuote || 0) * 2;
    var pnlUsd = rnd(rawPnlQuote * meta.usdFactor, 2);
    var riskQuote = pos.qty * pos.riskDist;
    var rMultiple = riskQuote > 0 ? rnd(rawPnlQuote / riskQuote, 2) : 0;
    st.equityUsd = rnd(st.equityUsd + pnlUsd, 2);
    st.equityCurve.push({ t: Date.now(), equity: st.equityUsd });
    if (st.equityCurve.length > 400) st.equityCurve.splice(0, st.equityCurve.length - 400);
    var trade = {
      id: meta.id, market: meta.market, symbol: meta.yahoo, label: meta.label, side: pos.side,
      qty: pos.qty, entry: pos.entry, exit: rnd(exitPrice, meta.decimals), stop: pos.stop, target: pos.target,
      r: rMultiple, pnlUsd: pnlUsd, reason: reason, score: pos.score,
      openedAt: pos.openedAt, closedAt: Date.now(), barsHeld: pos.barsHeld
    };
    st.closed.unshift(trade);
    if (st.closed.length > 200) st.closed.length = 200;
    delete st.positions[meta.id];
    addEvent(st, 'CLOSE', meta.id, pos.side + ' ' + meta.label + ' · ' + reason + ' · ' + (rMultiple >= 0 ? '+' : '') + rMultiple + 'R / $' + pnlUsd, { r: rMultiple, pnlUsd: pnlUsd });
  }

  function metrics(st) {
    var trades = st.closed || [];
    var wins = trades.filter(function (t) { return t.r > 0; });
    var losses = trades.filter(function (t) { return t.r <= 0; });
    var grossWin = wins.reduce(function (s, t) { return s + Math.max(0, t.pnlUsd); }, 0);
    var grossLoss = Math.abs(losses.reduce(function (s, t) { return s + Math.min(0, t.pnlUsd); }, 0));
    var sumR = trades.reduce(function (s, t) { return s + t.r; }, 0);
    var peak = st.startEquityUsd, maxDD = 0;
    (st.equityCurve || []).forEach(function (p) { peak = Math.max(peak, p.equity); maxDD = Math.max(maxDD, peak - p.equity); });
    var openRiskUsd = Object.keys(st.positions).reduce(function (s, id) {
      var p = st.positions[id]; var m = BY_ID[id]; var riskQuote = p.qty * p.riskDist; return s + riskQuote * (m ? m.usdFactor : 1);
    }, 0);
    return {
      equityUsd: st.equityUsd,
      totalPnlUsd: rnd(st.equityUsd - st.startEquityUsd, 2),
      totalReturnPct: rnd((st.equityUsd / st.startEquityUsd - 1) * 100, 2),
      trades: trades.length, wins: wins.length, losses: losses.length,
      winRate: trades.length ? rnd(wins.length / trades.length * 100, 1) : 0,
      expectancyR: trades.length ? rnd(sumR / trades.length, 2) : 0,
      totalR: rnd(sumR, 2),
      profitFactor: grossLoss > 0 ? rnd(grossWin / grossLoss, 2) : (grossWin > 0 ? 99 : 0),
      maxDrawdownUsd: rnd(maxDD, 2),
      openCount: Object.keys(st.positions).length,
      openRiskUsd: rnd(openRiskUsd, 2),
      halted: !!st.halted, tradesToday: st.tradesToday,
      byMarket: UNIVERSE.reduce(function (acc, u) {
        var ts = trades.filter(function (t) { return t.market === u.market; });
        acc[u.market] = { trades: ts.length, r: rnd(ts.reduce(function (s, t) { return s + t.r; }, 0), 2) };
        return acc;
      }, {})
    };
  }

  return { VERSION: VERSION, UNIVERSE: UNIVERSE, BY_ID: BY_ID, DEFAULTS: DEFAULTS, createState: createState, signal: signal, step: step, metrics: metrics, rnd: rnd };
});
