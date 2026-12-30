/* ====================================================================
   STOCK RADAR — AI DECISION DESK (v1.0)
   Decision-support intelligence layer built on Alpha Lab primitives.
   Everything here is computed from real OHLCV candles:
   - Support / Resistance intelligence (pivot clustering + strength)
   - Volatility state (ATR percentile, Bollinger squeeze, realized vol)
   - Trend intelligence (EMA alignment + ADX + Kalman + structure)
   - Liquidity mapper (Fair Value Gaps, equal highs/lows pools)
   - Price-action reader (candles, pressure, absorption)
   - Scenario map (statistical drift/vol ranges, NOT a forecast)
   - Smart plan (entry zone, structural stop, 1R/2R/3R targets,
     no-leverage position sizing under the 2% daily-loss rule)
   - Unified decision brief.
   Research / decision support only. No orders are ever placed here.
   UMD: works in browser (window.DecisionDesk) and Node (module.exports).
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./alpha-lab.js'));
  else root.DecisionDesk = factory(root.AlphaLab);
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (AL) {
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function rnd(v, d) { if (v == null || !isFinite(v)) return null; var m = Math.pow(10, d == null ? 2 : d); return Math.round(v * m) / m; }
  function norm(c) { return AL && AL.normCandles ? AL.normCandles(c) : []; }

  function std(a) {
    var n = a.length; if (n < 2) return 0;
    var m = 0, i; for (i = 0; i < n; i++) m += a[i]; m /= n;
    var s = 0; for (i = 0; i < n; i++) { var d = a[i] - m; s += d * d; }
    return Math.sqrt(s / (n - 1));
  }
  function percentileRank(arr, value) {
    if (!arr.length) return 50;
    var below = 0, equal = 0;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] < value) below++;
      else if (arr[i] === value) equal++;
    }
    // mid-rank for ties: an all-equal series is the 50th percentile, not 100th
    return Math.round((below + 0.5 * equal) / arr.length * 100);
  }
  function logReturns(closes) {
    var out = [];
    for (var i = 1; i < closes.length; i++) {
      if (closes[i - 1] > 0 && closes[i] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
    }
    return out;
  }
  // Abramowitz-Stegun style normal CDF (max error ~1e-7)
  function normalCdf(z) {
    var t = 1 / (1 + 0.2316419 * Math.abs(z));
    var d = 0.3989423 * Math.exp(-z * z / 2);
    var p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return z > 0 ? 1 - p : p;
  }

  /* ================= 1. SUPPORT / RESISTANCE INTELLIGENCE ================= */
  function pivotList(c, atrV, look) {
    var n = c.length, out = [], i, w = 2;
    var from = Math.max(w, n - (look || 160));
    for (i = from; i < n - w; i++) {
      var hi = c[i].high, lo = c[i].low, isH = true, isL = true;
      for (var j = 1; j <= w; j++) {
        if (c[i - j].high > hi || c[i + j].high > hi) isH = false;
        if (c[i - j].low < lo || c[i + j].low < lo) isL = false;
      }
      // strict on the right edge so a flat top is counted once (cluster merges the rest)
      if (isH && (c[i + 1].high < hi || c[i - 1].high < hi)) out.push({ i: i, price: hi, kind: 'high', vol: c[i].volume || 0 });
      if (isL && (c[i + 1].low > lo || c[i - 1].low > lo)) out.push({ i: i, price: lo, kind: 'low', vol: c[i].volume || 0 });
    }
    return out;
  }

  function swingLevels(candles, opts) {
    opts = opts || {};
    var c = norm(candles), n = c.length;
    if (n < 20) return [];
    var atrArr = AL.atr(c, 14), last = n - 1;
    var atrV = atrArr[last] || (c[last].close * 0.01);
    var tol = atrV * (opts.toleranceAtr || 0.75);
    var piv = pivotList(c, atrV, opts.lookback || 160);
    if (!piv.length) return [];
    piv.sort(function (a, b) { return a.price - b.price; });
    var clusters = [];
    for (var i = 0; i < piv.length; i++) {
      var p = piv[i], cl = clusters[clusters.length - 1];
      if (cl && p.price - cl.avg <= tol) {
        cl.sum += p.price; cl.n++; cl.avg = cl.sum / cl.n;
        cl.min = Math.min(cl.min, p.price); cl.max = Math.max(cl.max, p.price);
        cl.touches.push(p);
        if (cl.volSum) cl.volSum += p.vol;
      } else {
        clusters.push({ sum: p.price, n: 1, avg: p.price, min: p.price, max: p.price, volSum: p.vol || 0, touches: [p] });
      }
    }
    var price = c[last].close;
    var avgVol = 0, vi; for (vi = 0; vi < n; vi++) avgVol += c[vi].volume || 0; avgVol /= n;
    var levels = [];
    for (var k = 0; k < clusters.length; k++) {
      var g = clusters[k];
      var highs = 0, lows = 0;
      for (var t = 0; t < g.touches.length; t++) { if (g.touches[t].kind === 'high') highs++; else lows++; }
      var kind = highs && lows ? 'flip' : (highs ? 'high' : 'low');
      var lastTouch = 0; for (t = 0; t < g.touches.length; t++) if (g.touches[t].i > lastTouch) lastTouch = g.touches[t].i;
      var recency = 1 - (last - lastTouch) / 160; if (recency < 0) recency = 0;
      var avgTouchVol = g.touches.length ? g.volSum / g.touches.length : 0;
      var volBoost = avgVol > 0 ? clamp(avgTouchVol / avgVol, 0, 2.5) / 2.5 : 0.3;
      // Calibrated so only exceptional levels approach 100: touches (max 70)
      // + relative volume (max 14) + recency (max 12) + base 12.
      var strength = Math.round(clamp(12 + Math.min(g.touches.length, 7) * 10 + volBoost * 14 + recency * 12, 0, 100));
      var below = g.avg < price;
      levels.push({
        price: rnd(g.avg, 2), low: rnd(g.min, 2), high: rnd(g.max, 2),
        role: below ? 'support' : 'resistance',
        kind: kind, touches: g.touches.length, strength: strength,
        distPct: rnd((g.avg - price) / price * 100, 2),
        lastTouch: c[lastTouch] ? c[lastTouch].t : null
      });
    }
    levels.sort(function (a, b) { return b.strength - a.strength || Math.abs(a.distPct) - Math.abs(b.distPct); });
    return levels.slice(0, 10);
  }

  function supportResistance(candles, opts) {
    var c = norm(candles), n = c.length;
    if (n < 20) return { ok: false };
    var price = c[n - 1].close;
    var atrArr = AL.atr(c, 14), atrV = atrArr[n - 1] || price * 0.01;
    var levels = swingLevels(c, opts);
    var supports = levels.filter(function (l) { return l.price < price * 0.9985; }).sort(function (a, b) { return b.price - a.price; });
    var resistances = levels.filter(function (l) { return l.price > price * 1.0015; }).sort(function (a, b) { return a.price - b.price; });
    var ns = supports[0] || null, nr = resistances[0] || null;
    var positionPct = null;
    if (ns && nr && nr.price > ns.price) positionPct = Math.round((price - ns.price) / (nr.price - ns.price) * 100);
    var zoneWidth = null;
    if (ns && nr) zoneWidth = rnd((nr.price - ns.price) / atrV, 2); // in ATR units
    return {
      ok: true, price: rnd(price, 2), atr: rnd(atrV, 2),
      nearestSupport: ns, nearestResistance: nr,
      supportDistPct: ns ? rnd((price - ns.price) / price * 100, 2) : null,
      resistanceDistPct: nr ? rnd((nr.price - price) / price * 100, 2) : null,
      positionPct: positionPct, zoneWidthAtr: zoneWidth,
      levels: levels,
      note: 'Levels are clustered swing pivots (ATR tolerance). Strength blends touches, volume and recency.'
    };
  }

  /* ================= 2. VOLATILITY STATE ================= */
  function volatilityState(candles) {
    var c = norm(candles), n = c.length;
    if (n < 20) return { ok: false };
    var closes = c.map(function (k) { return k.close; });
    var price = closes[n - 1];
    var atrArr = AL.atr(c, 14), adxOut = AL.adx(c, 14);
    var atrNow = atrArr[n - 1] || price * 0.01;
    var atrPct = atrNow / price * 100;
    var atrHist = [];
    for (var i = 15; i < n; i++) if (atrArr[i] != null) atrHist.push(atrArr[i] / closes[i] * 100);
    var atrPctile = percentileRank(atrHist, atrPct);

    // Bollinger bandwidth history
    var bwHist = [], sm = AL.sma(closes, 20);
    for (var k = 19; k < n; k++) {
      if (sm[k] == null) continue;
      var seg = closes.slice(k - 19, k + 1), sd = std(seg);
      if (sm[k] > 0) bwHist.push((4 * sd) / sm[k] * 100);
    }
    var bw = bwHist.length ? bwHist[bwHist.length - 1] : 0;
    var bwPctile = percentileRank(bwHist, bw);

    var rets = logReturns(closes).slice(-20);
    var sigmaBar = std(rets);                       // per-bar log stdev
    var realizedVolPct = sigmaBar * Math.sqrt(252) * 100;
    var regime = atrPctile >= 85 ? 'extreme' : atrPctile >= 65 ? 'elevated' : atrPctile <= 25 ? 'compressed' : 'normal';
    // Compression: tight Bollinger bandwidth in a quiet ATR regime, OR ATR at
    // the very bottom of its own history (sustained low-volatility regime
    // keeps ATR percentile low even when bandwidth percentile looks mid-range).
    var squeeze = (bwPctile <= 25 && atrPctile <= 35) || atrPctile <= 8 || bwPctile <= 8;
    var expanding = bwPctile >= 80 || (atrPctile >= 70);
    return {
      ok: true, atr: rnd(atrNow, 2), atrPct: rnd(atrPct, 2), atrPercentile: atrPctile,
      realizedVolPct: rnd(realizedVolPct, 1),
      bandwidthPct: rnd(bw, 2), bandwidthPercentile: bwPctile,
      regime: regime, squeeze: squeeze, expanding: expanding,
      expectedMove: {
        oneAtr: rnd(atrNow, 2),
        oneSigma: rnd(price * sigmaBar, 2),
        twoSigma: rnd(price * sigmaBar * 2, 2),
        range5dSigma: rnd(price * sigmaBar * Math.sqrt(5), 2)
      },
      adx: adxOut.adx[n - 1] != null ? rnd(adxOut.adx[n - 1], 1) : null,
      note: 'ATR% percentile over available history; realised vol from last 20 log-returns (annualised).'
    };
  }

  /* ================= 3. TREND INTELLIGENCE ================= */
  function trendIntelligence(candles) {
    var c = norm(candles), n = c.length;
    if (n < 55) return { ok: false, reason: 'Need at least 55 candles' };
    var closes = c.map(function (k) { return k.close; });
    var last = n - 1, price = closes[last];
    var e20 = AL.ema(closes, 20), e50 = AL.ema(closes, 50), e200 = AL.ema(closes, 200);
    var r = AL.rsi(closes, 14), a = AL.atr(c, 14), ad = AL.adx(c, 14);
    var atrV = a[last] || price * 0.01;
    var kf = AL.kalmanFilter(closes, { q: 0.01, r: 0.1 });
    var kfBack = Math.max(0, last - 5);
    var kSlope = (kf[last] - kf[kfBack]) / price * 100;
    var score = 0;
    // Magnitude-aware alignment: separation is measured in ATR units, so two
    // nearly-touching EMAs in a range contribute ~0 instead of a full +/-25.
    if (e20[last] != null) score += clamp((price - e20[last]) / atrV, -1, 1) * 15;
    if (e20[last] != null && e50[last] != null) score += clamp((e20[last] - e50[last]) / atrV, -1, 1) * 25;
    if (e50[last] != null && e200[last] != null) score += clamp((e50[last] - e200[last]) / atrV, -1, 1) * 20;
    if (kSlope > 0.15) score += 10; else if (kSlope < -0.15) score -= 10;
    var adxV = ad.adx[last], adxBack = ad.adx[Math.max(0, last - 5)];
    var adxSlope = (adxV != null && adxBack != null) ? adxV - adxBack : 0;
    if (adxV != null) {
      var dirBonus = (ad.plusDI[last] != null && ad.minusDI[last] != null && ad.plusDI[last] > ad.minusDI[last]) ? 1 : -1;
      score += dirBonus * clamp(adxV, 0, 50) * 0.4;
    }
    score = clamp(score, -100, 100);
    var st = AL.marketStructure(c);
    if (st.trend === 'uptrend') score = clamp(score + 10, -100, 100);
    else if (st.trend === 'downtrend') score = clamp(score - 10, -100, 100);
    var label = score >= 50 ? 'strong-up' : score >= 20 ? 'up' : score <= -50 ? 'strong-down' : score <= -20 ? 'down' : 'range';
    var rsiV = r[last] != null ? r[last] : 50;
    var ext = (price - (e20[last] || price)) / atrV;   // extension from EMA20 in ATR
    var exhaustion = [];
    if (rsiV >= 75 && ext >= 2.2) exhaustion.push('overbought-extended');
    if (rsiV <= 25 && ext <= -2.2) exhaustion.push('oversold-extended');
    if (ext >= 3) exhaustion.push('far-above-ema20');
    if (ext <= -3) exhaustion.push('far-below-ema20');
    var div = AL.detectDivergence(c);
    if (div.type === 'bearish') exhaustion.push('bearish-RSI-divergence');
    if (div.type === 'bullish') exhaustion.push('bullish-RSI-divergence');
    // volume climax: spike vs average on a wide bar
    var vAvg = 0, i; for (i = Math.max(0, n - 21); i < n - 1; i++) vAvg += c[i].volume || 0; vAvg /= Math.max(1, Math.min(20, n - 1));
    var volSpike = vAvg > 0 && (c[last].volume || 0) > vAvg * 2;
    if (volSpike) exhaustion.push('volume-spike');
    return {
      ok: true, score: Math.round(score), strength: Math.round(Math.abs(score)), label: label,
      price: rnd(price, 2),
      ema20: e20[last] != null ? rnd(e20[last], 2) : null,
      ema50: e50[last] != null ? rnd(e50[last], 2) : null,
      ema200: e200[last] != null ? rnd(e200[last], 2) : null,
      adx: adxV != null ? rnd(adxV, 1) : null, adxSlope: rnd(adxSlope, 2),
      plusDI: ad.plusDI[last] != null ? rnd(ad.plusDI[last], 1) : null,
      minusDI: ad.minusDI[last] != null ? rnd(ad.minusDI[last], 1) : null,
      kalmanSlopePct: rnd(kSlope, 3),
      extensionAtr: rnd(ext, 2),
      structure: st.trend, rsi: rnd(rsiV, 1),
      hurst: (function () { var h = AL.hurstOf(c); return h == null ? null : rnd(h, 3); })(),
      exhaustion: exhaustion,
      note: 'EMA alignment + ADX direction + Kalman slope + market structure, scored -100..+100.'
    };
  }

  /* ================= 4. LIQUIDITY MAPPER (FVG + EQUAL POOLS) ================= */
  function liquidityZones(candles, opts) {
    opts = opts || {};
    var c = norm(candles), n = c.length;
    if (n < 10) return { ok: false, unmitigated: [], pools: [] };
    var atrArr = AL.atr(c, 14), price = c[n - 1].close, atrV = atrArr[n - 1] || price * 0.01;
    var gaps = [];
    for (var i = 2; i < n; i++) {
      var a = c[i - 2], b = c[i];
      // bullish FVG: low of bar i above high of bar i-2
      if (b.low > a.high) gaps.push({ type: 'bullish', low: a.high, high: b.low, mid: (a.high + b.low) / 2, idx: i, t: b.t });
      // bearish FVG: high of bar i below low of bar i-2
      else if (b.high < a.low) gaps.push({ type: 'bearish', low: b.high, high: a.low, mid: (b.high + a.low) / 2, idx: i, t: b.t });
    }
    var live = [];
    for (var g = 0; g < gaps.length; g++) {
      var z = gaps[g], touched = false, filled = false;
      for (var k = z.idx + 1; k < n; k++) {
        if (z.type === 'bullish') {
          if (c[k].low <= z.mid) touched = true;
          if (c[k].close < z.low) { filled = true; break; }       // closed through the gap
        } else {
          if (c[k].high >= z.mid) touched = true;
          if (c[k].close > z.high) { filled = true; break; }
        }
      }
      if (!filled) {
        var dist = (z.type === 'bullish') ? (price - z.high) / price * 100 : (z.low - price) / price * 100;
        live.push({ type: z.type, low: rnd(z.low, 2), high: rnd(z.high, 2), mid: rnd(z.mid, 2), sizeAtr: rnd((z.high - z.low) / atrV, 2), touched: touched, ageBars: n - 1 - z.idx, distPct: rnd(dist, 2) });
      }
    }
    live.sort(function (a, b) { return Math.abs(a.distPct) - Math.abs(b.distPct); });
    var unmitigated = live.slice(0, 6);

    // equal highs / lows pools (resting liquidity)
    var piv = pivotList(c, atrV, 120);
    var pools = [];
    var highs = piv.filter(function (p) { return p.kind === 'high'; }).slice(-12);
    var lows = piv.filter(function (p) { return p.kind === 'low'; }).slice(-12);
    function findPairs(list, side) {
      var seen = {};
      for (var x = 0; x < list.length; x++) {
        for (var y = x + 1; y < list.length; y++) {
          if (Math.abs(list[x].price - list[y].price) <= atrV * 0.25) {
            var lvl = side === 'highs' ? Math.max(list[x].price, list[y].price) : Math.min(list[x].price, list[y].price);
            var key = side + ':' + rnd(lvl, 2);
            if (seen[key]) continue;
            seen[key] = true;
            pools.push({ side: side, level: rnd(lvl, 2), distPct: rnd((lvl - price) / price * 100, 2), note: side === 'highs' ? 'Buy-side liquidity resting above equal highs' : 'Sell-side liquidity resting below equal lows' });
          }
        }
      }
    }
    findPairs(highs, 'highs'); findPairs(lows, 'lows');
    pools.sort(function (a, b) { return Math.abs(a.distPct) - Math.abs(b.distPct); });
    return { ok: true, unmitigated: unmitigated, pools: pools.slice(0, 5), note: 'Unmitigated Fair Value Gaps and equal-high/low pools act as price magnets; gaps fill when a bar closes through them.' };
  }

  /* ================= 5. PRICE ACTION READER ================= */
  function priceActionRead(candles) {
    var c = norm(candles), n = c.length;
    if (n < 3) return { ok: false, patterns: [] };
    var a = AL.atr(c, 14), last = n - 1, k = c[last], prev = c[last - 1];
    var atrV = a[last] || k.close * 0.01;
    var body = Math.abs(k.close - k.open), range = Math.max(k.high - k.low, 1e-9);
    var upper = k.high - Math.max(k.open, k.close), lower = Math.min(k.open, k.close) - k.low;
    var bull = k.close >= k.open;
    var clv = (k.close - k.low) / range;             // 0 = closed at low, 1 = closed at high
    var patterns = [];
    function p(name, dir, strength, detail) { patterns.push({ name: name, bias: dir, strength: strength, detail: detail }); }
    var prevBull = prev.close >= prev.open, prevBody = Math.abs(prev.close - prev.open);
    if (bull && !prevBull && k.close >= prev.open && k.open <= prev.close && body > prevBody * 1.05) p('Bullish engulfing', 'bullish', 65, 'Current body engulfs the prior down candle');
    if (!bull && prevBull && k.close <= prev.open && k.open >= prev.close && body > prevBody * 1.05) p('Bearish engulfing', 'bearish', 65, 'Current body engulfs the prior up candle');
    if (body / range <= 0.1) p('Doji', 'neutral', 35, 'Indecision: open and close are almost equal');
    if (body / range >= 0.85 && range >= atrV * 1.3) p(bull ? 'Bullish marubozu' : 'Bearish marubozu', bull ? 'bullish' : 'bearish', 60, 'Wide-bodied candle with almost no wicks');
    if (lower >= body * 2 && upper <= body * 1.1 && range >= atrV * 1.2) p(bull ? 'Hammer' : 'Shooting star', bull ? 'bullish' : 'bearish', 55, 'Long lower wick rejection');
    else if (upper >= body * 2 && lower <= body * 1.1 && range >= atrV * 1.2) p('Shooting star', 'bearish', 55, 'Long upper wick rejection');
    if (k.high <= prev.high && k.low >= prev.low) p('Inside bar', 'neutral', 40, 'Compression inside the prior bar — breakout watch');
    if (range > atrV * 1.8) p('Wide-range bar', bull ? 'bullish' : 'bearish', 50, 'Range ' + rnd(range / atrV, 1) + '× ATR — expansion');
    // pressure over last 5 bars (volume weighted close location)
    var sumW = 0, sumC = 0;
    for (var i = Math.max(0, n - 5); i < n; i++) {
      var rr = Math.max(c[i].high - c[i].low, 1e-9), cc = (c[i].close - c[i].low) / rr, w = ((c[i].volume || 0) > 0 ? c[i].volume : 1);
      sumC += cc * w; sumW += w;
    }
    var pressure = sumW > 0 ? clamp((sumC / sumW) * 2 - 1, -1, 1) : 0;   // -1..+1
    // effort vs result
    var vAvgPrev = 0, cnt = 0;
    for (i = Math.max(0, n - 24); i < n - 3; i++) { vAvgPrev += c[i].volume || 0; cnt++; }
    vAvgPrev = cnt ? vAvgPrev / cnt : 0;
    var vLast3 = 0; for (i = Math.max(0, n - 3); i < n; i++) vLast3 += c[i].volume || 0;
    vLast3 /= Math.min(3, n);
    var chg3 = (k.close - c[Math.max(0, n - 4)].close) / atrV;
    var effort = vAvgPrev > 0 ? vLast3 / vAvgPrev : 1;
    var read = 'balanced';
    if (effort >= 1.5 && Math.abs(chg3) < 0.6) read = 'absorption';
    else if (effort >= 1.4 && Math.abs(chg3) >= 1.2) read = 'expansion';
    else if (effort < 0.7) read = 'low-participation';
    return {
      ok: true, patterns: patterns, clv: rnd(clv, 2), pressure: rnd(pressure, 2),
      pressureLabel: pressure > 0.25 ? 'buyers in control' : pressure < -0.25 ? 'sellers in control' : 'balanced',
      effort: rnd(effort, 2), effortRead: read, closeChangeAtr3: rnd(chg3, 2),
      bodyPctOfRange: rnd(body / range * 100, 0),
      note: 'Candlestick structure on the last bars. Confirm with volume and the level it forms at.'
    };
  }

  /* ================= 6. SCENARIO MAP (statistical, not a forecast) ================= */
  function scenarioMap(candles, opts) {
    opts = opts || {};
    var c = norm(candles), n = c.length;
    if (n < 30) return { ok: false };
    var closes = c.map(function (k) { return k.close; }), price = closes[n - 1];
    var rets = logReturns(closes);
    var recent = rets.slice(-20);
    var sigmaBar = std(recent) || 0.0001;
    var look = Math.min(60, rets.length);
    var meanRet = 0, i;
    for (i = rets.length - look; i < rets.length; i++) meanRet += rets[i];
    meanRet /= look;
    var drift = meanRet * 0.5;                       // half-life damped drift (no trend extrapolation)
    var h = opts.horizon || 5;
    var sigH = sigmaBar * Math.sqrt(h), drH = drift * h;
    var pUp = 1 - normalCdf((0 - drH) / sigH);
    pUp = clamp(pUp, 0.05, 0.95);
    var hi1 = price * Math.exp(drH + sigH), lo1 = price * Math.exp(drH - sigH);
    var hi2 = price * Math.exp(drH + 2 * sigH), lo2 = price * Math.exp(drH - 2 * sigH);
    var h20 = 20, sig20 = sigmaBar * Math.sqrt(h20), dr20 = drift * h20;
    var hi20 = price * Math.exp(dr20 + sig20), lo20 = price * Math.exp(dr20 - sig20);
    var skew = pUp > 0.58 ? 'bullish-skew' : pUp < 0.42 ? 'bearish-skew' : 'balanced';
    return {
      ok: true, horizonBars: h, upProbabilityPct: rnd(pUp * 100, 1), downProbabilityPct: rnd((1 - pUp) * 100, 1),
      skew: skew,
      bars: { h5: { high1: rnd(hi1, 2), low1: rnd(lo1, 2), high2: rnd(hi2, 2), low2: rnd(lo2, 2) }, h20: { high1: rnd(hi20, 2), low1: rnd(lo20, 2) } },
      sigmaBarPct: rnd(sigmaBar * 100, 2), driftPctPerBar: rnd(drift * 100, 3),
      expectedMove5Pct: rnd((Math.exp(sigH) - 1) * 100, 2),
      note: 'Normal-approximation probability from recent realised volatility and damped drift. A statistical map, NOT a prediction.'
    };
  }

  /* ================= 7. SMART PLAN (decision support) ================= */
  function smartPlan(candles, opts) {
    opts = opts || {};
    var c = norm(candles), n = c.length;
    if (n < 55) return { ok: false, noTrade: true, side: 'WAIT', reason: 'Need at least 55 candles' };
    var closes = c.map(function (k) { return k.close; }), price = closes[n - 1];
    var fusion = AL.signalFusion(c, opts);
    var ti = trendIntelligence(c);
    var vol = volatilityState(c);
    var sr = supportResistance(c, opts);
    var st = AL.marketStructure(c);
    var atrV = vol.atr || price * 0.01;
    var capital = Math.max(1000, Number(opts.capital) || 100000);
    var riskPct = clamp(Number(opts.riskPct) || 1, 0.1, 2);   // hard cap 2% (safety rule)
    var minRR = opts.minRR == null ? 1.5 : Number(opts.minRR);

    var side = fusion.signal;
    var reasons = [], warnings = [];
    if (side === 'NEUTRAL') {
      if (ti && ti.ok && Math.abs(ti.score) >= 45) {
        side = ti.score > 0 ? 'BUY' : 'SELL';
        warnings.push('Signal fusion is neutral — direction taken from trend intelligence only.');
      } else {
        return {
          ok: true, noTrade: true, side: 'WAIT', price: rnd(price, 2), conviction: 0,
          reason: 'No directional edge: signal fusion is neutral and trend strength is weak. Wait for a confirmed break or pullback.',
          warnings: ['Wait setups are valid decisions too — no trade is recommended right now.'],
          note: 'Decision support only. No order is placed.'
        };
      }
    }
    var dir = side === 'BUY' ? 1 : -1;
    var level = dir > 0 ? sr.nearestSupport : sr.nearestResistance;

    // Structural stop: beyond the protected swing, else beyond nearest level, else 1.5 ATR
    var swing = dir > 0 ? st.lastLow : st.lastHigh;
    var riskPerShare;
    if (swing != null && (dir > 0 ? swing < price : swing > price)) {
      riskPerShare = Math.abs(price - swing) + 0.25 * atrV;
    } else if (level && (dir > 0 ? level.price < price : level.price > price)) {
      riskPerShare = Math.abs(price - level.price) + 0.3 * atrV;
    } else {
      riskPerShare = 1.5 * atrV;
    }
    riskPerShare = clamp(riskPerShare, 0.4 * atrV, 4.5 * atrV);
    var stop = dir > 0 ? price - riskPerShare : price + riskPerShare;

    // Entry zone: small pullback window rather than a single magic number
    var ezLo = dir > 0 ? price - 0.35 * atrV : price;
    var ezHi = dir > 0 ? price : price + 0.35 * atrV;
    var entry = price;

    var t1 = entry + dir * riskPerShare * 1.0;
    var t2 = entry + dir * riskPerShare * 2.0;
    var t3 = entry + dir * riskPerShare * 3.0;

    // Room to the overhead level (resistance for BUY, support for SELL)
    var ahead = dir > 0 ? sr.nearestResistance : sr.nearestSupport;
    var roomR = null;
    if (ahead && (dir > 0 ? ahead.price > entry : ahead.price < entry)) roomR = Math.abs(ahead.price - entry) / riskPerShare;

    // Position sizing — NO leverage: qty can never exceed what the capital buys.
    var riskAmount = capital * riskPct / 100;
    var qtyRisk = Math.floor(riskAmount / riskPerShare);
    var qtyCap = Math.floor(capital / entry);
    var qty = Math.max(0, Math.min(qtyRisk, qtyCap));
    var actualRisk = qty * riskPerShare;
    var positionValue = qty * entry;

    // Conviction
    var conf = fusion.confidence || 0;
    if (ti && ti.ok) conf = conf * 0.75 + clamp(ti.strength, 0, 100) * 0.25;
    if (roomR != null && roomR < 1.0) { warnings.push('Nearest ' + (dir > 0 ? 'resistance' : 'support') + ' is only ' + rnd(roomR, 2) + 'R away — limited room.'); conf -= 12; }
    if (vol && vol.regime === 'extreme') { warnings.push('Extreme volatility: ATR is in the top ' + (100 - vol.atrPercentile) + '% of history — reduce size or wait.'); conf -= 10; }
    if (dir < 0 && ti && ti.label === 'strong-up') { warnings.push('Counter-trend SELL against a strong uptrend.'); conf -= 12; }
    if (dir > 0 && ti && ti.label === 'strong-down') { warnings.push('Counter-trend BUY against a strong downtrend.'); conf -= 12; }
    if (ti && ti.exhaustion && ti.exhaustion.length) warnings.push('Exhaustion flags: ' + ti.exhaustion.join(', '));
    if (vol && vol.squeeze) warnings.push('Volatility squeeze — breakout may expand range quickly; widen stop cautiously.');
    conf = Math.round(clamp(conf, 0, 95));

    // Reasons
    var fs = fusion.factors || [], i;
    for (i = 0; i < fs.length; i++) {
      if (dir > 0 && fs[i].score > 8 && reasons.length < 4) reasons.push('+' + fs[i].name + ': ' + (fs[i].note || fs[i].score));
      if (dir < 0 && fs[i].score < -8 && reasons.length < 4) reasons.push('+' + fs[i].name + ': ' + (fs[i].note || fs[i].score));
    }
    if (reasons.length < 2) reasons.push((dir > 0 ? 'Bullish' : 'Bearish') + ' signal fusion at ' + fusion.confidence + '% confidence');

    var noTrade = false, why = '';
    if (roomR != null && roomR < 0.6) { noTrade = true; why = 'Price is sitting right under the next ' + (dir > 0 ? 'resistance' : 'support') + ' — wait for a break or a pullback.'; }
    else if (conf < 40) { noTrade = true; why = 'Conviction too low after warnings — not a clean setup.'; }

    return {
      ok: true, noTrade: noTrade, side: noTrade ? 'WAIT' : side, plannedSide: side,
      reason: noTrade ? why : null,
      price: rnd(price, 2), entry: rnd(entry, 2), entryZone: [rnd(ezLo, 2), rnd(ezHi, 2)],
      stop: rnd(stop, 2), riskPerShare: rnd(riskPerShare, 2),
      targets: [rnd(t1, 2), rnd(t2, 2), rnd(t3, 2)],
      rr: rnd(2.0, 2),
      aheadLevel: ahead ? { price: ahead.price, role: ahead.role, strength: ahead.strength } : null,
      roomR: roomR == null ? null : rnd(roomR, 2),
      capital: capital, riskPct: riskPct, riskAmount: rnd(riskAmount, 0),
      qty: qty, actualRisk: rnd(actualRisk, 0), positionValue: rnd(positionValue, 0),
      conviction: conf, reasons: reasons.slice(0, 4), warnings: warnings.slice(0, 5),
      invalidation: dir > 0 ? ('Close below ' + rnd(stop, 2) + ' invalidates the bullish setup') : ('Close above ' + rnd(stop, 2) + ' invalidates the bearish setup'),
      note: 'Decision support only — entry zone / stop / targets are ATR + structure based. No leverage, risk capped at ' + riskPct + '% (max 2%), position value never exceeds capital. No order is placed.'
    };
  }

  /* ================= 8. DECISION BRIEF ================= */
  function decisionBrief(candles, opts) {
    var c = norm(candles), n = c.length;
    if (n < 30) return { ok: false, reason: 'Need at least 30 candles' };
    var fusion = AL.signalFusion(c, opts), ti = trendIntelligence(c), vol = volatilityState(c), sr = supportResistance(c, opts), liq = liquidityZones(c, opts), pa = priceActionRead(c), sc = scenarioMap(c, opts), plan = smartPlan(c, opts);
    var vp = AL.volumeProfile(c), price = c[n - 1].close;
    var reasonsFor = [], reasonsAgainst = [], fs = fusion.factors || [], i;
    for (i = 0; i < fs.length; i++) {
      var f = fs[i];
      if (f.score > 10) reasonsFor.push(f.name + ' (' + f.note + ')');
      if (f.score < -10) reasonsAgainst.push(f.name + ' (' + f.note + ')');
    }
    if (ti && ti.ok && ti.exhaustion && ti.exhaustion.length) reasonsAgainst.push('Exhaustion: ' + ti.exhaustion.join(', '));
    var whatChanges = [];
    if (sr && sr.ok) {
      if (sr.nearestSupport) whatChanges.push('A close below support ' + sr.nearestSupport.price + ' weakens the bullish case; next support ' + (sr.levels.filter(function (l) { return l.price < sr.nearestSupport.price; }).sort(function (a, b) { return b.price - a.price; })[0] || {}).price + '.');
      if (sr.nearestResistance) whatChanges.push('A close above resistance ' + sr.nearestResistance.price + ' opens the next leg higher.');
    }
    if (vol && vol.squeeze) whatChanges.push('Bollinger squeeze: a range expansion out of compression often starts the next directional move.');
    var summary = '';
    if (ti && ti.ok) summary += 'Trend: ' + ti.label.replace('-', ' ') + ' (score ' + ti.score + (ti.adx != null ? ', ADX ' + ti.adx : '') + '). ';
    summary += 'Signal fusion: ' + fusion.signal + ' ' + fusion.confidence + '% (score ' + fusion.score + '). ';
    if (sr && sr.ok) summary += 'Price sits ' + (sr.positionPct == null ? 'between clustered levels' : sr.positionPct + '% of the ' + sr.nearestSupport.price + '–' + sr.nearestResistance.price + ' zone') + '. ';
    if (plan && plan.ok) summary += plan.noTrade ? 'Plan: WAIT — ' + plan.reason : 'Plan: ' + plan.side + ' setup, stop ' + plan.stop + ', targets ' + plan.targets.join(' / ') + ' (R/R 2.0).';
    return {
      ok: true, price: rnd(price, 2),
      action: plan && plan.ok && !plan.noTrade ? plan.side + ' setup' : 'WAIT',
      conviction: plan && plan.ok ? plan.conviction : 0,
      summary: summary.trim(),
      reasonsFor: reasonsFor.slice(0, 5), reasonsAgainst: reasonsAgainst.slice(0, 5), whatChanges: whatChanges,
      keyLevels: {
        support: sr && sr.ok && sr.nearestSupport ? sr.nearestSupport.price : null,
        resistance: sr && sr.ok && sr.nearestResistance ? sr.nearestResistance.price : null,
        poc: vp ? rnd(vp.poc, 2) : null, vah: vp ? rnd(vp.vah, 2) : null, val: vp ? rnd(vp.val, 2) : null,
        stop: plan && plan.ok && !plan.noTrade ? plan.stop : null
      },
      trend: ti, volatility: vol, levels: sr, liquidity: liq, priceAction: pa, scenarios: sc, plan: plan, fusion: fusion,
      note: 'Decision support generated from real candle data. Probabilistic, not certain. Not investment advice. No orders are placed automatically.'
    };
  }

  /* ================= UI PANEL (browser only) ================= */
  function mount() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (document.getElementById('ddPanel')) return;
    var host = document.getElementById('alphaLabHost');
    if (!host) {
      var cip = document.getElementById('chartIntelPanel');
      if (!cip || !cip.parentNode) return;
      host = document.createElement('div'); host.id = 'alphaLabHost';
      cip.parentNode.insertBefore(host, cip.nextSibling);
    }
    var wrap = document.createElement('div');
    wrap.id = 'ddPanel';
    wrap.style.cssText = 'margin-top:10px;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--pnl);color:var(--tx);font-size:12px;';
    wrap.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">' +
        '<span style="font-weight:700;color:var(--acc);">🧠 AI Decision Desk</span>' +
        '<span id="ddHead" style="display:flex;align-items:center;gap:8px;font-size:11px;"></span>' +
        '<button id="ddRefresh" type="button" style="background:var(--pnl2);color:var(--tx);border:1px solid var(--line);border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;">Refresh</button>' +
      '</div>' +
      '<div id="ddBrief" style="margin-bottom:8px;"></div>' +
      '<div id="ddGrid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;"></div>' +
      '<div id="ddNote" style="margin-top:8px;font-size:10px;color:var(--mut);"></div>';
    host.appendChild(wrap);
    var btn = document.getElementById('ddRefresh');
    if (btn) btn.addEventListener('click', function () { render(true); });
    render(true);
    var lastView = (document.body && document.body.dataset && document.body.dataset.view) || '';
    var timer = setInterval(function () {
      var v = (document.body && document.body.dataset && document.body.dataset.view) || '';
      if (v === 'chart') render(lastView !== 'chart');
      lastView = v;
    }, 5000);
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  var _sig = '';
  function card(title, inner) {
    return '<div style="padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);">' +
      '<div style="font-size:10px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px;">' + title + '</div>' +
      '<div style="font-size:12px;line-height:1.5;">' + inner + '</div></div>';
  }
  function kv(k, v, col) { return '<div style="display:flex;justify-content:space-between;gap:8px;"><span style="color:var(--mut);">' + k + '</span><span style="font-weight:700;' + (col ? 'color:' + col + ';' : '') + 'text-align:right;">' + v + '</span></div>'; }
  function fmt(v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); }

  function readCandles() {
    try {
      var S = window.S; if (!S) return null;
      var raw = S.analysis && S.analysis.chart && S.analysis.chart.candles;
      if (Array.isArray(raw) && raw.length >= 30) return raw;
      if (S.candleSeries && S.candleSeries.data) { var d = S.candleSeries.data(); if (d && d.length >= 30) return d; }
    } catch (e) {}
    return null;
  }

  function render(force) {
    var briefEl = document.getElementById('ddBrief'), grid = document.getElementById('ddGrid'), head = document.getElementById('ddHead'), note = document.getElementById('ddNote');
    if (!briefEl || !grid) return;
    var data = readCandles();
    if (!data) { if (force) { briefEl.innerHTML = '<div style="color:var(--mut);">Open a chart to generate the decision brief…</div>'; grid.innerHTML = ''; } return; }
    var a = window.S && window.S.analysis;
    var lastC = data[data.length - 1];
    var sig = (a && a.symbol || '') + '|' + (a && a.timeframe || '') + '|' + data.length + '|' + (lastC ? lastC.close : '') + '|' + (lastC ? lastC.time : '');
    if (!force && sig === _sig) return;
    var b;
    try { b = decisionBrief(data); } catch (e) { briefEl.innerHTML = '<div style="color:var(--mut);">Decision Desk error: ' + esc(e && e.message || e) + '</div>'; return; }
    if (!b || !b.ok) { briefEl.innerHTML = '<div style="color:var(--mut);">' + esc((b && b.reason) || 'Not enough data') + '</div>'; grid.innerHTML = ''; return; }
    _sig = sig;
    var plan = b.plan, ti = b.trend, vol = b.volatility, lv = b.levels, liq = b.liquidity, pa = b.priceAction, sc = b.scenarios, f = b.fusion;
    var buy = b.action.indexOf('BUY') === 0, sell = b.action.indexOf('SELL') === 0;
    var acol = buy ? 'var(--grn)' : sell ? 'var(--red)' : 'var(--mut)';
    if (head) head.innerHTML = '<span style="font-size:10px;color:var(--mut);">' + esc(a && a.symbol || '') + ' · ' + esc(a && a.timeframeLabel || a && a.timeframe || '') + '</span><span style="font-weight:800;color:' + acol + ';">' + esc(b.action) + (b.conviction ? ' · ' + b.conviction + '%' : '') + '</span>';
    var bf = '';
    bf += '<div style="padding:9px;border:1px solid var(--line);border-left:4px solid ' + acol + ';border-radius:6px;background:var(--pnl2);">';
    bf += '<div style="font-weight:700;margin-bottom:4px;color:' + acol + ';">' + esc(b.action) + ' · conviction ' + b.conviction + '%</div>';
    bf += '<div style="font-size:12px;line-height:1.5;">' + esc(b.summary) + '</div>';
    if (b.reasonsFor.length || b.reasonsAgainst.length) {
      bf += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px;margin-top:6px;font-size:11px;">';
      if (b.reasonsFor.length) bf += '<div><b style="color:var(--grn);">Supporting</b><ul style="margin:3px 0 0 16px;padding:0;">' + b.reasonsFor.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
      if (b.reasonsAgainst.length) bf += '<div><b style="color:var(--red);">Risk / opposing</b><ul style="margin:3px 0 0 16px;padding:0;">' + b.reasonsAgainst.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
      bf += '</div>';
    }
    if (b.whatChanges.length) bf += '<div style="margin-top:6px;font-size:11px;color:var(--mut);"><b>What changes the view:</b> ' + b.whatChanges.map(esc).join(' ') + '</div>';
    bf += '</div>';
    briefEl.innerHTML = bf;

    var h = '';
    // Smart plan
    if (plan && plan.ok) {
      if (plan.noTrade) {
        h += card('Smart Plan', '<div style="font-weight:700;color:var(--mut);">WAIT — no clean setup</div><div style="font-size:11px;color:var(--mut);margin-top:3px;">' + esc(plan.reason || '') + '</div>' +
          (plan.warnings && plan.warnings.length ? '<div style="font-size:11px;color:var(--red);margin-top:4px;">' + plan.warnings.map(esc).join('<br>') + '</div>' : ''));
      } else {
        var pc = plan.side === 'BUY' ? 'var(--grn)' : 'var(--red)';
        var ph = kv('Side', '<span style="color:' + pc + ';">' + plan.side + '</span> (' + plan.conviction + '%)');
        ph += kv('Entry zone', plan.entryZone[0] + ' – ' + plan.entryZone[1]);
        ph += kv('Stop (invalidation)', plan.stop, 'var(--red)');
        ph += kv('Targets 1R / 2R / 3R', plan.targets.join(' / '));
        ph += kv('Risk per share', plan.riskPerShare);
        ph += kv('R/R (to 2R)', plan.rr);
        ph += kv('Room to next level', plan.roomR == null ? '—' : plan.roomR + 'R');
        ph += kv('Qty (₹' + plan.capital + ' · ' + plan.riskPct + '% risk)', plan.qty + ' sh · risk ₹' + fmt(plan.actualRisk, 0));
        ph += kv('Position value (no leverage)', '₹' + fmt(plan.positionValue, 0) + ' (≤ capital)');
        if (plan.reasons && plan.reasons.length) ph += '<div style="margin-top:5px;font-size:11px;color:var(--mut);">' + plan.reasons.map(function (x) { return '• ' + esc(x); }).join('<br>') + '</div>';
        if (plan.warnings && plan.warnings.length) ph += '<div style="margin-top:5px;font-size:11px;color:var(--red);">⚠ ' + plan.warnings.map(esc).join('<br>⚠ ') + '</div>';
        h += card('Smart Plan — ' + plan.side, ph);

        // Independent position-size cross-check via RiskEngine (research only)
        if (window.RiskEngine && plan.entry > 0 && plan.stop > 0) {
          var re = window.RiskEngine;
          var cross = re.calculatePositionSize({
            equity: plan.capital, riskPercent: plan.riskPct, entry: plan.entry,
            stopLoss: plan.stop, target: plan.targets && plan.targets[0] ? plan.targets[0] : plan.entry,
            maxPositionPercent: 10
          });
          if (!cross.error) {
            var match = Math.abs(cross.shares - plan.qty) <= Math.max(1, plan.qty * 0.02);
            h += card('Position Size Cross-Check (RiskEngine)', '<table style="width:100%;font-size:11px;border-collapse:collapse;">' +
              '<tr><td style="padding:2px 4px;color:var(--mut);">Shares (RiskEngine)</td><td style="padding:2px 4px;font-weight:700;text-align:right;">' + cross.shares + '</td></tr>' +
              '<tr><td style="padding:2px 4px;color:var(--mut);">Shares (Desk plan)</td><td style="padding:2px 4px;font-weight:700;text-align:right;">' + plan.qty + '</td></tr>' +
              '<tr><td style="padding:2px 4px;color:var(--mut);">Risk amount</td><td style="padding:2px 4px;font-weight:700;text-align:right;">₹' + fmt(cross.riskAmount, 0) + '</td></tr>' +
              '<tr><td style="padding:2px 4px;color:var(--mut);">Position value</td><td style="padding:2px 4px;font-weight:700;text-align:right;">₹' + fmt(cross.positionValue, 0) + '</td></tr>' +
              '<tr><td style="padding:2px 4px;color:var(--mut);">R/R (target)</td><td style="padding:2px 4px;font-weight:700;text-align:right;">' + (cross.riskReward || 0).toFixed(2) + '</td></tr>' +
              '<tr><td style="padding:2px 4px;color:' + (match ? 'var(--grn)' : 'var(--org)') + ';font-weight:700;">Match with desk plan</td><td style="padding:2px 4px;text-align:right;">' + (match ? '✓ within 2%' : '✚ differs') + '</td></tr>' +
              '</table><div style="font-size:10px;color:var(--mut);margin-top:3px;">Independent RiskEngine calculation — no leverage, risk capped at ' + plan.riskPct + '%. Research only, not an order.</div>');
          }
        }
      }
    }
    // S/R
    if (lv && lv.ok) {
      var sh = '';
      if (lv.nearestResistance) sh += kv('Nearest resistance', lv.nearestResistance.price + ' (' + fmt(lv.resistanceDistPct, 2) + '%)', 'var(--red)');
      if (lv.nearestSupport) sh += kv('Nearest support', lv.nearestSupport.price + ' (' + fmt(lv.supportDistPct, 2) + '%)', 'var(--grn)');
      if (lv.positionPct != null) sh += kv('Position in zone', lv.positionPct + '%', lv.positionPct > 75 ? 'var(--red)' : lv.positionPct < 25 ? 'var(--grn)' : '');
      var lvlRows = (lv.levels || []).slice(0, 6).map(function (l) {
        var c2 = l.role === 'support' ? 'var(--grn)' : 'var(--red)';
        return '<div style="display:flex;justify-content:space-between;gap:6px;font-size:11px;padding:2px 0;border-top:1px solid var(--line);"><span style="color:' + c2 + ';font-weight:700;">' + l.price + '</span><span style="color:var(--mut);">' + l.role + ' · ' + l.touches + '× · ' + l.strength + '%</span></div>';
      }).join('');
      sh += '<div style="margin-top:5px;">' + lvlRows + '</div>';
      h += card('Support & Resistance', sh);
    }
    // Volatility
    if (vol && vol.ok) {
      var vh = kv('Regime', vol.regime, vol.regime === 'extreme' || vol.regime === 'elevated' ? 'var(--red)' : vol.regime === 'compressed' ? 'var(--blue)' : '');
      vh += kv('ATR', vol.atr + ' (' + vol.atrPct + '% of price)');
      vh += kv('ATR percentile', vol.atrPercentile + '%');
      vh += kv('Realised vol (ann.)', vol.realizedVolPct + '%');
      vh += kv('Bollinger bandwidth', vol.bandwidthPct + '% (' + vol.bandwidthPercentile + 'th pct)');
      vh += kv('Squeeze', vol.squeeze ? 'YES — compression' : vol.expanding ? 'Expanding' : 'No');
      vh += kv('Expected move (±1σ, 1 bar)', '±' + vol.expectedMove.oneSigma);
      vh += kv('5-bar ±1σ range', '±' + vol.expectedMove.range5dSigma);
      h += card('Volatility Intelligence', vh);
    }
    // Trend
    if (ti && ti.ok) {
      var tcol = ti.score > 15 ? 'var(--grn)' : ti.score < -15 ? 'var(--red)' : 'var(--mut)';
      var th = kv('Trend', ti.label + ' · ' + ti.score, tcol);
      th += kv('ADX / slope', (ti.adx == null ? '—' : ti.adx) + (ti.adx != null ? ' (' + ti.adxSlope + ')' : ''));
      th += kv('DI+ / DI−', (ti.plusDI == null ? '—' : ti.plusDI) + ' / ' + (ti.minusDI == null ? '—' : ti.minusDI));
      th += kv('EMA 20 / 50 / 200', (ti.ema20 == null ? '—' : ti.ema20) + ' / ' + (ti.ema50 == null ? '—' : ti.ema50) + ' / ' + (ti.ema200 == null ? '—' : ti.ema200));
      th += kv('Kalman slope', ti.kalmanSlopePct + '%');
      th += kv('Structure / Hurst', ti.structure + (ti.hurst == null ? '' : ' / ' + ti.hurst));
      th += kv('Extension from EMA20', ti.extensionAtr + ' ATR');
      th += kv('Exhaustion flags', ti.exhaustion && ti.exhaustion.length ? ti.exhaustion.join(', ') : 'none', ti.exhaustion && ti.exhaustion.length ? 'var(--red)' : '');
      h += card('Trend Intelligence', th);
    }
    // Liquidity
    if (liq && liq.ok) {
      var lh = '';
      var uz = (liq.unmitigated || []).slice(0, 4).map(function (z) {
        var zc = z.type === 'bullish' ? 'var(--grn)' : 'var(--red)';
        return '<div style="display:flex;justify-content:space-between;gap:6px;font-size:11px;padding:2px 0;border-top:1px solid var(--line);"><span style="color:' + zc + ';font-weight:700;">' + (z.type === 'bullish' ? 'Bull FVG' : 'Bear FVG') + ' ' + z.low + '–' + z.high + '</span><span style="color:var(--mut);">' + z.sizeAtr + ' ATR · ' + z.distPct + '%' + (z.touched ? ' · touched' : '') + '</span></div>';
      }).join('');
      lh += uz || '<div style="color:var(--mut);font-size:11px;">No unmitigated gap in recent history.</div>';
      var pools = (liq.pools || []).slice(0, 3).map(function (p) {
        return '<div style="font-size:11px;color:var(--mut);padding-top:3px;">• ' + (p.side === 'highs' ? 'Equal highs @ ' : 'Equal lows @ ') + p.level + ' (' + p.distPct + '%)</div>';
      }).join('');
      if (pools) lh += '<div style="margin-top:4px;">' + pools + '</div>';
      h += card('Liquidity & Imbalance', lh);
    }
    // Price action
    if (pa && pa.ok) {
      var ah = kv('Buying/selling pressure', pa.pressureLabel + ' (' + pa.pressure + ')', pa.pressure > 0.25 ? 'var(--grn)' : pa.pressure < -0.25 ? 'var(--red)' : '');
      ah += kv('Effort vs result', pa.effortRead + ' (' + pa.effort + '× vol)');
      ah += kv('Last candle CLV', (Math.round(pa.clv * 100)) + '%');
      var pats = (pa.patterns || []).map(function (x) {
        var pc = x.bias === 'bullish' ? 'var(--grn)' : x.bias === 'bearish' ? 'var(--red)' : 'var(--mut)';
        return '<div style="font-size:11px;padding-top:2px;"><b style="color:' + pc + ';">' + esc(x.name) + '</b> <span style="color:var(--mut);">— ' + esc(x.detail) + '</span></div>';
      }).join('');
      ah += pats || '<div style="font-size:11px;color:var(--mut);margin-top:3px;">No decisive candle pattern on the latest bar.</div>';
      h += card('Price Action Reader', ah);
    }
    // Scenario map
    if (sc && sc.ok) {
      var sch = kv('5-bar skew', sc.skew + ' · P(up) ' + sc.upProbabilityPct + '%', sc.skew === 'bullish-skew' ? 'var(--grn)' : sc.skew === 'bearish-skew' ? 'var(--red)' : '');
      sch += kv('5-bar ±1σ range', sc.bars.h5.low1 + ' – ' + sc.bars.h5.high1);
      sch += kv('5-bar ±2σ range', sc.bars.h5.low2 + ' – ' + sc.bars.h5.high2);
      sch += kv('20-bar ±1σ range', sc.bars.h20.low1 + ' – ' + sc.bars.h20.high1);
      sch += kv('Expected 5-bar move', '±' + sc.expectedMove5Pct + '%');
      sch += kv('Per-bar sigma', sc.sigmaBarPct + '%');
      h += card('Scenario Map (statistical)', sch);
    }
    grid.innerHTML = h;
    if (note) note.textContent = 'Decision Desk combines Alpha Lab primitives with structural levels, volatility and position-risk rules. ' + (b.note || '') + (plan && plan.note ? ' ' + plan.note : '');
  }

  function boot() {
    if (typeof document === 'undefined') return;
    function attempt() { try { mount(); } catch (e) {} return !!document.getElementById('ddPanel'); }
    if (attempt()) return;
    if (document.readyState !== 'complete' && typeof window !== 'undefined') window.addEventListener('load', attempt);
    var tries = 0;
    var t = setInterval(function () { tries++; if (attempt() || tries > 40) clearInterval(t); }, 1000);
    if (t && t.unref) t.unref();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return {
    version: '1.0',
    swingLevels: swingLevels, supportResistance: supportResistance,
    volatilityState: volatilityState, trendIntelligence: trendIntelligence,
    liquidityZones: liquidityZones, priceActionRead: priceActionRead,
    scenarioMap: scenarioMap, smartPlan: smartPlan, decisionBrief: decisionBrief,
    normalCdf: normalCdf, percentileRank: percentileRank,
    mount: mount, boot: boot
  };
});
