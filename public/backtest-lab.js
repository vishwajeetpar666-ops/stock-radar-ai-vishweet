/* ====================================================================
   STOCK RADAR — BACKTEST & VALIDATION LAB (v1.0)
   Independent research-validation layer built on Alpha Lab indicators.
   Answers the question every signal desk should answer honestly:
     "Does this edge survive on data it was NOT tuned on?"

   What it does (pure, deterministic math — no network, no orders):
     1. Splits candles into in-sample (60%) and out-of-sample (40%).
     2. Parameter sweep: stop ATR x target R x minimum confidence.
     3. Picks the best in-sample combo (return minus drawdown penalty),
        then evaluates THAT combo blind on the out-of-sample tail.
     4. Overfitting checks: walk-forward efficiency, share of sweep
        combos that stay positive out-of-sample, IS-vs-OOS gap.
     5. Regime split of OOS trades (ADX >= 25 vs < 25).
     6. Monte Carlo bootstrap of OOS trade sequence (seeded, repeatable).
     7. Buy & hold benchmark over the same OOS window.
     8. Sensitivity heatmap (stop ATR x target R, OOS returns).

   Execution model (conservative, no look-ahead):
     - Signal computed on bar i close using data up to bar i only.
     - Entry at bar i+1 open (no slippage guessing), round-trip cost
       subtracted from every trade.
     - Stop / target levels use ATR at the signal bar.
     - If a single bar's range contains both stop and target, the STOP is
       assumed to fill first (pessimistic).
     - Time exit at bar close after maxHold bars.
   Past performance never guarantees future results. Research only.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./alpha-lab.js'));
  else root.BacktestLab = factory(root.AlphaLab);
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (AL) {
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round(v, d) { var m = Math.pow(10, d == null ? 2 : d); return Math.round(v * m) / m; }
  function avg(a) { if (!a.length) return 0; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

  var DEFAULTS = {
    stopAtrs: [1.5, 2.0, 2.5],
    targetRs: [1.5, 2.0, 3.0],
    confs: [55, 65],
    maxHold: 20,
    costPct: 0.05,
    isFrac: 0.6,
    warmup: 55,
    minBars: 120,
    mcRuns: 500,
    seed: 20261230
  };

  function prep(candles) {
    var c = AL.normCandles(candles), n = c.length;
    var closes = c.map(function (k) { return k.close; });
    return {
      c: c, n: n, closes: closes,
      ema20: AL.ema(closes, 20), ema50: AL.ema(closes, 50),
      rsi: AL.rsi(closes, 14), atr: AL.atr(c, 14), adx: AL.adx(c, 14)
    };
  }

  /* Same scoring basis as Alpha Lab's walk-forward test, kept local so
     the validation engine is independent of presentation changes. */
  function scoreAt(ctx, i) {
    if (i < 5) return null;
    var e20 = ctx.ema20[i], e50 = ctx.ema50[i], r = ctx.rsi[i], a = ctx.atr[i];
    if (e20 == null || e50 == null || r == null || a == null) return null;
    var adxV = ctx.adx.adx[i];
    var trend = (e20 - e50) / (e50 || 1) * 100;
    var prevE = ctx.ema20[i - 5] != null ? ctx.ema20[i - 5] : e20;
    var slope = (e20 - prevE) / (ctx.closes[i] || 1) * 100;
    var tsc = clamp(trend * 25 + slope * 40, -100, 100);
    var back5 = ctx.closes[i - 5] || ctx.closes[i];
    var msc = clamp((ctx.closes[i] - back5) / back5 * 100 * 10, -100, 100);
    var rsc = r > 70 ? -35 : r < 30 ? 35 : (r - 50) * 0.8;
    var mult = adxV == null ? 0.8 : clamp(adxV / 25, 0.4, 1.3);
    var score = clamp((tsc * 0.45 + msc * 0.25 + rsc * 0.15) * mult, -100, 100);
    var conf = Math.round(clamp(45 + Math.abs(score) * 0.5, 0, 95));
    return { score: score, conf: conf, adx: adxV, atr: a };
  }

  /* Simulate one parameter set on bars [fromIdx, toIdx] (both inclusive).
     Signals at bars fromIdx .. toIdx-1; entries at next bar open. */
  function simulate(ctx, p, fromIdx, toIdx) {
    var c = ctx.c, n = ctx.n;
    var trades = [], equity = 100, peak = 100, maxDD = 0, pos = null;
    var from = Math.max(fromIdx, 5), to = Math.min(toIdx, n - 1);

    function closePos(px, idx, why) {
      var dir = pos.side === 'BUY' ? 1 : -1;
      var gross = (px - pos.entry) / pos.entry * 100 * dir;
      var net = gross - p.costPct;
      equity *= (1 + net / 100);
      if (equity > peak) peak = equity; else maxDD = Math.max(maxDD, (peak - equity) / peak * 100);
      trades.push({
        side: pos.side, entry: round(pos.entry, 2), exit: round(px, 2),
        grossPct: round(gross, 2), netPct: round(net, 2), why: why,
        bars: idx - pos.entryIdx, entryIdx: pos.entryIdx, exitIdx: idx,
        signalIdx: pos.signalIdx,
        adx: pos.adx == null ? null : round(pos.adx, 1),
        regime: (pos.adx != null && pos.adx >= 25) ? 'trending' : 'range'
      });
      pos = null;
    }

    for (var i = from; i < to; i++) {
      if (pos) {
        var hi = c[i].high, lo = c[i].low;
        if (pos.side === 'BUY') {
          // pessimistic: stop first when the bar spans both levels
          if (lo <= pos.stop) { closePos(pos.stop, i, 'stop'); continue; }
          if (hi >= pos.target) { closePos(pos.target, i, 'target'); continue; }
        } else {
          if (hi >= pos.stop) { closePos(pos.stop, i, 'stop'); continue; }
          if (lo <= pos.target) { closePos(pos.target, i, 'target'); continue; }
        }
        if (i - pos.entryIdx >= p.maxHold) { closePos(c[i].close, i, 'time'); continue; }
        continue;   // still in a position — never overwrite it with a new signal
      }
      if (i + 1 > to) continue;
      var sg = scoreAt(ctx, i);
      if (!sg) continue;
      if (sg.conf < p.minConfidence || Math.abs(sg.score) < 20) continue;
      var side = sg.score > 0 ? 'BUY' : 'SELL';
      var entry = c[i + 1].open;
      if (!(entry > 0) || !(sg.atr > 0)) continue;
      var stopDist = p.stopAtr * sg.atr;
      var stop = side === 'BUY' ? entry - stopDist : entry + stopDist;
      var target = side === 'BUY' ? entry + p.targetR * stopDist : entry - p.targetR * stopDist;
      pos = { side: side, entry: entry, stop: stop, target: target, entryIdx: i + 1, signalIdx: i, adx: sg.adx };
    }
    if (pos && pos.entryIdx <= to) closePos(c[to].close, to, 'end');

    var wins = trades.filter(function (t) { return t.netPct > 0; });
    var grossWin = 0, grossLoss = 0, totalPnl = 0, i2;
    for (i2 = 0; i2 < trades.length; i2++) {
      totalPnl += trades[i2].netPct;
      if (trades[i2].netPct > 0) grossWin += trades[i2].netPct; else grossLoss += Math.abs(trades[i2].netPct);
    }
    return {
      count: trades.length,
      winRate: trades.length ? round(wins.length / trades.length * 100, 1) : 0,
      profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 2) : (grossWin > 0 ? 99 : 0),
      avgPnlPct: trades.length ? round(totalPnl / trades.length, 2) : 0,
      totalReturnPct: round(equity - 100, 2),
      maxDrawdownPct: round(maxDD, 2),
      grossWinPct: round(grossWin, 2), grossLossPct: round(grossLoss, 2),
      trades: trades
    };
  }

  function slim(r) {
    return {
      count: r.count, winRate: r.winRate, profitFactor: r.profitFactor,
      avgPnlPct: r.avgPnlPct, totalReturnPct: r.totalReturnPct, maxDrawdownPct: r.maxDrawdownPct
    };
  }

  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    var idx = (sorted.length - 1) * q, lo = Math.floor(idx), hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function monteCarlo(trades, runs, seed) {
    if (!trades || !trades.length) return null;
    var rets = trades.map(function (t) { return t.netPct; });
    var s = (seed >>> 0) || 1;
    function rnd() { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }
    var finals = [], dds = [], positive = 0, i, k;
    runs = runs || 500;
    for (i = 0; i < runs; i++) {
      var eq = 100, pk = 100, dd = 0;
      for (k = 0; k < rets.length; k++) {
        eq *= (1 + rets[Math.floor(rnd() * rets.length)] / 100);
        if (eq > pk) pk = eq; else dd = Math.max(dd, (pk - eq) / pk * 100);
      }
      finals.push(eq - 100); dds.push(dd);
      if (eq - 100 > 0) positive++;
    }
    finals.sort(function (a, b) { return a - b; });
    dds.sort(function (a, b) { return a - b; });
    return {
      runs: runs, tradesPerRun: rets.length,
      p5ReturnPct: round(quantile(finals, 0.05), 2),
      medianReturnPct: round(quantile(finals, 0.5), 2),
      p95ReturnPct: round(quantile(finals, 0.95), 2),
      medianMaxDrawdownPct: round(quantile(dds, 0.5), 2),
      p95MaxDrawdownPct: round(quantile(dds, 0.95), 2),
      probPositivePct: round(positive / runs * 100, 1)
    };
  }

  function regimeSplit(trades) {
    function bucket(list) {
      var wins = 0, sum = 0, i;
      for (i = 0; i < list.length; i++) { sum += list[i].netPct; if (list[i].netPct > 0) wins++; }
      return { count: list.length, winRate: list.length ? round(wins / list.length * 100, 1) : 0, avgPnlPct: list.length ? round(sum / list.length, 2) : 0, totalPnlPct: round(sum, 2) };
    }
    return {
      trending: bucket(trades.filter(function (t) { return t.regime === 'trending'; })),
      range: bucket(trades.filter(function (t) { return t.regime === 'range'; }))
    };
  }

  function classify(chosen, oos, positiveFrac) {
    if (!chosen) return 'insufficient-data';
    if (oos.count < 3) return 'too-few-trades';
    var isRet = chosen.is.totalReturnPct, oosRet = oos.totalReturnPct;
    if (oosRet <= 0) return isRet > 1 ? 'fragile' : 'no-edge';
    if (isRet > 1 && oosRet < 0.25 * isRet) return 'fragile';
    if (positiveFrac < 0.4) return 'fragile';
    if (positiveFrac >= 0.55) return 'robust-candidate';
    return 'watch';
  }

  function overfitRisk(chosen, oos, positiveFrac) {
    if (!chosen) return 'unknown';
    var isRet = chosen.is.totalReturnPct, oosRet = oos.totalReturnPct;
    if (isRet > 1 && oosRet <= 0) return 'high';
    if (isRet > 1 && oosRet < 0.3 * isRet) return 'medium';
    if (positiveFrac < 0.4) return 'medium';
    return 'low';
  }

  /* ---------------- main validation run ---------------- */
  function run(candles, opts) {
    opts = opts || {};
    var D = {
      stopAtrs: opts.stopAtrs || DEFAULTS.stopAtrs,
      targetRs: opts.targetRs || DEFAULTS.targetRs,
      confs: opts.confs || DEFAULTS.confs,
      maxHold: opts.maxHold || DEFAULTS.maxHold,
      costPct: opts.costPct == null ? DEFAULTS.costPct : opts.costPct,
      isFrac: opts.isFrac == null ? DEFAULTS.isFrac : opts.isFrac,
      warmup: Math.max(20, opts.warmup || DEFAULTS.warmup),
      minBars: opts.minBars || DEFAULTS.minBars,
      mcRuns: opts.mcRuns || DEFAULTS.mcRuns,
      seed: opts.seed || DEFAULTS.seed
    };
    var ctx = prep(candles), n = ctx.n;
    if (n < D.minBars) {
      return { ok: false, verdict: 'insufficient-data', bars: n, reason: 'Need at least ' + D.minBars + ' candles for an in-sample / out-of-sample validation (have ' + n + ').', note: 'More history is needed before any edge can be validated.' };
    }
    var warm = D.warmup;
    var split = Math.floor(n * D.isFrac);
    var isEnd = split - 1, oosStart = split;
    if (isEnd - warm < 25 || n - oosStart < 25) {
      return { ok: false, verdict: 'insufficient-data', bars: n, reason: 'Not enough usable bars on both sides of the split.', note: 'More history is needed.' };
    }

    var grid = [], stopAtrs = D.stopAtrs, targetRs = D.targetRs, confs = D.confs;
    for (var a = 0; a < stopAtrs.length; a++) {
      for (var b = 0; b < targetRs.length; b++) {
        for (var k = 0; k < confs.length; k++) {
          var p = { stopAtr: Number(stopAtrs[a]), targetR: Number(targetRs[b]), minConfidence: Number(confs[k]), maxHold: D.maxHold, costPct: D.costPct };
          var isR = simulate(ctx, p, warm, isEnd);
          var oosR = simulate(ctx, p, oosStart, n - 1);
          var eligible = isR.count >= 2;
          var isScore = eligible ? isR.totalReturnPct - 0.5 * isR.maxDrawdownPct : -Infinity;
          grid.push({ p: p, is: isR, oos: oosR, eligible: eligible, isScore: isScore });
        }
      }
    }

    var eligibleGrid = grid.filter(function (g) { return g.eligible; });
    var best = null;
    if (eligibleGrid.length) {
      best = eligibleGrid[0];
      for (var g = 1; g < eligibleGrid.length; g++) {
        if (eligibleGrid[g].isScore > best.isScore + 1e-9) best = eligibleGrid[g];
        else if (Math.abs(eligibleGrid[g].isScore - best.isScore) <= 1e-9 && eligibleGrid[g].is.maxDrawdownPct < best.is.maxDrawdownPct) best = eligibleGrid[g];
      }
    }

    // share of sweep combos that stay positive out-of-sample (plateau check)
    var oosEligible = grid.filter(function (x) { return x.oos.count >= 2; });
    var positiveOOS = oosEligible.filter(function (x) { return x.oos.totalReturnPct > 0; });
    var positiveFrac = oosEligible.length ? positiveOOS.length / oosEligible.length : 0;

    var chosen = best ? { is: best.is, oos: best.oos, p: best.p } : null;
    var verdict = classify(chosen, best ? best.oos : { count: 0 }, positiveFrac);
    var oosSlim = best ? slim(best.oos) : null, isSlim = best ? slim(best.is) : null;
    var wfe = (best && best.is.avgPnlPct > 0) ? round(best.oos.avgPnlPct / best.is.avgPnlPct, 2) : null;

    // heatmap of OOS return at the chosen confidence level
    var hmConf = best ? best.p.minConfidence : confs[0];
    var heat = [];
    for (var r = 0; r < stopAtrs.length; r++) {
      var row = [];
      for (var c2 = 0; c2 < targetRs.length; c2++) {
        var cell = null;
        for (var x = 0; x < grid.length; x++) {
          var z = grid[x];
          if (z.p.stopAtr === Number(stopAtrs[r]) && z.p.targetR === Number(targetRs[c2]) && z.p.minConfidence === Number(hmConf)) { cell = z.oos.totalReturnPct; break; }
        }
        row.push(cell);
      }
      heat.push(row);
    }
    var chosenCell = null;
    if (best) {
      chosenCell = { row: stopAtrs.map(Number).indexOf(best.p.stopAtr), col: targetRs.map(Number).indexOf(best.p.targetR) };
    }

    var bh = function (fromI, toI) {
      var a0 = ctx.closes[fromI], a1 = ctx.closes[toI];
      return a0 > 0 ? round((a1 / a0 - 1) * 100, 2) : null;
    };

    return {
      ok: true,
      bars: n,
      isRange: { from: warm, to: isEnd, bars: isEnd - warm + 1 },
      oosRange: { from: oosStart, to: n - 1, bars: n - oosStart },
      verdict: verdict,
      overfitRisk: overfitRisk(chosen, best ? best.oos : { count: 0 }, positiveFrac),
      params: best ? best.p : null,
      inSample: isSlim,
      outOfSample: oosSlim,
      wfe: wfe,
      positiveOOSFrac: round(positiveFrac * 100, 1),
      combosTested: grid.length,
      combosEligibleOOS: oosEligible.length,
      combosPositiveOOS: positiveOOS.length,
      regime: best ? regimeSplit(best.oos.trades) : null,
      monteCarlo: best ? monteCarlo(best.oos.trades, D.mcRuns, D.seed) : null,
      benchmark: { oosBuyHoldPct: bh(oosStart, n - 1), isBuyHoldPct: bh(warm, isEnd) },
      heatmap: { stopAtrs: stopAtrs.map(Number), targetRs: targetRs.map(Number), conf: hmConf, values: heat, chosen: chosenCell },
      gridSummary: grid.map(function (y) {
        return {
          stopAtr: y.p.stopAtr, targetR: y.p.targetR, minConfidence: y.p.minConfidence,
          isReturnPct: y.is.totalReturnPct, isPF: y.is.profitFactor, isCount: y.is.count, isMaxDD: y.is.maxDrawdownPct,
          oosReturnPct: y.oos.totalReturnPct, oosPF: y.oos.profitFactor, oosCount: y.oos.count, oosMaxDD: y.oos.maxDrawdownPct,
          chosen: best === y
        };
      }),
      trades: best ? best.oos.trades.slice(-20) : [],
      note: 'Validation on supplied candles only. In-sample = first ' + Math.round(D.isFrac * 100) + '%, out-of-sample = remaining ' + Math.round((1 - D.isFrac) * 100) + '%. Pessimistic intra-bar rule (stop first). Costs ' + D.costPct + '% per trade. Past performance does not guarantee future results — research only, not investment advice.'
    };
  }

  function verdictLabel(v) {
    return v === 'robust-candidate' ? 'ROBUST CANDIDATE'
      : v === 'watch' ? 'WATCH — MIXED EVIDENCE'
      : v === 'fragile' ? 'FRAGILE — LIKELY OVERFIT'
      : v === 'no-edge' ? 'NO EDGE IN SAMPLE'
      : v === 'too-few-trades' ? 'TOO FEW TRADES TO VALIDATE'
      : 'INSUFFICIENT DATA';
  }

  /* ---------------- UI PANEL (browser only) ---------------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  function fmt(v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); }
  function sg(v, d) { if (v == null || !isFinite(v)) return '—'; var s = Number(v).toFixed(d == null ? 2 : d); return (v > 0 ? '+' : '') + s + '%'; }
  function vColor(v) {
    if (v === 'robust-candidate') return 'var(--grn)';
    if (v === 'watch') return 'var(--blue)';
    if (v === 'fragile') return 'var(--org)';
    if (v === 'no-edge') return 'var(--red)';
    return 'var(--mut)';
  }
  function rgbOf(v) {
    // green / red / blue rgb for heatmap tinting
    return v >= 0 ? '14,203,129' : '246,70,93';
  }

  function readChart() {
    try {
      var S = window.S; if (!S) return null;
      var raw = S.analysis && S.analysis.chart && S.analysis.chart.candles;
      if (Array.isArray(raw) && raw.length) return raw;
      if (S.candleSeries && S.candleSeries.data) { var d = S.candleSeries.data(); if (d && d.length) return d; }
    } catch (e) { /* ignore */ }
    return null;
  }

  var _sig = '', _lastRes = null, _token = 0, _cache = {};
  var TICK_TFS = { '1s': 1, '5s': 1, '10s': 1, '15s': 1, '30s': 1, '45s': 1, '10t': 1, '100t': 1 };

  function historyUrl(a, S) {
    var sym = (a && a.symbol) || S.sym || '';
    var tf = S.tf || '1d';
    if (S.ex === 'WORLD') return '/api/research/history-w/' + encodeURIComponent(sym) + '?tf=' + encodeURIComponent(tf);
    return '/api/research/history/' + encodeURIComponent(sym) + '?tf=' + encodeURIComponent(tf) + (S.ex === 'BSE' ? '&ex=BSE' : '');
  }

  /* Prefer the server's extended history (up to 420 candles); fall back to the
     lean 120-candle chart payload if the research endpoint is unavailable. */
  function getCandles(a, S, rawChart, force) {
    var url = historyUrl(a, S);
    var now = Date.now();
    if (!force && _cache[url] && now - _cache[url].t < 5 * 60 * 1000) {
      return Promise.resolve({ candles: _cache[url].candles, source: 'server-history' });
    }
    var p;
    try {
      if (typeof window.api === 'function') p = window.api(url, { timeout: 20000 });
      else p = fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.json(); });
    } catch (e) { p = Promise.reject(e); }
    return Promise.resolve(p).then(function (res) {
      if (res && Array.isArray(res.candles) && res.candles.length) {
        _cache[url] = { t: Date.now(), candles: res.candles };
        return { candles: res.candles, source: 'server-history' };
      }
      return { candles: rawChart, source: 'chart-candles' };
    }).catch(function () {
      return { candles: rawChart, source: 'chart-candles' };
    });
  }

  function render(force) {
    var box = document.getElementById('btLab'); if (!box) return;
    var S = window.S, a = S && S.analysis;
    var raw = readChart();
    if (!a || !raw) {
      if (force || _sig !== 'empty') { _sig = 'empty'; _token++; box.dataset.btSig = ''; box.innerHTML = '<div style="padding:14px;color:var(--mut);font-size:12px;">Open a stock chart to run the validation lab…</div>'; }
      return;
    }
    var tf = String(S.tf || '1d');
    if (TICK_TFS[tf]) {
      var tsig = 'tick|' + (a.symbol || '') + '|' + tf;
      if (force || _sig !== tsig) {
        _sig = tsig; _token++; box.dataset.btSig = '';
        box.innerHTML = '<div style="padding:14px;color:var(--mut);font-size:12px;line-height:1.6;"><b style="color:var(--acc);">🧪 Backtest &amp; Validation Lab</b><br>Validation needs history on both sides of a split. Switch the chart timeframe to <b>1m or higher</b> (1m, 5m, 15m, 1h, 1d…) to run it.</div>';
      }
      return;
    }
    var last = raw[raw.length - 1];
    var sig = (a.symbol || '') + '|' + tf + '|' + (S.ex || '') + '|' + raw.length + '|' + (last ? last.close : '');
    if (!force && sig === _sig) return;
    _sig = sig;
    var token = ++_token;
    if (box.dataset.btSig !== sig) {
      box.dataset.btSig = sig;
      box.innerHTML = '<div style="padding:14px;color:var(--mut);font-size:12px;">Running in-sample / out-of-sample validation on ' + esc((a.symbol || '') + ' ' + tf.toUpperCase()) + '…</div>';
    }
    getCandles(a, S, raw, force).then(function (res) {
      if (token !== _token) return;
      var r;
      try { r = run(res.candles); } catch (e) { box.innerHTML = '<div style="padding:14px;color:var(--red);font-size:12px;">Validation error: ' + esc(e && e.message || e) + '</div>'; return; }
      _lastRes = r;
      draw(box, r, a, S, res);
    });
  }

  function kpi(label, value, sub, col) {
    return '<div style="padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);min-width:96px;flex:1 1 96px;">' +
      '<div style="font-size:9px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;">' + esc(label) + '</div>' +
      '<div style="font-size:15px;font-weight:800;margin-top:2px;' + (col ? 'color:' + col + ';' : '') + '">' + value + '</div>' +
      (sub ? '<div style="font-size:10px;color:var(--mut);margin-top:1px;">' + sub + '</div>' : '') + '</div>';
  }

  function draw(box, r, a, S, src) {
    var sym = (a.symbol || '') + ' · ' + (S.tf || '').toUpperCase();
    var srcTxt = src && src.source === 'chart-candles' ? ' · chart window only' : ' · validated history';
    var head = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">' +
      '<div><span style="font-weight:800;color:var(--acc);font-size:13px;">🧪 Backtest &amp; Validation Lab</span>' +
      ' <span style="font-size:10px;color:var(--mut);">' + esc(sym) + ' · ' + r.bars + ' candles' + srcTxt + '</span></div>' +
      '<div style="display:flex;align-items:center;gap:6px;">' +
      (r.ok ? '<span style="font-size:10px;font-weight:800;padding:3px 8px;border-radius:10px;border:1px solid ' + vColor(r.verdict) + ';color:' + vColor(r.verdict) + ';">' + esc(verdictLabel(r.verdict)) + '</span>' : '') +
      '<button id="btRefresh" type="button" style="background:var(--pnl2);color:var(--tx);border:1px solid var(--line);border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;">Run again</button></div></div>';

    if (!r.ok) {
      box.innerHTML = head + '<div style="padding:10px;border:1px dashed var(--line);border-radius:6px;font-size:12px;color:var(--mut);">' + esc(r.reason || 'Not enough data.') + '</div>' +
        '<div style="margin-top:6px;font-size:10px;color:var(--mut);">' + esc(r.note || '') + '</div>';
      bindRefresh(box); return;
    }
    var is = r.inSample, oos = r.outOfSample, mc = r.monteCarlo, hm = r.heatmap;
    var h = head;
    h += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">';
    h += kpi('In-sample return', '<span style="color:' + (is.totalReturnPct >= 0 ? 'var(--grn)' : 'var(--red)') + '">' + sg(is.totalReturnPct) + '</span>', is.count + ' trades · PF ' + is.profitFactor + ' · DD ' + is.maxDrawdownPct + '%');
    h += kpi('Out-of-sample return', '<span style="color:' + (oos.totalReturnPct >= 0 ? 'var(--grn)' : 'var(--red)') + '">' + sg(oos.totalReturnPct) + '</span>', oos.count + ' trades · win ' + oos.winRate + '% · PF ' + oos.profitFactor);
    h += kpi('OOS max drawdown', oos.maxDrawdownPct + '%', 'avg trade ' + sg(oos.avgPnlPct));
    h += kpi('Walk-forward eff.', r.wfe == null ? '—' : r.wfe, 'OOS avg ÷ IS avg');
    h += kpi('Sweep stays positive', r.positiveOOSFrac + '%', r.combosPositiveOOS + ' of ' + r.combosEligibleOOS + ' combos OOS');
    h += kpi('Buy & hold (OOS)', '<span style="color:' + ((r.benchmark.oosBuyHoldPct || 0) >= 0 ? 'var(--grn)' : 'var(--red)') + '">' + sg(r.benchmark.oosBuyHoldPct) + '</span>', 'same OOS window');
    h += '</div>';

    var p = r.params;
    h += '<div style="font-size:11px;color:var(--mut);margin-bottom:8px;">Chosen on in-sample only: <b style="color:var(--tx);">stop ' + p.stopAtr + '×ATR · target ' + p.targetR + 'R · min confidence ' + p.minConfidence + ' · max hold ' + p.maxHold + ' bars · cost ' + p.costPct + '%</b> · overfit risk: <b style="color:' + (r.overfitRisk === 'high' ? 'var(--red)' : r.overfitRisk === 'medium' ? 'var(--org)' : 'var(--grn)') + ';">' + esc(String(r.overfitRisk).toUpperCase()) + '</b> · IS bars ' + r.isRange.bars + ' / OOS bars ' + r.oosRange.bars + '</div>';

    // heatmap
    h += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:8px;margin-bottom:8px;">';
    h += '<div style="padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);">' +
      '<div style="font-size:10px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px;">OOS sensitivity heatmap · return % (min confidence ' + hm.conf + ')</div>' +
      '<div style="overflow-x:auto;"><table style="border-collapse:collapse;width:100%;font-size:11px;">' +
      '<tr><td style="padding:3px 5px;color:var(--mut);">stop↓ / target→</td>' + hm.targetRs.map(function (t) { return '<td style="padding:3px 5px;color:var(--mut);text-align:center;font-weight:700;">' + t + 'R</td>'; }).join('') + '</tr>';
    for (var ri = 0; ri < hm.stopAtrs.length; ri++) {
      h += '<tr><td style="padding:3px 5px;color:var(--mut);font-weight:700;">' + hm.stopAtrs[ri] + '×ATR</td>';
      for (var ci = 0; ci < hm.targetRs.length; ci++) {
        var v = hm.values[ri][ci];
        var chosen = hm.chosen && hm.chosen.row === ri && hm.chosen.col === ci;
        if (v == null) { h += '<td style="padding:4px 5px;text-align:center;color:var(--mut);">—</td>'; continue; }
        var alpha = Math.min(0.34, Math.max(0.06, Math.abs(v) / 25));
        h += '<td style="padding:4px 5px;text-align:center;font-weight:700;color:' + (v >= 0 ? 'var(--grn)' : 'var(--red)') + ';background:rgba(' + rgbOf(v) + ',' + alpha.toFixed(2) + ');' + (chosen ? 'outline:2px solid var(--acc);outline-offset:-2px;' : '') + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</td>';
      }
      h += '</tr>';
    }
    h += '</table></div><div style="font-size:10px;color:var(--mut);margin-top:4px;">Gold outline = combo chosen on in-sample. A wide green band suggests a real plateau; isolated green cells suggest luck.</div></div>';

    // regime split + monte carlo
    h += '<div style="padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);">' +
      '<div style="font-size:10px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px;">Out-of-sample robustness</div>';
    if (r.regime) {
      var rg = r.regime;
      h += '<div style="font-size:11px;line-height:1.6;">' +
        '<div style="display:flex;justify-content:space-between;"><span style="color:var(--mut);">Trending regime (ADX ≥ 25)</span><b>' + rg.trending.count + ' trades · ' + sg(rg.trending.totalPnlPct) + ' · win ' + rg.trending.winRate + '%</b></div>' +
        '<div style="display:flex;justify-content:space-between;"><span style="color:var(--mut);">Range regime (ADX &lt; 25)</span><b>' + rg.range.count + ' trades · ' + sg(rg.range.totalPnlPct) + ' · win ' + rg.range.winRate + '%</b></div>';
    }
    if (mc) {
      h += '<div style="border-top:1px solid var(--line);margin:6px 0 5px;"></div>' +
        '<div style="font-size:11px;line-height:1.6;">' +
        '<div style="display:flex;justify-content:space-between;"><span style="color:var(--mut);">Monte Carlo (' + mc.runs + ' runs, ' + mc.tradesPerRun + ' trades)</span><b>P(profit) ' + mc.probPositivePct + '%</b></div>' +
        '<div style="display:flex;justify-content:space-between;"><span style="color:var(--mut);">Return p5 / median / p95</span><b>' + sg(mc.p5ReturnPct) + ' / ' + sg(mc.medianReturnPct) + ' / ' + sg(mc.p95ReturnPct) + '</b></div>' +
        '<div style="display:flex;justify-content:space-between;"><span style="color:var(--mut);">Max drawdown median / p95</span><b>' + mc.medianMaxDrawdownPct + '% / ' + mc.p95MaxDrawdownPct + '%</b></div></div>';
    }
    h += '</div></div>';

    // trades table
    if (r.trades && r.trades.length) {
      h += '<div style="padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);margin-bottom:8px;">' +
        '<div style="font-size:10px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px;">Last out-of-sample trades (max 20)</div>' +
        '<div style="overflow-x:auto;"><table style="border-collapse:collapse;width:100%;font-size:11px;">' +
        '<tr style="color:var(--mut);"><td>Side</td><td>Entry</td><td>Exit</td><td>Net</td><td>Why</td><td>Bars</td><td>Regime</td></tr>';
      r.trades.slice().reverse().forEach(function (t) {
        h += '<tr style="border-top:1px solid var(--line);"><td style="padding:3px 4px;font-weight:700;color:' + (t.side === 'BUY' ? 'var(--grn)' : 'var(--red)') + ';">' + t.side + '</td>' +
          '<td style="padding:3px 4px;">' + fmt(t.entry) + '</td><td style="padding:3px 4px;">' + fmt(t.exit) + '</td>' +
          '<td style="padding:3px 4px;font-weight:700;color:' + (t.netPct >= 0 ? 'var(--grn)' : 'var(--red)') + ';">' + sg(t.netPct) + '</td>' +
          '<td style="padding:3px 4px;color:var(--mut);">' + esc(t.why) + '</td><td style="padding:3px 4px;">' + t.bars + '</td>' +
          '<td style="padding:3px 4px;color:var(--mut);">' + esc(t.regime) + '</td></tr>';
      });
      h += '</table></div></div>';
    }
    h += '<div style="font-size:10px;color:var(--mut);line-height:1.5;">' + esc(r.note) + '</div>';
    box.innerHTML = h;
    bindRefresh(box);
  }

  function bindRefresh(box) {
    var b = box.querySelector('#btRefresh');
    if (b) b.addEventListener('click', function () { render(true); });
  }

  function boot() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      var box = document.getElementById('btLab');
      if (!box) { if (tries > 40) clearInterval(t); return; }
      clearInterval(t);
      var tabs = document.getElementById('tvBottomTabs');
      if (tabs) tabs.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-p="research"]');
        if (b) setTimeout(function () { render(true); }, 40);
      });
      var lastView = (document.body && document.body.dataset && document.body.dataset.view) || '';
      var timer = setInterval(function () {
        var v = (document.body && document.body.dataset && document.body.dataset.view) || '';
        var pane = document.querySelector('#tvPanes .tv-pane[data-p="research"]');
        var active = v === 'chart' && pane && pane.classList.contains('on');
        // render() is cheap when nothing changed (signature check) and re-runs
        // automatically when the symbol or timeframe changes while the tab is open.
        if (active) { box.dataset.btSeen = '1'; render(false); }
        else box.dataset.btSeen = '0';
        lastView = v;
      }, 800);
      if (timer && timer.unref) timer.unref();
    }, 600);
    if (t && t.unref) t.unref();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return {
    version: '1.0',
    DEFAULTS: DEFAULTS,
    run: run,
    simulate: simulate,
    prep: prep,
    scoreAt: scoreAt,
    monteCarlo: monteCarlo,
    verdictLabel: verdictLabel,
    render: render
  };
});
