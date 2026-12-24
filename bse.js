/* ====================================================================
   BSE LIVE INDEX QUOTES (from bseindia.com's own public JSON endpoint).

   The SENSEX / BANKEX values that change instantly on BSE's site are exactly
   the ones that come from here. Each index has its own "scrip code":
   1 = BSE SENSEX, 12 = BSE BANKEX.

   BSE's server sometimes drops requests, so every call has a
   small retry + cache.
   ==================================================================== */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CODES = { SENSEX: 1, BANKEX: 12 };

function headers() {
  return {
    'user-agent': UA,
    accept: 'application/json, text/plain, */*',
    'accept-language': 'en-US,en;q=0.9',
    origin: 'https://www.bseindia.com',
    referer: 'https://www.bseindia.com/',
    'sec-fetch-site': 'same-site',
    'sec-fetch-mode': 'cors',
    'cache-control': 'no-cache'
  };
}

const memo = new Map();
let fails = 0, cooldownUntil = 0;

async function quote(code) {
  const key = String(code);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < 1500) return hit.data;
  if (Date.now() < cooldownUntil) return hit ? hit.data : null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const url = 'https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=' +
        encodeURIComponent(code) + '&seriesid=&_=' + Date.now() + Math.random().toString(36).slice(2, 5);
      const r = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(6000) });
      if (!r.ok) { lastErr = new Error('BSE ' + r.status); continue; }
      const j = await r.json();
      const cr = (j && j.CurrRate) || {};
      const ltp = Number(String(cr.LTP || '').replace(/,/g, ''));
      if (!Number.isFinite(ltp)) { lastErr = new Error('BSE no price'); continue; }
      const data = {
        name: (j.Cmpname && j.Cmpname.FullN) || key,
        price: ltp,
        change: Number(String(cr.Chg || '').replace(/,/g, '')) || 0,
        pct: Number(String(cr.PcChg || '').replace(/,/g, '')) || 0,
        at: Date.now()
      };
      fails = 0;
      memo.set(key, { at: Date.now(), data });
      return data;
    } catch (e) { lastErr = e; }
  }
  fails++;
  if (fails >= 5) cooldownUntil = Date.now() + 2 * 60 * 1000;
  if (hit) return hit.data;
  throw lastErr || new Error('BSE unavailable');
}

async function sensex() { return quote(CODES.SENSEX); }
async function bankex() { return quote(CODES.BANKEX); }

/* NSE first or BSE first - try both and take whichever returns. */
async function indices() {
  const out = {};
  for (const [name, code] of Object.entries(CODES)) {
    try { out[name] = await quote(code); } catch (e) { out[name] = null; }
  }
  return out;
}

module.exports = { quote, sensex, bankex, indices, CODES };
