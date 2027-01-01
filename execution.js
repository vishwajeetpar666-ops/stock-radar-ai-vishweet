/* ====================================================================
   EXECUTION BRIDGE — the only place an order can leave this app.

   Two modes:
   - SIGNAL (default): no broker connected. The engine analyses and writes
     signals to the screen. It never pretends an order was placed.
   - LIVE: the owner connected their own SEBI-registered broker account
     (Zerodha Kite or Upstox). Orders are sent to that account only.
     Money stays with the broker; this app never holds client funds and
     is not a brokerage.

   Safety limits enforced here (not just in the UI):
   - market hours only
   - quantity must be a whole number > 0
   - order value capped by MAX_ORDER_VALUE_INR
   - UPPER-CASE NSE/BSE symbols only
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const KITE = require('./kite');
const UPSTOX = require('./upstox');
const CAL = require('./market-calendar');

const BROKERS = { kite: KITE, upstox: UPSTOX };
const LABELS = { kite: 'Kite', upstox: 'Upstox' };
const ACTIVE_FILE = process.env.BROKER_ACTIVE_FILE || path.join(__dirname, 'data', 'broker.json');
const activeCfg = { active: 'kite' };

function loadActive() {
  try {
    const j = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
    if (j && BROKERS[j.active]) activeCfg.active = j.active;
  } catch (e) { /* default kite */ }
}
loadActive();

function saveActive() {
  try {
    fs.mkdirSync(path.dirname(ACTIVE_FILE), { recursive: true });
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify(activeCfg, null, 2), { mode: 0o600 });
  } catch (e) { /* read-only disk */ }
}

function selectedName() { return BROKERS[activeCfg.active] ? activeCfg.active : 'kite'; }

/* The broker orders go to: the selected one when it is logged in, else
   whichever broker is logged in, else the selected one (for status). */
function activeName() {
  const sel = selectedName();
  if (BROKERS[sel].authenticated()) return sel;
  for (const n of ['kite', 'upstox']) {
    if (n !== sel && BROKERS[n].authenticated()) return n;
  }
  return sel;
}

function active() { return BROKERS[activeName()]; }
function brokerLabel() { return LABELS[activeName()] || 'Kite'; }

function setActive(name) {
  const n = String(name || '').toLowerCase();
  if (!BROKERS[n]) {
    const e = new Error('Unknown broker. Use kite or upstox.');
    e.code = 'BAD_BROKER';
    throw e;
  }
  activeCfg.active = n;
  saveActive();
  return status();
}

const MAX_ORDER_VALUE = Math.max(500, Number(process.env.MAX_ORDER_VALUE_INR) || 100000);
const ANY_TIME = String(process.env.TRADE_ANY_TIME || '') === '1';

function nowIst() {
  return new Date(Date.now() + 5.5 * 3600 * 1000);
}
function marketOpen() {
  if (ANY_TIME) return true;
  // Trading holidays (Republic Day, Diwali, Christmas, ...) close the
  // market even when the weekday and clock window say open.
  return CAL.isOpen();
}
function marketInfo() {
  const st = CAL.status();
  return {
    open: st.open,
    label: st.label,
    short: st.short,
    reason: st.reason,
    holiday: st.holiday,
    date: st.date,
    timeIst: st.timeIst,
    source: st.source
  };
}

function connected() { return active().authenticated(); }
function liveEnabled() { return connected(); }

function status() {
  const k = KITE.status();
  const u = UPSTOX.status();
  const name = activeName();
  const st = BROKERS[name].status();
  const label = LABELS[name];
  return {
    ok: true,
    mode: st.authenticated ? 'live' : 'signal',
    connected: st.authenticated,
    liveEnabled: st.authenticated,
    marketOpen: marketOpen(),
    marketInfo: marketInfo(),
    maxOrderValue: MAX_ORDER_VALUE,
    broker: name,
    brokerLabel: label,
    selected: selectedName(),
    brokers: { kite: k, upstox: u },
    upstox: k, // legacy field kept for older cached UI builds (Kite status)
    note: st.authenticated
      ? label + ' connected. Orders go to your own ' + label + ' account. This app never holds your money.'
      : 'No broker connected. The engine analyses and shows signals; it cannot place an order until you connect Zerodha Kite or Upstox.'
  };
}

function noBroker() {
  const e = new Error('No broker connected. Connect Zerodha Kite or Upstox first — this app cannot place an order without it.');
  e.code = 'NO_BROKER';
  return e;
}

function bad(msg) {
  const e = new Error(msg);
  e.code = 'BAD_ORDER';
  return e;
}

function pickBroker(name) {
  const n = String(name || '').toLowerCase();
  if (n && BROKERS[n]) return BROKERS[n];
  return active();
}

const ORDER_TYPES = ['MARKET', 'LIMIT', 'SL', 'SL-M'];
const PRODUCTS = ['MIS', 'CNC', 'D', 'NRML', 'I', 'DELIVERY', 'INTRADAY'];

async function placeOrder(o, brokerName) {
  const mod = pickBroker(brokerName);
  if (!mod.authenticated()) throw noBroker();
  if (!marketOpen()) throw bad('Market is closed (' + (CAL.status().reason || '09:15–15:30 IST, Mon–Fri') + ').');
  const rawSymbol = String((o && (o.symbol || o.tradingsymbol)) || '').trim().toUpperCase();
  if (!/^[A-Z0-9&._ -]{1,40}$/.test(rawSymbol)) throw bad('Bad symbol.');
  const qty = Math.floor(Number(o && o.qty) || 0);
  if (!(qty > 0)) throw bad('Quantity must be at least 1.');
  const orderType = String((o && o.orderType) || 'MARKET').toUpperCase();
  if (!ORDER_TYPES.includes(orderType)) throw bad('Order type must be MARKET, LIMIT, SL or SL-M.');
  const price = Number(o && o.price) || 0;
  const triggerPrice = Number(o && o.triggerPrice) || 0;
  if ((orderType === 'LIMIT' || orderType === 'SL') && !(price > 0)) throw bad('Price must be greater than 0 for LIMIT / SL orders.');
  if ((orderType === 'SL' || orderType === 'SL-M') && !(triggerPrice > 0)) throw bad('Trigger price must be greater than 0 for SL / SL-M orders.');
  // Value cap: limit price, else trigger, else the reference/LTP passed by the
  // route for MARKET orders (the autopilot sends MARKET orders without a price).
  const refPrice = Number(o && o.refPrice) || 0;
  const basis = price || triggerPrice || refPrice;
  if (basis > 0 && qty * basis > MAX_ORDER_VALUE) {
    throw bad('Order value exceeds the ₹' + MAX_ORDER_VALUE + ' safety cap (MAX_ORDER_VALUE_INR).');
  }
  const side = String(o.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  let product = String((o && o.product) || '').toUpperCase();
  if (!PRODUCTS.includes(product)) product = '';
  return mod.placeOrder({
    symbol: rawSymbol, exchange: o.exchange, side, qty,
    orderType, product: product || undefined, price: price || undefined, triggerPrice: triggerPrice || undefined,
    instrumentKey: o.instrumentKey
  });
}

async function cancelOrder(orderId, brokerName) {
  const mod = pickBroker(brokerName);
  if (!mod.authenticated()) throw noBroker();
  return mod.cancelOrder(orderId);
}

async function positions() {
  if (!connected()) return [];
  return active().positions().catch(() => []);
}
async function holdings() {
  if (!connected()) return [];
  return active().holdings().catch(() => []);
}
async function orders() {
  if (!connected()) return [];
  return active().orders().catch(() => []);
}
async function funds() {
  if (!connected()) throw noBroker();
  const mod = active();
  const m = await mod.margins();
  return mod.fundsSummary(m);
}
async function ltp(exchange, symbol) {
  if (!connected()) return null;
  return active().ltp(exchange, symbol);
}
async function waitFill(orderId, ms) {
  if (!connected()) return null;
  return active().waitFill(orderId, ms);
}
async function order(orderId) {
  if (!connected()) return null;
  return active().order(orderId);
}

module.exports = {
  status, marketOpen, marketInfo, placeOrder, cancelOrder, positions, holdings, orders, funds, ltp, waitFill, order,
  connected, liveEnabled, MAX_ORDER_VALUE, activeName, brokerLabel, setActive, selectedName
};
