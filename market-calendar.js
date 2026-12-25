/* ====================================================================
   MARKET CALENDAR — NSE/BSE equity trading days, holidays and hours.

   Why this exists:
   The market is NOT open every Mon-Fri. On exchange holidays (Republic
   Day, Holi, Diwali, Christmas ...) NSE/BSE are closed even though it
   is a weekday and the clock is between 09:15 and 15:30 IST. Earlier
   every module had its own "weekday + time" check, so the site showed
   "MARKET OPEN" on Christmas. This file is now the single source of
   truth for:
     - execution.js  (real/signal orders & auto trading)
     - nse.js / live.js (price pollers)
     - server.js     (auto trader, pre-market scan, self-heal, APIs)
     - the header market indicator (via /api/market-clock)

   Holiday data:
     - Built-in NSE 2026 equity trading-holiday list (official CM list)
       so it works instantly on boot and even if the network is down.
     - Refreshed in the background from Upstox's public holiday API and
       NSE's official holiday-master (CM). If a source is unreachable we
       keep the last good / built-in list and report the error honestly.

   Regular equity session: 09:15–15:30 IST, Monday–Friday, excluding
   trading holidays. Special/muhurat evening sessions are intentionally
   treated as closed — being conservative is safer than showing open.
   ==================================================================== */
'use strict';

const IST_OFFSET_MS = 19800000; // +05:30
const OPEN_MIN = 9 * 60 + 15;   // 09:15 IST
const CLOSE_MIN = 15 * 60 + 30; // 15:30 IST (exclusive)
const REFRESH_MS = 12 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;

/* NSE capital-market (CM) trading holidays for 2026. */
const FALLBACK = {
  '2026-01-15': 'Municipal Corporation Election - Maharashtra',
  '2026-01-26': 'Republic Day',
  '2026-02-15': 'Mahashivratri',
  '2026-03-03': 'Holi',
  '2026-03-21': 'Id-Ul-Fitr (Ramadan Eid)',
  '2026-03-26': 'Shri Ram Navami',
  '2026-03-31': 'Shri Mahavir Jayanti',
  '2026-04-03': 'Good Friday',
  '2026-04-14': 'Dr. Baba Saheb Ambedkar Jayanti',
  '2026-05-01': 'Maharashtra Day',
  '2026-05-28': 'Bakri Id',
  '2026-06-26': 'Muharram',
  '2026-08-15': 'Independence Day',
  '2026-09-14': 'Ganesh Chaturthi',
  '2026-10-02': 'Mahatma Gandhi Jayanti',
  '2026-10-20': 'Dussehra',
  '2026-11-08': 'Diwali Laxmi Pujan',
  '2026-11-10': 'Diwali-Balipratipada',
  '2026-11-24': 'Prakash Gurpurb Sri Guru Nanak Dev',
  '2026-12-25': 'Christmas'
};

let holidays = new Map(Object.entries(FALLBACK));
const meta = {
  source: 'built-in NSE 2026 CM holiday list',
  builtInCount: Object.keys(FALLBACK).length,
  fetchedCount: 0,
  fetchedAt: 0,
  lastTryAt: 0,
  lastError: ''
};
let inflight = null;

function pad2(n) { return (n < 10 ? '0' : '') + n; }

/* IST parts for a timestamp (ms). All calculations are done in UTC on a
   shifted clock so the server's own timezone never matters. */
function istParts(ms) {
  const d = new Date((ms == null ? Date.now() : ms) + IST_OFFSET_MS);
  const hh = d.getUTCHours(), mm = d.getUTCMinutes();
  return {
    date: d.toISOString().slice(0, 10),
    weekday: d.getUTCDay(),
    minutes: hh * 60 + mm,
    time: pad2(hh) + ':' + pad2(mm),
    hh, mm
  };
}

function holidayFor(ms) {
  const p = istParts(ms);
  const name = holidays.get(p.date);
  return name ? { date: p.date, name } : null;
}

function isWeekend(ms) {
  const wd = istParts(ms).weekday;
  return wd === 0 || wd === 6;
}

function isHoliday(ms) {
  return !!holidayFor(ms);
}

/* Exact state used by API + header indicator. */
function stateAt(ms) {
  if (ms == null) ensureFresh();
  const p = istParts(ms);
  const weekend = p.weekday === 0 || p.weekday === 6;
  const h = holidayFor(ms);
  let open = false, label = 'MARKET CLOSED', phase = 'closed', reason = '';

  if (weekend) {
    phase = 'weekend';
    reason = 'Weekend — NSE/BSE closed';
  } else if (h) {
    phase = 'holiday';
    reason = h.name + ' — NSE/BSE holiday';
  } else if (p.minutes < OPEN_MIN) {
    phase = 'pre-open';
    reason = 'Opens 09:15 IST (NSE/BSE hours 09:15–15:30)';
  } else if (p.minutes < CLOSE_MIN) {
    open = true;
    label = 'MARKET OPEN';
    phase = 'open';
    reason = 'NSE/BSE open · closes 15:30 IST';
  } else {
    phase = 'after-hours';
    reason = 'Closed for today — NSE/BSE hours 09:15–15:30 IST';
  }

  return {
    open,
    label,
    short: open ? 'OPEN' : 'CLOSED',
    phase,
    reason,
    holiday: h,
    weekend,
    date: p.date,
    weekday: p.weekday,
    timeIst: p.time,
    opens: '09:15',
    closes: '15:30',
    source: meta.source,
    sourceUpdatedAt: meta.fetchedAt || 0,
    holidayCount: holidays.size,
    lastError: meta.lastError || ''
  };
}

function isOpen(ms) {
  return stateAt(ms).open;
}

/* Export only trading-day details for the market clock API; no secrets. */
function calendarInfo(ms) {
  const st = stateAt(ms);
  const p = istParts(ms);
  return {
    open: st.open,
    state: st,
    date: p.date,
    timeIst: p.time,
    source: meta.source,
    builtInCount: meta.builtInCount,
    fetchedCount: meta.fetchedCount,
    fetchedAt: meta.fetchedAt,
    lastTryAt: meta.lastTryAt,
    lastError: meta.lastError,
    years: Array.from(new Set(Array.from(holidays.keys()).map(k => k.slice(0, 4)))).sort()
  };
}

function normDateKey(s) {
  const v = String(s || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
}

/* Upstox public holiday API: TRADING_HOLIDAY with NSE or BSE closed. */
async function fetchUpstox() {
  const r = await fetch('https://api.upstox.com/v2/market/holidays', {
    signal: AbortSignal.timeout(12000),
    headers: { accept: 'application/json', 'user-agent': 'StockRadar/1.0' }
  });
  if (!r.ok) throw new Error('Upstox holidays HTTP ' + r.status);
  const j = await r.json();
  const out = {};
  for (const h of (Array.isArray(j && j.data) ? j.data : [])) {
    if (!h || String(h.holiday_type || '') !== 'TRADING_HOLIDAY') continue;
    const closed = (h.closed_exchanges || []).map(x => String(x).toUpperCase());
    if (!closed.includes('NSE') && !closed.includes('BSE')) continue;
    const key = normDateKey(h.date);
    if (!key) continue;
    out[key] = String(h.description || 'Trading holiday').trim() || 'Trading holiday';
  }
  if (!Object.keys(out).length) throw new Error('Upstox holidays: empty list');
  return out;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function nseDateKey(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s || '').trim());
  if (!m) return '';
  const mon = MONTHS[m[2].toLowerCase()];
  if (!mon) return '';
  return m[3] + '-' + pad2(mon) + '-' + pad2(Number(m[1]));
}

/* NSE official trading holiday master — equity capital market (CM). */
async function fetchNse() {
  const r = await fetch('https://www.nseindia.com/api/holiday-master?type=trading', {
    signal: AbortSignal.timeout(12000),
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'application/json, text/plain, */*',
      'accept-language': 'en-IN,en;q=0.9',
      referer: 'https://www.nseindia.com/resources/exchange-communication-holidays'
    }
  });
  if (!r.ok) throw new Error('NSE holiday-master HTTP ' + r.status);
  const j = await r.json();
  const out = {};
  for (const h of (Array.isArray(j && j.CM) ? j.CM : [])) {
    const key = nseDateKey(h && h.tradingDate);
    if (!key) continue;
    out[key] = String(h.description || 'Trading holiday').trim() || 'Trading holiday';
  }
  if (!Object.keys(out).length) throw new Error('NSE holiday-master: empty CM list');
  return out;
}

/* Refresh holiday list in the background. Never throws; errors are
   recorded in meta.lastError and the built-in list keeps working. */
function refresh(opts) {
  if (inflight) return inflight;
  const offline = String(process.env.MARKET_CALENDAR_OFFLINE || '') === '1';
  if (offline && !(opts && opts.force)) return Promise.resolve(calendarInfo());
  meta.lastTryAt = Date.now();
  inflight = (async () => {
    const results = await Promise.allSettled([fetchUpstox(), fetchNse()]);
    const remote = {};
    const okSources = [];
    const errs = [];
    if (results[0].status === 'fulfilled') {
      Object.assign(remote, results[0].value);
      okSources.push('Upstox holiday API');
    } else errs.push('Upstox: ' + (results[0].reason && results[0].reason.message || results[0].reason));
    if (results[1].status === 'fulfilled') {
      Object.assign(remote, results[1].value);
      okSources.push('NSE holiday-master');
    } else errs.push('NSE: ' + (results[1].reason && results[1].reason.message || results[1].reason));

    if (okSources.length) {
      const merged = new Map(Object.entries(FALLBACK));
      for (const [d, n] of Object.entries(remote)) merged.set(d, n);
      holidays = merged;
      meta.fetchedCount = Object.keys(remote).length;
      meta.fetchedAt = Date.now();
      meta.source = okSources.join(' + ') + ' (latest ' + istParts(meta.fetchedAt).date + ')';
      meta.lastError = errs.join('; ');
    } else {
      meta.lastError = errs.join('; ') || 'no holiday source answered';
    }
    return calendarInfo();
  })().catch(e => {
    meta.lastError = e && e.message ? e.message : String(e);
    return calendarInfo();
  }).finally(() => { inflight = null; });
  return inflight;
}

/* Called on normal market status checks — fetches at most a few times a day. */
function ensureFresh() {
  if (String(process.env.MARKET_CALENDAR_OFFLINE || '') === '1') return;
  const now = Date.now();
  const age = now - (meta.fetchedAt || 0);
  const sinceTry = now - (meta.lastTryAt || 0);
  const due = meta.fetchedAt ? age > REFRESH_MS : sinceTry > RETRY_MS;
  if (due) refresh().catch(() => {});
}

/* Main synchronous status call (also triggers background freshness). */
function status() {
  return stateAt();
}

module.exports = {
  OPEN_MIN, CLOSE_MIN,
  FALLBACK,
  istParts,
  holidayFor, isHoliday, isWeekend, isOpen,
  stateAt, calendarInfo, status, refresh,
  _meta: meta
};
