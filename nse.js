/* ====================================================================
   NSE LIVE DATA (exchange ke apne public endpoints se).

   Kya milta hai:
   - /api/allIndices            -> saare NSE indices ke live last/change/OHL
   - /api/option-chain-v3       -> poora option chain: LTP, change, OI,
                                   change in OI, volume, IV, bid/ask
   - /api/option-chain-contract-info -> expiry + strike list
   - /api/marketStatus          -> market open/closed + trade date

   Ye NSE ki apni website ke endpoints hain (koi broker login nahi).
   Data jaise hi NSE deta hai waise hi milta hai - isme hum delay nahi
   jodte. Chhota memory cache (0.6-1 s) sirf isliye hai ki 1s polling par
   NSE ko baar-baar same request na jaaye.
   ==================================================================== */
'use strict';

const BASE = 'https://www.nseindia.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
/* Circuit breaker: NSE cloud (Render) IP block kar de to har request par
   7 second waste na ho. 3 fail ke baad 5 minute ke liye skip. */
let fails = 0, cooldownUntil = 0;

/* Ek network call (cache-buster ke saath) + memo update. */
function refreshKey(key, path, referer) {
  if (inflight.has(key)) return inflight.get(key);
  // Cache-buster zaroori hai: bina iske NSE ka CDN purana (1 min tak) jawab
  // deta hai aur data "freeze" lagta hai.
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

/* Stale-while-revalidate: purana snapshot turant do, naya background mein
   aata rahe. Isse UI mein 700ms ka wait nahi dikhta. */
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
   NSE ke index-wise stock endpoints se ek saath saikdon stocks ke live
   last price mil jaate hain: NIFTY 500 + SMALLCAP 250 + NIFTY IPO
   (~885 stocks, market ke sabse traded naam). */
const STOCK_SETS = [
  { idx: 'NIFTY 500', ttl: 8000 },
  { idx: 'NIFTY SMALLCAP 250', ttl: 45000 },
  { idx: 'NIFTY IPO', ttl: 300000 }
];
let stockMap = new Map();
let stockAt = 0, stockBusy = false, stockLastUse = 0;

/* Market hours (IST): Mon-Fri 09:10 - 15:35. Band market mein NSE ko
   baar-baar nahi chedte. */
function marketOpen() {
  const d = new Date(Date.now() + 19800000);
  const wd = d.getUTCDay();
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return wd >= 1 && wd <= 5 && m >= 550 && m <= 935;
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
      } catch (e) { /* ek index fail ho to baaki chalte rahein */ }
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

/* NSE "2026-12-22" -> "22-Dec-2026" (jo format NSE API maangta hai) */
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
    // NSE ko expiry dena zaroori hai, warna khaali chain aati hai.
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

/* Expiry + strike list (jab chain khaali ho tab bhi expiry pata chale). */
async function optionExpiries(symbol) {
  const d = await getJSON('/api/option-chain-contract-info?symbol=' + encodeURIComponent(String(symbol || '').toUpperCase()),
    BASE + '/option-chain', 30000);
  return {
    expiries: (d && d.expiryDates || []).map(isoExpiry),
    strikes: (d && d.strikePrice || []).map(num).filter(x => x != null)
  };
}

/* NSE tak pahunch rahe hain ya nahi - cloud par ye 403 ho sakta hai. */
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
  // bulk stock list (cloud par block ho sakta hai)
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
