/* ====================================================================
   UPSTOX BRIDGE (second real broker, owner's own account)

   Why this exists: if Zerodha Kite is ever unavailable or blocked in
   India, the owner can connect their own Upstox account instead and the
   same AI trading engine keeps working. This file never holds money:
   every rupee stays in the owner's Upstox account. It only sends the
   orders the owner asked this app to send.

   Login: Upstox uses its own OAuth login page (user id / mobile + PIN +
   TOTP). This app opens that page and receives a one-time authorization
   code back; it NEVER sees or stores the Upstox password, PIN or TOTP.

   Honest limits:
   - The owner needs an Upstox developer app (free) from
     account.upstox.com/developer/apps with the redirect URL set to
     this site + /api/upstox/callback.
   - Upstox access tokens expire daily (around 3:30 AM IST), so the
     owner has to log in once a day. No API can avoid that.
   - This app cannot create a brokerage account or hold deposits. It
     uses the owner's own Upstox account; deposits and withdrawals
     happen inside Upstox / the owner's bank.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const KITE = require('./kite');
const vault = require('./cred-vault');

const SECRET_FIELDS = ['apiKey', 'apiSecret', 'accessToken'];
const FILE = process.env.UPSTOX_STATE_FILE || path.join(__dirname, 'data', 'upstox.json');
const INST_FILE = process.env.UPSTOX_INST_FILE || path.join(__dirname, 'data', 'upstox-instruments.json');
const API = String(process.env.UPSTOX_API_BASE || 'https://api.upstox.com').replace(/\/+$/, '');
const HFT = String(process.env.UPSTOX_HFT_BASE || 'https://api-hft.upstox.com').replace(/\/+$/, '');
const LOGIN = API + '/v2/login/authorization/dialog';
const ASSETS = String(process.env.UPSTOX_ASSETS_BASE || 'https://assets.upstox.com/market-quote/instruments/exchange').replace(/\/+$/, '') + '/';
const TIMEOUT_MS = 15000;
const INST_MAX_AGE = 12 * 3600 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

let cfg = {};

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cfg = (j && typeof j === 'object') ? j : {};
    vault.decryptFields(cfg, SECRET_FIELDS); /* legacy plaintext passes through */
  } catch (e) { cfg = {}; }
  return cfg;
}
load();

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const onDisk = vault.encryptFields(cfg, SECRET_FIELDS);
    fs.writeFileSync(FILE, JSON.stringify(onDisk, null, 2), { mode: 0o600 });
  } catch (e) { /* read-only disk */ }
}

function setConfig(body) {
  const b = body || {};
  if (b.apiKey !== undefined) {
    const k = String(b.apiKey || '').trim();
    if (k) cfg.apiKey = k.slice(0, 120); else delete cfg.apiKey;
  }
  if (b.apiSecret !== undefined) {
    const s = String(b.apiSecret || '').trim();
    if (s) cfg.apiSecret = s.slice(0, 200); else delete cfg.apiSecret;
  }
  if (b.redirectUrl !== undefined) {
    const u = String(b.redirectUrl || '').trim();
    if (u) cfg.redirectUrl = u.slice(0, 400); else delete cfg.redirectUrl;
  }
  if (b.product !== undefined) {
    const p = String(b.product || '').toUpperCase();
    cfg.product = (p === 'CNC' || p === 'D') ? 'CNC' : 'MIS';
  }
  if (b.apiKey !== undefined || b.apiSecret !== undefined) {
    // New app credentials invalidate the old session.
    delete cfg.accessToken;
    delete cfg.userId;
    delete cfg.userName;
    delete cfg.email;
    delete cfg.tokenAt;
  }
  save();
  return status();
}

/* v226: credentials can be pre-set once on the server via environment
   variables (UPSTOX_API_KEY / UPSTOX_API_SECRET), so the owner never has to
   type an API key in the UI — clicking CONNECT opens Upstox's own login page. */
function cred(k) {
  const envKey = k === 'apiKey' ? 'UPSTOX_API_KEY' : 'UPSTOX_API_SECRET';
  return cfg[k] || String(process.env[envKey] || '').trim() || '';
}
function configured() { return !!(cred('apiKey') && cred('apiSecret')); }

/* Upstox tokens are daily tokens: they expire around 3:30 AM IST next morning. */
function tokenExpiry(ms) {
  const at = Number(ms) || 0;
  if (!at) return 0;
  const ist = new Date(at + 5.5 * 3600 * 1000);
  const todayCut = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 3, 30, 0);
  const cut = todayCut > ist.getTime() ? todayCut : todayCut + 24 * 3600 * 1000;
  return cut - 5.5 * 3600 * 1000;
}

function authenticated() {
  if (!cfg.accessToken) return false;
  const exp = tokenExpiry(cfg.tokenAt);
  return !exp || Date.now() < exp;
}

function redirectFor(origin) {
  return cfg.redirectUrl || (String(origin || '').replace(/\/$/, '') + '/api/upstox/callback');
}

function loginUrl(origin) {
  if (!configured()) {
    const e = new Error('Save the Upstox API key and secret first.');
    e.code = 'UPSTOX_NOT_CONFIGURED';
    throw e;
  }
  return LOGIN + '?response_type=code&client_id=' + encodeURIComponent(cred('apiKey')) +
    '&redirect_uri=' + encodeURIComponent(redirectFor(origin)) + '&state=stockradar';
}

async function http(pathname, opts) {
  const o = opts || {};
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* gone */ } }, TIMEOUT_MS) : null;
  try {
    const headers = Object.assign({
      'Accept': 'application/json',
      'Api-Version': '2.0'
    }, o.headers || {});
    if (cfg.accessToken) headers.Authorization = 'Bearer ' + cfg.accessToken;
    const base = o.hft ? HFT : API;
    const r = await fetch(base + pathname, Object.assign({}, o, { headers, signal: ctrl ? ctrl.signal : undefined }));
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j) throw new Error('Upstox sent a non-JSON reply (HTTP ' + r.status + ')');
    if (j.status === 'error' || !r.ok) {
      const errs = Array.isArray(j.errors) ? j.errors : [];
      const msg = (errs[0] && (errs[0].message || errs[0].errorCode)) || j.message || ('Upstox HTTP ' + r.status);
      const e = new Error(msg);
      e.code = (errs[0] && errs[0].errorCode) || 'UPSTOX_ERROR';
      e.status = r.status;
      /* v254: errors from the token exchange itself are configuration / code
         problems (bad API key, secret or auth code), not an expired session.
         Keep the broker's message so the cause is visible. */
      const tokenExchange = pathname === '/v2/login/authorization/token';
      if (!tokenExchange && (r.status === 401 || /token|unauthor/i.test(String(e.code) + ' ' + msg))) {
        e.message = 'Upstox login expired. Reconnect Upstox (daily login needed).';
        e.code = 'UPSTOX_LOGIN';
      }
      throw e;
    }
    return j.data !== undefined ? j.data : j;
  } finally { if (timer) clearTimeout(timer); }
}

/* Authorization code from the Upstox redirect -> access token. */
async function handleCallback(code, origin) {
  if (!configured()) {
    const e = new Error('Upstox API key/secret are not saved.');
    e.code = 'UPSTOX_NOT_CONFIGURED';
    throw e;
  }
  const c = String(code || '').trim();
  if (!c) {
    const e = new Error('Upstox did not return an authorization code.');
    e.code = 'UPSTOX_NO_CODE';
    throw e;
  }
  const body = new URLSearchParams();
  body.set('code', c);
  body.set('client_id', cred('apiKey'));
  body.set('client_secret', cred('apiSecret'));
  body.set('redirect_uri', redirectFor(origin));
  body.set('grant_type', 'authorization_code');
  const data = await http('/v2/login/authorization/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const d = (data && data.access_token) ? data : (data && data.data) || {};
  if (!d.access_token) throw new Error('Upstox did not return an access token.');
  cfg.accessToken = d.access_token;
  cfg.userId = d.user_id || '';
  cfg.userName = d.user_name || d.user_id || '';
  cfg.email = d.email || '';
  cfg.tokenAt = Date.now();
  save();
  return status();
}

/* Owners can also paste an access token generated in the Upstox developer
   dashboard instead of using the redirect flow. */
function setToken(token) {
  const t = String(token || '').trim();
  if (t.length < 10) {
    const e = new Error('That does not look like an Upstox access token.');
    e.code = 'BAD_TOKEN';
    throw e;
  }
  cfg.accessToken = t.slice(0, 500);
  cfg.tokenAt = Date.now();
  save();
  return status();
}

function logout() {
  const old = cfg.accessToken;
  delete cfg.accessToken;
  delete cfg.userId;
  delete cfg.userName;
  delete cfg.email;
  delete cfg.tokenAt;
  save();
  if (old) {
    // Best-effort server-side logout; local session is already cleared.
    fetch(API + '/v2/logout', { headers: { 'Accept': 'application/json', 'Authorization': 'Bearer ' + old } }).catch(() => {});
  }
  return status();
}

function setIdentity(userId, userName, email) {
  if (userId) cfg.userId = String(userId).slice(0, 60);
  if (userName) cfg.userName = String(userName).slice(0, 120);
  if (email) cfg.email = String(email).slice(0, 200);
  save();
  return status();
}

async function profile() { return http('/v2/user/profile'); }
async function margins() { return http('/v2/user/get-funds-and-margin'); }
async function holdings() { const d = await http('/v2/portfolio/long-term-holdings'); return Array.isArray(d) ? d : []; }
async function positions() { const d = await http('/v2/portfolio/short-term-positions'); return Array.isArray(d) ? d : []; }
async function orders() { const d = await http('/v2/order/retrieve-all'); return Array.isArray(d) ? d : []; }
async function order(orderId) {
  const d = await http('/v2/order/details?order_id=' + encodeURIComponent(orderId));
  return (d && typeof d === 'object') ? d : null;
}

/* ---------------- instrument master (public gz JSON, no login) ------
   Upstox publishes NSE/BSE instrument lists as gzipped JSON. Orders need
   the Upstox instrument_key (e.g. NSE_EQ|INE002A01018 or NSE_FO|58626),
   so equities and option contracts are mapped from the real file and
   cached 12 hours. Option contracts are keyed by underlying + expiry +
   strike + CE/PE so they line up with the Kite contract list the rest
   of the app already uses.
   ------------------------------------------------------------------ */
let inst = null;     // { at, eqNse, eqBse, fo, nEq, nOpt }
let instBusy = null;

function loadInstruments() {
  try {
    const j = JSON.parse(fs.readFileSync(INST_FILE, 'utf8'));
    if (j && j.eqNse && j.fo) {
      if (!Array.isArray(j.foRows)) j.foRows = [];
      inst = j;
    }
  } catch (e) { inst = null; }
  return inst;
}
loadInstruments();

async function fetchGz(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': '*/*', 'Referer': 'https://upstox.com/' }
  });
  if (!r.ok) throw new Error('Upstox instrument list HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
}

async function refreshInstruments(force) {
  if (!force && inst && Date.now() - (Number(inst.at) || 0) < INST_MAX_AGE) return inst;
  if (instBusy) return instBusy;
  instBusy = (async () => {
    const eqNse = {}, eqBse = {}, fo = {}, foRows = [];
    let nEq = 0, nOpt = 0;
    for (const ex of ['NSE', 'BSE']) {
      const arr = await fetchGz(ASSETS + ex + '.json.gz');
      if (!Array.isArray(arr)) continue;
      for (const it of arr) {
        const seg = String(it.segment || '').toUpperCase();
        const typ = String(it.instrument_type || '').toUpperCase();
        const key = String(it.instrument_key || '');
        if (!key) continue;
        if (seg === 'NSE_EQ' || seg === 'BSE_EQ') {
          const sym = String(it.trading_symbol || '').toUpperCase();
          if (!sym) continue;
          const map = seg === 'NSE_EQ' ? eqNse : eqBse;
          // BSE series codes are A/B/F/X/XT...; prefer the main A series.
          if (!map[sym] || typ === 'A' || typ === 'EQ') map[sym] = key;
          nEq++;
        } else if (seg === 'NSE_FO' || seg === 'BSE_FO') {
          if (typ !== 'CE' && typ !== 'PE') continue;
          const und = String(it.underlying_symbol || it.asset_symbol || '').toUpperCase();
          const strike = Number(it.strike_price) || 0;
          const exp = it.expiry ? new Date(Number(it.expiry) + 5.5 * 3600 * 1000).toISOString().slice(0, 10) : '';
          if (!und || !strike || !exp) continue;
          fo[und + '|' + exp + '|' + strike + '|' + typ] = key;
          // Kite-compatible contract row so the option chain / CE-PE picker
          // still works even if Kite's public instrument list is blocked.
          const tsym = String(it.trading_symbol || '').toUpperCase();
          const lot = Number(it.lot_size) || 0;
          if (tsym && lot) foRows.push([und, tsym, exp, strike, lot, typ, tsym, seg === 'BSE_FO' ? 'BSE' : 'NSE']);
          nOpt++;
        }
      }
    }
    inst = { at: Date.now(), eqNse, eqBse, fo, foRows, nEq, nOpt };
    try {
      fs.mkdirSync(path.dirname(INST_FILE), { recursive: true });
      fs.writeFileSync(INST_FILE, JSON.stringify(inst));
    } catch (e) { /* cache is a nice-to-have */ }
    return inst;
  })().finally(() => { instBusy = null; });
  return instBusy;
}

/* Map an app symbol (NSE/BSE equity or Kite-style option symbol) to the
   Upstox instrument_key. Returns null when the contract is not listed. */
function resolveInstrument(exchange, symbol) {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return null;
  if (raw.includes('|')) return raw;
  const ex = String(exchange || 'NSE').toUpperCase();
  const data = inst || loadInstruments();
  if (!data) return null;
  // Option contract? Check the Kite contract list first, then the Upstox
  // list built above (so it works even if Kite's list is unavailable).
  const kRows = KITE.optionsList();
  if (kRows && kRows.length) {
    const row = kRows.find(r => String(r[1]).toUpperCase() === raw);
    if (row) {
      const k = row[0] + '|' + row[2] + '|' + Number(row[3]) + '|' + row[5];
      return data.fo[k] || null;
    }
  }
  const uRows = (data && Array.isArray(data.foRows)) ? data.foRows : [];
  if (uRows.length) {
    const row = uRows.find(r => String(r[1]).toUpperCase() === raw);
    if (row) {
      const k = row[0] + '|' + row[2] + '|' + Number(row[3]) + '|' + row[5];
      return data.fo[k] || null;
    }
  }
  if (ex === 'BSE') return data.eqBse[raw] || data.eqNse[raw] || null;
  if (ex === 'NFO' || ex === 'NSE_FO' || ex === 'BFO' || ex === 'BSE_FO') return null;
  return data.eqNse[raw] || data.eqBse[raw] || null;
}

function instrumentKey(exchange, symbol) { return resolveInstrument(exchange, symbol); }
function optionsList() {
  const k = KITE.optionsList();
  if (k && k.length) return k;
  const data = inst || loadInstruments();
  return (data && Array.isArray(data.foRows)) ? data.foRows : [];
}

async function ltp(exchange, symbol) {
  if (!authenticated()) return null;
  let key = resolveInstrument(exchange, symbol);
  if (!key) {
    try { await KITE.refreshInstruments(false); } catch (e) { /* ignore */ }
    key = resolveInstrument(exchange, symbol);
  }
  if (!key) return null;
  const d = await http('/v2/market-quote/ltp?instrument_key=' + encodeURIComponent(key));
  const first = d && Object.values(d)[0];
  return first && first.last_price != null ? Number(first.last_price) : null;
}

/* Batch market quotes. Accepts the same keys the Kite bridge uses
   (e.g. "NSE:RELIANCE", "NFO:NIFTY26D2225650CE") and returns an object
   keyed the same way with Kite-like fields, so the option chain live
   endpoint can use either broker. */
async function marketQuotes(keys) {
  if (!authenticated()) return null;
  const list = (keys || []).filter(Boolean).slice(0, 400);
  if (!list.length) return null;
  const map = [];
  for (const k of list) {
    const s = String(k).toUpperCase();
    let ex = 'NSE', sym = s;
    if (s.includes(':')) { const p = s.split(':'); ex = p[0]; sym = p.slice(1).join(':'); }
    const up = resolveInstrument(ex, sym);
    if (up) map.push({ kiteKey: s, upKey: up });
  }
  if (!map.length) return null;
  const d = await http('/v2/market-quote/quotes?instrument_key=' + map.map(m => encodeURIComponent(m.upKey)).join(','));
  const byUp = {};
  for (const [k, v] of Object.entries(d || {})) {
    const tok = (v && v.instrument_token) || '';
    if (tok) byUp[tok] = v;
  }
  const out = {};
  for (const m of map) {
    const v = byUp[m.upKey];
    if (!v) continue;
    const depth = v.depth || {};
    const bid = depth.buy && depth.buy[0] ? Number(depth.buy[0].price) || 0 : 0;
    const ask = depth.sell && depth.sell[0] ? Number(depth.sell[0].price) || 0 : 0;
    out[m.kiteKey] = {
      last_price: v.last_price, oi: v.oi, volume: v.volume, net_change: v.net_change,
      bid_price: bid, ask_price: ask, ohlc: v.ohlc || {}
    };
  }
  return out;
}

/* Upstox quotes do not include option greeks in this endpoint. */
async function optionGreeks() { return null; }

/* Upstox product codes: I = intraday, D = delivery (equity DP) and carry-forward (F&O NRML). */
function productCode(p) {
  const s = String(p || cfg.product || 'MIS').toUpperCase();
  if (s === 'CNC' || s === 'D' || s === 'DELIVERY' || s === 'NRML') return 'D';
  return 'I';
}

/* A real order. Market order by default; SL-M for broker-side protection. */
async function placeOrder(o) {
  if (!authenticated()) {
    const e = new Error('Upstox is not connected. Press CONNECT and log in once today.');
    e.code = 'UPSTOX_NOT_AUTH';
    throw e;
  }
  const rawSym = String(o.instrumentKey || o.symbol || '').trim().toUpperCase();
  if (!rawSym) {
    const e = new Error('No symbol for the order.');
    e.code = 'INSTRUMENT_NOT_FOUND';
    throw e;
  }
  let upKey = resolveInstrument(o.exchange, rawSym);
  if (!upKey) {
    try { await KITE.refreshInstruments(false); } catch (e) { /* ignore */ }
    upKey = resolveInstrument(o.exchange, rawSym);
  }
  if (!upKey) {
    const e = new Error('This contract (' + rawSym + ') is not in the Upstox instrument list.');
    e.code = 'INSTRUMENT_NOT_FOUND';
    throw e;
  }
  const side = String(o.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const qty = Math.max(1, Math.floor(Number(o.qty) || 0));
  const type = String(o.orderType || 'MARKET').toUpperCase();
  const body = {
    quantity: qty,
    product: productCode(o.product),
    validity: 'DAY',
    price: (type === 'LIMIT' || type === 'SL') ? (Number(o.price) || 0) : 0,
    tag: 'stockradar',
    instrument_token: upKey,
    order_type: type,
    transaction_type: side,
    disclosed_quantity: 0,
    trigger_price: Number(o.triggerPrice) || 0,
    is_amo: false
  };
  if (type === 'MARKET' || type === 'SL-M') body.market_protection = -1;
  const d = await http('/v2/order/place', {
    method: 'POST',
    hft: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { orderId: d && d.order_id, raw: d, instrumentKey: upKey };
}

async function cancelOrder(orderId) {
  if (!authenticated()) {
    const e = new Error('Upstox is not connected.');
    e.code = 'UPSTOX_NOT_AUTH';
    throw e;
  }
  return http('/v2/order/cancel?order_id=' + encodeURIComponent(orderId), { method: 'DELETE', hft: true });
}

/* Wait for a MARKET order to be filled so real fills (not guesses) are used. */
async function waitFill(orderId, ms) {
  const until = Date.now() + Math.max(1000, Math.min(15000, Number(ms) || 6000));
  let last = null;
  while (Date.now() < until) {
    try { last = await order(orderId); } catch (e) { last = null; }
    const st = String((last && last.status) || '').toLowerCase();
    if (st === 'complete' || st === 'rejected' || st === 'cancelled') break;
    await new Promise(r => setTimeout(r, 700));
  }
  if (!last) return null;
  const raw = String(last.status || '').toLowerCase();
  const status = raw === 'complete' ? 'COMPLETE' : raw === 'rejected' ? 'REJECTED' : raw === 'cancelled' ? 'CANCELLED' : raw.toUpperCase();
  /* v254: filled_quantity 0 on an open / trigger-pending order must stay 0;
     ordered quantity is only a valid "filled" number once the order is COMPLETE. */
  const fq = Number(last.filled_quantity);
  const filled = Number.isFinite(fq) && last.filled_quantity !== undefined && last.filled_quantity !== null
    ? fq
    : (status === 'COMPLETE' ? Number(last.quantity || 0) : 0);
  return {
    status,
    filled,
    average: Number(last.average_price || 0) || null,
    message: last.status_message || ''
  };
}

function fundsSummary(m) {
  if (!m) return null;
  const eq = (m && m.equity) || m || {};
  const cash = Number(eq.available_margin) || 0;
  const used = Number(eq.used_margin) || 0;
  return {
    cash,
    liveBalance: cash + used,
    net: cash + used,
    utilised: used
  };
}

function status() {
  const data = inst || loadInstruments();
  const s = {
    ok: true,
    configured: configured(),
    serverConfigured: !!(!cfg.apiKey && process.env.UPSTOX_API_KEY && process.env.UPSTOX_API_SECRET),
    authenticated: authenticated(),
    userId: cfg.userId || '',
    userName: cfg.userName || '',
    email: cfg.email || '',
    tokenAt: cfg.tokenAt || 0,
    tokenExpiresAt: tokenExpiry(cfg.tokenAt),
    redirectUrl: cfg.redirectUrl || '',
    product: cfg.product || 'MIS',
    instruments: {
      loaded: !!(data && data.fo && Object.keys(data.fo).length),
      at: (data && data.at) || 0,
      options: (data && data.nOpt) || (data && data.fo ? Object.keys(data.fo).length : 0),
      equities: (data && data.nEq) || 0
    },
    note: ''
  };
  if (!s.configured) s.note = 'Upstox API key/secret not saved. Create a free app at account.upstox.com/developer/apps, set the redirect URL to this site + /api/upstox/callback, then paste the key and secret here.';
  else if (!s.authenticated) s.note = 'Upstox needs a fresh login. Press CONNECT once today (Upstox tokens expire every morning around 3:30 AM IST).';
  else s.note = 'Upstox connected as ' + (s.userName || s.userId) + '. Orders go to your own Upstox account.';
  return s;
}

module.exports = {
  status, configured, authenticated, loginUrl, handleCallback, setToken, setIdentity, logout, setConfig,
  profile, margins, holdings, positions, orders, order, ltp,
  marketQuotes, optionGreeks,
  placeOrder, cancelOrder, waitFill, fundsSummary, tokenExpiry,
  refreshInstruments, instrumentKey, optionsList, resolveInstrument,
  product: () => cfg.product || 'MIS'
};
