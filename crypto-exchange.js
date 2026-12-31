/* ====================================================================
   CRYPTO SPOT BRIDGE — the owner's OWN exchange account (spot only).

   Honest limits (do not remove):
   - No major crypto exchange offers a browser OAuth trading login like
     Zerodha Kite. The owner logs in on the exchange's own page, creates
     an API key there (Spot Trade ON, Withdrawals OFF, IP whitelist if
     available) and pastes key + secret here. The login password / 2FA
     is never seen by this app. Keys stay server-side only in
     data/crypto-exchange.json (mode 0600) and are never sent back to
     the browser.
   - SPOT ONLY. No futures, no options, no leverage, no margin — crypto
     derivatives are not permitted for Indian residents under FEMA.
   - Money stays on the exchange. This app never holds funds and has
     no deposit / withdrawal / KYC flow. It only places spot orders on
     the owner's own account.
   - India tax: 30% tax on crypto gains + 1% TDS (owner's own duty).
   - Safety caps: every order is capped (CRYPTO_MAX_ORDER_INR, default
     ₹10,000 per order), quantity must be > 0, only the exchange's own
     markets are used, and every order is logged.

   Exchanges: CoinDCX, WazirX (INR spot), Binance, Bybit, OKX (USDT spot).
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vault = require('./cred-vault');

const FILE = path.join(__dirname, 'data', 'crypto-exchange.json');
const MAX_INR = Math.max(100, Number(process.env.CRYPTO_MAX_ORDER_INR) || 10000);
const USD_INR = 88;                 // conservative, only for the USDT-quote cap
const TIMEOUT_MS = 15000;
const BAL_CACHE_MS = 15000;

const EXCHANGES = {
  coindcx: {
    label: 'CoinDCX', quote: 'INR', quoteLabel: '₹', inr: true, fields: ['apiKey', 'apiSecret'],
    apiPage: 'https://coindcx.com/app/settings/api-keys',
    steps: 'Create an API key with Spot Trading enabled and Withdrawals disabled. (CoinDCX may ask for an IP whitelist — leave it empty or add your server IP.)'
  },
  wazirx: {
    label: 'WazirX', quote: 'INR', quoteLabel: '₹', inr: true, fields: ['apiKey', 'apiSecret'],
    apiPage: 'https://wazirx.com/settings/api-keys',
    steps: 'Create an API key with Spot Trading enabled and Withdrawals disabled. WazirX spot accepts limit orders only, so a MARKET order is sent as a limit order at the best bid/ask.'
  },
  binance: {
    label: 'Binance', quote: 'USDT', quoteLabel: 'USDT', inr: false, fields: ['apiKey', 'apiSecret'],
    apiPage: 'https://www.binance.com/en/my/settings/api-management',
    steps: 'Create a System-generated API key with Spot trading enabled and Withdrawals disabled. Binance can be geo-restricted in India — if it refuses your IP, use an INR exchange (CoinDCX / WazirX).'
  },
  bybit: {
    label: 'Bybit', quote: 'USDT', quoteLabel: 'USDT', inr: false, fields: ['apiKey', 'apiSecret'],
    apiPage: 'https://www.bybit.com/app/user/api-management',
    steps: 'Create a read-write API key with Spot trading enabled and Withdrawals disabled.'
  },
  okx: {
    label: 'OKX', quote: 'USDT', quoteLabel: 'USDT', inr: false, fields: ['apiKey', 'apiSecret', 'passphrase'],
    apiPage: 'https://www.okx.com/account/my-api',
    steps: 'Create an API key (v5) with Trade permission and Withdrawals disabled. Keep the passphrase you set.'
  }
};

const cfg = {
  exchange: '',
  keys: {},
  verified: {},
  autoReal: false,
  tradeQuote: 1000,
  recent: [],
  log: []
};
let lastError = '';
let lastErrorAt = 0;
let balCache = null;   // { exch, at, data }
let tickCache = {};    // price cache
let instCache = {};    // per-exchange market/instrument caches

/* ---------------- tiny helpers ---------------- */
function err(msg, code) { const e = new Error(msg); e.code = code || 'CRYPTO_EXCHANGE'; return e; }
function hm256(secret, data) { return crypto.createHmac('sha256', secret).update(data).digest('hex'); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function log(text) {
  cfg.log.push({ at: Date.now(), text: String(text).slice(0, 240) });
  while (cfg.log.length > 60) cfg.log.shift();
}
function active() { return EXCHANGES[cfg.exchange] ? cfg.exchange : 'coindcx'; }
function maxQuote(ex) {
  const id = ex && EXCHANGES[ex] ? ex : active();
  return EXCHANGES[id].inr ? MAX_INR : Math.max(1, Math.round(MAX_INR / USD_INR));
}
function keysFor(ex) { return cfg.keys[ex] || {}; }
function hasKeys(ex) {
  const m = EXCHANGES[ex], k = cfg.keys[ex] || {};
  if (!k.apiKey || !k.apiSecret) return false;
  if (m.fields.includes('passphrase') && !k.passphrase) return false;
  return true;
}
function connected(ex) { const id = ex || active(); return hasKeys(id) && !!cfg.verified[id]; }

function decimalsOf(step) {
  const s = String(step == null ? '' : step).trim();
  if (!s || s === '0' || s === 'NaN') return 8;
  if (/e-/i.test(s)) return Math.min(12, Math.max(0, Number(s.split(/e-/i)[1]) || 0));
  if (/^1e\+/i.test(s)) return 0;
  const i = s.indexOf('.');
  return i < 0 ? 0 : Math.min(12, s.length - i - 1);
}
function floorDec(n, d) {
  const dd = Math.max(0, Math.min(12, Number(d) || 0));
  const f = Math.pow(10, dd);
  return Math.floor(Number(n) * f + 1e-9) / f;
}
function ceilDec(n, d) {
  const dd = Math.max(0, Math.min(12, Number(d) || 0));
  const f = Math.pow(10, dd);
  return Math.ceil(Number(n) * f - 1e-9) / f;
}
function fmt(n, d) {
  let s = Number(n).toFixed(Math.max(0, Math.min(12, Number(d) || 0)));
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return (s === '-0' || s === '') ? '0' : s;
}
function floorToStep(n, step) {
  const st = Number(step);
  if (!(st > 0)) return floorDec(n, 8);
  const d = decimalsOf(String(step));
  return floorDec(Math.floor(Number(n) / st + 1e-9) * st, d);
}
function roundTick(n, tick, dir) {
  const t = Number(tick);
  if (!(t > 0)) return Number(n);
  const d = decimalsOf(String(tick));
  const k = Number(n) / t;
  const m = dir === 'down' ? Math.floor(k + 1e-9) : dir === 'up' ? Math.ceil(k - 1e-9) : Math.round(k);
  return floorDec(Math.max(1, m) * t, d);
}

async function reqJson(url, opts, who) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* gone */ } }, TIMEOUT_MS) : null;
  let r = null, text = '';
  try {
    r = await fetch(url, Object.assign({}, opts || {}, ctrl ? { signal: ctrl.signal } : {}));
    text = await r.text();
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || 'network error';
    throw err((who || 'Exchange') + ' could not be reached: ' + msg, 'EX_NET');
  } finally { if (timer) clearTimeout(timer); }
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
  return { status: r.status, ok: r.ok, json: j, text: String(text || '').slice(0, 600) };
}
function shortMsg(v) {
  if (v == null) return '';
  let s = typeof v === 'string' ? v : (v.message || v.msg || v.error || JSON.stringify(v));
  if (typeof s !== 'string') s = String(s);
  return s.replace(/\s+/g, ' ').trim().slice(0, 220);
}

/* ---------------- config persistence ---------------- */
function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (j && typeof j === 'object') {
      if (EXCHANGES[j.exchange]) cfg.exchange = j.exchange;
      if (j.keys && typeof j.keys === 'object') {
        for (const ex of Object.keys(EXCHANGES)) {
          const k = j.keys[ex];
          if (k && typeof k === 'object') {
            const c = {};
            /* read full ciphertext first (encrypted values are longer),
               decrypt, then enforce plaintext length caps */
            if (k.apiKey) c.apiKey = vault.decrypt(String(k.apiKey)).slice(0, 200);
            if (k.apiSecret) c.apiSecret = vault.decrypt(String(k.apiSecret)).slice(0, 300);
            if (k.passphrase) c.passphrase = vault.decrypt(String(k.passphrase)).slice(0, 200);
            if (c.apiKey || c.apiSecret || c.passphrase) cfg.keys[ex] = c;
          }
        }
      }
      if (j.verified && typeof j.verified === 'object') {
        for (const ex of Object.keys(EXCHANGES)) if (Number(j.verified[ex]) > 0) cfg.verified[ex] = Number(j.verified[ex]);
      }
      cfg.autoReal = !!j.autoReal;
      if (Number(j.tradeQuote) > 0) cfg.tradeQuote = Number(j.tradeQuote);
      if (Array.isArray(j.recent)) cfg.recent = j.recent.slice(-40);
      if (Array.isArray(j.log)) cfg.log = j.log.slice(-60);
    }
  } catch (e) { /* first run */ }
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({
      exchange: active(), keys: vault.encryptKeyMap(cfg.keys), verified: cfg.verified,
      autoReal: cfg.autoReal, tradeQuote: cfg.tradeQuote,
      recent: cfg.recent.slice(-40), log: cfg.log.slice(-60)
    }, null, 2), { mode: 0o600 });
    try { fs.chmodSync(FILE, 0o600); } catch (e) { /* windows */ }
  } catch (e) { /* read-only disk */ }
}
load();

/* ---------------- normalized balances ---------------- */
function normBalances(quote, rows) {
  const all = {};
  for (const r of rows || []) {
    const a = String(r.asset || '').toUpperCase();
    if (!a) continue;
    if (!all[a]) all[a] = { free: 0, locked: 0 };
    all[a].free += Number(r.free) || 0;
    all[a].locked += Number(r.locked) || 0;
  }
  const q = all[quote] || { free: 0, locked: 0 };
  const assets = Object.keys(all).filter(a => a !== quote && (all[a].free > 0 || all[a].locked > 0))
    .map(a => ({ coin: a, free: all[a].free, locked: all[a].locked }))
    .sort((x, y) => (y.free + y.locked) - (x.free + x.locked)).slice(0, 25);
  return { at: Date.now(), quote, quoteFree: q.free, quoteLocked: q.locked, assets };
}

/* ====================================================================
   EXCHANGE ADAPTERS
   Each adapter: balances(keys), ticker(coin), instrument(coin),
   createOrder(...), orderStatus(...), cancelOrder(...)
   ==================================================================== */

/* ---------- CoinDCX (INR spot) ---------- */
const DCX = 'https://api.coindcx.com';
async function dcxPrivate(pathname, body, keys) {
  const payload = JSON.stringify(Object.assign({}, body || {}, { timestamp: Date.now() }));
  const res = await reqJson(DCX + pathname, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AUTH-APIKEY': keys.apiKey,
      'X-AUTH-SIGNATURE': hm256(keys.apiSecret, payload)
    },
    body: payload
  }, 'CoinDCX');
  const j = res.json;
  if (!res.ok || (j && j.code && Number(j.code) >= 400 && !Array.isArray(j))) {
    const msg = shortMsg(j && (j.message || j.error) ? (j.message || j.error) : (j || res.text || ('HTTP ' + res.status)));
    if (res.status === 401 || res.status === 403) {
      const e = err('CoinDCX rejected the API key: ' + msg + '. Check key, secret, IP whitelist and permissions.', 'EX_AUTH'); e.auth = true; throw e;
    }
    throw err('CoinDCX: ' + (msg || ('HTTP ' + res.status)));
  }
  return j;
}
function dcxOrder(o) {
  if (!o) return { orderId: '', status: 'UNKNOWN', filledQty: 0, avgPrice: 0 };
  const st = String(o.status || '').toLowerCase();
  const status = st === 'filled' ? 'FILLED'
    : (st === 'rejected') ? 'REJECTED'
    : (st === 'cancelled' || st === 'canceled') ? 'CANCELED'
    : (st === 'partially_filled' || st === 'partially_filled_cancelled' || st === 'partially_cancelled') ? (st === 'partially_filled' ? 'PARTIAL' : 'CANCELED')
    : 'OPEN';
  const total = Number(o.total_quantity) || 0;
  const rem = Number(o.remaining_quantity);
  let filled = Number(o.filled_quantity);
  if (!(filled >= 0) || filled == null) filled = (Number.isFinite(rem) && total > 0) ? Math.max(0, total - rem) : (st === 'filled' && total > 0 ? total : 0);
  const avg = Number(o.avg_price) || 0;
  return { orderId: String(o.id || o.client_order_id || ''), status, filledQty: +Number(filled || 0).toFixed(10), avgPrice: avg, rawStatus: st, clientOrderId: String(o.client_order_id || '') };
}
const DCX_ADAPTER = {
  async balances(keys) {
    const j = await dcxPrivate('/exchange/v1/users/balances', {}, keys);
    const arr = Array.isArray(j) ? j : (j && Array.isArray(j.balances) ? j.balances : []);
    return normBalances('INR', arr.map(x => ({ asset: x.currency || x.asset, free: x.balance, locked: x.locked_balance })));
  },
  async ticker(coin) {
    const res = await reqJson(DCX + '/exchange/ticker', { headers: { 'Accept': 'application/json' } }, 'CoinDCX');
    if (!res.ok || !Array.isArray(res.json)) throw err('CoinDCX price feed is not answering right now.');
    const m = res.json.find(x => String(x.market || '').toUpperCase() === coin + 'INR');
    if (!m) throw err(coin + ' has no ' + coin + 'INR spot market on CoinDCX.');
    return { last: Number(m.last_price) || 0, bid: Number(m.bid) || Number(m.last_price) || 0, ask: Number(m.ask) || Number(m.last_price) || 0 };
  },
  async instrument(coin) {
    const key = 'dcx';
    if (!instCache[key] || Date.now() - instCache[key].at > 10 * 60 * 1000) {
      const res = await reqJson(DCX + '/exchange/v1/markets_details', { headers: { 'Accept': 'application/json' } }, 'CoinDCX');
      if (!res.ok || !Array.isArray(res.json)) throw err('CoinDCX market list is not answering right now.');
      instCache[key] = { at: Date.now(), arr: res.json };
    }
    const m = instCache[key].arr.find(x => String(x.coindcx_name || '').toUpperCase() === coin + 'INR');
    if (!m || String(m.status || '').toLowerCase() !== 'active') throw err(coin + ' is not listed for spot trading on CoinDCX (INR market).');
    const qd = Number(m.target_currency_precision);
    const step = Number(m.step) > 0 ? Number(m.step) : Math.pow(10, -(Number.isFinite(qd) ? qd : 8));
    return {
      symbol: coin + 'INR', qtyDecimals: decimalsOf(String(step)), step,
      minQty: Number(m.min_quantity) || 0, minNotional: Number(m.min_notional) || 0,
      priceDecimals: Math.max(0, Math.min(8, Number(m.base_currency_precision) || 2)),
      tick: Math.pow(10, -(Math.max(0, Math.min(8, Number(m.base_currency_precision) || 2))))
    };
  },
  async create(keys, inst, side, type, qty, price, ref) {
    const body = {
      side: side === 'SELL' ? 'sell' : 'buy',
      order_type: type === 'LIMIT' ? 'limit_order' : 'market_order',
      market: inst.symbol,
      total_quantity: Number(fmt(qty, inst.qtyDecimals)),
      client_order_id: 'sr' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    };
    if (type === 'LIMIT') body.price_per_unit = Number(fmt(price, inst.priceDecimals));
    const j = await dcxPrivate('/exchange/v1/orders/create', body, keys);
    const o = j && Array.isArray(j.orders) ? j.orders[0] : (Array.isArray(j) ? j[0] : j);
    const d = dcxOrder(o);
    if (!d.orderId) throw err('CoinDCX did not accept the order' + (j && (j.message || j.error) ? ': ' + shortMsg(j.message || j.error) : '.'));
    return d;
  },
  async status(keys, inst, orderId, clientOrderId) {
    const body = /^\d+$/.test(String(orderId)) ? { id: String(orderId) } : { client_order_id: String(clientOrderId || orderId) };
    const j = await dcxPrivate('/exchange/v1/orders/status', body, keys);
    const o = j && Array.isArray(j.orders) ? j.orders[0] : j;
    if (!o || (!o.id && !o.status)) throw err('CoinDCX order status not available yet.');
    const d = dcxOrder(o);
    if (!d.orderId) d.orderId = String(orderId);
    return d;
  },
  async cancel(keys, inst, orderId) {
    const body = /^\d+$/.test(String(orderId)) ? { id: Number(orderId) } : { client_order_id: String(orderId) };
    return dcxPrivate('/exchange/v1/orders/cancel', body, keys);
  }
};

/* ---------- WazirX (INR spot, Binance-style /sapi/v1) ---------- */
const WX = 'https://api.wazirx.com';
async function wxPrivate(method, pathname, params, keys, form) {
  const p = Object.assign({}, params || {}, { recvWindow: 10000, timestamp: Date.now() });
  const qs = new URLSearchParams(p).toString();
  const sig = hm256(keys.apiSecret, qs);
  let res;
  if (method === 'GET') {
    res = await reqJson(WX + pathname + '?' + qs + '&signature=' + sig, { method: 'GET', headers: { 'X-Api-Key': keys.apiKey, 'Accept': 'application/json' } }, 'WazirX');
  } else {
    const body = qs + (form && form.forceQuery ? '&' + new URLSearchParams(form.forceQuery).toString() : '');
    const signed = body + '&signature=' + hm256(keys.apiSecret, body);
    res = await reqJson(WX + pathname, {
      method, headers: { 'X-Api-Key': keys.apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: signed
    }, 'WazirX');
  }
  const j = res.json;
  if (!res.ok || (j && j.code && Number(j.code) < 0 && !Array.isArray(j))) {
    const msg = shortMsg(j && j.message ? j.message : (j || res.text || ('HTTP ' + res.status)));
    if (res.status === 401 || res.status === 403 || /signature|api key|unauthor/i.test(msg)) {
      const e = err('WazirX rejected the API key: ' + msg + '. Check key, secret and permissions.', 'EX_AUTH'); e.auth = true; throw e;
    }
    throw err('WazirX: ' + (msg || ('HTTP ' + res.status)));
  }
  return j;
}
function wxOrder(o) {
  if (!o || (o.id == null && !o.status)) return { orderId: '', status: 'UNKNOWN', filledQty: 0, avgPrice: 0 };
  const st = String(o.status || '').toLowerCase();
  const status = st === 'done' || st === 'filled' ? 'FILLED'
    : (st === 'cancel' || st === 'cancelled' || st === 'canceled') ? 'CANCELED'
    : st === 'rejected' ? 'REJECTED'
    : (st === 'part' || st === 'partially_filled') ? 'PARTIAL' : 'OPEN';
  const orig = Number(o.origQty || o.quantity) || 0;
  const ex = Number(o.executedQty || o.filled_quantity);
  const filled = Number.isFinite(ex) && ex > 0 ? ex : (status === 'FILLED' ? orig : 0);
  const px = Number(o.price) || 0;
  return { orderId: String(o.id != null ? o.id : ''), status, filledQty: +filled.toFixed(10), avgPrice: (status === 'FILLED' || status === 'PARTIAL') ? px : 0, rawStatus: st };
}
async function wxInfo() {
  if (!instCache.wx || Date.now() - instCache.wx.at > 10 * 60 * 1000) {
    const res = await reqJson(WX + '/sapi/v1/exchangeInfo', { headers: { 'Accept': 'application/json' } }, 'WazirX');
    if (!res.ok || !res.json || !Array.isArray(res.json.symbols)) throw err('WazirX market list is not answering right now.');
    instCache.wx = { at: Date.now(), symbols: res.json.symbols };
  }
  return instCache.wx.symbols;
}
const WX_ADAPTER = {
  async balances(keys) {
    const j = await wxPrivate('GET', '/sapi/v1/funds', {}, keys);
    const arr = Array.isArray(j) ? j : (j && Array.isArray(j.balances) ? j.balances : []);
    return normBalances('INR', arr.map(x => ({ asset: x.asset, free: x.free, locked: x.locked })));
  },
  async ticker(coin) {
    const sym = coin.toLowerCase() + 'inr';
    const res = await reqJson(WX + '/sapi/v1/ticker/24hr?symbol=' + encodeURIComponent(sym), { headers: { 'Accept': 'application/json' } }, 'WazirX');
    if (!res.ok || !res.json || res.json.lastPrice == null) throw err(coin + ' has no ' + coin + 'INR spot market on WazirX.');
    const last = Number(res.json.lastPrice) || 0;
    return { last, bid: Number(res.json.bidPrice) || last, ask: Number(res.json.askPrice) || last };
  },
  async instrument(coin) {
    const symbols = await wxInfo();
    const m = symbols.find(s => String(s.symbol || '').toLowerCase() === coin.toLowerCase() + 'inr');
    if (!m || String(m.status || '').toLowerCase() !== 'trading') throw err(coin + ' is not trading on WazirX (INR market).');
    const filters = Array.isArray(m.filters) ? m.filters : [];
    const pf = filters.find(f => String(f.filterType || '').toUpperCase() === 'PRICE_FILTER') || {};
    const lf = filters.find(f => String(f.filterType || '').toUpperCase() === 'LOT_SIZE') || {};
    const nf = filters.find(f => /NOTIONAL/i.test(String(f.filterType || ''))) || {};
    const qd = Math.max(0, Math.min(8, Number(m.baseAssetPrecision) || 8));
    const tick = Number(pf.tickSize) > 0 ? Number(pf.tickSize) : Math.pow(10, -Math.min(8, Number(m.quoteAssetPrecision) || 2));
    const step = Number(lf.stepSize) > 0 ? Number(lf.stepSize) : Math.pow(10, -qd);
    return {
      symbol: coin.toLowerCase() + 'inr', qtyDecimals: decimalsOf(String(qd ? Math.pow(10, -qd) : step)), step,
      minQty: Math.max(Number(lf.minQty) || 0, 0), minNotional: Number(nf.minNotional) || 0,
      priceDecimals: decimalsOf(String(tick)), tick
    };
  },
  async create(keys, inst, side, type, qty, price, ref) {
    // WazirX spot only accepts limit / stop_limit. A MARKET order becomes a
    // marketable limit order at the best ask (buy) or best bid (sell).
    let execPrice;
    if (type === 'LIMIT') execPrice = roundTick(price, inst.tick, 'nearest');
    else if (side === 'BUY') execPrice = roundTick(ref.ask || ref.last, inst.tick, 'up');
    else execPrice = roundTick(ref.bid || ref.last, inst.tick, 'down');
    if (!(execPrice > 0)) throw err('Price unavailable for ' + inst.symbol + ' — try a LIMIT order.');
    const j = await wxPrivate('POST', '/sapi/v1/order', {
      symbol: inst.symbol, side: side === 'SELL' ? 'sell' : 'buy', type: 'limit',
      quantity: fmt(qty, inst.qtyDecimals), price: fmt(execPrice, inst.priceDecimals),
      clientOrderId: 'sr' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    }, keys);
    const o = Array.isArray(j) ? j[0] : j;
    const d = wxOrder(o);
    if (!d.orderId) throw err('WazirX did not accept the order.');
    d.note = type === 'MARKET' ? 'Sent as a limit order at the best ' + (side === 'BUY' ? 'ask' : 'bid') + ' (' + execPrice + ' INR).' : '';
    d.sentPrice = execPrice;
    return d;
  },
  async status(keys, inst, orderId) {
    let qs = new URLSearchParams({ orderId: String(orderId), recvWindow: 10000, timestamp: Date.now() }).toString();
    let signed = qs + '&signature=' + hm256(keys.apiSecret, qs);
    let res = await reqJson(WX + '/sapi/v1/order/?' + signed, { method: 'GET', headers: { 'X-Api-Key': keys.apiKey, 'Accept': 'application/json' } }, 'WazirX');
    if (res.status === 404) {
      qs = new URLSearchParams({ orderId: String(orderId), recvWindow: 10000, timestamp: Date.now() }).toString();
      signed = qs + '&signature=' + hm256(keys.apiSecret, qs);
      res = await reqJson(WX + '/sapi/v1/order?' + signed, { method: 'GET', headers: { 'X-Api-Key': keys.apiKey, 'Accept': 'application/json' } }, 'WazirX');
    }
    const j = res.json;
    if (!res.ok || !j || (j.code && Number(j.code) < 0)) {
      const msg = shortMsg(j && j.message ? j.message : (j || res.text || ('HTTP ' + res.status)));
      if (res.status === 401 || res.status === 403) { const e = err('WazirX rejected the API key: ' + msg, 'EX_AUTH'); e.auth = true; throw e; }
      throw err('WazirX: ' + (msg || ('HTTP ' + res.status)));
    }
    const d = wxOrder(Array.isArray(j) ? j[0] : j);
    if (!d.orderId) d.orderId = String(orderId);
    return d;
  },
  async cancel(keys, inst, orderId) {
    return wxPrivate('DELETE', '/sapi/v1/order', { symbol: inst.symbol, orderId: String(orderId) }, keys);
  }
};

/* ---------- Binance (USDT spot) ---------- */
const BN = 'https://api.binance.com';
async function bnPrivate(method, pathname, params, keys) {
  const all = Object.assign({}, params || {}, { recvWindow: 5000, timestamp: Date.now() });
  const qs = new URLSearchParams(all).toString();
  const url = BN + pathname + '?' + qs + '&signature=' + hm256(keys.apiSecret, qs);
  const res = await reqJson(url, { method, headers: { 'X-MBX-APIKEY': keys.apiKey, 'Accept': 'application/json' } }, 'Binance');
  const j = res.json;
  if (!res.ok || (j && j.code && Number(j.code) < 0)) {
    const msg = shortMsg(j && j.msg ? j.msg : (j || res.text || ('HTTP ' + res.status)));
    if (res.status === 401 || res.status === 403 || (j && (Number(j.code) === -2014 || Number(j.code) === -2015))) {
      const e = err('Binance rejected the API key: ' + msg + '. Check key, secret, IP whitelist and permissions.', 'EX_AUTH'); e.auth = true; throw e;
    }
    throw err('Binance: ' + (msg || ('HTTP ' + res.status)));
  }
  return j;
}
function bnOrder(o) {
  if (!o || (!o.orderId && !o.status)) return { orderId: '', status: 'UNKNOWN', filledQty: 0, avgPrice: 0 };
  const st = String(o.status || '').toUpperCase();
  const status = st === 'FILLED' ? 'FILLED' : st === 'REJECTED' ? 'REJECTED' : (st === 'CANCELED' || st === 'EXPIRED') ? 'CANCELED'
    : st === 'PARTIALLY_FILLED' ? 'PARTIAL' : 'OPEN';
  const filled = Number(o.executedQty) || 0;
  const quote = Number(o.cummulativeQuoteQty) || 0;
  const avg = Number(o.avgPrice) > 0 ? Number(o.avgPrice) : (filled > 0 && quote > 0 ? quote / filled : 0);
  return { orderId: String(o.orderId || ''), status, filledQty: +filled.toFixed(10), avgPrice: +Number(avg || 0).toFixed(8), rawStatus: st };
}
async function bnInstrument(coin) {
  const sym = coin + 'USDT';
  if (!instCache['bn:' + sym] || Date.now() - instCache['bn:' + sym].at > 12 * 3600 * 1000) {
    const res = await reqJson(BN + '/api/v3/exchangeInfo?symbol=' + encodeURIComponent(sym), { headers: { 'Accept': 'application/json' } }, 'Binance');
    if (!res.ok || !res.json || !Array.isArray(res.json.symbols) || !res.json.symbols.length) throw err(coin + ' is not listed for spot trading on Binance (' + sym + ').');
    instCache['bn:' + sym] = { at: Date.now(), s: res.json.symbols[0] };
  }
  const s = instCache['bn:' + sym].s;
  if (String(s.status || '') !== 'TRADING') throw err(sym + ' is not trading on Binance right now.');
  const filters = Array.isArray(s.filters) ? s.filters : [];
  const lf = filters.find(f => f.filterType === 'LOT_SIZE') || {};
  const pf = filters.find(f => f.filterType === 'PRICE_FILTER') || {};
  const nf = filters.find(f => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL') || {};
  const step = Number(lf.stepSize) > 0 ? Number(lf.stepSize) : 0.00000001;
  const tick = Number(pf.tickSize) > 0 ? Number(pf.tickSize) : 0.00000001;
  const qd = decimalsOf(String(lf.stepSize || '0.00000001')) || 8;
  return {
    symbol: sym, qtyDecimals: qd, step, minQty: Number(lf.minQty) || 0,
    minNotional: Number(nf.minNotional) || Number(nf.minNotional || 0) || 0,
    priceDecimals: decimalsOf(String(pf.tickSize || '0.00000001')) || 2, tick
  };
}
const BN_ADAPTER = {
  async balances(keys) {
    const j = await bnPrivate('GET', '/api/v3/account', {}, keys);
    const arr = Array.isArray(j && j.balances) ? j.balances : [];
    return normBalances('USDT', arr.map(x => ({ asset: x.asset, free: x.free, locked: x.locked })));
  },
  async ticker(coin) {
    const sym = coin + 'USDT';
    const res = await reqJson(BN + '/api/v3/ticker/24hr?symbol=' + encodeURIComponent(sym), { headers: { 'Accept': 'application/json' } }, 'Binance');
    if (!res.ok || !res.json || res.json.lastPrice == null) throw err(coin + ' has no ' + sym + ' spot market on Binance.');
    const last = Number(res.json.lastPrice) || 0;
    return { last, bid: Number(res.json.bidPrice) || last, ask: Number(res.json.askPrice) || last };
  },
  instrument(coin) { return bnInstrument(coin); },
  async create(keys, inst, side, type, qty, price) {
    const params = {
      symbol: inst.symbol, side: side === 'SELL' ? 'SELL' : 'BUY',
      type: type === 'LIMIT' ? 'LIMIT' : 'MARKET',
      quantity: fmt(qty, inst.qtyDecimals),
      newClientOrderId: 'sr' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    };
    if (type === 'LIMIT') { params.price = fmt(price, inst.priceDecimals); params.timeInForce = 'GTC'; }
    const j = await bnPrivate('POST', '/api/v3/order', params, keys);
    const d = bnOrder(j);
    if (!d.orderId) throw err('Binance did not accept the order.');
    return d;
  },
  async status(keys, inst, orderId) {
    const j = await bnPrivate('GET', '/api/v3/order', { symbol: inst.symbol, orderId: String(orderId) }, keys);
    const d = bnOrder(j);
    if (!d.orderId) d.orderId = String(orderId);
    return d;
  },
  async cancel(keys, inst, orderId) {
    return bnPrivate('DELETE', '/api/v3/order', { symbol: inst.symbol, orderId: String(orderId) }, keys);
  }
};

/* ---------- Bybit (USDT spot, v5) ---------- */
const BB = 'https://api.bybit.com';
async function bybitPrivate(method, pathname, query, body, keys) {
  const ts = String(Date.now());
  const recv = '10000';
  const payload = query || (body ? JSON.stringify(body) : '');
  const sign = hm256(keys.apiSecret, ts + keys.apiKey + recv + payload);
  const headers = {
    'X-BAPI-API-KEY': keys.apiKey, 'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': recv, 'X-BAPI-SIGN': sign,
    'Accept': 'application/json'
  };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await reqJson(BB + pathname + (query ? '?' + query : ''), { method, headers, body: body ? JSON.stringify(body) : undefined }, 'Bybit');
  const j = res.json || {};
  if (!res.ok || (j.retCode !== undefined && Number(j.retCode) !== 0)) {
    const msg = shortMsg(j.retMsg || j.message || res.text || ('HTTP ' + res.status));
    const code = Number(j.retCode) || res.status;
    if (res.status === 401 || [10003, 10004, 10005, 33004, 33001].includes(code)) {
      const e = err('Bybit rejected the API key: ' + msg + '. Check key, secret, IP whitelist and permissions.', 'EX_AUTH'); e.auth = true; throw e;
    }
    throw err('Bybit: ' + (msg || ('code ' + code)));
  }
  return j.result || {};
}
function bybitOrder(o) {
  if (!o || (!o.orderId && !o.orderStatus)) return { orderId: '', status: 'UNKNOWN', filledQty: 0, avgPrice: 0 };
  const st = String(o.orderStatus || '');
  const low = st.toLowerCase();
  const status = low === 'filled' ? 'FILLED' : low === 'rejected' ? 'REJECTED' : (low === 'cancelled' || low === 'canceled' || low === 'partiallyfilledcanceled') ? 'CANCELED'
    : low === 'partiallyfilled' ? 'PARTIAL' : 'OPEN';
  const filled = Number(o.cumExecQty) || 0;
  const avg = Number(o.avgPrice) || (filled > 0 && Number(o.cumExecValue) > 0 ? Number(o.cumExecValue) / filled : 0);
  return { orderId: String(o.orderId || ''), status, filledQty: +filled.toFixed(10), avgPrice: +Number(avg || 0).toFixed(8), rawStatus: st };
}
async function bybitInstrument(coin) {
  const sym = coin + 'USDT';
  if (!instCache['bb:' + sym] || Date.now() - instCache['bb:' + sym].at > 12 * 3600 * 1000) {
    const res = await reqJson(BB + '/v5/market/instruments-info?category=spot&symbol=' + encodeURIComponent(sym), { headers: { 'Accept': 'application/json' } }, 'Bybit');
    const list = res.ok && res.json && res.json.result && res.json.result.list;
    if (!Array.isArray(list) || !list.length) throw err(coin + ' is not listed for spot trading on Bybit (' + sym + ').');
    instCache['bb:' + sym] = { at: Date.now(), s: list[0] };
  }
  const s = instCache['bb:' + sym].s;
  if (s.status && String(s.status).toLowerCase() !== 'trading') throw err(sym + ' is not trading on Bybit right now.');
  const lf = s.lotSizeFilter || {};
  const pf = s.priceFilter || {};
  const step = Number(lf.basePrecision) > 0 ? Number(lf.basePrecision) : 0.000001;
  const tick = Number(pf.tickSize) > 0 ? Number(pf.tickSize) : 0.01;
  return {
    symbol: sym, qtyDecimals: decimalsOf(String(step)), step, minQty: Number(lf.minOrderQty) || 0,
    minNotional: Number(lf.minOrderAmt) || 0, priceDecimals: decimalsOf(String(tick)), tick
  };
}
const BB_ADAPTER = {
  async balances(keys) {
    const r = await bybitPrivate('GET', '/v5/account/wallet-balance', 'accountType=UNIFIED', null, keys);
    const list = (r.list && r.list[0] && Array.isArray(r.list[0].coin)) ? r.list[0].coin : [];
    return normBalances('USDT', list.map(c => {
      const locked = Number(c.locked) || 0;
      const wb = Number(c.walletBalance) || 0;
      const free = Number.isFinite(Number(c.availableToWithdraw)) && c.availableToWithdraw !== '' && c.availableToWithdraw != null ? Number(c.availableToWithdraw) : Math.max(0, wb - locked);
      return { asset: c.coin, free, locked };
    }));
  },
  async ticker(coin) {
    const sym = coin + 'USDT';
    const res = await reqJson(BB + '/v5/market/tickers?category=spot&symbol=' + encodeURIComponent(sym), { headers: { 'Accept': 'application/json' } }, 'Bybit');
    const row = res.ok && res.json && res.json.result && Array.isArray(res.json.result.list) ? res.json.result.list[0] : null;
    if (!row || row.lastPrice == null) throw err(coin + ' has no ' + sym + ' spot market on Bybit.');
    const last = Number(row.lastPrice) || 0;
    return { last, bid: Number(row.bid1Price) || last, ask: Number(row.ask1Price) || last };
  },
  instrument(coin) { return bybitInstrument(coin); },
  async create(keys, inst, side, type, qty, price) {
    const body = {
      category: 'spot', symbol: inst.symbol, side: side === 'SELL' ? 'Sell' : 'Buy',
      orderType: type === 'LIMIT' ? 'Limit' : 'Market',
      qty: fmt(qty, inst.qtyDecimals),
      orderLinkId: 'sr' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    };
    if (type === 'LIMIT') { body.price = fmt(price, inst.priceDecimals); body.timeInForce = 'GTC'; }
    else body.marketUnit = 'baseCoin';
    const r = await bybitPrivate('POST', '/v5/order/create', '', body, keys);
    if (!r.orderId) throw err('Bybit did not accept the order.');
    return { orderId: String(r.orderId), status: 'OPEN', filledQty: 0, avgPrice: 0, rawStatus: 'Created' };
  },
  async status(keys, inst, orderId) {
    const q = 'category=spot&orderId=' + encodeURIComponent(String(orderId));
    const r = await bybitPrivate('GET', '/v5/order/realtime', q, null, keys);
    const row = (r.list && r.list[0]) || null;
    if (!row) throw err('Bybit order status not available yet.');
    const d = bybitOrder(row);
    if (!d.orderId) d.orderId = String(orderId);
    return d;
  },
  async cancel(keys, inst, orderId) {
    return bybitPrivate('POST', '/v5/order/cancel', '', { category: 'spot', symbol: inst.symbol, orderId: String(orderId) }, keys);
  }
};

/* ---------- OKX (USDT spot, v5) ---------- */
const OK = 'https://www.okx.com';
async function okxPrivate(method, pathname, query, body, keys) {
  const ts = new Date().toISOString();
  const reqPath = pathname + (query ? '?' + query : '');
  const bodyStr = body ? JSON.stringify(body) : '';
  const sign = crypto.createHmac('sha256', keys.apiSecret).update(ts + method + reqPath + bodyStr).digest('base64');
  const headers = {
    'OK-ACCESS-KEY': keys.apiKey, 'OK-ACCESS-SIGN': sign, 'OK-ACCESS-TIMESTAMP': ts,
    'OK-ACCESS-PASSPHRASE': keys.passphrase || '', 'Accept': 'application/json', 'Content-Type': 'application/json'
  };
  const res = await reqJson(OK + reqPath, { method, headers, body: body ? bodyStr : undefined }, 'OKX');
  const j = res.json || {};
  if (!res.ok || String(j.code) !== '0') {
    const msg = shortMsg(j.msg || res.text || ('HTTP ' + res.status));
    if (res.status === 401 || ['50101', '50102', '50103', '50104', '50105', '50111', '50113', '50114'].includes(String(j.code))) {
      const e = err('OKX rejected the API key: ' + msg + '. Check key, secret, passphrase, IP whitelist and permissions.', 'EX_AUTH'); e.auth = true; throw e;
    }
    throw err('OKX: ' + (msg || ('code ' + j.code)));
  }
  return Array.isArray(j.data) ? j.data : [];
}
function okxOrder(o) {
  if (!o || (!o.ordId && !o.state)) return { orderId: '', status: 'UNKNOWN', filledQty: 0, avgPrice: 0 };
  const st = String(o.state || '').toLowerCase();
  const status = st === 'filled' ? 'FILLED' : (st === 'canceled' || st === 'mmp_canceled') ? 'CANCELED'
    : (st === 'partially_filled' || st === 'partiallyfilled') ? 'PARTIAL' : 'OPEN';
  const filled = Number(o.accFillSz) || 0;
  return { orderId: String(o.ordId || ''), status, filledQty: +filled.toFixed(10), avgPrice: +Number(Number(o.avgPx) > 0 ? Number(o.avgPx) : 0).toFixed(8), rawStatus: st };
}
async function okxInstrument(coin) {
  const instId = coin + '-USDT';
  if (!instCache['ok:' + instId] || Date.now() - instCache['ok:' + instId].at > 12 * 3600 * 1000) {
    const res = await reqJson(OK + '/api/v5/public/instruments?instType=SPOT&instId=' + encodeURIComponent(instId), { headers: { 'Accept': 'application/json' } }, 'OKX');
    const row = res.ok && res.json && Array.isArray(res.json.data) ? res.json.data[0] : null;
    if (!row) throw err(coin + ' is not listed for spot trading on OKX (' + instId + ').');
    instCache['ok:' + instId] = { at: Date.now(), s: row };
  }
  const s = instCache['ok:' + instId].s;
  if (s.state && String(s.state).toLowerCase() !== 'live') throw err(instId + ' is not trading on OKX right now.');
  const step = Number(s.lotSz) > 0 ? Number(s.lotSz) : 0.00000001;
  const tick = Number(s.tickSz) > 0 ? Number(s.tickSz) : 0.0001;
  return {
    symbol: instId, qtyDecimals: decimalsOf(String(s.lotSz || '0.00000001')), step,
    minQty: Number(s.minSz) || 0, minNotional: 0, priceDecimals: decimalsOf(String(s.tickSz || '0.0001')), tick
  };
}
const OK_ADAPTER = {
  async balances(keys) {
    const data = await okxPrivate('GET', '/api/v5/account/balance', '', null, keys);
    const details = (data[0] && Array.isArray(data[0].details)) ? data[0].details : [];
    return normBalances('USDT', details.map(c => ({
      asset: c.ccy, free: Number(c.availBal || c.cashBal || 0) || 0, locked: Number(c.frozenBal) || 0
    })));
  },
  async ticker(coin) {
    const instId = coin + '-USDT';
    const res = await reqJson(OK + '/api/v5/market/ticker?instId=' + encodeURIComponent(instId), { headers: { 'Accept': 'application/json' } }, 'OKX');
    const row = res.ok && res.json && Array.isArray(res.json.data) ? res.json.data[0] : null;
    if (!row || row.last == null) throw err(coin + ' has no ' + instId + ' spot market on OKX.');
    const last = Number(row.last) || 0;
    return { last, bid: Number(row.bidPx) || last, ask: Number(row.askPx) || last };
  },
  instrument(coin) { return okxInstrument(coin); },
  async create(keys, inst, side, type, qty, price) {
    const body = {
      instId: inst.symbol, tdMode: 'cash', side: side === 'SELL' ? 'sell' : 'buy',
      ordType: type === 'LIMIT' ? 'limit' : 'market',
      sz: fmt(qty, inst.qtyDecimals),
      clOrdId: 'sr' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    };
    if (type === 'LIMIT') body.px = fmt(price, inst.priceDecimals);
    else body.tgtCcy = 'base_ccy';
    const data = await okxPrivate('POST', '/api/v5/trade/order', '', body, keys);
    const row = data[0] || {};
    if (String(row.sCode || '0') !== '0' || !row.ordId) throw err('OKX: ' + shortMsg(row.sMsg || 'order was not accepted'));
    return { orderId: String(row.ordId), status: 'OPEN', filledQty: 0, avgPrice: 0, rawStatus: 'live' };
  },
  async status(keys, inst, orderId) {
    const data = await okxPrivate('GET', '/api/v5/trade/order', 'instId=' + encodeURIComponent(inst.symbol) + '&ordId=' + encodeURIComponent(String(orderId)), null, keys);
    const row = data[0] || null;
    if (!row) throw err('OKX order status not available yet.');
    const d = okxOrder(row);
    if (!d.orderId) d.orderId = String(orderId);
    return d;
  },
  async cancel(keys, inst, orderId) {
    const data = await okxPrivate('POST', '/api/v5/trade/cancel-order', '', { instId: inst.symbol, ordId: String(orderId) }, keys);
    const row = data[0] || {};
    if (String(row.sCode || '0') !== '0') throw err('OKX: ' + shortMsg(row.sMsg || 'cancel was not accepted'));
    return row;
  }
};

const ADAPTERS = { coindcx: DCX_ADAPTER, wazirx: WX_ADAPTER, binance: BN_ADAPTER, bybit: BB_ADAPTER, okx: OK_ADAPTER };
const QUOTE = { coindcx: 'INR', wazirx: 'INR', binance: 'USDT', bybit: 'USDT', okx: 'USDT' };
function adapter(ex) { return ADAPTERS[ex || active()]; }

/* ---------------- public module API ---------------- */

function exchangeList() {
  return Object.keys(EXCHANGES).map(id => ({
    id, label: EXCHANGES[id].label, quote: EXCHANGES[id].quote, quoteLabel: EXCHANGES[id].quoteLabel,
    fields: EXCHANGES[id].fields, apiPage: EXCHANGES[id].apiPage, steps: EXCHANGES[id].steps,
    configured: hasKeys(id), connected: connected(id)
  }));
}

function status() {
  const ex = active();
  const m = EXCHANGES[ex];
  const conn = connected(ex);
  const balances = (conn && balCache && balCache.exch === ex && Date.now() - balCache.at < 10 * 60 * 1000) ? balCache.data : null;
  const tq = Math.max(m.inr ? 100 : 2, Math.min(maxQuote(ex), Number(cfg.tradeQuote) || (m.inr ? 1000 : 15)));
  return {
    ok: true, exchange: ex, label: m.label, quote: m.quote, quoteLabel: m.quoteLabel,
    fields: m.fields, apiPage: m.apiPage, steps: m.steps,
    configured: hasKeys(ex), connected: conn, verifiedAt: cfg.verified[ex] || 0,
    maskedKey: (keysFor(ex).apiKey ? '••••' + String(keysFor(ex).apiKey).slice(-4) : ''),
    autoReal: !!cfg.autoReal && conn, autoRealWanted: !!cfg.autoReal,
    tradeQuote: tq, maxQuote: maxQuote(ex), maxInr: MAX_INR,
    lastError: lastError || '', lastErrorAt: lastErrorAt || 0,
    balances,
    recent: cfg.recent.slice(-12).reverse(),
    log: cfg.log.slice(-14).reverse(),
    exchanges: exchangeList(),
    note: 'Your own exchange account, SPOT only. No futures, options or leverage (not permitted for Indian residents under FEMA). Money stays on the exchange — this app never holds funds and has no deposit/withdrawal/KYC. Crypto gains: 30% tax + 1% TDS.'
  };
}

function setConfig(body) {
  const b = body || {};
  const prevEx = active();
  if (b.exchange !== undefined && b.exchange !== null && String(b.exchange).trim() !== '') {
    const ex = String(b.exchange).trim().toLowerCase();
    if (!EXCHANGES[ex]) throw err('Unknown exchange. Choose CoinDCX, WazirX, Binance, Bybit or OKX.');
    cfg.exchange = ex;
  }
  const ex = active();
  const m = EXCHANGES[ex];
  const touch = b.apiKey !== undefined || b.apiSecret !== undefined || b.passphrase !== undefined;
  if (touch) {
    const k = {
      apiKey: String(b.apiKey !== undefined ? b.apiKey : ((cfg.keys[ex] || {}).apiKey || '')).trim().slice(0, 200),
      apiSecret: String(b.apiSecret !== undefined ? b.apiSecret : ((cfg.keys[ex] || {}).apiSecret || '')).trim().slice(0, 300)
    };
    if (m.fields.includes('passphrase')) k.passphrase = String(b.passphrase !== undefined ? b.passphrase : ((cfg.keys[ex] || {}).passphrase || '')).trim().slice(0, 200);
    if (k.apiKey || k.apiSecret || k.passphrase) cfg.keys[ex] = k; else delete cfg.keys[ex];
    delete cfg.verified[ex];
    if (balCache && balCache.exch === ex) balCache = null;
    lastError = ''; lastErrorAt = 0;
  }
  if (ex !== prevEx) {
    lastError = ''; lastErrorAt = 0;
    if (cfg.autoReal && !connected(ex)) cfg.autoReal = false;
  }
  save();
  return status();
}

function forget(ex) {
  const id = ex && EXCHANGES[ex] ? ex : active();
  delete cfg.keys[id];
  delete cfg.verified[id];
  if (balCache && balCache.exch === id) balCache = null;
  if (cfg.autoReal && id === active()) cfg.autoReal = false;
  lastError = ''; lastErrorAt = 0;
  tickCache = {};
  log('DISCONNECTED ' + EXCHANGES[id].label + ' — API keys removed from this app.');
  save();
  return status();
}

async function test() {
  const ex = active();
  const m = EXCHANGES[ex];
  if (!hasKeys(ex)) throw err('Enter the ' + m.label + ' API key' + (m.fields.includes('passphrase') ? ', secret and passphrase' : ' and secret') + ' first.');
  try {
    const bal = await adapter(ex).balances(keysFor(ex));
    cfg.verified[ex] = Date.now();
    balCache = { exch: ex, at: Date.now(), data: bal };
    lastError = ''; lastErrorAt = 0;
    log('CONNECTED ' + m.label + ' — API key verified. Spot balance: ' + m.quoteLabel + (m.inr ? '' : ' ') + fmt(bal.quoteFree, 2) + ' available.');
    save();
    return { ok: true, balances: bal };
  } catch (e) {
    delete cfg.verified[ex];
    if (balCache && balCache.exch === ex) balCache = null;
    lastError = e.message || 'Connection failed'; lastErrorAt = Date.now();
    log('CONNECT FAILED ' + m.label + ': ' + lastError);
    save();
    throw e;
  }
}

async function refreshBalances(force) {
  const ex = active();
  if (!connected(ex)) return null;
  if (!force && balCache && balCache.exch === ex && Date.now() - balCache.at < BAL_CACHE_MS) return balCache.data;
  try {
    const data = await adapter(ex).balances(keysFor(ex));
    balCache = { exch: ex, at: Date.now(), data };
    return data;
  } catch (e) {
    if (e.auth) {
      delete cfg.verified[ex];
      cfg.autoReal = false;
      if (balCache && balCache.exch === ex) balCache = null;
      save();
    }
    lastError = e.message || 'Balance check failed'; lastErrorAt = Date.now();
    throw e;
  }
}

async function overview(force) {
  if (connected()) {
    try { await refreshBalances(!!force); } catch (e) { /* status carries lastError */ }
  }
  const st = status();
  if (st.connected && cfg.autoReal && !st.autoReal) st.autoReal = true;
  return st;
}

function setAuto(body) {
  const b = body || {};
  const ex = active();
  const m = EXCHANGES[ex];
  if (b.tradeQuote !== undefined) {
    const v = Number(b.tradeQuote);
    if (!(v > 0)) throw err('Amount per trade must be greater than 0.');
    const minQ = m.inr ? 100 : 2;
    cfg.tradeQuote = Math.max(minQ, Math.min(maxQuote(ex), Math.round(v * 100) / 100));
  }
  if (b.real !== undefined) {
    if (b.real && !connected(ex)) throw err('Connect your ' + m.label + ' API key first (CONNECT & TEST).');
    cfg.autoReal = !!b.real;
    log(cfg.autoReal ? 'AUTO REAL TRADES ON — ' + m.label + ' spot, up to ' + m.quoteLabel + fmt(cfg.tradeQuote, 2) + ' per AI signal.' : 'AUTO REAL TRADES OFF — crypto auto is signal-only again.');
  }
  save();
  return status();
}

async function getTicker(ex, coin) {
  const id = ex + ':' + coin;
  const c = tickCache[id];
  if (c && Date.now() - c.at < 5000) return c.t;
  const t = await adapter(ex).ticker(coin);
  if (!(t.last > 0)) throw err('No live price for ' + coin + ' on ' + EXCHANGES[ex].label + '.');
  tickCache[id] = { at: Date.now(), t };
  return t;
}

/* Place a real SPOT order on the owner's own exchange account.
   o = { side:'BUY'|'SELL', coin:'BTC', quoteAmount: 500 (BUY), qty: 0.001 (SELL),
         orderType:'MARKET'|'LIMIT', price: 4500000 (LIMIT) } */
async function placeOrder(o) {
  const ex = active();
  const m = EXCHANGES[ex];
  const keys = keysFor(ex);
  if (!connected(ex)) throw err(m.label + ' is not connected. Save the API key and press CONNECT & TEST first.');
  const side = String(o && o.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const orderType = String(o && o.orderType || 'MARKET').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
  const coin = String(o && o.coin || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
  if (!coin) throw err('Choose a coin first.');
  const ad = adapter(ex);
  const inst = await ad.instrument(coin);
  const tick = await getTicker(ex, coin).catch(e => { if (orderType === 'LIMIT' && side === 'BUY') return null; throw e; });

  let limitPrice = 0;
  if (orderType === 'LIMIT') {
    const raw = Number(o.price);
    if (!(raw > 0)) throw err('Limit price must be greater than 0.');
    limitPrice = roundTick(raw, inst.tick, 'nearest');
    if (!(limitPrice > 0)) throw err('Limit price is too small for ' + coin + ' on ' + m.label + '.');
  }
  const ref = tick || { last: 0, bid: 0, ask: 0 };
  const hintPrice = orderType === 'LIMIT' ? limitPrice : (ref.last || ref.ask || ref.bid || 0);
  if (!(hintPrice > 0)) throw err('Live price for ' + coin + ' is not available right now. Try a LIMIT order with a price.');

  let rawQty = 0;
  if (side === 'BUY') {
    const amt = Number(o.quoteAmount);
    if (!(amt > 0)) throw err('Enter the amount to buy in ' + m.quoteLabel + '.');
    if (amt > maxQuote(ex) + 0.01) throw err('Amount exceeds the safety cap of ' + m.quoteLabel + fmt(maxQuote(ex), 2) + ' per order.');
    rawQty = amt / hintPrice;
  } else {
    rawQty = Number(o.qty);
    if (!(rawQty > 0)) throw err('Enter how much ' + coin + ' to sell.');
  }
  const qty = floorToStep(rawQty, inst.step);
  if (!(qty > 0)) throw err('Quantity is too small for ' + coin + ' on ' + m.label + '.');
  if (inst.minQty && qty < inst.minQty) throw err('Minimum order on ' + m.label + ' is ' + inst.minQty + ' ' + coin + '.');
  const notional = qty * hintPrice;
  if (inst.minNotional && notional < inst.minNotional) throw err('Minimum order value on ' + m.label + ' is about ' + m.quoteLabel + fmt(inst.minNotional, 2) + ' (order is ' + m.quoteLabel + fmt(notional, 2) + ').');
  if (notional > maxQuote(ex) + 0.01) throw err('Order value ' + m.quoteLabel + fmt(notional, 2) + ' exceeds the safety cap of ' + m.quoteLabel + fmt(maxQuote(ex), 2) + ' per order.');

  let cur;
  try {
    cur = await ad.create(keys, inst, side, orderType, qty, limitPrice, ref);
  } catch (e) {
    if (e.auth) { delete cfg.verified[ex]; cfg.autoReal = false; save(); }
    lastError = e.message || 'Order failed'; lastErrorAt = Date.now();
    log('ORDER FAILED ' + side + ' ' + coin + ' on ' + m.label + ': ' + lastError);
    save();
    throw e;
  }
  const final = s => s === 'FILLED' || s === 'REJECTED' || s === 'CANCELED' || s === 'EXPIRED';
  const waitUntil = Date.now() + (orderType === 'MARKET' ? 7000 : 1500);
  let polls = 0;
  while (cur && cur.orderId && !final(cur.status) && Date.now() < waitUntil && polls < 9) {
    await sleep(orderType === 'MARKET' ? 650 : 450);
    polls++;
    try {
      const nx = await ad.status(keys, inst, cur.orderId, cur.clientOrderId);
      if (nx && nx.orderId) cur = Object.assign({}, cur, nx, { orderId: cur.orderId });
      else if (nx) cur = Object.assign({}, cur, nx);
    } catch (e) { break; }
  }
  const filledQty = Number(cur.filledQty) || 0;
  let avgPrice = Number(cur.avgPrice) || 0;
  if (!(avgPrice > 0) && filledQty > 0 && orderType === 'MARKET') avgPrice = Number(cur.sentPrice) || 0;
  const out = {
    at: Date.now(), exchange: ex, label: m.label, side, orderType, coin,
    qty: +qty.toFixed(10), price: orderType === 'LIMIT' ? limitPrice : 0,
    orderId: String(cur.orderId || ''), status: cur.status || 'UNKNOWN',
    filledQty: +filledQty.toFixed(10), avgPrice: +Number(avgPrice || 0).toFixed(8),
    filledValue: filledQty > 0 && avgPrice > 0 ? +(filledQty * avgPrice).toFixed(2) : 0,
    quote: m.quote, quoteLabel: m.quoteLabel, note: cur.note || ''
  };
  cfg.recent.push(out);
  while (cfg.recent.length > 40) cfg.recent.shift();
  lastError = ''; lastErrorAt = 0;
  const done = out.status === 'FILLED';
  log((done ? 'FILLED ' : out.status === 'REJECTED' || out.status === 'CANCELED' ? out.status + ' ' : 'SENT ') + side + ' ' + coin + ' · ' + fmt(qty, inst.qtyDecimals) + ' ' + coin + (orderType === 'LIMIT' ? ' @ limit ' + fmt(limitPrice, inst.priceDecimals) : '') + ' on ' + m.label + (out.avgPrice > 0 ? ' · avg ' + out.avgPrice : '') + ' · order ' + out.orderId + (done ? '' : ' (' + out.status + ')'));
  save();
  return out;
}

/* Cancel a still-open spot order on the owner's exchange. */
async function cancelOrder(orderId, coin) {
  const ex = active();
  const m = EXCHANGES[ex];
  if (!connected(ex)) throw err(m.label + ' is not connected. Save the API key and press CONNECT & TEST first.');
  const id = String(orderId || '').trim();
  if (!id) throw err('Order id required.');
  let c = String(coin || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
  if (!c) {
    const rec = cfg.recent.slice().reverse().find(r => r.exchange === ex && String(r.orderId) === id);
    c = rec ? rec.coin : '';
  }
  if (!c) throw err('Coin for this order is unknown — cancel it on the exchange app.');
  const ad = adapter(ex);
  const inst = await ad.instrument(c);
  try {
    const r = await ad.cancel(keysFor(ex), inst, id);
    const rec = cfg.recent.slice().reverse().find(x => x.exchange === ex && String(x.orderId) === id);
    if (rec) { rec.status = 'CANCELED'; rec.canceledAt = Date.now(); }
    log('CANCEL SENT ' + c + ' order ' + id + ' on ' + m.label);
    save();
    return { ok: true, exchange: ex, coin: c, orderId: id, raw: r };
  } catch (e) {
    lastError = e.message || 'Cancel failed'; lastErrorAt = Date.now();
    if (e.auth) { delete cfg.verified[ex]; cfg.autoReal = false; save(); }
    log('CANCEL FAILED ' + c + ' order ' + id + ': ' + lastError);
    save();
    throw e;
  }
}

function autoReady() { return connected() && !!cfg.autoReal; }
function autoQuote() {
  const ex = active(), m = EXCHANGES[ex];
  return Math.max(m.inr ? 100 : 2, Math.min(maxQuote(ex), Number(cfg.tradeQuote) || (m.inr ? 1000 : 15)));
}

module.exports = {
  EXCHANGES, status, overview, setConfig, forget, test, refreshBalances, setAuto, placeOrder, cancelOrder,
  connected, autoReady, autoQuote, active, exchangeList, maxQuote,
  exchangeLabel: ex => (EXCHANGES[ex || active()] || {}).label || '',
  quote: ex => QUOTE[ex || active()] || 'INR'
};
