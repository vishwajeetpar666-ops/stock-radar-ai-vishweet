/* ====================================================================
   OPTIONS CONTRACTS (CE / PE) from the real NSE/BSE F&O instrument list.

   - The list comes from Kite's public instrument files (cached 12 h in
     data/kite-instruments.json), so no broker login is needed to look
     up a contract.
   - A LONG view buys CE, a SHORT view buys PE (buying options only, so
     the maximum loss is the premium paid).
   - The strike nearest to the current price and the nearest expiry are
     chosen. Nothing is invented: if the contract is not in the list,
     the answer is "no contract".
   ==================================================================== */
'use strict';

const UPX = require('./kite');
const UPSTOX = require('./upstox');

function todayIst() {
  return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
}

/* Contract list: Kite's public list when available, otherwise Upstox's
   list (so CE/PE keeps working even if Kite's API is blocked). */
function rows() {
  const k = UPX.optionsList();
  if (k && k.length) return k;
  return UPSTOX.optionsList();
}

async function refresh(force) {
  try { await UPX.refreshInstruments(!!force); } catch (e) { /* Kite list unavailable */ }
  if (!UPX.optionsList().length) {
    try { await UPSTOX.refreshInstruments(!!force); } catch (e) { /* ignore */ }
  }
  return rows();
}

function available() {
  return rows().length > 0;
}

/* side LONG -> CE, side SHORT -> PE */
function pick(name, side, spot) {
  const list = rows();
  if (!list.length) return null;
  const want = String(name || '').toUpperCase();
  const mine = list.filter(r => r[0] === want);
  if (!mine.length) return null;
  const today = todayIst();
  // never trade the expiry-day contract: theta can kill the premium
  const exps = Array.from(new Set(mine.filter(r => r[2] > today).map(r => r[2]))).sort();
  if (!exps.length) return null;
  const exp = exps[0];
  const type = String(side).toUpperCase() === 'SHORT' ? 'PE' : 'CE';
  const opts = mine.filter(r => r[2] === exp && r[5] === type);
  if (!opts.length) return null;
  const px = Number(spot) || 0;
  let best = opts[0];
  for (const o of opts) {
    if (px > 0 && Math.abs(o[3] - px) < Math.abs(best[3] - px)) best = o;
  }
  // A strike far away from the price is a deep ITM/OTM contract: no clean
  // CE/PE trade. Better to say "no contract" than to buy junk.
  if (px > 0 && Math.abs(best[3] - px) / px > 0.06) return null;
  return {
    tradingsymbol: best[1], exchange: best[7] === 'BSE' ? 'BFO' : 'NFO', expiry: best[2],
    strike: best[3], lotSize: best[4], type, underlying: want,
    instrumentKey: best[6]
  };
}

/* Option chain ke liye: ek underlying (ya NSE/BSE) ke saare contracts. */
function underlyings(ex) {
  const want = String(ex || '').toUpperCase();
  const set = new Set();
  for (const r of rows()) if (!want || (r[7] || 'NSE') === want) set.add(r[0]);
  return [...set].sort();
}
function chain(underlying, ex) {
  const und = String(underlying || '').toUpperCase();
  const want = String(ex || 'NSE').toUpperCase();
  const list = rows().filter(r => r[0] === und && (r[7] || 'NSE') === want);
  const expiries = [...new Set(list.map(r => r[2]))].sort();
  const strikes = {};
  for (const e of expiries) {
    const m = new Map();
    for (const r of list.filter(x => x[2] === e)) {
      let row = m.get(r[3]);
      if (!row) { row = { strike: r[3], lot: r[4] }; m.set(r[3], row); }
      row[r[5]] = { symbol: r[1], key: r[6] };
    }
    strikes[e] = [...m.values()].sort((a, b) => a.strike - b.strike);
  }
  return { underlying: und, exchange: want, expiries, strikes };
}

module.exports = { refresh, available, pick, todayIst, underlyings, chain };
