'use strict';

// Real official-source market data: NSE equity list + NSE/BSE daily bhavcopy + Google News RSS.
const AdmZip = require('adm-zip');
const fetchImpl = globalThis.fetch || require('node-fetch');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const cache = new Map();

async function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  try { const v = await producer(); cache.set(key, { t: Date.now(), v }); return v; }
  catch (e) { if (hit) return hit.v; throw e; }
}

async function getText(url, timeout = 20000, extraHeaders = {}) {
  const opts = { headers: { 'User-Agent': UA, 'Accept': '*/*', 'Accept-Language': 'en-IN,en;q=0.9', ...extraHeaders } };
  let controller = null;
  if (typeof AbortController !== 'undefined') { controller = new AbortController(); opts.signal = controller.signal; }
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetchImpl(url, opts);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally { if (timer) clearTimeout(timer); }
}

async function getBuffer(url, timeout = 20000, extraHeaders = {}) {
  const opts = { headers: { 'User-Agent': UA, 'Accept': '*/*', ...extraHeaders } };
  let controller = null;
  if (typeof AbortController !== 'undefined') { controller = new AbortController(); opts.signal = controller.signal; }
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetchImpl(url, opts);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return Buffer.from(await res.arrayBuffer());
  } finally { if (timer) clearTimeout(timer); }
}

function csvRows(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    const out = []; let cur = ''; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; }
      else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(x => x.trim());
  }).filter(r => r.length > 1);
}

function num(v) { const n = Number(String(v || '').replace(/,/g, '')); return isFinite(n) ? n : 0; }

function recentDates(count) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < count && out.length < count; i++) {
    const x = new Date(d.getTime() - i * 86400000);
    if (x.getDay() === 0 || x.getDay() === 6) continue;
    const dd = String(x.getDate()).padStart(2, '0');
    const mm = String(x.getMonth() + 1).padStart(2, '0');
    const yy = String(x.getFullYear()).slice(-2);
    const mon = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][x.getMonth()];
    out.push({ nse: dd + mm + x.getFullYear(), bse: dd + mon + yy, bseFull: x.getFullYear() + mm + dd, iso: x.toISOString().slice(0, 10) });
  }
  return out;
}

/* ---------------- NSE full equity list ---------------- */
async function nseSymbols() {
  const urls = [
    ['https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv', { 'Referer': 'https://www.nseindia.com/' }],
    ['https://nseindia.com/docs/assets/EquityList.csv', {}]
  ];
  for (const [url, headers] of urls) {
    try {
      const rows = csvRows(await getText(url, 20000, headers));
      if (rows.length < 100) continue;
      const out = rows.slice(1).map(r => ({
        symbol: String(r[0] || '').trim().toUpperCase(),
        name: String(r[1] || '').trim()
      })).filter(x => /^[A-Z0-9&_-]+$/.test(x.symbol) && x.name);
      if (out.length > 100) return out;
    } catch (e) { /* try next */ }
  }
  return [];
}

/* ---------------- NSE bhavcopy (all stocks, one call) ---------------- */
async function nseBhavcopy() {
  for (const d of recentDates(10)) {
    try {
      const url = 'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_' + d.nse + '.csv';
      const rows = csvRows(await getText(url, 20000, { 'Referer': 'https://www.nseindia.com/' }));
      if (rows.length < 100) continue;
      const hdr = rows[0].map(x => x.replace(/\s+/g, '').toUpperCase());
      const ix = key => hdr.findIndex(h => h.includes(key));
      const s = ix('SYMBOL'), o = ix('OPEN_PRICE'), h = ix('HIGH_PRICE'), l = ix('LOW_PRICE'),
        last = ix('LAST_PRICE'), closeIx = ix('CLOSE_PRICE'), pc = ix('PREV_CLOSE'),
        vol = ix('TTL_TRD_QNTY'), turn = ix('TURNOVER_LACS');
      if (s < 0) continue;
      const stocks = rows.slice(1).map(r => {
        const close = num(r[closeIx]) || num(r[last]);
        const prev = num(r[pc]);
        return {
          symbol: r[s], name: r[s], open: num(r[o]), high: num(r[h]), low: num(r[l]),
          close, prev, pct: prev ? (close - prev) / prev * 100 : 0,
          volume: num(r[vol]), turnover: num(r[turn]), exchange: 'NSE'
        };
      }).filter(x => x.symbol && x.close > 0);
      if (stocks.length > 100) return { date: d.iso, stocks, exchange: 'NSE' };
    } catch (e) { /* older date or blocked */ }
  }
  return null;
}

/* ---------------- BSE bhavcopy (all stocks) ---------------- */
const BSE_SERIES = { A: 1, B: 1, X: 1, XT: 1, T: 1, M: 1, MT: 1, Z: 1, ZP: 1, G: 1, R: 1, E: 1 };

function bseParseNewCsv(text) {
  const rows = csvRows(text);
  if (rows.length < 100) return null;
  const hdr = rows[0].map(x => x.replace(/\s+/g, '').toUpperCase());
  const ix = key => hdr.findIndex(h => h === key || h.includes(key));
  const tk = ix('TCKRSYMB'), nm = ix('FININSTRMNM'), srs = ix('SCTYSRS'),
    o = ix('OPNPRIC'), h = ix('HGHPRIC'),
    l = ix('LWPRIC'), cl = ix('CLSPRIC'), pc = ix('PRVSCLSGPRIC'),
    vol = ix('TTLTRADGVOL'), turn = ix('TTLTRFVAL'), id = ix('FININSTRMID');
  if (tk < 0 || cl < 0) return null;
  const stocks = rows.slice(1).map(r => {
    const series = String(r[srs] || '').trim().toUpperCase();
    if (!BSE_SERIES[series]) return null;
    const close = num(r[cl]), prev = num(r[pc]);
    return {
      symbol: String(r[tk] || '').trim().toUpperCase(),
      code: String(r[id] || '').trim(),
      name: String(r[nm] || '').trim(),
      open: num(r[o]), high: num(r[h]), low: num(r[l]), close, prev,
      pct: prev ? (close - prev) / prev * 100 : 0,
      volume: num(r[vol]), turnover: num(r[turn]), exchange: 'BSE'
    };
  }).filter(x => x && x.symbol && x.close > 0);
  return stocks.length > 100 ? stocks : null;
}

async function bseBhavcopy() {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const headers = { 'User-Agent': ua, 'Referer': 'https://www.bseindia.com/', 'Accept': '*/*' };
  for (const d of recentDates(10)) {
    // 1) New BSE format (CSV, all series)
    try {
      const url = 'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_' + d.bseFull + '_F_0000.CSV';
      const stocks = bseParseNewCsv(await getText(url, 25000, headers));
      if (stocks) return { date: d.iso, stocks, exchange: 'BSE' };
    } catch (e) { /* next */ }
    // 2) Old ZIP format
    try {
      const url = 'https://www.bseindia.com/download/BhavCopy/Equity/EQ' + d.bse + '_CSV.ZIP';
      const buf = await getBuffer(url, 20000, headers);
      const zip = new AdmZip(buf);
      const entry = zip.getEntries().find(e => /\.CSV$/i.test(e.entryName));
      if (!entry) continue;
      const rows = csvRows(entry.getData().toString('utf8'));
      if (rows.length < 100) continue;
      const hdr = rows[0].map(x => x.replace(/\s+/g, '').toUpperCase());
      const ix = key => hdr.findIndex(h => h.includes(key));
      const code = ix('SC_CODE'), name = ix('SC_NAME'), o = ix('OPEN'), h = ix('HIGH'), l = ix('LOW'), cl = ix('CLOSE'), pc = ix('PREVCLOSE'), vol = ix('NO_OF_SHRS'), turn = ix('NET_TURNOV');
      if (code < 0) continue;
      const stocks = rows.slice(1).map(r => {
        const close = num(r[cl]), prev = num(r[pc]);
        return {
          symbol: String(r[code] || '').trim(), name: String(r[name] || '').trim(),
          open: num(r[o]), high: num(r[h]), low: num(r[l]), close, prev,
          pct: prev ? (close - prev) / prev * 100 : 0,
          volume: num(r[vol]), turnover: num(r[turn]), exchange: 'BSE'
        };
      }).filter(x => x.symbol && x.close > 0);
      if (stocks.length > 100) return { date: d.iso, stocks, exchange: 'BSE' };
    } catch (e) { /* try older date */ }
  }
  return null;
}

/* ---------------- News with GOOD/BAD/DANGER tags ---------------- */
const GOOD = ['profit','beats','beat','growth','gain','surge','rally','jump','rise','record high','upgrade','buy rating','strong','boost','wins','order','contract','dividend','bonus','buyback','recovery','outperform','approval'];
const BAD = ['loss','falls','fall','decline','drops','drop','miss','weak','slump','cut','downgrade','sell rating','underperform','warning','concern','slowdown','delay','margin pressure','halt'];
const DANGER = ['fraud','scam','raid','arrest','investigation','probe','sebi','penalty','fine','default','bankrupt','insolvency','nclt','cbi','money laundering','criminal','misconduct','resigns','suspended','lawsuit','plunge','shares crash','fake'];
function tagOf(title) {
  const s = String(title || '').toLowerCase();
  const hit = a => a.filter(k => s.includes(k));
  const d = hit(DANGER), b = hit(BAD), g = hit(GOOD);
  if (d.length) return { tag: 'DANGER', kw: d.slice(0, 4) };
  if (b.length && b.length >= g.length) return { tag: 'BAD', kw: b.slice(0, 4) };
  if (g.length) return { tag: 'GOOD', kw: g.slice(0, 4) };
  return { tag: 'NEUTRAL', kw: [] };
}
function pick(block, tag) {
  const m = block.match(new RegExp('<' + tag + '(?:[^>]*)>([\\s\\S]*?)<\\/' + tag + '>'));
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '') : '';
}
function clean(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}
function parseRss(xml, limit) {
  const out = []; const re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const block = m[1], title = clean(pick(block, 'title')), t = tagOf(title);
    out.push({ title, link: clean(pick(block, 'link')), pubDate: clean(pick(block, 'pubDate')), source: clean(pick(block, 'source')) || 'Google News', tag: t.tag, kw: t.kw });
  }
  return out;
}

/* Bing News RSS gives links that point at the publisher, so the in-app
   reader can open the full article (Google News links cannot be read). */
function bingParse(xml, limit) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const block = m[1];
    const title = clean(pick(block, 'title'));
    let link = clean(pick(block, 'link'));
    const mu = link.match(/[?&]url=([^&]+)/);
    if (mu) { try { link = decodeURIComponent(mu[1]); } catch (e) { /* keep */ } }
    const pubDate = clean(pick(block, 'pubDate'));
    let source = '';
    try { source = new URL(link).hostname.replace(/^www\./, ''); } catch (e) { /* none */ }
    const t = tagOf(title);
    out.push({ title, link, pubDate, source: source || 'Bing News', tag: t.tag, kw: t.kw });
  }
  return out;
}

async function bingQuery(query, limit = 15, lang = 'en') {
  const sl = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const url = 'https://www.bing.com/news/search?q=' + encodeURIComponent(query) + '&format=RSS&setlang=' + sl;
  return bingParse(await getText(url, 15000), limit);
}

async function newsQuery(query, limit = 15, lang = 'en') {
  const hl = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const ceid = lang === 'hi' ? 'IN:hi' : 'IN:en';
  const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) + '&hl=' + hl + '&gl=IN&ceid=' + ceid;
  // Google News RSS is fresher - try it first, Bing only as fallback.
  try {
    const list = parseRss(await getText(url, 15000), limit);
    if (list.length) return list;
  } catch (e) { /* try fallback sources */ }

  try {
    const list = await bingQuery(query, limit, lang);
    if (list.length) return list;
  } catch (e) { /* try next */ }

  try {
    const j = JSON.parse(await getText('https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(url), 15000));
    return (j.items || []).slice(0, limit).map(it => {
      const raw = String(it.title || ''), parts = raw.split(' - ');
      const source = parts.length > 1 ? parts.pop() : 'Google News';
      const title = parts.join(' - '), t = tagOf(title);
      return { title, link: it.link || '', pubDate: it.pubDate || '', source, tag: t.tag, kw: t.kw };
    });
  } catch (e) { /* try generic feeds */ }

  const feeds = ['https://www.moneycontrol.com/rss/latestnews.xml', 'https://www.economictimes.indiatimes.com/rss/topstories.cms'];
  for (const feed of feeds) {
    try {
      const list = parseRss(await getText(feed, 12000), limit);
      if (list.length) return list;
    } catch (e) { /* next feed */ }
  }
  return [];
}

/* ---------------- Public API ---------------- */
async function universe() {
  return cached('universe', 24 * 3600 * 1000, async () => {
    const map = new Map();
    const alias = {};
    const norm = s => String(s || '').toLowerCase()
      .replace(/\b(ltd|limited|india|co|company|corp|corporation|inc|plc|the|and)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
    const [nseList, nseB, bse] = await Promise.all([
      nseSymbols().catch(() => []),
      nseBhavcopy().catch(() => null),
      bseBhavcopy().catch(() => null)
    ]);
    const nse = nseList.length
      ? nseList
      : (nseB ? nseB.stocks.map(s => ({ symbol: s.symbol, name: s.name })) : []);
    nse.forEach(s => map.set(s.symbol, { symbol: s.symbol, name: s.name, nse: true, bse: false }));
    const nameToSym = new Map();
    [...map.values()].forEach(x => { const k = norm(x.name); if (k.length > 4 && !nameToSym.has(k)) nameToSym.set(k, x.symbol); });
    if (bse) bse.stocks.forEach(s => {
      const hit = map.get(s.symbol);
      if (hit) { hit.bse = true; if (!hit.name || hit.name === hit.symbol) hit.name = s.name; return; }
      // The BSE ticker may differ (INFOSYS vs NSE INFY) - match by name
      const byName = nameToSym.get(norm(s.name));
      if (byName && map.get(byName)) {
        map.get(byName).bse = true;
        alias[s.symbol] = byName;
        return;
      }
      map.set(s.symbol, { symbol: s.symbol, name: s.name, nse: false, bse: true });
    });
    const stocks = [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
    return {
      total: stocks.length,
      nseCount: nse.length,
      bseCount: bse ? bse.stocks.length : 0,
      bseDate: bse ? bse.date : null,
      stocks,
      alias,
      source: 'Official NSE bhavcopy' + (nseList.length ? ' + NSE equity list' : '') + (bse ? ' + official BSE bhavcopy' : ' (BSE feed blocked from this network)')
    };
  });
}

/* BSE ticker -> NSE symbol (Yahoo ke liye) */
async function resolveSymbol(sym) {
  const s = String(sym || '').toUpperCase().trim();
  if (!s) return s;
  try {
    const u = await universe();
    return Object.prototype.hasOwnProperty.call(u.alias || {}, s) ? u.alias[s] : s;
  } catch (e) { return s; }
}

/* Symbol ka company name (Yahoo search ke liye) */
async function nameOf(sym) {
  const s = String(sym || '').toUpperCase().trim();
  try {
    const u = await universe();
    const hit = u.stocks.find(x => x.symbol === s);
    return hit ? hit.name : '';
  } catch (e) { return ''; }
}

function summarize(data, limit = 30) {
  const all = data.stocks.slice();
  const gainers = all.slice().sort((a, b) => b.pct - a.pct).slice(0, limit);
  const losers = all.slice().sort((a, b) => a.pct - b.pct).slice(0, limit);
  const active = all.slice().sort((a, b) => b.turnover - a.turnover).slice(0, limit);
  let up = 0, down = 0, flat = 0;
  all.forEach(s => s.pct > 0 ? up++ : s.pct < 0 ? down++ : flat++);
  return { exchange: data.exchange, date: data.date, count: all.length, up, down, flat, gainers, losers, active, all };
}

async function marketReport() {
  return cached('market-report', 10 * 60 * 1000, async () => {
    const [n, b] = await Promise.all([nseBhavcopy().catch(() => null), bseBhavcopy().catch(() => null)]);
    return {
      nse: n ? summarize(n) : null,
      bse: b ? summarize(b) : null,
      time: Date.now(),
      source: 'Official NSE / BSE daily bhavcopy'
    };
  });
}

async function predict() {
  return cached('predict', 10 * 60 * 1000, async () => {
    const report = await marketReport();
    const pool = [];
    if (report.nse) pool.push(...report.nse.all);
    if (report.bse) pool.push(...report.bse.all);
    if (!pool.length) return { bullish: [], bearish: [], news: [], count: 0, time: Date.now() };

    const byTurn = pool.slice().sort((a, b) => b.turnover - a.turnover).map(s => s.symbol);
    const turnRank = new Map(byTurn.map((s, i) => [s, i]));
    const scored = pool.map(s => {
      const tr = turnRank.get(s.symbol) || 0;
      const liquidity = Math.max(0, 30 - tr / Math.max(1, pool.length) * 30);
      const score = Math.max(-100, Math.min(100, s.pct * 8 + liquidity));
      return { ...s, score, direction: score > 12 ? 'BULLISH' : score < -12 ? 'BEARISH' : 'NEUTRAL' };
    }).sort((a, b) => b.score - a.score);
    const bullish = scored.filter(s => s.score > 12).slice(0, 30);
    const bearish = scored.filter(s => s.score < -12).slice(-30).reverse();

    const names = [...bullish.slice(0, 8), ...bearish.slice(0, 8)].map(s => (s.name || s.symbol).split(' ')[0]);
    let news = [];
    try {
      news = await newsQuery(names.slice(0, 8).join(' OR ') + ' stock news India', 20);
      news.forEach(n => {
        const t = n.title.toLowerCase();
        n.match = names.find(x => x && t.includes(x.toLowerCase())) || '';
      });
    } catch (e) { /* news optional */ }

    return {
      count: pool.length,
      bullish, bearish, news,
      time: Date.now(),
      note: 'Ranking from official bhavcopy price move + liquidity, news tags from Google News. Not financial advice.'
    };
  });
}

async function ipoNews() {
  return cached('ipo-news-full', 10 * 60 * 1000, async () => {
    const queries = [
      'India IPO news today listing NSE BSE',
      'upcoming IPO India this week open close',
      'IPO allotment listing today India SME'
    ];
    const all = [];
    for (const q of queries) { try { all.push(...await newsQuery(q, 15)); } catch (e) { /* skip */ } }
    const seen = new Set();
    return all.filter(n => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 35);
  });
}

async function newsScan() {
  return cached('news-scan', 10 * 60 * 1000, async () => {
    const queries = [
      'share market news today India stocks',
      'company results profit beats India stock today',
      'stock falls loss downgrade India today',
      'SEBI probe fraud penalty stock India today'
    ];
    const all = [];
    for (const q of queries) { try { all.push(...await newsQuery(q, 15)); } catch (e) { /* skip */ } }
    const seen = new Set();
    return all.filter(n => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 40);
  });
}

async function newsLive() {
  return cached('news-live', 10 * 1000, async () => {
    const queries = [
      'share market news today India stocks results profit loss',
      'NSE BSE stock news today good bad',
      'SEBI fraud penalty probe stock India today',
      'IPO listing allotment news India today',
      'stock price surge falls news India today',
      'global markets news today world stocks',
      'bitcoin crypto news today',
      'why stock market falling today reason',
      'India Pakistan tension war news today',
      'world breaking news war attack today',
      'ethereum solana crypto crash news today'
    ];
    const batches = await Promise.all(queries.map(q => newsQuery(q, 15).catch(() => [])));
    const all = [].concat(...batches);

    // Show headlines instantly first - do not wait for the full universe.
    let symbols = [];
    const uHit = cache.get('universe');
    if (uHit && Date.now() - uHit.t < 24 * 3600 * 1000) symbols = uHit.v.stocks;
    if (!symbols.length) symbols = require('./stocks').map(s => ({ symbol: s.symbol, name: s.name }));
    // Remove the legal suffix and trailing generic words to keep the company's "spoken
    // a spoken short name ("Reliance Industries Ltd" -> "reliance").
    const nrm = s => String(s || '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ').replace(/\s+/g, ' ').trim();
    const stripLegal = s => nrm(s).replace(/\b(ltd|limited|private|pvt|inc|incorporated|corp|corporation|company|co|plc)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const TRAIL = /\s+(industries|industry|enterprises|enterprise|solutions|solution|services|service|systems|system|technologies|technology|holdings|holding|group|international)$/;
    // Some common English words / group names should not match a company
    // on their own ("Supreme Court" -> not Supreme Industries).
    const COMMON = new Set(('key oil supreme energy power global investment investments finance capital india indian national general united ' +
      'first new star sun tata reliance bajaj adani shree shri sri jain jay om dynamic modern prime super mega mini micro ' +
      'alpha beta delta sigma universal future').split(/\s+/));
    const index = symbols.map(s => {
      const full = stripLegal(s.name);
      let alias = full;
      for (let i = 0; i < 3 && TRAIL.test(alias); i++) alias = alias.replace(TRAIL, '').trim();
      return { sym: s.symbol, name: s.name, up: String(s.symbol || '').toUpperCase(), full, alias };
    });
    // Common English/finance words in headlines look like tickers
    // (PREMIUM, TRUST, OIL...). Do not treat them as a stock match - otherwise news
    // picks get wrong "stocks" and their analysis fails.
    const STOP = new Set(('PREMIUM TRUST SMALLCAP SMALL MIDCAP LARGECAP ASIAN ASIA EUROPE WORLD GLOBAL SUPREME ENERGY OIL GAS POWER ' +
      'INDIA INDIAN STOCK STOCKS SHARE SHARES MARKET MARKETS NSE BSE SENSEX NIFTY IPO SME LISTING GREY BONUS SPLIT ' +
      'DIVIDEND RESULT RESULTS PROFIT PROFITS LOSS LOSSES REVENUE REVENUES ORDER ORDERS DEAL DEALS BUY SELL HOLD TARGET ' +
      'PRICE PRICES BANK BANKS AUTO METAL STEEL CEMENT PHARMA REALTY FMCG TELECOM FINANCE CAPITAL FUND FUNDS MONEY ' +
      'CRUDE GOLD SILVER RUPEE DOLLAR ELECTION ELECTIONS MIDTERM COURT SEBI RBI FED NEWS TODAY LIVE UPDATE UPDATES ' +
      'HIGHLIGHTS WEEK MONTH YEAR SALE SALES GROWTH DEBT CASH LOAN LOANS RATE RATES TAX GST TRADE TRADING INVEST ' +
      'INVESTOR INVESTORS BOND BONDS YIELD YIELDS CALL PUT OPTION OPTIONS FUTURES INDEX INDICES BOARD MEETING ANNUAL ' +
      'QUARTER QUARTERLY REPORT REPORTS DATA RALLY FALL FALLS RISE RISES GAIN GAINS SURGE SURGES SLIDE SLIDES CRASH ' +
      'HIGH LOW OPEN CLOSE CLOSES ENDS STARTS TODAY TOP BEST WORST BIG SMALL LARGE NEW OLD FIRST LAST').split(/\s+/));

    const enriched = all.map(n => {
      const raw = String(n.title || '');
      // A source suffix like " - Publisher" at the end of a Google News title
      // is normal ("... - Jagran Josh"). Remove it before matching, otherwise
      // some other company matches on the publisher's name.
      const title = raw.replace(/\s[-–—|]\s[^-–—|]{1,48}$/, '').trim() || raw;
      const normTitle = ' ' + nrm(title) + ' ';
      // Uppercase ticker in headline (TCS, INFY, BEL) is a strong signal —
      // only when it is really in CAPS in the original headline.
      const capsTitle = ' ' + title.replace(/[^A-Za-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
      const matched = [];
      for (const x of index) {
        const up = x.up;
        if (!up || up.length < 3) continue;
        // Common word ticker ya company ka naam hi sirf ticker ho (PREMIUM,
        // GLOBAL) - do not match on the headline's ordinary words.
        if (STOP.has(up)) continue;
        let hit = false;
        // 1) The full company name appears in the headline as a phrase.
        if (x.full.length >= 4 && normTitle.includes(' ' + x.full + ' ')) hit = true;
        // 2) The short spoken name ("Reliance", "Infosys") - only when it
        //    is distinctive, not a common English word.
        if (!hit && x.alias.length >= 4 && x.alias !== x.full && !COMMON.has(x.alias) && normTitle.includes(' ' + x.alias + ' ')) hit = true;
        if (!hit && x.alias.length >= 4 && x.alias === x.full && !COMMON.has(x.alias) && normTitle.includes(' ' + x.alias + ' ')) hit = true;
        // 3) An ALL-CAPS ticker directly in the headline (TCS, HAL, INFY).
        if (!hit && capsTitle.includes(' ' + up + ' ')) hit = true;
        if (hit) {
          matched.push({ sym: x.sym, name: x.name });
          if (matched.length >= 5) break;
        }
      }
      return { ...n, symbols: matched.map(m => m.sym), matched };
    });

    const seen = new Set();
    return enriched.filter(n => {
      // dedupe on the cleaned title (source suffix " - Publisher" is not part of the headline)
      const raw = String(n.title || '');
      const k = (raw.replace(/\s[-–—|]\s[^-–—|]{1,48}$/, '').trim() || raw).toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).sort((a, b) => (Date.parse(b.pubDate || '') || 0) - (Date.parse(a.pubDate || '') || 0) || String(a.title || '').localeCompare(String(b.title || ''))).slice(0, 50);
  });
}

async function exchangeNews() {
  return cached('exchange-news', 2 * 60 * 1000, async () => {
    const [nseRaw, bseRaw] = await Promise.all([
      Promise.all([
        newsQuery('NSE National Stock Exchange India news today', 15),
        newsQuery('Nifty 50 NSE market news today', 15)
      ]).then(a => [].concat(...a)).catch(() => []),
      Promise.all([
        newsQuery('BSE Bombay Stock Exchange news today', 15),
        newsQuery('Sensex BSE market news today', 15)
      ]).then(a => [].concat(...a)).catch(() => [])
    ]);
    const dedupe = arr => {
      const seen = new Set();
      return arr.filter(n => {
        const raw = String(n.title || '');
        const k = (raw.replace(/\s[-–—|]\s[^-–—|]{1,48}$/, '').trim() || raw).toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k); return true;
      }).sort((a, b) => (Date.parse(b.pubDate || '') || 0) - (Date.parse(a.pubDate || '') || 0) || String(a.title || '').localeCompare(String(b.title || ''))).slice(0, 20);
    };
    return { nse: dedupe(nseRaw), bse: dedupe(bseRaw), time: Date.now() };
  });
}

/* FIR / police / SEBI action news - English first, then Hindi.
   Only from the real Google News RSS, no invented text. */
async function firNews() {
  return cached('fir-news', 1 * 60 * 1000, async () => {
    const enQueries = [
      'FIR registered company India stock',
      'SEBI order company India',
      'police case stock market fraud India',
      'ED raid company India shares'
    ];
    const hiQueries = [
      'सेबी धोखाधड़ी कंपनी जांच',
      'पुलिस एफआईआर कंपनी शेयर',
      'शेयर बाजार घोटाला जांच',
      'मनी लॉन्ड्रिंग सीबीआई छापेमारी'
    ];
    const run = (qs, lang) => Promise.all(qs.map(q => newsQuery(q, 8, lang).catch(() => []))).then(a => [].concat(...a));
    const [enRaw, hiRaw] = await Promise.all([run(enQueries, 'en'), run(hiQueries, 'hi')]);
    const clean = arr => {
      const seen = new Set();
      return arr.filter(n => {
        const k = String(n.title || '').toLowerCase();
        if (!k || seen.has(k)) return false;
        // MSN redirect pages can't be read inside the app - skip those.
        // (Google News links are still kept: the in-app reader opens them.)
        if (/msn\.com/i.test(n.link || '')) return false;
        seen.add(k); return true;
      }).sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0));
    };
    const isDev = s => /[\u0900-\u097F]/.test(String(s || ''));
    const FIRKEY = /\bfir\b|first information|police|sebi|enforcement directorate|\bed\b|raid|probe|charge ?sheet|arrest|fraud|scam|cbi|nclt|insolven|penalt|notice|summon|मामला|एफआईआर|प्राथमिकी|पुलिस|सेबी|छापेमारी|जांच|धोखाधड़ी|आरोप|गिरफ्तार/i;
    const enClean = clean(enRaw);
    const enHits = enClean.filter(n => FIRKEY.test(n.title));
    const hiClean = clean(hiRaw);
    const hiHits = hiClean.filter(n => isDev(n.title) && FIRKEY.test(n.title));
    return {
      en: (enHits.length >= 4 ? enHits : enClean).slice(0, 10).map(n => ({ ...n, lang: 'EN' })),
      hi: (hiHits.length >= 3 ? hiHits : (hiClean.filter(n => isDev(n.title)).length ? hiClean.filter(n => isDev(n.title)) : hiClean)).slice(0, 10).map(n => ({ ...n, lang: 'HI' })),
      time: Date.now()
    };
  });
}

module.exports = { universe, resolveSymbol, nameOf, marketReport, predict, ipoNews, newsScan, newsLive, exchangeNews, firNews, newsQuery, bingQuery, tagOf };
