/* Stock Radar service worker — instant open even when the free cloud server
   is asleep, plus last-saved data for every panel.
   - App shell & static files: cache-first (instant paint, no Render wait).
   - Read-only data APIs: live when the server is awake; if the server is
     waking up, last saved copy is shown immediately and refreshed by itself
     as soon as the server answers.
   - Live prices, login, trading and streaming endpoints are NEVER cached. */
const VERSION = 'stockradar-v261';
const SHELL_CACHE = VERSION;
const DATA_CACHE = 'stockradar-data-v1';
const SHELL = ['/', '/index.html', '/login.html', '/login.js', '/styles.css', '/app.js',
  '/trade.js', '/rates.js', '/worldnews.js', '/manifest.json', '/config.json', '/releases.json',
  '/icon.svg', '/icon-maskable.svg', '/icon-192.png', '/icon-512.png', '/icon-180.png', '/icon-maskable-512.png',
  '/vendor/lightweight-charts.js',
  '/ai-engine.js', '/patterns.js', '/chart-intel.js', '/risk-engine.js',
  '/alert-engine.js', '/market-regime.js', '/alpha-lab.js', '/decision-desk.js',
  '/level-dedupe.js', '/chart-overlays.js', '/chart-brain.js', '/brain-backtest.js', '/scenario.js', '/scenario-overlay.js', '/chart-brain-ui.js', '/backtest-lab.js', '/autonomous-core.js', '/autonomous-engine.js', '/global-paper.js', '/global-paper-ui.js', '/portfolio-core.js', '/portfolio-ui.js', '/real-bridge.js', '/real-bridge-ui.js', '/security-center.js', '/security-dash-core.js', '/security-dashboard.js', '/cloud-dr-ui.js'];

/* Only read-only market data is cached; live ticks, auth, trade, options live feed,
   SSE stream and health checks always go straight to the network. */
const API_CACHE_ALLOW = [
  /^\/api\/news-live$/, /^\/api\/exchange-news$/, /^\/api\/fir-news$/,
  /^\/api\/market$/, /^\/api\/market-report$/, /^\/api\/market-clock$/, /^\/api\/ipo$/, /^\/api\/stocks$/,
  /^\/api\/sectors$/, /^\/api\/sector-performance$/,
  /^\/api\/analysis\//, /^\/api\/news\//, /^\/api\/fundamentals\//,
  /^\/api\/setup\//, /^\/api\/people\//, /^\/api\/quotes$/,
  /^\/api\/nse\/stocks$/, /^\/api\/index\//, /^\/api\/options\/underlyings$/
];
const MAX_DATA_KEYS = 180;
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let awake = false;        // true only after the live server answered recently
let probing = null;       // single shared wake-up probe (never floods Render)

function broadcast(msg) {
  try {
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(list => list.forEach(c => { try { c.postMessage(msg); } catch (e) { /* gone */ } }))
      .catch(() => {});
  } catch (e) { /* ignore */ }
}

/* One probe stays open while Render boots (up to ~75s), so we don't spam a cold
   instance. If the network is simply offline it retries quietly in the background. */
function pingServer() {
  if (awake) return Promise.resolve(true);
  if (probing) return probing;
  probing = (async () => {
    for (let i = 0; i < 80 && !awake; i++) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 75000);
        const r = await fetch('/api/health?sw=1&t=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(t);
        if (r && r.ok) {
          awake = true;
          broadcast({ type: 'SR_WAKE' });
          break;
        }
      } catch (e) { /* offline or timed-out boot: retry */ }
      if (!awake) await new Promise(res => setTimeout(res, 2500));
    }
    probing = null;
    return awake;
  })();
  return probing;
}

function keyFor(url) {
  const u = new URL(url.href);
  u.searchParams.delete('refresh');
  u.searchParams.delete('_live');
  return u.href;
}

async function putData(cache, key, res) {
  try {
    const h = new Headers(res.headers);
    h.set('X-SR-At', String(Date.now()));
    h.delete('content-length');
    const buf = await res.arrayBuffer();
    await cache.put(new Request(key), new Response(buf, { status: res.status, statusText: res.statusText, headers: h }));
    const keys = await cache.keys();
    if (keys.length > MAX_DATA_KEYS) {
      const extra = keys.length - MAX_DATA_KEYS;
      for (let i = 0; i < extra; i++) { try { await cache.delete(keys[i]); } catch (e) { /* ignore */ } }
    }
  } catch (e) { /* quota / bad response: skip caching */ }
}

function staleResponse(cached) {
  const h = new Headers(cached.headers);
  h.set('X-SR-Stale', '1');
  h.set('Cache-Control', 'no-store');
  return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: h });
}

function isFreshEnough(res) {
  const at = Number(res.headers.get('X-SR-At') || 0);
  return !at || (Date.now() - at) <= MAX_CACHE_AGE_MS;
}

async function apiRespond(event, req, url) {
  const key = keyFor(url);
  const bypass = url.searchParams.get('refresh') === '1' || url.searchParams.get('_live') === '1';
  const cache = await caches.open(DATA_CACHE);
  let cached = null;
  if (!bypass) {
    cached = await cache.match(new Request(key));
    if (cached && !isFreshEnough(cached)) cached = null;
  }

  if (awake) {
    try {
      const res = await fetch(req);
      if (res && res.ok) event.waitUntil(putData(cache, key, res.clone()));
      return res;
    } catch (err) {
      awake = false;                       // server slept / connection lost
      if (cached) {
        event.waitUntil(pingServer());
        return staleResponse(cached);
      }
      throw err;
    }
  }

  if (cached) {
    // OPEN INSTANTLY: show the last saved copy, confirm the server in the background.
    event.waitUntil(pingServer());
    return staleResponse(cached);
  }

  // Nothing saved yet: first visit has to wait for the network.
  try {
    const res = await fetch(req);
    if (res && res.ok) {
      awake = true;
      event.waitUntil(putData(cache, key, res.clone()));
      broadcast({ type: 'SR_WAKE' });
    }
    return res;
  } catch (err) {
    event.waitUntil(pingServer());
    throw err;
  }
}

async function navRespond(event, req, url) {
  const cache = await caches.open(SHELL_CACHE);
  const p = url.pathname;

  // Root and login: the server decides what "/" shows (login page), so always go
  // to the network first. Only when offline fall back to the saved login page.
  if (p === '/' || p === '/login' || p === '/login.html') {
    try {
      const res = await fetch(req, { cache: 'no-store' });
      if (res && res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (p !== '/' && ct.indexOf('text/html') !== -1) cache.put('/login.html', res.clone()).catch(() => {});
      }
      return res;
    } catch (err) {
      const fb = (await cache.match('/login.html')) || (await cache.match('/'));
      if (fb) return fb;
      return new Response('<h1>Stock Radar</h1><p>Opening… please check your internet connection.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
  }

  // AI setup page: always fresh from network, app shell when offline.
  if (p === '/aisetup' || p === '/aisetup.html') {
    try { return await fetch(req, { cache: 'no-store' }); }
    catch (err) {
      const fb = (await cache.match('/aisetup.html')) || (await cache.match('/index.html'));
      if (fb) return fb;
      return new Response('<h1>Stock Radar</h1><p>Opening… please check your internet connection.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
  }

  // App shell: stale-while-revalidate so it opens in the same frame and updates quietly.
  if (p === '/index.html') {
    const cached = (await cache.match('/index.html')) || (await cache.match('/'));
    const net = fetch(req, { cache: 'no-store' }).then(res => {
      if (res && res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.indexOf('text/html') !== -1) cache.put('/index.html', res.clone()).catch(() => {});
      }
      return res;
    });
    if (cached) {
      event.waitUntil(net.catch(() => {}));
      return cached;
    }
    try { return await net; }
    catch (err) {
      const fb = await cache.match('/index.html');
      if (fb) return fb;
      return new Response('<h1>Stock Radar</h1><p>Opening… please check your internet connection.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
  }

  // Server-rendered pages (e.g. /mailsetup) and unknown routes: network first,
  // app shell when offline. Otherwise the app opened instead of the mail setup page.
  try { return await fetch(req, { cache: 'no-store' }); }
  catch (err) {
    const fb = await cache.match('/index.html');
    if (fb) return fb;
    return new Response('<h1>Stock Radar</h1><p>Opening… please check your internet connection.</p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

async function staticRespond(event, req) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(req, { ignoreSearch: true });
  // v227: CSS / JS / assets are NETWORK-FIRST so a theme, chart or code update
  // lands on the very next load. The saved copy is only used offline / server down.
  try {
    const res = await fetch(req, { cache: 'reload' });
    if (res && res.ok) {
      cache.put(req, res.clone()).catch(() => {});
      return res;
    }
  } catch (e) { /* offline: fall through to saved copy */ }
  if (cached) return cached;
  return new Response('', { status: 504, statusText: 'Offline' });
}

/* ---------------- install: save the whole shell file by file ---------------- */
const __diag = { version: VERSION, tries: {}, cached: [], fatal: '' };
async function fetchShellFile(u, bucket) {
  const sep = u.indexOf('?') === -1 ? '?' : '&';
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(new Request(u + sep + 'sw=' + VERSION, { cache: 'reload' }));
      if (res && res.ok) { bucket.push(u + ':' + res.status + ':' + (res.headers.get('content-type') || '')); return res; }
      bucket.push(u + ':status' + (res ? res.status : 'none'));
    } catch (e) {
      bucket.push(u + ':ERR:' + (e && e.message ? e.message : String(e)));
    }
    await new Promise(r => setTimeout(r, 350 * (attempt + 1)));
  }
  return null;
}
async function saveDiag() {
  try {
    const c = await caches.open(DATA_CACHE);
    await c.put(new Request(keyFor(new URL('/__swdiag', self.location.origin))), new Response(JSON.stringify(__diag), { headers: { 'Content-Type': 'application/json' } }));
  } catch (e) { /* ignore */ }
}

async function fillShell(diag) {
  const d = diag || { cached: [] };
  const cache = await caches.open(SHELL_CACHE);
  let prev = [];
  try {
    const keys = await caches.keys();
    prev = keys.filter(k => k.startsWith('stockradar-') && k !== SHELL_CACHE && k !== DATA_CACHE);
  } catch (e) { /* none */ }
  // Fill only missing files: after install, activate also heals an incomplete shell.
  const queue = [];
  for (const u of SHELL) {
    try { if (!(await cache.match(u))) queue.push(u); } catch (e) { queue.push(u); }
  }
  const worker = async () => {
    while (queue.length) {
      const u = queue.shift();
      try {
        const bucket = [];
        if (diag && diag.tries) diag.tries[u] = bucket;
        const res = await fetchShellFile(u, bucket);
        if (res) { await cache.put(u, res); d.cached.push(u); continue; }
        throw new Error('fetch failed');
      } catch (err) {
        // Server asleep / busy during update: keep the previous shell copy if we have one.
        for (const pk of prev) {
          try {
            const pc = await caches.open(pk);
            const r = await pc.match(u);
            if (r) { await cache.put(u, r); d.cached.push(u + '(prev)'); break; }
          } catch (e) { /* ignore */ }
        }
      }
    }
  };
  // 4 at a time keeps the free Render instance responsive; retries cover a cold/busy moment.
  await Promise.all([worker(), worker(), worker(), worker()]);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try { await fillShell(__diag); }
    catch (e) { __diag.fatal = (e && e.stack) || String(e); }
    await saveDiag();
    try { await self.skipWaiting(); } catch (e) { /* ignore */ }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== DATA_CACHE && k.startsWith('stockradar-'))
        .map(k => caches.delete(k)));
    } catch (e) { /* ignore */ }
    try { await self.clients.claim(); } catch (e) { /* ignore */ }
    // An incomplete shell (e.g. after caches were cleared) is quietly completed.
    try { await fillShell(null); } catch (e) { /* ignore */ }
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Read-only data APIs: live first, last saved copy when server is waking.
  if (url.pathname.startsWith('/api/')) {
    if (!API_CACHE_ALLOW.some(rx => rx.test(url.pathname))) return; // ticks, auth, trade, stream → network only
    event.respondWith(apiRespond(event, req, url));
    return;
  }

  // Page navigations: cached app shell opens instantly.
  if (req.mode === 'navigate') {
    event.respondWith(navRespond(event, req, url));
    return;
  }

  // CSS / JS / icons / vendor: network-first (fresh code), saved copy offline.
  event.respondWith(staticRespond(event, req));
});
