/* ====================================================================
   STOCK RADAR — ALPHA LAB (v1.0)
   Independent quantitative research layer:
   - Hurst / persistence, Kalman filter trend, ADX/ATR regime
   - Volume profile (POC / VA), volume-delta proxy
   - RSI divergence, false-breakout detection, market structure
   - Multi-factor signal fusion with confidence + ATR risk/reward
   - Walk-forward backtest (no look-ahead, entry at next bar open)
   Works in the browser (window.AlphaLab) and in Node (module.exports)
   for automated testing. Research only — never a profit guarantee.
   ==================================================================== */
'use strict';
(function (root, factory) {
  var AL = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = AL;
  if (root) root.AlphaLab = AL;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {

  function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round(v, d) { var m = Math.pow(10, d == null ? 2 : d); return Math.round(v * m) / m; }

  function normCandles(c) {
    if (!Array.isArray(c) || !c.length) return [];
    var out = [];
    for (var i = 0; i < c.length; i++) {
      var k = c[i]; if (!k) continue;
      var o = num(k.open), h = num(k.high), l = num(k.low), cl = num(k.close), v = num(k.volume);
      if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl)) continue;
      if (h < l) { var t = h; h = l; l = t; }
      out.push({ t: k.time != null ? k.time : (k.t || i), open: o, high: h, low: l, close: cl, volume: (isFinite(v) && v > 0) ? v : 0 });
    }
    return out;
  }

  /* ---------------- moving averages / oscillators ---------------- */
  function sma(xs, n) {
    var out = new Array(xs.length).fill(null), sum = 0;
    for (var i = 0; i < xs.length; i++) {
      sum += xs[i];
      if (i >= n) sum -= xs[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }
  function ema(xs, n) {
    var out = new Array(xs.length).fill(null);
    if (!xs.length || xs.length < n || n <= 0) return out;
    var k = 2 / (n + 1), e = 0;
    for (var i = 0; i < n; i++) e += xs[i];
    e /= n; out[n - 1] = e;
    for (var j = n; j < xs.length; j++) { e = xs[j] * k + e * (1 - k); out[j] = e; }
    return out;
  }
  function rsi(closes, period) {
    period = period || 14;
    var n = closes.length, out = new Array(n).fill(null);
    if (n <= period) return out;
    var g = 0, l = 0, i, d;
    for (i = 1; i <= period; i++) { d = closes[i] - closes[i - 1]; if (d >= 0) g += d; else l -= d; }
    g /= period; l /= period;
    out[period] = l === 0 ? 100 : (g === 0 ? 0 : 100 - 100 / (1 + g / l));
    for (i = period + 1; i < n; i++) {
      d = closes[i] - closes[i - 1];
      g = (g * (period - 1) + (d > 0 ? d : 0)) / period;
      l = (l * (period - 1) + (d < 0 ? -d : 0)) / period;
      out[i] = l === 0 ? 100 : (g === 0 ? 0 : 100 - 100 / (1 + g / l));
    }
    return out;
  }
  function atr(candles, period) {
    period = period || 14;
    var c = candles, n = c.length, out = new Array(n).fill(null);
    if (n <= period) return out;
    var tr = new Array(n).fill(0), i;
    for (i = 0; i < n; i++) {
      tr[i] = i === 0 ? c[i].high - c[i].low :
        Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    }
    var a = 0;
    for (i = 1; i <= period; i++) a += tr[i];
    a /= period; out[period] = a;
    for (i = period + 1; i < n; i++) { a = (a * (period - 1) + tr[i]) / period; out[i] = a; }
    return out;
  }
  function adx(candles, period) {
    period = period || 14;
    var c = candles, n = c.length;
    var out = { adx: new Array(n).fill(null), plusDI: new Array(n).fill(null), minusDI: new Array(n).fill(null) };
    if (n < period * 2 + 2) return out;
    var tr = [0], pdm = [0], mdm = [0], i;
    for (i = 1; i < n; i++) {
      var up = c[i].high - c[i - 1].high, dn = c[i - 1].low - c[i].low;
      tr.push(Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)));
      pdm.push(up > dn && up > 0 ? up : 0);
      mdm.push(dn > up && dn > 0 ? dn : 0);
    }
    var str = 0, sp = 0, sm = 0;
    for (i = 1; i <= period; i++) { str += tr[i]; sp += pdm[i]; sm += mdm[i]; }
    var dx = [];
    for (i = period; i < n; i++) {
      if (i > period) { str = str - str / period + tr[i]; sp = sp - sp / period + pdm[i]; sm = sm - sm / period + mdm[i]; }
      var pdi = str ? 100 * sp / str : 0, mdi = str ? 100 * sm / str : 0;
      var sum = pdi + mdi, dxv = sum ? 100 * Math.abs(pdi - mdi) / sum : 0;
      out.plusDI[i] = pdi; out.minusDI[i] = mdi;
      dx.push({ i: i, dx: dxv });
    }
    if (dx.length >= period) {
      var a = 0;
      for (i = 0; i < period; i++) a += dx[i].dx;
      a /= period;
      out.adx[dx[period - 1].i] = a;
      for (i = period; i < dx.length; i++) {
        a = (a * (period - 1) + dx[i].dx) / period;
        out.adx[dx[i].i] = a;
      }
    }
    return out;
  }

  /* ---------------- Hurst exponent (R/S on returns) ---------------- */
  function hurst(returns) {
    var n = returns.length;
    if (n < 32) return null;
    var lags = [8, 16, 32, 64].filter(function (l) { return l <= Math.floor(n / 2); });
    var pts = [];
    for (var li = 0; li < lags.length; li++) {
      var lag = lags[li], rs = [];
      for (var s = 0; s + lag <= n; s += lag) {
        var mean = 0, i;
        for (i = s; i < s + lag; i++) mean += returns[i];
        mean /= lag;
        var cum = 0, mn = Infinity, mx = -Infinity, ss = 0;
        for (i = s; i < s + lag; i++) {
          cum += returns[i] - mean;
          if (cum < mn) mn = cum;
          if (cum > mx) mx = cum;
          ss += (returns[i] - mean) * (returns[i] - mean);
        }
        var sd = Math.sqrt(ss / lag), R = mx - mn;
        if (sd > 0 && R > 0) rs.push(R / sd);
      }
      if (rs.length) {
        var avg = rs.reduce(function (a, b) { return a + b; }, 0) / rs.length;
        pts.push([Math.log(lag), Math.log(avg)]);
      }
    }
    if (pts.length < 2) return null;
    var m = pts.length, sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (var p = 0; p < m; p++) { sx += pts[p][0]; sy += pts[p][1]; sxy += pts[p][0] * pts[p][1]; sxx += pts[p][0] * pts[p][0]; }
    var denom = m * sxx - sx * sx;
    if (!denom) return null;
    return clamp((m * sxy - sx * sy) / denom, 0, 1);
  }
  function hurstOf(candles) {
    var c = normCandles(candles), r = [];
    for (var i = 1; i < c.length; i++) {
      if (c[i - 1].close > 0 && c[i].close > 0) r.push(Math.log(c[i].close / c[i - 1].close));
    }
    return hurst(r);
  }

  /* ---------------- Kalman filter trend ---------------- */
  function kalmanFilter(prices, opts) {
    opts = opts || {};
    var q = opts.q == null ? 0.01 : opts.q, r = opts.r == null ? 0.1 : opts.r;
    if (!prices.length) return [];
    var x = prices[0], p = 1, out = [];
    for (var i = 0; i < prices.length; i++) {
      p += q;
      var k = p / (p + r);
      x = x + k * (prices[i] - x);
      p = (1 - k) * p;
      out.push(x);
    }
    return out;
  }

  /* ---------------- Volume profile ---------------- */
  function volumeProfile(candles, bins) {
    bins = bins || 24;
    var c = normCandles(candles);
    if (!c.length) return null;
    var lo = Infinity, hi = -Infinity, i, k;
    for (i = 0; i < c.length; i++) { if (c[i].low < lo) lo = c[i].low; if (c[i].high > hi) hi = c[i].high; }
    if (!(hi > lo)) hi = lo + Math.max(1, Math.abs(lo) * 0.01);
    var w = (hi - lo) / bins, hist = new Array(bins).fill(0);
    for (i = 0; i < c.length; i++) {
      k = c[i];
      var vol = k.volume > 0 ? k.volume : 1;
      var b0 = clamp(Math.floor((k.low - lo) / w), 0, bins - 1);
      var b1 = clamp(Math.floor((k.high - lo) / w), 0, bins - 1);
      if (b1 > b0) { var each = vol / (b1 - b0 + 1); for (var b = b0; b <= b1; b++) hist[b] += each; }
      else hist[b0] += vol;
    }
    var total = hist.reduce(function (a, b) { return a + b; }, 0) || 1;
    var pocI = 0;
    for (i = 1; i < bins; i++) if (hist[i] > hist[pocI]) pocI = i;
    var a = pocI, bb = pocI, acc = hist[pocI];
    while (acc < 0.7 * total && (a > 0 || bb < bins - 1)) {
      var up = bb < bins - 1 ? hist[bb + 1] : -1, dn = a > 0 ? hist[a - 1] : -1;
      if (up >= dn) { bb++; acc += up; } else { a--; acc += dn; }
    }
    function priceAt(idx) { return lo + w * (idx + 0.5); }
    return {
      poc: priceAt(pocI), vah: priceAt(bb), val: priceAt(a),
      low: lo, high: hi, total: total,
      hist: hist.map(function (v, idx) { return { price: priceAt(idx), vol: v }; })
    };
  }

  /* ---------------- Volume delta proxy ---------------- */
  function deltaProxy(candles) {
    var c = normCandles(candles), series = [], cum = 0;
    for (var i = 0; i < c.length; i++) {
      var k = c[i], rng = k.high - k.low;
      var buy = rng > 0 ? k.volume * ((k.close - k.low) / rng) : k.volume * 0.5;
      var sell = k.volume - buy, d = buy - sell;
      cum += d; series.push(d);
    }
    var last5 = series.slice(-5).reduce(function (x, y) { return x + y; }, 0);
    return { series: series, lastDelta: series.length ? series[series.length - 1] : 0, recentDelta: last5, cumDelta: cum, totalVolume: c.reduce(function (x, y) { return x + y.volume; }, 0) };
  }

  /* ---------------- Market structure ---------------- */
  function marketStructure(candles) {
    var c = normCandles(candles), n = c.length;
    if (n < 12) return { trend: 'unknown', note: 'Not enough candles' };
    var highs = [], lows = [], i, j;
    for (i = 3; i < n - 2; i++) {
      var isH = true, isL = true;
      for (j = i - 3; j <= i + 3 && (isH || isL); j++) {
        if (j === i || j < 0 || j >= n) continue;
        if (c[j].high > c[i].high) isH = false;
        if (c[j].low < c[i].low) isL = false;
      }
      if (isH) highs.push({ i: i, v: c[i].high });
      if (isL) lows.push({ i: i, v: c[i].low });
    }
    var hh = highs.length >= 2 ? highs[highs.length - 1].v > highs[highs.length - 2].v : null;
    var lh = highs.length >= 2 ? highs[highs.length - 1].v < highs[highs.length - 2].v : null;
    var hl = lows.length >= 2 ? lows[lows.length - 1].v > lows[lows.length - 2].v : null;
    var ll = lows.length >= 2 ? lows[lows.length - 1].v < lows[lows.length - 2].v : null;
    var trend = 'sideways';
    if (hh && hl) trend = 'uptrend';
    else if (lh && ll) trend = 'downtrend';
    else if (hh && ll) trend = 'expanding';
    else if (lh && hl) trend = 'contracting';
    return {
      trend: trend, hh: hh, hl: hl, lh: lh, ll: ll,
      lastHigh: highs.length ? highs[highs.length - 1].v : null,
      lastLow: lows.length ? lows[lows.length - 1].v : null
    };
  }

  /* ---------------- RSI divergence ---------------- */
  function detectDivergence(candles, opts) {
    opts = opts || {};
    var lookback = opts.lookback || 90;
    var c = normCandles(candles), n = c.length;
    if (n < 30) return { type: null };
    var closes = c.map(function (k) { return k.close; });
    var r = rsi(closes, 14);
    var from = Math.max(1, n - lookback);
    function pivots(getter, wantHigh) {
      var raw = [];
      for (var i = from + 2; i < n - 2; i++) {
        var v = getter(i), ok = true;
        for (var j = i - 2; j <= i + 2; j++) {
          if (j === i || j < 0 || j >= n) continue;
          var wv = getter(j);
          if (wantHigh ? wv > v : wv < v) { ok = false; break; }
        }
        if (ok) raw.push({ i: i, v: v });
      }
      // Collapse tied / adjacent pivots (flat double tops) into one swing:
      // keep the more extreme price, prefer the later bar on a tie so
      // indicator warm-up bars don't win over a valid reading.
      var out = [];
      for (var k = 0; k < raw.length; k++) {
        var q = raw[k], prev = out[out.length - 1];
        if (prev && q.i - prev.i <= 3) {
          var moreExtreme = wantHigh ? q.v > prev.v : q.v < prev.v;
          var tie = q.v === prev.v;
          if (moreExtreme || tie) out[out.length - 1] = q;
        } else out.push(q);
      }
      return out;
    }
    var highs = pivots(function (i) { return c[i].high; }, true);
    var lows = pivots(function (i) { return c[i].low; }, false);
    function bestPair(pv, bullish) {
      // last pivot = candidate "B" leg; scan earlier pivots for the swing
      // "A" leg it diverges against (skip same-price / too-close legs).
      var best = null;
      if (pv.length < 2) return best;
      var b = pv[pv.length - 1];
      if (r[b.i] == null) return best;
      for (var a = pv.length - 2; a >= 0; a--) {
        var A = pv[a];
        if (r[A.i] == null) continue;
        if (b.i - A.i < 4) continue;
        var priceOk = bullish ? (b.v < A.v) : (b.v > A.v);
        if (!priceOk) continue;
        var diff = bullish ? (r[b.i] - r[A.i]) : (r[A.i] - r[b.i]);
        if (diff <= 0.5) continue;
        if (!best || diff > best.diff) best = { a: A, b: b, diff: diff };
      }
      return best;
    }
    if (highs.length >= 2) {
      var bh = bestPair(highs, false);
      if (bh) {
        return {
          type: 'bearish',
          detail: 'Price higher high, RSI lower high (' + round(r[bh.a.i], 1) + ' → ' + round(r[bh.b.i], 1) + ')',
          strength: clamp(Math.round(40 + bh.diff * 4), 0, 100), a: bh.a.i, b: bh.b.i
        };
      }
    }
    if (lows.length >= 2) {
      var bl = bestPair(lows, true);
      if (bl) {
        return {
          type: 'bullish',
          detail: 'Price lower low, RSI higher low (' + round(r[bl.a.i], 1) + ' → ' + round(r[bl.b.i], 1) + ')',
          strength: clamp(Math.round(40 + bl.diff * 4), 0, 100), a: bl.a.i, b: bl.b.i
        };
      }
    }
    return { type: null };
  }

  /* ---------------- False breakout detection ---------------- */
  function falseBreakout(candles, opts) {
    opts = opts || {};
    var lb = opts.lookback || 20;
    var c = normCandles(candles), n = c.length;
    if (n < lb + 2) return { detected: false };
    var last = c[n - 1], prev = c.slice(n - 1 - lb, n - 1);
    var res = -Infinity, sup = Infinity;
    for (var i = 0; i < prev.length; i++) { if (prev[i].high > res) res = prev[i].high; if (prev[i].low < sup) sup = prev[i].low; }
    if (last.high > res && last.close < res) {
      return { detected: true, type: 'bearish', level: res, detail: 'Failed breakout above ' + round(res, 2), strength: clamp(Math.round(((last.high - res) / (res || 1)) * 4000), 0, 100) };
    }
    if (last.low < sup && last.close > sup) {
      return { detected: true, type: 'bullish', level: sup, detail: 'Failed breakdown below ' + round(sup, 2), strength: clamp(Math.round(((sup - last.low) / (sup || 1)) * 4000), 0, 100) };
    }
    return { detected: false, resistance: res, support: sup };
  }

  /* ---------------- Momentum ---------------- */
  function momentum(candles) {
    var c = normCandles(candles), closes = c.map(function (k) { return k.close; }), n = closes.length;
    if (n < 21) return { score: 0, rsi: null };
    function roc(p) { var back = closes[n - 1 - p]; return back ? (closes[n - 1] - back) / back * 100 : 0; }
    var r5 = roc(5), r10 = roc(10), r20 = roc(20);
    var r = rsi(closes, 14), rv = r[n - 1] != null ? r[n - 1] : 50;
    var score = clamp(r5 * 10 + r10 * 5 + r20 * 2.5 + (rv - 50) * 1.0, -100, 100);
    return { score: round(score, 1), roc5: round(r5, 2), roc10: round(r10, 2), roc20: round(r20, 2), rsi: round(rv, 1) };
  }

  /* ---------------- Multi-factor signal fusion ---------------- */
  function signalFusion(candles, opts) {
    var c = normCandles(candles), n = c.length;
    if (n < 55) return { signal: 'NEUTRAL', confidence: 0, score: 0, factors: [], note: 'Need at least 55 candles for reliable fusion.' };
    var closes = c.map(function (k) { return k.close; });
    var e20 = ema(closes, 20), e50 = ema(closes, 50);
    var r = rsi(closes, 14), a = atr(c, 14), ad = adx(c, 14);
    var last = n - 1, price = closes[last];
    var factors = [];

    var trendScore = 0;
    if (e20[last] != null && e50[last] != null) {
      var spread = (e20[last] - e50[last]) / (e50[last] || 1) * 100;
      var prevE = e20[Math.max(0, last - 5)] != null ? e20[Math.max(0, last - 5)] : e20[last];
      var slope = (e20[last] - prevE) / (price || 1) * 100;
      trendScore = clamp(spread * 25 + slope * 40, -100, 100);
      factors.push({ name: 'Trend (EMA20/50 + slope)', score: Math.round(trendScore), note: (trendScore > 5 ? 'Bullish' : trendScore < -5 ? 'Bearish' : 'Flat') + ' · spread ' + spread.toFixed(2) + '%' });
    }
    var mom = momentum(c), momScore = clamp(mom.score || 0, -100, 100);
    factors.push({ name: 'Momentum (ROC + RSI)', score: Math.round(momScore), note: 'RSI ' + (mom.rsi != null ? mom.rsi : '—') + ' · ROC5 ' + (mom.roc5 != null ? mom.roc5 : 0) + '%' });

    var rv = r[last];
    var rsiScore = rv == null ? 0 : rv > 70 ? -35 : rv < 30 ? 35 : (rv - 50) * 0.8;
    factors.push({ name: 'RSI exhaustion', score: Math.round(rsiScore), note: rv == null ? '—' : 'RSI ' + rv.toFixed(1) });

    var adxV = ad.adx[last];
    var adxMult = adxV == null ? 0.8 : clamp(adxV / 25, 0.4, 1.3);
    var st = marketStructure(c);
    var structScore = st.trend === 'uptrend' ? 60 : st.trend === 'downtrend' ? -60 : st.trend === 'expanding' ? 20 : st.trend === 'contracting' ? -20 : 0;
    factors.push({ name: 'Market structure', score: structScore, note: st.trend });

    var dp = deltaProxy(c);
    var recent = dp.series.slice(-5).reduce(function (x, y) { return x + y; }, 0);
    var denom = Math.abs(dp.cumDelta) || dp.totalVolume || 1;
    var volScore = clamp(recent / denom * 100 * 2, -60, 60);
    factors.push({ name: 'Volume delta proxy', score: Math.round(volScore), note: recent >= 0 ? 'Buyers active' : 'Sellers active' });

    var div = detectDivergence(c);
    var divScore = div.type === 'bullish' ? 55 : div.type === 'bearish' ? -55 : 0;
    if (divScore) factors.push({ name: 'RSI divergence', score: divScore, note: div.detail });

    var fb = falseBreakout(c);
    var fbScore = 0;
    if (fb.detected) { fbScore = fb.type === 'bullish' ? 45 : -45; factors.push({ name: 'False breakout', score: fbScore, note: fb.detail }); }

    var raw = trendScore * 0.34 * adxMult + momScore * 0.20 + rsiScore * 0.10 + structScore * 0.18 + volScore * 0.10 + divScore * 0.12 + fbScore * 0.12;
    var score = clamp(raw, -100, 100);
    var signal = 'NEUTRAL', confidence = 0;
    if (score >= 20) signal = 'BUY'; else if (score <= -20) signal = 'SELL';
    var aligned = 0, active = 0;
    for (var i = 0; i < factors.length; i++) {
      var fs = factors[i].score;
      if (fs === 0) continue;
      active++;
      if (signal === 'BUY' ? fs > 5 : signal === 'SELL' ? fs < -5 : Math.abs(fs) <= 5) aligned++;
    }
    if (signal !== 'NEUTRAL') {
      confidence = 45 + Math.abs(score) * 0.5;
      confidence *= (0.55 + 0.45 * (active ? aligned / active : 0));
    } else {
      confidence = 28 + Math.abs(score) * 0.4;
    }
    confidence = Math.round(clamp(confidence, 0, 95));

    var atrV = a[last] || price * 0.01;
    var stopDist = atrV * 1.5, tgtDist = atrV * 2.5;
    var entry = price;
    var stop = signal === 'SELL' ? entry + stopDist : entry - stopDist;
    var target = signal === 'SELL' ? entry - tgtDist : entry + tgtDist;
    var volRegime = atrV / (price || 1);
    var regime = adxV == null ? 'unknown' : adxV > 25 ? (score >= 0 ? 'trending-up' : 'trending-down') : volRegime > 0.03 ? 'volatile' : 'range';
    return {
      signal: signal, confidence: confidence, score: round(score, 1), price: price,
      factors: factors, atr: round(atrV, 2), volRegimePct: round(volRegime * 100, 2), regime: regime,
      entry: round(entry, 2), stop: round(stop, 2), target: round(target, 2), rr: round(tgtDist / stopDist, 2),
      hurst: hurstOf(c), adx: adxV == null ? null : round(adxV, 1),
      note: 'Research signal only — not a guarantee, not investment advice.'
    };
  }

  /* ---------------- Walk-forward backtest (no look-ahead) ---------------- */
  function backtest(candles, opts) {
    opts = opts || {};
    var o = {
      stopAtr: opts.stopAtr || 1.5, targetAtr: opts.targetAtr || 2.5,
      maxHold: opts.maxHold || 20, costPct: opts.costPct == null ? 0.05 : opts.costPct,
      minConfidence: opts.minConfidence == null ? 60 : opts.minConfidence
    };
    var c = normCandles(candles), n = c.length;
    if (n < 70) return { ok: false, reason: 'Need at least 70 candles' };
    var closes = c.map(function (k) { return k.close; });
    var e20 = ema(closes, 20), e50 = ema(closes, 50), r = rsi(closes, 14), a = atr(c, 14), ad = adx(c, 14);
    var trades = [], equity = 100, peak = 100, maxDD = 0, pos = null, i;

    function closePos(px, idx, why) {
      var pnlPct = pos.side === 'BUY' ? (px - pos.entry) / pos.entry * 100 : (pos.entry - px) / pos.entry * 100;
      var net = pnlPct - o.costPct;
      equity *= (1 + net / 100);
      if (equity > peak) peak = equity; else maxDD = Math.max(maxDD, (peak - equity) / peak * 100);
      trades.push({
        side: pos.side, entry: round(pos.entry, 2), exit: round(px, 2),
        pnlPct: round(net, 2), why: why, bars: idx - pos.entryIdx, t: c[idx].t
      });
      pos = null;
    }

    for (i = 55; i < n - 1; i++) {
      if (pos) {
        var hi = c[i].high, lo = c[i].low;
        if (pos.side === 'BUY') {
          if (lo <= pos.stop) { closePos(pos.stop, i, 'stop'); continue; }
          if (hi >= pos.target) { closePos(pos.target, i, 'target'); continue; }
        } else {
          if (hi >= pos.stop) { closePos(pos.stop, i, 'stop'); continue; }
          if (lo <= pos.target) { closePos(pos.target, i, 'target'); continue; }
        }
        if (i - pos.entryIdx >= o.maxHold) closePos(c[i].close, i, 'time');
        continue;
      }
      if (e20[i] == null || e50[i] == null || r[i] == null || a[i] == null) continue;
      var trend = (e20[i] - e50[i]) / (e50[i] || 1) * 100;
      var prevE = e20[i - 5] != null ? e20[i - 5] : e20[i];
      var slope = (e20[i] - prevE) / (closes[i] || 1) * 100;
      var tsc = clamp(trend * 25 + slope * 40, -100, 100);
      var back5 = closes[i - 5] || closes[i];
      var msc = clamp((closes[i] - back5) / back5 * 100 * 10, -100, 100);
      var rsc = r[i] > 70 ? -35 : r[i] < 30 ? 35 : (r[i] - 50) * 0.8;
      var adxV = ad.adx[i];
      var mult = adxV == null ? 0.8 : clamp(adxV / 25, 0.4, 1.3);
      var score = clamp((tsc * 0.45 + msc * 0.25 + rsc * 0.15) * mult, -100, 100);
      var conf = Math.round(clamp(45 + Math.abs(score) * 0.5, 0, 95));
      if (conf < o.minConfidence || Math.abs(score) < 20) continue;
      var side = score > 0 ? 'BUY' : 'SELL';
      var entry = c[i + 1].open * (1 + (side === 'BUY' ? o.costPct : -o.costPct) / 100);
      var stop = side === 'BUY' ? entry - o.stopAtr * a[i] : entry + o.stopAtr * a[i];
      var target = side === 'BUY' ? entry + o.targetAtr * a[i] : entry - o.targetAtr * a[i];
      pos = { side: side, entry: entry, stop: stop, target: target, entryIdx: i + 1 };
    }
    if (pos) closePos(c[n - 1].close, n - 1, 'end');

    var wins = trades.filter(function (t) { return t.pnlPct > 0; });
    var losses = trades.filter(function (t) { return t.pnlPct <= 0; });
    var grossWin = wins.reduce(function (x, t) { return x + t.pnlPct; }, 0);
    var grossLoss = Math.abs(losses.reduce(function (x, t) { return x + t.pnlPct; }, 0));
    var totalPnl = trades.reduce(function (x, t) { return x + t.pnlPct; }, 0);
    return {
      ok: true, count: trades.length,
      winRate: trades.length ? round(wins.length / trades.length * 100, 1) : 0,
      profitFactor: grossLoss ? round(grossWin / grossLoss, 2) : (grossWin ? 99 : 0),
      avgPnlPct: trades.length ? round(totalPnl / trades.length, 2) : 0,
      totalReturnPct: round(equity - 100, 2),
      maxDrawdownPct: round(maxDD, 2),
      trades: trades.slice(-30),
      note: 'Approximate walk-forward test on supplied candles (entry next bar open, costs included, stop/target intra-bar). Past performance does not guarantee future results.'
    };
  }

  /* ---------------- Full report ---------------- */
  function analyze(candles, opts) {
    var c = normCandles(candles);
    if (c.length < 30) return { ok: false, reason: 'Need at least 30 candles' };
    var closes = c.map(function (k) { return k.close; });
    var vp = volumeProfile(c), dp = deltaProxy(c), a = atr(c, 14), ad = adx(c, 14);
    var last = c.length - 1;
    var kf = kalmanFilter(closes).slice(-5);
    var kSlope = kf.length >= 2 ? kf[kf.length - 1] - kf[0] : 0;
    return {
      ok: true,
      price: closes[last],
      atr: a[last] != null ? round(a[last], 2) : null,
      adx: ad.adx[last] != null ? round(ad.adx[last], 1) : null,
      hurst: (function () { var h = hurstOf(c); return h == null ? null : round(h, 3); })(),
      kalman: { last: round(kf[kf.length - 1] || closes[last], 2), slope: round(kSlope, 4), bias: kSlope > 0 ? 'up' : kSlope < 0 ? 'down' : 'flat' },
      structure: marketStructure(c),
      volumeProfile: vp ? { poc: round(vp.poc, 2), vah: round(vp.vah, 2), val: round(vp.val, 2) } : null,
      delta: { recent: round(dp.recentDelta, 1), cumulative: round(dp.cumDelta, 1) },
      divergence: detectDivergence(c),
      falseBreakout: falseBreakout(c),
      momentum: momentum(c),
      fusion: signalFusion(c, opts),
      backtest: backtest(c, opts),
      note: 'Alpha Lab research output. Signals are probabilistic, not certain. Not investment advice.'
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return {
    version: '1.0',
    normCandles: normCandles,
    sma: sma, ema: ema, rsi: rsi, atr: atr, adx: adx,
    hurst: hurst, hurstOf: hurstOf,
    kalmanFilter: kalmanFilter,
    volumeProfile: volumeProfile,
    deltaProxy: deltaProxy,
    marketStructure: marketStructure,
    detectDivergence: detectDivergence,
    falseBreakout: falseBreakout,
    momentum: momentum,
    signalFusion: signalFusion,
    backtest: backtest,
    analyze: analyze,
    mount: mount,
    boot: boot
  };

  /* ---------------- Browser panel ---------------- */
  function mount() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (document.getElementById('alphaLabPanel')) return;
    var host = document.getElementById('alphaLabHost');
    if (!host) {
      var cip = document.getElementById('chartIntelPanel');
      if (!cip || !cip.parentNode) return;
      host = document.createElement('div');
      host.id = 'alphaLabHost';
      cip.parentNode.insertBefore(host, cip.nextSibling);
    }
    var wrap = document.createElement('div');
    wrap.id = 'alphaLabPanel';
    wrap.className = 'alpha-lab';
    wrap.style.cssText = 'margin-top:10px;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--pnl);color:var(--tx);font-size:12px;';
    wrap.innerHTML = '' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
      '<span style="font-weight:700;color:var(--acc);">🔬 Alpha Lab — Quant Intelligence</span>' +
      '<button id="alphaLabRefresh" style="background:var(--pnl2);color:var(--tx);border:1px solid var(--line);border-radius:4px;padding:4px 8px;cursor:pointer;">Refresh</button></div>' +
      '<div id="alphaLabBody" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;"></div>' +
      '<div id="alphaLabNote" style="margin-top:8px;font-size:10px;color:var(--mut);"></div>';
    host.appendChild(wrap);
    var btn = document.getElementById('alphaLabRefresh');
    if (btn) btn.addEventListener('click', function () { render(true); });
    render(false);
    var lastView = (document.body && document.body.dataset && document.body.dataset.view) || '';
    var timer = setInterval(function () {
      var v = (document.body && document.body.dataset && document.body.dataset.view) || '';
      if (v === 'chart') render(lastView !== 'chart');
      lastView = v;
    }, 4000);
    if (timer && timer.unref) timer.unref();
  }

  function readChart() {
    try {
      if (!window.S) return null;
      var out = [], i, k;
      // Prefer the raw analysis candles: they carry real traded volume.
      var raw = window.S.analysis && window.S.analysis.chart && window.S.analysis.chart.candles;
      if (Array.isArray(raw) && raw.length) {
        for (i = 0; i < raw.length; i++) {
          k = raw[i];
          if (!k || k.open == null || k.high == null || k.low == null || k.close == null) continue;
          out.push({ time: k.time, open: Number(k.open), high: Number(k.high), low: Number(k.low), close: Number(k.close), volume: Number(k.volume) || 0 });
        }
        if (out.length >= 30) return out;
      }
      // Fallback: the rendered candle series (OHLC only, no volume).
      if (!window.S.candleSeries || !window.S.candleSeries.data) return null;
      var d = window.S.candleSeries.data();
      if (!d || !d.length) return null;
      out = [];
      for (i = 0; i < d.length; i++) {
        k = d[i];
        if (!k || k.open == null || k.high == null || k.low == null || k.close == null) continue;
        out.push({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume || 0 });
      }
      return out.length >= 30 ? out : null;
    } catch (e) { return null; }
  }

  function cell(label, value, color) {
    return '<div style="padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--pnl2);">' +
      '<div style="font-size:10px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;">' + label + '</div>' +
      '<div style="font-weight:700;font-size:13px;margin-top:2px;' + (color ? 'color:' + color + ';' : '') + '">' + value + '</div></div>';
  }

  function render(force) {
    var body = document.getElementById('alphaLabBody');
    var note = document.getElementById('alphaLabNote');
    if (!body) return;
    var data = typeof window !== 'undefined' ? readChart() : null;
    if (!data) { body.innerHTML = '<div style="color:var(--mut);">Open a chart to run Alpha Lab analysis…</div>'; return; }
    var r;
    try { r = analyze(data); } catch (e) { body.innerHTML = '<div style="color:var(--mut);">Analysis error: ' + String(e && e.message || e) + '</div>'; return; }
    if (!r || !r.ok) { body.innerHTML = '<div style="color:var(--mut);">' + ((r && r.reason) || 'Not enough data') + '</div>'; return; }
    var f = r.fusion;
    var sigCol = f.signal === 'BUY' ? 'var(--grn)' : f.signal === 'SELL' ? 'var(--red)' : 'var(--mut)';
    var h = '';
    h += cell('Signal', f.signal + ' · ' + f.confidence + '%', sigCol);
    h += cell('Regime', f.regime + (f.adx != null ? ' · ADX ' + f.adx : ''));
    h += cell('Hurst (persistence)', r.hurst == null ? '—' : r.hurst + (r.hurst > 0.55 ? ' trending' : r.hurst < 0.45 ? ' mean-rev' : ' random'));
    h += cell('Kalman bias', r.kalman.bias + ' (' + r.kalman.slope + ')');
    h += cell('Volume POC', r.volumeProfile ? r.volumeProfile.poc + ' · VA ' + r.volumeProfile.val + '–' + r.volumeProfile.vah : '—');
    h += cell('Volume delta (5)', r.delta.recent >= 0 ? 'Buyers ' + r.delta.recent : 'Sellers ' + r.delta.recent, r.delta.recent >= 0 ? 'var(--grn)' : 'var(--red)');
    h += cell('Structure', r.structure.trend);
    h += cell('Divergence', r.divergence.type || 'none', r.divergence.type === 'bullish' ? 'var(--grn)' : r.divergence.type === 'bearish' ? 'var(--red)' : '');
    h += cell('False breakout', r.falseBreakout.detected ? r.falseBreakout.type : 'none');
    h += cell('ATR', r.atr == null ? '—' : r.atr);
    h += cell('Entry / Stop / Target', f.entry + ' / ' + f.stop + ' / ' + f.target + ' (RR ' + f.rr + ')');
    h += cell('Backtest', r.backtest && r.backtest.ok ? ('trades ' + r.backtest.count + ' · win ' + r.backtest.winRate + '% · PF ' + r.backtest.profitFactor + ' · DD ' + r.backtest.maxDrawdownPct + '%') : ((r.backtest && r.backtest.reason) || '—'));
    body.innerHTML = h;
    if (note) note.textContent = (r.backtest && r.backtest.note ? r.backtest.note : '') + ' ' + r.note;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    function attempt() {
      try { mount(); } catch (e) { /* host not ready yet */ }
      return !!document.getElementById('alphaLabPanel');
    }
    if (attempt()) return;
    if (document.readyState !== 'complete' && typeof window !== 'undefined') {
      window.addEventListener('load', attempt);
    }
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      if (attempt() || tries > 40) clearInterval(t);
    }, 1000);
    if (t && t.unref) t.unref();
  }
});
