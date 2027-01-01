/* ====================================================================
   STOCK RADAR — PORTFOLIO INTELLIGENCE CORE (v1.0)

   Pure deterministic risk math for the whole portfolio (no network,
   no DOM, no orders). Original composition from first principles:

     - log-return Pearson correlation + union-find correlation clusters
     - concentration (HHI / effective N / top weight)
     - portfolio health: risk heat, exposure, market shares, drawdown
     - entry review: drawdown throttle × heat budget × market cap ×
       single-name cap × concentration × correlation penalty
       → allow/block + bounded risk multiplier + human-readable reasons

   Capital protection first. Every multiplier only ever REDUCES risk.
   This is decision support, never investment advice or a guarantee.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.PortfolioCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';

  var DEFAULTS = {
    heatCapPct: 4.0,            /* total open stop-risk ≤ 4% of equity */
    drawdownHaltPct: 8.0,       /* no new risk at ≥ 8% drawdown from peak */
    drawdownHalfPct: 5.0,       /* risk multiplier 0.5 from 5% */
    drawdownTrimPct: 3.0,       /* risk multiplier 0.75 from 3% */
    corrThreshold: 0.8,         /* same-side correlation ≥ 0.8 → block entry */
    corrWarnThreshold: 0.6,     /* same-side correlation ≥ 0.6 → trim */
    corrPenaltyMult: 0.6,
    clusterThreshold: 0.65,     /* clustering threshold for the matrix view */
    marketCaps: { stocks: 0.55, crypto: 0.25, options: 0.15, forex: 0.10, commodities: 0.05, indices: 0.05 },
    defaultMarketCap: 0.25,
    maxSinglePct: 0.15,         /* max exposure to one symbol */
    minEffectiveN: 2
  };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function num(v, d) { var x = Number(v); return isFinite(x) ? x : d; }
  function round(v, d) { var m = Math.pow(10, d == null ? 2 : d); return Math.round((num(v, 0) + Number.EPSILON) * m) / m; }
  function cfgOf(over) { return Object.assign({}, DEFAULTS, over || {}, { marketCaps: Object.assign({}, DEFAULTS.marketCaps, (over && over.marketCaps) || {}) }); }

  /* ---------- correlation math ---------- */
  function returnsFrom(closes, maxN) {
    var out = [];
    if (!Array.isArray(closes)) return out;
    var prev = null;
    for (var i = 0; i < closes.length; i++) {
      var v = Number(closes[i]);
      if (!(isFinite(v) && v > 0)) { prev = null; continue; }
      if (prev != null) out.push(Math.log(v / prev));
      prev = v;
    }
    if (maxN && out.length > maxN) out = out.slice(-maxN);
    return out;
  }

  function pearson(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return NaN;
    var n = Math.min(a.length, b.length);
    if (n < 5) return NaN;
    var ax = a.slice(a.length - n), bx = b.slice(b.length - n);
    var ma = 0, mb = 0, i, x, y;
    for (i = 0; i < n; i++) {
      x = Number(ax[i]); y = Number(bx[i]);
      if (!isFinite(x) || !isFinite(y)) return NaN;
      ma += x; mb += y;
    }
    ma /= n; mb /= n;
    var cov = 0, va = 0, vb = 0;
    for (i = 0; i < n; i++) {
      var da = Number(ax[i]) - ma, db = Number(bx[i]) - mb;
      cov += da * db; va += da * da; vb += db * db;
    }
    if (!(va > 0) || !(vb > 0)) return NaN;
    return clamp(cov / Math.sqrt(va * vb), -1, 1);
  }

  /* seriesMap: { symbol: closes[] } → aligned log-return correlation matrix.
     Symbols without enough usable returns are skipped. */
  function correlationMatrix(seriesMap, maxN) {
    var symbols = [], rets = {};
    if (seriesMap && typeof seriesMap === 'object') {
      Object.keys(seriesMap).forEach(function (s) {
        var r = returnsFrom(seriesMap[s], maxN || 120);
        if (r.length >= 6 && r.some(function (x) { return Math.abs(x) > 1e-12; })) { symbols.push(s); rets[s] = r; }
      });
    }
    var matrix = [];
    for (var i = 0; i < symbols.length; i++) {
      matrix.push([]);
      for (var j = 0; j < symbols.length; j++) {
        matrix[i].push(i === j ? 1 : pearson(rets[symbols[i]], rets[symbols[j]]));
      }
    }
    /* lookup map symbol → { other: corr } with finite values only */
    var lookup = {};
    symbols.forEach(function (s, a) {
      lookup[s] = {};
      symbols.forEach(function (t, b) {
        if (a !== b && isFinite(matrix[a][b])) lookup[s][t] = round(matrix[a][b], 3);
      });
    });
    return { symbols: symbols, matrix: matrix, lookup: lookup };
  }

  function clusters(symbols, matrix, threshold) {
    threshold = threshold == null ? DEFAULTS.clusterThreshold : threshold;
    symbols = Array.isArray(symbols) ? symbols : [];
    var parent = symbols.map(function (_, i) { return i; });
    function find(i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; }
    function uni(a, b) { var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
    var i, j;
    for (i = 0; i < symbols.length; i++) {
      for (j = i + 1; j < symbols.length; j++) {
        var c = matrix && matrix[i] ? matrix[i][j] : NaN;
        if (isFinite(c) && c >= threshold) uni(i, j);
      }
    }
    var groups = {};
    for (i = 0; i < symbols.length; i++) {
      var r = find(i);
      (groups[r] = groups[r] || []).push(symbols[i]);
    }
    return Object.keys(groups).map(function (k) { return groups[k]; })
      .filter(function (g) { return g.length > 1; })
      .sort(function (a, b) { return b.length - a.length; });
  }

  /* strongest finite pairs (for display) */
  function topPairs(symbols, matrix, limit) {
    var out = [];
    if (!Array.isArray(symbols)) return out;
    for (var i = 0; i < symbols.length; i++) {
      for (var j = i + 1; j < symbols.length; j++) {
        var c = matrix && matrix[i] ? matrix[i][j] : NaN;
        if (isFinite(c)) out.push({ a: symbols[i], b: symbols[j], corr: round(c, 3), abs: Math.abs(c) });
      }
    }
    out.sort(function (x, y) { return y.abs - x.abs; });
    return out.slice(0, limit || 6);
  }

  /* ---------- concentration ---------- */
  function concentration(weights) {
    var ws = (Array.isArray(weights) ? weights : []).map(function (w) { return Math.max(0, num(w, 0)); });
    var sum = ws.reduce(function (a, b) { return a + b; }, 0);
    if (!(sum > 0)) return { hhi: 0, effectiveN: 0, top: 0, count: 0 };
    var hhi = 0, top = 0;
    ws.forEach(function (w) { var s = w / sum; hhi += s * s; if (s > top) top = s; });
    return { hhi: round(hhi, 4), effectiveN: round(1 / hhi, 2), top: round(top, 4), count: ws.length };
  }

  /* ---------- portfolio health ---------- */
  function health(input) {
    input = input || {};
    var cfg = cfgOf(input.cfg);
    var equity = Math.max(0, num(input.equity, 0));
    var positions = (Array.isArray(input.positions) ? input.positions : []).filter(function (p) { return p && typeof p === 'object'; });
    var n = positions.length;
    var values = [], totalValue = 0, totalRisk = 0;
    var byMarket = {};
    positions.forEach(function (p) {
      var v = Math.max(0, num(p.value, 0)), r = Math.max(0, num(p.risk, 0));
      var mk = String(p.market || 'other').toLowerCase();
      values.push(v); totalValue += v; totalRisk += r;
      byMarket[mk] = byMarket[mk] || { value: 0, risk: 0, count: 0 };
      byMarket[mk].value += v; byMarket[mk].risk += r; byMarket[mk].count++;
    });
    var exposurePct = equity > 0 ? round(totalValue / equity * 100, 2) : 0;
    var heatPct = equity > 0 ? round(totalRisk / equity * 100, 2) : 0;
    var conc = concentration(values);
    var marketShares = {}, marketExposurePct = {};
    Object.keys(byMarket).forEach(function (mk) {
      marketShares[mk] = totalValue > 0 ? round(byMarket[mk].value / totalValue, 4) : 0;
      marketExposurePct[mk] = equity > 0 ? round(byMarket[mk].value / equity * 100, 2) : 0;
    });
    var maxMarketShare = 0, domMarket = '';
    Object.keys(marketShares).forEach(function (mk) { if (marketShares[mk] > maxMarketShare) { maxMarketShare = marketShares[mk]; domMarket = mk; } });

    var peak = Math.max(0, num(input.peakEquity, equity));
    var dd = input.drawdownPct != null ? Math.max(0, num(input.drawdownPct, 0)) : (peak > equity && peak > 0 ? round((peak - equity) / peak * 100, 2) : 0);

    var score = 100, warnings = [];
    if (n === 0) {
      warnings.push({ level: 'info', text: 'No open positions — capital is fully in cash.' });
    } else {
      score -= Math.max(0, 3 - conc.effectiveN) * 10;
      if (conc.top > 0.4) score -= (conc.top - 0.4) * 80;
      if (maxMarketShare > 0.6) score -= (maxMarketShare - 0.6) * 60;
      if (heatPct > cfg.heatCapPct) score -= 20; else if (heatPct > cfg.heatCapPct * 0.75) score -= 10;
      if (dd >= cfg.drawdownHaltPct) score -= 25; else if (dd >= cfg.drawdownHalfPct) score -= 12; else if (dd >= cfg.drawdownTrimPct) score -= 5;
      score = clamp(Math.round(score), 0, 100);

      if (n === 1) warnings.push({ level: 'warn', text: 'Single open position — no diversification across assets yet.' });
      if (conc.top > 0.5) warnings.push({ level: 'warn', text: 'Top position is ' + Math.round(conc.top * 100) + '% of deployed exposure.' });
      if (maxMarketShare > 0.55 && domMarket) warnings.push({ level: 'warn', text: domMarket + ' dominates ' + Math.round(maxMarketShare * 100) + '% of exposure — concentration risk.' });
      if (heatPct > cfg.heatCapPct * 0.75) warnings.push({ level: heatPct > cfg.heatCapPct ? 'risk' : 'warn', text: 'Open risk heat ' + heatPct + '% of equity vs cap ' + cfg.heatCapPct + '%.' });
      if (dd >= cfg.drawdownTrimPct) warnings.push({ level: dd >= cfg.drawdownHalfPct ? 'risk' : 'warn', text: 'Drawdown ' + dd + '% from peak — new-entry risk budget is throttled.' });
    }

    var riskLevel;
    if (n === 0) riskLevel = 'LOW';
    else if (dd >= cfg.drawdownHaltPct || heatPct >= cfg.heatCapPct * 1.2 || conc.top >= 0.75) riskLevel = 'CRITICAL';
    else if (dd >= cfg.drawdownHalfPct || heatPct >= cfg.heatCapPct || conc.effectiveN < 2 || conc.top >= 0.6) riskLevel = 'HIGH';
    else if (dd >= cfg.drawdownTrimPct || heatPct >= cfg.heatCapPct * 0.6 || conc.effectiveN < 3) riskLevel = 'MEDIUM';
    else riskLevel = 'LOW';

    var throttle;
    if (dd >= cfg.drawdownHaltPct) throttle = { multiplier: 0, label: 'HALT' };
    else if (dd >= cfg.drawdownHalfPct) throttle = { multiplier: 0.5, label: 'HALF' };
    else if (dd >= cfg.drawdownTrimPct) throttle = { multiplier: 0.75, label: 'TRIM' };
    else throttle = { multiplier: 1, label: 'NORMAL' };

    return {
      positions: n, equity: round(equity, 2), exposure: round(totalValue, 2), exposurePct: exposurePct,
      openRisk: round(totalRisk, 2), heatPct: heatPct, heatCapPct: cfg.heatCapPct,
      drawdownPct: dd, peakEquity: round(peak, 2),
      concentration: conc, marketShares: marketShares, marketExposurePct: marketExposurePct, byMarket: byMarket,
      diversificationScore: score, riskLevel: riskLevel, throttle: throttle, warnings: warnings
    };
  }

  /* ---------- entry review (risk budgeting for a new candidate) ---------- */
  function entryReview(input) {
    input = input || {};
    var cfg = cfgOf(input.cfg);
    var cand = input.candidate || {};
    var equity = Math.max(0, num(input.equity, 0));
    var positions = (Array.isArray(input.positions) ? input.positions : []).filter(function (p) { return p && typeof p === 'object'; });
    var blockers = [], warnings = [], factors = [];
    var mult = 1;
    var riskAmount = Math.max(0, num(cand.riskAmount, 0));
    var value = Math.max(0, num(cand.value, 0));
    var market = String(cand.market || '').toLowerCase();
    var symbol = String(cand.symbol || '').toUpperCase();
    var side = cand.side === 'SHORT' ? 'SHORT' : 'LONG';

    function trim(f, key, text) {
      f = clamp(num(f, 1), 0, 1);
      if (f < 1) {
        mult = mult * f;   /* independent risk limits stack multiplicatively */
        factors.push({ key: key, multiplier: round(f, 2), text: text });
      }
    }
    function finish() {
      var finalMult = round(clamp(mult, 0, 1), 2);
      var allow = blockers.length === 0 && finalMult >= 0.05;
      if (blockers.length === 0 && finalMult < 0.05) blockers.push('Risk budget reduced to near-zero — entry skipped.');
      return {
        allow: allow && blockers.length === 0,
        riskMultiplier: allow ? finalMult : 0,
        suggestedRiskAmount: (allow && blockers.length === 0) ? round(riskAmount * finalMult, 2) : 0,
        blockers: blockers, warnings: warnings, factors: factors,
        reasons: blockers.concat(warnings),
        checks: { market: market, symbol: symbol, side: side }
      };
    }

    if (!(equity > 0)) { blockers.push('Portfolio equity is zero or unknown — cannot size risk.'); return finish(); }
    if (!(riskAmount > 0) || !(value > 0)) { blockers.push('Candidate is missing risk or exposure value.'); return finish(); }

    /* 1. drawdown throttle */
    var peak = num(input.peakEquity, equity);
    var dd = input.drawdownPct != null ? Math.max(0, num(input.drawdownPct, 0)) : (peak > equity && peak > 0 ? (peak - equity) / peak * 100 : 0);
    if (dd >= cfg.drawdownHaltPct) {
      blockers.push('Portfolio drawdown throttle: ' + round(dd, 2) + '% from peak ≥ ' + cfg.drawdownHaltPct + '% — no new risk until recovery.');
    } else if (dd >= cfg.drawdownHalfPct) {
      trim(0.5, 'drawdown', 'Drawdown ' + round(dd, 2) + '% — risk budget halved.');
    } else if (dd >= cfg.drawdownTrimPct) {
      trim(0.75, 'drawdown', 'Drawdown ' + round(dd, 2) + '% — risk budget trimmed to 75%.');
    }

    /* 2. aggregate heat budget */
    var totalRisk = 0, marketUsed = 0, symbolUsed = 0;
    positions.forEach(function (p) {
      var r = Math.max(0, num(p.risk, 0)), v = Math.max(0, num(p.value, 0));
      totalRisk += r;
      if (String(p.market || '').toLowerCase() === market) marketUsed += v;
      if (String(p.symbol || '').toUpperCase() === symbol) symbolUsed += v;
    });
    var heatCap = equity * cfg.heatCapPct / 100;
    var heatRoom = heatCap - totalRisk;
    var eps = function (cap) { return Math.max(1e-6, cap * 1e-6); };
    if (heatRoom <= eps(heatCap)) blockers.push('Portfolio risk heat is full (' + round(totalRisk / equity * 100, 2) + '% of equity vs ' + cfg.heatCapPct + '% cap) — no new risk.');
    else if (riskAmount > heatRoom) trim(heatRoom / riskAmount, 'heat', 'Trimmed to fit remaining risk heat (' + round(heatRoom, 2) + ' left).');

    /* 3. per-market exposure cap */
    var capPct = cfg.marketCaps[market] != null ? cfg.marketCaps[market] : cfg.defaultMarketCap;
    var capRoom = capPct * equity - marketUsed;
    if (capRoom <= eps(capPct * equity)) blockers.push('Market cap reached for ' + market + ' (' + Math.round(capPct * 100) + '% of equity max).');
    else if (value > capRoom) trim(capRoom / value, 'marketCap', 'Trimmed to ' + market + ' market cap (' + Math.round(capPct * 100) + '% of equity).');

    /* 4. single-symbol cap */
    var singleRoom = cfg.maxSinglePct * equity - symbolUsed;
    if (singleRoom <= eps(cfg.maxSinglePct * equity)) blockers.push('Single-symbol cap reached for ' + (symbol || 'this asset') + ' (' + Math.round(cfg.maxSinglePct * 100) + '% of equity max).');
    else if (value > singleRoom) trim(singleRoom / value, 'symbolCap', 'Trimmed to single-symbol cap (' + Math.round(cfg.maxSinglePct * 100) + '% of equity).');

    /* 5. concentration (only when there is already a book) */
    if (positions.length >= 2) {
      var vals = positions.map(function (p) { return Math.max(0, num(p.value, 0)); });
      vals.push(value * mult);
      var c = concentration(vals);
      if (c.effectiveN < cfg.minEffectiveN) trim(0.8, 'concentration', 'Portfolio would stay concentrated (effective N ' + c.effectiveN + ') — risk trimmed 20%.');
    }

    /* 6. correlation with open positions */
    var row = input.correlations && typeof input.correlations === 'object' ? input.correlations[symbol] : null;
    if (row && typeof row === 'object') {
      positions.forEach(function (p) {
        var ps = String(p.symbol || '').toUpperCase();
        var corrVal = Number(row[ps]);
        if (!isFinite(corrVal) || Math.abs(corrVal) < cfg.corrWarnThreshold) return;
        var pside = p.side === 'SHORT' ? 'SHORT' : 'LONG';
        var mag = Math.abs(corrVal).toFixed(2);
        if (pside === side) {
          if (Math.abs(corrVal) >= cfg.corrThreshold) {
            blockers.push('High ' + (corrVal < 0 ? 'inverse ' : '') + 'correlation (' + mag + ') with open ' + side + ' ' + ps + ' — same risk cluster.');
          } else if (corrVal > 0) {
            trim(cfg.corrPenaltyMult, 'correlation', 'Correlated (' + mag + ') with open ' + side + ' ' + ps + ' — risk trimmed to ' + Math.round(cfg.corrPenaltyMult * 100) + '%.');
          }
        } else if (corrVal >= 0.5) {
          warnings.push('Natural hedge: ' + side + ' ' + (symbol || 'candidate') + ' is ' + mag + ' correlated with opposite-side ' + ps + '.');
        }
      });
    }

    return finish();
  }

  return {
    VERSION: VERSION, DEFAULTS: DEFAULTS,
    returnsFrom: returnsFrom, pearson: pearson, correlationMatrix: correlationMatrix,
    clusters: clusters, topPairs: topPairs, concentration: concentration,
    health: health, entryReview: entryReview, _clamp: clamp
  };
});
