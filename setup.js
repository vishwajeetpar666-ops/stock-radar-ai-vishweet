/* ====================================================================
   SETUP ENGINE · INSIDE CANDLE SETUP

   Inside candle = today's candle sits fully inside the previous ("mother") candle's high-low
   and closes inside it. The classic market "squeeze" - energy builds up
   and the move comes out on the breakout.

   It is not just detection, there is research behind it too:
   - 8 timeframes (5m, 15m, 30m, 1h, 4h, 1D, 1W, 1M) from the same base data.
   - forming / just-closed states.
   - nesting (inside inside inside), NR7, squeeze percentile,
     ATR compression, volume dry-up.
   - each stock+TF has its own historical edge (how often such an
     inside-candle breakout worked in the last ~1-2 years) - counting, not guessing.
   - bullish/bearish bias from close position + mother candle + trend.
   - breakout levels (up/down), stop, arming (near the price level).
   ==================================================================== */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YC = 'https://query1.finance.yahoo.com/v8/finance/chart/';

/* base feed that Yahoo provides (one fetch builds many timeframes) */
const KINDS = {
  i5: { range: '1mo', interval: '5m' },   // 5m 15m 30m 1h
  h1: { range: '6mo', interval: '60m' },  // 4h
  d1: { range: '5y',  interval: '1d' }    // 1D 1W 1M
};
const TFS = {
  '5m':  { kind: 'i5', secs: 300,     label: '5 min' },
  '15m': { kind: 'i5', secs: 900,     label: '15 min' },
  '30m': { kind: 'i5', secs: 1800,    label: '30 min' },
  '1h':  { kind: 'i5', secs: 3600,    label: '1 hour' },
  '4h':  { kind: 'h1', secs: 14400,   label: '4 hour' },
  '1d':  { kind: 'd1', secs: 86400,   label: 'Daily' },
  '1w':  { kind: 'd1', secs: 604800,  label: 'Weekly' },
  '1mo': { kind: 'd1', secs: 2592000, label: 'Monthly' }
};

const SERIES_TTL = 10 * 60 * 1000;
const series = new Map();   // `${sym}|${kind}` -> { at, candles }

function istStr(tSec) {
  return new Date((tSec + 19800) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
}

async function fetchKind(sym, kind) {
  const key = sym + '|' + kind;
  const hit = series.get(key);
  if (hit && Date.now() - hit.at < SERIES_TTL) return hit.candles;
  const k = KINDS[kind];
  const bust = '&_=' + Date.now() + Math.random().toString(36).slice(2, 5);
  let lastErr = null;
  for (const suffix of ['.NS', '.BO']) {
    try {
      const url = YC + encodeURIComponent(sym + suffix) +
        '?range=' + k.range + '&interval=' + k.interval + '&includeAdjustedClose=false' + bust;
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) throw new Error('no data');
      const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
      const ts = res.timestamp || [];
      const candles = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open && q.open[i], h = q.high && q.high[i], l = q.low && q.low[i], c = q.close && q.close[i];
        if ([o, h, l, c].every(v => typeof v === 'number' && isFinite(v) && v > 0)) {
          candles.push({ t: ts[i], o, h, l, c, v: (q.volume && q.volume[i]) || 0 });
        }
      }
      if (candles.length < 20) throw new Error('too few candles');
      series.set(key, { at: Date.now(), candles });
      // memory cap: drop old series (Render free 512MB)
      while (series.size > 1200) {
        const first = series.keys().next();
        if (first.done) break;
        series.delete(first.value);
      }
      return candles;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('unavailable');
}

/* bucket the base candles into any timeframe */
function aggregate(base, tf) {
  const { secs } = TFS[tf];
  if (tf === '1w' || tf === '1mo') {
    const out = [];
    let cur = null, key = '';
    for (const c of base) {
      const d = new Date((c.t + 19800) * 1000);
      let k;
      if (tf === '1w') {
        // week starting on Monday
        const dow = (d.getUTCDay() + 6) % 7;
        const monday = new Date(d.getTime() - dow * 86400000);
        k = monday.toISOString().slice(0, 10);
      } else k = d.toISOString().slice(0, 7);
      if (k !== key) {
        if (cur) out.push(cur);
        key = k;
        cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
      } else {
        cur.h = Math.max(cur.h, c.h); cur.l = Math.min(cur.l, c.l);
        cur.c = c.c; cur.v += c.v;
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  const out = [];
  let cur = null, b = null;
  for (const c of base) {
    const nb = Math.floor(c.t / secs);
    if (nb !== b) {
      if (cur) out.push(cur);
      b = nb;
      cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
    } else {
      cur.h = Math.max(cur.h, c.h); cur.l = Math.min(cur.l, c.l);
      cur.c = c.c; cur.v += c.v;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const inside = (a, b) => a.h <= b.h && a.l >= b.l;

function ema(vals, n) {
  if (!vals.length) return null;
  const k = 2 / (n + 1);
  let e = vals[0];
  for (let i = 1; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
  return e;
}

/* where the mother candle's range sits among the last 60 ranges
   (100 = the smallest = the strongest squeeze) */
function squeezePct(candles, mi) {
  const r = candles[mi].h - candles[mi].l;
  const from = Math.max(1, mi - 60);
  let below = 0, total = 0;
  for (let i = from; i < mi; i++) {
    const rr = candles[i].h - candles[i].l;
    if (!isFinite(rr)) continue;
    total++;
    if (rr >= r) below++;
  }
  return total ? Math.round((below / total) * 100) : null;
}

/* Real historical stats: how past inside-candle breakouts on this stock+TF actually worked.
   Breakout = breaking the mother's high or low within the next 5 candles.
   Win = the close also lands on that side. */
function edgeStats(candles) {
  const n = candles.length;
  let bull = 0, bullWin = 0, bear = 0, bearWin = 0, favSum = 0, favN = 0;
  for (let i = 2; i < n - 6; i++) {
    if (!inside(candles[i], candles[i - 1])) continue;
    const m = candles[i - 1];
    let dir = null;
    for (let k = 1; k <= 5; k++) {
      const c = candles[i + k];
      if (c.h > m.h) { dir = 'bull'; break; }
      if (c.l < m.l) { dir = 'bear'; break; }
    }
    if (!dir) continue;
    const after = candles[Math.min(i + 5, n - 1)];
    if (dir === 'bull') {
      bull++;
      if (after.c > m.h) bullWin++;
      favSum += (after.c - m.h) / m.c * 100; favN++;
    } else {
      bear++;
      if (after.c < m.l) bearWin++;
      favSum += (m.l - after.c) / m.c * 100; favN++;
    }
  }
  return {
    bullWin: bull >= 5 ? Math.round(bullWin / bull * 100) : null,
    bearWin: bear >= 5 ? Math.round(bearWin / bear * 100) : null,
    samples: bull + bear,
    avgMove: favN ? +(favSum / favN).toFixed(2) : null
  };
}

/* Detect one setup for one stock on one TF. Returns null if none. */
function detect(sym, name, tf, candles) {
  const n = candles.length;
  if (n < 30) return null;
  const last = n - 1;

  let i = -1, state = '';
  if (inside(candles[last], candles[last - 1])) { i = last; state = 'forming'; }
  else if (inside(candles[last - 1], candles[last - 2])) { i = last - 1; state = 'closed'; }
  else return null;

  const mi = i - 1;
  const m = candles[mi], inner = candles[i];
  if (!(m.h > m.l)) return null;

  // nesting: how many candles sit inside one another
  let nest = 1;
  for (let j = i; j > 1 && inside(candles[j], candles[j - 1]); j--) nest++;

  const closes = candles.slice(0, i + 1).map(c => c.c);
  const e20 = ema(closes.slice(-60), 20);
  const e50 = ema(closes.slice(-160), 50);
  const price = inner.c;
  const closePos = (inner.c - m.l) / (m.h - m.l);   // 0 = low, 1 = high
  const motherDir = m.c >= m.o ? 'bull' : 'bear';

  // bullish / bearish bias
  let bias = 'neutral';
  const why = [];
  if (closePos >= 0.6) { bias = 'bullish'; why.push('close upper half'); }
  else if (closePos <= 0.4) { bias = 'bearish'; why.push('close lower half'); }
  else if (motherDir === 'bull' && e20 && price > e20) { bias = 'bullish'; why.push('bull mother + above EMA20'); }
  else if (motherDir === 'bear' && e20 && price < e20) { bias = 'bearish'; why.push('bear mother + below EMA20'); }
  else why.push('range mid');
  if (e20 && e50 && e20 > e50) why.push('trend up');
  if (e20 && e50 && e20 < e50) why.push('trend down');

  const rangePct = (m.h - m.l) / m.c * 100;
  const sq = squeezePct(candles, mi);

  // NR7: the smallest range among the last 7 candles
  let nr7 = true;
  for (let j = mi - 6; j < mi; j++) if (j > 0 && (candles[j].h - candles[j].l) < (m.h - m.l)) { nr7 = false; break; }

  // ATR (14) compression
  let atr = 0;
  for (let j = mi - 13; j <= mi; j++) atr += candles[j].h - candles[j].l;
  atr = atr / 14;
  const atrRatio = atr > 0 ? +(rangePct / (atr / m.c * 100)).toFixed(2) : null;

  // volume dry-up (inner candle vs 20-candle average)
  let av = 0;
  for (let j = Math.max(0, i - 20); j < i; j++) av += candles[j].v;
  av = av / Math.max(1, Math.min(20, i));
  const volDry = av > 0 ? +(inner.v / av).toFixed(2) : null;

  const ed = edgeStats(candles);
  const edge = bias === 'bullish' ? ed.bullWin : bias === 'bearish' ? ed.bearWin : (ed.bullWin != null || ed.bearWin != null
    ? Math.round(((ed.bullWin || 0) + (ed.bearWin || 0)) / ((ed.bullWin != null ? 1 : 0) + (ed.bearWin != null ? 1 : 0))) : null);

  // score 0-100
  let score = 0;
  if (sq != null) score += (sq / 100) * 24;
  if (nr7) score += 8;
  score += Math.min(3, nest) * 5;
  if (edge != null && ed.samples >= 8) score += (edge / 100) * 24; else score += 6;
  if (volDry != null) score += Math.max(0, 1 - Math.min(volDry, 2) / 2) * 10;
  score += state === 'forming' ? 10 : 7;
  if (bias !== 'neutral' && e50 && ((bias === 'bullish' && price > e50) || (bias === 'bearish' && price < e50))) score += 9;
  else score += 3;
  if (atrRatio != null && atrRatio < 0.8) score += 5;
  score = Math.max(1, Math.min(100, Math.round(score)));

  const up = m.h, down = m.l;
  const distUp = +((up - price) / price * 100).toFixed(2);
  const distDown = +((price - down) / price * 100).toFixed(2);

  const tags = [];
  if (nr7) tags.push('NR7');
  if (nest >= 3) tags.push(nest + '-INSIDE');
  if (sq != null && sq >= 90) tags.push('SQUEEZE ' + sq);
  if (volDry != null && volDry < 0.7) tags.push('VOL DRY');
  if (edge != null && ed.samples >= 8) tags.push('EDGE ' + edge + '%');
  if (atrRatio != null && atrRatio < 0.8) tags.push('ATR ' + atrRatio);

  return {
    s: sym, n: name || sym, tf, state, bias, score,
    edge, edgeN: ed.samples, avgMove: ed.avgMove,
    price: +price.toFixed(2),
    mother: { h: +m.h.toFixed(2), l: +m.l.toFixed(2), t: m.t, at: istStr(m.t) },
    inner: { h: +inner.h.toFixed(2), l: +inner.l.toFixed(2), t: inner.t, at: istStr(inner.t) },
    levels: { up: +up.toFixed(2), down: +down.toFixed(2), stopUp: +inner.l.toFixed(2), stopDown: +inner.h.toFixed(2) },
    dist: { up: distUp, down: distDown },
    arming: Math.min(Math.abs(distUp), Math.abs(distDown)) <= 0.35,
    squeeze: sq, nest, nr7, volDry, atrRatio,
    tags, why, at: Date.now()
  };
}

/* ---------------- scan queue (gradually, with progress) -------- */
const scan = {
  rows: new Map(), queue: [], done: 0, total: 0, running: false,
  tfs: [], startedAt: 0, endedAt: 0, errors: 0, names: new Map(), sig: ''
};

function snapshot() {
  const rows = [...scan.rows.values()];
  return {
    at: Date.now(),
    rows,
    progress: {
      done: scan.done, total: scan.total, running: scan.running,
      errors: scan.errors, startedAt: scan.startedAt,
      secs: scan.startedAt ? Math.round(((scan.endedAt || Date.now()) - scan.startedAt) / 1000) : 0
    }
  };
}

async function worker() {
  while (scan.queue.length) {
    const sym = scan.queue.shift();
    const name = scan.names.get(sym) || sym;
    try {
      const kinds = [...new Set(scan.tfs.map(tf => TFS[tf].kind))];
      const base = {};
      for (const k of kinds) base[k] = await fetchKind(sym, k);
      for (const tf of scan.tfs) {
        const cs = aggregate(base[TFS[tf].kind], tf);
        const row = detect(sym, name, tf, cs);
        if (row) scan.rows.set(sym + '|' + tf, row);
      }
    } catch (e) {
      // Newly listed / suspended scrips often have too few candles: skip them
      // quietly instead of showing them as scanner errors in the UI.
      const msg = String((e && e.message) || e || '');
      if (!/too few candles|HTTP 404/i.test(msg)) scan.errors++;
    }
    scan.done++;
  }
}

function start(universe, tfs, force) {
  tfs = (tfs || []).filter(t => TFS[t]);
  if (!tfs.length) tfs = ['15m', '1h', '1d'];
  const sig = tfs.slice().sort().join(',') + '|' + universe.map(u => u.symbol).join(',');
  // the same scan is running / just finished → do not start it again
  if (!force && scan.sig === sig && (scan.running || scan.done < scan.total || Date.now() - scan.startedAt < 5 * 60 * 1000)) {
    return snapshot();
  }
  scan.sig = sig;
  scan.tfs = tfs;
  scan.rows = new Map();
  scan.names = new Map(universe.map(u => [u.symbol, u.name || u.symbol]));
  scan.queue = universe.map(u => u.symbol).filter(s => s);
  scan.done = 0; scan.total = scan.queue.length; scan.errors = 0;
  scan.startedAt = Date.now(); scan.endedAt = 0;
  if (!scan.running) {
    scan.running = true;
    const workers = [];
    for (let w = 0; w < 5; w++) workers.push(worker());
    Promise.all(workers).finally(() => { scan.running = false; scan.endedAt = Date.now(); });
  }
  return snapshot();
}

module.exports = { start, snapshot, detect, aggregate, TFS, fetchKind };
