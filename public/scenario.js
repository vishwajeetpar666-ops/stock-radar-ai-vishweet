/* ====================================================================
   STOCK RADAR — SCENARIO CONE ENGINE (v1.0)
   Original, self-contained probability model. No external research,
   no copied formulas — built from first principles:

     1. Log returns + EWMA volatility (risk-weighted recent memory).
     2. Current "market state" = vol-normalised recent return shape
        (z-vector) + log-volatility ratio.
     3. Nearest historical analogs: past bars whose state looks like
        today's are selected with a distance-weighted kernel.
     4. Forward replay: each analog's next H returns are replayed on the
        CURRENT price, rescaled by (current vol / analog vol) clamped,
        with a weighted deterministic bootstrap (seeded PRNG).
     5. Outputs percentile cone (5/25/50/75/95) + close-path first-touch
        probabilities for a target/stop plan + expected R.

   Probabilities are model estimates from past price shape only.
   Never a certainty, never investment advice, never a profit promise.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ScenarioEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';

  var DEFAULTS = {
    horizon: 20,          // forward bars to project
    samples: 400,         // bootstrap paths
    analogs: 60,          // max historical analogs kept
    featureWindow: 10,    // bars in the state fingerprint
    minHistory: 80,       // minimum closes required
    lambda: 0.94,         // EWMA decay
    volClamp: [0.5, 2],   // allowed vol-rescale range for analog replay
    seed: 0x5eed1234
  };

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }

  /* deterministic PRNG — same input always yields the same cone */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function quantile(sorted, q) {
    if (!sorted || !sorted.length) return NaN;
    var pos = (sorted.length - 1) * q;
    var base = Math.floor(pos), rest = pos - base;
    return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
  }

  function fmtP(v) { return !isFinite(v) ? '—' : (Math.abs(v) >= 1000 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toFixed(5)); }
  function pct(x) { return (100 * (isFinite(x) ? x : 0)).toFixed(1) + '%'; }

  /* accept candle objects OR plain numbers; keep finite positive closes in order */
  function extractCloses(candles) {
    var out = [];
    if (!Array.isArray(candles)) return out;
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i];
      var v = (typeof c === 'number') ? c : (c && typeof c === 'object' ? Number(c.close) : NaN);
      if (isFinite(v) && v > 0) out.push(v);
    }
    return out;
  }

  function analyzeState(closes, cfg) {
    var n = closes.length, W = cfg.featureWindow;
    var r = new Array(n - 1), i;
    for (i = 0; i < n - 1; i++) r[i] = Math.log(closes[i + 1] / closes[i]);
    var m = r.length;
    /* EWMA variance seeded with the first min(20,m) squared returns */
    var seedN = Math.min(20, m), v = 0;
    for (i = 0; i < seedN; i++) v += r[i] * r[i];
    v = seedN ? v / seedN : 0;
    if (!(v > 0)) v = 1e-12;
    var sigma = new Array(m);
    for (i = 0; i < m; i++) {
      v = cfg.lambda * v + (1 - cfg.lambda) * r[i] * r[i];
      sigma[i] = Math.sqrt(Math.max(v, 1e-14));
    }
    return { returns: r, sigma: sigma, m: m };
  }

  /* feature vector of close-index b: z-scored recent returns, newest first */
  function featureAt(st, b, W) {
    var rets = st.returns, sig = st.sigma[b - 1] || 1e-9, v = new Array(W);
    for (var k = 0; k < W; k++) v[k] = rets[b - 1 - k] / sig;
    return v;
  }

  function forecast(candles, opts) {
    opts = opts || {};
    var cfg = {
      horizon: Math.max(2, Math.min(120, Math.round(opts.horizon || DEFAULTS.horizon))),
      samples: Math.max(40, Math.min(2000, Math.round(opts.samples || DEFAULTS.samples))),
      analogs: Math.max(6, Math.min(300, Math.round(opts.analogs || DEFAULTS.analogs))),
      featureWindow: Math.max(3, Math.min(30, Math.round(opts.featureWindow || DEFAULTS.featureWindow))),
      minHistory: Math.max(40, Math.round(opts.minHistory || DEFAULTS.minHistory)),
      lambda: isNum(opts.lambda) ? clamp(opts.lambda, 0.7, 0.99) : DEFAULTS.lambda,
      volClamp: Array.isArray(opts.volClamp) ? opts.volClamp : DEFAULTS.volClamp,
      seed: isNum(opts.seed) ? (opts.seed >>> 0) : DEFAULTS.seed
    };
    var H = cfg.horizon, W = cfg.featureWindow, S = cfg.samples;
    var closes = extractCloses(candles);
    var n = closes.length;
    if (n < cfg.minHistory) {
      return { ok: false, version: VERSION, reason: 'Scenario Engine needs at least ' + cfg.minHistory + ' closes (have ' + n + '). Load deeper history first.' };
    }
    var st = analyzeState(closes, cfg);
    var r = st.returns, sigma = st.sigma, m = st.m;
    var P = closes[n - 1];
    var bNow = n - 1;
    var sigNow = Math.max(sigma[bNow - 1], 1e-9);

    /* collect historical analogs whose forward H bars exist */
    var cands = [];
    for (var b = W; b <= n - 1 - H; b++) {
      var f = featureAt(st, b, W);
      var fNow = featureAt(st, bNow, W);
      var d = 0;
      for (var k = 0; k < W; k++) { var diff = f[k] - fNow[k]; d += diff * diff; }
      d = d / W;
      var lv = Math.log(Math.max(sigma[b - 1], 1e-9) / sigNow);
      d += 0.25 * lv * lv;
      if (!isFinite(d)) continue;
      cands.push({ b: b, d: d });
    }
    if (cands.length < 8) {
      return { ok: false, version: VERSION, reason: 'Not enough historical analogs after reserving ' + H + ' forward bars (need ~' + (W + H + 8) + ' closes with this horizon).' };
    }
    cands.sort(function (x, y) { return x.d - y.d; });
    var K = Math.min(cfg.analogs, cands.length);
    var chosen = cands.slice(0, K);
    var wsum = 0, i;
    for (i = 0; i < K; i++) { chosen[i].w = 1 / (chosen[i].d + 0.05); wsum += chosen[i].w; }
    var cum = new Array(K), acc = 0, sumW2 = 0, avgD = 0;
    for (i = 0; i < K; i++) {
      chosen[i].w /= wsum;
      acc += chosen[i].w; cum[i] = acc;
      sumW2 += chosen[i].w * chosen[i].w;
      avgD += chosen[i].w * chosen[i].d;
    }
    var effN = sumW2 > 0 ? 1 / sumW2 : 0;

    /* barrier plan (optional). Without a plan, derive symmetric 80%-cone levels. */
    var ref = (isNum(Number(opts.entry)) && Number(opts.entry) > 0) ? Number(opts.entry) : P;
    var target = (isNum(Number(opts.target)) && Number(opts.target) > 0) ? Number(opts.target) : null;
    var stop = (isNum(Number(opts.stop)) && Number(opts.stop) > 0) ? Number(opts.stop) : null;
    var source = 'plan';
    if (target == null || stop == null || target === stop) {
      var half = 1.2816 * sigNow * Math.sqrt(H);
      target = P * Math.exp(half);
      stop = P * Math.exp(-half);
      ref = P;
      source = 'vol-cone';
    }
    var direction = (target > ref && stop < ref) ? 'long' : (target < ref && stop > ref) ? 'short' : 'custom';
    var rr = null;
    if (direction !== 'custom') {
      var risk = Math.abs(ref - stop);
      rr = risk > 0 ? Math.abs(target - ref) / risk : null;
    }

    /* weighted bootstrap replay */
    var rnd = mulberry32(cfg.seed);
    var vals = [];
    for (var h = 0; h <= H; h++) vals.push([]);
    var upCount = 0, favFirst = 0, advFirst = 0, neither = 0, tgtTouch = 0, stpTouch = 0;
    var loClamp = cfg.volClamp[0], hiClamp = cfg.volClamp[1];
    for (var s = 0; s < S; s++) {
      var u = rnd();
      var idx = 0, lo = 0, hi = K - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (u <= cum[mid]) hi = mid; else lo = mid + 1; }
      idx = lo;
      var a = chosen[idx];
      var scale = clamp(sigNow / Math.max(sigma[a.b - 1], 1e-9), loClamp, hiClamp);
      var p = P, hitFav = 0, hitAdv = 0, tHit = 0, sHit = 0;
      vals[0].push(P);
      for (h = 1; h <= H; h++) {
        p = p * Math.exp(r[a.b + h - 1] * scale);
        vals[h].push(p);
        if (direction === 'long') {
          if (!hitFav && p >= target) hitFav = h;
          if (!hitAdv && p <= stop) hitAdv = h;
        } else if (direction === 'short') {
          if (!hitFav && p <= target) hitFav = h;
          if (!hitAdv && p >= stop) hitAdv = h;
        }
        if (!tHit && ((target > ref) ? p >= target : p <= target)) tHit = h;
        if (!sHit && ((stop > ref) ? p >= stop : p <= stop)) sHit = h;
      }
      if (p > P) upCount++;
      if (direction === 'custom') {
        if (tHit) tgtTouch++;
        if (sHit) stpTouch++;
      } else {
        if (hitFav && (!hitAdv || hitFav < hitAdv)) favFirst++;
        else if (hitAdv && (!hitFav || hitAdv <= hitFav)) advFirst++;   /* tie → adverse (conservative) */
        else neither++;
      }
    }

    /* percentile bands */
    var bands = [];
    for (h = 1; h <= H; h++) {
      var arr = vals[h].slice().sort(function (x, y) { return x - y; });
      bands.push({
        h: h,
        p05: quantile(arr, 0.05), p25: quantile(arr, 0.25), p50: quantile(arr, 0.50),
        p75: quantile(arr, 0.75), p95: quantile(arr, 0.95)
      });
    }
    var lastBand = bands[H - 1];
    var probUp = upCount / S;
    var medEnd = lastBand.p50;
    var medPct = (medEnd / P - 1) * 100;

    /* volatility percentile within recent history (last 120 bars) */
    var recentSig = sigma.slice(-120).slice().sort(function (x, y) { return x - y; });
    var below = 0;
    for (i = 0; i < recentSig.length; i++) if (recentSig[i] <= sigNow) below++;
    var volPct = recentSig.length ? Math.round(100 * below / recentSig.length) : 50;

    var regime = volPct >= 85 ? 'High volatility'
      : medEnd > P * 1.005 ? 'Upward drift'
      : medEnd < P * 0.995 ? 'Downward drift'
      : 'Range / balanced';

    var plan = {
      ref: ref, target: target, stop: stop, source: source, direction: direction, rr: rr,
      pFavFirst: direction === 'custom' ? null : favFirst / S,
      pAdvFirst: direction === 'custom' ? null : advFirst / S,
      pNeither: direction === 'custom' ? null : neither / S,
      pTargetTouch: (tgtTouch || favFirst) / S,
      pStopTouch: (stpTouch || advFirst) / S,
      expectedR: (direction === 'custom' || rr == null) ? null : (favFirst / S) * rr - (advFirst / S)
    };

    var quality = Math.exp(-avgD / 2);
    var breadth = Math.min(1, effN / Math.max(6, K * 0.4));
    var confidence = Math.round(clamp(100 * quality * breadth, 0, 100));

    var summary = 'Next ' + H + ' bars: ' + pct(probUp) + ' of analog paths end above ' + fmtP(P) +
      '. Median ' + fmtP(medEnd) + ' (' + (medPct >= 0 ? '+' : '') + medPct.toFixed(2) + '%), 5–95% cone ' +
      fmtP(lastBand.p05) + ' – ' + fmtP(lastBand.p95) + '. ';
    if (direction === 'custom') {
      summary += 'Target touch ' + pct(plan.pTargetTouch) + ', stop touch ' + pct(plan.pStopTouch) + '.';
    } else {
      summary += 'Plan (' + direction + '): fav-first ' + pct(plan.pFavFirst) + ' vs adverse-first ' + pct(plan.pAdvFirst) +
        (rr != null ? ', RR ' + rr.toFixed(2) + ', expected ' + (plan.expectedR >= 0 ? '+' : '') + plan.expectedR.toFixed(2) + 'R' : '') + '.';
    }

    return {
      ok: true, version: VERSION,
      horizon: H, samples: S, lastPrice: P,
      bands: bands,
      probUp: probUp, medianEnd: medEnd, medianPct: medPct,
      cone: { p05: lastBand.p05, p25: lastBand.p25, p50: lastBand.p50, p75: lastBand.p75, p95: lastBand.p95 },
      plan: plan,
      analog: {
        count: K, available: cands.length, effective: +effN.toFixed(1), avgDistance: +avgD.toFixed(3),
        volPct: volPct, regime: regime, sigmaDaily: sigNow, sigmaDailyPct: sigNow * 100
      },
      confidence: confidence,
      summary: summary,
      disclaimer: 'Historical-analog bootstrap on closing prices only; ignores gaps, costs, slippage and news. Probabilities are model estimates, not certainties or investment advice.'
    };
  }

  return { VERSION: VERSION, DEFAULTS: DEFAULTS, forecast: forecast, _quantile: quantile, _mulberry32: mulberry32, _extractCloses: extractCloses };
});
