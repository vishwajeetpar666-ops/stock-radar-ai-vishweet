/* ====================================================================
   FAST LIVE PRICES  (LTP for every stock, 1-5 second freshness)

   NSE's bulk snapshot (equity-stock-indices) refreshes only ~every minute
   is. So here is a rotating poller that takes the per-symbol LTP from Groww's public
   live-price endpoint - the same feed that runs on their app
   on every tick (~60-150 ms per symbol).

   Design:
   - "fast lane" = NIFTY 500 + Smallcap/IPO symbols (most traded).
   - "Slow lane" = the whole NSE universe (the remaining 3000+ names).
   - In each cycle, symbols with the OLDEST data are fetched first,
     so no stock stays long without a tick.
   - Token-bucket rate limit: the request rate never exceeds the RPS,
     so Groww does not throttle us (on throttle the rate drops by itself).
   - A 404 marks the symbol as remembered (not available on Groww).
   ==================================================================== */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BASE = 'https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH/';
const CAL = require('./market-calendar');

const map = new Map();      // SYMBOL -> { p, pct, c, o, h, l, pc, v, at }
const skip = new Set();     // symbols not found on Groww (NSE)
const bseSkip = new Set();  // symbols not found on Yahoo spark (BSE)
const errs = {};            // diagnostics: which error occurred how many times

let watch = new Map();      // SYMBOL -> when it was last on screen (fastest lane)
let top = [];               // fast lane
let rest = [];              // slow lane
let bseOnly = new Set();    // BSE-listed only symbols (not on Groww/NSE)
let bseQueue = [];
let bseCursor = 0;
let bseRunning = false;
let bseLast = 0;
const bseMiss = new Map();
let running = false;
let lastUse = 0;
let rps = 80;               // current rate (token bucket) - auto-tuned
let maxRps = 170;           // ceiling (Groww comfortably serves ~200 rps)
let minRps = 8;             // floor (keep running even when throttled)
let conc = 14;              // concurrent requests at a time
let inflight = 0;
let okRun = 0, errRun = 0;

function marketOpen() {
  const d = new Date(Date.now() + 19800000);
  const wd = d.getUTCDay();
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return wd >= 1 && wd <= 5 && !CAL.isHoliday() && m >= 540 && m <= 940;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Priority: NSE bulk-snapshot symbols first, then the rest of the universe.
   BSE-only symbols go on a separate batch lane (Yahoo spark). */
function setUniverse(all, priority, bse) {
  bseOnly = new Set((bse || []).map(s => String(s).toUpperCase()).filter(Boolean));
  bseQueue = [...bseOnly];
  bseCursor = 0;
  const seen = new Set();
  const fast = (priority || []).map(s => String(s).toUpperCase()).filter(s => s && !bseOnly.has(s) && !seen.has(s) && seen.add(s));
  const slow = (all || []).map(s => String(s).toUpperCase()).filter(s => s && !bseOnly.has(s) && !seen.has(s) && seen.add(s));
  top = fast;
  rest = slow;
}

/* BSE-only stocks: Yahoo spark returns up to 20 symbols per request
   (Groww does not provide BSE prices). Batches of 20, ~4-5 requests/second. */
const BSE_BATCH = 20;
async function fetchBseBatch(syms) {
  if (!syms.length) return;
  global.__bseLastBatch = syms.slice(0, 25);
  const url = 'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' +
    syms.map(s => encodeURIComponent(s + '.BO')).join(',') + '&range=1d&interval=1m';
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) throw new Error('http' + r.status);
    const j = await r.json();
    const now = Date.now();
    for (const sym of syms) {
      const v = j[sym + '.BO'] || j[sym + '.bo'];
      if (!v) {
        const n = (bseMiss.get(sym) || 0) + 1;
        bseMiss.set(sym, n);
        if (n >= 4) bseSkip.add(sym);
        continue;
      }
      // fulldayPrice is Yahoo's latest price (for some symbols the close array
      // ends with null). Fallback: last non-null close.
      let p = Number(v.fulldayPrice);
      if (!Number.isFinite(p) || p <= 0) {
        const closes = Array.isArray(v.close) ? v.close : [];
        p = 0;
        for (let i = closes.length - 1; i >= 0; i--) {
          const x = Number(closes[i]);
          if (Number.isFinite(x) && x > 0) { p = x; break; }
        }
      }
      if (!p || !Number.isFinite(p)) {
        const n = (bseMiss.get(sym) || 0) + 1;
        bseMiss.set(sym, n);
        if (n >= 4) bseSkip.add(sym);
        continue;
      }
      bseMiss.delete(sym);
      const prev = Number(v.previousClose != null ? v.previousClose : v.chartPreviousClose);
      const c = Number.isFinite(prev) && prev > 0 ? +(p - prev).toFixed(2) : null;
      const pct = Number.isFinite(prev) && prev > 0 ? +(((p - prev) / prev) * 100).toFixed(2) : null;
      map.set(sym, { p, pct, c, at: now });
    }
  } catch (e) {
    errRun++;
    const k = 'bse:' + ((e && e.name) || 'err');
    errs[k] = (errs[k] || 0) + 1;
  }
}
async function bseLoop() {
  if (bseRunning) return;
  if (!bseQueue.length) return;
  bseRunning = true;
  try {
    while (Date.now() - lastUse < 3 * 60 * 1000 && marketOpen() && bseQueue.length) {
      const now = Date.now();
      if (now - bseLast < 250) { await sleep(60); continue; }
      // 1) BSE stocks on screen (oldest first), 2) round-robin the rest
      const age = s => { const q = map.get(s); return q ? now - q.at : 1e12; };
      const wl = [...watch.keys()].filter(s => bseOnly.has(s) && !bseSkip.has(s)).sort((a, b) => age(b) - age(a));
      const batch = wl.slice(0, BSE_BATCH);
      const chosen = new Set(batch);
      let tries = 0;
      while (batch.length < BSE_BATCH && tries < bseQueue.length + 4) {
        const s = bseQueue[bseCursor % bseQueue.length];
        bseCursor = (bseCursor + 1) % bseQueue.length;
        tries++;
        if (!chosen.has(s) && !bseSkip.has(s)) { chosen.add(s); batch.push(s); }
      }
      if (!batch.length) { await sleep(150); continue; }
      bseLast = Date.now();
      // Hard cap: if Yahoo hangs on a batch, the loop must not wait
      // more than 12s (otherwise BSE stocks stay a minute without updates).
      await Promise.race([
        fetchBseBatch(batch),
        sleep(12000).then(() => { throw new Error('bse batch timeout'); })
      ]).catch(() => { bseLast = Date.now(); });
    }
  } finally { bseRunning = false; }
}

async function fetchOne(sym) {
  // BSE-only symbols return 404 on Groww (NSE) - never send them there,
  // otherwise the NSE poller puts them in the skip list and kills the BSE lane too.
  if (skip.has(sym) || bseOnly.has(sym)) return;
  inflight++;
  try {
    const r = await fetch(BASE + encodeURIComponent(sym) + '/latest', {
      headers: { 'user-agent': UA, accept: '*/*', referer: 'https://groww.in/' },
      signal: AbortSignal.timeout(7000)
    });
    if (r.status === 404 || r.status === 400) { skip.add(sym); okRun++; return; }
    if (!r.ok) {
      errRun++;
      const k = 'http' + r.status;
      errs[k] = (errs[k] || 0) + 1;
      return;
    }
    const j = await r.json();
    const ltp = Number(j && j.ltp);
    if (!Number.isFinite(ltp) || ltp <= 0) { skip.add(sym); okRun++; return; }
    okRun++;
    map.set(sym, {
      p: ltp,
      pct: Number(j.dayChangePerc),
      c: Number(j.dayChange),
      o: Number(j.open),
      h: Number(j.high),
      l: Number(j.low),
      pc: Number(j.close),
      v: Number(j.volume),
      at: Date.now()
    });
  } catch (e) {
    errRun++;
    const k = e.name === 'TimeoutError' ? 'timeout' : (e.cause && e.cause.code) || e.name || 'err';
    errs[k] = (errs[k] || 0) + 1;
  } finally {
    inflight--;
  }
}

/* Pick the symbols with the oldest data - the ones that need it most first. */
function pick(n, pool) {
  if (n <= 0 || !pool.length) return [];
  const now = Date.now();
  const pool2 = pool.filter(s => !skip.has(s));
  if (!pool2.length) return [];
  const scored = new Array(pool2.length);
  for (let i = 0; i < pool2.length; i++) {
    const q = map.get(pool2[i]);
    scored[i] = [q ? now - q.at : 1e12, pool2[i]];
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, n).map(x => x[1]);
}

/* The UI tells which symbols are on screen right now -
   their price is refreshed first (~1-2 seconds). */
function setWatch(list) {
  const now = Date.now();
  // Merge: watchlists from several tabs/devices are refreshed first together.
  for (const s of list || []) {
    const k = String(s).toUpperCase();
    if (k) watch.set(k, now);
  }
  // Drop symbols not seen for over 10 minutes - otherwise the watch list
  // grows to thousands while scrolling.
  for (const [k, t] of watch) if (now - t > 10 * 60 * 1000) watch.delete(k);
  lastUse = now;
  loop();
  bseLoop();
}

async function loop() {
  if (running) return;
  running = true;
  bseLoop();
  const bucket = { t: Date.now(), n: 0 };
  try {
    while (Date.now() - lastUse < 3 * 60 * 1000 && marketOpen()) {
      // token bucket
      const now = Date.now();
      bucket.n = Math.min(rps * 2, bucket.n + ((now - bucket.t) / 1000) * rps);
      bucket.t = now;
      const room = Math.min(conc - inflight, Math.floor(bucket.n));
      if (room <= 0) { await sleep(25); continue; }
      // 1) stocks on screen (watch) - first
      // 2) NSE bulk list (liquid names) - the other 75%
      // 3) full universe — whatever is left
      const nowW = Date.now();
      for (const [s, ts] of watch) if (nowW - ts > 90 * 1000) watch.delete(s);
      const wl = [...watch.keys()].filter(s => !bseOnly.has(s));
      const wantWatch = Math.min(wl.length, room);
      const left = room - wantWatch;
      const wantTop = Math.round(left * 0.75);
      const batch = pick(wantWatch, wl)
        .concat(pick(wantTop, top))
        .concat(pick(left - wantTop, rest));
      if (!batch.length) { await sleep(200); continue; }
      bucket.n -= batch.length;
      await Promise.all(batch.map(fetchOne));

      // auto-tune: more errors -> lower the rate, all good -> raise it to the ceiling
      if (errRun > Math.max(12, okRun / 8)) {
        rps = Math.max(minRps, Math.round(rps * 0.6));
        conc = Math.max(4, conc - 2);
        okRun = errRun = 0;
        await sleep(400);
      } else if (okRun > 120) {
        rps = Math.min(maxRps, rps + 6);
        conc = Math.min(22, conc + 1);
        okRun = errRun = 0;
      }
    }
  } finally { running = false; }
}

/* The UI asked: if the loop is stopped, start it, and return the map. */
function prices(only) {
  lastUse = Date.now();
  loop();
  bseLoop();
  const now = Date.now();
  const out = [];
  const filter = only && only.length ? new Set(only.map(s => String(s).toUpperCase())) : null;
  for (const [sym, q] of map) {
    if (filter && !filter.has(sym)) continue;
    out.push([sym, q.p, Number.isFinite(q.pct) ? q.pct : null, now - q.at, Number.isFinite(q.c) ? q.c : null]);
  }
  return out;
}

function stats() {
  return {
    symbols: top.length + rest.length, top: top.length, rest: rest.length,
    watch: watch.size, tracked: map.size, skipped: skip.size, bseSkipped: bseSkip.size, running, rps, conc, inflight,
    bseOnly: bseOnly.size, bseRunning, bseAgo: bseLast ? Date.now() - bseLast : -1,
    bseCursor, bseMissed: bseMiss.size,
    bseWatch: [...watch.keys()].filter(s => bseOnly.has(s)).slice(0, 10),
    bseLastBatch: (global.__bseLastBatch || []).slice(0, 20),
    errors: errs, marketOpen: marketOpen()
  };
}

module.exports = { setUniverse, setWatch, prices, stats, marketOpen };
