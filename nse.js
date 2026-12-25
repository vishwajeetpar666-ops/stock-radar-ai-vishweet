/* ====================================================================
   NSE LIVE DATA (from the exchange's own public endpoints).

   What you get:
   - /api/allIndices            -> live last/change/OHL of all NSE indices
   - /api/option-chain-v3       -> full option chain: LTP, change, OI,
                                   change in OI, volume, IV, bid/ask
   - /api/option-chain-contract-info -> expiry + strike list
   - /api/marketStatus          -> market open/closed + trade date

   These are NSE's own website endpoints (no broker login).
   Data is served exactly as NSE gives it - we add no delay
   to it. The small memory cache (0.6-1 s) exists only so 1s polling
   so the same request is not sent to NSE again and again.
   ==================================================================== */
'use strict';

const BASE = 'https://www.nseindia.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CAL = require('./market-calendar');

function headers(referer) {
  return {
    'user-agent': UA,
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
    pragma: 'no-cache',
    referer: referer || (BASE + '/'),
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors'
  };
}

const memo = new Map();
const inflight = new Map();
/* Circuit breaker: if the NSE cloud (Render) IP gets blocked, do not waste
   7 seconds on every request. After 3 failures, skip for 5 minutes. */
let fails = 0, cooldownUntil = 0;

/* One network call (with a cache-buster) + memo update. */
function refreshKey(key, path, referer) {
  if (inflight.has(key)) return inflight.get(key);
  // Cache-buster is essential: without it NSE's CDN answers with old data
  // (up to 1 min) and the data looks "frozen".
  const bust = (path.includes('?') ? '&' : '?') + '_=' + Date.now() + Math.random().toString(36).slice(2, 6);
  const p = (async () => {
    let r;
    try {
      r = await fetch(BASE + path + bust, {
        headers: headers(referer),
        signal: AbortSignal.timeout(7000)
      });
    } catch (err) {
      fails++; if (fails >= 3) cooldownUntil = Date.now() + 5 * 60 * 1000;
      throw err;
    }
    if (!r.ok) {
      if (r.status === 403 || r.status === 401) cooldownUntil = Date.now() + 10 * 60 * 1000;
      else { fails++; if (fails >= 3) cooldownUntil = Date.now() + 5 * 60 * 1000; }
      const e = new Error('NSE ' + r.status);
      e.status = r.status;
      throw e;
    }
    fails = 0;
    const txt = await r.text();
    let data;
    try { data = JSON.parse(txt); } catch { throw new Error('NSE bad json'); }
    memo.set(key, { at: Date.now(), data });
    return data;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* Stale-while-revalidate: serve the old snapshot instantly, the new one
   keeps coming in the background. So the UI never shows a 700ms wait. */
async function getJSON(path, referer, ttlMs) {
  if (Date.now() < cooldownUntil) {
    const e = new Error('NSE temporarily blocked this server');
    e.status = 403;
    throw e;
  }
  const key = path;
  const ttl = ttlMs == null ? 800 : ttlMs;
  const hit = memo.get(key);
  if (hit) {
    if (Date.now() - hit.at < ttl) return hit.data;
    refreshKey(key, path, referer).catch(() => {});   // background
    return hit.data;
  }
  return refreshKey(key, path, referer);
}

/* ---------- indices ---------- */
async function indices() {
  const d = await getJSON('/api/allIndices', BASE + '/market-data/live-market-indices', 900);
  const rows = (d && Array.isArray(d.data)) ? d.data : [];
  return rows.map(x => ({
    name: x.index || x.indexSymbol,
    symbol: x.indexSymbol || x.index,
    last: num(x.last),
    change: num(x.variation),
    pct: num(x.percentChange),
    open: num(x.open),
    high: num(x.high),
    low: num(x.low),
    prevClose: num(x.previousClose),
    yearHigh: num(x.yearHigh),
    yearLow: num(x.yearLow),
    time: x.timeVal || ''
  })).filter(x => x.name && x.last != null);
}

async function marketStatus() {
  const d = await getJSON('/api/marketStatus', BASE + '/', 1500);
  return d && d.marketState ? d.marketState : [];
}

/* ---------- live stock prices (bulk) ----------
   Live prices for hundreds of stocks at once from NSE's index-wise stock endpoints
   last prices are available: NIFTY 500 + SMALLCAP 250 + NIFTY IPO
   (~885 stocks, the market's most traded names). */
const STOCK_SETS = [
  { idx: 'NIFTY 500', ttl: 8000 },
  { idx: 'NIFTY SMALLCAP 250', ttl: 45000 },
  { idx: 'NIFTY IPO', ttl: 300000 }
];
let stockMap = new Map();
let stockAt = 0, stockBusy = false, stockLastUse = 0;

/* Market hours (IST): Mon-Fri 09:10 - 15:35. When the market is closed
   we do not keep hitting NSE. */
function marketOpen() {
  const d = new Date(Date.now() + 19800000);
  const wd = d.getUTCDay();
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  // Holidays (and weekends) are handled by the shared calendar.
  return wd >= 1 && wd <= 5 && !CAL.isHoliday() && m >= 550 && m <= 935;
}

async function refreshStocks() {
  if (stockBusy) return stockMap;
  stockBusy = true;
  try {
    const out = new Map();
    for (const s of STOCK_SETS) {
      try {
        const d = await getJSON('/api/equity-stock-indices?index=' + encodeURIComponent(s.idx), BASE + '/market-data/live-equity-market', s.ttl);
        for (const r of (d && d.data) || []) {
          const sym = String(r.symbol || '').toUpperCase();
          if (!sym) continue;
          const prev = out.get(sym) || {};
          out.set(sym, {
            p: num(r.lastPrice) != null ? num(r.lastPrice) : prev.p,
            pct: num(r.pChange) != null ? num(r.pChange) : prev.pct,
            c: num(r.change) != null ? num(r.change) : prev.c,
            o: num(r.open), h: num(r.dayHigh), l: num(r.dayLow), pc: num(r.previousClose),
            t: r.lastUpdateTime || ''
          });
        }
      } catch (e) { /* if one index fails, the rest keep running */ }
    }
    if (out.size) { stockMap = out; stockAt = Date.now(); }
  } finally { stockBusy = false; }
  return stockMap;
}

async function liveStocks() {
  const now = Date.now();
  const prev = stockLastUse;
  stockLastUse = now;
  if (!stockMap.size) await refreshStocks();
  else {
    const age = now - stockAt;
    const stale = marketOpen() ? age > 8000 : age > 5 * 60 * 1000;
    const recentlyAsked = now - prev < 60000;
    if (stale && recentlyAsked) refreshStocks().catch(() => {});
  }
  return stockMap;
}

/* ---------- option chain ---------- */
function num(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/* NSE "22-Dec-2026" -> "2026-12-22" */
function isoExpiry(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s || '').trim());
  if (!m) return String(s || '');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    .indexOf(m[2].slice(0, 1).toUpperCase() + m[2].slice(1, 3).toLowerCase());
  if (mon < 0) return String(s);
  return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/* NSE "2026-12-22" -> "22-Dec-2026" (the format the NSE API wants) */
function nseExpiry(iso) {
  const s = String(iso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, mo, d] = s.split('-');
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(mo) - 1];
    return `${Number(d)}-${mon}-${y}`;
  }
  return s;
}

function side(o) {
  if (!o) return null;
  return {
    ltp: num(o.lastPrice),
    change: num(o.change),
    pct: num(o.pChange != null ? o.pChange : o.PChange),
    oi: num(o.openInterest),
    oiChange: num(o.changeinOpenInterest),
    oiPct: num(o.pchangeinOpenInterest),
    volume: num(o.totalTradedVolume),
    iv: num(o.impliedVolatility),
    bid: num(o.buyPrice1),
    bidQty: num(o.buyQuantity1),
    ask: num(o.sellPrice1),
    askQty: num(o.sellQuantity1),
    totalBuyQty: num(o.totalBuyQuantity),
    totalSellQty: num(o.totalSellQuantity),
    settle: num(o.underlyingValue),
    lastTrade: o.lastUpdateTime || ''
  };
}

/* type: 'Indices' | 'Equity' */
async function optionChain(symbol, type, expiry) {
  const sym = String(symbol || '').toUpperCase();
  const t = String(type || 'Indices');
  let exp = String(expiry || '').trim();
  let allExp = [];
  if (!exp) {
    // NSE requires the expiry, otherwise the chain comes back empty.
    const info = await optionExpiries(sym).catch(() => ({ expiries: [] }));
    allExp = info.expiries || [];
    exp = allExp[0] || '';
  }
  const q = '/api/option-chain-v3?type=' + encodeURIComponent(t) + '&symbol=' + encodeURIComponent(sym) +
    (exp ? '&expiry=' + encodeURIComponent(nseExpiry(exp)) : '');
  const d = await getJSON(q, BASE + '/option-chain', 700);
  const rec = (d && d.records) || {};
  const raw = Array.isArray(rec.data) ? rec.data : [];
  const expiries = (rec.expiryDates && rec.expiryDates.length ? rec.expiryDates : allExp).map(isoExpiry);
  const rows = raw.map(r => ({
    strike: num(r.strikePrice),
    CE: side(r.CE),
    PE: side(r.PE)
  })).filter(r => r.strike != null).sort((a, b) => a.strike - b.strike);
  let ceOi = 0, peOi = 0, ceVol = 0, peVol = 0;
  for (const r of rows) {
    if (r.CE) { ceOi += r.CE.oi || 0; ceVol += r.CE.volume || 0; }
    if (r.PE) { peOi += r.PE.oi || 0; peVol += r.PE.volume || 0; }
  }
  return {
    source: 'NSE',
    live: true,
    underlying: sym,
    type: t,
    expiry: isoExpiry(exp) || expiries[0] || '',
    expiries,
    spot: num(rec.underlyingValue),
    timestamp: rec.timestamp || '',
    rows,
    totals: { ceOi, peOi, ceVol, peVol },
    pcr: ceOi > 0 ? +(peOi / ceOi).toFixed(2) : null
  };
}

/* Expiry + strike list (so the expiry is known even when the chain is empty). */
async function optionExpiries(symbol) {
  const d = await getJSON('/api/option-chain-contract-info?symbol=' + encodeURIComponent(String(symbol || '').toUpperCase()),
    BASE + '/option-chain', 30000);
  return {
    expiries: (d && d.expiryDates || []).map(isoExpiry),
    strikes: (d && d.strikePrice || []).map(num).filter(x => x != null)
  };
}

/* Whether we can reach NSE - this may return 403 on the cloud. */
async function probe() {
  const out = { base: BASE, at: new Date().toISOString() };
  cooldownUntil = 0; fails = 0;
  memo.clear();
  const t0 = Date.now();
  try {
    const d = await getJSON('/api/allIndices?probe=' + Date.now(), BASE + '/', 0);
    out.indices = { ok: true, ms: Date.now() - t0, rows: (d.data || []).length };
  } catch (e) { out.indices = { ok: false, ms: Date.now() - t0, err: e.message }; }
  const t1 = Date.now();
  try {
    const d = await getJSON('/api/option-chain-contract-info?symbol=NIFTY&probe=' + Date.now(), BASE + '/option-chain', 0);
    out.options = { ok: true, ms: Date.now() - t1, expiries: (d.expiryDates || []).length };
  } catch (e) { out.options = { ok: false, ms: Date.now() - t1, err: e.message }; }
  // bulk stock list (may be blocked on the cloud)
  for (const [tag, path, ref] of [
    ['stocksA', '/api/equity-stock-indices?index=NIFTY%20500', BASE + '/market-data/live-equity-market'],
    ['stocksB', '/api/equity-stock-indices?index=NIFTY%20500', BASE + '/'],
    ['gainers', '/api/live-analysis-variations?index=gainers', BASE + '/market-data/top-gainers']
  ]) {
    const ts = Date.now();
    try {
      const d = await getJSON(path + ((path.includes('?')) ? '&' : '?') + 'probe=' + Date.now(), ref, 0);
      const n = Array.isArray(d.data) ? d.data.length : (d.NIFTY && d.NIFTY.data ? d.NIFTY.data.length : 0);
      out[tag] = { ok: true, ms: Date.now() - ts, n };
    } catch (e) { out[tag] = { ok: false, ms: Date.now() - ts, err: e.message }; }
  }
  return out;
}

module.exports = { indices, marketStatus, optionChain, optionExpiries, liveStocks, refreshStocks, probe, isoExpiry, nseExpiry, BASE };
