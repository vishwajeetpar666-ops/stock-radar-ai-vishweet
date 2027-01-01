/* ====================================================================
   ZERODHA KITE BRIDGE (real broker, owner's own account)

   This is the ONLY file that talks to a real broker. It never holds
   money: every rupee stays in the owner's Zerodha account. It only sends
   the orders the owner asked this app to send.

   Login: Kite uses its own login page (user id + password + TOTP).
   This app opens that page and receives a one-time request_token back;
   it NEVER sees or stores the Zerodha password or TOTP. There is no API
   that accepts a broker password directly, and storing one would be unsafe.

   Honest limits:
   - Kite Connect is a paid API (Zerodha subscription) and the app needs
     the owner's api_key/api_secret from developers.kite.trade.
   - Kite access tokens expire daily (around 6 AM IST), so the owner has
     to log in once a day. No API can avoid that.
   - This app cannot create a brokerage account. It uses the owner's.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vault = require('./cred-vault');

const SECRET_FIELDS = ['apiKey', 'apiSecret', 'accessToken'];
const FILE = process.env.KITE_STATE_FILE || path.join(__dirname, 'data', 'kite.json');
const INST_FILE = process.env.KITE_INST_FILE || path.join(__dirname, 'data', 'kite-instruments.json');
const API = String(process.env.KITE_API_BASE || 'https://api.kite.trade').replace(/\/+$/, '');
const LOGIN = 'https://kite.zerodha.com/connect/login';
const TIMEOUT_MS = 15000;
const INST_MAX_AGE = 12 * 3600 * 1000;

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
    cfg.product = p === 'CNC' ? 'CNC' : 'MIS';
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
   variables (KITE_API_KEY / KITE_API_SECRET), so the owner never has to type
   an API key in the UI — clicking CONNECT goes straight to Kite's login page. */
function cred(k) {
  const envKey = k === 'apiKey' ? 'KITE_API_KEY' : 'KITE_API_SECRET';
  return cfg[k] || String(process.env[envKey] || '').trim() || '';
}
function configured() { return !!(cred('apiKey') && cred('apiSecret')); }

/* Kite tokens are daily tokens: they expire around 6 AM IST next morning. */
function tokenExpiry(ms) {
  const at = Number(ms) || 0;
  if (!at) return 0;
  const ist = new Date(at + 5.5 * 3600 * 1000);
  const todayCut = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 6, 0, 0);
  const cut = todayCut > ist.getTime() ? todayCut : todayCut + 24 * 3600 * 1000;
  return cut - 5.5 * 3600 * 1000;
}

function authenticated() {
  if (!cfg.accessToken) return false;
  const exp = tokenExpiry(cfg.tokenAt);
  return !exp || Date.now() < exp;
}

function redirectFor(origin) {
  return cfg.redirectUrl || (String(origin || '').replace(/\/$/, '') + '/api/kite/callback');
}

function loginUrl(origin) {
  if (!configured()) {
    const e = new Error('Save the Zerodha Kite API key and secret first.');
    e.code = 'KITE_NOT_CONFIGURED';
    throw e;
  }
  return LOGIN + '?v=3&api_key=' + encodeURIComponent(cred('apiKey'));
}

async function http(pathname, opts) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* gone */ } }, TIMEOUT_MS) : null;
  try {
    const headers = Object.assign({
      'Accept': 'application/json',
      'X-Kite-Version': '3'
    }, (opts && opts.headers) || {});
    const ak = cred('apiKey');
  if (ak && cfg.accessToken) headers.Authorization = 'token ' + ak + ':' + cfg.accessToken;
    const r = await fetch(API + pathname, Object.assign({}, opts, { headers, signal: ctrl ? ctrl.signal : undefined }));
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j) throw new Error('Kite sent a non-JSON reply (HTTP ' + r.status + ')');
    if (j.status === 'error' || !r.ok) {
      const e = new Error(j.message || ('Kite HTTP ' + r.status));
      e.code = j.error_type || 'KITE_ERROR';
      e.status = r.status;
      /* v254: only an already-connected session can "expire". During the token
         exchange itself a failure means a bad API key/secret or an invalid or
         reused request_token — keep the broker's real message so the owner
         can fix it instead of being told to "login again" forever. */
      const tokenExchange = pathname === '/session/token';
      if (!tokenExchange && (/token/i.test(String(e.code)) || /token/i.test(e.message) || r.status === 403)) {
        e.message = 'Zerodha Kite login expired. Reconnect Kite (daily login needed).';
        e.code = 'KITE_LOGIN';
      }
      throw e;
    }
    return j.data;
  } finally { if (timer) clearTimeout(timer); }
}

/* request_token from the Kite redirect -> access token. */
async function handleCallback(requestToken, origin) {
  if (!configured()) {
    const e = new Error('Zerodha Kite api key/secret are not saved.');
    e.code = 'KITE_NOT_CONFIGURED';
    throw e;
  }
  const rt = String(requestToken || '').trim();
  if (!rt) {
    const e = new Error('Kite did not return a request token.');
    e.code = 'KITE_NO_TOKEN';
    throw e;
  }
  const checksum = crypto.createHash('sha256').update(cred('apiKey') + rt + cred('apiSecret')).digest('hex');
  const body = new URLSearchParams();
  body.set('api_key', cred('apiKey'));
  body.set('request_token', rt);
  body.set('checksum', checksum);
  const data = await http('/session/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  if (!data || !data.access_token) throw new Error('Kite did not return an access token.');
  cfg.accessToken = data.access_token;
  cfg.userId = data.user_id || '';
  cfg.userName = data.user_name || data.user_id || '';
  cfg.email = data.email || '';
  cfg.tokenAt = Date.now();
  save();
  return status();
}

/* Owners can also paste an access token from their Kite setup instead of
   using the redirect flow. The token is checked against the profile. */
function setToken(token) {
  const t = String(token || '').trim();
  if (t.length < 10) {
    const e = new Error('That does not look like a Kite access token.');
    e.code = 'BAD_TOKEN';
    throw e;
  }
  cfg.accessToken = t.slice(0, 500);
  cfg.tokenAt = Date.now();
  save();
  return status();
}

function logout() {
  delete cfg.accessToken;
  delete cfg.userId;
  delete cfg.userName;
  delete cfg.email;
  delete cfg.tokenAt;
  save();
  return status();
}

function setIdentity(userId, userName, email) {
  if (userId) cfg.userId = String(userId).slice(0, 60);
  if (userName) cfg.userName = String(userName).slice(0, 120);
  if (email) cfg.email = String(email).slice(0, 200);
  save();
  return status();
}

async function profile() { return http('/user/profile'); }
async function margins() { return http('/user/margins'); }
async function holdings() { const d = await http('/portfolio/holdings'); return Array.isArray(d) ? d : []; }
async function positions() { const d = await http('/portfolio/positions'); return (d && Array.isArray(d.net)) ? d.net : []; }
async function orders() { const d = await http('/orders'); return Array.isArray(d) ? d : []; }
async function order(orderId) {
  const d = await http('/orders/' + encodeURIComponent(orderId));
  if (!Array.isArray(d) || !d.length) return null;
  return d[d.length - 1];
}

/* ---------------- instrument master (public CSV, no login) ----------
   Kite publishes NSE/BSE instrument lists as CSV. Orders use
   tradingsymbol + exchange, and the option chain needs the contract
   list, so both are built from the real file and cached 12 hours.
   ------------------------------------------------------------------ */
let inst = null;     // { at, eqNse, eqBse, fo, nEq, nOpt }
let instBusy = null;

function loadInstruments() {
  try {
    const j = JSON.parse(fs.readFileSync(INST_FILE, 'utf8'));
    if (j && j.eqNse && Array.isArray(j.fo)) inst = j;
  } catch (e) { inst = null; }
  return inst;
}
loadInstruments();

function parseCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function refreshInstruments(force) {
  if (!force && inst && Date.now() - (Number(inst.at) || 0) < INST_MAX_AGE) return inst;
  if (instBusy) return instBusy;
  instBusy = (async () => {
    const eqNse = {}, eqBse = {}, fo = [];
    let nEq = 0, nOpt = 0;
    for (const ex of ['NSE', 'BSE', 'NFO', 'BFO']) {
      const r = await fetch(API + '/instruments/' + ex);
      if (!r.ok) throw new Error('instrument list HTTP ' + r.status);
      const lines = (await r.text()).split('\n');
      if (!lines.length) continue;
      const head = parseCsvLine(lines[0]);
      const col = n => head.indexOf(n);
      const iSym = col('tradingsymbol'), iName = col('name'), iExp = col('expiry'), iStrike = col('strike');
      const iLot = col('lot_size'), iType = col('instrument_type'), iEx = col('exchange');
      for (let li = 1; li < lines.length; li++) {
        const line = lines[li];
        if (!line) continue;
        const row = parseCsvLine(line);
        if (row.length < head.length) continue;
        const tsym = String(row[iSym] || '').toUpperCase();
        if (!tsym) continue;
        const typ = String(row[iType] || '').toUpperCase();
        const exchange = String(row[iEx] || ex).toUpperCase();
        if (exchange === 'NSE' || exchange === 'BSE') {
          if (typ !== 'EQ' && typ !== 'BE') continue;
          const map = exchange === 'NSE' ? eqNse : eqBse;
          if (!map[tsym] || typ === 'EQ') map[tsym] = tsym;
          nEq++;
        } else if (exchange === 'NFO' || exchange === 'BFO') {
          if (typ !== 'CE' && typ !== 'PE') continue;
          const und = String(row[iName] || '').toUpperCase();
          const strike = Number(row[iStrike]) || 0;
          const lot = Number(row[iLot]) || 0;
          const expiry = String(row[iExp] || '').slice(0, 10);
          if (!und || !strike || !lot || !expiry) continue;
          fo.push([und, tsym, expiry, strike, lot, typ, tsym, exchange === 'BFO' ? 'BSE' : 'NSE']);
          nOpt++;
        }
      }
    }
    inst = { at: Date.now(), eqNse, eqBse, fo, nEq, nOpt };
    try {
      fs.mkdirSync(path.dirname(INST_FILE), { recursive: true });
      fs.writeFileSync(INST_FILE, JSON.stringify(inst));
    } catch (e) { /* cache is a nice-to-have */ }
    return inst;
  })().finally(() => { instBusy = null; });
  return instBusy;
}

function instrumentKey(exchange, symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return null;
  if (sym.includes(':')) return sym.split(':').pop();
  const ex = String(exchange || 'NSE').toUpperCase();
  const data = inst || loadInstruments();
  if (!data) return null;
  if (ex === 'BSE') return data.eqBse[sym] || data.eqNse[sym] || null;
  if (ex === 'NFO' || ex === 'NSE_FO' || ex === 'BFO' || ex === 'BSE_FO') {
    const row = data.fo.find(r => r[1].toUpperCase() === sym);
    return row ? row[1] : null;
  }
  return data.eqNse[sym] || data.eqBse[sym] || null;
}

function optionsList() {
  const data = inst || loadInstruments();
  return (data && Array.isArray(data.fo)) ? data.fo : [];
}

/* Search the cached real instrument master for the order ticket:
   equities (NSE / BSE) and option contracts (NFO / BFO).
   q is matched against symbol / underlying / strike / CE-PE / expiry. */
function searchInstruments(q, exchange, limit) {
  const data = inst || loadInstruments();
  const out = [];
  if (!data) return out;
  const query = String(q || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!query) return out;
  const max = Math.max(1, Math.min(40, Number(limit) || 24));
  const ex = String(exchange || '').trim().toUpperCase();
  const foOnly = ex === 'FO' || ex === 'FNO';
  const wantNse = !ex || ex === 'NSE' || ex === 'NSE_EQ';
  const wantBse = !ex || ex === 'BSE' || ex === 'BSE_EQ';
  const wantNfo = !ex || ex === 'NFO' || ex === 'NSE_FO' || foOnly;
  const wantBfo = !ex || ex === 'BFO' || ex === 'BSE_FO' || foOnly;
  const eq = [];
  const addEq = (map, exName) => {
    Object.keys(map || {}).forEach(sym => {
      if (sym === query) eq.push({ rank: 0, symbol: sym, exchange: exName, type: 'EQ', lot: 1, name: sym });
      else if (sym.startsWith(query)) eq.push({ rank: 1, symbol: sym, exchange: exName, type: 'EQ', lot: 1, name: sym });
      else if (query.length >= 2 && sym.includes(query)) eq.push({ rank: 2, symbol: sym, exchange: exName, type: 'EQ', lot: 1, name: sym });
    });
  };
  if (wantNse) addEq(data.eqNse, 'NSE');
  if (wantBse) addEq(data.eqBse, 'BSE');
  eq.sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol));
  eq.slice(0, max).forEach(h => out.push(h));
  if (out.length < max) {
    const toks = query.split(' ');
    const opt = [];
    for (const r of (data.fo || [])) {
      const rowEx = r[7] === 'BSE' ? 'BFO' : 'NFO';
      if (rowEx === 'NFO' && !wantNfo) continue;
      if (rowEx === 'BFO' && !wantBfo) continue;
      const sym = String(r[1] || '').toUpperCase();
      const und = String(r[0] || '').toUpperCase();
      const hay = und + ' ' + r[3] + ' ' + r[5] + ' ' + r[2] + ' ' + sym;
      let ok = true;
      for (const t of toks) { if (!hay.includes(t)) { ok = false; break; } }
      if (!ok) continue;
      opt.push({
        rank: sym === query ? 0 : (und === toks[0] ? 1 : 2),
        symbol: r[1], exchange: rowEx, type: r[5], lot: Number(r[4]) || 1,
        strike: Number(r[3]) || 0, expiry: r[2], underlying: und,
        name: und + ' ' + r[3] + ' ' + r[5] + ' · ' + r[2] + ' · lot ' + (Number(r[4]) || 1)
      });
    }
    opt.sort((a, b) => a.rank - b.rank || String(a.expiry).localeCompare(String(b.expiry)) ||
      (a.strike - b.strike) || String(a.type).localeCompare(String(b.type)));
    opt.slice(0, max - out.length).forEach(h => out.push(h));
  }
  return out;
}

function quoteKey(exchange, symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  const ex = String(exchange || 'NSE').toUpperCase();
  const data = inst || loadInstruments();
  if (ex === 'NFO' || ex === 'NSE_FO' || ex === 'BFO' || ex === 'BSE_FO') {
    const row = data && data.fo.find(r => r[1].toUpperCase() === sym);
    return (row ? (row[7] === 'BSE' ? 'BFO' : 'NFO') : 'NFO') + ':' + sym;
  }
  if (ex === 'BSE') return 'BSE:' + sym;
  return 'NSE:' + sym;
}

async function ltp(exchange, symbol) {
  const key = quoteKey(exchange, symbol);
  const d = await http('/quote/ltp?i=' + encodeURIComponent(key));
  const first = d && Object.values(d)[0];
  return first && first.last_price != null ? Number(first.last_price) : null;
}

/* Batch market quotes (many instruments in one request).
   Returns the raw Kite payload or null when not connected. */
async function marketQuotes(keys) {
  if (!authenticated()) return null;
  const list = (keys || []).filter(Boolean).slice(0, 400);
  if (!list.length) return null;
  const data = inst || loadInstruments();
  const qi = list.map(k => {
    const s = String(k).toUpperCase();
    if (s.includes(':')) return s;
    const row = data && data.fo.find(r => r[1].toUpperCase() === s);
    if (row) return (row[7] === 'BSE' ? 'BFO' : 'NFO') + ':' + s;
    return 'NSE:' + s;
  });
  const d = await http('/quote?i=' + qi.map(encodeURIComponent).join('&i='));
  return (d && typeof d === 'object') ? d : null;
}

/* Kite quotes do not include option greeks. */
async function optionGreeks() { return null; }

/* Kite product codes: MIS = intraday, CNC = delivery. */
function productCode(p) {
  const s = String(p || cfg.product || 'MIS').toUpperCase();
  if (s === 'CNC' || s === 'D') return 'CNC';
  if (s === 'NRML') return 'NRML';
  return 'MIS';
}

/* A real order. Market order by default; SL-M for broker-side protection. */
async function placeOrder(o) {
  if (!authenticated()) {
    const e = new Error('Zerodha Kite is not connected. Press CONNECT and log in once today.');
    e.code = 'KITE_NOT_AUTH';
    throw e;
  }
  const rawSym = String(o.instrumentKey || o.symbol || '').trim().toUpperCase();
  if (!rawSym) {
    const e = new Error('No symbol for the order.');
    e.code = 'INSTRUMENT_NOT_FOUND';
    throw e;
  }
  const data = inst || loadInstruments();
  let tradingsymbol = rawSym, exchange = String(o.exchange || 'NSE').toUpperCase();
  if (exchange === 'NSE_FO') exchange = 'NFO';
  if (exchange === 'BSE_FO') exchange = 'BFO';
  const optRow = data && data.fo.find(r => r[1].toUpperCase() === rawSym);
  if (optRow) { tradingsymbol = optRow[1]; exchange = optRow[7] === 'BSE' ? 'BFO' : 'NFO'; }
  else if (exchange !== 'BSE' && exchange !== 'NSE') exchange = 'NSE';
  else if (data && exchange === 'BSE' && data.eqBse[tradingsymbol]) tradingsymbol = data.eqBse[tradingsymbol];
  else if (data && exchange === 'NSE' && data.eqNse[tradingsymbol]) tradingsymbol = data.eqNse[tradingsymbol];

  const side = String(o.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const qty = Math.max(1, Math.floor(Number(o.qty) || 0));
  const type = String(o.orderType || 'MARKET').toUpperCase();
  const body = new URLSearchParams();
  body.set('tradingsymbol', tradingsymbol);
  body.set('exchange', exchange);
  body.set('transaction_type', side);
  body.set('order_type', type);
  body.set('quantity', String(qty));
  body.set('product', productCode(o.product));
  body.set('validity', 'DAY');
  body.set('price', type === 'LIMIT' || type === 'SL' ? String(Number(o.price) || 0) : '0');
  body.set('trigger_price', String(Number(o.triggerPrice) || 0));
  body.set('tag', 'stockradar');
  const d = await http('/orders/regular', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  return { orderId: d && d.order_id, raw: d };
}

async function cancelOrder(orderId) {
  if (!authenticated()) {
    const e = new Error('Zerodha Kite is not connected.');
    e.code = 'KITE_NOT_AUTH';
    throw e;
  }
  return http('/orders/regular/' + encodeURIComponent(orderId), { method: 'DELETE' });
}

/* Wait for a MARKET order to be filled so real fills (not guesses) are used. */
async function waitFill(orderId, ms) {
  const until = Date.now() + Math.max(1000, Math.min(15000, Number(ms) || 6000));
  let last = null;
  while (Date.now() < until) {
    try { last = await order(orderId); } catch (e) { last = null; }
    const st = String((last && last.status) || '').toUpperCase();
    if (st === 'COMPLETE' || st === 'REJECTED' || st === 'CANCELLED') break;
    await new Promise(r => setTimeout(r, 700));
  }
  if (!last) return null;
  const status = String(last.status || '').toUpperCase();
  /* v254: an open / trigger-pending order has filled_quantity = 0. Never fall
     back to the ordered quantity unless the order is actually COMPLETE —
     otherwise an unfilled SL-M could be mistaken for a filled position. */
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
  const av = eq.available || {};
  const ut = eq.utilised || {};
  const used = Object.values(ut).reduce((s, x) => s + (Number(x) || 0), 0);
  const cash = Number(av.cash != null ? av.cash : av.opening_balance) || 0;
  return {
    cash,
    liveBalance: Number(eq.net) || cash,
    net: Number(eq.net) || cash,
    utilised: used
  };
}

function status() {
  const data = inst || loadInstruments();
  const s = {
    ok: true,
    configured: configured(),
    serverConfigured: !!(!cfg.apiKey && process.env.KITE_API_KEY && process.env.KITE_API_SECRET),
    authenticated: authenticated(),
    userId: cfg.userId || '',
    userName: cfg.userName || '',
    email: cfg.email || '',
    tokenAt: cfg.tokenAt || 0,
    tokenExpiresAt: tokenExpiry(cfg.tokenAt),
    redirectUrl: cfg.redirectUrl || '',
    product: cfg.product || 'MIS',
    instruments: {
      loaded: !!(data && data.fo && data.fo.length),
      at: (data && data.at) || 0,
      options: (data && data.nOpt) || (data && data.fo ? data.fo.length : 0),
      equities: (data && data.nEq) || 0
    },
    note: ''
  };
  if (!s.configured) s.note = 'Zerodha Kite API key/secret not saved. Create an app at developers.kite.trade (Kite Connect subscription needed), set the redirect URL to this site + /api/kite/callback, then paste the key and secret here.';
  else if (!s.authenticated) s.note = 'Kite needs a fresh login. Press CONNECT once today (Kite tokens expire every morning).';
  else s.note = 'Kite connected as ' + (s.userName || s.userId) + '. Orders go to your own Zerodha account.';
  return s;
}

module.exports = {
  status, configured, authenticated, loginUrl, handleCallback, setToken, setIdentity, logout, setConfig,
  profile, margins, holdings, positions, orders, order, ltp,
  marketQuotes, optionGreeks,
  placeOrder, cancelOrder, waitFill, fundsSummary, tokenExpiry,
  refreshInstruments, instrumentKey, optionsList, searchInstruments,
  product: () => cfg.product || 'MIS'
};
