'use strict';

/**
 * Real fundamentals for NSE/BSE stocks.
 *
 * Sources (no demo data):
 *  - Screener.in company page  -> quarterly results, 5+ yr P&L, balance sheet, ratios
 *  - Yahoo Finance chart API   -> live price, 52w high/low, dividend history
 *  - Google News RSS           -> English + Hindi news for the stock
 *
 * Everything is cached on disk for 12 hours so we don't hammer Screener.
 */

const fs = require('fs');
const path = require('path');
const fetchImpl = globalThis.fetch || require('node-fetch');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const CACHE_DIR = path.join(__dirname, 'cache');
const TTL = 12 * 3600 * 1000;
const mem = new Map();
const inflight = new Map();

function ensureDir() { try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (e) { /* ignore */ } }

function strip(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function num(s) {
  const t = String(s == null ? '' : s).replace(/,/g, '').replace(/%/g, '').replace(/[^\d.\-]/g, '');
  if (!t || t === '-' || t === '.') return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}

async function getText(url, timeout = 20000, headers = {}) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;
  try {
    const r = await fetchImpl(url, {
      headers: { 'User-Agent': UA, 'Accept': '*/*', 'Accept-Language': 'en-IN,en;q=0.9', ...headers },
      signal: ctrl ? ctrl.signal : undefined,
      redirect: 'follow'
    });
    return { status: r.status, url: r.url, text: await r.text() };
  } finally { if (timer) clearTimeout(timer); }
}

/* ---------- Screener.in parsing ---------- */

function sectionHtml(html, id) {
  const re = new RegExp('<section[^>]*id="' + id + '"[^>]*>', 'i');
  const m = re.exec(html);
  if (!m) return '';
  const start = m.index;
  const end = html.indexOf('</section>', start);
  return end > start ? html.slice(start, end) : html.slice(start, start + 60000);
}

function parseTable(section) {
  if (!section) return { headers: [], rows: [] };
  const tStart = section.indexOf('<table');
  if (tStart < 0) return { headers: [], rows: [] };
  const table = section.slice(tStart, section.indexOf('</table>', tStart) + 8);
  const headers = [];
  const thead = table.slice(0, Math.max(0, table.indexOf('</thead>')));
  for (const m of thead.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)) headers.push(strip(m[1]));
  const rows = [];
  for (const m of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const c of m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) cells.push(strip(c[1]));
    if (cells.length < 2) continue;
    rows.push({ label: cells[0].replace(/\s*\+$/, '').trim(), values: cells.slice(1) });
  }
  return { headers, rows };
}

function pickRows(parsed, wanted) {
  const out = {};
  for (const key of Object.keys(wanted)) {
    const re = wanted[key];
    const hit = parsed.rows.find(r => re.test(r.label));
    out[key] = hit ? hit.values : [];
  }
  return out;
}

function parseKeyMetrics(html) {
  const out = {};
  const re = /<li class="flex flex-space-between"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(html))) {
    const block = m[1];
    const nm = /<span class="name">([\s\S]*?)<\/span>/i.exec(block);
    if (!nm) continue;
    const name = strip(nm[1]);
    let value = strip(block.replace(nm[0], ' '));
    if (name) out[name] = value;
  }
  return out;
}

function parseProsCons(html) {
  const grab = cls => {
    const i = html.indexOf('class="' + cls + '"');
    if (i < 0) return [];
    const end = html.indexOf('</div>', i);
    const block = html.slice(i, end > i ? end : i + 4000);
    return [...block.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map(x => strip(x[1])).filter(Boolean);
  };
  return { pros: grab('pros'), cons: grab('cons') };
}

async function resolveScreener(symbol, name) {
  const tryUrl = async url => {
    try {
      const r = await getText(url, 20000);
      if (r.status === 200 && r.text.includes('id="quarters"')) return { html: r.text, url: r.url };
    } catch (e) { /* next */ }
    return null;
  };
  let hit = await tryUrl('https://www.screener.in/company/' + encodeURIComponent(symbol) + '/consolidated/');
  if (hit) return hit;
  // symbol rename / BSE-only: Screener search se sahi slug dhoondo
  for (const q of [name, symbol].filter(Boolean)) {
    try {
      const r = await getText('https://www.screener.in/api/company/search/?q=' + encodeURIComponent(q), 15000, { Accept: 'application/json' });
      if (r.status !== 200) continue;
      const arr = JSON.parse(r.text);
      if (!Array.isArray(arr) || !arr.length) continue;
      const slug = String(arr[0].url || '').split('/company/')[1];
      if (!slug) continue;
      hit = await tryUrl('https://www.screener.in/company/' + slug);
      if (hit) return hit;
    } catch (e) { /* next */ }
  }
  return null;
}

async function yahooData(symbol, ex) {
  const tick = symbol + (ex === 'BSE' ? '.BO' : '.NS');
  const out = { price: null, prevClose: null, change: null, changePercent: null, high52: null, low52: null, dividends: [], splits: [] };
  for (const suffix of [tick, symbol + '.NS', symbol + '.BO']) {
    try {
      const r = await getText('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(suffix) + '?range=6y&interval=1d&events=div%2Csplits', 20000, { Accept: 'application/json' });
      if (r.status !== 200) continue;
      const j = JSON.parse(r.text);
      const res = j.chart && j.chart.result && j.chart.result[0];
      if (!res) continue;
      const meta = res.meta || {};
      const closes = ((res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || []).filter(x => x != null);
      out.price = meta.regularMarketPrice != null ? meta.regularMarketPrice : (closes.length ? closes[closes.length - 1] : null);
      // On the 6y range chartPreviousClose is very old (split-adjusted) - use the last 2 closes.
      out.prevClose = closes.length >= 2 ? closes[closes.length - 2] : (meta.chartPreviousClose != null ? meta.chartPreviousClose : null);
      out.high52 = meta.fiftyTwoWeekHigh != null ? meta.fiftyTwoWeekHigh : (closes.length ? Math.max(...closes) : null);
      out.low52 = meta.fiftyTwoWeekLow != null ? meta.fiftyTwoWeekLow : (closes.length ? Math.min(...closes) : null);
      if (out.price != null && out.prevClose != null) {
        out.change = +(out.price - out.prevClose).toFixed(2);
        out.changePercent = +((out.change / out.prevClose) * 100).toFixed(2);
      }
      const ev = res.events || {};
      if (ev.dividends) {
        out.dividends = Object.values(ev.dividends)
          .map(d => ({ date: new Date(d.date * 1000).toISOString().slice(0, 10), amount: +Number(d.amount).toFixed(2) }))
          .sort((a, b) => a.date.localeCompare(b.date));
      }
      if (ev.splits) out.splits = Object.values(ev.splits).map(s => ({ date: new Date(s.date * 1000).toISOString().slice(0, 10), ratio: s.numerator + ':' + s.denominator }));
      return out;
    } catch (e) { /* next suffix */ }
  }
  return out;
}

function buildDividendSummary(divs, price) {
  const byYear = {};
  divs.forEach(d => {
    const y = d.date.slice(0, 4);
    byYear[y] = +((byYear[y] || 0) + d.amount).toFixed(2);
  });
  const years = Object.keys(byYear).sort();
  const last = years[years.length - 1];
  const ttm = last ? byYear[last] : null;
  const yieldPct = ttm && price ? +((ttm / price) * 100).toFixed(2) : null;
  return { byYear, years, latestYear: last, latestTotal: ttm, yieldPct, count: divs.length };
}

function pctChange(a, b) {
  if (a == null || b == null || b === 0) return null;
  return +(((a - b) / Math.abs(b)) * 100).toFixed(2);
}

function quarterTrend(qRows) {
  const np = (qRows.netProfit || []).map(num);
  const sales = (qRows.sales || []).map(num);
  const clean = np.filter(x => x != null);
  if (!clean.length) return null;
  const latest = clean[clean.length - 1];
  const prev = clean.length > 1 ? clean[clean.length - 2] : null;
  const yoy = clean.length > 4 ? clean[clean.length - 5] : null;
  return {
    latest, prev, yoyBase: yoy,
    status: latest == null ? 'NA' : latest >= 0 ? 'PROFIT' : 'LOSS',
    qoq: pctChange(latest, prev),
    yoy: pctChange(latest, yoy),
    salesLatest: sales.length ? sales[sales.length - 1] : null,
    salesYoY: sales.length > 4 ? pctChange(sales[sales.length - 1], sales[sales.length - 5]) : null
  };
}

/* Yahoo Finance financial statements - fallback when the Screener.in page is not available
   or its quarterly / balance sheet section is empty. Values come in rupees
   are, for the UI we round to ₹ Crore and build the string. */
function toCr(v) {
  if (v == null || !isFinite(v)) return null;
  return Math.round(v / 1e7).toLocaleString('en-IN');
}
function dateLabel(d, fy) {
  const dt = new Date(d + 'T00:00:00Z');
  if (isNaN(dt.getTime())) return String(d);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][dt.getUTCMonth()];
  const yr = dt.getUTCFullYear();
  return fy ? 'FY' + String(yr).slice(2) : mon + ' ' + yr;
}
async function yahooFundamentals(symbol, ex) {
  const types = [
    'quarterlyTotalRevenue', 'quarterlyOperatingRevenue', 'quarterlyNetIncome', 'quarterlyOperatingIncome',
    'annualTotalRevenue', 'annualOperatingRevenue', 'annualNetIncome', 'annualOperatingIncome',
    'annualTotalAssets', 'annualTotalLiabilitiesNetMinorityInterest', 'annualStockholdersEquity', 'annualTotalDebt'
  ].join(',');
  const now = Math.floor(Date.now() / 1000);
  const begin = now - 6 * 365 * 86400, end = now + 86400;
  const suffixes = ex === 'BSE' ? ['.BO', '.NS'] : ['.NS', '.BO'];
  let res = null;
  for (const sfx of suffixes) {
    const tick = symbol + sfx;
    const url = 'https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/' +
      encodeURIComponent(tick) + '?symbol=' + encodeURIComponent(tick) + '&type=' + types +
      '&period1=' + begin + '&period2=' + end;
    try {
      const r = await getText(url, 15000, { Accept: 'application/json' });
      if (r.status !== 200) continue;
      const j = JSON.parse(r.text);
      const rr = j && j.timeseries && j.timeseries.result;
      if (Array.isArray(rr) && rr.length) { res = rr; break; }
    } catch (e) { /* next suffix */ }
  }
  if (!res) return null;
  const series = {};
  for (const row of res) {
    const t = row && row.meta && row.meta.type && row.meta.type[0];
    if (!t) continue;
    const arr = (row[t] || []).filter(Boolean).map(x => ({
      d: x.asOfDate || '',
      v: x.reportedValue && typeof x.reportedValue.raw === 'number' ? x.reportedValue.raw : null
    })).filter(x => x.d && x.v != null);
    if (arr.length) series[t] = arr;
  }
  const datesOf = keys => [...new Set(keys.flatMap(k => (series[k] || []).map(x => x.d)))].sort();
  const at = (type, d) => { const hit = (series[type] || []).find(x => x.d === d); return hit ? hit.v : null; };
  const firstSeries = (typesList, dates) => {
    for (const t of typesList) {
      if ((series[t] || []).length && dates.some(d => at(t, d) != null)) return t;
    }
    return null;
  };
  const out = { quarters: null, annual: null, balance: null };

  // ---- quarterly (last 8 quarters)
  const qDates = datesOf(['quarterlyTotalRevenue', 'quarterlyOperatingRevenue', 'quarterlyNetIncome', 'quarterlyOperatingIncome']).slice(-8);
  if (qDates.length) {
    const revT = firstSeries(['quarterlyTotalRevenue', 'quarterlyOperatingRevenue'], qDates);
    const salesRaw = qDates.map(d => revT ? at(revT, d) : null);
    const npRaw = qDates.map(d => at('quarterlyNetIncome', d));
    const opRaw = qDates.map(d => at('quarterlyOperatingIncome', d));
    const rows = {
      sales: salesRaw.map(toCr),
      expenses: qDates.map(() => null),
      operatingProfit: opRaw.map(toCr),
      opm: qDates.map((d, i) => (opRaw[i] != null && salesRaw[i]) ? Math.round((opRaw[i] / salesRaw[i]) * 100) + '%' : null),
      otherIncome: qDates.map(() => null),
      interest: qDates.map(() => null),
      depreciation: qDates.map(() => null),
      netProfit: npRaw.map(toCr),
      eps: qDates.map(() => null)
    };
    out.quarters = { headers: qDates.map(d => dateLabel(d, false)), rows, trend: quarterTrend(rows) };
  }

  // ---- annual + balance sheet (last 4 years)
  const aDates = datesOf(['annualTotalRevenue', 'annualOperatingRevenue', 'annualNetIncome', 'annualOperatingIncome',
    'annualTotalAssets', 'annualTotalLiabilitiesNetMinorityInterest', 'annualStockholdersEquity', 'annualTotalDebt']).slice(-4);
  if (aDates.length) {
    const revT = firstSeries(['annualTotalRevenue', 'annualOperatingRevenue'], aDates);
    const salesRaw = aDates.map(d => revT ? at(revT, d) : null);
    const npRaw = aDates.map(d => at('annualNetIncome', d));
    const opRaw = aDates.map(d => at('annualOperatingIncome', d));
    out.annual = {
      headers: aDates.map(d => dateLabel(d, true)),
      rows: {
        sales: salesRaw.map(toCr),
        expenses: aDates.map(() => null),
        operatingProfit: opRaw.map(toCr),
        opm: aDates.map((d, i) => (opRaw[i] != null && salesRaw[i]) ? Math.round((opRaw[i] / salesRaw[i]) * 100) + '%' : null),
        netProfit: npRaw.map(toCr),
        eps: aDates.map(() => null)
      }
    };
    out.balance = {
      headers: aDates.map(d => dateLabel(d, true)),
      rows: {
        equity: aDates.map(() => null),
        reserves: aDates.map(d => toCr(at('annualStockholdersEquity', d))),
        borrowings: aDates.map(d => toCr(at('annualTotalDebt', d))),
        totalLiabilities: aDates.map(d => toCr(at('annualTotalLiabilitiesNetMinorityInterest', d))),
        totalAssets: aDates.map(d => toCr(at('annualTotalAssets', d)))
      }
    };
  }
  return out;
}

async function compute(symbol, name, ex, sector) {
  const [scr, y] = await Promise.all([
    resolveScreener(symbol, name).catch(() => null),
    yahooData(symbol, ex).catch(() => null)
  ]);
  const out = {
    symbol, name: name || symbol, exchange: ex || 'NSE', sector: sector || '',
    price: y ? y.price : null, prevClose: y ? y.prevClose : null,
    change: y ? y.change : null, changePercent: y ? y.changePercent : null,
    high52: y ? y.high52 : null, low52: y ? y.low52 : null,
    screener: !!scr,
    key: {}, quarters: null, annual: null, balance: null, ratios: null,
    dividends: y ? y.dividends : [], dividendSummary: buildDividendSummary(y ? y.dividends : [], y ? y.price : null),
    splits: y ? y.splits : [],
    pros: [], cons: [], about: '',
    source: 'Screener.in + Yahoo Finance'
  };

  if (scr) {
    const html = scr.html;
    const title = /<title>([\s\S]*?)<\/title>/i.exec(html);
    if (title) out.name = strip(title[1]).replace(/\s+share price.*$/i, '').replace(/\s+share price$/i, '') || out.name;

    const q = parseTable(sectionHtml(html, 'quarters'));
    const pl = parseTable(sectionHtml(html, 'profit-loss'));
    const bs = parseTable(sectionHtml(html, 'balance-sheet'));
    const rat = parseTable(sectionHtml(html, 'ratios'));

    // last 13 quarters
    const qHead = q.headers.slice(-13);
    const qRowsRaw = pickRows(q, {
      sales: /^Sales$/i, expenses: /^Expenses$/i, operatingProfit: /^Operating Profit$/i,
      opm: /^OPM\s*%$/i, otherIncome: /^Other Income$/i, interest: /^Interest$/i,
      depreciation: /^Depreciation$/i, netProfit: /^Net Profit$/i, eps: /^EPS in Rs$/i
    });
    const tail = arr => arr.slice(-13);
    const qRows = {};
    Object.keys(qRowsRaw).forEach(k => { qRows[k] = tail(qRowsRaw[k]); });
    out.quarters = { headers: qHead, rows: qRows, trend: quarterTrend(qRows) };

    // last 6 financial years
    const aHead = pl.headers.slice(-6);
    const aRowsRaw = pickRows(pl, {
      sales: /^Sales$/i, expenses: /^Expenses$/i, operatingProfit: /^Operating Profit$/i,
      opm: /^OPM\s*%$/i, netProfit: /^Net Profit$/i, eps: /^EPS in Rs$/i
    });
    const aRows = {};
    Object.keys(aRowsRaw).forEach(k => { aRows[k] = aRowsRaw[k].slice(-6); });
    out.annual = { headers: aHead, rows: aRows };

    // last 6 balance-sheet years
    const bHead = bs.headers.slice(-6);
    const bRowsRaw = pickRows(bs, {
      equity: /^Equity Capital$/i, reserves: /^Reserves$/i, borrowings: /^Borrowings$/i,
      otherLiabilities: /^Other Liabilities$/i, totalLiabilities: /^Total Liabilities$/i,
      fixedAssets: /^Fixed Assets$/i, cwip: /^CWIP$/i, investments: /^Investments$/i,
      otherAssets: /^Other Assets$/i, totalAssets: /^Total Assets$/i
    });
    const bRows = {};
    Object.keys(bRowsRaw).forEach(k => { bRows[k] = bRowsRaw[k].slice(-6); });
    out.balance = { headers: bHead, rows: bRows };

    const rHead = rat.headers.slice(-6);
    const rRowsRaw = pickRows(rat, {
      debtorDays: /^Debtor Days$/i, inventoryDays: /^Inventory Days$/i, daysPayable: /^Days Payable$/i,
      cashCycle: /^Cash Conversion Cycle$/i, workingCapitalDays: /^Working Capital Days$/i, roce: /^ROCE\s*%$/i
    });
    const rRows = {};
    Object.keys(rRowsRaw).forEach(k => { rRows[k] = rRowsRaw[k].slice(-6); });
    out.ratios = { headers: rHead, rows: rRows };

    out.key = parseKeyMetrics(html);
    const pc = parseProsCons(html);
    out.pros = pc.pros; out.cons = pc.cons;
    const ab = /<div class="about[^"]*">([\s\S]*?)<\/div>/i.exec(html);
    if (ab) out.about = strip(ab[1]).slice(0, 1200);
  }

  // Screener page unavailable or its statements empty -> fill from Yahoo Finance
  const qEmpty = !out.quarters || !out.quarters.headers || !out.quarters.headers.length;
  const aEmpty = !out.annual || !out.annual.headers || !out.annual.headers.length;
  const bEmpty = !out.balance || !out.balance.headers || !out.balance.headers.length;
  if (qEmpty || aEmpty || bEmpty) {
    const yf = await yahooFundamentals(symbol, ex).catch(() => null);
    if (yf) {
      if (qEmpty && yf.quarters) out.quarters = yf.quarters;
      if (aEmpty && yf.annual) out.annual = yf.annual;
      if (bEmpty && yf.balance) out.balance = yf.balance;
      out.fallback = true;
      out.source = scr ? 'Screener.in + Yahoo Finance' : 'Yahoo Finance (statements, price, dividend)';
    }
  }

  return out;
}

function memPrune() {
  while (mem.size > 120) {
    const first = mem.keys().next();
    if (first.done) break;
    mem.delete(first.value);
  }
}

async function get(symbol, name, ex, sector) {
  const key = String(symbol || '').toUpperCase() + ':' + (ex || 'NSE');
  const now = Date.now();
  const hit = mem.get(key);
  if (hit && now - hit.t < TTL) return hit.v;
  const file = path.join(CACHE_DIR, 'fund-' + key.replace(/[^A-Za-z0-9.-]/g, '_') + '.json');
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.t && now - j.t < TTL && j.v) { mem.set(key, { t: j.t, v: j.v }); memPrune(); return j.v; }
  } catch (e) { /* fresh */ }
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const v = await compute(symbol, name, ex, sector);
    mem.set(key, { t: Date.now(), v });
    memPrune();
    ensureDir();
    try { fs.writeFileSync(file, JSON.stringify({ t: Date.now(), v })); } catch (e) { /* ignore */ }
    return v;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

/* Remove old disk cache files (older than 45 days) - so the disk never fills. */
try {
  ensureDir();
  const now = Date.now();
  for (const f of fs.readdirSync(CACHE_DIR)) {
    if (!/^fund-.*\.json$/.test(f)) continue;
    const p = path.join(CACHE_DIR, f);
    try {
      const st = fs.statSync(p);
      if (now - st.mtimeMs > 45 * 24 * 3600 * 1000) fs.unlinkSync(p);
    } catch (e) { /* ignore */ }
  }
} catch (e) { /* ignore */ }

module.exports = { get, yahooData, resolveScreener, buildDividendSummary, yahooFundamentals };
