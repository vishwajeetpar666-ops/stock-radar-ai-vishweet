/* ====================================================================
   STOCK RADAR — REAL ORDER AUDIT LEDGER (v1.0)
   Append-only record of every real order attempt that leaves this app
   (autonomous stock / crypto entries, broker disaster stops, real exits,
   and manual orders). One JSON file in data/ with 0600 permissions.

   - Never stores credentials, tokens or secrets — only order facts.
   - Every write is best-effort: a ledger failure must never block a
     protective exit or crash the trading engine.
   - File path can be overridden with REAL_LEDGER_FILE for tests.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let RBCORE = null;
try { RBCORE = require('./public/real-bridge.js'); } catch (e) { RBCORE = null; }

const FILE = process.env.REAL_LEDGER_FILE || path.join(__dirname, 'data', 'real-ledger.json');
const MAX_ENTRIES = 500;

function str(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n || 160); }
function num(v) { const x = Number(v); return isFinite(x) ? x : 0; }

let entries = [];
function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(j)) entries = j.filter(x => x && typeof x === 'object').slice(-MAX_ENTRIES);
    else if (j && Array.isArray(j.entries)) entries = j.entries.filter(x => x && typeof x === 'object').slice(-MAX_ENTRIES);
    else entries = [];
  } catch (e) { entries = []; }
  return entries;
}
load();

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 1), { mode: 0o600 });
    try { fs.renameSync(tmp, FILE); }
    catch (e) { try { fs.writeFileSync(FILE, JSON.stringify(entries, null, 1), { mode: 0o600 }); } catch (e2) { /* readonly */ } }
  } catch (e) { /* never throw from the ledger */ }
}

/* Record one real-order event. Returns the stored entry (or null on failure). */
function record(e) {
  try {
    const b = (e && typeof e === 'object') ? e : {};
    const at = num(b.at) || Date.now();
    const venue = String(b.venue || '').toLowerCase() === 'crypto' ? 'crypto' : 'stocks';
    const entry = {
      id: 'rl_' + at.toString(36) + '_' + crypto.randomBytes(3).toString('hex'),
      at: at,
      venue: venue,
      broker: str(b.broker, 60),
      action: str(b.action || 'ORDER', 16).toUpperCase(),
      symbol: str(b.symbol || b.coin, 32).toUpperCase(),
      exchange: str(b.exchange || '', 16).toUpperCase(),
      qty: num(b.qty),
      price: num(b.price),
      quote: str(b.quote || 'INR', 8).toUpperCase(),
      orderId: str(b.orderId, 64),
      status: str(b.status || 'UNKNOWN', 32).toUpperCase(),
      reason: str(b.reason, 420),
      source: str(b.source || 'autonomous', 24),
      pnlInr: b.pnlInr != null ? num(b.pnlInr) : null,
      mode: 'REAL'
    };
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
    save();
    return entry;
  } catch (err) { return null; }
}

/* Newest first. */
function list(limit) {
  const lim = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 50));
  return entries.slice(-lim).reverse();
}

function stats() {
  try {
    if (RBCORE && typeof RBCORE.summarizeLedger === 'function') return RBCORE.summarizeLedger(entries);
  } catch (e) { /* fall through to minimal stats */ }
  return { total: entries.length, filled: 0, placed: 0, failed: 0, rejected: 0, byVenue: { stocks: 0, crypto: 0, other: 0 }, byAction: { BUY: 0, SELL: 0, SL: 0, EXIT: 0, OTHER: 0 }, notionalInr: 0, pnlBookedInr: 0, lastAt: entries.length ? num(entries[entries.length - 1].at) : 0 };
}

function clear() {
  entries = [];
  try { fs.rmSync(FILE, { force: true }); } catch (e) { /* ignore */ }
  return true;
}

module.exports = { FILE, MAX_ENTRIES, record, list, stats, clear, count: () => entries.length };
