/* ====================================================================
   STOCK RADAR — CHART BRAIN (v1.0)
   Original, self-contained chart-intelligence mathematics.

   No external indicators, no copied software, no network. Every model
   below was invented for this terminal from first principles:

     1. Wilder ATR + ATR percentile rank (volatility ruler)
     2. ATR-adaptive ZigZag market structure (HH/HL/LH/LL, BOS, CHoCH)
     3. Weighted S/R clustering (pivots + volume POC + round magnets,
        scored by touches / recency / bounce energy)
     4. Volume intelligence (distribution-based POC / VAH / VAL,
        OBV & accumulation slope, price-volume divergence, effort/result)
     5. False-break ("bull/bear trap") detector
     6. Volatility squeeze + Kaufman efficiency regime
     7. Composite momentum model (RSI + MACD-hist acceleration +
        ROC z-score + EMA alignment + efficiency)
     8. Multi-timeframe confluence weighting
     9. Structure-aware smart trade plan (entry / stop / targets / R:R /
        risk-sized quantity hint)
    10. A single 0..100 Chart Brain score with reasons AND risks.

   The module is a pure UMD: Node `module.exports` and browser
   `window.ChartBrain`. It never touches the DOM or fetches data.

   RESEARCH / DECISION SUPPORT ONLY. It never claims certainty or profit.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ChartBrain = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';

  /* ---------------- tiny math helpers ---------------- */
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d); }
  function clamp(v, a, b) { v = num(v, a); return v < a ? a : v > b ? b : v; }
  function round(v, d) { var p = Math.pow(10, d == null ? 2 : d); return Math.round(num(v) * p) / p; }
  function roundPrice(p) { p = num(p, 0); if (!(p > 0)) return 0; var d = p >= 1000 ? 2 : p >= 1 ? 2 : 4; return round(p, d); }
  function mean(a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : 0; }
  function stdev(a) { if (a.length < 2) return 0; var m = mean(a); return Math.sqrt(a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / a.length); }
  function last(arr) { return arr && arr.length ? arr[arr.length - 1] : null; }

  function sma(values, period) {
    var out = new Array(values.length).fill(null);
    var sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function emaSeries(values, period) {
    var out = new Array(values.length).fill(null);
    if (!values.length) return out;
    var k = 2 / (period + 1), e = values[0];
    for (var i = 0; i < values.length; i++) {
      e = i === 0 ? values[0] : values[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  }
  function rsiSeries(closes, period) {
    period = period || 14;
    var out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    var gain = 0, loss = 0;
    for (var i = 1; i <= period; i++) {
      var ch = closes[i] - closes[i - 1];
      if (ch >= 0) gain += ch; else loss -= ch;
    }
    var ag = gain / period, al = loss / period;
    out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    for (var j = period + 1; j < closes.length; j++) {
      var d = closes[j] - closes[j - 1];
      var g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
      ag = (ag * (period - 1) + g) / period;
      al = (al * (period - 1) + l) / period;
      out[j] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }
  /* Wilder ATR series (index-aligned; first valid at period). */
  function atrSeries(candles, period) {
    period = period || 14;
    var n = candles.length;
    var tr = new Array(n).fill(0);
    var atr = new Array(n).fill(null);
    for (var i = 0; i < n; i++) {
      var h = candles[i].h, l = candles[i].l;
      if (i === 0) tr[i] = h - l;
      else tr[i] = Math.max(h - l, Math.abs(h - candles[i - 1].c), Math.abs(l - candles[i - 1].c));
    }
    if (n <= period) return { atr: atr, tr: tr };
    var a = 0;
    for (var k = 1; k <= period; k++) a += tr[k];
    a /= period;
    atr[period] = a;
    for (var j = period + 1; j < n; j++) {
      a = (a * (period - 1) + tr[j]) / period;
      atr[j] = a;
    }
    return { atr: atr, tr: tr };
  }
  function macdHist(closes, fast, slow, sig) {
    fast = fast || 12; slow = slow || 26; sig = sig || 9;
    var ef = emaSeries(closes, fast), es = emaSeries(closes, slow);
    var macd = closes.map(function (_, i) { return (ef[i] == null || es[i] == null) ? null : ef[i] - es[i]; });
    var valid = macd.map(function (x) { return x == null ? 0 : x; });
    var signal = emaSeries(valid, sig);
    return macd.map(function (m, i) { return m == null ? null : m - signal[i]; });
  }
  /* Linear-regression slope of y over the last `len` points, per bar. */
  function linSlope(y, len) {
    len = Math.min(len, y.length);
    if (len < 3) return 0;
    var xs = [], ys = [];
    for (var i = y.length - len; i < y.length; i++) { xs.push(i - (y.length - len)); ys.push(y[i]); }
    var mx = mean(xs), my = mean(ys), nume = 0, den = 0;
    xs.forEach(function (x, k) { nume += (x - mx) * (ys[k] - my); den += (x - mx) * (x - mx); });
    return den ? nume / den : 0;
  }
  function percentileRank(series, idx, lookback) {
    var v = series[idx];
    if (v == null || !isFinite(v)) return null;
    var from = Math.max(0, idx - lookback), below = 0, tot = 0;
    for (var i = from; i <= idx; i++) { var x = series[i]; if (x == null || !isFinite(x)) continue; tot++; if (x <= v) below++; }
    return tot ? below / tot * 100 : null;
  }

  /* ---------------- normalise input candles ---------------- */
  function normalize(input) {
    var arr = Array.isArray(input) ? input : (input && input.candles) || [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (!c || typeof c !== 'object') continue;
      var o = num(c.open != null ? c.open : c.o, NaN);
      var h = num(c.high != null ? c.high : c.h, NaN);
      var l = num(c.low != null ? c.low : c.l, NaN);
      var cl = num(c.close != null ? c.close : c.c, NaN);
      if (![o, h, l, cl].every(isFinite) || o <= 0 || cl <= 0) continue;
      h = Math.max(h, o, cl); l = Math.min(l, o, cl);
      out.push({
        i: out.length, t: c.time != null ? c.time : (c.t != null ? c.t : i),
        o: o, h: h, l: l, c: cl, v: Math.max(0, num(c.volume != null ? c.volume : c.v, 0))
      });
    }
    return out;
  }

  /* ---------------- 1+2. ATR context + adaptive ZigZag structure ---------------- */
  function volatilityContext(cs) {
    var n = cs.length;
    var atrPack = atrSeries(cs, 14);
    var atrArr = atrPack.atr;
    var lastAtr = atrArr[n - 1] || atrArr[n - 2] || 0;
    var price = cs[n - 1].c;
    var atrPct = price > 0 ? lastAtr / price * 100 : 0;
    var atrRank = percentileRank(atrArr, n - 1, 120);
    /* Bollinger bandwidth series (20, 2) */
    var closes = cs.map(function (c) { return c.c; });
    var ma = sma(closes, 20);
    var bw = new Array(n).fill(null);
    for (var i = 19; i < n; i++) {
      var slice = closes.slice(i - 19, i + 1), m = ma[i], sd = stdev(slice);
      if (m > 0) bw[i] = (4 * sd) / m * 100; /* (upper-lower)/mid */
    }
    var bwRank = percentileRank(bw, n - 1, 120);
    var squeeze = (bwRank != null && bwRank < 22) && (atrRank == null || atrRank < 35);
    var atrRising = n > 20 && atrArr[n - 1] > (atrArr[n - 6] || 0) * 1.08;
    return { atr: lastAtr, atrPct: atrPct, atrRank: atrRank, bw: bw[n - 1], bwRank: bwRank, squeeze: squeeze, expansion: !squeeze && atrRising && (atrRank || 0) > 65, atrSeries: atrArr, bwSeries: bw };
  }

  /* ATR-adaptive ZigZag: a reversal must travel `threshold` against the
     extreme. Returns alternating pivots oldest→newest. */
  function zigzag(cs, atr) {
    var n = cs.length;
    if (n < 8 || !(atr > 0)) return [];
    var price = cs[n - 1].c;
    var threshold = clamp(atr * 1.35, price * 0.004, price * 0.04);
    var pivots = [];
    /* Start tracking the high; the first threshold-sized reversal confirms
       the first swing high and flips the leg. One branch per bar. */
    var dir = 1; /* 1 up leg (tracking high), -1 down leg (tracking low) */
    var extIdx = 0, extPrice = cs[0].h;
    for (var i = 1; i < n; i++) {
      var hi = cs[i].h, lo = cs[i].l;
      if (dir === 1) {
        if (hi > extPrice) { extPrice = hi; extIdx = i; }
        if (extPrice - lo >= threshold) {
          pivots.push({ type: 'H', price: extPrice, index: extIdx, time: cs[extIdx].t });
          dir = -1; extPrice = lo; extIdx = i;
        }
      } else {
        if (lo < extPrice) { extPrice = lo; extIdx = i; }
        if (hi - extPrice >= threshold) {
          pivots.push({ type: 'L', price: extPrice, index: extIdx, time: cs[extIdx].t });
          dir = 1; extPrice = hi; extIdx = i;
        }
      }
    }
    /* attach the live unconfirmed extreme as a provisional pivot */
    if (dir === 1) pivots.push({ type: 'H', price: extPrice, index: extIdx, time: cs[extIdx].t, provisional: true });
    else pivots.push({ type: 'L', price: extPrice, index: extIdx, time: cs[extIdx].t, provisional: true });
    /* enforce alternation (defensive) */
    var alt = [];
    pivots.forEach(function (p) {
      var prev = alt[alt.length - 1];
      if (prev && prev.type === p.type) { if ((p.type === 'H' && p.price > prev.price) || (p.type === 'L' && p.price < prev.price)) alt[alt.length - 1] = p; }
      else alt.push(p);
    });
    return alt;
  }

  function classifyStructure(cs, pivots, atr) {
    var confirmed = pivots.filter(function (p) { return !p.provisional; });
    var highs = confirmed.filter(function (p) { return p.type === 'H'; });
    var lows = confirmed.filter(function (p) { return p.type === 'L'; });
    var h2 = highs[highs.length - 1], h1 = highs[highs.length - 2];
    var l2 = lows[lows.length - 1], l1 = lows[lows.length - 2];
    /* Noise floor: a higher/lower label must clear 0.12 ATR, otherwise the
       two pivots are treated as equal (range) instead of over-reading ticks. */
    var refPrice = last(cs) ? last(cs).c : 1;
    var eps = Math.max(num(atr, 0) * 0.12, refPrice * 0.0015);
    var hh = h1 && h2 ? h2.price > h1.price + eps : null;
    var hl = l1 && l2 ? l2.price > l1.price + eps : null;
    var lh = h1 && h2 ? h2.price < h1.price - eps : null;
    var ll = l1 && l2 ? l2.price < l1.price - eps : null;
    var trend = 'range', label = 'RANGE / MIXED STRUCTURE';
    if (hh === true && hl === true) { trend = 'up'; label = 'UPTREND · HH + HL'; }
    else if (lh === true && ll === true) { trend = 'down'; label = 'DOWNTREND · LH + LL'; }
    else if (hh === true || hl === true) { trend = 'up-lean'; label = 'UP-LEANING · partial HH/HL'; }
    else if (lh === true || ll === true) { trend = 'down-lean'; label = 'DOWN-LEANING · partial LH/LL'; }

    /* previous structure (drop last confirmed pivot) → CHoCH */
    var prevPivots = confirmed.slice(0, -1);
    var pH = prevPivots.filter(function (p) { return p.type === 'H'; });
    var pL = prevPivots.filter(function (p) { return p.type === 'L'; });
    function trendOf(hs, ls) {
      var a = hs[hs.length - 1], b = hs[hs.length - 2], c = ls[ls.length - 1], d = ls[ls.length - 2];
      var up = a && b && c && d && a.price > b.price && c.price > d.price;
      var dn = a && b && c && d && a.price < b.price && c.price < d.price;
      return up ? 'up' : dn ? 'down' : 'range';
    }
    var prevTrend = trendOf(pH, pL);
    var choch = null;
    if (prevTrend === 'up' && (trend === 'down' || trend === 'down-lean')) choch = { type: 'bearish', index: last(confirmed) ? last(confirmed).index : null, price: last(confirmed) ? last(confirmed).price : null };
    if (prevTrend === 'down' && (trend === 'up' || trend === 'up-lean')) choch = { type: 'bullish', index: last(confirmed) ? last(confirmed).index : null, price: last(confirmed) ? last(confirmed).price : null };

    /* BOS: last close beyond the most recent confirmed extreme */
    var price = last(cs).c, bos = null;
    var lastH = last(highs), lastL = last(lows);
    if (lastH && price > lastH.price) bos = { type: 'bullish', level: lastH.price, index: cs.length - 1 };
    else if (lastL && price < lastL.price) bos = { type: 'bearish', level: lastL.price, index: cs.length - 1 };

    return {
      trend: trend, label: label, hh: hh, hl: hl, lh: lh, ll: ll,
      swings: confirmed.slice(-8), provisional: pivots.filter(function (p) { return p.provisional; }).slice(-1),
      lastBOS: bos, lastCHoCH: choch,
      lastHigh: lastH || null, lastLow: lastL || null
    };
  }

  /* ---------------- 4. volume profile + flow ---------------- */
  function volumeProfile(cs, bins) {
    bins = bins || 26;
    var win = cs.slice(-140);
    if (win.length < 20) return { poc: null, vah: null, val: null, profile: [] };
    var lo = Math.min.apply(null, win.map(function (c) { return c.l; }));
    var hi = Math.max.apply(null, win.map(function (c) { return c.h; }));
    if (!(hi > lo)) return { poc: roundPrice(lo), vah: roundPrice(hi), val: roundPrice(lo), profile: [] };
    var step = (hi - lo) / bins;
    var vol = new Array(bins).fill(0);
    win.forEach(function (c) {
      var a = Math.max(0, Math.floor((c.l - lo) / step));
      var b = Math.min(bins - 1, Math.floor((c.h - lo) / step));
      var span = Math.max(1, b - a + 1);
      for (var k = a; k <= b; k++) vol[k] += c.v / span;
    });
    var profile = vol.map(function (v, i) {
      return { lo: lo + i * step, hi: lo + (i + 1) * step, mid: lo + (i + 0.5) * step, vol: v };
    });
    var total = vol.reduce(function (s, x) { return s + x; }, 0) || 1;
    var pocIdx = 0; vol.forEach(function (v, i) { if (v > vol[pocIdx]) pocIdx = i; });
    /* value area: expand from POC toward the higher-volume neighbour until 70% */
    var included = new Array(bins).fill(false);
    included[pocIdx] = true; var acc = vol[pocIdx];
    var up = pocIdx, dn = pocIdx;
    while (acc < total * 0.7 && (up < bins - 1 || dn > 0)) {
      var upV = up < bins - 1 ? vol[up + 1] : -1;
      var dnV = dn > 0 ? vol[dn - 1] : -1;
      if (upV >= dnV && up < bins - 1) { up++; included[up] = true; acc += vol[up]; }
      else if (dn > 0) { dn--; included[dn] = true; acc += vol[dn]; }
      else break;
    }
    var vaBins = profile.filter(function (_, i) { return included[i]; });
    return {
      poc: roundPrice(profile[pocIdx].mid),
      vah: roundPrice(Math.max.apply(null, vaBins.map(function (b) { return b.hi; }))),
      val: roundPrice(Math.min.apply(null, vaBins.map(function (b) { return b.lo; }))),
      profile: profile.map(function (b) { return { price: roundPrice(b.mid), vol: Math.round(b.vol), pct: round(b.vol / total * 100, 1) }; })
    };
  }

  function volumeFlow(cs) {
    var n = cs.length;
    if (n < 25) return { relVol: 1, obvSlope: 0, adSlope: 0, divergence: null, effortResult: 'normal' };
    var obv = [0], ad = [0];
    for (var i = 1; i < n; i++) {
      var up = cs[i].c > cs[i - 1].c, dn = cs[i].c < cs[i - 1].c;
      obv.push(obv[i - 1] + (up ? cs[i].v : dn ? -cs[i].v : 0));
      var rng = cs[i].h - cs[i].l || 1e-9;
      var mfm = ((cs[i].c - cs[i].l) - (cs[i].h - cs[i].c)) / rng; /* -1..1 */
      ad.push(ad[i - 1] + mfm * cs[i].v);
    }
    var obvSlope = linSlope(obv.slice(-25), 20);
    var adSlope = linSlope(ad.slice(-25), 20);
    var avgV = mean(cs.slice(-21, -1).map(function (c) { return c.v; })) || 1;
    var relVol = cs[n - 1].v / avgV;
    /* divergence: price extreme vs flow extreme over two halves of last 40 */
    var divergence = null;
    if (n >= 45) {
      var recent = cs.slice(-20), prior = cs.slice(-40, -20);
      var pH = Math.max.apply(null, prior.map(function (c) { return c.h; }));
      var rH = Math.max.apply(null, recent.map(function (c) { return c.h; }));
      var pL = Math.min.apply(null, prior.map(function (c) { return c.l; }));
      var rL = Math.min.apply(null, recent.map(function (c) { return c.l; }));
      var obvRecent = mean(obv.slice(-10)), obvPrior = mean(obv.slice(-30, -20));
      if (rH > pH && obvRecent < obvPrior * 0.98) divergence = 'bearish';
      else if (rL < pL && obvRecent > obvPrior * 1.02) divergence = 'bullish';
    }
    /* effort vs result on the last bar */
    var lastC = cs[n - 1], body = Math.abs(lastC.c - lastC.o), rng = lastC.h - lastC.l || 1e-9;
    var effortResult = 'normal';
    if (relVol >= 1.6 && body / rng < 0.35) effortResult = 'absorption (high volume, small body)';
    else if (relVol <= 0.6 && body / rng > 0.7) effortResult = 'weak participation (large body, low volume)';
    return { relVol: round(relVol, 2), obvSlope: Math.round(obvSlope), adSlope: Math.round(adSlope), divergence: divergence, effortResult: effortResult };
  }

  /* ---------------- 3. smart S/R clustering ---------------- */
  function buildLevels(cs, pivots, vp, atr) {
    var price = last(cs).c;
    var tol = Math.max(atr * 0.35, price * 0.0015);
    var seeds = [];
    function addSeed(p, w, kind, idx) { if (p > 0 && isFinite(p)) seeds.push({ price: p, w: w, kind: kind || 'pivot', idx: Number.isFinite(idx) ? idx : null }); }
    pivots.forEach(function (p) { addSeed(p.price, p.provisional ? 0.6 : 1.2, p.type === 'H' ? 'swing-high' : 'swing-low', p.index); });
    if (vp.poc) addSeed(vp.poc, 1.5, 'poc');
    if (vp.vah) addSeed(vp.vah, 1.0, 'value-high');
    if (vp.val) addSeed(vp.val, 1.0, 'value-low');
    /* round-number magnets near price */
    var mag = price >= 20000 ? 1000 : price >= 2000 ? 100 : price >= 200 ? 10 : price >= 20 ? 1 : 0.1;
    var base = Math.round(price / mag) * mag;
    for (var k = -3; k <= 3; k++) addSeed(base + k * mag, 0.5, 'round');

    seeds.sort(function (a, b) { return a.price - b.price; });
    var clusters = [];
    seeds.forEach(function (s) {
      var cl = clusters[clusters.length - 1];
      if (cl && Math.abs(s.price - cl.price) <= tol) {
        cl.items.push(s);
        cl.price = cl.items.reduce(function (sum, x) { return sum + x.price * x.w; }, 0) / cl.items.reduce(function (sum, x) { return sum + x.w; }, 0);
        cl.weight += s.w;
        if (Number.isFinite(s.idx)) cl.seedIndex = Math.min(cl.seedIndex == null ? s.idx : cl.seedIndex, s.idx);
      } else clusters.push({ price: s.price, weight: s.w, items: [s], seedIndex: Number.isFinite(s.idx) ? s.idx : null });
    });

    var n = cs.length;
    var levels = clusters.map(function (cl) {
      var touches = 0, lastTouch = -1, bounce = 0;
      for (var i = 0; i < n; i++) {
        var c = cs[i];
        var nearH = Math.abs(c.h - cl.price) <= tol * 0.9;
        var nearL = Math.abs(c.l - cl.price) <= tol * 0.9;
        if (nearH || nearL) {
          /* count a touch only when the bar reacts (wick or close away) */
          var react = Math.abs(c.c - cl.price) > tol * 0.25 || (c.h - c.l) > 0;
          if (react) { touches++; lastTouch = i; bounce += Math.abs(c.c - cl.price); }
        }
      }
      var age = lastTouch >= 0 ? n - 1 - lastTouch : n;
      var recency = 0.45 + 0.55 * Math.exp(-age / 70);
      var touchScore = Math.min(55, touches * 9);
      var weightScore = Math.min(25, cl.weight * 7);
      var bounceScore = Math.min(20, (bounce / n) / Math.max(tol, 1e-9) * 6);
      var score = clamp((touchScore + weightScore + bounceScore) * recency, 4, 99);
      var distPct = (cl.price - price) / price * 100;
      return {
        price: roundPrice(cl.price), score: Math.round(score), touches: touches,
        distPct: round(distPct, 2),
        seedIndex: cl.seedIndex, lastTouchIndex: lastTouch,
        side: cl.price >= price ? 'resistance' : 'support',
        kinds: Array.from(new Set(cl.items.map(function (x) { return x.kind; }))),
        strength: score >= 72 ? 'strong' : score >= 48 ? 'medium' : 'weak'
      };
    });
    /* merge levels that collapsed to the same rounded price */
    var merged = [];
    levels.sort(function (a, b) { return a.price - b.price; }).forEach(function (lv) {
      var m = merged[merged.length - 1];
      if (m && Math.abs(m.price - lv.price) <= Math.max(tol * 0.6, price * 0.0008)) {
        m.score = Math.max(m.score, lv.score); m.touches += lv.touches;
        m.kinds = Array.from(new Set(m.kinds.concat(lv.kinds)));
        m.distPct = round((m.price - price) / price * 100, 2);
      } else merged.push(lv);
    });
    var support = merged.filter(function (l) { return l.side === 'support'; }).sort(function (a, b) { return b.price - a.price; }).slice(0, 5);
    var resistance = merged.filter(function (l) { return l.side === 'resistance'; }).sort(function (a, b) { return a.price - b.price; }).slice(0, 5);
    return { support: support, resistance: resistance, all: merged, tolerance: roundPrice(tol) };
  }

  /* ---------------- 5. false-break detector ----------------
     Strict by design: a trap needs (a) a meaningful pre-existing level,
     (b) a real pierce beyond it, (c) a close back on the wrong side by a
     margin, and (d) rejection evidence (wick / volume / follow-through).
     This keeps ordinary noise bars from being labelled false breakouts. */
  function detectFalseBreaks(cs, levels, atr) {
    var out = [];
    var n = cs.length;
    var avgV = mean(cs.slice(-30).map(function (c) { return c.v; })) || 1;
    var recent = levels.all.filter(function (l) {
      return Math.abs(l.distPct) < 6 && l.score >= 50 && l.touches >= 2;
    });
    var seenBar = {}; /* one event per bar+direction: keep the strongest level */
    for (var i = Math.max(25, n - 30); i < n - 1; i++) {
      var c = cs[i], next1 = cs[i + 1], next2 = cs[i + 2];
      var rng = c.h - c.l || 1e-9;
      var upperWick = c.h - Math.max(c.o, c.c), lowerWick = Math.min(c.o, c.c) - c.l;
      recent.forEach(function (lv) {
        /* level must pre-date the break so we never label its own pivot */
        if (lv.seedIndex != null && i - lv.seedIndex < 4) return;
        /* bull trap: pierce resistance by >=0.15 ATR, close back below by >=0.1 ATR */
        if (lv.side === 'resistance' && c.h > lv.price + atr * 0.15 && c.c < lv.price - atr * 0.1) {
          var confirm = (next1 && next1.c < lv.price - atr * 0.05) || (next2 && next2.c < lv.price - atr * 0.05);
          var wickRatio = upperWick / rng;
          var volRatio = c.v / avgV;
          var reject = wickRatio >= 0.4 || volRatio >= 1.5 || confirm;
          if (!reject) return;
          var wickScore = clamp(wickRatio * 40, 0, 40);
          var volScore = clamp((volRatio - 1) * 18, 0, 22);
          var closeScore = clamp((lv.price - c.c) / atr * 16, 0, 16);
          var conf = Math.round(clamp(38 + wickScore + volScore + closeScore + (confirm ? 10 : 0) + lv.score * 0.08, 5, 95));
          if (conf < 66) return;
          var key = i + ':bull_trap';
          if (!seenBar[key] || seenBar[key].confidence < conf) {
            seenBar[key] = { dir: 'bull_trap', label: 'False upside break (bull trap)', level: lv.price, index: i, time: c.t, confidence: conf, reasons: ['pierced resistance by ' + round((c.h - lv.price) / atr, 2) + ' ATR then closed back below', wickRatio >= 0.4 ? 'long upper wick = rejection' : 'close weak', volRatio >= 1.5 ? 'volume spike on the failed break' : 'volume moderate', confirm ? 'follow-through selling next bars' : 'awaiting follow-through'] };
          }
        }
        /* bear trap: pierce support by >=0.15 ATR, close back above by >=0.1 ATR */
        if (lv.side === 'support' && c.l < lv.price - atr * 0.15 && c.c > lv.price + atr * 0.1) {
          var confirmB = (next1 && next1.c > lv.price + atr * 0.05) || (next2 && next2.c > lv.price + atr * 0.05);
          var wickRatioB = lowerWick / rng;
          var volRatioB = c.v / avgV;
          var rejectB = wickRatioB >= 0.4 || volRatioB >= 1.5 || confirmB;
          if (!rejectB) return;
          var wickB = clamp(wickRatioB * 40, 0, 40);
          var volB = clamp((volRatioB - 1) * 18, 0, 22);
          var closeB = clamp((c.c - lv.price) / atr * 16, 0, 16);
          var confB = Math.round(clamp(38 + wickB + volB + closeB + (confirmB ? 10 : 0) + lv.score * 0.08, 5, 95));
          if (confB < 66) return;
          var keyB = i + ':bear_trap';
          if (!seenBar[keyB] || seenBar[keyB].confidence < confB) {
            seenBar[keyB] = { dir: 'bear_trap', label: 'False downside break (bear trap)', level: lv.price, index: i, time: c.t, confidence: confB, reasons: ['pierced support by ' + round((lv.price - c.l) / atr, 2) + ' ATR then closed back above', wickRatioB >= 0.4 ? 'long lower wick = rejection' : 'close firm', volRatioB >= 1.5 ? 'volume spike on the failed break' : 'volume moderate', confirmB ? 'follow-through buying next bars' : 'awaiting follow-through'] };
          }
        }
      });
    }
    return Object.keys(seenBar).map(function (k) { return seenBar[k]; }).sort(function (a, b) { return b.confidence - a.confidence; }).slice(0, 2);
  }

  /* ---------------- 7. composite momentum ---------------- */
  function momentumModel(cs) {
    var closes = cs.map(function (c) { return c.c; });
    var n = closes.length;
    var rsiArr = rsiSeries(closes, 14);
    var rsi = rsiArr[n - 1] != null ? rsiArr[n - 1] : 50;
    var hist = macdHist(closes);
    var atrPack = atrSeries(cs, 14); var atr = atrPack.atr[n - 1] || closes[n - 1] * 0.01;
    var h = hist[n - 1] || 0, hPrev = hist[n - 4] || 0;
    var macdNorm = clamp((h / (atr || 1)) * 60 + ((h - hPrev) / (atr || 1)) * 30, -100, 100);
    /* ROC z-score */
    var rocs = [];
    for (var i = 10; i < n; i++) rocs.push((closes[i] - closes[i - 10]) / closes[i - 10] * 100);
    var rocNow = rocs[rocs.length - 1] || 0;
    var rocZ = rocs.length > 20 ? (rocNow - mean(rocs.slice(-60))) / (stdev(rocs.slice(-60)) || 1) : 0;
    var rocScore = clamp(rocZ * 28, -100, 100);
    /* EMA alignment */
    var e20 = emaSeries(closes, 20), e50 = emaSeries(closes, 50), e200 = emaSeries(closes, 200);
    var emaScore = 0;
    var price = closes[n - 1];
    if (e20[n - 1] != null && e50[n - 1] != null) {
      if (price > e20[n - 1]) emaScore += 25; else emaScore -= 25;
      if (e20[n - 1] > e50[n - 1]) emaScore += 30; else emaScore -= 30;
      if (e200[n - 1] != null) { if (e50[n - 1] > e200[n - 1]) emaScore += 25; else emaScore -= 25; }
      var slope20 = linSlope(e20.slice(-12).map(function (x) { return x || price; }), 10);
      emaScore += clamp(slope20 / (atr || 1) * 120, -20, 20);
    }
    /* Kaufman efficiency */
    var erLen = 10;
    var net = Math.abs(closes[n - 1] - closes[n - 1 - erLen] || 0);
    var path = 0; for (var j = n - erLen; j < n; j++) path += Math.abs(closes[j] - closes[j - 1]);
    var er = path > 0 ? net / path : 0;
    var erScore = er * 100 * (closes[n - 1] >= closes[n - 1 - erLen] ? 1 : -1);
    var rsiScore = clamp((rsi - 50) * 2, -100, 100);
    var score = clamp(rsiScore * 0.28 + macdNorm * 0.24 + rocScore * 0.2 + emaScore * 0.18 + erScore * 0.1, -100, 100);
    var label = score >= 55 ? 'STRONG BULL' : score >= 20 ? 'BULLISH' : score > -20 ? 'NEUTRAL' : score > -55 ? 'BEARISH' : 'STRONG BEAR';
    return { score: round(score, 1), label: label, rsi: round(rsi, 1), macdHist: round(h, 4), rocZ: round(rocZ, 2), er: round(er, 2), ema20: e20[n - 1] ? roundPrice(e20[n - 1]) : null, ema50: e50[n - 1] ? roundPrice(e50[n - 1]) : null, ema200: e200[n - 1] ? roundPrice(e200[n - 1]) : null };
  }

  /* ---------------- 9. smart trade plan ---------------- */
  function buildPlan(cs, ctx) {
    var price = last(cs).c, atr = ctx.atr, s = ctx.structure, mom = ctx.momentum, lv = ctx.levels, vp = ctx.vp, score = ctx.score;
    var riskPct = clamp(num(ctx.riskPct, 0.5), 0.1, 2);
    var capital = Math.max(0, num(ctx.capital, 10000));
    var side = 'NONE', reasons = [], risks = [];
    var structUp = s.trend === 'up' || (s.trend === 'up-lean' && s.lastBOS && s.lastBOS.type === 'bullish');
    var structDn = s.trend === 'down' || (s.trend === 'down-lean' && s.lastBOS && s.lastBOS.type === 'bearish');
    var bull = score >= 62 && mom.score >= 22 && structUp;
    var bear = score <= 38 && mom.score <= -22 && structDn;
    if (bull) side = 'LONG';
    else if (bear) side = 'SHORT';

    if (side === 'NONE') {
      if (score >= 55 && !(s.trend === 'up' || s.trend === 'up-lean')) reasons.push('Momentum is positive but market structure is not confirming HH/HL — waiting for structure.');
      else if (score <= 45 && !(s.trend === 'down' || s.trend === 'down-lean')) reasons.push('Momentum is weak but structure has not broken down — no edge.');
      else reasons.push('Composite score ' + score + ' is inside the no-trade band (40–60) or momentum/structure disagree.');
      risks.push('No plan is a valid decision: the model prefers capital protection over forced trades.');
      return { side: 'NONE', entry: null, stop: null, targets: [], rr: null, qtyHint: 0, riskAmount: 0, reasons: reasons, risks: risks, spotExecutable: false, confidence: Math.round(100 - Math.abs(score - 50) * 1.4) };
    }

    var entry, stop, structureLevel, opp;
    if (side === 'LONG') {
      var sup = lv.support[0];
      var valueRef = vp.val || (sup ? sup.price : null);
      structureLevel = s.lastLow ? s.lastLow.price : (sup ? sup.price : price - 2 * atr);
      var pullback = valueRef && valueRef < price ? valueRef : (sup ? sup.price : price - 0.6 * atr);
      entry = clamp(pullback, price - 1.6 * atr, price + 0.25 * atr);
      /* beyond structure, but never more than 2.2 ATR away (capital first) */
      var structStopL = structureLevel - 0.15 * atr;
      stop = Math.min(structStopL, entry - 1.0 * atr);
      if (!(stop < entry)) stop = entry - 1.2 * atr;
      if (entry - stop > 2.2 * atr) stop = entry - 2.2 * atr;
      opp = lv.resistance[0] || null;
      risks.push('If price closes below ' + roundPrice(stop) + ', the bullish idea is invalid.');
      if (price > (mom.ema20 || price) + 1.5 * atr) risks.push('Price is extended far above EMA20 — a pullback entry is safer than chasing.');
    } else {
      var res = lv.resistance[0];
      var valueHi = vp.vah || (res ? res.price : null);
      structureLevel = s.lastHigh ? s.lastHigh.price : (res ? res.price : price + 2 * atr);
      var rally = valueHi && valueHi > price ? valueHi : (res ? res.price : price + 0.6 * atr);
      entry = clamp(rally, price - 0.25 * atr, price + 1.6 * atr);
      var structStopS = structureLevel + 0.15 * atr;
      stop = Math.max(structStopS, entry + 1.0 * atr);
      if (!(stop > entry)) stop = entry + 1.2 * atr;
      if (stop - entry > 2.2 * atr) stop = entry + 2.2 * atr;
      opp = lv.support[0] || null;
      risks.push('If price closes above ' + roundPrice(stop) + ', the bearish idea is invalid.');
      risks.push('Cash/spot accounts cannot short — this SHORT plan is research/hedge-only, not executable by the spot engine.');
    }
    var dir = side === 'LONG' ? 1 : -1;
    var riskPerUnit = Math.abs(entry - stop);
    /* Build ordered targets: T1 may be the nearest opposing level only when it
       offers a sane 1.1–2.4R; otherwise fixed 1.6R / 3R / 4.5R ladder. */
    var t1 = entry + dir * riskPerUnit * 1.6;
    if (opp && opp.price) {
      var oppR = dir * (opp.price - entry) / riskPerUnit;
      if (oppR >= 1.1 && oppR <= 2.4) t1 = opp.price;
    }
    var t2 = entry + dir * riskPerUnit * 3;
    var t3 = entry + dir * riskPerUnit * 4.5;
    var rawTargets = [
      { price: t1, kind: opp && Math.abs(t1 - opp.price) < riskPerUnit * 0.05 ? 'S/R' : '1.6R' },
      { price: t2, kind: '3R' },
      { price: t3, kind: '4.5R' }
    ];
    /* enforce strict ordering in the trade direction + drop duplicates */
    var targets = [];
    rawTargets.forEach(function (t) {
      t.price = roundPrice(t.price);
      var prev = targets[targets.length - 1];
      if (!prev || (dir === 1 ? t.price > prev.price : t.price < prev.price)) {
        t.r = round(Math.abs(t.price - entry) / riskPerUnit, 2);
        targets.push(t);
      }
    });
    var rr1 = riskPerUnit > 0 ? Math.abs(targets[0].price - entry) / riskPerUnit : 0;
    if (rr1 < 1.2) {
      return { side: 'NONE', entry: roundPrice(entry), stop: roundPrice(stop), targets: [], rr: round(rr1, 2), qtyHint: 0, riskAmount: 0, reasons: ['Reward:risk ' + round(rr1, 2) + 'R is below the hard 1.2R minimum — setup skipped.'], risks: risks, spotExecutable: false, confidence: 0 };
    }
    var riskBudget = capital * riskPct / 100;
    var qty = riskPerUnit > 0 ? riskBudget / riskPerUnit : 0;
    reasons.push((side === 'LONG' ? 'Long' : 'Short') + ' plan: enter near ' + roundPrice(entry) + ' on ' + (side === 'LONG' ? 'pullback to value/support' : 'rally to value/resistance') + '.');
    reasons.push('Stop beyond structure + ATR buffer at ' + roundPrice(stop) + ' (risk ' + roundPrice(riskPerUnit) + '/unit, capped at 2.2 ATR).');
    reasons.push('Targets: ' + targets.map(function (t) { return t.price + ' (' + t.r + 'R)'; }).join(' → ') + '.');
    if (s.lastBOS) reasons.push('Structure trigger: ' + s.lastBOS.type + ' BOS at ' + roundPrice(s.lastBOS.level) + '.');
    if (vp.poc) reasons.push('Volume POC ' + vp.poc + ' / value area ' + vp.val + '–' + vp.vah + ' frames fair value.');
    return {
      side: side, entry: roundPrice(entry), stop: roundPrice(stop),
      targets: targets,
      rr: round(rr1, 2), riskPerUnit: roundPrice(riskPerUnit),
      qtyHint: Math.floor(qty * 1e6) / 1e6, riskAmount: round(riskBudget, 2),
      capital: capital, riskPct: riskPct,
      reasons: reasons, risks: risks,
      spotExecutable: side === 'LONG',
      confidence: Math.round(clamp(50 + Math.abs(score - 50) * 0.8 + (rr1 >= 2 ? 6 : 0), 5, 92))
    };
  }

  /* ---------------- 8. multi-timeframe confluence ---------------- */
  var TF_WEIGHT = { '1m': 0.5, '5m': 0.8, '15m': 1, '30m': 1.2, '1h': 2, '4h': 3, '1d': 4, '1w': 5, '1mo': 6 };
  function confluence(frames) {
    frames = (frames || []).filter(function (f) { return f && f.report && f.report.ok; });
    if (!frames.length) return { score: null, bias: 'unknown', agreement: 0, frames: [] };
    var nume = 0, den = 0, bull = 0;
    var rows = frames.map(function (f) {
      var w = TF_WEIGHT[f.tf] || 1;
      var r = f.report;
      var biasScore = (r.momentum ? r.momentum.score : 0) * 0.6 + (r.score ? (r.score.total - 50) * 2 : 0) * 0.4;
      nume += biasScore * w; den += 100 * w;
      if (biasScore > 15) bull++;
      if (biasScore < -15) bull--;
      return { tf: f.tf, weight: w, bias: biasScore > 15 ? 'bull' : biasScore < -15 ? 'bear' : 'neutral', score: round(biasScore, 1), brain: r.score ? r.score.total : null };
    });
    var norm = den ? nume / den * 100 : 0; /* -100..100 */
    var score01 = Math.round(clamp((norm + 100) / 2, 0, 100));
    var agreement = Math.round(frames.filter(function (f) {
      var x = rows.find(function (r) { return r.tf === f.tf; });
      return x && ((norm > 15 && x.bias === 'bull') || (norm < -15 && x.bias === 'bear') || (Math.abs(norm) <= 15 && x.bias === 'neutral'));
    }).length / frames.length * 100);
    var bias = norm >= 45 ? 'strong bull' : norm >= 15 ? 'bull' : norm <= -45 ? 'strong bear' : norm <= -15 ? 'bear' : 'mixed';
    return { score: score01, raw: round(norm, 1), bias: bias, agreement: agreement, frames: rows };
  }

  /* ---------------- 10. master analysis ---------------- */
  function analyze(input, opts) {
    opts = opts || {};
    var cs = normalize(input);
    if (cs.length < 30) {
      return { ok: false, version: VERSION, count: cs.length, reason: 'Need at least 30 valid candles for Chart Brain (got ' + cs.length + ').', generatedAt: Date.now() };
    }
    var vol = volatilityContext(cs);
    var pivots = zigzag(cs, vol.atr);
    var structure = classifyStructure(cs, pivots, vol.atr);
    var vp = volumeProfile(cs, 26);
    var flow = volumeFlow(cs);
    var levels = buildLevels(cs, pivots, vp, vol.atr);
    var falseBreaks = detectFalseBreaks(cs, levels, vol.atr);
    var momentum = momentumModel(cs);
    var price = last(cs).c;

    /* component scores 0..100 (higher = bullish) */
    var structScore = structure.trend === 'up' ? 82 : structure.trend === 'up-lean' ? 64 : structure.trend === 'down' ? 18 : structure.trend === 'down-lean' ? 36 : 50;
    if (structure.lastCHoCH && structure.lastCHoCH.type === 'bullish') structScore = Math.min(90, structScore + 12);
    if (structure.lastCHoCH && structure.lastCHoCH.type === 'bearish') structScore = Math.max(10, structScore - 12);
    var momScore = clamp(50 + momentum.score / 2, 0, 100);
    var volScore = 50;
    if (flow.divergence === 'bullish') volScore += 18;
    if (flow.divergence === 'bearish') volScore -= 18;
    volScore += clamp((flow.relVol - 1) * 12, -12, 12);
    volScore = clamp(volScore, 0, 100);
    /* Location quality is trend-relative: a support touch is a good LONG
       location in an uptrend, but a support touch in a downtrend is break
       risk (not a discount). This stops the model from rewarding a falling
       knife. */
    var locScore = 50;
    var nearestSup = levels.support[0], nearestRes = levels.resistance[0];
    var aUnit = vol.atr || price * 0.01;
    var upCtx = structure.trend === 'up' || structure.trend === 'up-lean';
    var dnCtx = structure.trend === 'down' || structure.trend === 'down-lean';
    var dSup = nearestSup ? (price - nearestSup.price) / aUnit : null;
    var dRes = nearestRes ? (nearestRes.price - price) / aUnit : null;
    var inValue = vp.val && vp.vah && price >= vp.val && price <= vp.vah;
    if (upCtx) {
      if (dSup != null && dSup < 0.7) locScore += 18;           /* pullback to support = long location */
      else if (dSup != null && dSup > 2.4) locScore -= 8;
      if (inValue) locScore += 6;
      if (price > (vp.vah || Infinity)) locScore -= 10;         /* extended above value */
      if (dRes != null && dRes < 0.5) locScore -= 6;            /* into resistance */
    } else if (dnCtx) {
      if (dRes != null && dRes < 0.7) locScore -= 18;           /* rally into resistance = short location (low bull score) */
      else if (dRes != null && dRes > 2.4) locScore += 6;
      if (price < (vp.val || -Infinity)) locScore -= 8;         /* extended below value */
      if (dSup != null && dSup < 0.5) locScore -= 5;           /* sitting on support in downtrend = break risk */
      if (inValue) locScore += 2;
    } else {
      /* range: mean-reversion location */
      if (dSup != null && dSup < 0.7) locScore += 12;
      if (dRes != null && dRes < 0.7) locScore -= 12;
      if (inValue) locScore += 4;
    }
    locScore = clamp(locScore, 0, 100);
    var volatScore = vol.squeeze ? 46 : vol.expansion ? (structure.trend === 'up' ? 66 : structure.trend === 'down' ? 34 : 50) : 52;

    var components = { structure: Math.round(structScore), momentum: Math.round(momScore), volume: Math.round(volScore), location: Math.round(locScore), volatility: Math.round(volatScore) };
    var total = Math.round(structScore * 0.28 + momScore * 0.26 + volScore * 0.16 + locScore * 0.18 + volatScore * 0.12);

    var reasons = [], risks = [];
    reasons.push(structure.label + ' — last ' + (structure.lastHigh ? 'H ' + roundPrice(structure.lastHigh.price) : '—') + ' / L ' + (structure.lastLow ? roundPrice(structure.lastLow.price) : '—') + '.');
    reasons.push('Momentum composite ' + momentum.score + '/100 (' + momentum.label + '), RSI ' + momentum.rsi + ', efficiency ' + momentum.er + '.');
    reasons.push('ATR% ' + round(vol.atrPct, 2) + ' (rank ' + Math.round(vol.atrRank || 0) + ') · bandwidth rank ' + Math.round(vol.bwRank || 0) + (vol.squeeze ? ' · SQUEEZE' : vol.expansion ? ' · EXPANSION' : '') + '.');
    if (vp.poc) reasons.push('Volume profile: POC ' + vp.poc + ', value area ' + vp.val + '–' + vp.vah + '.');
    if (flow.divergence) reasons.push('Price/volume divergence: ' + flow.divergence + ' (OBV slope ' + flow.obvSlope + ').');
    if (falseBreaks.length) reasons.push(falseBreaks.length + ' false-break pattern(s) detected — latest: ' + falseBreaks[0].label + ' @ ' + falseBreaks[0].level + ' (' + falseBreaks[0].confidence + '%).');
    if (nearestSup) reasons.push('Nearest strong support ' + nearestSup.price + ' (' + nearestSup.strength + ', score ' + nearestSup.score + ').');
    if (nearestRes) reasons.push('Nearest strong resistance ' + nearestRes.price + ' (' + nearestRes.strength + ', score ' + nearestRes.score + ').');

    risks.push('All levels and scores are probabilistic, computed from historical candles only — never a guarantee of future price.');
    if (vol.squeeze) risks.push('Squeeze can resolve violently in either direction; wait for confirmation.');
    if (flow.divergence) risks.push('Momentum/volume divergence warns the current move may be tiring.');
    if (falseBreaks.length) risks.push('Recent stop-hunt behaviour means breakouts are failing — avoid chasing.');
    if (cs.length < 120) risks.push('Limited candle history (' + cs.length + ') reduces level/profile reliability.');

    var plan = buildPlan(cs, { atr: vol.atr, structure: structure, momentum: momentum, levels: levels, vp: vp, score: total, riskPct: opts.riskPct, capital: opts.capital });

    return {
      ok: true, version: VERSION, count: cs.length, tf: opts.tf || null, symbol: opts.symbol || null,
      price: roundPrice(price), atr: roundPrice(vol.atr), atrPct: round(vol.atrPct, 2),
      volatility: { atrRank: vol.atrRank == null ? null : Math.round(vol.atrRank), bwRank: vol.bwRank == null ? null : Math.round(vol.bwRank), squeeze: vol.squeeze, expansion: vol.expansion, bandwidth: round(vol.bw, 2) },
      structure: structure, levels: levels, volume: { poc: vp.poc, vah: vp.vah, val: vp.val, profile: vp.profile, relVol: flow.relVol, obvSlope: flow.obvSlope, adSlope: flow.adSlope, divergence: flow.divergence, effortResult: flow.effortResult },
      falseBreaks: falseBreaks, momentum: momentum, plan: plan,
      score: { total: total, grade: total >= 75 ? 'A' : total >= 62 ? 'B' : total >= 45 ? 'C' : total >= 30 ? 'D' : 'E', components: components },
      reasons: reasons, risks: risks, generatedAt: Date.now()
    };
  }

  return {
    version: VERSION,
    analyze: analyze,
    confluence: confluence,
    /* exported for unit tests / reuse */
    _internals: { normalize: normalize, atrSeries: atrSeries, rsiSeries: rsiSeries, macdHist: macdHist, zigzag: zigzag, classifyStructure: classifyStructure, volumeProfile: volumeProfile, volumeFlow: volumeFlow, buildLevels: buildLevels, detectFalseBreaks: detectFalseBreaks, momentumModel: momentumModel, buildPlan: buildPlan, volatilityContext: volatilityContext, linSlope: linSlope, percentileRank: percentileRank, sma: sma, emaSeries: emaSeries, clamp: clamp, roundPrice: roundPrice }
  };
});
