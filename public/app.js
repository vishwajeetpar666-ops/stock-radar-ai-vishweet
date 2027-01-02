'use strict';

const S = {
  sym: '', tf: '1d', news: [], selectedNews: null, analysis: null,
  theme: 'light', minutes: 1, running: true, timer: null, fastTimer: null, marketAt: 0, stocks: [],
  charts: [], chartSeries: {}, newsFilter: 'ALL', newsDay: 'all', newsCache: {}, sectors: [], search: '', loadedIpo: false, exchange: null,
  fir: [], firSeen: new Set(), np: [], npTargets: {},
  secTf: 'd1', secPerf: null, secPerfTime: 0, secBaseMeta: '', secOpen: new Set(),
  spSym: '', spEx: 'NSE', spChart: null, spRO: null, spLockY: 0, spFrom: null, idxKey: '',
  spTf: '1d', spNav: null, optEx: 'NSE', optChain: null,
  indOn: new Set(['vw', 'ema20', 'ema50', 'rsi', 'desk', 'vol', '_v2']),
  cache: new Map(), vwSeries: null, vwMarkers: [], candleSeries: null, lastCandle: null, liveTimer: null,
  dtCharts: [], liveRecoverAt: 0, prefetching: new Set(), chartRetryAt: 0, fullPrev: null,
  stream: null, streamOk: false, streamErr: 0, liveKey: null, tickCount: 0, priceLine: null, live: null, lastTickAt: 0, polling: false, chartTf: '',
  lastPlan: null,
  ex: 'NSE', stale: false, staleTimer: null, awakeAt: 0, world: null,
  marketCal: null, marketCalAt: 0, marketCalBusy: false
};
const $ = id => document.getElementById(id);
let API_BASE = '';

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmt = (n, d = 2) => (n == null || !isFinite(n)) ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
const sg = (n, d = 2) => (n > 0 ? '+' : '') + fmt(n, d);
const cl = n => n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
const tm = d => { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }); };

const EMBED_SYMBOLS = ['RELIANCE','TCS','HDFCBANK','ICICIBANK','INFOSYS','HINDUNILVR','ITC','SBIN','BHARTIARTL','KOTAKBANK','BAJFINANCE','LICI','ASIANPAINT','MARUTI','TITAN','SUNPHARMA','ULTRACEMCO','WIPRO','NESTLEIND','ONGC','POWERGRID','NTPC','TATAMOTORS','TATASTEEL','JSWSTEEL','HINDALCO','ADANIPORTS','ADANIENT','M&M','BAJAJFINSV','DRREDDY','CIPLA','DIVISLAB','TECHM','HCLTECH','LT','GRASIM','INDUSINDBK','AXISBANK','BANKBARODA','PNB','CANBK','IDFCFIRSTB','FEDERALBNK','BANDHANBNK','RBLBANK','TATACONSUM','BRITANNIA','DABUR','GODREJCP','MARICO','COLPAL','LUPIN','AUROPHARMA','BIOCON','APOLLOHOSP','MAXHEALTH','ZYDUSLIFE','VEDL','JINDALSTEL','SAIL','NMDC','COALINDIA','BPCL','IOC','HPCL','GAIL','IGL','PETRONET','TRENT','DMART','NYKAA','SBILIFE','HDFCLIFE','ICICIGI','ICICIPRULI','SHREECEM','ACC','AMBUJACEM','UPL','PIIND','BERGEPAINT','HAVELLS','VOLTAS','BLUESTARCO','BHEL','HAL','BEL','DLF','INDIGO','IRCTC','PFC','RECLTD','ABB','SIEMENS','JUBLFOOD','PVRINOX','LAURUSLABS'];

const TAPE_STOCKS = ['RELIANCE','TCS','HDFCBANK','ICICIBANK','INFY','SBIN','ITC','BHARTIARTL'];

function classifyClient(title) {
  const s = String(title || '').toLowerCase();
  const hit = a => a.some(k => s.includes(k));
  if (hit(['fraud','scam','raid','arrest','sebi','probe','penalty','default','insolvency','nclt','cbi','criminal','resigns','suspended','crash','plunge','fake'])) return 'DANGER';
  if (hit(['loss','falls','fall','decline','drops','drop','miss','weak','slump','downgrade','warning','slowdown','delay','cut'])) return 'BAD';
  if (hit(['profit','beats','beat','growth','gain','surge','rally','jump','rise','record','upgrade','strong','boost','wins','order','dividend','bonus','buyback','approval'])) return 'GOOD';
  return 'NEUTRAL';
}
async function fetchNewsDirect() {
  const queries = [
    ['share market news India today', ''],
    ['sensex nifty stock market today news', ''],
    ['stocks profit loss results news India', ''],
    ['SEBI fraud penalty stock India news', ''],
    ['IPO listing allotment news India today', ''],
    ['NSE National Stock Exchange India news today', 'NSE'],
    ['BSE Bombay Stock Exchange news today', 'BSE']
  ];
  const items = [];
  for (const [q, ex] of queries) {
    try {
      const rss = 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=en-IN&gl=IN&ceid=IN:en';
      const u = 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(rss);
      const j = await fetch(u).then(x => x.json());
      (j.items || []).slice(0, 12).forEach(it => {
        const raw = String(it.title || '');
        const parts = raw.split(' - ');
        const src = parts.length > 1 ? parts.pop() : 'Google News';
        const title = parts.join(' - ');
        const low = (' ' + title.toLowerCase() + ' ');
        const syms = EMBED_SYMBOLS.filter(s => s.length > 3 && low.includes(' ' + s.toLowerCase() + ' ')).slice(0, 4);
        items.push({ title, source: src, link: it.link, pubDate: it.pubDate, tag: classifyClient(title), symbols: syms, keywords: [], exchange: ex });
      });
    } catch (e) { /* next query */ }
  }
  const seen = new Set();
  return items.filter(n => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate)).slice(0, 50);
}
function newsSignalFor(sym) {
  const list = S.news.filter(n => (n.symbols || []).includes(sym));
  let g = 0, b = 0, d = 0;
  list.forEach(n => n.tag === 'GOOD' ? g++ : n.tag === 'BAD' ? b++ : n.tag === 'DANGER' ? d++ : 0);
  const score = Math.max(-100, Math.min(100, (g - b) * 15 - d * 30));
  return { good: g, bad: b, danger: d, score,
    label: d ? 'DANGER — avoid fresh buying' : score > 15 ? 'Bullish — upside likely' : score < -15 ? 'Bearish — downside risk' : 'Neutral / wait & watch' };
}

/* Instant-open helpers: the service worker may answer from last saved data while
   the free cloud server wakes. Show a small note, then refresh everything by itself. */
let _instantEl = null, _wakeBusy = false;
function instantBanner(on) {
  if (!on) {
    if (_instantEl) { try { _instantEl.remove(); } catch (e) {} _instantEl = null; }
    return;
  }
  if (_instantEl) return;
  _instantEl = document.createElement('div');
  _instantEl.id = 'instantBanner';
  _instantEl.className = 'instant-banner';
  _instantEl.innerHTML = '<b>⚡ Opened instantly</b> from saved data on this device. The live server is connecting — numbers will refresh by themselves.';
  document.body.appendChild(_instantEl);
}
function probeWhenStale() {
  if (S.staleTimer) return;
  S.staleTimer = setInterval(async () => {
    if (!S.stale) { clearInterval(S.staleTimer); S.staleTimer = null; return; }
    try {
      const r = await fetch('/api/health?probe=' + Date.now(), { cache: 'no-store', signal: (AbortSignal && AbortSignal.timeout) ? AbortSignal.timeout(2500) : undefined });
      const j = await r.json();
      if (r.ok && j && j.ok) srMarkLive();
    } catch (e) { /* still waking */ }
  }, 3000);
}
function onServerAwake() {
  if (_wakeBusy) return;
  _wakeBusy = true;
  setTimeout(() => {
    try {
      refreshAll();
      if (S.sym && S.tvFundSym) loadTvFund(true);
      const v = document.body.dataset.view;
      if (v === 'sectors') loadSectors();
      if (v === 'optchain') loadOptChain();
      if (v === 'chart' && S.sym) loadAnalysis(S.sym, S.tf, { force: true });
    } catch (e) { /* ignore */ }
    setTimeout(() => { _wakeBusy = false; }, 5000);
  }, 300);
}
function srMarkStale() {
  if (Date.now() - (S.awakeAt || 0) < 8000) return;   // fresh data just arrived; ignore late cached replies
  if (!S.stale) { S.stale = true; instantBanner(true); }
  probeWhenStale();
}
function srMarkLive() {
  const wasStale = S.stale;
  S.stale = false; S.awakeAt = Date.now();
  if (S.staleTimer) { clearInterval(S.staleTimer); S.staleTimer = null; }
  instantBanner(false);
  if (wasStale) onServerAwake();
}
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'SR_WAKE') { try { srMarkLive(); } catch (err) { /* ignore */ } }
  });
}

async function api(url, opts = {}) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* gone */ } }, opts.timeout || 15000) : null;
  try {
    const r = await fetch(API_BASE + url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
    if (r.headers && r.headers.get('X-SR-Stale') === '1') srMarkStale();
    else if (r.ok) srMarkLive();
    const j = await r.json().catch(() => ({ error: 'Bad server response' }));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function loadConfig() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 900);
    const res = await fetch('config.json', { signal: ctrl.signal });
    clearTimeout(t);
    API_BASE = (await res.json()).apiBase || '';
  } catch (e) { /* local: same-origin */ }
}
/* Keep the client analysis cache limited too, otherwise a tab left open for hours fills memory */
function cacheSet(key, v) {
  S.cache.set(key, v);
  while (S.cache.size > 40) {
    const first = S.cache.keys().next();
    if (first.done) break;
    S.cache.delete(first.value);
  }
}
async function loadReleases() {
  let r = {};
  try { r = await fetch('releases.json').then(x => x.json()); } catch (e) { /* fallback */ }
  const valid = u => typeof u === 'string' && /^https?:\/\//i.test(u) && u.indexOf('REPLACE_') === -1;
  const links = {
    dlWin64: r.win64, dlWin32: r.win32, dlApk: r.apk,
    setDlWin64: r.win64, setDlWin32: r.win32, setDlApk: r.apk
  };
  Object.keys(links).forEach(id => {
    const el = $(id); if (!el) return;
    if (valid(links[id])) {
      el.href = links[id];
      el.removeAttribute('aria-disabled');
      el.classList.remove('disabled');
      el.removeAttribute('title');
    } else {
      // build not published yet — do not give a broken download link
      el.removeAttribute('href');
      el.setAttribute('aria-disabled', 'true');
      el.classList.add('disabled');
      el.title = 'Build not published yet';
      el.addEventListener('click', e => e.preventDefault());
    }
  });
}

/* install app (PWA) - opens like an app on phone, tablet or PC from the home screen */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstall = e;
  ['pwaInstall', 'setInstall'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.classList.add('ready');
  });
});
async function triggerInstall() {
  if (deferredInstall) {
    try { deferredInstall.prompt(); await deferredInstall.userChoice; } catch (e) { /* ignore */ }
    deferredInstall = null;
    return;
  }
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) alert('iPhone / iPad: in Safari tap Share → "Add to Home Screen".');
  else if (/Android/i.test(ua)) alert('Android Chrome: tap the ⋮ menu → "Install app" or "Add to Home screen".');
  else alert('Computer: in Chrome / Edge use the install icon in the address bar or ⋮ menu → "Install Stock Radar" (32-bit or 64-bit, same app). On Mac: Safari Share → Add to Dock.');
}
function deviceInstallHint() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Safari → Share → Add to Home Screen';
  if (/Android/i.test(ua)) return 'Chrome → ⋮ → Install app / Add to Home screen';
  return 'Chrome / Edge → address bar install icon · any bit';
}
function wireInstall() {
  const hint = $('setInstallHint');
  if (hint) hint.textContent = deviceInstallHint();
  const installed = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  ['pwaInstall', 'setInstall'].forEach(id => {
    const b = $(id);
    if (!b) return;
    if (installed) {
      b.classList.add('installed');
      const t = b.querySelector('b');
      if (t) t.textContent = '✓ App installed';
      return;
    }
    b.addEventListener('click', triggerInstall);
  });
}

/* settings */
function applySettings() {
  document.body.dataset.theme = S.theme;
  document.querySelectorAll('#themeSeg button').forEach(b => b.classList.toggle('on', b.dataset.theme === S.theme));
  document.querySelectorAll('#timeSeg button').forEach(b => b.classList.toggle('on', Number(b.dataset.min) === S.minutes));
  document.querySelectorAll('#hlSeg button').forEach(b => b.classList.toggle('on', (b.dataset.run === '1') === S.running));
  document.querySelector('.hlbar').classList.toggle('paused', !S.running);
  localStorage.setItem('sr-settings', JSON.stringify({ theme: S.theme, minutes: S.minutes, running: S.running }));
}
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('sr-settings') || '{}');
    if (s.theme) S.theme = s.theme;
    if (s.minutes) S.minutes = s.minutes;
    if (typeof s.running === 'boolean') S.running = s.running;
  } catch (e) { /* defaults */ }
  try {
    const ind = JSON.parse(localStorage.getItem('sr-ind') || 'null');
    if (Array.isArray(ind)) {
      S.indOn = new Set(ind);
      /* v250: existing users get the new volume overlay once; _v2 remembers they saw it */
      if (!S.indOn.has('_v2')) { S.indOn.add('vol'); S.indOn.add('_v2'); }
    }
  } catch (e) { /* defaults */ }
  applySettings();
  document.querySelectorAll('#indToggles button').forEach(b => b.classList.toggle('on', S.indOn.has(b.dataset.ind)));
}
function restartTimer() {
  if (S.timer) clearInterval(S.timer);
  if (S.fastTimer) clearInterval(S.fastTimer);
  S.timer = setInterval(refreshAll, S.minutes * 60 * 1000);
  // Refresh indices/tape every 5 seconds (NSE + Yahoo tick) - the live SSE
  // engine already updates per second; this only fills the index board.
  S.fastTimer = setInterval(() => {
    if (document.hidden) return;
    if (Date.now() - (S.marketAt || 0) < 4000) return;
    loadMarket(true);
  }, 5000);
}
function refreshAll() {
  loadNews(); loadMarket(); loadIpo();
  // Sector tree (450 KB, 4,300+ stocks) does not need to be sent every minute -
  // every minute while the sectors view is open, otherwise once every 5 minutes.
  if (document.body.dataset.view === 'sectors' || Date.now() - (S.sectorsAt || 0) > 5 * 60 * 1000) loadSectors();
  if (S.sym && document.body.dataset.view === 'chart') loadAnalysis(S.sym, S.tf, { force: true });
  refreshNews();
}

/* ------------------------------------------------------------------ */
/* LIVE ENGINE — SSE stream, 1 second tick, candle turant update        */
/* ------------------------------------------------------------------ */
const TF_META = {
  '1s': { kind: 'tick', secs: 1 }, '5s': { kind: 'tick', secs: 5 }, '10s': { kind: 'tick', secs: 10 },
  '15s': { kind: 'tick', secs: 15 }, '30s': { kind: 'tick', secs: 30 }, '45s': { kind: 'tick', secs: 45 },
  '1m': { kind: 'time', secs: 60 }, '2m': { kind: 'time', secs: 120 }, '3m': { kind: 'time', secs: 180 },
  '5m': { kind: 'time', secs: 300 }, '10m': { kind: 'time', secs: 600 }, '15m': { kind: 'time', secs: 900 },
  '30m': { kind: 'time', secs: 1800 }, '45m': { kind: 'time', secs: 2700 },
  '1h': { kind: 'time', secs: 3600 }, '2h': { kind: 'time', secs: 7200 }, '3h': { kind: 'time', secs: 10800 }, '4h': { kind: 'time', secs: 14400 },
  '1d': { kind: 'day' }, '1w': { kind: 'week' },
  '1mo': { kind: 'month', months: 1 }, '3mo': { kind: 'month', months: 3 }, '6mo': { kind: 'month', months: 6 }, '12mo': { kind: 'month', months: 12 },
  '10t': { kind: 'tickn', n: 10 }, '100t': { kind: 'tickn', n: 100 }
};
const TF_GROUPS = [
  ['SEC', ['1s', '5s', '10s', '15s', '30s', '45s']],
  ['MIN', ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m']],
  ['HOUR', ['1h', '2h', '3h', '4h']],
  ['DAY+', ['1d', '1w', '1mo', '3mo', '6mo', '12mo']],
  ['RANGE', ['10t', '100t']]
];
const TF_LABEL = { '1mo': '1M', '3mo': '3M', '6mo': '6M', '12mo': '12M', '10t': '10 ticks', '100t': '100 ticks' };
const tfLabel = tf => TF_LABEL[tf] || String(tf || '1d').toUpperCase();
function setTf(tf) {
  if (!TF_META[tf] || tf === S.tf) return;
  S.tf = tf; S.liveKey = null; S.tickCount = 0;
  S.userRange = null; S.userAt = 0;
  drawLoad();
  document.querySelectorAll('#chTfMenu button').forEach(b => b.classList.toggle('on', b.dataset.tf === tf));
  document.querySelectorAll('#tvTfs button').forEach(b => b.classList.toggle('on', b.dataset.tf === tf));
  const lbl = tfLabel(tf);
  const cl = $('chTfLabel'); if (cl) cl.textContent = lbl;
  const note = $('tfNote'); if (note) note.textContent = (tf === '10t' || tf === '100t') ? lbl + ' per candle' : lbl + ' · live';
  if (S.sym) loadAnalysis(S.sym, tf, { force: true });
}
function renderTfMenu() {
  const m = $('chTfMenu'); if (!m) return;
  m.innerHTML = TF_GROUPS.map(([name, list]) =>
    `<div class="ch-tfg"><span>${name}</span><div>${list.map(tf =>
      `<button type="button" data-tf="${tf}" class="${tf === S.tf ? 'on' : ''}">${tfLabel(tf)}</button>`).join('')}</div></div>`
  ).join('');
}
/* ---------------- fullscreen chart (CSS only, no browser API) ---------------- */
function applyChartFull(want) {
  const t = $('terminal'); if (!t) return;
  const pane = document.querySelector('.chart-pane');
  // remember the layout from before fullscreen, restore it on exit
  if (want && !S.fullPrev) {
    S.fullPrev = {
      indHidden: pane ? pane.classList.contains('ind-hidden') : false,
      dockChat: t.classList.contains('dock-chat')
    };
  }
  t.classList.toggle('chart-full', want);
  document.body.classList.toggle('chart-full', want);
  const btn = $('chartFullBtn');
  if (btn) {
    btn.classList.toggle('on', want);
    btn.setAttribute('aria-pressed', want ? 'true' : 'false');
    btn.title = want ? 'Exit fullscreen (Esc)' : 'Fullscreen chart (TradingView style)';
  }
  let indHidden = true;
  if (want) {
    // in fullscreen give the chart maximum space: chart gets the pills' + chat's space
    t.classList.remove('dock-chat');
  } else {
    const prev = S.fullPrev || {};
    indHidden = !!prev.indHidden;
    if (prev.dockChat) t.classList.add('dock-chat');
    S.fullPrev = null;
  }
  if (pane) pane.classList.toggle('ind-hidden', indHidden);
  const ib = $('chIndBtn'); if (ib) ib.classList.toggle('on', !indHidden);
  const di = $('dockIndBtn'); if (di) di.classList.toggle('on', !indHidden);
  const dc = $('dockChatBtn'); if (dc) dc.classList.toggle('on', t.classList.contains('dock-chat'));
  // IMPORTANT: do not create the chart again (that was the root of the error/blank).
  // Just fit it to the new size - LightweightCharts autoSize resizes by itself.
  refitCharts(80);
  refitCharts(want ? 320 : 220);
  // If the chart failed before (no series left), draw it once again in fullscreen
  // - the container size is final now, so it will not stay blank.
  if (want) setTimeout(() => {
    try { if (S.analysis && !S.candleSeries) renderChart(); } catch (e) { /* ignore */ }
  }, 140);
}
function refitCharts(delay) {
  setTimeout(() => {
    const ce = $('candles');
    if (!ce || ce.clientHeight < 40 || ce.clientWidth < 40) return;
    (S.charts || []).forEach(c => { try { c.timeScale().fitContent(); } catch (e) { /* gone */ } });
    try { if (S.candleSeries) S.candleSeries.priceScale().applyOptions({}); } catch (e) { /* ignore */ }
    resizeSubCharts();
    drawSchedule();
  }, delay);
}
function toggleChartFull(on) {
  const t = $('terminal'); if (!t) return;
  const want = on == null ? !t.classList.contains('chart-full') : !!on;
  // fullscreen only when the chart view is open - otherwise the page scroll got locked
  if (want && t.classList.contains('view-off')) setView('chart');
  applyChartFull(want);
}
/* We deliberately do not use the browser's native fullscreen API:
   that was the cause of "error / fullscreen did not happen" (iframe, iOS, permission).
   CSS fullscreen works everywhere - so there is no error. */
window.addEventListener('resize', () => {
  if (document.body.classList.contains('chart-full')) refitCharts(120);
  resizeSubCharts();
});

const SEC_OFF = 13500; // 09:15 IST alignment
const istDateStr = t => new Date((t + 19800) * 1000).toISOString().slice(0, 10);
function bucketKeyOf(ts, meta) {
  if (meta.kind === 'tick' || meta.kind === 'time') return Math.floor((ts - SEC_OFF) / meta.secs);
  if (meta.kind === 'day') return istDateStr(ts);
  if (meta.kind === 'week') {
    const d = new Date(ts * 1000), dow = (d.getUTCDay() + 6) % 7;
    return 'w' + Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow);
  }
  if (meta.kind === 'month') {
    const d = new Date(ts * 1000);
    return 'm' + Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / (meta.months || 1));
  }
  return String(ts);
}

function setTfLive(on) {
  const el = $('tfLive'); if (el) el.classList.toggle('on', !!on);
  const dl = $('tvDockLive');
  if (dl) {
    dl.textContent = on ? '● LIVE' : '● RECONNECTING';
    dl.classList.toggle('off', !on);
  }
}

function startStream() {
  stopStream();
  if (!S.sym) return;
  const url = '/api/stream/' + encodeURIComponent(S.sym) + '?ex=' + S.ex;
  let es = null;
  try { es = new EventSource(url); } catch (e) { setTfLive(false); return; }
  S.stream = es; S.streamOk = false; S.streamErr = 0;
  es.onopen = () => { S.streamOk = true; setTfLive(true); };
  es.onmessage = ev => {
    let d = null;
    try { d = JSON.parse(ev.data); } catch (e) { return; }
    if (!d) return;
    if (d.type === 'tick') {
      S.streamOk = true; S.streamErr = 0; setTfLive(true);
      if (S.sym === d.symbol && S.ex === d.ex) onLiveTick(d);
    } else if (d.type === 'error') {
      S.streamErr++;
      if (S.streamErr > 5) setTfLive(false);
    }
  };
  es.onerror = () => { S.streamOk = false; setTfLive(false); };
}
function stopStream() {
  if (S.stream) { try { S.stream.close(); } catch (e) { /* gone */ } S.stream = null; }
  S.streamOk = false;
}

function drawChatSpark(price) {
  const c = $('chatSpark');
  const pxEl = $('chatSparkPx');
  if (pxEl && price != null) pxEl.textContent = '₹' + fmt(price);
  if (!c) return;
  if (!S._spark) S._spark = [];
  if (price != null && Number.isFinite(Number(price))) {
    const p = Number(price);
    const last = S._spark[S._spark.length - 1];
    if (last !== p) S._spark.push(p);
    if (S._spark.length > 60) S._spark = S._spark.slice(-60);
  }
  const arr = S._spark;
  if (!arr.length) return;
  const sig = arr.join(',');
  if (sig === (S._sparkSig || '')) return;
  S._sparkSig = sig;
  // draw at device pixels so the canvas stays crisp and inside its CSS box
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = c.clientWidth || 120, cssH = c.clientHeight || 26;
  const W = Math.max(8, Math.round(cssW * dpr)), H = Math.max(6, Math.round(cssH * dpr));
  if (c.width !== W) c.width = W;
  if (c.height !== H) c.height = H;
  const ctx = c.getContext && c.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const n = Number(arr[i]);
    if (isFinite(n)) { if (n < min) min = n; if (n > max) max = n; }
  }
  if (!isFinite(min) || !isFinite(max)) return;
  if (max === min) { max = min + 1; min = min - 1; }
  const pad = 2 * dpr;
  const up = arr[arr.length - 1] >= arr[0];
  const color = up ? cssVar('--grn', '#1e6b3c') : cssVar('--red', '#9e2626');
  ctx.beginPath();
  for (let i = 0; i < arr.length; i++) {
    const x = pad + (i * (W - pad * 2) / Math.max(1, arr.length - 1));
    const y = H - pad - ((arr[i] - min) * (H - pad * 2) / (max - min));
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, 1.2 * dpr);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.stroke();
  // last price dot
  const lx = pad + (((arr.length - 1) * (W - pad * 2)) / Math.max(1, arr.length - 1));
  const ly = H - pad - ((arr[arr.length - 1] - min) * (H - pad * 2) / (max - min));
  ctx.beginPath();
  ctx.arc(lx, ly, Math.max(1.2, 1.5 * dpr), 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function onLiveTick(d) {
  if (d.price == null) return;
  S.live = d;
  S.lastTickAt = Date.now();
  updateSymbarLive(d);
  renderLiveStats(d);
  applyTickCandle(d);
  drawChatSpark(d.price);
  // chat head / strip / spark: update instantly on every tick (zero lag)
  if (typeof deskStripRefresh === 'function') deskStripRefresh();
}

function flash(el, dir) {
  if (!el) return;
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth;
  el.classList.add(dir > 0 ? 'flash-up' : 'flash-down');
}

function updateSymbarLive(d) {
  const bar = $('symbar'); if (!bar) return;
  const px = bar.querySelector('.px');
  if (px) {
    const old = Number(px.dataset.p || 0);
    if (old && d.price !== old) flash(px, d.price - old);
    px.textContent = '₹' + fmt(d.price);
    px.className = 'px ' + cl(d.changePercent);
    px.dataset.p = d.price;
  }
  const ch = bar.querySelector('.ch');
  if (ch) { ch.textContent = sg(d.change) + ' (' + sg(d.changePercent) + '%)'; ch.className = 'ch ' + cl(d.changePercent); }
  const lv = bar.querySelector('.live-tm b');
  if (lv) lv.textContent = new Date().toLocaleTimeString('en-IN', { hour12: false });
}

function renderLiveStats(d) {
  const el = $('liveStats'); if (!el) return;
  const q = n => !n ? '—' : n >= 1e7 ? (n / 1e7).toFixed(2) + 'Cr' : n >= 1e5 ? (n / 1e5).toFixed(2) + 'L' : String(n);
  el.innerHTML = `<span>OPEN <b>${fmt(d.open)}</b></span><span>HIGH <b class="up">${fmt(d.high)}</b></span><span>LOW <b class="down">${fmt(d.low)}</b></span>
    <span>VOL <b>${q(d.volume)}</b></span>
    <span title="Today's cumulative buy/sell traded quantity">BUY QTY <b class="up">${q(d.buyQty)}</b> · SELL QTY <b class="down">${q(d.sellQty)}</b></span>
    <span class="ls-time">${new Date(d.ts * 1000).toLocaleTimeString('en-IN', { hour12: false })} IST</span><span class="ls-tick">tick #${d.tickCount || 0}</span>`;
  updateChartOhlc();
}

/* O/H/L/C at the top of the chart (TradingView style) */
function updateChartOhlc() {
  const el = $('chOhlc'); if (!el) return;
  const c = S.lastCandle;
  if (!c) { el.textContent = ''; return; }
  const cc = c.close >= c.open ? 'up' : 'down';
  el.innerHTML = `O <b>${fmt(c.open)}</b> H <b class="up">${fmt(c.high)}</b> L <b class="down">${fmt(c.low)}</b> C <b class="${cc}">${fmt(c.close)}</b>`;
}

/* merge the tick into the current candle - the chart moves at that moment */
function applyTickCandle(d) {
  const cs = S.candleSeries, last = S.lastCandle;
  if (!cs) return;
  if (S.chartTf !== S.tf) return;                 // a new timeframe is loading
  if (S.analysis && S.analysis.symbol !== S.sym) return;
  const meta = TF_META[S.tf] || TF_META['1d'];
  const price = d.price;
  const ts = d.ts || Math.floor(Date.now() / 1000);
  const push = c => {
    if (!c || !isFinite(Number(c.time))) return;
    // if a tick arrives for an old candle, update that same bar - avoids the out-of-order error
    if (S.lastCandle && c.time < S.lastCandle.time) c = { ...c, time: S.lastCandle.time };
    S.lastCandle = c;
    try { cs.update(c); } catch (e) { /* chart gone / not ready */ }
    try {
      if (S.volSeries && isFinite(Number(c.volume))) {
        S.volSeries.update({ time: c.time, value: Number(c.volume), color: c.close >= c.open ? 'rgba(14,203,129,.38)' : 'rgba(246,70,93,.38)' });
      }
    } catch (e) { /* volume overlay gone */ }
  };

  if (!last) {
    // tick timeframe: the first live candle is still forming
    push({ time: ts, open: price, high: price, low: price, close: price, volume: 0 });
    S.liveKey = bucketKeyOf(ts, meta);
    updatePriceLine(price);
    return;
  }

  if (meta.kind === 'tickn') {
    S.tickCount = (S.tickCount || 0) + 1;
    if (S.tickCount >= meta.n) {
      S.tickCount = 0;
      push({ time: Math.max(last.time + 1, ts), open: price, high: price, low: price, close: price, volume: 0 });
      S.liveKey = null;
    } else {
      push({ ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) });
    }
    updatePriceLine(price);
    return;
  }

  const key = bucketKeyOf(ts, meta);
  if (S.liveKey == null) S.liveKey = bucketKeyOf(last.time, meta);

  if (key === S.liveKey) {
    push({ ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) });
  } else {
    S.liveKey = key;
    let t = ts;
    if (meta.kind === 'day') t = Math.max(last.time + 86400, ts);
    else if (meta.kind === 'week' || meta.kind === 'month') t = Math.max(last.time + 86400, ts);
    else t = Math.max(last.time + 1, ts);
    push({ time: t, open: price, high: price, low: price, close: price, volume: 0 });
  }
  updatePriceLine(price);
}

function updatePriceLine(price) {
  if (S.priceLine) { try { S.priceLine.applyOptions({ price }); } catch (e) { /* gone */ } }
  if (S.analysis) S.analysis.price = price;
}

/* fallback: if no tick arrives over SSE, poll a fast snapshot every 1 second */
function startLiveTick() {
  if (S.liveTimer) return;
  S.liveTimer = setInterval(liveTick, 1000);
  setInterval(liveWatch, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopStream();
    } else if (document.body.dataset.view === 'chart' && S.sym) {
      startStream();
      liveTick();
      if (!S.lastTickAt || Date.now() - S.lastTickAt > 30000) loadAnalysis(S.sym, S.tf, { force: true });
    }
  });
}
/* if live data has not arrived for 15s, restart the stream (tunnel buffering / sleep) */
function liveWatch() {
  if (document.hidden || !S.sym) return;
  if (document.body.dataset.view !== 'chart') return;
  const age = S.lastTickAt ? Date.now() - S.lastTickAt : Infinity;
  if (age < 15000) return;
  if (Date.now() - (S.liveRecoverAt || 0) < 60000) return;
  S.liveRecoverAt = Date.now();
  stopStream();
  startStream();
  liveTick();
}
async function liveTick() {
  if (!S.sym || document.hidden || S.polling) return;
  if (document.body.dataset.view !== 'chart') return;
  // if SSE is live, polling is not needed (if the tunnel buffers, keep the 1s poll)
  if (S.streamOk && S.lastTickAt && Date.now() - S.lastTickAt < 1200) return;
  S.polling = true;
  try {
    const d = await api('/api/live-fast/' + encodeURIComponent(S.sym) + (S.ex === 'BSE' ? '?ex=BSE' : ''), { timeout: 4000 });
    if (!d || d.pending || d.error || d.price == null) return;
    onLiveTick(d);
  } catch (e) { /* offline */ } finally { S.polling = false; }
}

/* clock + market board */
function istNow() {
  return new Date(new Date().getTime() + 5.5 * 60 * 60 * 1000);
}
function istTodayKey() {
  return istNow().toISOString().slice(0, 10);
}
function holidayToday() {
  return S.marketCal && S.marketCal.date === istTodayKey() ? S.marketCal.holiday : null;
}
function holidayShort(name) {
  let s = String(name || '').trim();
  if (!s) return '';
  // Keep the header compact: “Christmas”, “Holi”, “Gandhi Jayanti”…
  s = s.replace(/\s*-\s*Maharashtra/i, '').replace(/\bShri\b/i, '').replace(/\s*Gurupurab?/i, '').trim();
  if (s.length > 22) s = s.slice(0, 20).replace(/\s+\S*$/, '') + '…';
  return s.toUpperCase();
}
function marketStateNow() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return { label: 'MARKET CLOSED', open: false, reason: 'Weekend — NSE/BSE closed' };
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const hol = holidayToday();
  // Before the holiday list has loaded, do NOT claim the market is open on a
  // weekday. The clock API returns in milliseconds; waiting for it is the
  // safe behavior.
  if (!hol && !S.marketCal && mins >= 9 * 60 + 15 && mins < 15 * 60 + 30) {
    return { label: 'CHECKING…', open: false, reason: 'Checking NSE/BSE holiday calendar' };
  }
  if (hol && hol.name) return { label: 'MARKET CLOSED', open: false, holiday: hol.name, reason: hol.name + ' — NSE/BSE holiday', detail: 'Exchange holiday: ' + hol.name + ' (NSE/BSE closed)' };
  if (mins >= 9 * 60 + 15 && mins < 15 * 60 + 30) return { label: 'MARKET OPEN', open: true, reason: 'NSE/BSE open · 09:15–15:30 IST', minsToClose: 15 * 60 + 30 - mins, minsToCutoff: 15 * 60 + 8 - mins };
  if (mins < 9 * 60 + 15) return { label: 'MARKET CLOSED', open: false, reason: 'Opens 09:15 IST' };
  return { label: 'MARKET CLOSED', open: false, reason: 'Closed for today — NSE/BSE hours 09:15–15:30 IST' };
}
function loadMarketClock() {
  if (S.marketCalBusy) return;
  S.marketCalBusy = true;
  // The holiday calendar is the safety part of the clock: always network-fresh.
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 8000) : null;
  fetch(API_BASE + '/api/market-clock', { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined }).then(async r => {
    const d = await r.json().catch(() => ({}));
    if (d && d.state) {
      S.marketCal = { date: d.state.date, holiday: d.state.holiday || null, source: d.state.source };
      S.marketCalAt = Date.now();
      tick(); // show the correct CLOSED/OPEN immediately (holiday list just arrived)
    }
  }).catch(() => { /* stay on the last known calendar; next try in 30 s */ })
    .finally(() => { if (t) clearTimeout(t); S.marketCalBusy = false; });
}
let clock24h = true;
function clockTimeText(d) {
  if (clock24h) return d.toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }) + ' IST';
}
function clockDateText(d) {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}
function tick() {
  const now = new Date();
  const timeStr = clockTimeText(now);
  const cd = $('clkDate'); if (cd) cd.textContent = clockDateText(now);
  const ct = $('clkTime'); if (ct) ct.textContent = timeStr;
  const st = marketStateNow();
  const dot = $('statusDot');
  const textEl = $('statusText');
  let text = '';
  const ist0 = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const dayNames0 = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const dayName0 = dayNames0[ist0.getUTCDay()];
  if (st.open) {
    text = 'MARKET OPEN · ' + dayName0;
    if (dot) { dot.className = 'status-dot open'; dot.title = 'Market Open'; }
  } else if (st.holiday) {
    text = 'MARKET CLOSED · ' + st.holiday;
    if (dot) { dot.className = 'status-dot holiday'; dot.title = 'Holiday: ' + st.holiday; }
  } else {
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const day = ist.getUTCDay();
    const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    if (day === 0 || day === 6) {
      text = 'MARKET CLOSED · ' + dayNames[day];
      if (dot) { dot.className = 'status-dot closed'; dot.title = dayNames[day] + ' — Market Closed'; }
    } else {
      text = 'MARKET CLOSED';
      if (dot) { dot.className = 'status-dot closed'; dot.title = 'Market Closed'; }
    }
  }
  if (textEl) textEl.textContent = text;
  const el = $('status');
  if (el) { el.title = st.reason || ''; el.classList.toggle('closed', !st.open); }
}
const clockEl = $('clock');
if (clockEl) clockEl.addEventListener('click', () => { clock24h = !clock24h; tick(); });
function loadMarketReport() {
  if (S.repBusy) return;
  if (S.repAt && Date.now() - S.repAt < 60 * 1000) return;
  S.repBusy = true;
  api('/api/market-report').then(d => {
    S.repAt = Date.now(); S.repBusy = false;
    const set = (id, t, x) => {
      const el = document.getElementById(id); if (!el) return;
      el.innerHTML = `<div class="lbl">${t} ${x && x.date ? esc(x.date) : ''}</div>
        <div class="val">${x ? Number(x.count).toLocaleString('en-IN') : '—'}</div>
        <div class="mini"><span class="up">▲ ${x ? x.up : '—'}</span><span class="down">▼ ${x ? x.down : '—'}</span><span class="flat">● ${x ? x.flat : '—'} flat</span></div>`;
    };
    set('mktRepNse', 'NSE', d.nse);
    set('mktRepBse', 'BSE', d.bse);
    paintBreadth(d);
  }).catch(() => { S.repBusy = false; });
}
/* Market pulse hero: 4 big index cards + breadth + mood. */
function paintPulse(idx) {
  const grid = $('pulseGrid');
  if (!grid || !idx || !idx.length) return;
  const byKey = {};
  for (const x of idx) {
    const k = ({ 'NIFTY 50': 'nifty50', 'BANK NIFTY': 'banknifty', 'SENSEX': 'sensex', 'NIFTY IT': 'niftyit' })[x.label];
    if (k) byKey[k] = x;
  }
  let sum = 0, n = 0;
  grid.querySelectorAll('.pulse-card').forEach(card => {
    const x = byKey[card.dataset.pulse];
    if (!x) return;
    const v = card.querySelector('.pc-val'), ch = card.querySelector('.pc-chg'), bar = card.querySelector('.pc-bar i');
    if (v) v.textContent = x.error ? '—' : fmt(x.price);
    if (ch) {
      ch.textContent = x.error ? '—' : sg(x.change) + ' (' + sg(x.changePercent) + '%)';
      ch.className = 'pc-chg ' + cl(x.changePercent);
    }
    card.classList.toggle('down', Number(x.changePercent) < 0);
    card.dataset.dir = cl(x.changePercent);
    const cv = card.querySelector('.pc-spark');
    if (cv && x.price != null && isFinite(x.price)) cv.dataset.px = x.price;
    if (bar && Number.isFinite(x.price) && Number.isFinite(x.low) && Number.isFinite(x.high) && x.high > x.low) {
      const pos = Math.max(4, Math.min(100, ((x.price - x.low) / (x.high - x.low)) * 100));
      bar.style.width = pos.toFixed(1) + '%';
    }
    if (Number.isFinite(x.changePercent)) { sum += x.changePercent; n++; }
  });
  paintCardSparks();
  // Mood from average of the 4 headline indices
  const mood = $('pulseMood');
  if (mood && n) {
    const avg = sum / n;
    const up = avg > 0.05, down = avg < -0.05;
    mood.classList.toggle('up', up);
    mood.classList.toggle('down', down);
    const b = mood.querySelector('b');
    if (b) b.textContent = up ? 'BULLISH' : down ? 'BEARISH' : 'SIDEWAYS';
  }
}
/* ==================================================================
   v228: CONTAINED CARD SPARKLINES — real Yahoo 5-minute intraday closes
   (server /api/sparks, cached 25 s). No feed = no line, never fake.
   ================================================================== */
const SPARK = { items: {}, at: 0, busy: false, triedAt: 0 };
window.SRSparkFor = function (sym) {
  const arr = sym && SPARK.items ? SPARK.items[sym] : null;
  return Array.isArray(arr) && arr.length >= 2 ? arr : null;
};
function sparkSeries(sym, livePx) {
  const base = window.SRSparkFor(sym);
  if (!base) return null;
  const out = base.slice(-60);
  const p = Number(livePx);
  if (livePx !== undefined && livePx !== null && isFinite(p) && p > 0) {
    if (Math.abs(out[out.length - 1] - p) > 1e-9) out.push(p);
    else out[out.length - 1] = p;
  }
  return out;
}
function cssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch (e) { return fallback; }
}
function sCol(dir) { return dir === 'down' ? cssVar('--red', '#9e2626') : dir === 'up' ? cssVar('--grn', '#1e6b3c') : cssVar('--blue', '#1f3c7a'); }
function drawSparkCanvas(cv, arr, color, opts) {
  if (!cv || !Array.isArray(arr) || arr.length < 2) return false;
  const o = opts || {};
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = cv.clientWidth || o.w || 50;
  const cssH = cv.clientHeight || o.h || 20;
  const W = Math.max(8, Math.round(cssW * dpr)), H = Math.max(6, Math.round(cssH * dpr));
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return false;
  ctx.clearRect(0, 0, W, H);
  let min = Infinity, max = -Infinity;
  for (const v of arr) {
    const n = Number(v);
    if (isFinite(n)) { if (n < min) min = n; if (n > max) max = n; }
  }
  if (!isFinite(min) || !isFinite(max)) return false;
  const base = Number(o.base);
  if (isFinite(base) && base > 0) { min = Math.min(min, base); max = Math.max(max, base); }
  if (max === min) { max = min + 1; min = min - 1; }
  const padX = 1.5 * dpr, padY = 2 * dpr;
  const xAt = i => padX + i * (W - padX * 2) / Math.max(1, arr.length - 1);
  const yAt = v => H - padY - (v - min) * (H - padY * 2) / (max - min);
  if (isFinite(base) && base > 0) {
    const by = yAt(base);
    ctx.strokeStyle = 'rgba(36,36,36,.32)';
    ctx.lineWidth = Math.max(1, dpr);
    ctx.setLineDash([2 * dpr, 2 * dpr]);
    ctx.beginPath(); ctx.moveTo(padX, by); ctx.lineTo(W - padX, by); ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.beginPath();
  ctx.moveTo(xAt(0), yAt(arr[0]));
  for (let i = 1; i < arr.length; i++) ctx.lineTo(xAt(i), yAt(arr[i]));
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, 1.5 * dpr);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.stroke();
  const lx = xAt(arr.length - 1), ly = yAt(arr[arr.length - 1]);
  ctx.beginPath(); ctx.arc(lx, ly, Math.max(1.4, 1.8 * dpr), 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
  return true;
}
window.SRSparkDraw = function (cv, arr, color, base) { return drawSparkCanvas(cv, arr, color, { base }); };
let _lastSparkPaint = 0;
function paintCardSparks(force) {
  // Throttle: the 1-second price tick must never redraw all spark canvases.
  // (loadSparks / rates.js pass force=true when new series data arrived.)
  const now = Date.now();
  if (!force && now - _lastSparkPaint < 4000) return;
  _lastSparkPaint = now;
  // Pulse hero cards (NIFTY 50 / BANK NIFTY / SENSEX / NIFTY IT)
  document.querySelectorAll('.pulse-card').forEach(card => {
    const cv = card.querySelector('.pc-spark'); if (!cv) return;
    const sym = cv.dataset.spark || card.dataset.sym;
    const arr = sparkSeries(sym, cv.dataset.px);
    const dir = card.dataset.dir || (card.classList.contains('down') ? 'down' : 'up');
    cv.style.visibility = arr ? 'visible' : 'hidden';
    if (arr) drawSparkCanvas(cv, arr, sCol(dir), { w: 50, h: 22 });
  });
  // Market board index cards
  document.querySelectorAll('#marketBoard .bcard[data-sym]').forEach(card => {
    const cv = card.querySelector('.bc-spark'); if (!cv) return;
    const arr = sparkSeries(card.dataset.sym, cv.dataset.px);
    const dir = card.dataset.dir || 'flat';
    cv.style.visibility = arr ? 'visible' : 'hidden';
    if (arr) drawSparkCanvas(cv, arr, sCol(dir), { w: 56, h: 24 });
  });
  // Commodity / currency cards (built by rates.js)
  document.querySelectorAll('.rate-card .rc-spark').forEach(cv => {
    const arr = sparkSeries(cv.dataset.spark, cv.dataset.px);
    const card = cv.closest('.rate-card');
    const dir = card ? (card.classList.contains('down') ? 'down' : card.classList.contains('up') ? 'up' : 'flat') : 'flat';
    cv.style.visibility = arr ? 'visible' : 'hidden';
    if (arr) drawSparkCanvas(cv, arr, sCol(dir), { w: 40, h: 16 });
  });
}
async function loadSparks(force) {
  if (document.hidden || SPARK.busy) return;
  const now = Date.now();
  if (!force && SPARK.at && now - SPARK.triedAt < 20000) return;
  SPARK.busy = true; SPARK.triedAt = now;
  try {
    const d = await api('/api/sparks', { timeout: 7000 });
    if (d && d.items && typeof d.items === 'object') {
      SPARK.items = d.items; SPARK.at = d.at || now;
    }
  } catch (e) { /* keep previous real series */ }
  finally { SPARK.busy = false; }
  paintCardSparks(true);
}
window.SRSparkRedraw = paintCardSparks;
/* Breadth bar from market-report (NSE + BSE combined). */
function paintBreadth(d) {
  const up = ((d.nse && d.nse.up) || 0) + ((d.bse && d.bse.up) || 0);
  const down = ((d.nse && d.nse.down) || 0) + ((d.bse && d.bse.down) || 0);
  const flat = ((d.nse && d.nse.flat) || 0) + ((d.bse && d.bse.flat) || 0);
  const tot = up + down + flat || 1;
  const set = (id, t) => { const el = $(id); if (el) el.textContent = t; };
  set('pbUp', '▲ ' + up.toLocaleString('en-IN'));
  set('pbDown', '▼ ' + down.toLocaleString('en-IN'));
  set('pbFlat', '● ' + flat.toLocaleString('en-IN') + ' flat');
  const bu = $('pbBarUp'), bd = $('pbBarDown');
  if (bu) bu.style.width = (up / tot * 100).toFixed(1) + '%';
  if (bd) bd.style.width = (down / tot * 100).toFixed(1) + '%';
  const meta = $('pbMeta');
  if (meta) meta.textContent = 'NSE ' + ((d.nse && d.nse.count) || 0).toLocaleString('en-IN') + ' · BSE ' + ((d.bse && d.bse.count) || 0).toLocaleString('en-IN');
}
async function loadMarket(fast) {
  if (S.marketBusy) return;
  S.marketBusy = true;
  S.marketAt = Date.now();
  try {
    let idx = [];
    try { idx = (await api('/api/market')).indices || []; } catch (e) { /* offline */ }
    const bt = $('boardTime'); if (bt) bt.textContent = new Date().toLocaleTimeString('en-IN');
    paintPulse(idx);
    // in-card sparklines (server cached /api/sparks; throttled in loadSparks)
    loadSparks();

    const key = x => ({ 'NIFTY 50': 'nifty50', 'BANK NIFTY': 'banknifty', 'SENSEX': 'sensex', 'NIFTY IT': 'niftyit' })[x.label];
    const cardFor = x => `<div class="bcard${key(x) ? ' clickable' : ''}" data-lb="${esc(x.label)}" data-sym="${esc(x.symbol || '')}" data-dir="${cl(x.changePercent)}"${key(x) ? ` data-idx="${key(x)}"` : ''}><div class="lbl">${esc(x.label)}</div>
      <div class="val">${x.error ? '—' : fmt(x.price)}</div>
      <div class="chg ${cl(x.changePercent)}">${x.error ? '' : sg(x.change) + ' · ' + sg(x.changePercent) + '%'}</div>
      ${key(x) ? '<div class="idx-hint">tap for stocks ▸</div>' : ''}<canvas class="bc-spark" data-spark="${esc(x.symbol || '')}" aria-hidden="true"></canvas></div>`;
    const mb = $('marketBoard');
    const mbSig = idx.map(x => x.label).join('|');
    if (mb) {
      if (mb.dataset.sig === mbSig && mb.querySelector('[data-lb]')) {
        // fast tick: change only the numbers, do not rebuild the card (no flicker / broken clicks)
        idx.forEach(x => {
          const card = mb.querySelector('[data-lb="' + x.label.replace(/"/g, '') + '"]');
          if (!card) return;
          const v = card.querySelector('.val'), c = card.querySelector('.chg');
          const vt = x.error ? '—' : fmt(x.price);
          const ct = x.error ? '' : sg(x.change) + ' · ' + sg(x.changePercent) + '%';
          if (v && v.textContent !== vt) v.textContent = vt;
          if (c && c.textContent !== ct) { c.textContent = ct; c.className = 'chg ' + cl(x.changePercent); }
          card.dataset.dir = cl(x.changePercent);
          const cv = card.querySelector('.bc-spark');
          if (cv && x.price != null && isFinite(x.price)) cv.dataset.px = x.price;
        });
      } else {
        mb.innerHTML = idx.map(cardFor).join('') +
          '<div class="bcard" id="mktRepNse"><div class="lbl">NSE</div><div class="val">…</div></div>' +
          '<div class="bcard" id="mktRepBse"><div class="lbl">BSE</div><div class="val">…</div></div>';
        mb.dataset.sig = mbSig;
        S.repAt = 0;
        idx.forEach(x => {
          const card = mb.querySelector('[data-lb="' + x.label.replace(/"/g, '') + '"] .bc-spark');
          if (card && x.price != null && isFinite(x.price)) card.dataset.px = x.price;
        });
      }
      paintCardSparks();
    }
    // Market report in the background (60s cache) - does not block the board.
    loadMarketReport();

    const tapeName = x => x.label === 'SENSEX' ? 'BSE SENSEX' : x.label;
    const items = idx.map(x => ({ k: tapeName(x), v: x.error ? '—' : fmt(x.price) + ' (' + sg(x.changePercent) + '%)', c: cl(x.changePercent) }));
    // Top 8 stocks: from the live price engine (Groww NSE ~1s, Yahoo BSE).
    TAPE_STOCKS.forEach(sym => {
      const q = liveQuote(sym);
      if (q && q.p != null) items.push({ k: sym, v: fmt(q.p) + ' (' + sg(q.pct) + '%)', c: cl(q.pct) });
      else items.push({ k: sym, v: '…', c: 'flat' });
    });
    const wrap = $('tapeWrap');
    if (wrap) {
      // Tapping a stock name in the top tape opens that stock's detail panel.
      wrap.onclick = e => {
        const tk = e.target.closest && e.target.closest('.tk[data-k]');
        if (!tk) return;
        const k = tk.dataset.k;
        if (TAPE_STOCKS.includes(k)) openStockDetail(k, 'NSE');
      };
      const sig = items.map(i => i.k).join('|');
      const itemHtml = it => `<span class="tk" data-k="${esc(it.k)}">${esc(it.k)} <b class="${it.c}">${it.v}</b></span>`;
      if (wrap.dataset.sig !== sig) {
        // The first 3 indices stay pinned (NIFTY 50, BANK NIFTY, BSE SENSEX), the rest scroll.
        const PINNED = 3;
        const pinned = items.slice(0, PINNED);
        const moving = items.slice(PINNED);
        const line = moving.map(itemHtml).join('');
        const secs = Math.max(55, moving.length * 5);
        wrap.innerHTML = `<div class="tape-pin">${pinned.map(itemHtml).join('')}</div>
          <div class="tape-track" id="tape" style="animation-duration:${secs}s">${line}${line}</div>`;
        wrap.dataset.sig = sig;
      } else {
        // Change only the numbers - the animation does not restart (so no hang/gap).
        const map = new Map(items.map(i => [i.k, i]));
        wrap.querySelectorAll('.tk[data-k]').forEach(el => {
          const it = map.get(el.dataset.k);
          const b = el.querySelector('b');
          if (!it || !b) return;
          if (b.textContent !== it.v) b.textContent = it.v;
          if (b.className !== it.c) b.className = it.c;
        });
      }
    }
  } finally { S.marketBusy = false; }
}

/* NEWS headlines */
async function loadNews() {
  let got = false;
  try {
    const d = await api('/api/news-live');
    if (d.news && d.news.length) { S.news = d.news; got = true; }
  } catch (e) { /* offline fallback */ }
  if (!got) {
    try { S.news = await fetchNewsDirect(); } catch (e) { /* keep old */ }
  }
  let exOk = false;
  try {
    const ex = await api('/api/exchange-news');
    S.exchange = ex;
    exOk = true;
    renderExchange();
    const extra = [
      ...(ex.nse || []).map(n => ({ ...n, exchange: 'NSE' })),
      ...(ex.bse || []).map(n => ({ ...n, exchange: 'BSE' }))
    ];
    extra.forEach(n => {
      if (!S.news.some(x => x.title.toLowerCase() === n.title.toLowerCase())) S.news.push(n);
    });
    S.news.sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0));
  } catch (e) { /* keep existing */ }
  if (!exOk) renderExchangeFromNews();
  renderHeadlines();
  buildNewsPicks();
  loadFIR();
  if (S.selectedNews) renderDetail();
}

function renderExchangeFromNews() {
  const ex = {
    nse: S.news.filter(n => n.exchange === 'NSE' || /\bNSE\b|\bNifty\b/i.test(n.title)).slice(0, 20),
    bse: S.news.filter(n => n.exchange === 'BSE' || /\bBSE\b|\bSensex\b/i.test(n.title)).slice(0, 20),
    time: Date.now()
  };
  S.exchange = ex;
  $('exMeta').textContent = 'NSE ' + ex.nse.length + ' · BSE ' + ex.bse.length + ' · ' + tm(ex.time);
  const rows = list => (list || []).map(n => `<a class="nrow ${esc(n.tag)}" href="${esc(n.link)}" target="_blank" rel="noopener">
    <div class="nt"><span class="tag ${esc(n.tag)}">${esc(n.tag)}</span> ${esc(n.title)}</div>
    <div class="nm">${esc(n.source || 'News')} · ${esc(tm(n.pubDate))}</div></a>`).join('') || '<div class="mut">—</div>';
  $('nseNews').innerHTML = rows(ex.nse);
  $('bseNews').innerHTML = rows(ex.bse);
}
function renderExchange() {
  const ex = S.exchange; if (!ex) return;
  $('exMeta').textContent = 'NSE ' + (ex.nse || []).length + ' · BSE ' + (ex.bse || []).length + ' · ' + tm(ex.time);
  const rows = list => (list || []).map(n => `<a class="nrow ${esc(n.tag)}" href="${esc(n.link)}" target="_blank" rel="noopener">
    <div class="nt"><span class="tag ${esc(n.tag)}">${esc(n.tag)}</span> ${esc(n.title)}</div>
    <div class="nm">${esc(n.source || 'Google News')} · ${esc(tm(n.pubDate))}</div></a>`).join('') || '<div class="mut">—</div>';
  $('nseNews').innerHTML = rows(ex.nse);
  $('bseNews').innerHTML = rows(ex.bse);
}
/* ---------- FIR alerts: max 10 lines, English first then Hindi, auto delete ---------- */
async function loadFIR() {
  try {
    const d = await api('/api/fir-news');
    const now = Date.now();
    const add = [];
    (d.en || []).forEach(n => add.push({ ...n, lang: 'EN' }));
    (d.hi || []).forEach(n => add.push({ ...n, lang: 'HI' }));
    add.forEach(n => {
      const key = String(n.title || '').toLowerCase()
        .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim()
        .split(' ').slice(0, 6).join(' ');
      if (!key || S.firSeen.has(key)) return;
      S.firSeen.add(key);
      S.fir.push({ title: n.title, link: n.link, source: n.source, pubDate: n.pubDate, lang: n.lang, addedAt: now });
    });
    // drop lines older than 10 minutes
    S.fir = S.fir.filter(x => now - x.addedAt < 10 * 60 * 1000);
    // do not let the dedupe set grow unlimited
    while (S.firSeen.size > 800) {
      const first = S.firSeen.values().next();
      if (first.done) break;
      S.firSeen.delete(first.value);
    }
    // max 10 per language (20 total, 6 EN + 4 HI on screen)
    const enAll = S.fir.filter(x => x.lang === 'EN');
    const hiAll = S.fir.filter(x => x.lang === 'HI');
    S.fir = [...enAll.slice(-10), ...hiAll.slice(-10)];
    renderFIR();
  } catch (e) { /* if the server is down, the old lines stay */ }
}
function renderFIR() {
  const bar = $('firbar'), list = $('firList');
  if (!bar || !list) return;
  // The bar also holds WORLD MARKET NEWS, so it always stays visible.
  bar.hidden = false;
  const rows = S.fir.filter(x => x.lang === 'EN').slice(-10).reverse();
  $('firCount').textContent = rows.length + '/10 · auto delete';
  list.innerHTML = rows.map(x => `<div class="fir-line">
    <span class="lg">EN</span>
    <a href="${esc(x.link || '#')}" target="_blank" rel="noopener">${esc(x.title)}</a>
    <span class="tm">${esc(x.source || '')}</span></div>`).join('');
}

/* ---------- Which stock will move from the news ---------- */
function buildNewsPicks() {
  const map = new Map();
  (S.news || []).forEach(n => {
    (n.symbols || []).forEach(sym => {
      if (!sym || sym === 'BSE' || sym === 'NSE') return;
      let e = map.get(sym);
      if (!e) { e = { sym, name: '', good: 0, bad: 0, danger: 0, total: 0, headline: '', link: '' }; map.set(sym, e); }
      e.total++;
      if (n.tag === 'GOOD') e.good++;
      else if (n.tag === 'BAD') e.bad++;
      else if (n.tag === 'DANGER') e.danger++;
      const m = (n.matched || []).find(x => x.sym === sym);
      if (m && !e.name) e.name = m.name;
      if (!e.headline) { e.headline = n.title; e.link = n.link; }
    });
  });
  const list = [...map.values()].map(e => {
    const score = e.good * 2 - e.bad * 2 - e.danger * 5;
    const dir = e.danger > 0 ? 'DANGER' : score > 0 ? 'BULLISH' : score < 0 ? 'BEARISH' : 'NEUTRAL';
    return { ...e, score, dir };
  }).filter(e => e.total > 0);
  list.sort((a, b) => (Math.abs(b.score) + b.total) - (Math.abs(a.score) + a.total));
  S.np = list.slice(0, 8);
  renderNewsPicks();
}
function renderNewsPicks() {
  const el = $('npList'); if (!el) return;
  if (!S.np.length) { el.innerHTML = '<div class="mut">Loading news…</div>'; return; }
  $('npMeta').textContent = 'from news · ' + new Date().toLocaleTimeString('en-IN');
  el.innerHTML = S.np.map(e => {
    const a = (S.analysis && S.analysis.symbol === e.sym) ? S.analysis : null;
    const t = a ? a.targetPct : S.npTargets[e.sym];
    const target = (t === undefined || t === null) ? '…' : (sg(t) + '%');
    const targetCls = (t === undefined || t === null) ? '' : cl(t);
    const label = e.dir === 'DANGER' ? 'AVOID — danger news'
      : e.dir === 'BULLISH' ? 'Upside likely'
      : e.dir === 'BEARISH' ? 'Downside risk' : 'Wait & watch';
    return `<div class="np-card ${e.dir === 'BULLISH' ? 'up' : e.dir === 'BEARISH' ? 'down' : e.dir === 'DANGER' ? 'warn' : ''}" data-sym="${esc(e.sym)}">
      <div class="top"><span class="sym">${esc(e.sym)}</span><span class="dir ${e.dir}">${e.dir === 'DANGER' ? 'DANGER' : e.dir}</span></div>
      <div class="nm">${esc(e.name || 'NSE/BSE listed')}</div>
      <div class="row"><span class="k">News</span><span class="v">${e.total} · <span class="up">${e.good}G</span> <span class="down">${e.bad}B</span> ${e.danger ? '<span class="down">' + e.danger + 'D</span>' : ''}</span></div>
      <div class="row"><span class="k">Today's signal</span><span class="v">${esc(label)}</span></div>
      <div class="row"><span class="k">Target %</span><span class="v ${targetCls}">${target}</span></div>
      <div class="why">${esc(e.headline)}</div>
    </div>`;
  }).join('');
  el.querySelectorAll('.np-card').forEach(c => c.addEventListener('click', () => { setView('chart'); openSymbol(c.dataset.sym); }));
  fillNpTargets();
}
async function fillNpTargets() {
  const todo = S.np.filter(e => S.npTargets[e.sym] === undefined && !(S.analysis && S.analysis.symbol === e.sym)).slice(0, 6);
  for (const e of todo) {
    try {
      // news target always from daily analysis - do not create 6 live feeds on the 1s chart
      const a = await api('/api/analysis/' + encodeURIComponent(e.sym) + '?tf=1d&slim=1');
      S.npTargets[e.sym] = a.targetPct;
    } catch (err) { S.npTargets[e.sym] = null; }
  }
  if (todo.length) renderNewsPicks();
}

function renderHeadlines() {
  const one = S.news.slice(0, 30).map((n, i) => {
    const tag = n.tag || 'NEUTRAL';
    const m = n.matched || [];
    const stock = m.length
      ? m.slice(0, 2).map(x => `${x.sym} · ${x.name}`).join(' | ')
      : (n.symbols && n.symbols.length ? n.symbols.join(', ') : (n.exchange || 'MARKET'));
    // Auto-FIR: if news contains FIR-related keywords, mark it
    const titleLower = (n.title || '').toLowerCase();
    const isFIR = /fir|first information report|case registered|police|enforcement|charge sheet|एफआईआर|प्राथमिकी|पुलिस मामला|fir|पुलिरीports/.test(titleLower);
    const firBtn = isFIR ? ' class="fir-tag"' : '';
    return `<button class="hl" data-i="${i}"${firBtn}><span class="tag ${esc(tag)}">${esc(tag)}</span><span>${esc(n.title)}</span><span class="t">${esc(stock)} · ${esc(n.source || 'News')} · ${esc(tm(n.pubDate))}</span></button>`;
  }).join('');

  // Auto-manage: keep only last 10 FIR-tagged buttons, remove older ones
  const firButtons = document.querySelectorAll('.hl.fir-tag');
  if (firButtons.length > 10) {
    const toRemove = firButtons.length - 10;
    for (let i = 0; i < toRemove; i++) {
      firButtons[i].parentNode.removeChild(firButtons[i]);
    }
  }

  $('hlTrack').innerHTML = one + one;
  $('hlTrack').querySelectorAll('.hl').forEach(b => b.addEventListener('click', () => {
    const n = S.news[Number(b.dataset.i)]; if (n) openNews(n);
  }));
}
function openNews(n) { S.selectedNews = n; S.ex = 'NSE'; S.sym = (n.symbols && n.symbols[0]) || S.sym; renderDetail(); if (S.sym) loadAnalysis(S.sym, S.tf); }
function openSymbol(sym, ex) {
  S.world = null;
  S.ex = ex === 'BSE' ? 'BSE' : 'NSE';
  S.selectedNews = S.news.find(n => (n.symbols || []).includes(sym)) || null;
  S.sym = sym; S.live = null; S.liveKey = null; S.tickCount = 0;
  S.userRange = null; S.userAt = 0;
  deskOpenSymbol(sym);
  drawLoad();
  S.symNews = ((S.newsCache || {})[sym] || {}).news || []; S.lastTickAt = 0;
  S.newsDay = 'all';
  document.querySelectorAll('#newsDays button').forEach(x => x.classList.toggle('on', x.dataset.d === 'all'));
  S.tvFund = null; S.tvFundSym = '';
  renderDetail();
  if (document.body.dataset.view === 'chart') startStream();
  // instant response: same frame if cached, otherwise loading text
  const sb = $('symbar');
  if (sb && !S.cache.has(sym + '|' + S.tf + '|' + S.ex)) {
    sb.innerHTML = `<span class="sym">${esc(sym)}</span><span class="co">${esc(S.ex)} · loading chart…</span>`;
  }
  const p = loadAnalysis(sym, S.tf);
  loadPeople(sym);
  return p;
}
function renderDetail() {
  const n = S.selectedNews, sym = S.sym;
  destroyDetailCharts();
  if (!n && !sym) { $('detailBody').innerHTML = ''; return; }
  $('detailBody').innerHTML = `<div class="dt-head"><h2>DETAIL</h2><span class="sym">${esc(sym || '')}</span>
    <button class="close" id="dtClose">✕</button></div>
    <div class="dt-grid"><div class="dt-box"><h3>News</h3><div id="dtNews"></div></div>
    <div class="dt-box"><h3>Stock analysis</h3><div id="dtStats">${sym ? 'loading…' : '—'}</div></div></div>
    <div class="dt-ex"><div class="dt-box"><h3>NSE news</h3><div id="dtNse"></div></div>
    <div class="dt-box"><h3>BSE news</h3><div id="dtBse"></div></div></div>`;
  $('dtClose').addEventListener('click', () => { destroyDetailCharts(); S.selectedNews = null; $('detailBody').innerHTML = ''; });
  const list = n ? (S.news.filter(x => sym && (x.symbols || []).includes(sym)).length ? S.news.filter(x => (x.symbols || []).includes(sym)) : [n]) : [];
  $('dtNews').innerHTML = list.map(x => `<a class="nrow ${esc(x.tag)}" href="${esc(x.link)}" target="_blank" rel="noopener">
    <div class="nt"><span class="tag ${esc(x.tag)}">${esc(x.tag)}</span>${x.exchange ? ` <span class="tag">${esc(x.exchange)}</span>` : ''} ${esc(x.title)}</div>
    <div class="nm">${esc((x.matched || []).map(m => m.sym + ' · ' + m.name).join(' | ') || (x.symbols || []).join(', ') || '')} ${x.source ? '· ' + esc(x.source) : ''} · ${esc(tm(x.pubDate))}</div></a>`).join('') || '<div class="mut">—</div>';
  // In detail, always show both NSE + BSE news
  const ex = S.exchange || {};
  const exRows = arr => (arr || []).slice(0, 6).map(x => `<a class="nrow ${esc(x.tag || 'NEUTRAL')}" href="${esc(x.link)}" target="_blank" rel="noopener">
    <div class="nt"><span class="tag ${esc(x.tag || 'NEUTRAL')}">${esc(x.tag || 'NEUTRAL')}</span> ${esc(x.title)}</div>
    <div class="nm">${esc(x.source || '')} · ${esc(tm(x.pubDate))}</div></a>`).join('') || '<div class="mut">—</div>';
  const nseBox = $('dtNse'), bseBox = $('dtBse');
  if (nseBox) nseBox.innerHTML = exRows(ex.nse);
  if (bseBox) bseBox.innerHTML = exRows(ex.bse);
  if (sym) {
    if (S.analysis) renderStatsInto($('dtStats'), S.analysis);
    else {
      const sig = newsSignalFor(sym);
      const cls = sig.score > 15 ? 'BULLISH' : sig.score < -15 ? 'BEARISH' : 'NEUTRAL';
      $('dtStats').innerHTML = `<div class="sig ${cls}">${esc(sig.label)}</div>
        <div class="kv"><span class="k">Good news</span><span class="v up">${sig.good}</span></div>
        <div class="kv"><span class="k">Bad news</span><span class="v down">${sig.bad}</span></div>
        <div class="kv"><span class="k">Danger news</span><span class="v down">${sig.danger}</span></div>
        <div class="kv"><span class="k">News score</span><span class="v">${sig.score}</span></div>
        <div class="rsn" style="margin-top:8px">Double-click START.bat for the live chart / EMA / RSI / candlestick engine.</div>`;
    }
  }
}
function renderStatsInto(box, a) {
  if (!box) return;
  if (!a) { box.innerHTML = '<div class="mut">analysis unavailable</div>'; return; }
  const k = (x, y, c) => `<div class="kv"><span class="k">${x}</span><span class="v ${c || ''}">${y}</span></div>`;
  box.innerHTML = `<div class="sig ${esc(a.direction)}">${esc(a.direction)} · ${a.score}/100</div>
    ${k('Price', '₹' + fmt(a.price), cl(a.changePercent))}${k('Next-day target', '₹' + fmt(a.target), cl(a.targetPct))}
    ${k('Target %', sg(a.targetPct) + '%', cl(a.targetPct))}${k('Stop / Support', '₹' + fmt(a.stop) + ' / ₹' + fmt(a.support))}
    ${k('RSI (14)', fmt(a.rsi, 1))}${k('EMA 20/50/200', fmt(a.ema20) + '/' + fmt(a.ema50) + '/' + fmt(a.ema200))}
    <div class="pills">${a.patterns.map(p => `<span class="pill ${p.bias === 'bullish' ? 'b' : p.bias === 'bearish' ? 's' : ''}">${esc(p.name)}</span>`).join('')}</div>
    <div class="chartbox" id="dtChart"></div><div class="rbox" id="dtRsi"></div>
    <div class="reasons">${a.reasons.map(r => `<div class="rsn">${esc(r)}</div>`).join('')}</div>`;
  renderDetailChart(a);
}

/* analysis */
function applyAnalysis(sym, tf, a, ex) {
  if (S.sym !== sym || S.tf !== tf || S.ex !== ex) return;
  S.analysis = a;
  // if one panel fails, the rest of the page/chart stays alive
  const safe = fn => { try { fn(); } catch (e) { console.error('render step failed', e); } };
  safe(() => renderSymbar(a));
  // World stock: skip India-only panels (fundamentals, people, NSE news).
  if (ex === 'WORLD') {
    safe(() => renderWorldInfo(a));
    safe(() => renderChart());
    safe(() => renderIndPanel(a));
    safe(() => renderTvInfo());
    safe(() => deskOnAnalysis(a));
    return;
  }
  safe(() => renderStats(a));
  safe(() => renderWhy(a));
  safe(() => renderIndPanel(a));
  safe(() => renderPatternPane(a));
  safe(() => renderVishwajeet(a));
  safe(() => renderTradePlan(a));
  safe(() => renderNewsFeed());
  safe(() => renderChatProfile());
  safe(() => renderChart());
  safe(() => renderTvInfo());
  safe(() => renderTvAiSummary(a));
  safe(() => deskOnAnalysis(a));
  safe(() => refreshNews());
  if (S.tvFundSym !== S.sym) safe(() => loadTvFund());
  if (S.selectedNews) safe(() => renderStatsInto($('dtStats'), a));
}
function prefetchAnalysis(sym, ex) {
  if (!sym) return;
  // do not hover-prefetch on tick timeframes - every hover creates a live feed
  if (TF_META[S.tf] && (TF_META[S.tf].kind === 'tick' || TF_META[S.tf].kind === 'tickn')) return;
  const e = ex === 'BSE' ? 'BSE' : 'NSE';
  const key = sym + '|' + S.tf + '|' + e;
  if (S.cache.has(key) || S.prefetching.has(key)) return;
  S.prefetching.add(key);
  api('/api/analysis/' + encodeURIComponent(sym) + '?tf=' + encodeURIComponent(S.tf) + (e === 'BSE' ? '&ex=BSE' : ''))
    .then(a => cacheSet(key, { t: Date.now(), v: a }))
    .catch(() => { /* ignore */ })
    .finally(() => S.prefetching.delete(key));
}
async function loadAnalysis(sym, tf, opts = {}) {
  if (!sym) return;
  const world = S.world && S.world.symbol === sym ? S.world : null;
  const ex = world ? 'WORLD' : ((opts.ex || S.ex) === 'BSE' ? 'BSE' : 'NSE');
  const key = (world ? 'W|' : '') + sym + '|' + tf + '|' + ex;
  const hit = S.cache.get(key);
  const fresh = hit && (Date.now() - hit.t < 60 * 1000);
  // Cached analysis turant dikhao — zero wait
  if (hit) {
    applyAnalysis(sym, tf, hit.v, ex);
    if (fresh && !opts.force) return;
  }
  const el = $('candles');
  if (el) el.classList.add('loading');
  try {
    const url = world
      ? '/api/world/analysis/' + encodeURIComponent(sym) + '?tf=' + encodeURIComponent(tf)
      : '/api/analysis/' + encodeURIComponent(sym) + '?tf=' + encodeURIComponent(tf) + (ex === 'BSE' ? '&ex=BSE' : '');
    const a = await api(url);
    cacheSet(key, { t: Date.now(), v: a });
    applyAnalysis(sym, tf, a, ex);
  } catch (e) {
    if (!hit && S.sym === sym && S.ex === ex) {
      const sb = $('symbar');
      if (sb) sb.innerHTML = `<span class="sym">${esc(sym)}</span><span class="co down">Chart data not loaded — retrying…</span>`;
      if (!opts.retried) setTimeout(() => loadAnalysis(sym, tf, { ...opts, retried: true, force: true }), 3000);
    }
  } finally {
    if (el) el.classList.remove('loading');
  }
}
/* Currency symbol for any market (₹ for India, $ for USA, ¥ Japan...). */
function moneyUnit(a) {
  const c = String((a && a.currency) || (S.world && S.world.currency) || 'INR').toUpperCase();
  const map = {
    INR: '₹', USD: '$', EUR: '€', GBP: '£', GBp: 'p', JPY: '¥', CNY: '¥', HKD: 'HK$', KRW: '₩', TWD: 'NT$',
    SGD: 'S$', MYR: 'RM', THB: '฿', IDR: 'Rp', PHP: '₱', VND: '₫', PKR: '₨', LKR: 'Rs',
    AUD: 'A$', NZD: 'NZ$', CAD: 'C$', MXN: 'MX$', BRL: 'R$', ARS: 'AR$', CLP: 'CL$', COP: 'CO$', PEN: 'S/',
    CHF: 'CHF ', SEK: 'kr ', NOK: 'kr ', DKK: 'kr ', PLN: 'zł ', CZK: 'Kč ', HUF: 'Ft ',
    TRY: '₺', RUB: '₽', ILS: '₪', AED: 'AED ', SAR: 'SAR ', QAR: 'QAR ', KWD: 'KWD ',
    EGP: 'E£', ZAR: 'R ', NGN: '₦', KES: 'KSh '
  };
  return map[c] || (c + ' ');
}
function renderWorldInfo(a) {
  const w = S.world || {};
  const u = moneyUnit(a);
  const st = (k, v, c) => `<div class="st"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`;
  const f = ((a.score + 100) / 2), fc = a.score > 12 ? 'var(--grn)' : a.score < -12 ? 'var(--red)' : 'var(--org)';
  $('statPane').innerHTML = `<div class="stat-grid">
    ${st('Price', u + fmt(a.price), cl(a.changePercent))}${st('Change', sg(a.changePercent) + '%', cl(a.changePercent))}
    ${st('Target', u + fmt(a.target), cl(a.targetPct))}${st('Stop', u + fmt(a.stop))}
    ${st('RSI 14', fmt(a.rsi, 1))}${st('ATR 14', fmt(a.atr))}
    ${st('EMA 20/50', fmt(a.ema20) + ' / ' + fmt(a.ema50))}${st('5d / 20d', sg(a.returns.d5) + '% / ' + sg(a.returns.d20) + '%')}</div>
    <div class="bar"><i style="width:${f}%;background:${fc}"></i></div>
    <div class="pills"><span class="pill">${esc(w.flag || '🌐')} ${esc(w.country || 'World')}</span><span class="pill">${esc(w.exchLabel || '')}</span><span class="pill">${esc(a.currency || '')}</span></div>`;
  $('whyPane').innerHTML = `<div class="pane-head"><span>Why this signal</span><span>${esc(w.exchLabel || 'world')}</span></div>
    <div class="reasons">${(a.reasons || []).map(r => `<div class="rsn">${esc(r)}</div>`).join('')}</div>`;
}
function renderSymbar(a) {
  const ex = a.exchange || 'NSE';
  const exLabel = ex === 'WORLD' ? ((S.world && S.world.exchLabel) || 'WORLD') : ex;
  $('symbar').innerHTML = `<span class="sym">${esc(a.symbol)}</span><span class="ex-tag ${ex === 'BSE' ? 'bse' : 'nse'}">${esc(exLabel)}</span>
    <span class="co">${esc(a.name)} · ${esc(a.timeframeLabel)} · ${esc(a.asOf)}</span>
    <span class="sig ${esc(a.direction)}">${esc(a.direction)}</span><span class="px ${cl(a.changePercent)}">${moneyUnit(a)}${fmt(a.price)}</span>
    <span class="ch ${cl(a.changePercent)}">${sg(a.change)} (${sg(a.changePercent)}%)</span>
    <span class="live-tm"><i class="live-dot"></i>LIVE <b>${new Date().toLocaleTimeString('en-IN', { hour12: false })}</b></span>`;
  const v = a.vishwajeet;
  $('chartMeta').textContent = v
    ? '★ ' + v.signal + ' · ' + v.strength + ' · target ' + moneyUnit(a) + fmt(v.target) + ' (' + sg(v.targetPct) + '%)'
    : 'score ' + a.score + ' · target ' + moneyUnit(a) + fmt(a.target) + ' (' + sg(a.targetPct) + '%)';
  // TradingView-style chart top bar sync
  const cName = $('chSymName'); if (cName) cName.textContent = a.symbol || S.sym || '—';
  const cTf = $('chTfLabel'); if (cTf) cTf.textContent = tfLabel(a.timeframe || S.tf);
  const tfNote = $('tfNote'); if (tfNote) tfNote.textContent = tfLabel(a.timeframe || S.tf) + ' · live';
  document.querySelectorAll('#chTfMenu button').forEach(b => b.classList.toggle('on', b.dataset.tf === (a.timeframe || S.tf)));
}
function renderStats(a) {
  const st = (k, v, c) => `<div class="st"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`;
  const f = ((a.score + 100) / 2), fc = a.score > 12 ? 'var(--grn)' : a.score < -12 ? 'var(--red)' : 'var(--org)';
  $('statPane').innerHTML = `<div class="stat-grid">
    ${st('Target', '₹' + fmt(a.target), cl(a.targetPct))}${st('Target %', sg(a.targetPct) + '%', cl(a.targetPct))}
    ${st('Stop', '₹' + fmt(a.stop))}${st('Support/Resist', fmt(a.support) + ' / ' + fmt(a.resistance))}
    ${st('ATR 14', fmt(a.atr))}${st('RSI 14', fmt(a.rsi, 1))}
    ${st('EMA 20/50', fmt(a.ema20) + ' / ' + fmt(a.ema50))}${st('5d / 20d', sg(a.returns.d5) + '% / ' + sg(a.returns.d20) + '%')}</div>
    <div class="bar"><i style="width:${f}%;background:${fc}"></i></div>
    <div class="pills">${a.patterns.map(p => `<span class="pill ${p.bias === 'bullish' ? 'b' : p.bias === 'bearish' ? 's' : ''}">${esc(p.name)}</span>`).join('')}</div>`;
}
function renderWhy(a) {
  $('whyPane').innerHTML = `<div class="pane-head"><span>Why this signal</span><span>real data</span></div>
    <div class="reasons">${a.reasons.map(r => `<div class="rsn">${esc(r)}</div>`).join('')}</div>`;
}
async function refreshNews() {
  const sym = S.sym; if (!sym) return;
  const cache = S.newsCache || (S.newsCache = {});
  const hit = cache[sym];
  if (hit && Date.now() - hit.t < 2 * 60 * 1000) {
    S.symNews = hit.news; renderNewsFeed(); return;
  }
  S.newsSym = sym;
  try {
    const d = await api('/api/news/' + encodeURIComponent(sym));
    if (S.sym !== sym) return;
    const list = d.news || [];
    cache[sym] = { t: Date.now(), news: list };
    S.symNews = list;
    renderNewsFeed();
  } catch (e) {
    if (S.sym === sym && !(S.symNews && S.symNews.length)) {
      S.symNews = (S.analysis && S.analysis.news) || [];
      renderNewsFeed();
    }
  }
}
function renderNewsFeed() {
  const box = $('newsFeed'); if (!box) return;
  const all = ((S.symNews && S.symNews.length ? S.symNews : (S.analysis && S.analysis.news)) || [])
    .slice().sort((a, b) => (Date.parse(b.pubDate) || b.ts || 0) - (Date.parse(a.pubDate) || a.ts || 0));
  let src = all;
  let rangeLabel = '';
  if (S.newsDay && S.newsDay !== 'all') {
    const back = Number(S.newsDay);
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const from = start.getTime() - back * 86400000, to = from + 86400000;
    src = all.filter(n => { const t = Date.parse(n.pubDate) || n.ts || 0; return t >= from && t < to; });
    rangeLabel = back === 0 ? 'today' : back === 1 ? 'yesterday' : back === 2 ? '2 days ago' : 'in the last ' + back + ' days';
  }
  const list = (S.newsFilter && S.newsFilter !== 'ALL') ? src.filter(x => x.tag === S.newsFilter) : src;
  const symLbl = S.sym ? esc((S.analysis && S.analysis.name) || S.sym) + ' (' + esc(S.sym) + ')' : 'Stock news';
  const head = `<div class="news-upd">${symLbl} · ${list.length} of ${all.length} news shown · updated ${new Date().toLocaleTimeString('en-IN')}</div>`;
  if (!list.length) {
    const why = (S.newsDay && S.newsDay !== 'all') ? ' for ' + rangeLabel : '';
    const tagWhy = (S.newsFilter && S.newsFilter !== 'ALL') ? ' under ' + esc(S.newsFilter) : '';
    const hint = (S.newsDay !== 'all' || (S.newsFilter && S.newsFilter !== 'ALL'))
      ? 'Tap "All days" and "All" to see older or other news.'
      : 'No company news was found right now. Try again in a minute.';
    box.innerHTML = head + `<div class="mut" style="padding:6px 0">No news found${why}${tagWhy}. ${hint}</div>`;
    return;
  }
  box.innerHTML = head + list.map(n => `<a class="nrow ${esc(n.tag || 'NEUTRAL')}" href="${esc(n.link)}" target="_blank" rel="noopener">
      <div class="nt"><span class="tag ${esc(n.tag || 'NEUTRAL')}">${esc(n.tag || 'NEUTRAL')}</span> ${esc(n.title)}</div>
      <div class="nm">${esc(n.source || 'Google News')} · ${esc(n.pubDate ? new Date(n.pubDate).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '')}</div></a>`).join('');
}

/* charts */
function clearCharts() {
  // detail-sheet charts are tracked separately - do not destroy them when the main chart re-renders
  const keep = new Set(S.dtCharts || []);
  S.charts.forEach(c => { if (!keep.has(c)) { try { c.remove(); } catch (e) { /* gone */ } } });
  S.charts = (S.charts || []).filter(c => keep.has(c));
  S.subCharts = {};
  S.vwSeries = null; S.volSeries = null; S.candleSeries = null; S.lastCandle = null; S.priceLine = null; S.liveKey = null; S.tickCount = 0;
}

/* Give LightweightCharts only clean, time-ascending data.
   Yahoo sometimes gives duplicate/unsorted candles - that made chart drawing fail. */
function cleanCandles(arr) {
  if (!Array.isArray(arr)) return [];
  const out = []; let last = -Infinity;
  for (const c of arr) {
    if (!c || typeof c !== 'object') continue;
    const t = Number(c.time);
    const o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
    if (!isFinite(t) || t <= last) continue;
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl)) continue;
    if (o <= 0 || cl <= 0) continue;
    const vol = Number(c.volume);
    const bar = { time: t, open: o, high: Math.max(h, o, cl), low: Math.min(l, o, cl), close: cl };
    if (isFinite(vol) && vol >= 0) bar.volume = vol;
    out.push(bar);
    last = t;
  }
  return out;
}
function cleanPoints(arr, withColor) {
  if (!Array.isArray(arr)) return [];
  const out = []; let last = -Infinity;
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    const t = Number(p.time), v = Number(p.value);
    if (!isFinite(t) || t <= last || !isFinite(v)) continue;
    const point = { time: t, value: v };
    if (withColor && p.color) point.color = p.color;
    out.push(point); last = t;
  }
  return out;
}
function chartError(msg) {
  const ce = $('candles'); if (!ce) return;
  let box = ce.querySelector('.ch-err');
  if (!box) { box = document.createElement('div'); box.className = 'ch-err'; ce.appendChild(box); }
  box.innerHTML = '<b>Chart problem</b><span>' + esc(msg || 'The chart could not be drawn.') + '</span><button type="button">Retry</button>';
  const b = box.querySelector('button');
  if (b) b.onclick = () => {
    hideChartError();
    if (S.sym) loadAnalysis(S.sym, S.tf, { force: true });
  };
}
function hideChartError() {
  const ce = $('candles'); if (ce) ce.querySelectorAll('.ch-err').forEach(x => x.remove());
}
function chartBase(tf = S.tf) {
  const dark = S.theme === 'dark';
  const big = ['1d', '1w', '1mo', '3mo', '6mo', '12mo'].includes(tf);
  const secs = ['1s', '5s', '10s', '15s', '30s', '45s', '10t', '100t'].includes(tf);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const istD = t => new Date(((typeof t === 'number' ? t : Math.floor(new Date(t + 'T00:00:00Z').getTime() / 1000)) + 19800) * 1000);
  const p2 = x => String(x).padStart(2, '0');
  const fmtT = t => {
    const d = istD(t);
    return big
      ? d.getUTCDate() + ' ' + mon[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2)
      : p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + (secs ? ':' + p2(d.getUTCSeconds()) : '');
  };
  return {
    layout: { background: { type: 'solid', color: '#eae7dc' }, textColor: '#1c1c1a', fontSize: 10 },
    localization: { timeFormatter: t => fmtT(t) + (big ? '' : ' IST') },
    grid: { vertLines: { color: '#c6c1b0' }, horzLines: { color: '#c6c1b0' } },
    timeScale: {
      borderColor: '#000000',
      timeVisible: !big,
      secondsVisible: secs,
      tickMarkFormatter: fmtT
    },
    rightPriceScale: { borderColor: '#000000' }, crosshair: { mode: 0 }
  };
}
function resizeSubCharts() {
  Object.keys(S.subCharts || {}).forEach(id => {
    const el = $(id);
    if (!el || !el.classList.contains('on')) return;
    try { S.subCharts[id].resize(el.clientWidth, el.clientHeight); } catch (e) { /* disposed */ }
  });
}
function applyIndVisibility() {
  Object.keys(S.chartSeries).forEach(k => {
    const ser = S.chartSeries[k];
    const group = (k === 'bbUpper' || k === 'bbLower') ? 'bb' : k;
    try { ser.applyOptions({ visible: S.indOn.has(group) }); } catch (e) { /* old lib */ }
  });
  const subs = { subRsi: 'rsi', subMacd: 'macd', subStoch: 'stoch', subObv: 'obv', subAdx: 'adx' };
  Object.keys(subs).forEach(id => {
    const el = $(id); if (!el) return;
    el.classList.toggle('on', S.indOn.has(subs[id]));
  });
  // on a hidden container the chart is built at 0 width; after it becomes visible, size it to the layout
  requestAnimationFrame(resizeSubCharts);
  setTimeout(resizeSubCharts, 250);
  // Vishwajeet buy/sell arrows on/off
  if (S.vwSeries) { try { S.vwSeries.setMarkers(S.indOn.has('vw') ? S.vwMarkers : []); } catch (e) { /* older lib */ } }
  // let the chart-overlays module redraw Desk levels/gaps on the new chart
  try { window.dispatchEvent(new CustomEvent('sr:ind-visibility')); } catch (e) { /* old browser */ }
}
function renderChart() {
  const a = S.analysis; if (!a) return;
  const ce = $('candles'); if (!ce) return;
  if (!window.LightweightCharts) { chartError('Chart library did not load. Please refresh the page.'); return; }
  // Same stock + timeframe refresh: keep the user's zoom/pan (do not reset every minute).
  const renderKey = a.symbol + '|' + S.tf + '|' + S.ex;
  const keepRange = S.lastRenderKey === renderKey ? S.userRange : null;
  try {
    hideChartError();
    const LC = window.LightweightCharts, base = chartBase(), d = a.chart || {};
    const candles = cleanCandles(d.candles);
    clearCharts(); S.chartSeries = {};
    const c1 = LC.createChart(ce, { ...base, autoSize: true, height: 290 });
    S.chart = c1;
    const cs = c1.addCandlestickSeries({ upColor: '#1e7a40', downColor: '#b03030', borderUpColor: '#1e7a40', borderDownColor: '#b03030', wickUpColor: '#1e7a40', wickDownColor: '#b03030' });
    if (candles.length) cs.setData(candles);
    // v250 volume histogram overlay — own price scale, drawn in the bottom band
    S.volSeries = null;
    try {
      if (typeof c1.addHistogramSeries === 'function') {
        const vdata = candles.filter(c => c.volume != null).map(c => ({
          time: c.time, value: c.volume,
          color: c.close >= c.open ? 'rgba(14,203,129,.38)' : 'rgba(246,70,93,.38)'
        }));
        if (vdata.length) {
          const vs = c1.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
          vs.setData(vdata);
          try { c1.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } }); } catch (e2) { /* overlay scale */ }
          try { c1.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } }); } catch (e2) { /* older lib */ }
          S.volSeries = vs;
          S.chartSeries.vol = vs;
        }
      }
    } catch (e) { console.warn('volume overlay failed:', e && e.message); }
    // Vishwajeet buy/sell markers
    S.candleSeries = cs;
    S.lastCandle = candles.length ? { ...candles[candles.length - 1] } : null;
    S.liveKey = null; S.tickCount = 0; S.chartTf = S.tf;
    updateChartOhlc();
    S.vwSeries = cs;
    S.vwMarkers = (a.vishwajeet && a.vishwajeet.markers) || [];
    try { cs.setMarkers(S.indOn.has('vw') ? S.vwMarkers : []); } catch (e) { /* older lib */ }
    // live price line
    S.priceLine = null;
    try {
      if (isFinite(Number(a.price))) S.priceLine = cs.createPriceLine({ price: Number(a.price), color: '#1f3c7a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'LIVE' });
    } catch (e) { /* older lib */ }
    // signal badge above the chart
    const host = $('candles');
    if (host) {
      host.querySelectorAll('.ch-badge').forEach(x => x.remove());
      const v = a.vishwajeet;
      if (v) {
        const b = document.createElement('div');
        b.className = 'ch-badge ' + (v.signal === 'BUY' ? 'buy' : v.signal === 'SELL' ? 'sell' : 'wait');
        b.innerHTML = `<b>${esc(v.signal)}</b><span>${esc(v.strength)}</span>`;
        b.title = 'Signal strength (model score). This is not an accuracy %. The real backtest win-rate is shown in the card below.';
        host.appendChild(b);
      }
      if (a.live && candles.length < 2) {
        const n = document.createElement('div');
        n.className = 'ch-note';
        n.textContent = '● LIVE — ' + a.timeframeLabel + ' candles forming now, chart updates on every tick';
        host.appendChild(n);
      }
    }
    const main = (key, color, data, lineStyle) => {
      try {
        const s = c1.addLineSeries({ color, lineWidth: 1, lineStyle: lineStyle || 0 });
        const pts = cleanPoints(data);
        if (pts.length) s.setData(pts);
        S.chartSeries[key] = s;
      } catch (e) { console.warn('chart series failed:', key, e && e.message); }
    };
    main('ema20', '#4A9EFF', d.ema20);
    main('ema50', '#0000cc', d.ema50);
    main('ema200', '#D24DFF', d.ema200);
    main('bbUpper', '#5E6673', d.bbUpper, 2);
    main('bbLower', '#5E6673', d.bbLower, 2);
    main('supertrend', '#F0B90B', d.supertrend, 2);
    main('vwap', '#4A9EFF', d.vwap, 2);

    const makeSub = (id, defs) => {
      try {
        const el = $(id); if (!el) return;
        const c = LC.createChart(el, { ...base, width: el.clientWidth || 320, height: 90 });
        S.subCharts[id] = c;
        defs.forEach(x => {
          try {
            const s = c.addSeries ? c.addSeries(x.type, x.opts) : (x.type === 'hist' ? c.addHistogramSeries(x.opts) : c.addLineSeries(x.opts));
            const pts = cleanPoints(x.data, x.type === 'hist');
            if (pts.length) s.setData(pts);
            if (x.lines) x.lines.forEach(l => { try { s.createPriceLine(l); } catch (e2) { /* ignore */ } });
            S.chartSeries[x.key] = s;
          } catch (e) { console.warn('sub series failed:', x.key, e && e.message); }
        });
        c.timeScale().fitContent(); S.charts.push(c);
      } catch (e) { console.warn('subchart failed:', id, e && e.message); }
    };
    makeSub('subRsi', [{ key: 'rsi', type: 'line', opts: { color: '#2c5aa0', lineWidth: 1 }, data: d.rsi,
      lines: [{ price: 70, color: '#F6465D', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'OB' },
              { price: 30, color: '#0ECB81', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'OS' }] }]);
    makeSub('subMacd', [
      { key: 'macdHist', type: 'hist', opts: { color: '#2c5aa0', lineWidth: 1 }, data: d.macdHist },
      { key: 'macd', type: 'line', opts: { color: '#1f3c7a', lineWidth: 1 }, data: d.macd },
      { key: 'macdSignal', type: 'line', opts: { color: '#D24DFF', lineWidth: 1 }, data: d.macdSignal }
    ]);
    makeSub('subStoch', [
      { key: 'stochK', type: 'line', opts: { color: '#2c5aa0', lineWidth: 1 }, data: d.stochK },
      { key: 'stochD', type: 'line', opts: { color: '#1f3c7a', lineWidth: 1, lineStyle: 2 }, data: d.stochD }
    ]);
    makeSub('subObv', [{ key: 'obv', type: 'line', opts: { color: '#0ECB81', lineWidth: 1 }, data: d.obv }]);
    makeSub('subAdx', [{ key: 'adx', type: 'line', opts: { color: '#8a4a14', lineWidth: 1 }, data: d.adx,
      lines: [{ price: 25, color: '#787B86', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '25' }] }]);

    c1.timeScale().fitContent(); S.charts.push(c1);
    S.lastRenderKey = renderKey;
    S.mainChart = c1;
    /* v257: let decoupled chart overlays (Scenario Cone, Desk levels) redraw
       on the freshly created chart. */
    try { window.dispatchEvent(new CustomEvent('sr:chart-rendered', { detail: { symbol: S.sym, tf: S.tf } })); } catch (e) { /* old browser */ }
    if (keepRange) {
      // let the chart get its size first, then set the range (otherwise autoSize resets it)
      S.rangeLockedUntil = Date.now() + 1500;   // during this, do not treat auto-fit as a user range
      const token = (S.rangeToken = (S.rangeToken || 0) + 1);
      const restore = () => {
        if (S.rangeToken !== token || S.mainChart !== c1) return;
        try { c1.timeScale().setVisibleLogicalRange(keepRange); } catch (e) { /* ignore */ }
      };
      requestAnimationFrame(restore);
      setTimeout(restore, 250);
    }
    tvAttachChartTools(c1, cs);
    applyIndVisibility();
  } catch (e) {
    console.error('chart render failed', e);
    chartError('The chart could not be drawn. Tap Retry.');
    // retry by itself once - mostly it is a layout / 0-size issue
    if (!S.chartRetryAt || Date.now() - S.chartRetryAt > 3000) {
      S.chartRetryAt = Date.now();
      setTimeout(() => { if (S.analysis) renderChart(); }, 500);
    }
  }
}
/* ---------------- next-day trade plan (both directions) ---------------- */
function planFor(a) {
  if (a && a.tradePlan) { S.lastPlan = { symbol: a.symbol, plan: a.tradePlan }; return a.tradePlan; }
  if (a && S.lastPlan && S.lastPlan.symbol === a.symbol) return S.lastPlan.plan;
  return null;
}
function tradePlanHTML(p, compact) {
  if (!p) return '';
  const row = (k, v, c) => `<div class="tp-row"><span>${k}</span><b class="${c || ''}">${v}</b></div>`;
  const side = (key, title, sub, cls) => {
    const d = p[key];
    return `<div class="tp-col ${cls}">
      <div class="tp-col-h"><span>${title}</span><em>${sub}</em></div>
      ${row('Trigger', '₹' + fmt(d.trigger))}
      ${row('Target 1', '₹' + fmt(d.targets[0]) + ' (' + sg(d.fromPrice.t1) + '%)', 'up')}
      ${row('Target 2', '₹' + fmt(d.targets[1]) + ' (' + sg(d.fromPrice.t2) + '%)', 'up')}
      ${row('Target 3', '₹' + fmt(d.targets[2]) + ' (' + sg(d.fromPrice.t3) + '%)', 'up')}
      ${row('Stop-loss', '₹' + fmt(d.stop) + ' (' + sg(d.fromPrice.stop) + '%)', 'down')}
      ${row('Risk : Reward', '1 : ' + d.rr.toFixed(2))}
      <div class="tp-book">${esc(d.book)}</div>
    </div>`;
  };
  const biasCls = p.primary === 'UP' ? 'up' : p.primary === 'DOWN' ? 'down' : '';
  const head = compact ? '' : `<div class="tp-head">
      <div class="tp-name">NEXT-DAY TRADE PLAN <em>${esc(p.session)} · both directions</em></div>
      <div class="tp-bias ${biasCls}">Primary: ${esc(p.primary)} · News: ${esc(p.newsBias)}</div>
    </div>`;
  const grid = `<div class="tp-grid">
      ${side('up', 'IF PRICE BREAKS UP', 'buy above trigger', 'up')}
      ${side('down', 'IF PRICE BREAKS DOWN', 'sell / short below trigger', 'down')}
    </div>`;
  const sum = compact ? '' : `<div class="tp-sum">${(p.notes || []).map(n => `<div>• ${esc(n)}</div>`).join('')}</div>`;
  const disc = `<div class="tp-disc">${esc(p.disclaimer || '')}</div>`;
  return head + grid + sum + disc;
}
function renderTradePlan(a) {
  const box = $('tradePlan'); if (!box) return;
  const p = planFor(a);
  if (!p) { box.innerHTML = ''; box.style.display = 'none'; return; }
  box.style.display = '';
  box.innerHTML = tradePlanHTML(p, false);
}
function renderSpPlan(a) {
  const box = $('spPlan'); if (!box) return;
  const p = planFor(a);
  if (!p) { box.innerHTML = ''; box.style.display = 'none'; return; }
  box.style.display = '';
  box.innerHTML = `<div class="sp-h">NEXT-DAY TRADE PLAN <span class="sp-sub">${esc(p.session)} · both directions</span></div>` + tradePlanHTML(p, true);
}

function renderVishwajeet(a) {
  const box = $('vwCard'); if (!box) return;
  const v = a && a.vishwajeet;
  if (!v) { box.innerHTML = ''; box.className = 'vw-card'; return; }
  const cls = v.signal === 'BUY' ? 'buy' : v.signal === 'SELL' ? 'sell' : 'wait';
  const tgtCls = v.targetPct >= 0 ? 'up' : 'down';
  const factors = (v.factors || []).map(f => {
    const w = Math.max(4, Math.round(Math.abs(f.bias) * 100));
    const c = f.bias > 0 ? 'up' : f.bias < 0 ? 'down' : '';
    const b = f.bias > 0 ? '+' + f.bias.toFixed(2) : f.bias.toFixed(2);
    return `<div class="vw-f"><span class="n">${esc(f.name)}</span>
      <span class="bar2"><i class="${c}" style="width:${w}%"></i></span>
      <span class="b ${c}">${b}</span></div>`;
  }).join('');
  const bt = v.backtest || {};
  const pro = bt.pro || {};
  const btTxt = bt.winRate != null
    ? `real backtest <b>${bt.winRate}%</b> win (${bt.trades} trades)`
    : 'backtest: live bars, not available yet';
  const proTxt = pro.winRate != null
    ? ` · pro <b>${pro.winRate}%</b> (${pro.trades} trades, 1.5R)`
    : '';
  box.className = 'vw-card ' + cls;
  box.innerHTML = `<div class="vw-head">
      <div class="vw-name">★ VISHWAJEET INDICATOR <em>AI confluence</em></div>
      <div class="vw-conf" title="This is a real historical backtest — a 5-candle direction test and a 1.5R bracket test. No indicator can guarantee 90% profit; any such claim is false.">agreement <b>${v.agreement}%</b> · ${btTxt}${proTxt}</div>
    </div>
    <div class="vw-body">
      <div class="vw-signal">
        <div class="vw-sig">${esc(v.signal)}</div>
        <div class="vw-str">${esc(v.strength)} · score ${sg(v.score, 0)}</div>
      </div>
      <div class="vw-metrics">
        <div class="vw-m"><span>Entry</span><b>₹${fmt(v.entry)}</b></div>
        <div class="vw-m"><span>Target</span><b class="${tgtCls}">₹${fmt(v.target)} (${sg(v.targetPct)}%)</b></div>
        <div class="vw-m"><span>Stop loss</span><b class="down">₹${fmt(v.stop)}</b></div>
        <div class="vw-m"><span>Risk : Reward</span><b>1 : ${fmt(v.riskReward, 2)}</b></div>
      </div>
      <div class="vw-factors">${factors}</div>
    </div>
    <div class="vw-sum">${esc(v.summary)}</div>
    <div class="vw-disc">⚠ ${esc(v.disclaimer)}</div>`;
}
/* Today's target / tomorrow's plan + plain-English AI + Vishwajeet verdict */
function renderTvAiSummary(a) {
  const box = $('tvAiSum'); if (!box || !a) return;
  const v = a.vishwajeet || {};
  const p = planFor(a);
  const kv = (k, val, cls) => `<div class="ais-kv"><span>${k}</span><b class="${cls || ''}">${val}</b></div>`;
  const tgt = v.target != null ? v.target : a.target;
  const tgtPct = v.targetPct != null ? v.targetPct : a.targetPct;
  const stp = v.stop != null ? v.stop : a.stop;
  const ent = v.entry != null ? v.entry : a.price;
  const up = p && p.up, dn = p && p.down;
  const today = `<div class="ais-t">
    <h4>TODAY'S TARGET &amp; STOP LOSS <em class="${esc(a.direction)}">${esc(v.signal || a.direction || '—')} · ${esc(v.strength || '')}</em></h4>
    ${kv('Entry', '₹' + fmt(ent))}
    ${kv('Target', '₹' + fmt(tgt) + ' (' + sg(tgtPct) + '%)', cl(tgtPct))}
    ${kv('Stop loss', '₹' + fmt(stp), 'down')}
    ${kv('Risk : Reward', '1 : ' + fmt(v.riskReward != null ? v.riskReward : 1, 2))}
    ${kv('Support / Resistance', '₹' + fmt(a.support) + ' / ₹' + fmt(a.resistance))}
    ${kv('ATR 14 (daily swing)', fmt(a.atr))}
  </div>`;
  const next = `<div class="ais-t">
    <h4>TOMORROW · NEXT-DAY PLAN <em>${esc(p ? p.session : '')}</em></h4>
    ${p ? kv('If it breaks UP above', '₹' + fmt(up.trigger) + ' → T1 ₹' + fmt(up.targets[0]) + ' · SL ₹' + fmt(up.stop), 'up') +
         kv('If it breaks DOWN below', '₹' + fmt(dn.trigger) + ' → T1 ₹' + fmt(dn.targets[0]) + ' · SL ₹' + fmt(dn.stop), 'down') +
         kv('Primary bias', esc(p.primary) + ' · news ' + esc(p.newsBias || '—'), p.primary === 'UP' ? 'up' : p.primary === 'DOWN' ? 'down' : '') +
         kv('Next-day model target', '₹' + fmt(a.target) + ' (' + sg(a.targetPct) + '%)', cl(a.targetPct)) +
         kv('Next-day stop', '₹' + fmt(a.stop), 'down')
       : kv('Plan', '—')}
  </div>`;

  // AI-style plain English verdict built ONLY from real numbers above
  const where = [];
  if (a.ema20 != null) where.push((a.price > a.ema20 ? 'above' : 'below') + ' EMA 20 (' + fmt(a.ema20) + ')');
  if (a.ema50 != null) where.push((a.price > a.ema50 ? 'above' : 'below') + ' EMA 50 (' + fmt(a.ema50) + ')');
  if (a.ema200 != null) where.push((a.price > a.ema200 ? 'above' : 'below') + ' EMA 200 (' + fmt(a.ema200) + ')');
  const rsiNote = a.rsi == null ? '' : a.rsi >= 70 ? ' (overbought — pullback risk)' : a.rsi <= 30 ? ' (oversold — bounce possible)' : a.rsi >= 55 ? ' (strong zone)' : a.rsi <= 45 ? ' (weak zone)' : ' (neutral)';
  const sigWord = v.signal === 'BUY' ? 'a BUY setup' : v.signal === 'SELL' ? 'a SELL setup' : 'a WAIT / no-trade setup';
  const sentLbl = (a.sentiment && a.sentiment.label) || 'NEUTRAL';
  let verdict = `<b>${esc(a.name || a.symbol)}</b> is at <b>₹${fmt(a.price)}</b> (${sg(a.changePercent)}% today) and trading ${esc(where.join(', ') || 'near its averages')}. ` +
    `RSI (14) is <b>${fmt(a.rsi, 1)}</b>${rsiNote}. The Vishwajeet indicator shows ${sigWord} (${esc(v.strength || '—')}), model score ${a.score} of 100 → ${esc(a.direction)}. ` +
    `News sentiment: ${esc(sentLbl)}.`;
  const pats = (a.patterns || []).map(x => x.name).filter(Boolean);
  if (pats.length) verdict += ` Candle patterns in play: ${esc(pats.slice(0, 4).join(', '))}.`;
  if (v.signal === 'BUY') verdict += ` The setup stays valid while price holds above the stop-loss <b>₹${fmt(stp)}</b>; a decisive close below it would weaken the view.`;
  else if (v.signal === 'SELL') verdict += ` The bearish setup stays valid while price stays below <b>₹${fmt(stp)}</b>; a close above it would warn of a reversal.`;
  else verdict += ` No clear direction yet — a break above <b>₹${fmt(a.resistance)}</b> opens the upside case, a break below <b>₹${fmt(a.support)}</b> opens the downside case.`;
  const bt = v.backtest || {};
  if (bt.winRate != null) verdict += ` On this stock's own price history the same signal won <b>${bt.winRate}%</b> of ${bt.trades} trades — past performance, not a promise.`;
  verdict += ` ${esc(deskConsensusLine(a))}`;
  verdict += ` This is an indicator-based study, not a guarantee and not investment advice.`;

  box.innerHTML = `<div class="ais-grid">${today}${next}</div>
    <div class="ais-verdict"><b>AI + VISHWAJEET VERDICT</b><p>${verdict}</p></div>`;
}
function renderIndPanel(a) {
  const i = a.indicators || {}, box = $('indPanel'); if (!box) return;
  const item = (n, v) => `<div class="ind-i"><div class="n">${n}</div><div class="v">${v == null ? '—' : fmt(v)}</div></div>`;
  const c = a.confluence || 0;
  const color = c > 12 ? 'var(--grn)' : c < -12 ? 'var(--red)' : 'var(--org)';
  box.innerHTML = `<div class="pane-head"><span>Advanced indicators · confluence</span><span>${a.indicatorSignals ? a.indicatorSignals.length : 0} readings</span></div>
    <div class="ind-grid">
      ${item('EMA20', i.ema20)}${item('EMA50', i.ema50)}${item('EMA200', i.ema200)}${item('RSI 14', i.rsi)}
      ${item('MACD', i.macd)}${item('MACD signal', i.macdSignal)}${item('Supertrend', i.supertrend)}${item('ADX', i.adx)}
      ${item('Stoch K', i.stochK)}${item('BB upper', i.bbUpper)}${item('BB lower', i.bbLower)}${item('VWAP', i.vwap)}
    </div>
    <div class="conf"><i style="width:${(c + 100) / 2}%;background:${color}"></i></div>
    <div class="pills">${(a.indicatorSignals || []).map(s => `<span class="pill ${s.bias > 0 ? 'b' : s.bias < 0 ? 's' : ''}">${esc(s.name)}: ${esc(s.text)}</span>`).join('')}</div>`;
}
function renderPatternPane(a) {
  const box = $('patternPane'); if (!box) return;
  const list = a.candleHistory || [];
  box.innerHTML = `<div class="pane-head"><span>Candlestick patterns</span><span>${list.length} recent</span></div>
    <div class="pills">${list.map(p => `<span class="pill ${p.bias === 'bullish' ? 'b' : p.bias === 'bearish' ? 's' : ''}">${esc(String(p.time).slice(5))} · ${esc(p.name)}</span>`).join('') || '<span class="mut">—</span>'}</div>`;
}
function destroyDetailCharts() {
  const dead = new Set(S.dtCharts || []);
  (S.dtCharts || []).forEach(c => { try { c.remove(); } catch (e) { /* gone */ } });
  // also remove dead chart objects from S.charts, otherwise the list keeps growing slowly
  if (dead.size) S.charts = (S.charts || []).filter(c => !dead.has(c));
  S.dtCharts = [];
}
function renderDetailChart(a) {
  const ce = $('dtChart'), re = $('dtRsi'); if (!ce || !re || !window.LightweightCharts) return;
  try {
    destroyDetailCharts();
    const d = (a && a.chart) ? a.chart : {};
    const candles = cleanCandles(d.candles);
    if (!candles.length) return;
    const LC = window.LightweightCharts, base = chartBase();
    const c1 = LC.createChart(ce, { ...base, width: ce.clientWidth || 400, height: 210 });
    const cs = c1.addCandlestickSeries({ upColor: '#1e7a40', downColor: '#b03030', borderUpColor: '#1e7a40', borderDownColor: '#b03030', wickUpColor: '#1e7a40', wickDownColor: '#b03030' });
    const e1 = c1.addLineSeries({ color: '#2c5aa0', lineWidth: 1 }), e2 = c1.addLineSeries({ color: '#1f3c7a', lineWidth: 1 });
    const c2 = LC.createChart(re, { ...base, width: re.clientWidth || 400, height: 90 });
    const rs = c2.addLineSeries({ color: '#2c5aa0', lineWidth: 1 });
    cs.setData(candles);
    const ema20 = cleanPoints(d.ema20), ema50 = cleanPoints(d.ema50), rsi = cleanPoints(d.rsi);
    if (ema20.length) e1.setData(ema20);
    if (ema50.length) e2.setData(ema50);
    if (rsi.length) rs.setData(rsi);
    c1.timeScale().fitContent(); c2.timeScale().fitContent();
    S.charts.push(c1, c2); S.dtCharts.push(c1, c2);
  } catch (e) {
    console.warn('detail chart failed:', e && e.message);
    destroyDetailCharts();
  }
}

/* people + chat */
async function loadPeople(sym) {
  try {
    const d = await api('/api/people/' + encodeURIComponent(sym));
    if (S.sym !== sym) return;
    S.people = d; renderChatProfile();
  } catch (e) { /* optional */ }
}
function renderChatProfile() {
  const el = $('chatProfile');
  if (!el) return; // the profile header was removed
  const a = S.analysis, p = S.people;
  const name = a ? a.name : S.sym;
  el.innerHTML = `<div class="avatar">${esc(S.sym.slice(0, 1) || '•')}</div>
    <div><div class="cn">${esc(name || 'No stock selected')}</div><div class="cs">${p && p.people && p.people.length ? esc(p.people.map(x => x.role + ': ' + x.name).join(' · ')) : (S.sym ? 'NSE ' + esc(S.sym) : 'news feed')}</div></div>
    <div class="on">● online</div>`;
}
function addMsg(html, c) {
  const box = $('chatMessages'); if (!box) return null;
  const d = document.createElement('div'); d.className = 'msg' + (c ? ' ' + c : ''); d.innerHTML = html;
  box.appendChild(d);
  // keep chat to 80 messages - so the DOM does not fill up after hours
  while (box.children.length > 80) box.removeChild(box.firstElementChild);
  box.scrollTop = box.scrollHeight;
  return d;
}
function pushChat(n) {
  if (!n || !n.title) return;
  const c = n.tag === 'DANGER' ? 'DANGER' : n.tag === 'GOOD' ? 'GOOD' : n.tag === 'BAD' ? 'BAD' : '';
  addMsg(`<div class="mh"><b>${esc(n.tag || 'NEUTRAL')}</b> · ${esc(n.source || '')} · ${esc(tm(n.pubDate))}</div>
    <div class="mt"><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a></div>`, c);
}

/* ==================================================================
   AI DESK (inside Chart)
   Eight AI analysts from eight countries read every Indian stock
   (NSE / BSE) together with the Vishwajeet indicator, then answer
   one-tap questions: today, tomorrow, news, balance sheet, levels and
   the next 10 minutes. Everything comes from real numbers already on
   this device. It is a study, not a guarantee.
   ================================================================== */
const DESK = { sym: '', sig: '', postedSig: '', lastMsg: 0, timer: null, tf5: new Map(), postedPx: 0, lastDir: '' };
const DESK_COUNTRIES = [
  { c: 'India', f: '🇮🇳', focus: 'NSE/BSE structure', w: { vw: 0.5, news: 0.3, level: 0.2 } },
  { c: 'United States', f: '🇺🇸', focus: 'flows + momentum', w: { trend: 0.45, momentum: 0.35, ret: 0.2 } },
  { c: 'China', f: '🇨🇳', focus: 'supply chain + risk', w: { level: 0.4, ret: 0.3, news: 0.3 } },
  { c: 'Japan', f: '🇯🇵', focus: 'trend + precision', w: { trend: 0.6, momentum: 0.2, vol: 0.2 } },
  { c: 'Australia', f: '🇦🇺', focus: 'risk-on / risk-off', w: { ret: 0.4, vol: 0.3, momentum: 0.3 } },
  { c: 'Canada', f: '🇨🇦', focus: 'value + earnings', w: { fund: 0.5, trend: 0.25, level: 0.25 } },
  { c: 'Israel', f: '🇮🇱', focus: 'patterns + volatility', w: { momentum: 0.4, patterns: 0.3, vol: 0.3 } },
  { c: 'South Korea', f: '🇰🇷', focus: 'cycle + swing', w: { momentum: 0.35, ret: 0.35, trend: 0.3 } }
];
const deskClamp = (x, lo, hi) => Math.max(lo, Math.min(hi, isFinite(x) ? x : 0));
const numRow = arr => (arr || []).map(x => Number(String(x).replace(/[^\d.\-]/g, ''))).filter(x => isFinite(x));
function deskNewsList(a) { return (S.symNews && S.symNews.length ? S.symNews : ((a && a.news) || [])) || []; }
function deskNewsCounts(a) {
  const c = { g: 0, b: 0, d: 0, n: 0 };
  deskNewsList(a).forEach(x => { if (x.tag === 'GOOD') c.g++; else if (x.tag === 'BAD') c.b++; else if (x.tag === 'DANGER') c.d++; else c.n++; });
  return c;
}
function deskNewsLean(a) {
  const c = deskNewsCounts(a), tot = c.g + c.b + c.d + c.n;
  return tot ? deskClamp((c.g - c.b - c.d * 1.5) / Math.max(3, tot), -1, 1) : 0;
}
function deskHealth(f) {
  const an = f && f.annual, q = f && f.quarters;
  const np = numRow(an && an.rows && an.rows.netProfit), sl = numRow(an && an.rows && an.rows.sales);
  const npUp = np.length >= 2 && np[np.length - 1] > np[0];
  const slUp = sl.length >= 2 && sl[sl.length - 1] > sl[0];
  let t = 'AVERAGE', why = [];
  if (np.length >= 2) {
    if (npUp && slUp) { t = 'GOOD'; why = ['Profit growing', 'Sales growing']; }
    else if (!npUp && !slUp) { t = 'WEAK'; why = ['Profit falling', 'Sales falling']; }
    else why = [npUp ? 'Profit up' : 'Profit down', slUp ? 'Sales up' : 'Sales down'];
  }
  if (q && q.trend) {
    if (q.trend.status === 'PROFIT') why.push('Latest quarter in profit');
    if (q.trend.status === 'LOSS') { why.push('Latest quarter in loss'); if (t === 'GOOD') t = 'AVERAGE'; }
  }
  return { t, why };
}
function deskFundLean(f) {
  if (!f) return 0;
  let n = 0, s = 0;
  const np = numRow(f.annual && f.annual.rows && f.annual.rows.netProfit);
  const sl = numRow(f.annual && f.annual.rows && f.annual.rows.sales);
  const br = numRow(f.balance && f.balance.rows && f.balance.rows.borrowings);
  if (np.length >= 2) { s += np[np.length - 1] > np[0] ? 1 : np[np.length - 1] < np[0] ? -1 : 0; n++; }
  if (sl.length >= 2) { s += sl[sl.length - 1] > sl[0] ? 1 : sl[sl.length - 1] < sl[0] ? -1 : 0; n++; }
  if (br.length >= 2) { s += br[br.length - 1] < br[0] ? 1 : br[br.length - 1] > br[0] ? -1 : 0; n++; }
  if (f.quarters && f.quarters.trend) { s += f.quarters.trend.status === 'PROFIT' ? 0.6 : f.quarters.trend.status === 'LOSS' ? -0.6 : 0; n++; }
  return n ? deskClamp(s / n, -1, 1) : 0;
}
function deskPatternLean(a) {
  const list = (a.candleHistory || []).slice(0, 6);
  if (!list.length) return 0;
  const sc = list.reduce((s, p) => s + (p.bias === 'bullish' ? 1 : p.bias === 'bearish' ? -1 : 0), 0);
  return deskClamp(sc / list.length, -1, 1);
}
function deskFactors(a) {
  const v = a.vishwajeet || {}, px = Number(a.price) || 0;
  const emas = [a.ema20, a.ema50, a.ema200].filter(x => x != null && isFinite(x));
  const above = emas.filter(e => px > e).length;
  const trend = emas.length ? (above / emas.length) * 2 - 1 : 0;
  const momentum = a.rsi == null ? 0 : deskClamp((a.rsi - 50) / 22, -1, 1);
  const rng = (a.support != null && a.resistance != null && a.resistance > a.support) ? a.resistance - a.support : 0;
  const level = rng ? deskClamp(((px - a.support) / rng) * 2 - 1, -1, 1) : 0;
  const ret5 = (a.returns && a.returns.d5) || 0, ret20 = (a.returns && a.returns.d20) || 0;
  const ret = deskClamp(ret5 / 5 + ret20 / 12, -1, 1);
  const vw = v.score != null ? deskClamp(v.score / 55, -1, 1) : 0;
  const news = deskNewsLean(a);
  const fund = deskFundLean(S.tvFund && S.tvFundSym === a.symbol ? S.tvFund : null);
  const atrPct = (a.atr && px) ? (a.atr / px) * 100 : null;
  const vol = atrPct == null ? 0 : deskClamp(-(atrPct - 1.8) / 3, -1, 1);
  const patterns = deskPatternLean(a);
  return { f: { trend, momentum, vw, news, fund, level, ret, vol, patterns },
    ctx: { px, above, emas: emas.length, news: deskNewsCounts(a), atrPct, v, ret5, ret20 } };
}
function deskFactorText(k, a, ctx) {
  const v = ctx.v || {};
  if (k === 'trend') return ctx.emas ? `Price is ${ctx.above > ctx.emas / 2 ? 'above' : 'below'} ${ctx.above}/${ctx.emas} key EMAs (20/50/200).` : 'EMA data still loading.';
  if (k === 'momentum') return a.rsi == null ? 'RSI still loading.' : `RSI 14 is ${fmt(a.rsi, 1)} — ${a.rsi >= 70 ? 'overbought, pullback risk' : a.rsi <= 30 ? 'oversold, bounce zone' : a.rsi >= 55 ? 'strong zone' : a.rsi <= 45 ? 'weak zone' : 'neutral'}.`;
  if (k === 'vw') return `Vishwajeet: ${v.signal || 'WAIT'} · ${v.strength || '—'}${v.agreement != null ? ' (agreement ' + v.agreement + '%)' : ''}.`;
  if (k === 'news') { const c = ctx.news; return `News: ${c.g} good, ${c.b} bad, ${c.d} danger.`; }
  if (k === 'fund') { const f = S.tvFund && S.tvFundSym === a.symbol ? S.tvFund : null; return f ? `Company health: ${deskHealth(f).t}.` : 'Fundamentals loading…'; }
  if (k === 'level') return `Support ₹${fmt(a.support)} · resistance ₹${fmt(a.resistance)}.`;
  if (k === 'ret') return `5-day ${sg(ctx.ret5)}% · 20-day ${sg(ctx.ret20)}%.`;
  if (k === 'vol') return ctx.atrPct == null ? 'ATR loading.' : `ATR is ${ctx.atrPct.toFixed(2)}% of price (${ctx.atrPct > 3 ? 'high' : ctx.atrPct > 1.5 ? 'normal' : 'low'} swing).`;
  if (k === 'patterns') { const p = (a.candleHistory || []).slice(0, 2).map(x => x.name).filter(Boolean); return p.length ? 'Recent candles: ' + p.join(', ') + '.' : 'No strong candle pattern right now.'; }
  return '';
}
function deskRows(a) {
  const { f, ctx } = deskFactors(a);
  return DESK_COUNTRIES.map(co => {
    let sum = 0, wsum = 0, domKey = '', domVal = -1;
    for (const k of Object.keys(co.w)) {
      const w = co.w[k], fv = f[k];
      if (fv == null) continue;
      sum += w * fv; wsum += Math.abs(w);
      const val = Math.abs(fv * w);
      if (val > domVal) { domVal = val; domKey = k; }
    }
    const lean = wsum ? deskClamp(sum / wsum, -1, 1) : 0;
    const stance = lean > 0.16 ? 'BULLISH' : lean < -0.16 ? 'BEARISH' : 'NEUTRAL';
    return { ...co, lean, stance, reason: deskFactorText(domKey, a, ctx) };
  });
}
function deskConsensus(rows) {
  const avg = rows.length ? rows.reduce((s, r) => s + r.lean, 0) / rows.length : 0;
  const b = rows.filter(r => r.stance === 'BULLISH').length;
  const d = rows.filter(r => r.stance === 'BEARISH').length;
  const n = rows.length - b - d;
  const label = avg > 0.35 ? 'STRONG BULLISH' : avg > 0.12 ? 'BULLISH' : avg < -0.35 ? 'STRONG BEARISH' : avg < -0.12 ? 'BEARISH' : 'MIXED / RANGE';
  return { avg, b, d, n, label };
}
function deskConsensusLine(a) {
  try {
    const rows = deskRows(a), c = deskConsensus(rows);
    return `AI desk (${rows.length} countries): ${c.b} bullish · ${c.n} neutral · ${c.d} bearish → ${c.label}.`;
  } catch (e) { return ''; }
}
function deskMsg(title, body, cls) {
  const t = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return addMsg(`<div class="mh"><b>${title}</b> · ${t}</div>${body}`, cls || 'ai');
}
function deskVerdictHTML(a, cons) {
  const v = a.vishwajeet || {};
  const sig = v.signal || 'WAIT';
  const up = cons.avg > 0.12, down = cons.avg < -0.12;
  let line;
  if (sig === 'BUY' && up) line = 'Both point up: Vishwajeet is BUY and the AI desk leans up. The bullish case stays valid above the stop-loss.';
  else if (sig === 'SELL' && down) line = 'Both point down: Vishwajeet is SELL and the AI desk leans down. The bearish case stays valid below the stop-loss.';
  else if (sig === 'BUY' && down) line = 'They disagree: Vishwajeet says BUY but the AI desk leans down. Do not chase — wait for a close above resistance or a pullback to support.';
  else if (sig === 'SELL' && up) line = 'They disagree: Vishwajeet says SELL but the AI desk leans up. Avoid fresh shorts until price rejects resistance.';
  else if (up) line = 'Vishwajeet has no trade yet, but the AI desk leans up. Watch a break above resistance for the upside case.';
  else if (down) line = 'Vishwajeet has no trade yet, but the AI desk leans down. Watch support; a break below opens the downside case.';
  else line = 'Both are neutral: no clear direction yet. Wait for a range break.';
  const t = v.target != null ? v.target : a.target, tp = v.targetPct != null ? v.targetPct : a.targetPct, st = v.stop != null ? v.stop : a.stop;
  return `<div class="mt"><b>${line}</b></div>
    <div class="desk-kv">
      <span>Vishwajeet</span><b class="${sig === 'BUY' ? 'up' : sig === 'SELL' ? 'down' : ''}">${esc(sig)} · ${esc(v.strength || '—')}</b>
      <span>AI desk</span><b class="${cons.avg > 0 ? 'up' : cons.avg < 0 ? 'down' : ''}">${cons.label}</b>
      <span>Target / stop</span><b>₹${fmt(t)} (${sg(tp)}%) · SL ₹${fmt(st)}</b>
    </div>`;
}
function deskBrief(a) {
  if (!a || !a.symbol) return;
  DESK.sym = a.symbol;
  const box = $('chatMessages'); if (box) box.innerHTML = '';
  const rows = deskRows(a), cons = deskConsensus(rows);
  const head = `<div class="mh"><b>AI DESK</b> · ${esc(a.symbol)} ${esc(a.exchange || 'NSE')} · ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}</div>
    <div class="mt"><b>${esc(a.name || a.symbol)}</b> at <b>₹${fmt(a.price)}</b> (${sg(a.changePercent)}%). Eight AI desks from eight countries are reading this Indian stock with the Vishwajeet indicator.</div>`;
  const grid = `<div class="desk-grid">${rows.map(r => `<div class="desk-row ${r.stance === 'BULLISH' ? 'b' : r.stance === 'BEARISH' ? 'd' : 'n'}">
      <span class="df">${r.f}</span><b>${esc(r.c)}</b><i class="dst">${r.stance}</i><em>${esc(r.reason)}</em></div>`).join('')}</div>
    <div class="desk-cons">Consensus: <b>${cons.b} bullish · ${cons.n} neutral · ${cons.d} bearish</b> → <b>${cons.label}</b></div>`;
  addMsg(head + grid, 'ai desk');
  addMsg(`<div class="mh"><b>AI + VISHWAJEET</b> · combined verdict</div>${deskVerdictHTML(a, cons)}`, 'ai');
  addMsg(`<div class="mt">Tap a chip below or ask me anything: <b>news</b>, <b>balance sheet</b>, <b>today</b>, <b>tomorrow</b>, <b>next 10 minutes</b>, <b>stop-loss</b>…</div>`, 'sys');
  DESK.sig = deskSig(a); DESK.postedSig = DESK.sig; DESK.lastMsg = Date.now();
  deskLive(a);
}
function deskSig(a) {
  const v = a.vishwajeet || {};
  return [a.symbol, Math.round((a.changePercent || 0) * 2), Math.round(a.rsi || 0), v.signal || a.direction || '', Math.round(v.targetPct || a.targetPct || 0)].join('|');
}
function deskLive(a) {
  if (!a) return;
  const sub = $('deskHeadSub');
  if (sub) sub.textContent = `${a.symbol} · ₹${fmt(a.price)} · ${(a.vishwajeet || {}).signal || a.direction || '—'}`;
  if (typeof deskStripRefresh === 'function') deskStripRefresh();
}

/* freshest analysis state for the open desk symbol (live tick preferred) */
function deskLiveState() {
  const a = S.analysis;
  if (!a || !DESK.sym || DESK.sym !== a.symbol) return null;
  if (S.live && S.live.symbol === DESK.sym && S.live.ex === (a.exchange || 'NSE')) {
    return {
      symbol: a.symbol, exchange: a.exchange || 'NSE', name: a.name,
      price: S.live.price,
      changePercent: (S.live.changePercent != null && isFinite(S.live.changePercent)) ? S.live.changePercent : a.changePercent,
      rsi: a.rsi,
      v: a.vishwajeet || {},
      open: S.live.open, high: S.live.high, low: S.live.low,
      hasLive: true
    };
  }
  return a;
}
/* refresh the strip under the chat head on every market tick - zero lag */
function deskStripRefresh() {
  const el = $('deskLiveStrip');
  if (!el) return;
  const a = deskLiveState();
  if (!a) {
    const d = el.querySelector('.dls-dot');
    if (d) d.classList.add('off');
    const t = $('deskLiveTxt');
    if (t) t.textContent = 'AI desk: open a stock on the chart';
    return;
  }
  const px = (a.price != null && isFinite(Number(a.price))) ? Number(a.price) : null;
  let txt = a.symbol + ' · ';
  if (px != null) txt += '₹' + fmt(px) + (Number.isFinite(a.changePercent) ? ' (' + sg(a.changePercent) + ' ' + fmt(a.changePercent) + '%)' : '');
  const t = $('deskLiveTxt');
  if (t && t.textContent !== txt) t.textContent = txt;
  const nt = new Date().toLocaleTimeString('en-IN', { hour12: false });
  const tm = $('deskLiveTime');
  if (tm && tm.textContent !== nt) tm.textContent = nt;
  const d = el.querySelector('.dls-dot');
  if (d) d.classList.remove('off');
}
function deskOnAnalysis(a) {
  try {
    if (!a || !a.symbol) return;
    if (DESK.sym !== a.symbol) deskBrief(a);
    else deskLive(a);
  } catch (e) { /* the desk must never break the chart */ }
}
function deskOpenSymbol(sym) {
  if (!sym || DESK.sym === sym) return;
  DESK.sym = ''; DESK.sig = ''; DESK.postedSig = ''; DESK.lastMsg = 0;
  DESK.postedPx = 0; DESK.lastDir = '';
  const box = $('chatMessages'); if (box) box.innerHTML = '';
  deskMsg('AI DESK', `<div class="mt">Reading <b>${esc(sym)}</b> with 8 country analysts + the Vishwajeet indicator…</div>`, 'ai');
  if (document.body.dataset.view === 'chart') openDeskTab();
}
function deskHeartbeat() {
  /* zero-lag strip refresh on every tick */
  deskStripRefresh();
  if (document.body.dataset.view !== 'chart') return;
  const a = deskLiveState();
  if (!a || !DESK.sym || DESK.sym !== a.symbol) return;
  const px = (a.price != null && isFinite(Number(a.price))) ? Number(a.price) : 0;
  const pct = Number.isFinite(a.changePercent) ? a.changePercent : 0;
  const sig = [a.symbol, +px.toFixed(1), +pct.toFixed(1), (a.rsi || 0).toFixed(1), (a.vishwajeet || {}).signal || ''];
  const sigKey = sig.join('|');
  const lastPx = DESK.postedPx || px;
  const stepPct = lastPx ? (Math.abs(px - lastPx) / Math.max(1, Math.abs(lastPx))) * 100 : Infinity;
  const dir = pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'flat';
  const dirChanged = dir !== DESK.lastDir;
  if (stepPct >= 0.5 || dirChanged || sigKey !== DESK.postedSig) {
    DESK.postedSig = sigKey; DESK.postedPx = px; DESK.lastDir = dir;
  }
  // push a chat message only on a meaningful change (price step or flip), min gap 1.2 s
  if ((stepPct >= 0.5 || dirChanged || sigKey !== DESK.postedSig) && Date.now() - DESK.lastMsg > 1200) {
    DESK.lastMsg = Date.now();
    const v = a.vishwajeet || {};
    deskMsg('LIVE UPDATE', `<div class="mt"><b>${esc(a.symbol)}</b> ₹${fmt(px)} <span class="${cl(pct)}">${sg(pct)} ${fmt(pct)}%</span> · RSI ${fmt(a.rsi, 1)} · Vishwajeet <b>${esc(v.signal || a.direction || '—')}</b>. Still watching with you.</div>`, 'ai');
  }
}
function openDeskTab() {
  const tab = document.querySelector('#tvRTabs button[data-r="chat"]');
  if (tab) tab.click();
  if (window.innerWidth <= 760) {
    const t = $('terminal');
    if (t && !t.classList.contains('dock-chat')) {
      t.classList.add('dock-chat');
      const dc = $('dockChatBtn'); if (dc) dc.classList.add('on');
    }
  }
}
function deskKindOf(t) {
  const s = ' ' + String(t || '').toLowerCase() + ' ';
  if (/\b(news|headline|headlines|article|khabar|khabrein)\b/.test(s)) return 'news';
  if (/\b(balance|sheet|fundamental|fundamentals|profit|debt|borrow|borrowing|results?|quarter|quarterly|earnings?|p\/?e|dividend|health)\b/.test(s)) return 'fund';
  if (/\b(10\s*min|ten\s*min|10\s*minutes?|intraday|scalp|scalping|next\s*minutes?)\b/.test(s)) return 'm10';
  if (/\b(tomorrow|next\s*day|kal)\b/.test(s)) return 'tomorrow';
  if (/\b(today|aaj|abhi|now|current)\b/.test(s)) return 'today';
  if (/\b(buy|sell|hold|entry|exit|verdict|signal|kharid|bech)\b/.test(s)) return 'verdict';
  if (/\b(stop|stop-?loss|target|level|levels|support|resistance|sl)\b/.test(s)) return 'levels';
  if (/\b(why|reason|reasons|kyun|kyu)\b/.test(s)) return 'why';
  return '';
}
function deskToday(a) {
  const v = a.vishwajeet || {}, vwap = (a.indicators || {}).vwap;
  const cs = ((a.chart || {}).candles || []);
  const last = cs[cs.length - 1] || {}, prev = cs[cs.length - 2] || {};
  const hasOHLC = [last.open, last.high, last.low].every(x => x != null && isFinite(x));
  return `<div class="mt"><b>TODAY · ${esc(a.symbol)}</b> ₹${fmt(a.price)} <span class="${cl(a.changePercent)}">${sg(a.changePercent)}%</span></div>
    <div class="desk-kv">
      ${hasOHLC ? `<span>Day range</span><b>₹${fmt(last.low)} – ₹${fmt(last.high)} (open ₹${fmt(last.open)})</b>` : ''}
      ${prev.close != null ? `<span>Prev close</span><b>₹${fmt(prev.close)}</b>` : ''}
      ${vwap != null ? `<span>VWAP</span><b>₹${fmt(vwap)} (price ${a.price > vwap ? 'above' : 'below'})</b>` : ''}
      <span>RSI 14</span><b>${fmt(a.rsi, 1)}</b>
      <span>Vishwajeet</span><b class="${v.signal === 'BUY' ? 'up' : v.signal === 'SELL' ? 'down' : ''}">${esc(v.signal || 'WAIT')} · ${esc(v.strength || '')}</b>
      <span>Today target</span><b>₹${fmt(v.target != null ? v.target : a.target)} (${sg(v.targetPct != null ? v.targetPct : a.targetPct)}%)</b>
      <span>Stop-loss</span><b class="down">₹${fmt(v.stop != null ? v.stop : a.stop)}</b>
      <span>Support / resistance</span><b>₹${fmt(a.support)} / ₹${fmt(a.resistance)}</b>
    </div>
    <div class="mt desk-note">Read: ${esc(a.direction || '')} bias, score ${a.score == null ? '—' : a.score}/100. ${a.price > a.resistance ? 'Price is above resistance — momentum can continue.' : a.price < a.support ? 'Price is below support — be careful with fresh buying.' : 'Price is inside the range; wait for a break.'}</div>`;
}
function deskTomorrow(a) {
  const p = planFor(a), v = a.vishwajeet || {};
  if (!p) return `<div class="mt">Next-day plan is not ready yet for ${esc(a.symbol)}. Model target is ₹${fmt(a.target)} (${sg(a.targetPct)}%) with stop ₹${fmt(a.stop)}.</div>`;
  const up = p.up, dn = p.down;
  return `<div class="mt"><b>TOMORROW · next session plan</b> · ${esc(p.session || '')}</div>
    <div class="desk-kv">
      <span>Primary bias</span><b class="${p.primary === 'UP' ? 'up' : p.primary === 'DOWN' ? 'down' : ''}">${esc(p.primary)} · news ${esc(p.newsBias || '—')}</b>
      <span>If it breaks UP above</span><b class="up">₹${fmt(up.trigger)} → T1 ₹${fmt(up.targets[0])} · T2 ₹${fmt(up.targets[1])} · SL ₹${fmt(up.stop)}</b>
      <span>If it breaks DOWN below</span><b class="down">₹${fmt(dn.trigger)} → T1 ₹${fmt(dn.targets[0])} · T2 ₹${fmt(dn.targets[1])} · SL ₹${fmt(dn.stop)}</b>
      <span>Next-day target</span><b>₹${fmt(a.target)} (${sg(a.targetPct)}%)</b>
      <span>Next-day stop</span><b class="down">₹${fmt(a.stop)}</b>
      <span>Vishwajeet</span><b>${esc(v.signal || 'WAIT')} · ${esc(v.strength || '')}</b>
    </div>
    <div class="mt desk-note">Trade only the side the price actually breaks, and keep the stop.</div>`;
}
async function deskNews(a) {
  if (!(S.symNews && S.symNews.length)) { try { await refreshNews(); } catch (e) { /* ignore */ } }
  const list = deskNewsList(a).slice().sort((x, y) => (Date.parse(y.pubDate) || 0) - (Date.parse(x.pubDate) || 0));
  const c = deskNewsCounts(a);
  if (!list.length) return `<div class="mt">No company news found right now for <b>${esc(a.symbol)}</b>. Try the exchange news or ask again in a minute.</div>`;
  return `<div class="mt"><b>NEWS · ${esc(a.symbol)}</b> · ${c.g} good, ${c.b} bad, ${c.d} danger</div>
    <div class="desk-news">${list.slice(0, 6).map(n => `<a href="${esc(n.link)}" target="_blank" rel="noopener"><span class="tag ${esc(n.tag || 'NEUTRAL')}">${esc(n.tag || 'NEUTRAL')}</span> ${esc(n.title)} <em>${esc(n.source || '')} · ${esc(tm(n.pubDate))}</em></a>`).join('')}</div>
    <div class="mt desk-note">News read: ${c.d ? 'danger news is present — avoid fresh buying until it clears.' : c.g > c.b ? 'more good news than bad.' : c.b > c.g ? 'more bad news than good.' : 'mixed / neutral.'}</div>`;
}
async function deskFund(a) {
  if (S.tvFundSym !== a.symbol) { try { await loadTvFund(); } catch (e) { /* ignore */ } }
  const f = S.tvFund;
  if (!f || S.tvFundSym !== a.symbol) return `<div class="mt">Fundamentals for ${esc(a.symbol)} could not be loaded right now. Try the Fundamentals tab or ask again.</div>`;
  const h = deskHealth(f), q = f.quarters, an = f.annual, bs = f.balance, ds = f.dividendSummary || {};
  const np = numRow(an && an.rows && an.rows.netProfit), sl = numRow(an && an.rows && an.rows.sales), br = numRow(bs && bs.rows && bs.rows.borrowings);
  const kv = [];
  if (q && q.trend) kv.push(`<span>Latest quarter</span><b>${esc(q.trend.status || '—')} · QoQ ${q.trend.qoq == null ? '—' : sg(q.trend.qoq) + '%'} · YoY ${q.trend.yoy == null ? '—' : sg(q.trend.yoy) + '%'}</b>`);
  if (np.length >= 2) kv.push(`<span>Net profit ${np.length} yr</span><b class="${np[np.length - 1] >= np[0] ? 'up' : 'down'}">₹${fmt(np[0], 0)} Cr → ₹${fmt(np[np.length - 1], 0)} Cr</b>`);
  if (sl.length >= 2) kv.push(`<span>Sales ${sl.length} yr</span><b class="${sl[sl.length - 1] >= sl[0] ? 'up' : 'down'}">₹${fmt(sl[0], 0)} Cr → ₹${fmt(sl[sl.length - 1], 0)} Cr</b>`);
  if (br.length >= 2) kv.push(`<span>Borrowings</span><b class="${br[br.length - 1] <= br[0] ? 'up' : 'down'}">₹${fmt(br[0], 0)} Cr → ₹${fmt(br[br.length - 1], 0)} Cr</b>`);
  if (ds.latestTotal != null) kv.push(`<span>Dividend</span><b>₹${ds.latestTotal}/share (${esc(ds.latestYear || '')})${ds.yieldPct != null ? ' · yield ' + ds.yieldPct + '%' : ''}</b>`);
  if (f.marketCap) kv.push(`<span>Market cap</span><b>${esc(String(f.marketCap))}</b>`);
  const k = f.key || {};
  ['Stock P/E', 'ROE', 'Debt to equity', 'Book Value', 'OPM'].forEach(x => { if (k[x] != null) kv.push(`<span>${esc(x)}</span><b>${esc(String(k[x]))}</b>`); });
  return `<div class="mt"><b>BALANCE SHEET &amp; RESULTS · ${esc(f.name || a.symbol)}</b></div>
    <div class="desk-kv">${kv.join('')}</div>
    <div class="desk-health ${h.t === 'GOOD' ? 'up' : h.t === 'WEAK' ? 'down' : ''}"><b>Company health: ${h.t}</b><span>${esc(h.why.join(' · '))}</span></div>
    <div class="mt desk-note">Source: ${esc(f.source || 'Screener.in + Yahoo Finance')}. Fundamentals are a snapshot (cached up to 12 hours), not a guarantee.</div>`;
}
async function deskTenMin(a) {
  const key = a.symbol, hit = DESK.tf5.get(key);
  let a5 = (hit && Date.now() - hit.t < 45000) ? hit.v : null;
  if (!a5) {
    try { a5 = await api('/api/analysis/' + encodeURIComponent(key) + '?tf=5m', { timeout: 12000 }); DESK.tf5.set(key, { t: Date.now(), v: a5 }); } catch (e) { a5 = null; }
  }
  if (!a5) return `<div class="mt">The 5-minute feed is not answering right now. Main read: price ₹${fmt(a.price)}, RSI ${fmt(a.rsi, 1)}, Vishwajeet ${esc((a.vishwajeet || {}).signal || 'WAIT')}. Watch support ₹${fmt(a.support)} and resistance ₹${fmt(a.resistance)}.</div>`;
  const cs = ((a5.chart || {}).candles || []).slice(-30);
  if (!cs.length) return `<div class="mt">No 5-minute candles came back for ${esc(key)}. Try again in a moment.</div>`;
  const last = cs[cs.length - 1], recent = cs.slice(-6);
  const hi = Math.max(...recent.map(c => c.high)), lo = Math.min(...recent.map(c => c.low));
  const v = a5.vishwajeet || {}, px = a5.price;
  const bias = px > (a5.ema20 || px) && (a5.rsi || 50) >= 50 ? 'UP' : px < (a5.ema20 || px) && (a5.rsi || 50) < 50 ? 'DOWN' : 'SIDEWAYS';
  const moved = cs.length >= 4 ? ((last.close - cs[cs.length - 4].close) / cs[cs.length - 4].close) * 100 : 0;
  return `<div class="mt"><b>NEXT 10 MINUTES · ${esc(key)} (5-minute candles)</b></div>
    <div class="desk-kv">
      <span>Short bias</span><b class="${bias === 'UP' ? 'up' : bias === 'DOWN' ? 'down' : ''}">${bias}</b>
      <span>Price / EMA20</span><b>₹${fmt(px)} / ₹${fmt(a5.ema20)}</b>
      <span>RSI 14</span><b>${fmt(a5.rsi, 1)}</b>
      <span>Last 15 min move</span><b class="${cl(moved)}">${sg(moved)}%</b>
      <span>Micro range</span><b>₹${fmt(lo)} – ₹${fmt(hi)}</b>
      <span>5m ATR (speed)</span><b>₹${fmt(a5.atr)}</b>
      <span>Vishwajeet</span><b>${esc(v.signal || 'WAIT')} · ${esc(v.strength || '')}</b>
    </div>
    <div class="mt desk-note">For the next 10 minutes: ${bias === 'UP' ? `bias is up while price holds above ₹${fmt(lo)}; a break above ₹${fmt(hi)} can extend, losing ₹${fmt(lo)} flips it down.` : bias === 'DOWN' ? `bias is down while price stays below ₹${fmt(hi)}; a break below ₹${fmt(lo)} can extend, reclaiming ₹${fmt(hi)} flips it up.` : `price is sideways in ₹${fmt(lo)}–₹${fmt(hi)}; trade the break, not the middle.`} This is an indicator read, not a promise.</div>`;
}
function deskLevels(a) {
  const v = a.vishwajeet || {}, p = planFor(a);
  return `<div class="mt"><b>LEVELS · ${esc(a.symbol)}</b></div>
    <div class="desk-kv">
      <span>Support / resistance</span><b>₹${fmt(a.support)} / ₹${fmt(a.resistance)}</b>
      <span>Today target / stop</span><b>₹${fmt(v.target != null ? v.target : a.target)} / ₹${fmt(v.stop != null ? v.stop : a.stop)}</b>
      <span>Vishwajeet entry</span><b>₹${fmt(v.entry)}</b>
      ${p ? `<span>Next-day up trigger</span><b>₹${fmt(p.up.trigger)} (T1 ₹${fmt(p.up.targets[0])})</b><span>Next-day down trigger</span><b>₹${fmt(p.down.trigger)} (T1 ₹${fmt(p.down.targets[0])})</b>` : ''}
      <span>ATR 14</span><b>₹${fmt(a.atr)}</b>
    </div>
    <div class="mt desk-note">Below support the read weakens; above resistance it strengthens. Always keep the stop.</div>`;
}
function deskWhy(a) {
  const v = a.vishwajeet || {};
  return `<div class="mt"><b>WHY · ${esc(a.symbol)}</b></div>
    <div class="desk-news">${(a.reasons || []).slice(0, 5).map(r => `<div>• ${esc(r)}</div>`).join('') || '<div>No reasons yet.</div>'}</div>
    ${v.summary ? `<div class="mt desk-note"><b>Vishwajeet:</b> ${esc(v.summary)}</div>` : ''}
    <div class="mt desk-note">${esc(deskConsensusLine(a))}</div>`;
}
function deskVerdict(a) {
  const rows = deskRows(a), cons = deskConsensus(rows);
  return deskVerdictHTML(a, cons);
}
function deskGeneral(a) {
  const v = a.vishwajeet || {};
  return `<div class="mt"><b>${esc(a.symbol)}</b> ₹${fmt(a.price)} (${sg(a.changePercent)}%) · RSI ${fmt(a.rsi, 1)} · Vishwajeet <b>${esc(v.signal || 'WAIT')}</b> · target ₹${fmt(v.target != null ? v.target : a.target)} · stop ₹${fmt(v.stop != null ? v.stop : a.stop)}.</div>
    <div class="mt desk-note">${esc(deskConsensusLine(a))} Ask: news · balance sheet · today · tomorrow · next 10 minutes · levels.</div>`;
}
async function deskAnswer(kind, label) {
  const a = S.analysis;
  if (!a) { deskMsg('AI DESK', '<div class="mt">Open a stock on the chart first, then ask me.</div>', 'sys'); return; }
  if (label) addMsg(`<div class="mh">YOU</div><div class="mt">${esc(label)}</div>`, 'me');
  const think = addMsg('<div class="mh"><b>AI DESK</b></div><div class="mt">Checking the live numbers…</div>', 'ai');
  let body = '', title = 'AI DESK';
  try {
    if (kind === 'today') { title = 'TODAY'; body = deskToday(a); }
    else if (kind === 'tomorrow') { title = 'TOMORROW'; body = deskTomorrow(a); }
    else if (kind === 'm10') { title = 'NEXT 10 MINUTES'; body = await deskTenMin(a); }
    else if (kind === 'news') { title = 'NEWS'; body = await deskNews(a); }
    else if (kind === 'fund') { title = 'BALANCE SHEET'; body = await deskFund(a); }
    else if (kind === 'levels') { title = 'LEVELS'; body = deskLevels(a); }
    else if (kind === 'why') { title = 'WHY'; body = deskWhy(a); }
    else if (kind === 'verdict') { title = 'AI + VISHWAJEET'; body = deskVerdict(a); }
    else { body = deskGeneral(a); }
  } catch (e) {
    body = `<div class="mt">I could not read that right now: ${esc(e.message || 'error')}. Try again.</div>`;
  }
  if (think && think.parentNode) think.parentNode.removeChild(think);
  DESK.lastMsg = Date.now();
  deskMsg(title, body, 'ai');
}
function initChat() {
  const box = $('chatMessages'); if (!box) return;
  box.innerHTML = '';
  deskMsg('AI DESK', `<div class="mt">Eight AI desks from <b>India, USA, China, Japan, Australia, Canada, Israel and South Korea</b> read every <b>NSE / BSE</b> stock together with the <b>Vishwajeet</b> indicator. Open or search a stock and I brief you instantly: today, tomorrow, news, balance sheet and the next 10 minutes.</div>
    <div class="mt desk-note">This is an indicator-based study, not a guarantee and not investment advice.</div>`, 'ai');
  if (!DESK.timer) DESK.timer = setInterval(deskHeartbeat, 1000);
}
async function sendChat() {
  const inp = $('chatInput'); if (!inp) return;
  const v = inp.value.trim(); if (!v) return; inp.value = '';
  const kind = deskKindOf(v);
  if (kind) { await deskAnswer(kind, v); return; }
  const up = v.toUpperCase();
  if (S.stocks.some(s => s.symbol === up)) { setView('chart'); openSymbol(up); return; }
  if (/^[A-Za-z0-9&._-]{1,15}$/.test(v.trim())) {
    try {
      const d = await api('/api/search?q=' + encodeURIComponent(v));
      const hit = (d.results || [])[0];
      if (hit) {
        addMsg(`<div class="mh">YOU</div><div class="mt">${esc(v)}</div>`, 'me');
        setView('chart'); openSymbol(hit.symbol, hit.exchange);
        return;
      }
    } catch (e) { /* ignore */ }
  }
  await deskAnswer('general', v);
}

/* sectors */
async function loadSectors() {
  try {
    const d = await api('/api/sectors'); S.sectors = d.sectors || [];
    S.sectorsAt = Date.now();
    S.secBaseMeta = Number(d.total).toLocaleString('en-IN') + ' stocks · ' + S.sectors.length + ' sectors · ' + tm(d.time);
    $('secMeta').textContent = S.secBaseMeta;
    renderSectors();
    stockTapeUpdate();
    loadSectorPerf();
  } catch (e) { $('secMeta').textContent = 'data unavailable'; }
}
async function loadSectorPerf() {
  try {
    const d = await api('/api/sector-performance');
    S.secPerf = d.sectors || {};
    S.secPerfTime = d.time;
    renderSectors();
  } catch (e) { /* daily data will still drive the ranking */ }
}
function secGain(sec) {
  const p = S.secPerf && S.secPerf[sec.sector];
  if (p && p[S.secTf] != null) return p[S.secTf];
  // fallback: average daily move of the member stocks
  if (S.secTf === 'd1') {
    const vals = sec.stocks.map(s => s.pct).filter(v => v != null && !isNaN(v));
    if (vals.length) return vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  return null;
}
function renderSectors() {
  const q = S.search.trim().toUpperCase();
  const ranked = S.sectors.map(sec => ({ sec, gain: secGain(sec) }))
    .sort((a, b) => (b.gain == null ? -Infinity : b.gain) - (a.gain == null ? -Infinity : a.gain));
  const html = ranked.map(({ sec, gain }, idx) => {
    const list = sectorStocks(sec, q);
    if (q && !list.length && !sec.sector.toUpperCase().includes(q)) return '';
    const open = q ? list.length > 0 : S.secOpen.has(sec.sector);
    const g = gain == null ? '—' : sg(gain) + '%';
    const p = S.secPerf && S.secPerf[sec.sector];
    const chips = [['d1', '1D'], ['w1', '1W'], ['m1', '1M'], ['m3', '3M']].map(([k, l]) => {
      const v = p ? p[k] : null;
      return `<span class="tfg ${k === S.secTf ? 'on' : ''} ${v == null ? '' : cl(v)}">${l} ${v == null ? '—' : sg(v) + '%'}</span>`;
    }).join('');
    return `<div class="sec ${open ? 'open' : ''}" data-s="${esc(sec.sector)}"><div class="sec-h">
      <span class="rk">#${idx + 1}</span><span>${esc(sec.sector)}</span>
      <span class="gain ${gain == null ? '' : cl(gain)}">${g}</span>
      <span class="cnt">${q && list.length !== sec.count ? list.length + '/' + sec.count : sec.count} stocks</span><span class="ar">▾</span></div>
      <div class="sec-tfs">${chips}</div>
      <div class="sec-b">${open ? `<div class="sgrid">${list.map(stockChip).join('')}</div>` : ''}</div></div>`;
  }).join('');
  $('secList').innerHTML = html || '<div class="mut">No matching sector or stock found.</div>';
  const tfLabel = { d1: '1D', w1: '1W', m1: '1M', m3: '3M' }[S.secTf];
  const meta = $('secMeta');
  if (meta && S.secBaseMeta) meta.textContent = S.secBaseMeta + ' · rank ' + tfLabel + (S.secPerf ? '' : ' (loading…)');
  $('secList').querySelectorAll('.sec-h').forEach(h => h.addEventListener('click', () => {
    const el = h.parentElement, name = el.dataset.s;
    const opening = !el.classList.contains('open');
    el.classList.toggle('open', opening);
    if (opening) {
      S.secOpen.add(name);
      const b = el.querySelector('.sec-b');
      if (b && !b.firstChild) {
        const sec = S.sectors.find(x => x.sector === name);
        const list = sec ? sectorStocks(sec, S.search.trim().toUpperCase()) : [];
        b.innerHTML = `<div class="sgrid">${list.map(stockChip).join('')}</div>`;
        wireStockChips(b);
      }
    } else S.secOpen.delete(name);
  }));
  wireStockChips($('secList'));
}
/* Live prices: fast lane (per-stock, ~1-2s) + NSE bulk snapshot (60s) fallback. */
let tapeOffsets = null;
/* Who is on screen right now in the stock tape below - and with that
   we tell the server which prices to refresh first. */
function tapeVisibleSymbols(pad) {
  const box = $('stockTape');
  const tr = $('stockTapeTrack');
  if (!box || !tr) return [];
  if (!tapeOffsets || tapeOffsets.track !== tr || !tapeOffsets.items.length) {
    // measure once: the distance of each item from the track's left edge
    const base = tr.getBoundingClientRect().left;
    const items = [...tr.querySelectorAll('.tk-s[data-s]')].map(el => {
      const r = el.getBoundingClientRect();
      return { s: el.dataset.s, l: r.left - base, w: r.width };
    });
    tapeOffsets = { track: tr, items };
  }
  const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(tr).transform || '');
  const tx = m ? (Number(m[1].split(',')[4]) || 0) : 0;
  const x0 = -tx - (pad || 0), x1 = -tx + box.clientWidth + (pad || 100);
  const out = [];
  for (const it of tapeOffsets.items) {
    if (it.l + it.w >= x0 && it.l <= x1) out.push(it.s);
  }
  return out;
}
function collectWatch() {
  const set = new Set();
  try { tapeVisibleSymbols().forEach(s => set.add(s)); } catch (e) { /* ignore */ }
  // the chip visible on screen right now (cap on phones when the list is long)
  let k = 0;
  for (const el of document.querySelectorAll('.stk[data-sym]')) {
    if (++k > 600) break;
    const r = el.getBoundingClientRect();
    if (r.width && r.bottom > -100 && r.top < innerHeight + 100) set.add(el.dataset.sym);
  }
  if (S.sym) set.add(S.sym);
  if (S.spSym) set.add(S.spSym);
  for (const s of TAPE_STOCKS) set.add(s);
  return [...set].slice(0, 340);
}
async function loadLivePrices() {
  try {
    const w = collectWatch();
    const url = '/api/prices/live' + (w.length ? '?watch=' + encodeURIComponent(w.join(',')) : '');
    const d = await api(url);
    const rows = (d && d.rows) || [];
    const m = new Map();
    for (const r of rows) m.set(String(r[0]).toUpperCase(), { p: r[1], pct: r[2], age: r[3], c: r[4] });
    if (rows.length) { S.liveFast = m; S.liveFastAt = d.at; S.liveStats = d.stats; }
  } catch (e) { /* if the fast lane is unavailable, bulk still runs */ }
}
async function loadNseStocks() {
  const tasks = [loadLivePrices()];
  if (!S.nseBulk || Date.now() - (S.nseBulkAt || 0) > 60000) tasks.push(loadNseBulk());
  await Promise.all(tasks);
  applyLivePrices();
}
async function loadNseBulk() {
  try {
    const d = await api('/api/nse/stocks');
    const rows = (d && d.rows) || [];
    if (!rows.length) return;
    const m = new Map();
    for (const r of rows) m.set(String(r[0]).toUpperCase(), { p: r[1], pct: r[2] });
    S.nseBulk = m;
    S.nseBulkAt = d.at;
  } catch (e) { /* ignore */ }
}
function liveQuote(sym) {
  const k = String(sym).toUpperCase();
  const f = S.liveFast && S.liveFast.get(k);
  if (f && f.p != null) return f;
  const b = S.nseBulk && S.nseBulk.get(k);
  return b && b.p != null ? b : null;
}
function applyLivePrices() {
  const any = (S.liveFast && S.liveFast.size) || (S.nseBulk && S.nseBulk.size);
  if (!any) return;
  for (const sec of S.sectors || []) {
    for (const st of (sec.stocks || [])) {
      const q = liveQuote(st.symbol);
      if (q && q.p != null) { st.price = q.p; st.pct = q.pct; }
    }
  }
  stockTapeUpdate();
  // sector chips' % updates instantly (plus the up/down flash)
  document.querySelectorAll('.stk[data-sym]').forEach(el => {
    const q = liveQuote(el.dataset.sym);
    if (!q) return;
    const p = el.querySelector('.p');
    if (!p) return;
    const pt = q.pct == null ? '—' : sg(q.pct) + '%';
    const old = Number(el.dataset.pct);
    if (p.textContent !== pt) {
      p.textContent = pt;
      p.className = 'p ' + cl(q.pct);
      if (q.pct != null && Number.isFinite(old) && old !== q.pct) flash(p, q.pct - old);
      if (q.pct != null) el.dataset.pct = q.pct;
    }
  });
  // the stock detail panel price is live too (whichever stock is open)
  const sp = S.spSym ? liveQuote(S.spSym) : null;
  const spEl = $('spPrice');
  if (sp && spEl && sp.p != null) {
    const txt = '₹' + fmt(sp.p);
    if (spEl.textContent !== txt) {
      const oldP = Number(spEl.dataset.p);
      spEl.textContent = txt;
      if (Number.isFinite(oldP) && oldP !== sp.p) flash(spEl, sp.p - oldP);
      spEl.dataset.p = sp.p;
    }
    const chgEl = $('spChg');
    if (chgEl && sp.pct != null) {
      const t2 = sg(sp.pct) + '% · ' + (sp.c > 0 ? '+' : '') + '₹' + fmt(sp.c);
      if (chgEl.textContent !== t2) { chgEl.textContent = t2; chgEl.className = 'sp-chg ' + cl(sp.pct); }
    }
  }
}
function liveStocksTick() {
  clearTimeout(S.liveStockTimer);
  const wait = window.innerWidth <= 760 ? 3000 : 1200;   // lighter on phone, ~1s on PC
  S.liveStockTimer = setTimeout(async () => {
    if (!document.hidden) await loadNseStocks();
    liveStocksTick();
  }, wait);
}
/* Tape below: all NSE+BSE stocks with today's %. 
   The DOM is built once, then only numbers update (fast). */
let tapeCells = null;
function stockTapeUpdate() {
  const box = $('stockTape');
  if (!box) return;
  const stocks = [];
  for (const sec of S.sectors || []) for (const s of (sec.stocks || [])) stocks.push(s);
  if (!stocks.length) return;
  stocks.sort((a, b) => (b.pct == null ? -999 : b.pct) - (a.pct == null ? -999 : a.pct));
  // On phones only the top 320 (smaller DOM = app opens instantly, saves RAM).
  const shown = window.innerWidth <= 760 && stocks.length > 320 ? stocks.slice(0, 320) : stocks;
  if (box.dataset.count !== String(shown.length) || !tapeCells || tapeCells.box !== box || !tapeCells.cells.length) {
    const item = s => `<span class="tk tk-s" data-s="${esc(s.symbol)}" data-ex="${s.nse ? 'NSE' : 'BSE'}">${esc(s.symbol)} <i class="px">${s.price == null ? '' : '₹' + fmt(s.price)}</i> <b class="${cl(s.pct)}">${s.pct == null ? '—' : sg(s.pct) + '%'}</b></span>`;
    const line = shown.map(item).join('');
    box.innerHTML = `<div class="tape-track" id="stockTapeTrack">${line}${line}</div>`;
    box.dataset.count = String(shown.length);
    // find each cell's reference only once (querySelector on every tick is expensive)
    tapeCells = {
      box,
      cells: [...box.querySelectorAll('.tk[data-s]')].map(el => ({ s: el.dataset.s, b: el.querySelector('b'), px: el.querySelector('.px') }))
    };
    // Same reading speed everywhere: ~40 px per second.
    setTimeout(() => {
      const tr = $('stockTapeTrack');
      if (!tr) return;
      const half = tr.scrollWidth / 2;
      // ~85 px per second: readable but faster than before.
      tr.style.animationDuration = Math.max(240, Math.round(half / 85)) + 's';
    }, 300);
    return;
  }
  const map = new Map(shown.map(s => [s.symbol, s]));
  // Write only the cells that are on screen or arriving in the next 3-4 seconds
  // (writing 8664 spans every 2 seconds caused 370ms of jank).
  let vis = null;
  try { vis = new Set(tapeVisibleSymbols(420)); } catch (e) { vis = null; }
  for (const c of tapeCells.cells) {
    if (vis && vis.size && !vis.has(c.s)) continue;
    const s = map.get(c.s);
    if (!s || !c.b) continue;
    const pt = s.pct == null ? '—' : sg(s.pct) + '%';
    if (c.b.textContent !== pt) c.b.textContent = pt;
    const cls = cl(s.pct);
    if (c.b.className !== cls) c.b.className = cls;
    if (c.px) {
      const xt = s.price == null ? '' : '₹' + fmt(s.price);
      if (c.px.textContent !== xt) c.px.textContent = xt;
    }
  }
}
/* ---------------- CHART WORKSPACE (TradingView-style) ---------------- */
const WL_KEY = 'sr-watchlist';
let wlQuotes = new Map();
function wlGet() {
  try {
    const v = JSON.parse(localStorage.getItem(WL_KEY) || 'null');
    if (Array.isArray(v)) {
      return v.map(x => typeof x === 'string'
        ? { s: x.toUpperCase(), n: '', ex: 'NSE' }
        : {
            s: String((x && x.s) || '').toUpperCase(), n: (x && x.n) || '',
            ex: (x && x.ex) === 'BSE' ? 'BSE' : (x && x.ex) === 'WORLD' ? 'WORLD' : 'NSE',
            c: (x && x.c) || '', f: (x && x.f) || '', l: (x && x.l) || '', cur: (x && x.cur) || ''
          }
      ).filter(x => x.s);
    }
  } catch (e) { /* ignore */ }
  return ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'ITC'].map(s => ({ s, n: '', ex: 'NSE' }));
}
function wlSet(list) { try { localStorage.setItem(WL_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ } }
function wlUnit(it, q) {
  if (it && it.ex === 'WORLD') return moneyUnit({ currency: (q && q.cur) || (it && it.cur) || 'USD' });
  return '₹';
}
function wlRender() {
  const box = $('wlList'); if (!box) return;
  const list = wlGet();
  box.innerHTML = list.map(it => {
    const q = wlQuotes.get(it.s);
    const p = q && q.p != null ? wlUnit(it, q) + fmt(q.p) : '…';
    const pc = q && q.pct != null ? sg(q.pct) + '%' : '';
    return '<div class="wl-row' + (S.sym === it.s ? ' on' : '') + '" data-sym="' + esc(it.s) + '" data-ex="' + esc(it.ex || 'NSE') + '">' +
      '<span class="s">' + (it.ex === 'WORLD' && it.f ? esc(it.f) + ' ' : '') + esc(it.s) + (it.n ? '<i>' + esc(it.n) + '</i>' : '') + '</span><span class="p">' + p + '</span>' +
      '<span class="pc ' + (q ? cl(q.pct) : '') + '">' + pc + '</span>' +
      '<button class="x" data-x="' + esc(it.s) + '" type="button" title="Remove">✕</button></div>';
  }).join('') || '<div class="mut" style="padding:10px">Watchlist empty.</div>';
}
function wlAdd(sym, name, ex, extra = {}) {
  sym = String(sym || '').toUpperCase().trim();
  if (!sym) return;
  const cur = wlGet().find(x => x.s === sym);
  const e = ex === 'BSE' ? 'BSE' : ex === 'WORLD' ? 'WORLD' : 'NSE';
  const item = {
    s: sym, n: name || (cur && cur.n) || '', ex: e,
    c: extra.c || (cur && cur.c) || '', f: extra.f || (cur && cur.f) || '',
    l: extra.l || (cur && cur.l) || '', cur: extra.cur || (cur && cur.cur) || ''
  };
  wlSet([item, ...wlGet().filter(x => x.s !== sym)]);
  wlRender();
}
async function wlTick() {
  if (document.body.dataset.view !== 'chart' || document.hidden) return;
  const list = wlGet();
  if (!list.length) return;
  const india = list.filter(x => x.ex !== 'WORLD').map(x => x.s);
  const world = list.filter(x => x.ex === 'WORLD').map(x => x.s);
  try {
    if (india.length) {
      const d = await api('/api/prices/live?watch=' + encodeURIComponent(india.join(',')));
      for (const r of (d && d.rows) || []) wlQuotes.set(r[0], { p: r[1], pct: r[2], cur: 'INR' });
    }
    if (world.length) {
      const d = await api('/api/world/quotes?symbols=' + encodeURIComponent(world.join(',')));
      for (const q of (d && d.quotes) || []) if (q.p != null) wlQuotes.set(q.s, { p: q.p, pct: q.pct, cur: q.cur });
    }
    const box = $('wlList');
    if (!box) return;
    box.querySelectorAll('.wl-row').forEach(row => {
      const q = wlQuotes.get(row.dataset.sym); if (!q) return;
      const p = row.querySelector('.p'), pc = row.querySelector('.pc');
      const unit = row.dataset.ex === 'WORLD' ? moneyUnit({ currency: q.cur || 'USD' }) : '₹';
      if (p) p.textContent = unit + fmt(q.p);
      if (pc) { pc.textContent = q.pct == null ? '' : sg(q.pct) + '%'; pc.className = 'pc ' + cl(q.pct); }
    });
  } catch (e) { /* keep the old data */ }
}
function wlStart() {
  clearInterval(S.wlTimer);
  S.wlTimer = setInterval(wlTick, window.innerWidth <= 760 ? 3000 : 1500);
  wlTick();
}

/* info tab: whatever the analysis has + fundamentals */
function renderTvInfo() {
  const box = $('tvInfo'); if (!box) return;
  const a = S.analysis;
  if (!a) { box.innerHTML = '<div class="mut" style="padding:9px">Pick a stock on the chart first.</div>'; return; }
  const row = (k, v, c) => '<div class="ti-row"><span>' + k + '</span><b class="' + (c || '') + '">' + v + '</b></div>';
  const v = a.vishwajeet || {};
  const f = S.tvFund || {};
  box.innerHTML = '<div class="ti-sym">' + esc(a.symbol) + '<em>' + esc(a.exchange || 'NSE') + '</em></div>' +
    '<div class="ti-name">' + esc(a.name || '') + '</div>' +
    '<div class="ti-px ' + cl(a.changePercent) + '">₹' + fmt(a.price) + ' <span>' + sg(a.change) + ' (' + sg(a.changePercent) + '%)</span></div>' +
    '<div class="ti-grid">' +
    row('Open', fmt(a.open)) + row('High', fmt(a.high), 'up') + row('Low', fmt(a.low), 'down') + row('Prev close', fmt(a.prevClose)) +
    row('Volume', a.volume == null ? '—' : Number(a.volume).toLocaleString('en-IN')) +
    row('RSI 14', fmt(a.rsi, 1)) + row('EMA 20 / 50', fmt(a.ema20) + ' / ' + fmt(a.ema50)) +
    row('ATR 14', fmt(a.atr)) + row('Support / Resistance', fmt(a.support) + ' / ' + fmt(a.resistance)) +
    row('Target', '₹' + fmt(a.target), cl(a.targetPct)) + row('Stop', '₹' + fmt(a.stop)) +
    (f.marketCap ? row('Market cap', esc(String(f.marketCap))) : '') +
    (f.key && f.key['Stock P/E'] ? row('P/E', esc(String(f.key['Stock P/E']))) : '') +
    (f.key && f.key['Dividend Yield'] ? row('Dividend yield', esc(String(f.key['Dividend Yield']))) : '') +
    '</div>' +
    (v.signal ? '<div class="ti-sig ' + (v.signal === 'BUY' ? 'up' : v.signal === 'SELL' ? 'down' : '') + '">★ ' + esc(v.signal) + ' · ' + esc(v.strength || '') + '</div>' : '') +
    '<div class="ti-acts"><button type="button" id="tiAdd">＋ Watchlist</button><button type="button" id="tiOpt">Option chain</button></div>';
  const add = $('tiAdd');
  if (add) add.addEventListener('click', () => {
    if (S.world) wlAdd(S.world.symbol, (S.analysis && S.analysis.name) || S.world.country || '', 'WORLD', { c: S.world.country, f: S.world.flag, l: S.world.exchLabel });
    else wlAdd(S.sym, '', S.ex);
  });
  const opt = $('tiOpt');
  if (opt) opt.addEventListener('click', () => {
    setView('optchain');
    setTimeout(() => {
      const sel = $('optUnd');
      if (!sel) return;
      const hit = [...sel.options].find(o => o.value === S.sym);
      if (hit) { sel.value = S.sym; sel.dispatchEvent(new Event('change')); }
      else spToast('No option chain for ' + S.sym + ' right now');
    }, 500);
  });
}

/* fundamentals tab: 3-year annual, balance sheet, quarterly, dividend, verdict */
async function loadTvFund(force) {
  const box = $('tvFund'); const sym = S.sym;
  if (!box || !sym) return;
  if (!force && S.tvFundSym === sym && S.tvFund) { renderTvFund(); return; }
  if (!force && S.tvFundReq === sym) return;      // already loading for this stock
  S.tvFundReq = sym;
  box.innerHTML = '<div class="mut">Loading fundamentals for ' + esc(sym) + '…</div>';
  try {
    const f = await api('/api/fundamentals/' + encodeURIComponent(sym));
    if (S.sym !== sym) return;                 // user moved to another stock meanwhile
    S.tvFund = f; S.tvFundSym = sym;
    renderTvFund();
    renderTvInfo();
  } catch (e) {
    if (S.sym === sym) box.innerHTML = '<div class="mut">Fundamentals unavailable right now: ' + esc(e.message) + ' — reopen this tab to retry.</div>';
  } finally {
    if (S.tvFundReq === sym) S.tvFundReq = '';
  }
}
function renderTvFund() {
  const box = $('tvFund'); const f = S.tvFund;
  if (!box || !f) return;
  const part = [];
  const q = f.quarters, an = f.annual, bs = f.balance, ds = f.dividendSummary || {};
  const col = (tbl, key, n) => (tbl && tbl.rows && Array.isArray(tbl.rows[key]) ? tbl.rows[key].slice(-n) : new Array(n).fill(null));
  const hasQ = !!(q && q.headers && q.headers.length);
  const hasA = !!(an && an.headers && an.headers.length);
  const hasB = !!(bs && bs.headers && bs.headers.length);
  if (hasQ) {
    const t = q.trend || {}, n = Math.min(6, q.headers.length);
    part.push('<div class="sp-h">QUARTERLY RESULTS <span class="sp-sub">last ' + n + ' quarters · ₹ Cr</span></div>' +
      '<div class="tvf-badge ' + (t.status === 'PROFIT' ? 'up' : (t.status === 'LOSS' ? 'down' : '')) + '">' + esc(t.status || '—') + ' · QoQ ' + (t.qoq == null ? '—' : sg(t.qoq) + '%') + ' · YoY ' + (t.yoy == null ? '—' : sg(t.yoy) + '%') + '</div>' +
      spTable(q.headers.slice(-n), [
        { label: 'Sales', values: col(q, 'sales', n) },
        { label: 'Net Profit', values: col(q, 'netProfit', n) },
        { label: 'OPM %', values: col(q, 'opm', n) },
        { label: 'EPS ₹', values: col(q, 'eps', n) }
      ], { color: true }));
  }
  if (hasA) {
    const n = Math.min(3, an.headers.length);   // 3 saal
    part.push('<div class="sp-h">PROFIT &amp; LOSS · 3 YEARS <span class="sp-sub">₹ Cr</span></div>' +
      spTable(an.headers.slice(-n), [
        { label: 'Sales', values: col(an, 'sales', n) },
        { label: 'Net Profit', values: col(an, 'netProfit', n) },
        { label: 'OPM %', values: col(an, 'opm', n) },
        { label: 'EPS ₹', values: col(an, 'eps', n) }
      ], { color: true }));
  }
  if (hasB) {
    const n = Math.min(3, bs.headers.length);
    part.push('<div class="sp-h">BALANCE SHEET · 3 YEARS <span class="sp-sub">₹ Cr</span></div>' +
      spTable(bs.headers.slice(-n), [
        { label: 'Equity Capital', values: col(bs, 'equity', n) },
        { label: 'Reserves', values: col(bs, 'reserves', n) },
        { label: 'Borrowings', values: col(bs, 'borrowings', n) },
        { label: 'Total Liabilities', values: col(bs, 'totalLiabilities', n) },
        { label: 'Total Assets', values: col(bs, 'totalAssets', n) }
      ]));
  }
  if (!hasQ && !hasA && !hasB) {
    part.push('<div class="tvf-note">Quarterly results and balance sheet are not available from our data sources for ' + esc(f.name || f.symbol || 'this company') + ' right now. The dividend record below is real.</div>');
  }
  const years = (ds.years || []).slice(-6).reverse();
  part.push('<div class="sp-h">DIVIDEND · YEAR BY YEAR</div><div class="sp-div-top"><b>' +
    (ds.latestTotal == null ? '—' : '₹' + ds.latestTotal) + '</b> <span>per share (' + esc(ds.latestYear || '—') + ')</span> <em>' +
    (ds.yieldPct == null ? 'yield —' : 'yield ' + ds.yieldPct + '%') + '</em></div><div class="sp-div-years">' +
    (years.map(y => '<span><i>' + esc(y) + '</i><b>₹' + ds.byYear[y] + '</b></span>').join('') || '<span class="mut">No dividend record</span>') + '</div>');
  const keys = Object.entries(f.key || {}).slice(0, 10);
  if (keys.length) part.push('<div class="sp-h">KEY RATIOS</div><div class="sp-kv">' +
    keys.map(([k, v]) => '<div><i>' + esc(k) + '</i><b>' + esc(v) + '</b></div>').join('') + '</div>');
  part.push('<div class="tvf-src">Source: ' + esc(f.source || 'Screener.in + Yahoo Finance') + (f.fallback ? ' · statements filled from Yahoo Finance filings' : '') + ' · cached up to 12 hours</div>');

  // company health: judge the profit and sales trend and give a straight verdict
  let verdict = { t: 'AVERAGE', c: '', why: [] };
  try {
    if (an && an.rows && Array.isArray(an.rows.netProfit) && an.rows.netProfit.length >= 2) {
      const np = an.rows.netProfit.map(x => Number(String(x).replace(/[^\d.\-]/g, ''))).filter(x => isFinite(x));
      const sl = (an.rows.sales || []).map(x => Number(String(x).replace(/[^\d.\-]/g, ''))).filter(x => isFinite(x));
      const npUp = np.length >= 2 && np[np.length - 1] > np[0];
      const slUp = sl.length >= 2 && sl[sl.length - 1] > sl[0];
      const last = np[np.length - 1] || 0;
      if (npUp && slUp && last > 0) verdict = { t: 'GOOD', c: 'up', why: ['Profit growing', 'Sales growing'] };
      else if (!npUp && !slUp) verdict = { t: 'WEAK', c: 'down', why: ['Profit falling', 'Sales falling'] };
      else verdict = { t: 'AVERAGE', c: '', why: [npUp ? 'Profit up' : 'Profit down', slUp ? 'Sales up' : 'Sales down'] };
    }
    const t = q && q.trend;
    if (t && t.status === 'PROFIT') verdict.why.push('Latest quarter in profit');
    if (t && t.status === 'LOSS') { verdict.why.push('Latest quarter in loss'); if (verdict.t === 'GOOD') verdict.t = 'AVERAGE'; }
  } catch (e) { /* ignore */ }
  const head = '<div class="tvf-verdict ' + verdict.c + '"><b>COMPANY HEALTH: ' + verdict.t + '</b><span>' + esc(verdict.why.join(' · ')) + '</span></div>';
  box.innerHTML = head + part.join('');
}

/* ==================================================================
   DRAWING ENGINE · TradingView-style tools on the chart
   Every drawing is stored as (bar index, price), so it stays in place
   while the chart zooms, pans and new candles arrive. Saved per stock
   and timeframe on this device.
   ================================================================== */
const DRAW_SVG = 'http://www.w3.org/2000/svg';
const DRAW_TOOLS = {
  cursor: { n: 'Cursor', g: '➤', k: 0, h: 'Select drawings · chart pan/zoom' },
  trend: { n: 'Trend line', g: '╱', k: 2, h: 'Click start, then end' },
  ray: { n: 'Ray', g: '↗', k: 2, h: 'Click start, then direction' },
  hline: { n: 'Horizontal line', g: '―', k: 1, h: 'Click a price level' },
  hray: { n: 'Horizontal ray', g: '⇢', k: 1, h: 'Click a level, extends right' },
  vline: { n: 'Vertical line', g: '│', k: 1, h: 'Click a bar' },
  channel: { n: 'Parallel channel', g: '⫽', k: 3, h: 'Base start, base end, then width' },
  pitchfork: { n: 'Pitchfork', g: '⑂', k: 3, h: 'Three pivots' },
  fib: { n: 'Fib retracement', g: '𝔽', k: 2, h: 'Click swing low, then high' },
  rect: { n: 'Rectangle', g: '▭', k: 2, h: 'Click two corners' },
  ellipse: { n: 'Ellipse', g: '◯', k: 2, h: 'Two corners of the box' },
  triangle: { n: 'Triangle', g: '△', k: 3, h: 'Three corners' },
  wedge: { n: 'Wedge', g: '⌄', k: 4, h: 'Upper line start/end, lower line start/end' },
  hs: { n: 'Head & shoulders', g: '⌒', k: 5, h: 'Left shoulder, neck, head, neck, right shoulder' },
  abcd: { n: 'ABCD pattern', g: '⤳', k: 4, h: 'A, B, C and D points' },
  arrow: { n: 'Arrow', g: '➔', k: 2, h: 'Click start, then tip' },
  brush: { n: 'Brush', g: '✎', k: 0, h: 'Hold and drag to draw freehand' },
  text: { n: 'Text', g: 'T', k: 1, h: 'Click and type' },
  measure: { n: 'Measure', g: '↔', k: 2, h: 'Click start and end: ₹ and %' },
  long: { n: 'Long position', g: '▲', k: 3, h: 'Entry, target, stop-loss' },
  short: { n: 'Short position', g: '▼', k: 3, h: 'Entry, target, stop-loss' },
  dateRange: { n: 'Date range', g: '⌷', k: 2, h: 'Click two dates' }
};
const DRAW_EXTRA = {
  magnet: { n: 'Magnet', g: '⌖', h: 'Snap to candle open/high/low/close' },
  undo: { n: 'Undo', g: '↶', h: 'Ctrl+Z' },
  redo: { n: 'Redo', g: '↷', h: 'Ctrl+Y' },
  hide: { n: 'Hide drawings', g: '◉', h: 'Show / hide all drawings' },
  del: { n: 'Delete selected', g: '⌫', h: 'Delete key' },
  clear: { n: 'Clear all', g: '✕', h: 'Remove every drawing on this stock' },
  ai: { n: 'AI auto-draw', g: '✦', h: 'AI reads the candles: support, resistance, trend, Fibonacci' }
};
const DRAW_GROUPS = [
  ['cursor'],
  ['trend', 'ray', 'hline', 'hray', 'vline'],
  ['channel', 'pitchfork', 'fib', 'rect', 'ellipse', 'triangle', 'wedge', 'hs', 'abcd', 'arrow', 'brush', 'text'],
  ['measure', 'long', 'short', 'dateRange'],
  ['magnet', 'undo', 'redo', 'hide', 'del', 'clear'],
  ['ai']
];
const DRAW = {
  list: [], slot: '', pts: [], sel: null, tool: 'cursor', magnet: false, visible: true,
  undo: [], redo: [], snap: '[]', bars: [], seq: 1, hover: null, brushPts: null,
  color: '#2962FF', raf: 0
};

function drawInit() {
  const box = $('tvTools');
  if (!box || box.dataset.ready) return;
  box.dataset.ready = '1';
  box.innerHTML = DRAW_GROUPS.map((grp, gi) => grp.map((id, i) => {
    const t = DRAW_TOOLS[id] || DRAW_EXTRA[id];
    const sep = (i === 0 && gi > 0) ? '<div class="tv-tool-sep"></div>' : '';
    return sep + `<button type="button" class="tv-tool${id === 'ai' ? ' ai' : ''}" data-tool="${id}" title="${esc(t.n)}${t.h ? ' — ' + esc(t.h) : ''}"><span>${t.g}</span></button>`;
  }).join('')).join('');
  box.addEventListener('click', e => {
    const b = e.target.closest('button[data-tool]');
    if (b) drawToolAction(b.dataset.tool);
  });
  // Subchart sizes adjust themselves on every layout change (flex row change, fullscreen, dock chat)
  if (typeof ResizeObserver !== 'undefined' && !window.__srSubRO) {
    window.__srSubRO = new ResizeObserver(() => resizeSubCharts());
    document.querySelectorAll('.tv-subs .sub').forEach(el => window.__srSubRO.observe(el));
  }
}
function drawSyncToolbar() {
  const box = $('tvTools');
  if (box) box.querySelectorAll('button[data-tool]').forEach(b => {
    const id = b.dataset.tool;
    b.classList.toggle('on', id === DRAW.tool || (id === 'magnet' && DRAW.magnet) || (id === 'hide' && !DRAW.visible));
  });
  const svg = document.querySelector('.tv-draw-layer');
  if (svg) svg.classList.toggle('drawing', DRAW.tool !== 'cursor');
}
function drawKey() { return (S.sym || 'IDX') + '|' + (S.ex || 'NSE') + '|' + (S.tf || '1d'); }
function drawLoad() {
  const k = drawKey();
  if (DRAW.slot === k) return;
  DRAW.slot = k; DRAW.list = []; DRAW.pts = []; DRAW.sel = null; DRAW.hover = null; DRAW.brushPts = null;
  try {
    const j = JSON.parse(localStorage.getItem('sr-draw-' + k) || '[]');
    if (Array.isArray(j)) DRAW.list = j.filter(x => x && x.type && Array.isArray(x.pts));
  } catch (e) { /* fresh */ }
  DRAW.undo = []; DRAW.redo = []; DRAW.snap = JSON.stringify(DRAW.list);
  drawSyncToolbar(); drawSchedule();
}
function drawSave() {
  try { localStorage.setItem('sr-draw-' + drawKey(), JSON.stringify(DRAW.list.slice(-200))); } catch (e) { /* full */ }
}
function drawCommit() {
  drawSave();
  DRAW.undo.push(DRAW.snap);
  if (DRAW.undo.length > 60) DRAW.undo.shift();
  DRAW.redo = [];
  DRAW.snap = JSON.stringify(DRAW.list);
  drawRender();
}
function drawUndo() {
  if (!DRAW.undo.length) return;
  DRAW.redo.push(DRAW.snap);
  DRAW.list = JSON.parse(DRAW.undo.pop());
  DRAW.snap = JSON.stringify(DRAW.list);
  DRAW.sel = null; drawSave(); drawRender();
}
function drawRedo() {
  if (!DRAW.redo.length) return;
  DRAW.undo.push(DRAW.snap);
  DRAW.list = JSON.parse(DRAW.redo.pop());
  DRAW.snap = JSON.stringify(DRAW.list);
  DRAW.sel = null; drawSave(); drawRender();
}
function drawDeleteSel() {
  if (!DRAW.sel) return;
  DRAW.list = DRAW.list.filter(d => d.id !== DRAW.sel);
  DRAW.sel = null; drawCommit();
}
function drawClearAll() {
  if (!DRAW.list.length) return;
  DRAW.list = []; DRAW.sel = null; drawCommit();
}
function drawToolAction(id) {
  if (id === 'magnet') { DRAW.magnet = !DRAW.magnet; drawSyncToolbar(); return; }
  if (id === 'hide') { DRAW.visible = !DRAW.visible; drawSyncToolbar(); drawRender(); return; }
  if (id === 'undo') { drawUndo(); return; }
  if (id === 'redo') { drawRedo(); return; }
  if (id === 'del') { drawDeleteSel(); return; }
  if (id === 'clear') { drawClearAll(); return; }
  if (id === 'ai') { drawAi(); return; }
  if (DRAW_TOOLS[id] && !DRAW.visible) DRAW.visible = true;   // starting a drawing brings the hidden layer back
  DRAW.tool = id; DRAW.pts = []; DRAW.hover = null; DRAW.brushPts = null;
  drawSyncToolbar(); drawRender();
}
function drawSchedule() {
  if (DRAW.raf) return;
  DRAW.raf = requestAnimationFrame(() => { DRAW.raf = 0; drawRender(); });
}
function drawRender() {
  const host = $('candles');
  if (!host) return;
  const svg = host.querySelector('.tv-draw-layer');
  const chart = S.mainChart, ser = S.candleSeries;
  if (!svg || !chart || !ser) return;
  const ts = chart.timeScale();
  const w = ts.width(), h = host.clientHeight - ts.height();
  if (!(w > 0) || !(h > 0)) return;
  svg.setAttribute('width', w); svg.setAttribute('height', h);
  svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  svg.style.width = w + 'px'; svg.style.height = h + 'px';
  if (!DRAW.visible) { svg.innerHTML = ''; return; }
  const X = l => ts.logicalToCoordinate(l);
  const Y = p => ser.priceToCoordinate(p);
  const parts = DRAW.list.map(d => drawShape(d, X, Y, w, h)).filter(Boolean);
  const livePts = DRAW.brushPts || DRAW.pts;
  if (livePts && livePts.length) {
    const pts = livePts.slice();
    if (DRAW.hover && DRAW.tool !== 'brush') pts.push(DRAW.hover);
    parts.push(drawShape({ id: 'preview', type: DRAW.tool, pts, color: DRAW.color, preview: true }, X, Y, w, h));
  }
  svg.innerHTML = parts.join('');
}
function drawXY(e) {
  const svg = document.querySelector('.tv-draw-layer');
  if (!svg) return null;
  const r = svg.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function drawAnchor(x, y) {
  const chart = S.mainChart, ser = S.candleSeries;
  if (!chart || !ser) return null;
  const ts = chart.timeScale();
  let l = ts.coordinateToLogical(x);
  let p = ser.coordinateToPrice(y);
  if (l == null || p == null || !isFinite(l) || !isFinite(p)) return null;
  if (DRAW.magnet) {
    const i = Math.round(l), bar = DRAW.bars[i];
    if (bar) {
      l = i;
      p = [bar.open, bar.high, bar.low, bar.close].reduce((best, v) => Math.abs(v - p) < Math.abs(best - p) ? v : best, bar.close);
    }
  }
  return { l, p, t: drawTimeAt(l) };
}
function drawBarStep() {
  const b = DRAW.bars;
  if (!b || b.length < 2) return 86400;
  const n = Math.min(20, b.length - 1);
  const step = (b[b.length - 1].time - b[b.length - 1 - n].time) / n;
  return step > 0 ? step : 86400;
}
function drawTimeAt(l) {
  const b = DRAW.bars;
  if (!b || !b.length || l == null) return null;
  const i = Math.round(l);
  if (i >= 0 && i < b.length) return b[i].time;
  const step = drawBarStep();
  return i < 0 ? b[0].time + i * step : b[b.length - 1].time + (i - (b.length - 1)) * step;
}
function drawLAt(t) {
  const b = DRAW.bars;
  if (!b || !b.length || t == null) return null;
  if (t > b[b.length - 1].time) return (b.length - 1) + (t - b[b.length - 1].time) / drawBarStep();
  if (t < b[0].time) return (t - b[0].time) / drawBarStep();
  let lo = 0, hi = b.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (b[mid].time < t) lo = mid + 1; else hi = mid; }
  if (lo > 0 && Math.abs(b[lo - 1].time - t) < Math.abs(b[lo].time - t)) lo--;
  return lo;
}
/* Re-anchor saved drawings by their timestamp: the drawing stays on the same
   candle even when new bars arrive or the data window shifts. */
function drawRemap() {
  if (!DRAW.bars.length) return;
  DRAW.list.forEach(d => (d.pts || []).forEach(pt => {
    if (pt.t == null) return;
    const l = drawLAt(pt.t);
    if (l != null && isFinite(l)) pt.l = l;
  }));
}
function drawAddPoint(x, y) {
  const pt = drawAnchor(x, y);
  if (!pt) return;
  DRAW.pts.push(pt);
  if (DRAW.tool === 'text') {
    const anchor = DRAW.pts[0]; DRAW.pts = [];
    drawTextInput(x, y, anchor);
    return;
  }
  const need = (DRAW_TOOLS[DRAW.tool] || {}).k || 0;
  if (need && DRAW.pts.length >= need) drawFinish();
  else drawSchedule();
}
function drawFinish() {
  if (!DRAW.pts.length) return;
  DRAW.pts.forEach(pt => { if (pt.t == null) pt.t = drawTimeAt(pt.l); });
  DRAW.list.push({ id: 'd' + Date.now().toString(36) + (DRAW.seq++), type: DRAW.tool, pts: DRAW.pts.slice(), color: DRAW.color });
  DRAW.pts = []; DRAW.hover = null;
  DRAW.tool = 'cursor';
  drawSyncToolbar(); drawCommit();
}
function drawTextInput(x, y, anchor) {
  const host = $('candles'); if (!host || !anchor) return;
  const inp = document.createElement('input');
  inp.className = 'tv-text-input';
  inp.placeholder = 'Type text · Enter to save';
  inp.style.left = Math.max(4, x) + 'px';
  inp.style.top = Math.max(4, y) + 'px';
  host.appendChild(inp);
  inp.focus();
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    const v = inp.value.trim(); inp.remove();
    if (v) {
      DRAW.list.push({ id: 'd' + Date.now().toString(36) + (DRAW.seq++), type: 'text', pts: [anchor], text: v.slice(0, 200), color: DRAW.color });
      drawCommit();
    }
    DRAW.tool = 'cursor'; drawSyncToolbar();
  };
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(); }
    if (e.key === 'Escape') { e.preventDefault(); done = true; inp.remove(); DRAW.tool = 'cursor'; drawSyncToolbar(); }
    e.stopPropagation();
  });
  inp.addEventListener('blur', finish);
}
function drawLine(x1, y1, x2, y2, attrs) {
  return `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" ${attrs}/>`;
}
function drawLabel(x, y, text, cls) {
  return `<text class="${cls || 'dlabel'}" x="${x.toFixed(2)}" y="${y.toFixed(2)}">${esc(text)}</text>`;
}
function drawShape(d, X, Y, W, H) {
  const P = d.pts.map(pt => ({ x: X(pt.l), y: Y(pt.p), p: pt.p, l: pt.l }))
    .filter(q => q.x != null && q.y != null && isFinite(q.x) && isFinite(q.y));
  if (!P.length) return '';
  const col = d.color || '#2962FF';
  const op = d.preview ? '.6' : '1';
  const dash = d.preview ? ' stroke-dasharray="4 3"' : '';
  const base = `stroke="${col}" fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" opacity="${op}"${dash}`;
  const hitA = `class="hit" stroke="rgba(0,0,0,.001)" stroke-width="14" fill="rgba(0,0,0,.001)" vector-effect="non-scaling-stroke"`;
  const hit = (x1, y1, x2, y2) => drawLine(x1, y1, x2, y2, hitA);
  const t = d.type;
  let inner = '', hits = '';
  if (t === 'trend' && P.length >= 2) {
    const [a, b] = P;
    inner = drawLine(a.x, a.y, b.x, b.y, base);
    hits = hit(a.x, a.y, b.x, b.y);
  } else if (t === 'ray' && P.length >= 2) {
    const [a, b] = P;
    const y2 = b.x === a.x ? a.y : a.y + (b.y - a.y) * ((W - a.x) / (b.x - a.x));
    inner = drawLine(a.x, a.y, W, y2, base);
    hits = hit(a.x, a.y, b.x, b.y);
  } else if (t === 'hline' && P.length >= 1) {
    const a = P[0];
    inner = drawLine(0, a.y, W, a.y, base);
    hits = hit(0, a.y, W, a.y);
  } else if (t === 'hray' && P.length >= 1) {
    const a = P[0];
    inner = drawLine(a.x, a.y, W, a.y, base);
    hits = hit(a.x, a.y, W, a.y);
  } else if (t === 'vline' && P.length >= 1) {
    const a = P[0];
    inner = drawLine(a.x, 0, a.x, H, base);
    hits = hit(a.x, 0, a.x, H);
  } else if (t === 'arrow' && P.length >= 2) {
    const [a, b] = P;
    const ang = Math.atan2(b.y - a.y, b.x - a.x), L = 10;
    const p1 = [b.x - L * Math.cos(ang - 0.42), b.y - L * Math.sin(ang - 0.42)];
    const p2 = [b.x - L * Math.cos(ang + 0.42), b.y - L * Math.sin(ang + 0.42)];
    inner = drawLine(a.x, a.y, b.x, b.y, base) +
      `<polygon points="${b.x.toFixed(2)},${b.y.toFixed(2)} ${p1[0].toFixed(2)},${p1[1].toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}" fill="${col}" opacity="${op}"/>`;
    hits = hit(a.x, a.y, b.x, b.y);
  } else if (t === 'rect' && P.length >= 2) {
    const [a, b] = P;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    inner = `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" stroke="${col}" fill="${col}" fill-opacity=".1" stroke-width="1.5" opacity="${op}"${dash}/>`;
    hits = `<rect class="hit" x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(0,0,0,.001)"/>`;
  } else if (t === 'ellipse' && P.length >= 2) {
    const [a, b] = P;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
    inner = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" stroke="${col}" fill="${col}" fill-opacity=".07" stroke-width="1.5" opacity="${op}"${dash}/>`;
    hits = `<ellipse class="hit" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="rgba(0,0,0,.001)"/>`;
  } else if (t === 'triangle' && P.length >= 3) {
    const pts = P.map(q => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ');
    inner = `<polygon points="${pts}" stroke="${col}" fill="${col}" fill-opacity=".08" stroke-width="1.5" opacity="${op}"${dash}/>`;
    hits = hit(P[0].x, P[0].y, P[1].x, P[1].y) + hit(P[1].x, P[1].y, P[2].x, P[2].y);
  } else if (t === 'wedge' && P.length >= 4) {
    const pts = `${P[0].x},${P[0].y} ${P[1].x},${P[1].y} ${P[3].x},${P[3].y} ${P[2].x},${P[2].y}`;
    inner = `<polygon points="${pts}" fill="${col}" fill-opacity=".06" stroke="none" opacity="${op}"/>` +
      drawLine(P[0].x, P[0].y, P[1].x, P[1].y, base) + drawLine(P[2].x, P[2].y, P[3].x, P[3].y, base);
    hits = hit(P[0].x, P[0].y, P[1].x, P[1].y) + hit(P[2].x, P[2].y, P[3].x, P[3].y);
  } else if (t === 'hs' && P.length >= 5) {
    const pts = P.map(q => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ');
    const lbl = ['LS', 'N1', 'H', 'N2', 'RS'];
    inner = `<polyline points="${pts}" ${base}/>` +
      drawLine(P[1].x, P[1].y, P[3].x, P[3].y, base + ' stroke-dasharray="4 3" stroke-opacity=".7"') +
      P.map((q, i) => drawLabel(q.x + 3, q.y - 4, lbl[i], 'dnote')).join('');
    hits = hit(P[0].x, P[0].y, P[2].x, P[2].y) + hit(P[2].x, P[2].y, P[4].x, P[4].y);
  } else if (t === 'abcd' && P.length >= 4) {
    const pts = P.map(q => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ');
    const lbl = ['A', 'B', 'C', 'D'];
    inner = `<polyline points="${pts}" ${base}/>` +
      P.map((q, i) => drawLabel(q.x + 3, q.y - 4, lbl[i], 'dnote')).join('');
    hits = hit(P[0].x, P[0].y, P[1].x, P[1].y) + hit(P[1].x, P[1].y, P[2].x, P[2].y) + hit(P[2].x, P[2].y, P[3].x, P[3].y);
  } else if (t === 'channel' && P.length >= 3) {
    const [a, b, c] = P;
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const off = ((c.x - a.x) * (-dy) + (c.y - a.y) * dx) / len;
    const ox = -dy / len * off, oy = dx / len * off;
    const a2 = { x: a.x + ox, y: a.y + oy }, b2 = { x: b.x + ox, y: b.y + oy };
    inner = `<polygon points="${a.x},${a.y} ${b.x},${b.y} ${b2.x},${b2.y} ${a2.x},${a2.y}" fill="${col}" fill-opacity=".09" stroke="none" opacity="${op}"/>` +
      drawLine(a.x, a.y, b.x, b.y, base) + drawLine(a2.x, a2.y, b2.x, b2.y, base) +
      drawLine(a.x, a.y, a2.x, a2.y, base + ' stroke-dasharray="3 3"');
    hits = hit(a.x, a.y, b.x, b.y) + hit(a2.x, a2.y, b2.x, b2.y);
  } else if (t === 'pitchfork' && P.length >= 3) {
    const [a, b, c] = P;
    const mx = (b.x + c.x) / 2, my = (b.y + c.y) / 2;
    const dx = mx - a.x, dy = my - a.y;
    const at = (px, py) => dx === 0 ? { x: px, y: H } : { x: W, y: py + dy * ((W - px) / dx) };
    const m1 = at(a.x, a.y), m2 = at(b.x, b.y), m3 = at(c.x, c.y);
    inner = drawLine(a.x, a.y, m1.x, m1.y, base) + drawLine(b.x, b.y, m2.x, m2.y, base) +
      drawLine(c.x, c.y, m3.x, m3.y, base) + drawLine(b.x, b.y, c.x, c.y, base + ' stroke-dasharray="3 3" stroke-opacity=".6"');
    hits = hit(a.x, a.y, m1.x, m1.y);
  } else if (t === 'fib' && P.length >= 2) {
    const [a, b] = P;
    const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
    const lv = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    const top = Math.min(a.y, b.y), bot = Math.max(a.y, b.y);
    inner = `<rect x="${x1}" y="${top}" width="${x2 - x1}" height="${bot - top}" fill="${col}" fill-opacity=".05" stroke="none"/>` +
      lv.map(r => {
        const y = a.y + (b.y - a.y) * r;
        const pr = a.p + (b.p - a.p) * r;
        return drawLine(x1, y, x2, y, base + (r === 0 || r === 1 ? '' : ' stroke-opacity=".8"')) +
          drawLabel(x1 + 4, y - 3, ((r * 100).toFixed(1).replace('.0', '')) + '%  ₹' + fmt(pr), 'dnote');
      }).join('');
    hits = hit(x1, a.y, x2, b.y);
  } else if (t === 'brush' && P.length >= 2) {
    const pts = P.map(q => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ');
    inner = `<polyline points="${pts}" ${base} stroke-linejoin="round" stroke-linecap="round"/>`;
    hits = `<polyline class="hit" points="${pts}" fill="none" stroke="rgba(0,0,0,.001)" stroke-width="14" vector-effect="non-scaling-stroke"/>`;
  } else if (t === 'text' && P.length >= 1) {
    const a = P[0];
    inner = `<text class="dtext" x="${a.x.toFixed(2)}" y="${a.y.toFixed(2)}" fill="${col}">${esc(d.text || 'Text')}</text>`;
    hits = `<rect class="hit" x="${a.x - 2}" y="${a.y - 12}" width="${Math.max(40, String(d.text || '').length * 7)}" height="16" fill="rgba(0,0,0,.001)"/>`;
  } else if (t === 'measure' && P.length >= 2) {
    const [a, b] = P;
    const dp = b.p - a.p, pct = a.p ? (dp / a.p) * 100 : 0;
    const c2 = dp >= 0 ? '#26A69A' : '#EF5350';
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c2}" fill-opacity=".14" stroke="${c2}" stroke-width="1.2" opacity="${op}"/>` +
      drawLine(a.x, a.y, b.x, b.y, `stroke="${c2}" stroke-width="1.2" stroke-dasharray="3 2" opacity="${op}"`) +
      drawLabel(x + 4, y + 12, (dp >= 0 ? '+' : '') + pct.toFixed(2) + '% · ₹' + fmt(a.p) + ' → ₹' + fmt(b.p), 'dnote');
    hits = `<rect class="hit" x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(0,0,0,.001)"/>`;
  } else if ((t === 'long' || t === 'short') && P.length >= 3) {
    const [e, tg, st] = P;
    const x1 = Math.min(e.x, tg.x, st.x), x2 = Math.max(e.x, tg.x, st.x);
    const rew = t === 'long' ? tg.p - e.p : e.p - tg.p;
    const risk = t === 'long' ? e.p - st.p : st.p - e.p;
    const rr = risk > 0 ? rew / risk : 0;
    inner = `<rect x="${x1}" y="${Math.min(e.y, tg.y)}" width="${x2 - x1}" height="${Math.abs(tg.y - e.y)}" fill="#26A69A" fill-opacity=".16" stroke="#26A69A" stroke-width="1" opacity="${op}"/>` +
      `<rect x="${x1}" y="${Math.min(e.y, st.y)}" width="${x2 - x1}" height="${Math.abs(st.y - e.y)}" fill="#EF5350" fill-opacity=".16" stroke="#EF5350" stroke-width="1" opacity="${op}"/>` +
      drawLine(x1, e.y, x2, e.y, `stroke="#B2B5BE" stroke-width="1" stroke-dasharray="4 3" opacity="${op}"`) +
      drawLabel(x1 + 4, Math.min(e.y, tg.y) + 11, 'Target ' + sg((rew / (e.p || 1)) * 100) + '% · R:R 1:' + rr.toFixed(1), 'dnote') +
      drawLabel(x1 + 4, Math.max(e.y, st.y) - 3, 'Stop ' + sg((-risk / (e.p || 1)) * 100) + '%', 'dnote');
    hits = `<rect class="hit" x="${x1}" y="${Math.min(e.y, tg.y)}" width="${x2 - x1}" height="${Math.abs(tg.y - e.y)}" fill="rgba(0,0,0,.001)"/>` +
      `<rect class="hit" x="${x1}" y="${Math.min(e.y, st.y)}" width="${x2 - x1}" height="${Math.abs(st.y - e.y)}" fill="rgba(0,0,0,.001)"/>`;
  } else if (t === 'dateRange' && P.length >= 2) {
    const [a, b] = P;
    const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
    const bars = Math.abs(Math.round(b.l - a.l));
    inner = `<rect x="${x1}" y="0" width="${Math.max(1, x2 - x1)}" height="${H}" fill="${col}" fill-opacity=".08" stroke="none"/>` +
      drawLine(x1, 0, x1, H, base) + drawLine(x2, 0, x2, H, base) +
      drawLabel(x1 + 4, 12, bars + ' bars', 'dnote');
    hits = hit(x1, 0, x1, H) + hit(x2, 0, x2, H);
  }
  if (!inner) return '';
  let tag = '';
  if ((t === 'hline' || t === 'hray') && P[0]) {
    tag = drawLabel(8, P[0].y - 4, (d.text ? d.text + ' · ' : '') + '₹' + fmt(P[0].p), 'dnote');
  } else if (d.text && P.length >= 2 && !d.preview) {
    tag = drawLabel((P[0].x + P[1].x) / 2, (P[0].y + P[1].y) / 2 - 4, d.text, 'dnote');
  }
  const handles = DRAW.sel === d.id && !d.preview
    ? P.map(q => `<circle class="dh" cx="${q.x}" cy="${q.y}" r="3.6"/>`).join('') : '';
  return `<g class="dshape${DRAW.sel === d.id ? ' sel' : ''}${d.ai ? ' ai' : ''}${d.preview ? ' preview' : ''}" data-id="${esc(d.id)}">${inner}${hits}${tag}${handles}</g>`;
}
function drawWireLayer(svg) {
  if (svg.dataset.wired) return;
  svg.dataset.wired = '1';
  svg.addEventListener('click', e => {
    if (DRAW.tool === 'cursor') {
      const g = e.target.closest('.dshape');
      DRAW.sel = g && !g.classList.contains('preview') ? g.dataset.id : null;
      drawRender();
      return;
    }
    if (DRAW.tool === 'brush') return;
    const xy = drawXY(e); if (!xy) return;
    drawAddPoint(xy.x, xy.y);
  });
  svg.addEventListener('dblclick', e => {
    const g = e.target.closest('.dshape');
    if (!g || g.classList.contains('preview')) return;
    DRAW.list = DRAW.list.filter(d => d.id !== g.dataset.id);
    DRAW.sel = null; drawCommit();
  });
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const xy = drawXY(e); if (!xy) return;
    if (DRAW.tool === 'brush') {
      e.preventDefault();
      DRAW.brushPts = [drawAnchor(xy.x, xy.y)].filter(Boolean);
      try { svg.setPointerCapture(e.pointerId); } catch (err) {}
      drawRender();
      return;
    }
    if (DRAW.tool !== 'cursor') return;
    const g = e.target.closest('.dshape');
    if (!g || g.classList.contains('preview')) return;
    const d = DRAW.list.find(x => x.id === g.dataset.id);
    if (!d) return;
    DRAW.sel = d.id; drawRender();
    const ts = S.mainChart.timeScale(), ser = S.candleSeries;
    const start = { x: e.clientX, y: e.clientY, l: ts.coordinateToLogical(xy.x), p: ser.coordinateToPrice(xy.y), pts: d.pts.map(pt => ({ ...pt })) };
    let moved = false;
    const move = ev => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      const dl = ts.coordinateToLogical(xy.x + dx) - start.l;
      const dp = ser.coordinateToPrice(xy.y + dy) - start.p;
      d.pts = start.pts.map(pt => { const l = pt.l + dl; return { l, p: pt.p + dp, t: drawTimeAt(l) }; });
      drawRender();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) drawCommit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  svg.addEventListener('pointermove', e => {
    const xy = drawXY(e); if (!xy) return;
    if (DRAW.brushPts) {
      const pt = drawAnchor(xy.x, xy.y);
      if (pt) { DRAW.brushPts.push(pt); drawSchedule(); }
      return;
    }
    if (DRAW.tool === 'cursor' || !DRAW.pts.length) return;
    DRAW.hover = drawAnchor(xy.x, xy.y);
    drawSchedule();
  });
  svg.addEventListener('pointerup', e => {
    if (!DRAW.brushPts) return;
    const pts = DRAW.brushPts; DRAW.brushPts = null;
    if (pts.length >= 2) {
      DRAW.list.push({ id: 'd' + Date.now().toString(36) + (DRAW.seq++), type: 'brush', pts, color: DRAW.color });
      DRAW.tool = 'cursor'; drawSyncToolbar(); drawCommit();
    } else drawRender();
    try { svg.releasePointerCapture(e.pointerId); } catch (err) {}
  });
  svg.addEventListener('pointerleave', () => {
    if (DRAW.hover) { DRAW.hover = null; drawSchedule(); }
  });
}
function drawAi() {
  const cs = DRAW.bars;
  if (!cs || cs.length < 30) { drawMsgNote('AI needs more candles on this chart.'); return; }
  const last = cs.slice(-120), base = cs.length - last.length;
  const highs = [], lows = [];
  for (let i = 2; i < last.length - 2; i++) {
    const c = last[i];
    if (c.high >= last[i - 1].high && c.high >= last[i - 2].high && c.high >= last[i + 1].high && c.high >= last[i + 2].high) highs.push({ i: base + i, p: c.high });
    if (c.low <= last[i - 1].low && c.low <= last[i - 2].low && c.low <= last[i + 1].low && c.low <= last[i + 2].low) lows.push({ i: base + i, p: c.low });
  }
  const recent = last.slice(-20);
  const lastPx = last[last.length - 1].close;
  // nearest real levels around the current price: highest swing low below,
  // lowest swing high above; fall back to the recent range.
  const below = lows.map(x => x.p).filter(p => p < lastPx);
  const above = highs.map(x => x.p).filter(p => p > lastPx);
  const rLevel = above.length ? Math.min(...above) : Math.max(...recent.map(c => c.high));
  const sLevel = below.length ? Math.max(...below) : Math.min(...recent.map(c => c.low));
  const lastL = cs.length - 1;
  DRAW.list = DRAW.list.filter(d => !d.ai);
  const add = (type, pts, color, text) => DRAW.list.push({ id: 'ai' + Date.now().toString(36) + (DRAW.seq++), type, pts: pts.map(pt => ({ ...pt, t: drawTimeAt(pt.l) })), color, ai: true, text });
  add('hline', [{ l: lastL, p: rLevel }], '#EF5350', 'AI resistance');
  add('hline', [{ l: lastL, p: sLevel }], '#26A69A', 'AI support');
  add('rect', [{ l: Math.max(0, lastL - 45), p: sLevel }, { l: lastL, p: rLevel }], '#2962FF');
  if (lows.length >= 2) add('trend', [{ l: lows[lows.length - 2].i, p: lows[lows.length - 2].p }, { l: lows[lows.length - 1].i, p: lows[lows.length - 1].p }], '#2962FF', 'AI trend');
  else if (highs.length >= 2) add('trend', [{ l: highs[highs.length - 2].i, p: highs[highs.length - 2].p }, { l: highs[highs.length - 1].i, p: highs[highs.length - 1].p }], '#2962FF', 'AI trend');
  const lo = lows[lows.length - 1], hi = highs[highs.length - 1];
  if (lo && hi) add('fib', [{ l: Math.min(lo.i, hi.i), p: lo.p }, { l: Math.max(lo.i, hi.i), p: hi.p }], '#AB47BC');
  DRAW.sel = null; DRAW.tool = 'cursor'; drawSyncToolbar(); drawCommit();
  drawMsgNote(`AI auto-draw on ${S.sym}: support ₹${fmt(sLevel)} · resistance ₹${fmt(rLevel)} · trend line${lo && hi ? ' · Fibonacci' : ''}. Price ₹${fmt(lastPx)} is ${lastPx > rLevel ? 'above resistance (bullish continuation zone)' : lastPx < sLevel ? 'below support (caution zone)' : 'inside the zone (wait for a break)'}.`);
}
function drawMsgNote(text) {
  const box = $('chatMessages');
  if (box && typeof deskMsg === 'function') deskMsg('DRAWING', '<div class="mt">' + esc(text) + '</div>', 'ai');
}
function tvAttachChartTools(chart, series) {
  DRAW.bars = cleanCandles(((S.analysis || {}).chart || {}).candles);
  const host = $('candles');
  if (!host) return;
  let svg = host.querySelector('.tv-draw-layer');
  if (!svg) {
    svg = document.createElementNS(DRAW_SVG, 'svg');
    svg.setAttribute('class', 'tv-draw-layer');
    svg.setAttribute('aria-hidden', 'true');
  }
  host.appendChild(svg);            // keep the drawing layer above the chart
  drawWireLayer(svg);
  if (!host.dataset.rangeWired) {
    host.dataset.rangeWired = '1';
    const markUser = () => { S.userAt = Date.now(); };
    host.addEventListener('pointerdown', markUser, true);
    host.addEventListener('wheel', markUser, { capture: true, passive: true });
    host.addEventListener('touchstart', markUser, { capture: true, passive: true });
  }
  try {
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      // remember only the user's pan/zoom, not programmatic fits/restores
      if (Date.now() - (S.userAt || 0) < 2500 && Date.now() > (S.rangeLockedUntil || 0)) {
        try { S.userRange = chart.timeScale().getVisibleLogicalRange(); } catch (e) { /* ignore */ }
      }
      drawSchedule();
    });
  } catch (e) { /* old lib */ }
  drawRemap();
  try { chart.subscribeClick(() => { if (DRAW.sel) { DRAW.sel = null; drawRender(); } }); } catch (e) { /* old lib */ }
  // OHLC readout follows the crosshair (TradingView-style), and returns to the last candle.
  try {
    chart.subscribeCrosshairMove(param => {
      const el = $('chOhlc'); if (!el) return;
      const bar = param && param.seriesData ? param.seriesData.get(series) : null;
      if (!bar || bar.open == null) { updateChartOhlc(); return; }
      const cc = bar.close >= bar.open ? 'up' : 'down';
      el.innerHTML = `O <b>${fmt(bar.open)}</b> H <b class="up">${fmt(bar.high)}</b> L <b class="down">${fmt(bar.low)}</b> C <b class="${cc}">${fmt(bar.close)}</b>`;
    });
  } catch (e) { /* older lib */ }
  drawSyncToolbar();
  drawRender();
}
document.addEventListener('keydown', e => {
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
  if (e.key === 'Escape') {
    const had = DRAW.pts.length || DRAW.brushPts || DRAW.sel || DRAW.tool !== 'cursor';
    DRAW.pts = []; DRAW.brushPts = null; DRAW.hover = null; DRAW.sel = null;
    if (DRAW.tool !== 'cursor') { DRAW.tool = 'cursor'; drawSyncToolbar(); }
    if (had) { drawRender(); e.stopImmediatePropagation(); }   // cancel drawing first so fullscreen does not close
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && DRAW.sel) {
    e.preventDefault(); drawDeleteSel();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault(); e.shiftKey ? drawRedo() : drawUndo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault(); drawRedo();
  }
});
window.addEventListener('resize', drawSchedule);

function wireTvWorkspace() {
  drawInit();
  // quick timeframe row
  document.querySelectorAll('#tvTfs button').forEach(b => b.addEventListener('click', () => setTf(b.dataset.tf)));
  // bottom tabs
  const bottom = $('tvBottomTabs');
  if (bottom) bottom.addEventListener('click', e => {
    const b = e.target.closest('button[data-p]'); if (!b) return;
    bottom.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('#tvPanes .tv-pane').forEach(p => p.classList.toggle('on', p.dataset.p === b.dataset.p));
    const panes = $('tvPanes'); if (panes) panes.scrollTop = 0;
    if (b.dataset.p === 'fund') loadTvFund();
  });
  // right tabs
  const rt = $('tvRTabs');
  if (rt) rt.addEventListener('click', e => {
    const b = e.target.closest('button[data-r]'); if (!b) return;
    rt.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tv-rpane').forEach(p => p.classList.toggle('on', p.dataset.r === b.dataset.r));
  });
  // watchlist (NSE + BSE search suggestions)
  wlRender();
  const wlAddBtn = $('wlAdd'), wlInput = $('wlInput'), wlSug = $('wlSug');
  let wlTimer = null;
  const wlClose = () => { if (wlSug) wlSug.hidden = true; };
  const wlSearch = async () => {
    if (!wlInput || !wlSug) return;
    const q = wlInput.value.trim();
    if (!q) { wlClose(); return; }
    try {
      const [local, world] = await Promise.all([
        api('/api/search?q=' + encodeURIComponent(q)).catch(() => ({ results: [] })),
        api('/api/world/search?q=' + encodeURIComponent(q)).catch(() => ({ results: [] }))
      ]);
      const items = [];
      for (const x of (local.results || [])) items.push({ sym: x.symbol, nm: x.name || '', ex: x.exchange || x.ex || 'NSE' });
      const seen = new Set(items.map(i => i.sym.toUpperCase()));
      for (const x of (world.results || [])) {
        if (x.india || seen.has(String(x.symbol).toUpperCase())) continue;
        items.push({ sym: x.symbol, nm: x.name || '', ex: 'WORLD', c: x.country || '', f: x.flag || '', l: x.exchLabel || '' });
      }
      wlSug.innerHTML = items.length
        ? items.slice(0, 12).map(x => '<button type="button" data-sym="' + esc(x.sym) + '" data-nm="' + esc(x.nm) + '" data-ex="' + esc(x.ex) + '" data-c="' + esc(x.c || '') + '" data-f="' + esc(x.f || '') + '" data-l="' + esc(x.l || '') + '">' +
            '<b>' + esc(x.sym) + '</b><span>' + esc(x.nm) + '</span><em>' + (x.ex === 'WORLD' ? esc((x.f ? x.f + ' ' : '') + (x.c || 'World') + ' · ' + (x.l || '')) : esc(x.ex)) + '</em></button>').join('')
        : '<div class="mut">No stock found for "' + esc(q) + '"</div>';
      wlSug.hidden = false;
    } catch (e) { wlClose(); }
  };
  const wlPick = b => wlAdd(b.dataset.sym, b.dataset.nm, b.dataset.ex, { c: b.dataset.c, f: b.dataset.f, l: b.dataset.l });
  if (wlInput) {
    wlInput.addEventListener('input', () => { clearTimeout(wlTimer); wlTimer = setTimeout(wlSearch, 220); });
    wlInput.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const first = wlSug && wlSug.querySelector('button[data-sym]');
      if (first) { wlPick(first); wlInput.value = ''; wlClose(); }
      else if (wlInput.value.trim()) { wlAdd(wlInput.value); wlInput.value = ''; wlClose(); }
    });
    wlInput.addEventListener('focus', () => { if (wlInput.value.trim()) wlSearch(); });
  }
  if (wlSug) wlSug.addEventListener('click', e => {
    const b = e.target.closest('button[data-sym]');
    if (!b) return;
    wlPick(b);
    if (wlInput) wlInput.value = '';
    wlClose();
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.tv-wl-add') && !e.target.closest('#wlSug')) wlClose();
  });
  if (wlAddBtn) wlAddBtn.addEventListener('click', () => {
    const first = wlSug && wlSug.querySelector('button[data-sym]');
    if (first) wlPick(first);
    else if (wlInput && wlInput.value.trim()) wlAdd(wlInput.value);
    if (wlInput) wlInput.value = '';
    wlClose();
  });
  const wlBox = $('wlList');
  if (wlBox) wlBox.addEventListener('click', e => {
    const x = e.target.closest('.x[data-x]');
    if (x) { e.stopPropagation(); wlSet(wlGet().filter(it => it.s !== x.dataset.x)); wlRender(); return; }
    const row = e.target.closest('.wl-row[data-sym]');
    if (!row) return;
    if (row.dataset.ex === 'WORLD') {
      const it = wlGet().find(x2 => x2.s === row.dataset.sym) || { s: row.dataset.sym };
      openWorldSymbol({ symbol: it.s, name: it.n, country: it.c, flag: it.f, exchLabel: it.l || 'WORLD', world: true });
    } else openSymbol(row.dataset.sym, row.dataset.ex || 'NSE');
  });
  wlStart();
  // news date filter (today / yesterday / day before)
  const days = $('newsDays');
  if (days) days.addEventListener('click', e => {
    const b = e.target.closest('button[data-d]'); if (!b) return;
    days.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    S.newsDay = b.dataset.d;
    renderNewsFeed();
  });
}


/* ---------------- SETUP · INSIDE CANDLE SETUP ---------------- */
const SETUP_TF = { '5m': '5 Min', '15m': '15 Min', '30m': '30 Min', '1h': '1 Hour', '4h': '4 Hour', '1d': 'Daily', '1w': 'Weekly', '1mo': 'Monthly' };
const setupState = { tfs: new Set(['15m', '1h', '1d']), rows: [], progress: null, poll: null, loading: false, at: 0 };
function setupUrl(force) {
  return '/api/setup/inside-candle?tfs=' + encodeURIComponent([...setupState.tfs].join(',')) + '&limit=300' + (force ? '&refresh=1' : '');
}
function setupConfluence() {
  const m = new Map();
  for (const r of setupState.rows) {
    if (!m.has(r.s)) m.set(r.s, new Set());
    m.get(r.s).add(r.tf);
  }
  return m;
}
async function loadSetup(force) {
  if (setupState.loading) return;
  setupState.loading = true;
  const live = $('setupLive'), btn = $('setupScan');
  if (btn) btn.disabled = true;
  if (live) { live.textContent = '● scanning…'; live.classList.add('on'); }
  try {
    const d = await api(setupUrl(force), { timeout: 30000 });
    if (!d || !d.rows) throw new Error((d && d.error) || 'no data');
    setupState.rows = d.rows;
    setupState.progress = d.progress;
    setupState.at = d.at;
    renderSetup();
    const p = d.progress;
    if (p && p.running) {
      if (live) live.textContent = '● scanning ' + p.done + '/' + p.total;
      clearTimeout(setupState.poll);
      setupState.poll = setTimeout(() => { if (document.body.dataset.view === 'setup') loadSetup(); }, 4000);
    } else if (live) {
      live.textContent = '● ' + setupState.rows.length + ' setups · ' + (p ? p.total : 0) + ' stocks';
    }
  } catch (e) {
    if (live) { live.textContent = '● ' + e.message; live.classList.remove('on'); }
    const tbody = $('setupRows');
    if (tbody && !setupState.rows.length) tbody.innerHTML = '<tr><td colspan="10" class="setup-empty">Scan failed: ' + esc(e.message) + '</td></tr>';
  } finally {
    setupState.loading = false;
    if (btn) btn.disabled = false;
  }
}
function renderSetup() {
  const q = (($('setupSearch') || {}).value || '').trim().toUpperCase();
  const bias = (($('setupBias') || {}).value) || 'all';
  const sort = (($('setupSort') || {}).value) || 'score';
  const confOnly = !!($('setupConf') || {}).checked;
  const armOnly = !!($('setupArm') || {}).checked;
  const conf = setupConfluence();
  let list = setupState.rows.filter(r => {
    if (bias !== 'all' && r.bias !== bias) return false;
    if (armOnly && !r.arming) return false;
    if (confOnly && (conf.get(r.s) || new Set()).size < 2) return false;
    if (q && !(String(r.s).toUpperCase().includes(q) || String(r.n).toUpperCase().includes(q))) return false;
    return true;
  });
  const cfOf = r => (conf.get(r.s) || new Set()).size;
  const cmp = {
    score: (a, b) => b.score - a.score || cfOf(b) - cfOf(a),
    edge: (a, b) => (b.edge == null ? -1 : b.edge) - (a.edge == null ? -1 : a.edge) || b.score - a.score,
    squeeze: (a, b) => (b.squeeze == null ? -1 : b.squeeze) - (a.squeeze == null ? -1 : a.squeeze) || b.score - a.score,
    confluence: (a, b) => cfOf(b) - cfOf(a) || b.score - a.score,
    recent: (a, b) => (b.mother.t || 0) - (a.mother.t || 0)
  }[sort] || ((a, b) => b.score - a.score);
  list = list.slice().sort(cmp);

  const nBull = list.filter(r => r.bias === 'bullish').length;
  const nBear = list.filter(r => r.bias === 'bearish').length;
  const nStock = new Set(list.map(r => r.s)).size;
  const nConf = list.filter(r => cfOf(r) >= 2).length;
  const stats = $('setupStats');
  if (stats) {
    stats.innerHTML =
      '<span class="acc">setups <b>' + list.length + '</b></span>' +
      '<span>stocks <b>' + nStock + '</b></span>' +
      '<span class="up">bullish <b>' + nBull + '</b></span>' +
      '<span class="down">bearish <b>' + nBear + '</b></span>' +
      '<span>multi-TF <b>' + nConf + '</b></span>' +
      (setupState.progress ? '<span>scanned <b>' + setupState.progress.done + '/' + setupState.progress.total + '</b> · ' + setupState.progress.secs + 's</span>' : '');
  }
  const prog = $('setupProg'), bar = $('setupProgBar'), txt = $('setupProgTxt');
  const p = setupState.progress;
  if (prog && p) {
    prog.hidden = false;
    const pct = p.total ? Math.round(p.done / p.total * 100) : 0;
    if (bar) bar.style.width = pct + '%';
    if (txt) txt.textContent = p.running ? ('scanning ' + p.done + ' / ' + p.total + ' stocks (' + pct + '%) · errors ' + p.errors)
      : ('scan complete · ' + p.total + ' stocks · ' + p.secs + 's · errors ' + p.errors);
  }
  // Multi-TF confluence leaderboard: most timeframes with an inside candle.
  const leaders = $('setupLeaders');
  if (leaders) {
    const bySym = new Map();
    for (const r of setupState.rows) {
      const x = bySym.get(r.s) || { s: r.s, n: r.n, tfs: new Set(), best: 0 };
      x.tfs.add(r.tf);
      x.best = Math.max(x.best, r.score);
      bySym.set(r.s, x);
    }
    const top = [...bySym.values()].filter(x => x.tfs.size >= 2)
      .sort((a, b) => b.tfs.size - a.tfs.size || b.best - a.best).slice(0, 6);
    leaders.innerHTML = top.length
      ? '<span class="setup-lead-lb">MULTI-TF LEADERS</span>' + top.map(x =>
        '<button type="button" class="setup-lead" data-sym="' + esc(x.s) + '" title="' + esc(x.n) + '"><b>' + esc(x.s) + '</b><span>×' + x.tfs.size + ' · ' + x.best + '</span></button>').join('')
      : '';
  }

  const tbody = $('setupRows');
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="setup-empty">' +
      (setupState.progress && setupState.progress.running ? 'Scanning… no inside candle found yet. The list fills in by itself in a moment.'
        : 'No setup matches this filter. Change the timeframe or press SCAN.') + '</td></tr>';
    return;
  }
  tbody.innerHTML = list.map((r, i) => {
    const c = cfOf(r);
    const biasCls = r.bias === 'bullish' ? 'bullish' : r.bias === 'bearish' ? 'bearish' : 'neutral';
    const tags = (r.tags || []).map(t => {
      const hot = /EDGE|SQUEEZE|INSIDE|NR7/.test(t) ? 'hot' : /DRY/.test(t) ? 'up' : '';
      return '<span class="setup-tag ' + hot + '">' + esc(t) + '</span>';
    }).join('');
    return '<tr data-sym="' + esc(r.s) + '">' +
      '<td class="setup-rk">' + (i + 1) + '</td>' +
      '<td class="setup-stk"><b>' + esc(r.s) + '</b><span>' + esc(r.n) + '</span></td>' +
      '<td><span class="setup-tf' + (c >= 2 ? ' conf' : '') + '" title="' + (c >= 2 ? c + ' timeframes inside candle' : '') + '">' + esc(SETUP_TF[r.tf] || r.tf) + (c >= 2 ? ' ×' + c : '') + '</span></td>' +
      '<td><div class="setup-date">' + esc(String(r.mother.at || '').replace(' IST', '')) + '</div><span class="setup-state ' + esc(r.state) + '">' + (r.state === 'forming' ? 'FORMING' : 'CLOSED') + '</span></td>' +
      '<td><span class="setup-bias ' + biasCls + '">' + esc(r.bias) + '</span></td>' +
      '<td class="setup-num">' + fmt(r.mother.l) + ' – ' + fmt(r.mother.h) + '</td>' +
      '<td><div class="setup-lv"><span class="up">▲ ' + fmt(r.levels.up) + '<i>' + (r.dist.up > 0 ? '+' : '') + r.dist.up + '%</i>' + (r.arming ? '<b class="setup-arm">ARMED</b>' : '') + '</span>' +
      '<span class="down">▼ ' + fmt(r.levels.down) + '<i>' + (r.dist.down > 0 ? '+' : '') + r.dist.down + '%</i></span></div></td>' +
      '<td><div class="setup-score"><div class="setup-score-bar"><i style="width:' + Math.max(4, Math.min(100, r.score)) + '%"></i></div><b>' + r.score + '</b></div></td>' +
      '<td><span class="setup-edge ' + (r.bias === 'bullish' ? 'up' : r.bias === 'bearish' ? 'down' : '') + '">' + (r.edge == null ? '—' : r.edge + '%') + '<em>' + (r.edgeN ? '(' + r.edgeN + ')' : '') + '</em></span></td>' +
      '<td><div class="setup-tags">' + tags + '</div></td>' +
      '</tr>';
  }).join('');
}
function wireSetup() {
  const tfs = $('setupTfs');
  if (tfs) tfs.addEventListener('click', e => {
    const b = e.target.closest('button[data-tf]');
    if (!b) return;
    const tf = b.dataset.tf;
    if (setupState.tfs.has(tf) && setupState.tfs.size > 1) setupState.tfs.delete(tf);
    else setupState.tfs.add(tf);
    b.classList.toggle('on', setupState.tfs.has(tf));
    setupState.rows = []; setupState.progress = null;
    clearTimeout(setupState.poll);
    loadSetup();
  });
  const scan = $('setupScan');
  if (scan) scan.addEventListener('click', () => { clearTimeout(setupState.poll); loadSetup(true); });
  ['setupBias', 'setupSort'].forEach(id => { const el = $(id); if (el) el.addEventListener('change', renderSetup); });
  ['setupSearch'].forEach(id => { const el = $(id); if (el) el.addEventListener('input', renderSetup); });
  ['setupConf', 'setupArm'].forEach(id => { const el = $(id); if (el) el.addEventListener('change', renderSetup); });
  const rows = $('setupRows');
  if (rows) rows.addEventListener('click', e => {
    const tr = e.target.closest('tr[data-sym]');
    if (!tr) return;
    openStockDetail(tr.dataset.sym, 'NSE', null);
  });
  const leaders = $('setupLeaders');
  if (leaders) leaders.addEventListener('click', e => {
    const b = e.target.closest('.setup-lead[data-sym]');
    if (!b) return;
    openStockDetail(b.dataset.sym, 'NSE', null);
  });
}


/* Option chain (contract ladder) */
async function loadOptChain() {
  const sel = $('optUnd');
  if (!sel) return;
  // Invalidate old replies on every new load (NSE<->BSE switch race).
  S.optGen = (S.optGen || 0) + 1;
  const ex = S.optEx || 'NSE';
  try {
    const d = await api('/api/options/underlyings?ex=' + ex);
    const list = d.underlyings || [];
    const keep = sel.value;
    // First all NIFTY/BSE indices, then stocks.
    const isIdx = u => /NIFTY|SENSEX|BANKEX|FOCIT/.test(u);
    const idx = list.filter(isIdx);
    const stk = list.filter(u => !isIdx(u));
    const opts = u => `<option value="${esc(u)}">${esc(u)}</option>`;
    sel.innerHTML = (idx.length ? `<optgroup label="Indices">${idx.map(opts).join('')}</optgroup>` : '') +
      (stk.length ? `<optgroup label="Stocks">${stk.map(opts).join('')}</optgroup>` : '') ||
      '<option value="">no contracts</option>';
    if (list.includes(keep)) sel.value = keep;
    else {
      // NIFTY for NSE, SENSEX for BSE by default.
      const pref = ex === 'BSE' ? 'SENSEX' : 'NIFTY';
      if (list.includes(pref)) sel.value = pref;
    }
    await loadOptExpiry();
  } catch (e) {
    const meta = $('optMeta'); if (meta) meta.textContent = 'unavailable: ' + e.message;
  }
}
const OPT_INDEX = /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50|NIFTYFPI|NIFTYNXT50)$/;
function optType(u) { return OPT_INDEX.test(u) ? 'Indices' : 'Equity'; }

async function loadOptExpiry() {
  const ex = S.optEx || 'NSE';
  const u = ($('optUnd') || {}).value;
  const expSel = $('optExp'), meta = $('optMeta');
  if (!u) { if ($('optTable')) $('optTable').innerHTML = ''; if (meta) meta.textContent = ''; return; }
  if (meta) meta.textContent = 'loading ' + u + ' …';
  let live = null;
  if (ex === 'NSE') {
    try { live = await api('/api/nse/optionchain?symbol=' + encodeURIComponent(u) + '&type=' + optType(u)); } catch (e) { live = null; S.optNseErr = e.message; }
  }
  if (live && live.rows && live.rows.length) {
    S.optChain = null;
    S.optLive = null;
    S.optNse = live;
    const exps = live.expiries && live.expiries.length ? live.expiries : [live.expiry];
    const keep = expSel ? expSel.value : '';
    if (expSel) {
      expSel.innerHTML = exps.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
      expSel.value = exps.includes(keep) ? keep : (exps.includes(live.expiry) ? live.expiry : exps[0]);
    }
    renderOptTable();
    // lot size + contract symbol ladder in the background (non-blocking)
    api('/api/options/chain?underlying=' + encodeURIComponent(u) + '&ex=NSE').then(d => {
      S.optLadder = d; S.optSig = ''; renderOptTable();
    }).catch(() => {});
    optLiveTick();
    return;
  }
  S.optNse = null;
  S.optSpot = null;
  try {
    const d = await api('/api/options/chain?underlying=' + encodeURIComponent(u) + '&ex=' + ex);
    S.optChain = d;
    const exps = d.expiries || [];
    const keep = expSel ? expSel.value : '';
    if (expSel) {
      expSel.innerHTML = exps.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
      if (exps.includes(keep)) expSel.value = keep;
    }
    renderOptTable();
    loadOptSpot().then(renderOptTable);
    optLiveTick();
  } catch (e) {
    if (meta) meta.textContent = 'unavailable: ' + e.message;
  }
}
function optYahooSymbol(u) {
  const map = { NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK', FINNIFTY: '^CNXFIN', NIFTYNXT50: '^NSMIDCP', SENSEX: '^BSESN' };
  if (map[u]) return map[u];
  if (/^(BANKEX|FOCIT|SENSEX50|MIDCPNIFTY)$/.test(u)) return '';
  return /^[A-Z0-9&.-]+$/.test(u) ? u + '.NS' : '';
}
async function loadOptSpot() {
  const d = S.optChain;
  if (!d) return;
  const ys = optYahooSymbol(d.underlying);
  if (!ys) return;
  try {
    const q = await api('/api/quotes?symbols=' + encodeURIComponent(ys));
    const row = (q.quotes || [])[0];
    if (row && !row.error && row.price != null) S.optSpot = row.price;
  } catch (e) { /* keep the old spot */ }
}
/* In the BSE chain, premiums only come from Kite; spot stays live from the free feed. */
function paintOptBseSpot() {
  const d = S.optChain; if (!d) return;
  const exp = ($('optExp') || {}).value || '';
  const rows = (d.strikes && d.strikes[exp]) || [];
  const spot = S.optSpot;
  const meta = $('optMeta');
  if (meta) {
    meta.textContent = `${d.underlying} · ${d.exchange} · ${exp} · ${rows.length} strikes` +
      (spot ? ` · spot ₹${fmt(spot)} · LIVE` : '') +
      (S.optLive ? ' (broker live)' : ' · live premiums: Kite/Upstox not connected');
  }
  if (!spot || !rows.length) return;
  const atm = rows.reduce((best, r) => Math.abs(r.strike - spot) < Math.abs(best.strike - spot) ? r : best, rows[0]).strike;
  document.querySelectorAll('#optTable tbody tr').forEach(tr => {
    tr.classList.toggle('atm', Number(tr.dataset.strike) === atm);
  });
}
async function loadOptLive() {
  const gen = S.optGen || 0;
  const ex = S.optEx || 'NSE';
  if (ex !== 'NSE') S.optNse = null;   // do not show an old NSE live chain on BSE/other
  if (S.optNse) {
    const d = S.optNse;
    const exp = ($('optExp') || {}).value || d.expiry;
    try {
      const r = await api('/api/nse/optionchain?symbol=' + encodeURIComponent(d.underlying) +
        '&type=' + encodeURIComponent(d.type) + '&expiry=' + encodeURIComponent(exp));
      if (gen !== (S.optGen || 0) || (S.optEx || 'NSE') !== 'NSE') return;
      if (r && r.rows && r.rows.length) { S.optNse = r; S.optNseErr = ''; }
    } catch (e) { S.optNseErr = e.message; }
    return;
  }
  const d = S.optChain;
  if (!d) { S.optLive = null; return; }
  const exp = ($('optExp') || {}).value || '';
  try {
    const r = await api('/api/options/live?underlying=' + encodeURIComponent(d.underlying) + '&ex=' + d.exchange + '&expiry=' + encodeURIComponent(exp));
    if (gen !== (S.optGen || 0) || (S.optEx || 'NSE') !== ex) return;
    S.optLive = r && r.live ? r : null;
  } catch (e) { S.optLive = null; }
}
function optLiveTick() {
  clearTimeout(S.optLiveTimer);
  S.optLiveTimer = setTimeout(async () => {
    if (document.body.dataset.view !== 'optchain') return;
    if (S.optEx !== 'NSE' && S.optChain) {
      // BSE chain: keep spot live every 2 seconds (premiums come from Kite).
      await loadOptSpot();
      paintOptBseSpot();
      optLiveTick();
      return;
    }
    await loadOptLive();
    renderOptTable();
    optLiveTick();
  }, S.optNse ? 1500 : 2000);
}
const optOi = n => {
  if (n == null || !isFinite(n)) return '—';
  const v = Math.round(Number(n));
  const a = Math.abs(v);
  return a >= 1e7 ? (v / 1e7).toFixed(2) + 'Cr' : a >= 1e5 ? (v / 1e5).toFixed(2) + 'L' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v);
};
const optPx = v => v == null ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const optIv = v => (v == null || !v) ? '—' : Number(v).toFixed(1);
const optPct = v => v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
const optCls = v => v == null ? '' : (v > 0 ? 'up' : v < 0 ? 'dn' : '');

function optSig() {
  const d = S.optNse;
  if (!d) return '';
  const exp = ($('optExp') || {}).value || d.expiry;
  return 'nse|' + d.underlying + '|' + exp + '|' + d.rows.length + '|' + (d.rows[0] || {}).strike + '|' + (d.rows[d.rows.length - 1] || {}).strike;
}

/* NSE's full live chain - cells are built once, then only numbers change
   (no flicker / scroll jump). */
function buildOptNse() {
  const d = S.optNse, tbl = $('optTable'), meta = $('optMeta');
  if (!tbl || !d) return;
  const exp = ($('optExp') || {}).value || d.expiry;
  const spot = d.spot;
  const atm = spot ? d.rows.reduce((b, r) => Math.abs(r.strike - spot) < Math.abs(b.strike - spot) ? r : b, d.rows[0]).strike : 0;
  const ladderRows = (S.optLadder && S.optLadder.strikes && S.optLadder.strikes[exp]) || [];
  const lotAt = st => { const x = ladderRows.find(l => l.strike === st); return x ? x.lot : ''; };
  if (meta) {
    meta.textContent = `${d.underlying} · NSE · ${exp} · ${d.rows.length} strikes · spot ₹${optPx(spot)} · PCR ${d.pcr == null ? '—' : d.pcr} · ` +
      `CE OI ${optOi(d.totals && d.totals.ceOi)} · PE OI ${optOi(d.totals && d.totals.peOi)} · LIVE ${d.timestamp || ''}` +
      (S.optNseErr ? ' · retry: ' + S.optNseErr : '');
  }
  const head = `<thead>
    <tr class="grp"><th colspan="6" class="ceh">CALLS (CE)</th><th class="kh">STRIKE</th><th colspan="6" class="peh">PUTS (PE)</th></tr>
    <tr><th>OI</th><th>Chg OI</th><th>Volume</th><th>IV</th><th>LTP</th><th>Chg%</th>
      <th class="kh">Strike</th>
      <th>Chg%</th><th>LTP</th><th>IV</th><th>Volume</th><th>Chg OI</th><th>OI</th></tr>
  </thead>`;
  const body = d.rows.map(r => {
    const ce = r.CE || {}, pe = r.PE || {};
    const lot = lotAt(r.strike);
    const itm = spot ? (r.strike < spot ? 'itm-ce' : r.strike > spot ? 'itm-pe' : '') : '';
    return `<tr data-strike="${r.strike}" class="${r.strike === atm ? 'atm ' : ''}${itm}">
      <td class="ce num" data-f="ce.oi"></td><td class="ce num" data-f="ce.oiChange"></td><td class="ce num" data-f="ce.volume"></td>
      <td class="ce num" data-f="ce.iv"></td><td class="ce num b" data-f="ce.ltp"></td><td class="ce num" data-f="ce.pct"></td>
      <td class="k">${r.strike}${lot ? `<span class="lot">${lot}</span>` : ''}</td>
      <td class="pe num" data-f="pe.pct"></td><td class="pe num b" data-f="pe.ltp"></td><td class="pe num" data-f="pe.iv"></td>
      <td class="pe num" data-f="pe.volume"></td><td class="pe num" data-f="pe.oiChange"></td><td class="pe num" data-f="pe.oi"></td>
    </tr>`;
  }).join('');
  tbl.innerHTML = head + '<tbody>' + body + '</tbody>';
  S.optCells = [...tbl.querySelectorAll('tbody tr')].map(tr => ({ tr, ce: (d.rows.find(r => r.strike === Number(tr.dataset.strike)) || {}).CE, pe: (d.rows.find(r => r.strike === Number(tr.dataset.strike)) || {}).PE }));
  S.optSig = optSig();
  paintOptNse();
}

function paintOptNse() {
  const d = S.optNse;
  if (!d || !S.optCells) return;
  const meta = $('optMeta');
  if (meta) {
    meta.textContent = `${d.underlying} · NSE · ${($('optExp') || {}).value || d.expiry} · ${d.rows.length} strikes · spot ₹${optPx(d.spot)} · PCR ${d.pcr == null ? '—' : d.pcr} · ` +
      `CE OI ${optOi(d.totals && d.totals.ceOi)} · PE OI ${optOi(d.totals && d.totals.peOi)} · LIVE ${d.timestamp || ''}` +
      (S.optNseErr ? ' · ' + S.optNseErr : '');
  }
  for (const c of S.optCells) {
    const st = Number(c.tr.dataset.strike);
    const row = d.rows.find(r => r.strike === st);
    if (!row) continue;
    const map = {
      'ce.oi': optOi(row.CE && row.CE.oi), 'ce.oiChange': optOi(row.CE && row.CE.oiChange),
      'ce.volume': optOi(row.CE && row.CE.volume), 'ce.iv': optIv(row.CE && row.CE.iv),
      'ce.ltp': optPx(row.CE && row.CE.ltp), 'ce.pct': optPct(row.CE && row.CE.pct),
      'pe.oi': optOi(row.PE && row.PE.oi), 'pe.oiChange': optOi(row.PE && row.PE.oiChange),
      'pe.volume': optOi(row.PE && row.PE.volume), 'pe.iv': optIv(row.PE && row.PE.iv),
      'pe.ltp': optPx(row.PE && row.PE.ltp), 'pe.pct': optPct(row.PE && row.PE.pct)
    };
    for (const td of c.tr.children) {
      const f = td.dataset && td.dataset.f;
      if (!f) continue;
      const val = map[f];
      if (td.textContent !== val) td.textContent = val;
      const src = f.startsWith('ce.') ? row.CE : row.PE;
      const chg = f.endsWith('pct') ? (src && src.pct) : f.endsWith('oiChange') ? (src && src.oiChange) : null;
      td.classList.toggle('up', chg != null && chg > 0);
      td.classList.toggle('dn', chg != null && chg < 0);
    }
  }
}

function renderOptTable() {
  if (S.optNse) {
    if (!S.optCells || S.optSig !== optSig()) buildOptNse();
    else paintOptNse();
    return;
  }
  const d = S.optChain, expSel = $('optExp'), tbl = $('optTable'), meta = $('optMeta');
  if (!tbl) return;
  const exp = expSel ? expSel.value : '';
  const rows = (d && d.strikes && d.strikes[exp]) || [];
  const live = S.optLive && S.optLive.data ? S.optLive.data : {};
  const spot = S.optSpot;
  const atm = spot && rows.length ? rows.reduce((best, r) => Math.abs(r.strike - spot) < Math.abs(best.strike - spot) ? r : best, rows[0]).strike : 0;
  if (meta) {
    meta.textContent = d
      ? `${d.underlying} · ${d.exchange} · ${exp || ''} · ${rows.length} strikes` +
        (spot ? ` · spot ₹${fmt(spot)}` : '') +
        (S.optLive ? ' · LIVE (broker)' : ' · live: Kite/Upstox not connected')
      : '';
  }
  const px = o => (o && o.ltp != null ? '₹' + fmt(o.ltp) : '—');
  const oi = o => (o && o.oi != null ? optOi(o.oi) : '—');
  tbl.innerHTML = `<thead><tr><th>CE LTP</th><th>CE OI</th><th>CE contract</th><th>Lot</th><th>Strike</th><th>Lot</th><th>PE contract</th><th>PE OI</th><th>PE LTP</th></tr></thead><tbody>` +
    rows.map(r => {
      const ce = r.CE ? live[r.CE.key] : null, pe = r.PE ? live[r.PE.key] : null;
      return `<tr data-strike="${r.strike}" class="${r.strike === atm ? 'atm' : ''}">
        <td>${px(ce)}</td><td>${oi(ce)}</td><td>${r.CE ? esc(r.CE.symbol) : '—'}</td><td>${r.lot || ''}</td>
        <td class="k">${r.strike}</td>
        <td>${r.lot || ''}</td><td>${r.PE ? esc(r.PE.symbol) : '—'}</td><td>${oi(pe)}</td><td>${px(pe)}</td></tr>`;
    }).join('') + `</tbody>`;
  S.optCells = null; S.optSig = null;
}
/* Option chain export: Excel, print/PDF and share (no login needed). */
function optChainRows() {
  const und = ($('optUnd') || {}).value || '', exp = ($('optExp') || {}).value || '';
  const rows = [['Stock Radar · Option chain', und, S.optEx || 'NSE', exp], [(($('optMeta') || {}).textContent || '')]];
  const tbl = $('optTable');
  if (tbl) tbl.querySelectorAll('tr').forEach(tr => {
    const cells = [...tr.children].map(td => td.textContent.trim().replace(/\s+/g, ' '));
    if (cells.some(Boolean)) rows.push(cells);
  });
  return { rows, und, exp };
}
function optExcel() {
  const { rows, und, exp } = optChainRows();
  const html = '<table>' + rows.map(r => '<tr>' + r.map(c => '<td>' + esc(String(c)) + '</td>').join('') + '</tr>').join('') + '</table>';
  const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'Stock-Radar-Option-Chain-' + und + (exp ? '-' + exp : '') + '.xls';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  spToast('Option chain Excel download started ✓');
}
function optPrintHtml() {
  const { rows } = optChainRows();
  return '<!doctype html><html><head><meta charset="utf-8"><title>Stock Radar · Option Chain</title><style>body{font:11px system-ui;padding:18px}h2{margin:0 0 8px}table{border-collapse:collapse;width:100%}td{border:1px solid #bbb;padding:3px 5px;text-align:right;white-space:nowrap}tr:first-child td{font-weight:700}</style></head><body><h2>Stock Radar · Option Chain</h2><table>' +
    rows.map(r => '<tr>' + r.map(c => '<td>' + esc(String(c)) + '</td>').join('') + '</tr>').join('') + '</table></body></html>';
}
function optPrint() {
  const html = optPrintHtml();
  const ifr = document.createElement('iframe');
  ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(ifr);
  ifr.srcdoc = html;
  ifr.onload = () => { try { ifr.contentWindow.focus(); ifr.contentWindow.print(); } catch (e) { spToast('Print blocked: ' + e.message); } };
  setTimeout(() => { try { ifr.remove(); } catch (e) { /* gone */ } }, 60000);
}
async function optShare() {
  const { und, exp } = optChainRows();
  const text = 'Stock Radar option chain · ' + und + ' ' + (S.optEx || 'NSE') + (exp ? ' ' + exp : '') + '\n' + (($('optMeta') || {}).textContent || '') + '\n' + location.origin;
  try {
    if (navigator.share) { await navigator.share({ title: 'Stock Radar · Option Chain', text, url: location.origin }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const ok = copySync(text);
  spToast(ok ? 'Option chain copied ✓' : 'Copy failed');
}
function sectorStocks(sec, q) {
  if (!q) return sec.stocks;
  return sec.stocks.filter(s => s.symbol.includes(q) || String(s.name).toUpperCase().includes(q));
}
function stockChip(s) {
  return `<div class="stk" data-sym="${esc(s.symbol)}" data-ex="${s.nse ? 'NSE' : 'BSE'}">
    <div><div class="s">${esc(s.symbol)}</div><div class="n">${esc(s.name)}</div></div>
    <div class="p ${cl(s.pct)}">${s.pct == null ? '—' : sg(s.pct) + '%'}</div></div>`;
}
function wireStockChips(root) {
  root.querySelectorAll('.stk[data-sym]').forEach(el => {
    if (el.dataset.wired) return;
    el.dataset.wired = '1';
    el.addEventListener('click', e => {
      e.stopPropagation();
      const secEl = el.closest('.sec');
      openStockDetail(el.dataset.sym, el.dataset.ex || 'NSE', secEl ? { type: 'sector', key: secEl.dataset.s } : null);
    });
  });
}

/* ------------------------------------------------------------------ */
/* STOCK DETAIL — chart + 5y balance sheet + quarterly + dividend + news */
/* ------------------------------------------------------------------ */
function destroySpChart() {
  if (S.spRO) { try { S.spRO.disconnect(); } catch (e) { /* ignore */ } S.spRO = null; }
  if (S.spChart) { try { S.spChart.remove(); } catch (e) { /* ignore */ } S.spChart = null; }
  (S.spSubCharts || []).forEach(c => { try { c.remove(); } catch (e) { /* ignore */ } });
  S.spSubCharts = [];
  S.spSeries = {};
  S.spMarkerSeries = null;
  S.spMarkers = [];
}
/* Same indicator switches as the main chart, applied to the detail chart. */
function syncIndButtons() {
  document.querySelectorAll('[data-ind]').forEach(b => {
    if (b.dataset.deskOpen) { b.classList.add('on'); return; }
    b.classList.toggle('on', S.indOn.has(b.dataset.ind));
  });
}
function applySpIndVisibility() {
  const series = S.spSeries || {};
  Object.keys(series).forEach(k => {
    const group = (k === 'bbUpper' || k === 'bbLower') ? 'bb' : k;
    try { series[k].applyOptions({ visible: S.indOn.has(group) }); } catch (e) { /* old lib */ }
  });
  if (S.spMarkerSeries) { try { S.spMarkerSeries.setMarkers(S.indOn.has('vw') ? S.spMarkers : []); } catch (e) { /* ignore */ } }
  const rsiEl = $('spSubRsi'); if (rsiEl) rsiEl.classList.toggle('on', S.indOn.has('rsi'));
  const macdEl = $('spSubMacd'); if (macdEl) macdEl.classList.toggle('on', S.indOn.has('macd'));
  syncIndButtons();
}
function closeStockDetail() {
  const p = $('stockPanel'); if (!p) return;
  p.hidden = true;
  const wasOpen = document.body.classList.contains('sp-open');
  document.body.classList.remove('sp-open');
  document.body.style.top = '';
  if (wasOpen) window.scrollTo({ top: S.spLockY || 0, behavior: 'auto' });
  S.spSym = '';
  try { sessionStorage.removeItem('srSp'); } catch (e) { /* ignore */ }
  destroySpChart();
}
/* Next / previous stock inside the same sector. */
function setSpNav(sector, sym) {
  const sec = (S.sectors || []).find(x => x.sector === sector);
  const i = sec ? sec.stocks.findIndex(s => s.symbol === sym) : -1;
  S.spNav = sec && i >= 0 ? { sector: sec.sector, list: sec.stocks, idx: i } : null;
}
function setSpNavBySymbol(sym) {
  S.spNav = null;
  for (const sec of S.sectors || []) {
    const i = (sec.stocks || []).findIndex(s => s.symbol === sym);
    if (i >= 0) { S.spNav = { sector: sec.sector, list: sec.stocks, idx: i }; return; }
  }
}
function renderSpNav() {
  const p = $('spPrev'), n = $('spNext'), pos = $('spPos');
  if (!p || !n || !pos) return;
  if (!S.spNav) { p.hidden = true; n.hidden = true; pos.textContent = ''; return; }
  p.hidden = false; n.hidden = false;
  pos.textContent = (S.spNav.idx + 1) + '/' + S.spNav.list.length + ' · ' + S.spNav.sector;
  p.disabled = S.spNav.idx <= 0;
  n.disabled = S.spNav.idx >= S.spNav.list.length - 1;
}
function stepStock(d) {
  if (!S.spNav) return;
  const i = S.spNav.idx + d;
  const s = S.spNav.list[i];
  if (!s) return;
  const sector = S.spNav.sector;
  openStockDetail(s.symbol, s.nse ? 'NSE' : 'BSE', { type: 'sector', key: sector });
  const body = $('spBody'); if (body) body.scrollTop = 0;
}
async function openStockDetail(sym, ex, from) {
  const p = $('stockPanel'); if (!p) return;
  S.spFrom = from || null;
  if (from && from.type === 'sector') setSpNav(from.key, sym);
  else if (from && from.type === 'index') S.spNav = null;
  else setSpNavBySymbol(sym);
  renderSpNav();
  const bk = $('spBack');
  if (bk) bk.hidden = !S.spFrom;
  S.spSym = sym; S.spEx = ex === 'BSE' ? 'BSE' : 'NSE';
  // Remember the open stock so a refresh / update reload never closes it.
  try { sessionStorage.setItem('srSp', JSON.stringify({ sym, ex: S.spEx })); } catch (e) { /* ignore */ }
  if (!document.body.classList.contains('sp-open')) {
    S.spLockY = window.scrollY;
    document.body.style.top = '-' + S.spLockY + 'px';
    document.body.classList.add('sp-open');
  }
  p.hidden = false;
  $('spSym').textContent = sym;
  $('spName').textContent = 'Loading…';
  $('spPrice').textContent = '—';
  $('spChg').textContent = '';
  $('spSector').textContent = '—';
  $('spEx').textContent = S.spEx;
  $('spSrc').textContent = '';
  $('spChartMeta').textContent = '';
  $('spLoad').hidden = false;
  $('spCols').hidden = true;
  ['spWhy', 'spPlan', 'spQuarter', 'spAnnual', 'spBalance', 'spDividend', 'spKey', 'spInsight'].forEach(id => { const el = $(id); if (el) el.innerHTML = ''; });
  $('spNewsEn').innerHTML = ''; $('spNewsHi').innerHTML = '';
  $('spNewsEnMeta').textContent = ''; $('spNewsHiMeta').textContent = '';
  destroySpChart();
  try {
    const [f, a] = await Promise.all([
      api('/api/fundamentals/' + encodeURIComponent(sym) + '?ex=' + S.spEx),
      api('/api/analysis/' + encodeURIComponent(sym) + '?ex=' + S.spEx + '&tf=' + encodeURIComponent(S.spTf)).catch(() => null)
    ]);
    if (S.spSym !== sym) return;
    renderStockDetail(f, a);
  } catch (e) {
    $('spLoad').hidden = false;
    $('spLoad').textContent = 'No data found: ' + e.message;
  }
}
function spTable(headers, rows, opts = {}) {
  if (!headers || !headers.length) return '<div class="mut">No data found.</div>';
  const h = headers.map(x => `<th>${esc(x)}</th>`).join('');
  const body = rows.map(r => {
    const cells = r.values.map(v => {
      const n = Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, ''));
      const cls = opts.color ? (n < 0 ? 'down' : n > 0 ? 'up' : '') : '';
      return `<td class="${cls}">${esc(v == null || v === '' ? '—' : v)}</td>`;
    }).join('');
    return `<tr><td class="lb">${esc(r.label)}</td>${cells}</tr>`;
  }).join('');
  return `<div class="sp-tw"><table class="sp-t"><thead><tr><th></th>${h}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function spNewsList(list, lang) {
  if (!list || !list.length) return `<div class="mut">${lang === 'hi' ? 'हिंदी में खबर नहीं मिली।' : 'No news found right now.'}</div>`;
  return list.map(n => `<a class="sp-n" href="${esc(n.link || '#')}" target="_blank" rel="noopener">
    <div class="sp-nt">${esc(n.title)}</div>
    <div class="sp-nm">${esc(n.source || 'Google News')}${n.pubDate ? ' · ' + esc(tm(n.pubDate)) : ''}</div></a>`).join('');
}
function renderStockDetail(f, a) {
  if (!f) return;
  $('spLoad').hidden = true;
  $('spCols').hidden = false;
  $('spName').textContent = f.name || f.symbol;
  $('spSector').textContent = f.sector || '—';
  $('spEx').textContent = f.exchange || S.spEx;
  $('spPrice').textContent = f.price == null ? '—' : '₹' + fmt(f.price);
  const chg = f.changePercent;
  $('spChg').textContent = chg == null ? '' : (sg(chg) + '% · ' + (f.change > 0 ? '+' : '') + '₹' + fmt(f.change));
  $('spChg').className = 'sp-chg ' + (chg == null ? '' : cl(chg));
  $('spSrc').textContent = f.screener ? 'Screener.in · Yahoo Finance · Google News' : 'Yahoo Finance · Google News (Screener page not found)';

  // WHY up/down - English first, then Hindi
  const w = f.why || {};
  $('spWhy').innerHTML = `<div class="sp-h">TODAY'S MOVE · WHY UP / DOWN</div>
    <div class="sp-why-en"><span class="sp-lang">EN</span><p>${esc(w.en || '—')}</p></div>
    <div class="sp-why-hi"><span class="sp-lang hi">HI</span><p>${esc(w.hi || '—')}</p></div>`;
  renderSpPlan(a);

  // Chart
  renderSpChart(a);

  // Quarterly
  const q = f.quarters;
  if (q && q.headers.length) {
    const t = q.trend || {};
    const badge = `<span class="sp-badge ${t.status === 'PROFIT' ? 'up' : 'down'}">${esc(t.status || '—')}</span>
      <span class="sp-sub">QoQ ${t.qoq == null ? '—' : sg(t.qoq) + '%'} · YoY ${t.yoy == null ? '—' : sg(t.yoy) + '%'} · Sales YoY ${t.salesYoY == null ? '—' : sg(t.salesYoY) + '%'}</span>`;
    const n = Math.min(9, q.headers.length);
    $('spQuarter').innerHTML = `<div class="sp-h">QUARTERLY RESULTS <span class="sp-sub">last ${n} quarters · ₹ Cr</span></div>${badge}
      ${spTable(q.headers.slice(-n), [
        { label: 'Sales', values: q.rows.sales.slice(-n) },
        { label: 'Net Profit', values: q.rows.netProfit.slice(-n) },
        { label: 'OPM %', values: q.rows.opm.slice(-n) },
        { label: 'EPS ₹', values: q.rows.eps.slice(-n) }
      ], { color: true })}`;
  }

  // Annual P&L (5 saal)
  const an = f.annual;
  if (an && an.headers.length) {
    const n = Math.min(6, an.headers.length);
    $('spAnnual').innerHTML = `<div class="sp-h">PROFIT &amp; LOSS · 5 YEARS <span class="sp-sub">₹ Cr</span></div>
      ${spTable(an.headers.slice(-n), [
        { label: 'Sales', values: an.rows.sales.slice(-n) },
        { label: 'Net Profit', values: an.rows.netProfit.slice(-n) },
        { label: 'OPM %', values: an.rows.opm.slice(-n) },
        { label: 'EPS ₹', values: an.rows.eps.slice(-n) }
      ], { color: true })}`;
  }

  // Balance sheet (5 saal)
  const bs = f.balance;
  if (bs && bs.headers.length) {
    const n = Math.min(6, bs.headers.length);
    $('spBalance').innerHTML = `<div class="sp-h">BALANCE SHEET · 5 YEARS <span class="sp-sub">₹ Cr</span></div>
      ${spTable(bs.headers.slice(-n), [
        { label: 'Equity Capital', values: bs.rows.equity.slice(-n) },
        { label: 'Reserves', values: bs.rows.reserves.slice(-n) },
        { label: 'Borrowings', values: bs.rows.borrowings.slice(-n) },
        { label: 'Total Liabilities', values: bs.rows.totalLiabilities.slice(-n) },
        { label: 'Total Assets', values: bs.rows.totalAssets.slice(-n) }
      ])}`;
  }

  // Dividend
  const ds = f.dividendSummary || {};
  const years = (ds.years || []).slice(-6).reverse();
  $('spDividend').innerHTML = `<div class="sp-h">DIVIDEND · YEAR BY YEAR</div>
    <div class="sp-div-top"><b>${ds.latestTotal == null ? '—' : '₹' + ds.latestTotal}</b>
      <span>per share (${esc(ds.latestYear || '—')})</span>
      <em>${ds.yieldPct == null ? 'yield —' : 'yield ' + ds.yieldPct + '%'}</em></div>
    <div class="sp-div-years">${years.map(y => `<span><i>${esc(y)}</i><b>₹${ds.byYear[y]}</b></span>`).join('') || '<span class="mut">No dividend record found</span>'}</div>
    <div class="sp-sub">Recent payments</div>
    <div class="sp-div-list">${(f.dividends || []).slice(-6).reverse().map(d => `<span>${esc(d.date)} · ₹${d.amount}</span>`).join('') || '—'}</div>`;

  // Key ratios
  const keys = Object.entries(f.key || {}).slice(0, 10);
  $('spKey').innerHTML = `<div class="sp-h">KEY RATIOS</div>
    <div class="sp-kv">${keys.map(([k, v]) => `<div><i>${esc(k)}</i><b>${esc(v)}</b></div>`).join('') || '<div class="mut">—</div>'}</div>`;

  // Pros / cons
  const pros = f.pros || [], cons = f.cons || [];
  $('spInsight').innerHTML = (pros.length || cons.length) ? `<div class="sp-h">SCREENER INSIGHTS</div>
    ${pros.map(x => `<div class="sp-pro">✔ ${esc(x)}</div>`).join('')}
    ${cons.map(x => `<div class="sp-con">✖ ${esc(x)}</div>`).join('')}` : '';

  // News - English first, then Hindi
  const en = (f.news && f.news.en) || [], hi = (f.news && f.news.hi) || [];
  $('spNewsEnMeta').textContent = en.length + ' headlines';
  $('spNewsHiMeta').textContent = hi.length + ' headlines';
  $('spNewsEn').innerHTML = spNewsList(en, 'en');
  $('spNewsHi').innerHTML = spNewsList(hi, 'hi');
  // If the company feed has little news, fill from the stock's own news endpoint.
  if (en.length < 5) {
    const want = S.spSym;
    if (!en.length) $('spNewsEnMeta').textContent = 'loading company news…';
    api('/api/news/' + encodeURIComponent(want)).then(d => {
      if (S.spSym !== want) return;
      const seen = new Set(en.map(x => String(x.title || '').toLowerCase()));
      const extra = (d.news || []).filter(x => x.title && !seen.has(String(x.title).toLowerCase())).slice(0, 18);
      const all = en.concat(extra);
      $('spNewsEnMeta').textContent = all.length + ' headlines' + (extra.length ? ' · company feed' : '');
      $('spNewsEn').innerHTML = spNewsList(all, 'en');
    }).catch(() => {
      if (S.spSym === want && !en.length) $('spNewsEnMeta').textContent = 'news unavailable right now';
    });
  }
}
function renderSpChart(a) {
  const box = $('spChart');
  if (!box) return;
  destroySpChart();
  box.innerHTML = '';
  ['spSubRsi', 'spSubMacd'].forEach(id => { const el = $(id); if (el) el.innerHTML = ''; });
  const candles = cleanCandles(a && a.chart ? a.chart.candles : null);
  if (!candles.length || typeof LightweightCharts === 'undefined') {
    box.innerHTML = '<div class="mut">Chart data not available.</div>';
    return;
  }
  try {
    const LC = LightweightCharts;
    const base = chartBase(S.spTf);
    const d = (a && a.chart) || {};
    const chart = LC.createChart(box, { ...base, autoSize: true });
    const series = chart.addCandlestickSeries({
      upColor: '#1e7a40', downColor: '#b03030', borderVisible: false,
      wickUpColor: '#1e7a40', wickDownColor: '#b03030'
    });
    series.setData(candles);
    S.spChart = chart;
    S.spSeries = {};
    S.spSubCharts = [];
    S.spMarkerSeries = series;
    S.spMarkers = (a.vishwajeet && a.vishwajeet.markers) || [];

    const main = (key, color, data, lineStyle) => {
      try {
        const s = chart.addLineSeries({ color, lineWidth: 1, lineStyle: lineStyle || 0 });
        const pts = cleanPoints(data);
        if (pts.length) s.setData(pts);
        S.spSeries[key] = s;
      } catch (e) { /* series not supported */ }
    };
    main('ema20', '#4A9EFF', d.ema20);
    main('ema50', '#0000cc', d.ema50);
    main('ema200', '#D24DFF', d.ema200);
    main('bbUpper', '#5E6673', d.bbUpper, 2);
    main('bbLower', '#5E6673', d.bbLower, 2);
    main('supertrend', '#F0B90B', d.supertrend, 2);
    main('vwap', '#4A9EFF', d.vwap, 2);

    const rsiEl = $('spSubRsi');
    if (rsiEl) {
      try {
        const c = LC.createChart(rsiEl, { ...base, autoSize: true, height: 80 });
        const rs = c.addLineSeries({ color: '#2c5aa0', lineWidth: 1 });
        const pts = cleanPoints(d.rsi);
        if (pts.length) rs.setData(pts);
        rs.createPriceLine({ price: 70, color: '#F6465D', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'OB' });
        rs.createPriceLine({ price: 30, color: '#0ECB81', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'OS' });
        S.spSeries.rsi = rs;
        S.spSubCharts.push(c);
        c.timeScale().fitContent();
      } catch (e) { /* ignore */ }
    }
    const macdEl = $('spSubMacd');
    if (macdEl) {
      try {
        const c = LC.createChart(macdEl, { ...base, autoSize: true, height: 80 });
        const hist = c.addHistogramSeries({ color: '#2c5aa0' });
        const hp = cleanPoints(d.macdHist, true);
        if (hp.length) hist.setData(hp);
        const ml = c.addLineSeries({ color: '#1f3c7a' });
        const mp = cleanPoints(d.macd);
        if (mp.length) ml.setData(mp);
        const sl = c.addLineSeries({ color: '#D24DFF' });
        const sp = cleanPoints(d.macdSignal);
        if (sp.length) sl.setData(sp);
        S.spSeries.macdHist = hist; S.spSeries.macd = ml; S.spSeries.macdSignal = sl;
        S.spSubCharts.push(c);
        c.timeScale().fitContent();
      } catch (e) { /* ignore */ }
    }

    chart.timeScale().fitContent();
    if (typeof ResizeObserver !== 'undefined') {
      S.spRO = new ResizeObserver(() => { try { chart.applyOptions({ width: box.clientWidth, height: box.clientHeight }); } catch (e) { /* ignore */ } });
      S.spRO.observe(box);
    }
    applySpIndVisibility();
    const meta = $('spChartMeta');
    if (meta) meta.textContent = candles.length + ' bars · ' + tfLabel((a && a.timeframe) || S.spTf);
    const tfLbl = $('spChartTf');
    if (tfLbl) tfLbl.textContent = tfLabel((a && a.timeframe) || S.spTf);
  } catch (e) {
    console.warn('preview chart failed:', e && e.message);
    destroySpChart();
    box.innerHTML = '<div class="mut">Chart data not available.</div>';
  }
}

/* Detail chart timeframes — same system as the main chart, operated in place. */
function renderSpTfBar() {
  const m = $('spTfBar'); if (!m) return;
  m.innerHTML = TF_GROUPS.map(([name, list]) =>
    `<div class="sp-tfg"><span>${name}</span><div>${list.map(tf =>
      `<button type="button" data-tf="${tf}" class="${tf === S.spTf ? 'on' : ''}">${tfLabel(tf)}</button>`).join('')}</div></div>`
  ).join('');
}
async function reloadSpAnalysis() {
  const sym = S.spSym;
  if (!sym) return;
  const meta = $('spChartMeta');
  if (meta) meta.textContent = 'loading…';
  try {
    const a = await api('/api/analysis/' + encodeURIComponent(sym) + '?ex=' + S.spEx + '&tf=' + encodeURIComponent(S.spTf));
    if (S.spSym !== sym) return;
    renderSpChart(a);
  } catch (e) {
    if (meta) meta.textContent = 'chart unavailable: ' + e.message;
  }
}
function setSpTf(tf) {
  if (!TF_META[tf] || tf === S.spTf) return;
  S.spTf = tf;
  document.querySelectorAll('#spTfBar button').forEach(b => b.classList.toggle('on', b.dataset.tf === tf));
  const lbl = $('spChartTf'); if (lbl) lbl.textContent = tfLabel(tf);
  reloadSpAnalysis();
}

/* Copy / Download / Share for the stock detail. */
function spShareText() {
  const g = id => (($(id) || {}).textContent || '').trim();
  const sym = S.spSym || g('spSym') || '';
  const head = sym + (g('spName') && g('spName') !== sym ? ' (' + g('spName') + ')' : '');
  return [
    head,
    [g('spPrice'), g('spChg')].filter(Boolean).join(' '),
    g('spSector') && g('spSector') !== '—' ? 'Sector: ' + g('spSector') : '',
    '',
    'Stock Radar → ' + location.origin + '/'
  ].filter(x => x !== '').join('\n');
}
async function spCopyText(t) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(t); return true; }
  } catch (e) { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = t; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}
function spToast(msg) {
  let el = $('spToast');
  if (!el) { el = document.createElement('div'); el.id = 'spToast'; el.className = 'sp-toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(spToast._t);
  spToast._t = setTimeout(() => el.classList.remove('on'), 2300);
}
async function spCopy() {
  const ok = await spCopyText(spShareText());
  spToast(ok ? 'Copied ✓' : 'Copy failed');
}
function openLink(href) {
  const a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
}
let spReportUrl = '';
function spChartImage() {
  try {
    if (S.spChart && typeof S.spChart.takeScreenshot === 'function') return S.spChart.takeScreenshot().toDataURL('image/png');
  } catch (e) { /* no chart image */ }
  return '';
}
function spReport() {
  const g = id => (($(id) || {}).innerHTML || '').trim();
  const t = id => (($(id) || {}).textContent || '').trim();
  return {
    sym: S.spSym || t('spSym') || 'Stock',
    name: t('spName'), price: t('spPrice'), chg: t('spChg'), sector: t('spSector'), ex: t('spEx'),
    tf: t('spChartTf'), chartMeta: t('spChartMeta'),
    why: g('spWhy'), plan: g('spPlan'), quarter: g('spQuarter'), annual: g('spAnnual'),
    balance: g('spBalance'), dividend: g('spDividend'), key: g('spKey'),
    insight: g('spInsight'), news: g('spNewsEn'),
    url: location.origin + '/'
  };
}
const SP_REPORT_CSS = `body{font:12px/1.5 system-ui,Segoe UI,sans-serif;color:#111;background:#fff;margin:18px}
h1{font-size:20px;margin:0 0 4px}small{font-weight:400;color:#555}h2{font-size:13px;margin:18px 0 6px;border-bottom:1px solid #ddd;padding-bottom:3px}
.sp-h{font-weight:800;text-transform:uppercase;font-size:11px;margin:8px 0 4px}.sp-sub{font-weight:400;color:#666;text-transform:none}
.up{color:#0a7d4b}.down{color:#b3261e}table{border-collapse:collapse;width:100%;margin:4px 0}td,th{border:1px solid #ccc;padding:4px 6px;font-size:10.5px;text-align:right}td.lb,th:first-child{text-align:left}
.sp-why-en,.sp-why-hi{margin:4px 0}.sp-lang{font-size:9px;font-weight:800;color:#666;border:1px solid #ccc;border-radius:4px;padding:0 4px}
.sp-div-list span{display:inline-block;margin-right:10px}.sp-pro{color:#0a7d4b}.sp-con{color:#b3261e}
.sp-badge{font-weight:800;padding:1px 6px;border-radius:4px;border:1px solid #999}img{max-width:100%;border:1px solid #ddd;margin:6px 0}
a{color:#0645ad}.sp-n{display:block;border-bottom:1px solid #eee;padding:4px 0;text-decoration:none;color:#111}.sp-nt{font-weight:600}.sp-nm{color:#666;font-size:10px}`;
function spReportParts() {
  const r = spReport();
  const img = spChartImage();
  const h2 = t => `<h2 style="font-size:13px;margin:18px 0 6px;border-bottom:1px solid #ddd;padding-bottom:3px">${t}</h2>`;
  const secs = [
    ['Today’s move · why up / down', r.why],
    ['Next-day trade plan', r.plan],
    ['Quarterly results', r.quarter],
    ['Annual results', r.annual],
    ['Balance sheet', r.balance],
    ['Dividends', r.dividend],
    ['Key ratios', r.key],
    ['Screener insights', r.insight],
    ['News', r.news]
  ].filter(([, h]) => h);
  const head = `<h1 style="margin:0 0 4px;font-size:20px">${r.sym} <small style="font-weight:400;color:#555">${r.name}</small></h1>
    <div>${r.price} ${r.chg} · ${r.sector} · ${r.ex}</div>
    ${img ? `<img src="${img}" style="max-width:100%;border:1px solid #ddd;margin:6px 0" width="640" alt="chart">` : ''}
    <div style="color:#666;font-size:11px">Chart: ${r.tf} · ${r.chartMeta}</div>`;
  const doc = head + secs.map(([t, h]) => h2(t) + h).join('') +
    `<p style="margin-top:18px;color:#666">Generated by Stock Radar · ${r.url}</p>`;
  const rows = `<tr><td colspan="2">${head}</td></tr>` +
    secs.map(([t, h]) => `<tr><td colspan="2" style="background:#f2f2f2;font-weight:bold">${t}</td></tr><tr><td colspan="2">${h}</td></tr>`).join('') +
    `<tr><td colspan="2">Generated by Stock Radar · ${r.url}</td></tr>`;
  return { r, doc, rows };
}
function spExcelHtml(rows) {
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8">
    <!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>Stock Radar</x:Name><x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]-->
    <style>td{vertical-align:top}</style></head><body><table>${rows}</table></body></html>`;
}
function spReportReady() {
  const ld = $('spLoad');
  const nm = ($('spName') || {}).textContent || '';
  if (!S.spSym || (ld && !ld.hidden) || nm === 'Loading…') {
    spToast('Data is still loading — wait a moment, then press Download again');
    return false;
  }
  return true;
}
function spOpenReport() {
  // If data is still loading, do not open an empty report.
  if (!spReportReady()) return;
  const { r, doc, rows } = spReportParts();
  $('spReportBody').innerHTML = doc;
  $('spReportTitle').textContent = r.sym + ' · Report';
  if (spReportUrl) URL.revokeObjectURL(spReportUrl);
  spReportUrl = URL.createObjectURL(new Blob(['\ufeff' + spExcelHtml(rows)], { type: 'application/vnd.ms-excel;charset=utf-8' }));
  const a = $('spReportXls');
  a.href = spReportUrl;
  a.download = r.sym + '-stock-radar.xls';
  $('spReport').hidden = false;
}
/* Excel: send the report HTML to the server, the file is downloaded over HTTP
   (no blob/anchor tricks needed). The blob link stays as fallback. */
async function spDownloadExcel() {
  if (!spReportReady()) return;
  spOpenReport();
  // The Report tab already has the client-side Excel link ready - no login needed.
  const blobLink = $('spReportXls');
  if (blobLink && /^blob:/.test(blobLink.href || '')) {
    blobLink.click();
    spToast('Excel download started ✓');
    return;
  }
  const { r, rows } = spReportParts();
  try {
    const res = await fetch(API_BASE + '/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html: spExcelHtml(rows), name: r.sym + '-stock-radar.xls' })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.id) throw new Error(j.error || ('HTTP ' + res.status));
    const url = API_BASE + '/api/report/' + j.id + '.xls';
    const a = $('spReportXls');
    if (a) a.href = url;
    const ifr = document.createElement('iframe');
    ifr.style.display = 'none';
    ifr.src = url;
    document.body.appendChild(ifr);
    setTimeout(() => { try { ifr.remove(); } catch (e) { /* gone */ } }, 60000);
    spToast('Excel download started ✓');
  } catch (e) {
    spToast('Excel: ' + e.message + ' — try the link from the report tab');
  }
}
function spCloseReport() {
  $('spReport').hidden = true;
  const u = spReportUrl;
  spReportUrl = '';
  if (u) setTimeout(() => URL.revokeObjectURL(u), 60 * 1000);
}
/* Synchronous copy (runs inside the click, focus does not move to a new tab). */
function copySync(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}
function shareTarget(app) {
  const text = spShareText();
  const t = encodeURIComponent(text);
  const u = encodeURIComponent(location.origin + '/');
  switch (app) {
    // href = the app's own link (installed app opens directly), web = fallback
    case 'whatsapp': return { href: 'whatsapp://send?text=' + t, web: 'https://wa.me/?text=' + t, app: 'WhatsApp', copy: true };
    case 'sms': return { href: 'sms:?&body=' + t, app: 'SMS', copy: true };
    case 'x': return { href: 'twitter://post?message=' + t, web: 'https://twitter.com/intent/tweet?text=' + t, app: 'X', copy: true };
    case 'telegram': return { href: 'tg://msg?text=' + t, web: 'https://t.me/share/url?url=' + u + '&text=' + t, app: 'Telegram', copy: true };
    case 'email': return { href: 'mailto:?subject=' + encodeURIComponent('Stock Radar · ' + (S.spSym || 'Stock')) + '&body=' + t, app: 'Email' };
    case 'messenger': return { href: 'fb-messenger://share/?link=' + u, web: 'https://www.messenger.com/', app: 'Messenger', copy: true };
    case 'instagram': return { href: 'instagram://app', web: 'https://www.instagram.com/', app: 'Instagram', copy: true };
    case 'snapchat': return { href: 'snapchat://', web: 'https://web.snapchat.com/', app: 'Snapchat', copy: true };
    case 'arattai': return { href: 'arattai://', web: 'https://www.arattai.in/', app: 'Arattai', copy: true };
    default: return null;
  }
}
let appWatchTimer = null;
function watchAppOpen(app, web) {
  const note = $('spShareNote');
  if (note) note.innerHTML = '';
  let left = false;
  const mark = () => { left = true; };
  const onVis = () => { if (document.hidden) mark(); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('blur', mark);
  clearTimeout(appWatchTimer);
  appWatchTimer = setTimeout(() => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('blur', mark);
    if (left || document.hidden) return; // the app has opened
    const msg = app + ' app is not installed on this device.';
    if (note) note.innerHTML = msg +
      (web ? ` <a href="${web}" target="_blank" rel="noopener">Open web version</a>` : '') +
      ` <button type="button" data-note-copy="1">Copy text</button>`;
    else spToast(msg);
  }, 1600);
}
function fillShareLinks() {
  document.querySelectorAll('#spShareSheet a[data-share]').forEach(a => {
    const t = shareTarget(a.dataset.share);
    if (!t) return;
    a.href = t.href;
    a.dataset.copy = t.copy ? '1' : '';
    a.dataset.label = t.app || '';
    a.dataset.web = t.web || '';
  });
}
function shareTo(app) {
  const sheet = $('spShareSheet');
  const done = () => { if (sheet) sheet.hidden = true; };
  if (app === 'native') {
    if (navigator.share) {
      navigator.share({ title: 'Stock Radar · ' + (S.spSym || 'Stock'), text: spShareText(), url: location.origin + '/' }).catch(() => {});
    }
    done();
  }
}

/* IPO */
async function loadIpo() {
  try {
    const d = await api('/api/ipo'); S.loadedIpo = true;
    $('ipoMeta').textContent = (d.news || []).length;
    $('ipoFeed').innerHTML = (d.news || []).map(n => `<a class="nrow ${esc(n.tag)}" href="${esc(n.link)}" target="_blank" rel="noopener">
      <div class="nt"><span class="tag ${esc(n.tag)}">${esc(n.tag)}</span> ${esc(n.title)}</div>
      <div class="nm">${esc(n.source || '')} · ${esc(tm(n.pubDate))}</div></a>`).join('') || '<div class="mut">—</div>';
  } catch (e) { $('ipoMeta').textContent = '—'; }
}

async function loadSuggest() {
  try { S.stocks = (await api('/api/stocks')).stocks || []; $('suggest').innerHTML = S.stocks.map(s => `<option value="${esc(s.symbol)}">${esc(s.name)}</option>`).join(''); }
  catch (e) { /* offline */ }
}

/* ------------------------------------------------------------------ */
/* VIEW SWITCHER — left rail: News / Alerts / Market / Sectors / Chart  */
/* ------------------------------------------------------------------ */
const VIEW_SECTIONS = {
  home: ['pulse', 'news', 'firbar', 'detail', 'rates', 'board', 'newsPicks'],
  fir: ['firbar', 'detail'],
  board: ['pulse', 'rates', 'board', 'newsPicks'],
  sectors: ['sectors'],
  setup: ['setup'],
  trade: ['trade'],
  chart: ['terminal'],
  exchange: ['exchange'],
  optchain: ['optchain'],
  ipo: ['ipo'],
  apps: ['downloads']
};
const VIEW_ALIAS = { news: 'home', alerts: 'fir', market: 'board', apps: 'apps', terminal: 'chart', chart: 'chart' };
const ALL_SECTIONS = ['pulse', 'news', 'firbar', 'detail', 'rates', 'board', 'newsPicks', 'terminal', 'trade', 'exchange', 'sectors', 'setup', 'optchain', 'ipo', 'downloads'];
const VIEW_SCROLL = {};
function setView(view) {
  view = VIEW_ALIAS[view] || view;
  if (!VIEW_SECTIONS[view]) view = 'home';
  const prev = document.body.dataset.view || '';
  if (prev && prev !== view) VIEW_SCROLL[prev] = window.scrollY;
  document.body.dataset.view = view;
  const show = VIEW_SECTIONS[view];
  ALL_SECTIONS.forEach(id => {
    const el = $(id);
    // Keep the news headline tape visible on every page.
    if (el) el.classList.toggle('view-off', id !== 'news' && !show.includes(id));
  });
  document.querySelectorAll('[data-view]').forEach(b => {
    if (b === document.body) return;
    const v = VIEW_ALIAS[b.dataset.view] || b.dataset.view;
    b.classList.toggle('on', v === view);
  });
  if (view === 'chart') {
    setTimeout(() => {
      try { if (S.analysis) renderChart(); } catch (e) { /* ignore */ }
      startStream();
    }, 80);
  } else {
    // leaving the chart stops the live feed - so the server does not poll for hours
    stopStream();
  }
  if (view === 'home' || view === 'fir') { loadFIR(); renderFIR(); }
  if (view === 'sectors' && !S.sectors.length) loadSectors();
  if (view === 'setup') {
    if (!setupState.rows.length) loadSetup();
    else if (setupState.progress && setupState.progress.running) { clearTimeout(setupState.poll); loadSetup(); }
  }
  if (view === 'optchain') loadOptChain();
  // Back to the same scroll position (a new view starts at its own top).
  if (prev !== view) {
    const y = VIEW_SCROLL[view] || 0;
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
  }
}

/* Chart header search: click the symbol (OIL ▾) -> search drops down below it */
let coTimer = null, coItems = [];
function chartSymOpen(on) {
  const pop = $('chSymPop'); if (!pop) return;
  const want = on == null ? pop.hidden : !!on;
  pop.hidden = !want;
  if (want) {
    const inp = $('chSymInput');
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 30); }
    // Even an empty box shows something: popular crypto.
    setTimeout(() => { if (inp && !inp.value.trim()) chartSymSearch(''); }, 120);
  }
}
async function chartSymSearch(q) {
  const list = $('chSymList'); if (!list) return;
  q = String(q || '').trim();
  try {
    // India (NSE/BSE) + markets of the whole world + crypto together.
    // Khaali query = popular crypto list (top coins).
    const [local, world] = await Promise.all([
      q ? api('/api/search?q=' + encodeURIComponent(q)).catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
      api('/api/world/search' + (q ? '?q=' + encodeURIComponent(q) : '')).catch(() => ({ results: [] }))
    ]);
    const inp = $('chSymInput');
    if (!inp || inp.value.trim() !== q) return;
    const localItems = (local.results || local.stocks || []).map(x => ({ ...x, w: 0 }));
    const seen = new Set(localItems.map(x => String(x.symbol).toUpperCase()));
    const worldItems = (world.results || [])
      .filter(x => x.india ? !seen.has(String(x.symbol).toUpperCase()) : true)
      .slice(0, 16).map(x => ({ ...x, w: 1 }));
    // Country query (e.g. "India", "Japan") -> big stocks of that country first.
    coItems = world.country ? worldItems.concat(localItems) : localItems.concat(worldItems);
    if (!coItems.length) { list.hidden = true; list.innerHTML = ''; return; }
    list.innerHTML = coItems.slice(0, 20).map((x, i) => {
      const world = x.w && !x.india;
      const tag = world
        ? `${esc(x.flag || '🌐')} ${esc(x.country || 'World')} · ${esc(x.exchLabel || x.exchange || '')}`
        : esc(x.exchange || x.ex || 'NSE');
      return `<button type="button" class="co-row" data-i="${i}">
        <b>${esc(x.symbol)}</b><span>${esc(x.name || '')}</span><em class="${world ? 'co-world' : ''}">${tag}</em></button>`;
    }).join('');
    list.hidden = false;
    list.querySelectorAll('.co-row').forEach(b => b.addEventListener('click', () => {
      const x = coItems[Number(b.dataset.i)];
      chartSymOpen(false);
      if (!x) return;
      if (x.w && !x.india) openWorldSymbol(x);
      else openSymbol(x.symbol, x.exchange || x.ex || 'NSE');
    }));
  } catch (e) { list.hidden = true; }
}
/* Open a world stock / crypto chart (uses the normal chart for India). */
function openWorldSymbol(w) {
  if (!w) return;
  if (w.india) return openSymbol(w.symbol, w.exchange || 'NSE');
  stopStream();
  S.world = w;
  S.ex = 'WORLD';
  S.sym = w.symbol;
  S.selectedNews = null; S.live = null; S.liveKey = null; S.tickCount = 0;
  S.userRange = null; S.userAt = 0; S.lastTickAt = 0;
  S.symNews = []; S.tvFund = null; S.tvFundSym = '';
  if (document.body.dataset.view !== 'chart') setView('chart');
  const sb = $('symbar');
  if (sb) sb.innerHTML = `<span class="sym">${esc(w.symbol)}</span><span class="ex-tag nse">${esc(w.exchLabel || 'WORLD')}</span><span class="co">${esc(w.flag || '')} ${esc(w.country || 'World')} · loading chart…</span>`;
  loadAnalysis(w.symbol, S.tf);
}
async function openChartFromSearch() {
  const inp = $('chSymInput');
  const v = (inp ? inp.value : '').trim().toUpperCase();
  if (!v) return;
  let items = coItems;
  if (!items.length) {
    try {
      const [local, world] = await Promise.all([
        api('/api/search?q=' + encodeURIComponent(v)).catch(() => ({ results: [] })),
        api('/api/world/search?q=' + encodeURIComponent(v)).catch(() => ({ results: [] }))
      ]);
      items = (local.results || []).map(x => ({ ...x, w: 0 })).concat((world.results || []).map(x => ({ ...x, w: 1 })));
    } catch (e) { items = []; }
  }
  chartSymOpen(false);
  const hit = items.find(x => String(x.symbol).toUpperCase() === v) || items[0];
  if (hit) {
    if (hit.w && !hit.india) openWorldSymbol(hit);
    else openSymbol(hit.symbol, hit.exchange || hit.ex || 'NSE');
  } else {
    openSymbol(v, S.ex || 'NSE');
  }
}

function wire() {
  // left rail + top nav + mobile tabbar -> one clean view at a time
  document.querySelectorAll('[data-view]').forEach(el => {
    if (el === document.body) return;   // a listener on body = re-render the view on every click
    el.addEventListener('click', e => {
      e.preventDefault();
      setView(el.dataset.view);
      const hash = el.getAttribute('href');
      if (hash && hash.startsWith('#')) { try { history.replaceState(null, '', hash); } catch (err) { /* ignore */ } }
    });
  });
  window.addEventListener('hashchange', () => {
    const v = (location.hash || '').replace('#', '');
    if (VIEW_SECTIONS[v] || VIEW_ALIAS[v]) setView(v);
  });
  // no separate search box in the chart header — the chat panel has the only one
  $('settingsBtn').addEventListener('click', () => { $('drawer').classList.add('open'); $('overlay').classList.add('on'); });
  $('closeDrawer').addEventListener('click', closeDrawer); $('overlay').addEventListener('click', closeDrawer);
  $('themeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.theme = b.dataset.theme; applySettings(); if (S.analysis) { renderChart(); if (S.selectedNews) renderStatsInto($('dtStats'), S.analysis); } });
  $('timeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.minutes = Number(b.dataset.min); applySettings(); restartTimer(); });
  $('hlSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.running = b.dataset.run === '1'; applySettings(); });
  // TradingView-style chart top bar: timeframe dropdown (opens downward on click)
  renderTfMenu();
  renderSpTfBar();
  const chTfBtn = $('chTfBtn'), chTfMenu = $('chTfMenu');
  if (chTfBtn && chTfMenu) {
    chTfBtn.addEventListener('click', e => {
      e.stopPropagation();
      chTfMenu.hidden = !chTfMenu.hidden;
      chTfBtn.classList.toggle('on', !chTfMenu.hidden);
    });
    chTfMenu.addEventListener('click', e => {
      const b = e.target.closest('button[data-tf]'); if (!b) return;
      chTfMenu.hidden = true; chTfBtn.classList.remove('on'); setTf(b.dataset.tf);
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('.ch-tfd')) { chTfMenu.hidden = true; chTfBtn.classList.remove('on'); }
    });
  }
  const fullBtn = $('chartFullBtn'); if (fullBtn) fullBtn.addEventListener('click', () => toggleChartFull());
  const chWlBtn = $('chWlAddBtn');
  if (chWlBtn) chWlBtn.addEventListener('click', () => {
    if (S.world) {
      wlAdd(S.world.symbol, (S.analysis && S.analysis.name) || S.world.country || '', 'WORLD', { c: S.world.country, f: S.world.flag, l: S.world.exchLabel });
    } else if (S.sym) {
      wlAdd(S.sym, (S.analysis && S.analysis.name) || '', S.ex || 'NSE');
    }
    chWlBtn.classList.add('on');
    setTimeout(() => chWlBtn.classList.remove('on'), 900);
  });
  const dockExit = $('dockExitBtn'); if (dockExit) dockExit.addEventListener('click', () => toggleChartFull(false));
  const dockChat = $('dockChatBtn'); if (dockChat) dockChat.addEventListener('click', () => {
    const t = $('terminal'); const on = !t.classList.contains('dock-chat');
    t.classList.toggle('dock-chat', on); dockChat.classList.toggle('on', on);
    if (on) { const b = document.querySelector('#tvRTabs button[data-r="chat"]'); if (b) b.click(); }
  });
  const dockInd = $('dockIndBtn'); if (dockInd) dockInd.addEventListener('click', () => {
    const pane = document.querySelector('.chart-pane'); if (!pane) return;
    const hid = pane.classList.toggle('ind-hidden'); dockInd.classList.toggle('on', !hid);
  });
  const dockStats = $('dockStatsBtn'); if (dockStats) dockStats.addEventListener('click', () => {
    toggleChartFull(false);
    const b = document.querySelector('#tvBottomTabs button[data-p="stats"]'); if (b) b.click();
    setTimeout(() => { const el = $('statPane'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 240);
  });
  const chIndBtn = $('chIndBtn'); if (chIndBtn) chIndBtn.addEventListener('click', () => {
    const pane = document.querySelector('.chart-pane'); if (!pane) return;
    const hid = pane.classList.toggle('ind-hidden'); chIndBtn.classList.toggle('on', !hid);
  });
  const chSymBtn = $('chSymBtn'); if (chSymBtn) chSymBtn.addEventListener('click', e => {
    e.stopPropagation();
    chartSymOpen();
  });
  const csi = $('chSymInput');
  if (csi) {
    csi.addEventListener('input', () => { coItems = []; clearTimeout(coTimer); coTimer = setTimeout(() => chartSymSearch(csi.value), 180); });
    csi.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); openChartFromSearch(); }
      if (e.key === 'Escape') { e.preventDefault(); chartSymOpen(false); }
    });
  }
  const ctryRow = $('chCtryRow');
  if (ctryRow) ctryRow.addEventListener('click', e => {
    const b = e.target.closest('button[data-ctry]');
    if (!b) return;
    const v = b.dataset.ctry;
    if (csi) { csi.value = v; csi.focus(); }
    coItems = [];
    chartSymSearch(v);
  });
  document.addEventListener('click', e => {
    const w = $('chSymWrap');
    if (w && !w.contains(e.target)) chartSymOpen(false);
  });
  /* do not let href="#" links (downloads, news without a link) jump the page to the top */
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href="#"]');
    if (a) e.preventDefault();
  });
  const cEl = $('candles'); if (cEl) cEl.addEventListener('dblclick', () => toggleChartFull());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const pop = $('chSymPop');
      if (pop && !pop.hidden) { chartSymOpen(false); return; }
      const nwP = $('newsPanel');
      if (nwP && !nwP.hidden) { closeNews(); return; }
      const idxP = $('idxPanel');
      if (idxP && !idxP.hidden) { closeIndex(); return; }
      const sp = $('stockPanel');
      if (sp && !sp.hidden) { closeStockDetail(); return; }
      const t = $('terminal'); if (t && t.classList.contains('chart-full')) toggleChartFull(false);
      const m = $('chTfMenu'); if (m) m.hidden = true;
    }
    if (e.key === 'F' && e.shiftKey && (e.ctrlKey || e.metaKey)) { e.preventDefault(); toggleChartFull(); }
  });
  const spCloseBtn = $('spClose'); if (spCloseBtn) spCloseBtn.addEventListener('click', closeStockDetail);
  const spWrap = $('stockPanel');
  if (spWrap) spWrap.addEventListener('click', e => { if (e.target === spWrap) closeStockDetail(); });
  const mb = $('marketBoard');
  if (mb) mb.addEventListener('click', e => { const c = e.target.closest('[data-idx]'); if (c) openIndex(c.dataset.idx); });
  const pg = $('pulseGrid');
  if (pg) pg.addEventListener('click', e => { const c = e.target.closest('[data-pulse]'); if (c) openIndex(c.dataset.pulse); });
  const idxCloseBtn = $('idxClose'); if (idxCloseBtn) idxCloseBtn.addEventListener('click', closeIndex);
  const idxWrap = $('idxPanel');
  if (idxWrap) idxWrap.addEventListener('click', e => { if (e.target === idxWrap) closeIndex(); });
  const nwCloseBtn = $('nwClose'); if (nwCloseBtn) nwCloseBtn.addEventListener('click', closeNews);
  const nwBackBtn = $('nwBack'); if (nwBackBtn) nwBackBtn.addEventListener('click', closeNews);
  const nwWrap = $('newsPanel');
  if (nwWrap) nwWrap.addEventListener('click', e => { if (e.target === nwWrap) closeNews(); });
  /* News links open inside the app instead of a new website. */
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href]');
    if (!a || !a.closest('#firList, #newsFeed, #nseNews, #bseNews, #ipoFeed, #news, #wnFeed')) return;
    const href = a.href || '';
    if (!/^https?:/i.test(href)) return;
    e.preventDefault(); e.stopPropagation();
    const nt = a.querySelector('.nt');
    openNewsReader(href, (nt ? nt.textContent : a.textContent).trim().slice(0, 120), (a.querySelector('.nm') || {}).textContent || '');
  }, true);
  /* Auto-update: news signature check every 5 seconds (server refreshes real
     news feeds in the background; the full list reloads only when the signature
     changes). Index/stock prices' 1-second tick is handled by fastTimer
     and the live price engine above - no market fetch repeated here. */
  let lastNewsSig = '';
  setInterval(async () => {
    if (document.hidden) return;
    try {
      // Only the ~100 B signature - not the full 30 KB news every poll.
      const s = await api('/api/news-sig');
      if (lastNewsSig && s.sig !== lastNewsSig) loadNews();
      lastNewsSig = s.sig;
    } catch (e) { /* offline */ }
  }, 5000);
  const spBackBtn = $('spBack');
  if (spBackBtn) spBackBtn.addEventListener('click', () => {
    const f = S.spFrom;
    closeStockDetail();
    S.spFrom = null;
    if (f && f.type === 'index') openIndex(f.key);
  });
  const spChartBtn = $('spChartBtn');
  if (spChartBtn) spChartBtn.addEventListener('click', () => {
    // Stay in the detail panel: operate the chart right here, no page jump.
    const card = $('spChartCard');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const spPrevBtn = $('spPrev');
  if (spPrevBtn) spPrevBtn.addEventListener('click', () => stepStock(-1));
  const spNextBtn = $('spNext');
  if (spNextBtn) spNextBtn.addEventListener('click', () => stepStock(1));
  const spTfBarEl = $('spTfBar');
  if (spTfBarEl) spTfBarEl.addEventListener('click', e => {
    const b = e.target.closest('button[data-tf]');
    if (b) setSpTf(b.dataset.tf);
  });
  const stockTapeEl = $('stockTape');
  if (stockTapeEl) stockTapeEl.addEventListener('click', e => {
    const el = e.target.closest('.tk-s[data-s]');
    if (el) openStockDetail(el.dataset.s, el.dataset.ex || 'NSE');
  });
  const spShareEl = $('spShare');
  if (spShareEl) spShareEl.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'spCopy') spCopy();
    else if (b.id === 'spDownload') { const m = $('spDlMenu'); if (m) m.hidden = !m.hidden; }
    else if (b.id === 'spShareBtn') { fillShareLinks(); const sh = $('spShareSheet'); if (sh) sh.hidden = false; }
  });
  const spDlMenuEl = $('spDlMenu');
  if (spDlMenuEl) spDlMenuEl.addEventListener('click', e => {
    const b = e.target.closest('button[data-dl]');
    if (!b) return;
    spDlMenuEl.hidden = true;
    if (b.dataset.dl === 'excel') spDownloadExcel();
    else spOpenReport();
  });
  const spReportPrintEl = $('spReportPrint');
  if (spReportPrintEl) spReportPrintEl.addEventListener('click', () => window.print());
  const spReportCloseEl = $('spReportClose');
  if (spReportCloseEl) spReportCloseEl.addEventListener('click', spCloseReport);
  const spReportEl = $('spReport');
  if (spReportEl) spReportEl.addEventListener('click', e => { if (e.target === spReportEl) spCloseReport(); });
  document.addEventListener('click', e => {
    if (e.target.closest('#spDlWrap')) return;
    const m = $('spDlMenu'); if (m) m.hidden = true;
  }, true);
  const spShareNativeEl = $('spShareNative');
  if (spShareNativeEl) spShareNativeEl.hidden = !navigator.share;
  const spShareSheetEl = $('spShareSheet');
  if (spShareSheetEl) {
    spShareSheetEl.addEventListener('click', e => {
      if (e.target === spShareSheetEl || e.target.closest('#spShareClose')) { spShareSheetEl.hidden = true; return; }
      // It is a real link (<a href>), so the browser opens it itself - no popup blocker.
      const noteCopy = e.target.closest('[data-note-copy]');
      if (noteCopy) {
        e.preventDefault();
        const ok = copySync(spShareText());
        spToast(ok ? 'Copied ✓' : 'Copy failed');
        return;
      }
      const a = e.target.closest('a[data-share]');
      if (a) {
        if (a.dataset.copy) copySync(spShareText()); // for pasting inside the app
        if (a.dataset.label && a.dataset.label !== 'Email') watchAppOpen(a.dataset.label, a.dataset.web);
        else spShareSheetEl.hidden = true;
        return;
      }
      const b = e.target.closest('button[data-share]');
      if (b) shareTo(b.dataset.share);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !spShareSheetEl.hidden) spShareSheetEl.hidden = true;
      const rep = $('spReport');
      if (e.key === 'Escape' && rep && !rep.hidden) spCloseReport();
    });
  }
  const toggleInd = k => {
    if (S.indOn.has(k)) S.indOn.delete(k); else S.indOn.add(k);
    localStorage.setItem('sr-ind', JSON.stringify([...S.indOn]));
    syncIndButtons();
    applyIndVisibility();
    applySpIndVisibility();
  };
  $('indToggles').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.deskOpen) { openDeskTab(); return; }
    toggleInd(b.dataset.ind);
  });
  const deskChips = $('deskChips');
  if (deskChips) deskChips.addEventListener('click', e => {
    const b = e.target.closest('button[data-desk]'); if (!b) return;
    deskAnswer(b.dataset.desk, b.textContent.trim());
  });
  const spIndEl = $('spIndToggles');
  if (spIndEl) spIndEl.addEventListener('click', e => {
    const b = e.target.closest('button[data-ind]'); if (!b) return;
    toggleInd(b.dataset.ind);
  });
  const spTfBtnEl = $('spTfBtn');
  if (spTfBtnEl) spTfBtnEl.addEventListener('click', () => {
    const bar = $('spTfBar');
    if (!bar) return;
    bar.hidden = !bar.hidden;
    spTfBtnEl.textContent = bar.hidden ? '⏱ Timeframe ▾' : '⏱ Timeframe ▴';
  });
  syncIndButtons();
  $('newsFilters').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; document.querySelectorAll('#newsFilters button').forEach(x => x.classList.remove('on')); b.classList.add('on'); S.newsFilter = b.dataset.f; renderNewsFeed(); });
  $('secSearch').addEventListener('input', e => { S.search = e.target.value; renderSectors(); });
  const optExEl = $('optEx');
  if (optExEl) optExEl.addEventListener('click', e => {
    const b = e.target.closest('button[data-ex]'); if (!b) return;
    S.optEx = b.dataset.ex;
    S.optNse = null; S.optLive = null; clearTimeout(S.optLiveTimer);
    optExEl.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    const und = $('optUnd'); if (und) und.innerHTML = '';
    loadOptChain();
  });
  const optUndEl = $('optUnd'); if (optUndEl) optUndEl.addEventListener('change', loadOptExpiry);
  const optExpEl = $('optExp');
  if (optExpEl) optExpEl.addEventListener('change', async () => {
    if (S.optNse) { await loadOptLive(); S.optSig = ''; }
    renderOptTable();
  });
  const optXlsEl = $('optXls'); if (optXlsEl) optXlsEl.addEventListener('click', optExcel);
  const optPdfEl = $('optPdf'); if (optPdfEl) optPdfEl.addEventListener('click', optPrint);
  const optShareEl = $('optShare'); if (optShareEl) optShareEl.addEventListener('click', optShare);
  $('secTf').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.dataset.tf === S.secTf) return;
    S.secTf = b.dataset.tf;
    document.querySelectorAll('#secTf button').forEach(x => x.classList.toggle('on', x === b));
    renderSectors();
  });
  // prefetch analysis on hover -> the chart is instant when clicked
  document.addEventListener('mouseover', e => {
    const el = e.target.closest('.stk[data-sym], .np-card[data-sym]');
    if (el) prefetchAnalysis(el.dataset.sym, el.dataset.ex || 'NSE');
  });

  $('chatSend').addEventListener('click', sendChat);
  $('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
  const gs = $('globalSearch'); if (gs) gs.addEventListener('keydown', e => { if (e.key === 'Enter') { const v = e.target.value.trim().toUpperCase(); if (v) { e.target.value = ''; setView('chart'); openSymbol(v); } } });
  const ts = $('tabSettings'); if (ts) ts.addEventListener('click', () => { $('drawer').classList.add('open'); $('overlay').classList.add('on'); });
  document.querySelectorAll('#tabbar a').forEach(a => a.addEventListener('click', () => {
    document.querySelectorAll('#tabbar a').forEach(x => x.classList.remove('on'));
    a.classList.add('on');
  }));
}
function closeDrawer() { $('drawer').classList.remove('open'); $('overlay').classList.remove('on'); }

/* ------------------------------------------------------------------ */
/* INDEX MEMBERS - tap NIFTY 50 / BANK NIFTY / SENSEX / NIFTY IT         */
/* ------------------------------------------------------------------ */
function closeIndex() {
  const p = $('idxPanel');
  if (!p) return;
  p.hidden = true;
  if (($('stockPanel') || {}).hidden !== false) document.body.classList.remove('sp-open');
}
async function openIndex(key) {
  const p = $('idxPanel');
  if (!p) return;
  S.idxKey = key;
  p.hidden = false;
  if (!document.body.classList.contains('sp-open')) document.body.classList.add('sp-open');
  $('idxTitle').textContent = '…';
  $('idxMeta').textContent = '';
  $('idxList').innerHTML = '';
  $('idxLoad').hidden = false;
  try {
    const d = await api('/api/index/' + encodeURIComponent(key));
    $('idxTitle').textContent = d.name || key;
    const list = d.stocks || [];
    $('idxMeta').textContent = list.length + ' stocks · ' + (d.source || '') + ' · click a stock for its chart';
    const groups = {};
    list.forEach(s => {
      const g = s.industry || 'Stocks';
      (groups[g] = groups[g] || []).push(s);
    });
    $('idxList').innerHTML = Object.keys(groups).sort().map(g => `
      <div class="sp-h">${esc(g)} <span style="color:var(--mut);font-weight:600">${groups[g].length}</span></div>
      <div class="sgrid">${groups[g].map(s => `<button type="button" class="stk idx-stk" data-sym="${esc(s.symbol)}" data-ex="NSE">
        <div><div class="s">${esc(s.symbol)}</div><div class="n">${esc(s.name || '')}</div></div></button>`).join('')}</div>`).join('');
    $('idxList').querySelectorAll('.idx-stk').forEach(b => b.addEventListener('click', () => {
      closeIndex();
      openStockDetail(b.dataset.sym, b.dataset.ex, { type: 'index', key: S.idxKey });
    }));
  } catch (e) {
    $('idxList').innerHTML = '<div class="mut">' + esc(e.message) + '</div>';
  } finally {
    $('idxLoad').hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/* NEWS READER - read a full article inside the app                      */
/* ------------------------------------------------------------------ */
function closeNews() {
  const p = $('newsPanel');
  if (!p) return;
  p.hidden = true;
  const othersOpen = (($('stockPanel') || {}).hidden === false) || (($('idxPanel') || {}).hidden === false);
  if (!othersOpen) document.body.classList.remove('sp-open');
}
async function openNewsReader(link, title, source) {
  const p = $('newsPanel');
  if (!p || !link) return;
  p.hidden = false;
  if (!document.body.classList.contains('sp-open')) document.body.classList.add('sp-open');
  $('nwTitle').textContent = (title || 'NEWS').slice(0, 100);
  $('nwMeta').textContent = source || '';
  $('nwLoad').hidden = false;
  $('nwBody').innerHTML = '';
  $('nwSrc').textContent = '';
  const orig = $('nwOrig'); if (orig) orig.href = link;
  const isGoogle = /news\.google\.com/.test(link);
  try {
    const d = await api('/api/article?url=' + encodeURIComponent(link));
    if (d.title) $('nwTitle').textContent = d.title.slice(0, 100);
    const paras = d.paragraphs || [];
    $('nwBody').innerHTML = (d.image ? `<img class="nw-img" src="${esc(d.image)}" alt="" loading="lazy">` : '') + (paras.length
      ? paras.map(x => `<p>${esc(x)}</p>`).join('')
      : '<div class="mut">' + (isGoogle
          ? 'This is a Google News link - the article opens on the publisher\'s site. Press "Open original".'
          : 'Article text not found - press "Open original".') + '</div>');
  } catch (e) {
    $('nwBody').innerHTML = '<div class="mut">' + esc(isGoogle
      ? 'This is a Google News link - the article opens on the publisher\'s site. Press "Open original".'
      : e.message) + '</div>';
  } finally { $('nwLoad').hidden = true; }
}

function pickDefaultSymbol() {
  // Big, fully covered stocks first - chart, fundamentals, news all filled instantly.
  const top = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'ICICIBANK'];
  const have = new Set();
  (S.sectors || []).forEach(g => (g.stocks || []).forEach(s => { if (s && s.symbol) have.add(s.symbol); }));
  for (const t of top) if (have.has(t)) return t;
  if (!have.size) return 'RELIANCE';
  const skip = { BSE: 1, NSE: 1, SENSEX: 1, NIFTY: 1, NSEI: 1 };
  const count = {};
  (S.news || []).forEach(n => (n.symbols || []).forEach(s => { if (!skip[s]) count[s] = (count[s] || 0) + 1; }));
  const best = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
  if (best) return best;
  for (const t of top) return t;
  return 'RELIANCE';
}

function bootReady() {
  window.__SR_READY = true;
  try { sessionStorage.removeItem('srBootReload'); } catch (e) { /* ignore */ }
  const b = $('bootFallback');
  if (b) b.remove();
}
function netBanner(on, text) {
  let el = $('netBanner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'netBanner';
    el.className = 'net-banner';
    document.body.appendChild(el);
  }
  if (on) {
    el.innerHTML = esc(text || 'Connection lost — reconnecting automatically…') +
      ' <a href="https://ntfy.sh/stockradar-vishwajeet-live-9f3k2" target="_blank" rel="noopener">current live link</a>';
    el.style.display = 'block';
  } else {
    el.textContent = '';
    el.style.display = 'none';
  }
}
/* True while the visitor has something open / is typing / is inside the
   Trading view. An automatic update reload must never yank that away. */
function srUiBusy() {
  try {
    const open = id => { const p = document.getElementById(id); return !!p && !p.hidden; };
    if (open('stockPanel') || open('idxPanel') || open('newsPanel')) return true;
    const dr = document.getElementById('drawer'); if (dr && dr.classList.contains('open')) return true;
    const ss = document.getElementById('spShareSheet'); if (ss && !ss.hidden) return true;
    const sr = document.getElementById('spReport'); if (sr && !sr.hidden) return true;
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && !ae.disabled) return true;
    // Trading view: never auto-reload (gate OTP step / unlocked desk state would be lost).
    if (document.body.dataset.view === 'trade') return true;
  } catch (e) { /* ignore */ }
  return false;
}
function startHealthWatch() {
  let fails = 0, bootAt = 0, pendingReload = false;
  setInterval(async () => {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/health?ts=' + Date.now(), { cache: 'no-store', signal: (AbortSignal && AbortSignal.timeout) ? AbortSignal.timeout(9000) : undefined });
      if (!r.ok) throw new Error('bad');
      const j = await r.json();
      if (!j.ok) throw new Error('bad');
      fails = 0;
      netBanner(false);
      if (S.stale) srMarkLive();
      // server restarted (new code/update) -> reload once the visitor is idle
      if (!bootAt) bootAt = j.bootAt;
      else if (j.bootAt !== bootAt) { bootAt = j.bootAt; pendingReload = true; }
      if (pendingReload && !srUiBusy()) {
        pendingReload = false;
        let last = 0;
        try { last = Number(sessionStorage.getItem('srLastReload') || 0); } catch (e) { /* ignore */ }
        if (Date.now() - last > 5 * 60 * 1000) {
          try { sessionStorage.setItem('srLastReload', String(Date.now())); } catch (e) { /* ignore */ }
          location.reload();
        }
      }
    } catch (e) {
      fails++;
      if (fails >= 2) netBanner(true, 'Live server is restarting — this page will reconnect by itself…');
      // NOTE: we do not reload the page here. When the server is down the tunnel may
      // show a 502 error page; keeping this page alive is the recovery.
      // As soon as the server is back, bootAt changes and (below) it reloads once.
    }
  }, 30000);
}

async function init() {
  bootReady(); startHealthWatch();
  const step = async (label, fn) => {
    try { return await fn(); } catch (e) { console.warn('init step failed:', label, e && e.message); return null; }
  };
  try {
    loadSettings(); wire(); wireSetup(); wireInstall(); wireTvWorkspace(); tick(); setInterval(tick, 1000);
    loadMarketClock(); setInterval(loadMarketClock, 30000);
    const startView = (location.hash || '').replace('#', '') || 'home';
    setView(startView);
    await Promise.race([step('config', loadConfig), new Promise(r => setTimeout(r, 700))]);
    loadReleases(); initChat();
    // Start all feeds together - if one is slow, others do not wait for it.
    const boot = [step('suggest', loadSuggest), step('news', loadNews), step('market', loadMarket), step('ipo', loadIpo)];
    // the heavy sector list (4,300+ stocks) later - first paint instantly
    setTimeout(() => step('sectors', loadSectors), 400);
    step('nse-stocks', loadNseStocks);
    liveStocksTick();
    // Open the default stock right away (RELIANCE: the most complete data — chart, news, fundamentals)
    if (!S.sym) {
      const pick = pickDefaultSymbol() || 'RELIANCE';
      if (pick) {
        await step('default symbol', async () => {
          await openSymbol(pick);
          destroyDetailCharts();
          S.selectedNews = null;
          const db = $('detailBody'); if (db) db.innerHTML = '';
        });
      }
    }
    await Promise.all(boot);
    try { renderChatProfile(); } catch (e) { /* ignore */ }
    restartTimer();
    startLiveTick();
    netBanner(false);
    // Re-open the stock panel that was open before a refresh/update reload.
    try {
      const saved = JSON.parse(sessionStorage.getItem('srSp') || 'null');
      const spEl = document.getElementById('stockPanel');
      if (saved && saved.sym && spEl && spEl.hidden) {
        setTimeout(() => { openStockDetail(saved.sym, saved.ex === 'BSE' ? 'BSE' : 'NSE').catch(() => {}); }, 500);
      }
    } catch (e) { /* ignore */ }
  } catch (e) {
    console.error('init failed', e);
    netBanner(true, 'Could not load data — retrying automatically…');
    // do not create a page reload loop: just request the data again
    setTimeout(() => { try { refreshAll(); } catch (err) { /* ignore */ } }, 15000);
  }
}
init();
window.S = S;
