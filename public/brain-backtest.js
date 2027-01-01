/* ====================================================================
   STOCK RADAR — CHART BRAIN STRATEGY BACKTEST (v1.0)
   Pure, deterministic, dependency-injected (uses ChartBrain).

   Goal: honestly validate the EXACT decisions ChartBrain makes on
   historical candles — no future leakage, no parameter optimisation,
   no profitability claims.

   Execution model (conservative, bar-based):
   - At the CLOSE of bar i we run ChartBrain on candles[0..i] only.
   - If the Brain plan says LONG/SHORT, we enter at the OPEN of bar i+1
     (never at the signal bar's close — that would be look-ahead).
   - The Brain's structural stop and first target define risk/reward.
   - While in a trade we only use later bars' high/low; if both stop and
     target are touched in one bar we assume the STOP was hit first.
   - A hard time exit closes at the close after MAX_HOLD bars.
   - Costs: COST_PER_SIDE fraction of price (slippage+fees), converted to R.

   Walk-forward: the same fixed rules are reported on the first 60%
   (in-sample) and last 40% (out-of-sample) of the series. The engine does
   NOT tune anything on the in-sample segment, so OOS is a fair sanity
   check, not proof of future profit.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./chart-brain.js'));
  else root.BrainBacktest = factory(root.ChartBrain);
})(typeof self !== 'undefined' ? self : this, function (Brain) {

  var DEFAULTS = {
    costPerSide: 0.0006,   // 0.06% each side (fees + slippage estimate)
    maxHold: 20,           // bars
    minBars: 45,
    start: 0,
    end: null              // exclusive; null = candles.length - 1 (need next open)
  };

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function round(v, d) { var p = Math.pow(10, d == null ? 3 : d); return Math.round(num(v) * p) / p; }

  function normalize(input) {
    var arr = Array.isArray(input) ? input : (input && input.candles) || [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i]; if (!c || typeof c !== 'object') continue;
      var o = num(c.open != null ? c.open : c.o, NaN);
      var h = num(c.high != null ? c.high : c.h, NaN);
      var l = num(c.low != null ? c.low : c.l, NaN);
      var cl = num(c.close != null ? c.close : c.c, NaN);
      if (![o, h, l, cl].every(isFinite) || o <= 0 || cl <= 0) continue;
      out.push({ o: o, h: Math.max(h, o, cl), l: Math.min(l, o, cl), c: cl });
    }
    return out;
  }

  /* Run the fixed Brain strategy on candles[start..end). Signals always use
     the full prefix up to the signal bar, so earlier history is available.
     Sequential: at most ONE open position; the Brain's pullback limit order
     is valid for `fillBars` bars; then stop/target/time manage the trade. */
  function runSegment(candles, opts) {
    var cfg = Object.assign({}, DEFAULTS, opts || {});
    var fillBars = cfg.fillBars || 3;
    var n = candles.length;
    var start = Math.max(cfg.start | 0, 35);
    var end = cfg.end == null ? n - 1 : Math.min(cfg.end | 0, n - 1);
    var trades = [];
    var equity = [0];
    var cumR = 0;
    var peak = 0, maxDD = 0;

    var i = start;
    while (i < end) {
      var signal;
      try { signal = Brain.analyze(candles.slice(0, i + 1), {}); } catch (e) { i++; continue; }
      if (!signal || !signal.ok || !signal.plan || signal.plan.side === 'NONE') { i++; continue; }
      var plan = signal.plan;
      var side = plan.side === 'SHORT' ? 'SHORT' : 'LONG';
      var limit = num(plan.entry, 0);
      var stop = num(plan.stop, 0);
      var target = plan.targets && plan.targets[0] ? num(plan.targets[0].price, 0) : 0;
      if (!(limit > 0) || !(stop > 0) || !(target > 0)) { i++; continue; }

      /* --- simulate the pullback limit fill (no look-ahead) --- */
      var fillBar = -1, invalid = false;
      var fillEnd = Math.min(n - 1, i + fillBars);
      for (var b = i + 1; b <= fillEnd; b++) {
        var fb = candles[b];
        if (side === 'LONG') {
          if (fb.l <= stop) { invalid = true; break; }       // gapped through stop
          if (fb.l <= limit) { fillBar = b; break; }
        } else {
          if (fb.h >= stop) { invalid = true; break; }
          if (fb.h >= limit) { fillBar = b; break; }
        }
      }
      if (invalid || fillBar < 0) { i++; continue; }         // order cancelled / not filled

      var entry = limit;
      var riskDist = side === 'LONG' ? entry - stop : stop - entry;
      if (!(riskDist > 0)) { i++; continue; }
      var costR = (cfg.costPerSide * 2 * entry) / riskDist;

      /* --- manage the open trade; stop checked before target on ties --- */
      var exit = null, reason = 'time', k = fillBar;
      var lastK = Math.min(n - 1, fillBar + cfg.maxHold);
      for (k = fillBar; k <= lastK; k++) {
        var bar = candles[k];
        if (side === 'LONG') {
          if (bar.l <= stop) { exit = stop; reason = 'stop'; break; }
          if (bar.h >= target) { exit = target; reason = 'target'; break; }
        } else {
          if (bar.h >= stop) { exit = stop; reason = 'stop'; break; }
          if (bar.l <= target) { exit = target; reason = 'target'; break; }
        }
        if (k === lastK) { exit = bar.c; reason = 'time'; }
      }
      if (exit == null) { exit = candles[lastK].c; reason = 'time'; k = lastK; }

      var rawR = side === 'LONG' ? (exit - entry) / riskDist : (entry - exit) / riskDist;
      var r = round(rawR - costR, 3);
      cumR = round(cumR + r, 3);
      equity.push(cumR);
      peak = Math.max(peak, cumR);
      maxDD = Math.max(maxDD, round(peak - cumR, 3));

      trades.push({
        signalBar: i, entryBar: fillBar, exitBar: k,
        side: side, entry: round(entry, 2), exit: round(exit, 2),
        stop: round(stop, 2), target: round(target, 2),
        r: r, reason: reason,
        bars: k - fillBar + 1,
        win: r > 0
      });
      i = k + 1;   // do not stack a new decision on the exit bar
    }

    var wins = trades.filter(t => t.win);
    var losses = trades.filter(t => !t.win);
    var sumWin = wins.reduce((s, t) => s + t.r, 0);
    var sumLoss = Math.abs(losses.reduce((s, t) => s + t.r, 0));
    var grossWin = wins.reduce((s, t) => s + Math.max(0, t.r), 0);
    var grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.r), 0));
    var expectancy = trades.length ? round(trades.reduce((s, t) => s + t.r, 0) / trades.length, 3) : 0;
    return {
      from: start, to: end,
      trades: trades,
      count: trades.length,
      wins: wins.length, losses: losses.length,
      winRate: trades.length ? round(wins.length / trades.length * 100, 1) : 0,
      avgWinR: wins.length ? round(sumWin / wins.length, 3) : 0,
      avgLossR: losses.length ? round(losses.reduce((s, t) => s + t.r, 0) / losses.length, 3) : 0,
      expectancyR: expectancy,
      profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 2) : (grossWin > 0 ? 99 : 0),
      totalR: round(cumR, 2),
      maxDrawdownR: maxDD,
      equity: equity
    };
  }

  function backtest(input, opts) {
    var candles = normalize(input);
    if (candles.length < DEFAULTS.minBars) {
      return { ok: false, reason: 'Need at least ' + DEFAULTS.minBars + ' valid candles for a Brain backtest (got ' + candles.length + ').' };
    }
    var n = candles.length;
    var split = Math.floor(n * 0.6);
    var all = runSegment(candles, Object.assign({}, opts || {}, { start: 35, end: n - 1 }));
    var inSample = runSegment(candles, Object.assign({}, opts || {}, { start: 35, end: split }));
    var outSample = runSegment(candles, Object.assign({}, opts || {}, { start: split, end: n - 1 }));

    /* regime split on the full run */
    var bySide = { LONG: { n: 0, r: 0, wins: 0 }, SHORT: { n: 0, r: 0, wins: 0 } };
    all.trades.forEach(t => {
      var g = bySide[t.side] || (bySide[t.side] = { n: 0, r: 0, wins: 0 });
      g.n++; g.r = round(g.r + t.r, 2); if (t.win) g.wins++;
    });

    return {
      ok: true,
      version: '1.0',
      candles: n,
      splitBar: split,
      all: all,
      inSample: inSample,
      outSample: outSample,
      bySide: bySide,
      disclaimer: 'Fixed rules, no optimisation; historical results never guarantee future performance. Research only — not investment advice.'
    };
  }

  return { backtest: backtest, runSegment: runSegment, normalize: normalize, DEFAULTS: DEFAULTS };
});
