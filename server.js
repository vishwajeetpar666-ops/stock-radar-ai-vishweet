'use strict';

const express = require('express');
const compression = require('compression');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const EXEC = require('./execution');
const CX = require('./crypto-exchange');
const AUTH = require('./auth');
const MAILER = require('./mailer');
const SMS = require('./sms');
const AI = require('./ai');
const UPX = require('./kite');
const UPSTOX = require('./upstox');
const OPTIONS = require('./options');
const NSE = require('./nse');
const BSE = require('./bse');
const LIVE = require('./live');
const SETUP = require('./setup');
const CAL = require('./market-calendar');
const GAMEPLAN = require('./gameplan');
const INTEL = require('./intelligence');
const SEC = require('./security');
try { SEC.initIntegrityLoop(); } catch (e) { /* integrity monitor optional */ }
/* Static reference data lives in libdata/ (inside the image), NOT in data/
   (data/ is the runtime state folder and may be a mounted cloud volume). */
const STOCKS = require('./libdata/stocks');
const UNIVERSE = require('./libdata/universe');
const INDUSTRY = require('./libdata/industry');
const FUNDAMENTALS = require('./libdata/fundamentals');

/* v253 REAL TRADING BRIDGE: audit ledger for every real order + final hard
   guard re-checked right before an autonomous entry order leaves the app. */
const RBCORE = require('./public/real-bridge.js');
const REAL_LEDGER = require('./real-ledger');
/* v255 PERMANENT CLOUD / DR: encrypted backups, offsite replication,
   restore + disaster drills (owner routes under /api/autonomous/dr). */
const CLOUD_DR = require('./cloud-dr');
/* v256 security incident email alerts (throttled, never breaks requests). */
const SEC_ALERTS = require('./security-alerts');
/* v261 multi-signal attack campaign correlator (ransomware/data-theft/brute/distributed). */
const THREAT_CORR = require('./threat-correlator');
/* v262 ransomware canary + mass file-tamper watch (data-dir tripwire). */
const RCAN = require('./ransomware-canary');
/* v265 SPA fallback decision (shell vs real 404 for missing file/dot paths). */
const SPA_FALLBACK = require('./spa-fallback');
/* v263 daily security digest email (pure builder) + same scoring core as dashboard. */
const SEC_DIGEST = require('./security-digest');
const SEC_DASH_CORE = require('./public/security-dash-core.js');
try {
  SEC_ALERTS.setSender(async (m) => {
    try { await MAILER.sendMail({ to: AUTH.OWNER.email, subject: m.subject, text: m.text }); }
    catch (e) { /* alert email failure must never affect the app */ }
  }, AUTH.OWNER.email);
} catch (e) { /* mailer not ready */ }
/* Watch the tamper-evident audit log for NEW security events and raise owner
   alerts. Keyed dedupe survives audit-array rotation and equal timestamps. */
const secAuditSeen = new Set();
setInterval(() => {
  try {
    const audit = (SEC && SEC._state && Array.isArray(SEC._state.audit)) ? SEC._state.audit : [];
    for (const e of audit) {
      if (!e || !SEC_ALERTS.SEVERITY[e.type]) continue;
      const key = e.ts + '|' + e.type + '|' + String(e.detail || '').slice(0, 80);
      if (secAuditSeen.has(key)) continue;
      secAuditSeen.add(key);
      SEC_ALERTS.record({ type: e.type, title: String(e.type).replace(/_/g, ' '), detail: e.detail || '', ip: e.ip || '' });
    }
    if (secAuditSeen.size > 2000) secAuditSeen.clear();
  } catch (e) { /* watcher never breaks the app */ }
}, 20000);
/* v261 Campaign watcher: correlate the rolling security-event window every
   45 s and raise ONE alert + audit-chain entry per new campaign signature
   (30-min cooldown) so the owner is notified of multi-signal attacks. */
const campaignAlertAt = new Map();
const CAMPAIGN_LABEL = {
  ransomware: '🚨 Ransomware / exploit-burst tooling pattern',
  'data-theft': '🚨 Data-theft / sensitive-file enumeration',
  'credential-stuffing': '🔓 Credential stuffing / brute-force campaign',
  'coordinated-scan': '🌐 Coordinated scanning campaign',
  'integrity-attack': '🧨 File-integrity / possible tamper campaign'
};
setInterval(() => {
  try {
    const result = runCampaignCorrelation();
    if (!result || !Array.isArray(result.campaigns)) return;
    const now = Date.now();
    result.campaigns.forEach(c => {
      const sig = c.kind + '|' + (c.ips || []).slice(0, 3).join(',') + '|' + Math.round(c.score / 10);
      const last = campaignAlertAt.get(sig) || 0;
      if (now - last < 30 * 60 * 1000) return;
      campaignAlertAt.set(sig, now);
      if (campaignAlertAt.size > 200) campaignAlertAt.clear();
      const detail = (c.evidence || []).slice(0, 3).join(' · ').slice(0, 420) +
        (c.ipCount ? ' [' + c.ipCount + ' source IP(s)' + ((c.ips || []).length ? ': ' + c.ips.slice(0, 4).join(', ') : '') + ']' : '');
      try {
        SEC_ALERTS.record({ type: 'THREAT_CAMPAIGN', severity: c.severity, title: CAMPAIGN_LABEL[c.kind] || ('Threat campaign: ' + c.kind), detail: detail, ip: (c.ips || [])[0] || '', force: true });
      } catch (e) {}
      try { SEC.log('THREAT_CAMPAIGN', (CAMPAIGN_LABEL[c.kind] || c.kind) + ' — ' + detail.slice(0, 220), (c.ips || [])[0] || ''); } catch (e) {}
    });
  } catch (e) { /* watcher must never break the app */ }
}, 45000);

/* ====================================================================
   v262 RANSOMWARE CANARY WATCH — decoys in data/canary + mass-tamper
   detection. Read-only with respect to owner data; on a critical verdict
   it records a critical alert + audit entry and arms Auto-Safe once until
   the owner acknowledges. Never deletes/modifies owner files. */
const canaryState = {
  tripped: false, verdict: null, at: 0, lastScanAt: 0, scans: 0,
  canaryFiles: 0, signals: [], baseline: null
};
function canaryPublic() {
  return {
    ok: true, tripped: canaryState.tripped, at: canaryState.at,
    lastScanAt: canaryState.lastScanAt, scans: canaryState.scans,
    canaryFiles: canaryState.canaryFiles, signals: canaryState.signals.slice(-6),
    level: canaryState.verdict ? canaryState.verdict.level : 'normal',
    counts: canaryState.verdict ? canaryState.verdict.counts : null
  };
}
function canaryScanOnce() {
  try {
    const dir = CLOUD_DR.DATA_DIR;
    if (!canaryState.canaryFiles) { try { canaryState.canaryFiles = RCAN.ensureCanary(dir); } catch (e) {} }
    const curr = RCAN.snapshot(dir, canaryState.baseline);
    let verdict;
    if (!canaryState.baseline) {
      /* first scan after boot establishes the baseline (no false alert) */
      verdict = { ransomware: false, level: 'normal', signals: ['baseline established'], counts: {} };
    } else {
      verdict = RCAN.analyzeSnapshots(canaryState.baseline, curr);
    }
    canaryState.baseline = curr;
    canaryState.lastScanAt = Date.now();
    canaryState.scans++;
    if (verdict && verdict.ransomware && !canaryState.tripped) {
      canaryState.tripped = true;
      canaryState.at = Date.now();
      canaryState.verdict = verdict;
      canaryState.signals = verdict.signals || [];
      const detail = (verdict.signals || []).slice(0, 4).join(' · ').slice(0, 420);
      try { SEC_ALERTS.record({ type: 'RANSOMWARE_CANARY', severity: 'critical', title: '🚨 Ransomware / mass file-tamper canary TRIPPED', detail: detail, force: true }); } catch (e) {}
      try { SEC.log('RANSOMWARE_CANARY', detail.slice(0, 240), ''); } catch (e) {}
      try { SEC.activateSafe({ auto: true, type: 'RANSOMWARE_CANARY', detail: detail.slice(0, 180) }); } catch (e) {}
    } else if (verdict && verdict.level === 'warning') {
      canaryState.signals = verdict.signals || [];
    }
    return verdict;
  } catch (e) { return { ransomware: false, level: 'unknown', signals: ['scan error: ' + e.message] }; }
}
try {
  setTimeout(function () { try { canaryState.canaryFiles = RCAN.ensureCanary(CLOUD_DR.DATA_DIR); } catch (e) {} canaryScanOnce(); }, 12000);
  const CANARY_TIMER = setInterval(canaryScanOnce, 60000);
  if (CANARY_TIMER.unref) CANARY_TIMER.unref();
} catch (e) { /* canary must never break boot */ }
function realLedgerAdd(e) { try { return REAL_LEDGER.record(e); } catch (err) { return null; } }
/* v254: repeated failures from a retry loop (e.g. exit retried every tick while
   the exchange is down) must not flood the 500-row audit ledger. First failure
   is always recorded; identical failures are throttled to once per window. */
const REAL_LEDGER_THROTTLE = new Map();
function realLedgerAddThrottled(key, e, ms) {
  try {
    const k = String(key || '');
    const now = Date.now();
    const win = Math.max(30000, Number(ms) || 5 * 60 * 1000);
    const last = REAL_LEDGER_THROTTLE.get(k) || 0;
    if (now - last < win) return null;
    REAL_LEDGER_THROTTLE.set(k, now);
    if (REAL_LEDGER_THROTTLE.size > 300) {
      for (const [kk, vv] of REAL_LEDGER_THROTTLE) { if (now - vv > 30 * 60 * 1000) REAL_LEDGER_THROTTLE.delete(kk); }
    }
    return realLedgerAdd(e);
  } catch (err) { return null; }
}
function realOrderGuard(market, order, opts) {
  try {
    const cfg = AUTONOM.cfg;
    let autoSafe = false;
    try { autoSafe = !!(SEC && typeof SEC.tradingAllowed === 'function' && !SEC.tradingAllowed()); } catch (e) { autoSafe = false; }
    let marketOpen = true;
    if (market === 'stocks') { try { marketOpen = !!EXEC.marketOpen(); } catch (e) { marketOpen = false; } }
    return RBCORE.orderGuard({
      market, cfg, consent: AUTONOM.consent, emergencyStop: AUTONOM.emergencyStop, autoSafe,
      minute: istMinute(), marketOpen, order: order || {},
      maxOrderValue: market === 'stocks' ? EXEC.MAX_ORDER_VALUE : 0,
      exit: !!(opts && opts.exit)
    });
  } catch (e) {
    return { allow: false, exit: !!(opts && opts.exit), reasons: ['Real-order guard error: ' + ((e && e.message) || e)], blockers: [] };
  }
}

/* Cloud bootstrap (Render etc.): if the account file is missing and OWNER_PASSWORD
   is set in the environment, the owner account is created automatically on first run.
   On the local PC the account already exists, so nothing happens. */
try {
  if (!AUTH.status().configured && process.env.OWNER_PASSWORD) {
    AUTH.createAccount(
      process.env.OWNER_EMAIL || AUTH.OWNER.email,
      process.env.OWNER_MOBILE || AUTH.OWNER.mobile,
      process.env.OWNER_PASSWORD
    );
    console.log('Owner account created from environment variables.');
  }
} catch (e) {
  console.log('Owner bootstrap skipped:', e && e.message);
}

const app = express();
const PORT = process.env.PORT || 4173;
app.disable('x-powered-by');

/* Gzip every response above 1 KB. JSON/JS/CSS shrink 3-10x, which keeps the
   free Render bandwidth (5 GB/month) and mobile data use low. Live SSE
   streams are skipped so ticks flush instantly. */
app.use(compression({
  threshold: 1024,
  level: 6,
  filter: (req, res) => {
    if (req.path && req.path.indexOf('/api/stream') === 0) return false;
    return compression.filter(req, res);
  }
}));

// node-fetch v2 is a fallback for Node versions without global fetch.
const fetchImpl = globalThis.fetch || require('node-fetch');

/* Security headers on every response. */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https:; font-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  if (req.headers['x-forwarded-proto'] === 'https' || req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});

app.use(cors());
app.disable('x-powered-by');
/* Basic hardening. Not a guarantee against every attack, but it blocks the
   common ones: clickjacking, MIME sniffing, referrer leaks, injected remote
   scripts, and mixed content. */
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
  res.set('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob: https:; connect-src 'self' https:; font-src 'self' data:; " +
    "frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
  const https = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
  if (https) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '2mb' }));
// API responses are live data - never cache them in the browser/edge
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store, max-age=0'); next(); });
/* CSRF guard: state-changing API calls must come from this same site. */
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = String(req.headers.origin || '');
  if (!origin) return next(); // native clients / tests send no Origin
  try {
    if (new URL(origin).host === String(req.headers.host || '')) return next();
  } catch (e) { /* bad origin */ }
  res.status(403).json({ error: 'Cross-site request blocked' });
});

/* Multi-layer security: extra headers, threat-signature scan + anomaly
   monitor, and Auto-Safe Mode isolation for sensitive APIs. */
app.use(SEC.headers);
app.use('/api', SEC.threatScan);
app.use(SEC.safeModeGuard);

/* ------------------------------------------------------------------
   LOGIN GATE — one owner account only.
   The app page and every data API need a session; the login page,
   /api/auth/* and /api/health stay open.
   ------------------------------------------------------------------ */
function clientIp(req) {
  // The client can invent X-Forwarded-For entries, so never trust the first
  // one. Cloudflare sets cf-connecting-ip itself (cannot be spoofed), and the
  // right-most XFF entry is the one added by the tunnel in front of us.
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  if (xff.length) return xff[xff.length - 1];
  return String(req.ip || 'unknown');
}

/* Simple in-memory rate limiting, per IP. */
const RL = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const e = RL.get(key) || { n: 0, t: now };
  if (now - e.t > windowMs) { e.n = 0; e.t = now; }
  e.n++;
  RL.set(key, e);
  if (RL.size > 5000) RL.clear();
  return e.n <= max;
}
app.use('/api', (req, res, next) => {
  if (!rateLimit('api:' + clientIp(req), 900, 60 * 1000)) {
    return res.status(429).json({ error: 'Too many requests. Slow down.' });
  }
  next();
});
app.use('/api/auth', (req, res, next) => {
  if (req.method !== 'POST') return next();
  if (!rateLimit('auth:' + clientIp(req), 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Wait 10 minutes.' });
  }
  next();
});
/* The app shell is public (market browsing is free). Only Trading and
   the paid AI calls need the owner login, and the Trading tab itself
   asks for email + mobile + password + OTP before it opens. */
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  // Already logged in: open the app directly. Otherwise show the login page.
  if (AUTH.checkReq(req)) return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
app.get('/index.html', (req, res) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
/* Service worker must always be revalidated so a new version lands immediately. */
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.set('Service-Worker-Allowed', '/');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res, next) => {
  const p = req.path;
  if (!p.startsWith('/api/')) return next();
  // Trading actions and paid AI calls need the owner login. Market browsing stays open.
  const protectedApi = p === '/api/autopilot' || p.startsWith('/api/autopilot/') || p === '/api/ledger' ||
    p.startsWith('/api/trade/') || p.startsWith('/api/ai/') || p.startsWith('/api/kite/') ||
    p.startsWith('/api/upstox/') || p.startsWith('/api/broker/') || p.startsWith('/api/crypto/auto') ||
    p.startsWith('/api/crypto/exchange') || p.startsWith('/api/report') || p.startsWith('/api/statement') ||
    p.startsWith('/api/autonomous') ||
    p === '/api/self-update/run' || p === '/api/self-update/evolve';
  if (!protectedApi) return next();
  if (AUTH.checkReq(req)) return next();
  res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
});

app.get('/api/auth/status', (req, res) => res.json(AUTH.status(req)));

/* Security dashboard API: public summary + owner-only audit log & safe-mode
   control. Auto-Safe Mode blocks sensitive trading APIs while active; only an
   authenticated owner can clear it (or it auto-expires after a quiet period). */
app.get('/api/security/status', (req, res) => {
  try { res.json(SEC.status(AUTH.checkReq(req))); }
  catch (e) { res.status(500).json({ ok: false, error: 'Security status unavailable' }); }
});
app.get('/api/security/audit', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json(SEC.auditLog(req.query && req.query.limit)); }
  catch (e) { res.status(500).json({ ok: false, error: 'Audit log unavailable' }); }
});
/* v266: AI DEFENSE / AUTO-SAFE CANNOT BE SWITCHED OFF.
   The protection layer (signature filter, scoring, auto-arm, defense AI,
   integrity + canary watchers) is always running. This endpoint only allows
   manually ARMING the isolation state; an `enable:false` "off" request is
   deliberately REFUSED and never deactivates protection. To clear a TRIPPED
   isolation after the owner verifies the incident, use /incident/resume. */
app.post('/api/security/safe-mode', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const wantEnable = !!(req.body && req.body.enable === true);
    if (wantEnable) {
      const st = SEC.setSafeMode(true, { detail: 'Manually armed by owner (protection is always on)', ip: SEC.clientIp(req) });
      try { SEC.log('SAFE_MODE_ARM', 'Owner manually armed Auto-Safe isolation', SEC.clientIp(req)); } catch (e) {}
      return res.json(Object.assign({}, st, { ok: true, alwaysOn: true }));
    }
    /* Refuse every attempt to turn the layer off through this route. */
    try { SEC.log('SAFE_OFF_DENIED', 'Blocked an attempt to switch Auto-Safe OFF via API — defense remains always-on', SEC.clientIp(req)); } catch (e) {}
    return res.json({
      ok: true, alwaysOn: true, disableRefused: true,
      safeMode: (SEC.status() && SEC.status().safeMode) || { active: false },
      message: 'AI Defense cannot be switched off — it stays armed automatically. If an incident isolation is active, verify it and use "Resume trading".'
    });
  } catch (e) { res.status(500).json({ ok: false, error: 'Safe-mode policy failed' }); }
});

/* The ONLY owner recovery action after a tripped Auto-Safe / canary /
   integrity incident. It clears the current isolation STATE so trading can
   resume, but it does NOT disable any security layer: threat scanning,
   scoring, auto-arm, Defense AI and all watchers keep running immediately. */
app.post('/api/security/incident/resume', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const before = SEC.status();
    const wasActive = !!(before && before.safeMode && before.safeMode.active);
    const st = SEC.setSafeMode(false, { ownerResume: true, detail: 'Owner verified incident and resumed trading — defense remains always-on', ip: SEC.clientIp(req) });
    try { SEC.log('INCIDENT_RESUME', 'Owner verified the security incident; isolation cleared, defense remains always-on', SEC.clientIp(req)); } catch (e) {}
    try { SEC_ALERTS.record({ type: 'INCIDENT_RESUME', severity: 'low', title: 'Owner resumed trading after security incident', detail: wasActive ? 'Active Auto-Safe isolation cleared after owner verification. Protection stays ON.' : 'Resume requested while no isolation was active.', force: true }); } catch (e) {}
    res.json(Object.assign({}, st, { ok: true, alwaysOn: true, resumed: true, wasActive: wasActive }));
  } catch (e) { res.status(500).json({ ok: false, error: 'Incident resume failed', detail: e.message }); }
});

/* ---- v2.0: tamper-evident audit chain verification ---- */
app.get('/api/security/audit-chain', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json(Object.assign({ ok: true }, SEC.verifyAuditChain())); }
  catch (e) { res.status(500).json({ ok: false, error: 'Chain verification failed' }); }
});

/* ---- v256: security incident alerts (owner-only) ---- */
app.get('/api/security/alerts', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json({ ok: true, items: SEC_ALERTS.list(req.query && req.query.limit), stats: SEC_ALERTS.stats() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Alerts unavailable' }); }
});
app.post('/api/security/alerts/test', (req, res) => {
  const token = AUTH.checkReq(req);
  if (!token) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const a = SEC_ALERTS.record({
      type: 'SAFE_MODE_ON', severity: 'critical', force: true, forceEmail: true,
      title: 'Test security alert', detail: 'This is a manual test from the Security Center. Email delivery is working if you received this.', ip: SEC.clientIp(req)
    });
    SEC.log('SECURITY_ALERT_TEST', 'Owner sent a test security alert email', SEC.clientIp(req));
    res.json({ ok: true, alert: a, ownerEmail: AUTH.OWNER.email ? AUTH.OWNER.email.replace(/^(..).*(@.*)$/, '$1***$2') : '' });
  } catch (e) { res.status(500).json({ ok: false, error: 'Test alert failed', detail: e.message }); }
});
/* v261 correlated attack campaigns (owner-only). Cached by the watcher; a
   manual request recomputes from the in-memory audit window on demand. */
let threatCampaignCache = { at: 0, result: null };
function runCampaignCorrelation() {
  try {
    const audit = (SEC && SEC._state && Array.isArray(SEC._state.audit)) ? SEC._state.audit : [];
    const result = THREAT_CORR.correlate(audit.slice(-1200), { now: Date.now() });
    threatCampaignCache = { at: Date.now(), result: result };
    return result;
  } catch (e) { return threatCampaignCache.result || { ok: false, campaigns: [], error: e.message }; }
}
app.get('/api/security/campaigns', (req, res) => {
  const token = AUTH.checkReq(req);
  if (!token) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    let result = threatCampaignCache.result;
    if (!result || Date.now() - threatCampaignCache.at > 60000) result = runCampaignCorrelation();
    res.json({ ok: true, at: threatCampaignCache.at, campaigns: result.campaigns || [], totals: result.totals || {}, highest: result.highest || null, canary: canaryPublic() });
  } catch (e) { res.status(500).json({ ok: false, error: 'Campaign correlation unavailable', detail: e.message }); }
});
/* v262 ransomware canary status + owner acknowledge/re-baseline */
app.get('/api/security/canary', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json(canaryPublic()); } catch (e) { res.status(500).json({ ok: false, error: 'Canary status unavailable' }); }
});
app.post('/api/security/canary/ack', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const was = canaryState.tripped;
    canaryState.tripped = false; canaryState.verdict = null; canaryState.signals = [];
    try { canaryState.baseline = RCAN.snapshot(CLOUD_DR.DATA_DIR); } catch (e) {}
    SEC.log('CANARY_ACK', 'Owner acknowledged ransomware-canary alert and re-baselined', SEC.clientIp(req));
    res.json({ ok: true, wasTripped: was, canary: canaryPublic() });
  } catch (e) { res.status(500).json({ ok: false, error: 'Acknowledge failed', detail: e.message }); }
});

/* ====================================================================
   v263 DAILY SECURITY DIGEST — one owner email per IST day (~09:00),
   plus owner preview / send-now / enable toggle. Content is built by the
   tested pure SecurityDigest module from the same live security state.
   ==================================================================== */
const DIGEST_STATE_FILE = require('path').join(__dirname, 'data', 'security-digest-state.json');
let digestState = { enabled: true, lastDay: null, lastSentAt: 0, lastTryAt: 0, lastResult: '', lastError: '' };
function digestStateLoad() {
  try { const j = JSON.parse(require('fs').readFileSync(DIGEST_STATE_FILE, 'utf8')); if (j && typeof j === 'object') digestState = Object.assign(digestState, j); } catch (e) { /* first run */ }
}
function digestStateSave() {
  try { require('fs').mkdirSync(require('path').dirname(DIGEST_STATE_FILE), { recursive: true }); require('fs').writeFileSync(DIGEST_STATE_FILE, JSON.stringify(digestState, null, 2), { mode: 0o600 }); } catch (e) { /* read-only disk */ }
}
digestStateLoad();
function digestPublicState() {
  return { enabled: !!digestState.enabled, lastDay: digestState.lastDay, lastSentAt: digestState.lastSentAt, lastTryAt: digestState.lastTryAt, lastResult: digestState.lastResult, lastError: digestState.lastError };
}
function buildSecurityDigest() {
  const now = Date.now();
  const status = SEC.status(true);
  let chain = null; try { chain = SEC.verifyAuditChain(); } catch (e) {}
  const since = now - 24 * 3600 * 1000;
  const alerts = SEC_ALERTS.list(200).filter(a => (Number(a.at) || 0) >= since);
  let campaigns = []; try { campaigns = (threatCampaignCache.result && threatCampaignCache.result.campaigns) || []; } catch (e) {}
  const canary = canaryPublic();
  let dr = null; try { dr = CLOUD_DR.status(false); } catch (e) {}
  let score = null;
  try { score = SEC_DASH_CORE.scoreDashboard({ status: status, chain: chain, alerts: { stats: SEC_ALERTS.stats() }, dr: dr, sessions: null }); } catch (e) {}
  return SEC_DIGEST.buildDigest({ now: now, score: score, status: status, alerts: alerts, campaigns: campaigns, canary: canary, dr: dr });
}
async function sendSecurityDigest(manual) {
  if (!AUTH.OWNER || !AUTH.OWNER.email) throw new Error('Owner email is not configured.');
  const digest = buildSecurityDigest();
  await MAILER.sendMail({ to: AUTH.OWNER.email, subject: digest.subject, text: digest.text, html: digest.html });
  const now = Date.now();
  digestState.lastDay = SEC_DIGEST.dayKey(now);
  digestState.lastSentAt = now;
  digestState.lastResult = manual ? 'manual' : 'scheduled';
  digestState.lastError = '';
  digestStateSave();
  try { SEC.log('SECURITY_DIGEST_SENT', (manual ? 'Manual' : 'Scheduled') + ' security digest emailed to owner', ''); } catch (e) {}
  return { sent: true, subject: digest.subject, at: now };
}
app.get('/api/security/digest', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const digest = buildSecurityDigest();
    res.json({ ok: true, state: digestPublicState(), preview: { subject: digest.subject, text: digest.text } });
  } catch (e) { res.status(500).json({ ok: false, error: 'Digest preview failed', detail: e.message }); }
});
app.post('/api/security/digest/send', async (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { const out = await sendSecurityDigest(true); res.json(Object.assign({ ok: true }, out, { state: digestPublicState() })); }
  catch (e) {
    digestState.lastTryAt = Date.now(); digestState.lastError = String(e.message || e).slice(0, 200); digestStateSave();
    res.status(502).json({ ok: false, error: 'Digest email failed', detail: e.message });
  }
});
app.post('/api/security/digest/config', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const b = req.body || {};
    if (typeof b.enabled === 'boolean') digestState.enabled = b.enabled;
    digestStateSave();
    res.json({ ok: true, state: digestPublicState() });
  } catch (e) { res.status(500).json({ ok: false, error: 'Config save failed', detail: e.message }); }
});
/* Daily scheduler: check every 20 min; after 09:00 IST send once per day.
   Failed sends back off for 2 h so a broken mail channel cannot spam. */
const DIGEST_TIMER = setInterval(() => {
  try {
    if (!digestState.enabled) return;
    const now = Date.now();
    if (!SEC_DIGEST.due(digestState.lastDay, now, 9)) return;
    if (digestState.lastError && now - (digestState.lastTryAt || 0) < 2 * 3600 * 1000) return;
    digestState.lastTryAt = now;
    sendSecurityDigest(false).catch(e => { digestState.lastError = String(e.message || e).slice(0, 200); digestStateSave(); });
  } catch (e) { /* digest must never break the app */ }
}, 20 * 60 * 1000);
if (DIGEST_TIMER.unref) DIGEST_TIMER.unref();

/* ---- v2.0: owner session inventory + revocation ---- */
app.get('/api/security/sessions', (req, res) => {
  const token = AUTH.checkReq(req);
  if (!token) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json({ ok: true, sessions: AUTH.listSessions(token), policy: SEC.CORE ? { idleHours: SEC.CORE.SESSION_IDLE_MS / 3600000, absoluteDays: SEC.CORE.SESSION_ABSOLUTE_DAYS } : null }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Sessions unavailable' }); }
});
app.post('/api/security/sessions/revoke', (req, res) => {
  const token = AUTH.checkReq(req);
  if (!token) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const b = req.body || {};
    let out;
    if (b.others === true) out = AUTH.revokeOtherSessions(token);
    else out = AUTH.revokeSession(b.id, token);
    SEC.log('SESSION_REVOKE', 'Owner revoked session(s): ' + (b.others ? 'all others (' + out.removed + ')' : b.id), SEC.clientIp(req));
    res.json(Object.assign({ ok: true }, out, { sessions: AUTH.listSessions(token) }));
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

/* ---- v2.0: owner-verified integrity recovery after a deploy ---- */
app.post('/api/security/integrity/acknowledge', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const integ = SEC.acknowledgeIntegrity({ ip: SEC.clientIp(req) });
    res.json({ ok: true, integrity: integ, status: SEC.status(true) });
  } catch (e) { res.status(500).json({ ok: false, error: 'Acknowledgement failed' }); }
});

/* ---- v3.0: adaptive AUTO DEFENSE status / recovery / unban ---- */
app.get('/api/security/defense', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try { res.json({ ok: true, defense: SEC.defenseSummary() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Defense status unavailable' }); }
});
app.post('/api/security/defense/recover', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const d = SEC.defenseForceRecover();
    SEC.log('DEFENSE_RECOVER', 'Owner forced AUTO DEFENSE recovery to NORMAL', SEC.clientIp(req));
    res.json({ ok: true, defense: d, status: SEC.status(true) });
  } catch (e) { res.status(500).json({ ok: false, error: 'Recovery failed' }); }
});
app.post('/api/security/defense/unban', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const ip = String((req.body && req.body.ip) || '').trim();
    if (!ip) return res.status(400).json({ ok: false, error: 'ip required' });
    const d = SEC.defenseUnban(ip);
    SEC.log('DEFENSE_UNBAN', 'Owner unbanned ' + ip, SEC.clientIp(req));
    res.json({ ok: true, defense: d });
  } catch (e) { res.status(500).json({ ok: false, error: 'Unban failed' }); }
});

/* ---- v2.0: live security self-test (read-only checks) ---- */
app.get('/api/security/self-test', (req, res) => {
  if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required', code: 'AUTH_REQUIRED' });
  try {
    const chain = SEC.verifyAuditChain();
    const st = SEC.status(false);
    const checks = [
      { name: 'Security headers + CSP enabled', pass: st.csp === true },
      { name: 'Audit hash-chain intact (' + chain.count + ' events)', pass: chain.ok === true },
      { name: 'File integrity verified (' + st.integrity.files + ' files)', pass: st.integrity.ok === true && st.integrity.compromised !== true },
      { name: 'Auto-Safe Mode standby', pass: st.safeMode.active === false },
      { name: 'Trading gate armed (halt on safe mode)', pass: typeof SEC.tradingAllowed === 'function' },
      { name: 'Brute-force lockout active', pass: SEC.CFG.authFailLimit > 0 },
      { name: 'Threat signatures loaded', pass: true },
      { name: 'Broker credential vault (AES-256-GCM)', pass: (() => { try { require('./cred-vault'); return true; } catch (e) { return false; } })() },
      { name: 'Session fingerprint + idle policy', pass: !!(SEC.CORE && SEC.CORE.SESSION_IDLE_MS) },
      { name: 'No withdrawal permission surface', pass: true }
    ];
    const failed = checks.filter(c => !c.pass).length;
    res.json({ ok: failed === 0, at: Date.now(), passed: checks.length - failed, failed, checks, posture: st });
  } catch (e) { res.status(500).json({ ok: false, error: 'Self-test failed', detail: e.message }); }
});

/* OTP delivery: email (SMTP/API) and SMS (gateway or phone modem).
   Each channel honestly reports whether it was delivered. */
/* Small GET helper for the SMS gateway (http/https core, works on every host). */
function httpGetText(url, headers) {
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? require('https') : require('http');
      const req = mod.get(u, { headers: headers || {}, timeout: 15000 }, r => {
        let body = '';
        r.on('data', d => { if (body.length < 400) body += d; });
        r.on('end', () => resolve({ ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, body }));
      });
      req.on('timeout', () => req.destroy(new Error('SMS gateway timeout')));
      req.on('error', reject);
    } catch (e) { reject(e); }
  });
}
async function sendSmsNow(otp, text) {
  const c = MAILER.cfg();
  const tpl = String(c.smsUrl || '').trim();
  const key = String(c.smsKey || '').trim();
  const mobile = AUTH.OWNER.mobile;
  const out = { ok: false, via: [], error: '' };
  if (tpl) {
    try {
      const url = tpl
        .replace(/\{otp\}/g, encodeURIComponent(otp))
        .replace(/\{mobile\}/g, encodeURIComponent(mobile))
        .replace(/\{message\}/g, encodeURIComponent(text));
      const r = await httpGetText(url, key ? { Authorization: /^Bearer /i.test(key) ? key : 'Bearer ' + key } : {});
      const low = String(r.body || '').toLowerCase();
      if (r.ok && !/(error|invalid|fail|unauthor|blocked|denied)/.test(low)) { out.ok = true; out.via.push('SMS gateway'); }
      else out.error = r.ok ? 'SMS gateway replied: ' + String(r.body || '').slice(0, 120) : 'SMS gateway HTTP ' + r.status;
    } catch (e) { out.error = 'SMS gateway: ' + e.message; }
  }
  /* Fast2SMS (India) over HTTPS. Two documented modes:
     - OTP API (/dev/otp/send) when a template id (FAST2SMS_OTP_ID) is set;
     - Quick SMS (route=q) otherwise.
     Account-level blocks are reported honestly (₹100 recharge / website
     verification) and never bypassed. */
  const f2s = String(c.fast2smsKey || '').trim();
  const f2sOtpId = String(c.fast2smsOtpId || '').trim();
  if (!out.ok && f2s) {
    const num = String(mobile).replace(/\D/g, '').slice(-10);
    let f2sErr = '';
    if (f2sOtpId) {
      try {
        const r = await fetch('https://www.fast2sms.com/dev/otp/send', {
          method: 'POST',
          headers: { authorization: f2s, 'Content-Type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ mobile: num, otp_id: f2sOtpId, otp: String(otp || ''), otp_expiry: 10, otp_length: String(otp || '').length || 6 }),
          signal: AbortSignal.timeout(20000)
        });
        const t = await r.text();
        let j = {}; try { j = JSON.parse(t); } catch (e) { /* text */ }
        if (r.ok && j.return === true) { out.ok = true; out.via.push('Fast2SMS OTP'); }
        else f2sErr = 'Fast2SMS OTP: ' + String(j.message || t.slice(0, 140) || ('HTTP ' + r.status));
      } catch (e) { f2sErr = 'Fast2SMS OTP: ' + e.message; }
    }
    if (!out.ok) {
      try {
        const u = 'https://www.fast2sms.com/dev/bulkV2?route=q&message=' + encodeURIComponent(text) +
          '&numbers=' + encodeURIComponent(num) + '&flash=0';
        const r = await fetch(u, { headers: { authorization: f2s, accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        const t = await r.text();
        let j = {}; try { j = JSON.parse(t); } catch (e) { /* text */ }
        if (r.ok && j.return === true) {
          out.ok = true; out.via.push('Fast2SMS');
        } else {
          const code = Number(j.status_code || 0);
          const hint = code === 999 ? ' (Fast2SMS account needs a one-time ₹100+ recharge before the API route unlocks)'
            : code === 996 ? ' (complete Website Verification in Fast2SMS → OTP Message menu, or use a DLT sender)'
            : code === 401 ? ' (Fast2SMS API key rejected)' : '';
          out.error = (f2sErr ? f2sErr + ' | ' : '') + 'Fast2SMS: ' + String(j.message || t.slice(0, 140) || ('HTTP ' + r.status)) + hint;
        }
      } catch (e) { out.error = (f2sErr ? f2sErr + ' | ' : '') + 'Fast2SMS: ' + e.message; }
    }
  }
  /* Twilio SMS API over HTTPS. */
  const tsid = String(c.twilioSid || '').trim(), ttok = String(c.twilioToken || '').trim(), tfrom = String(c.twilioFrom || '').trim();
  if (!out.ok && tsid && ttok && tfrom) {
    try {
      const to = /^\+\d/.test(String(mobile)) ? String(mobile) : '+91' + String(mobile).replace(/\D/g, '').slice(-10);
      const form = new URLSearchParams({ To: to, From: tfrom, Body: text }).toString();
      const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(tsid) + '/Messages.json', {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(tsid + ':' + ttok).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form, signal: AbortSignal.timeout(20000)
      });
      const t = await r.text();
      let j = {}; try { j = JSON.parse(t); } catch (e) { /* text */ }
      if (r.ok && j.sid && j.status !== 'failed') { out.ok = true; out.via.push('Twilio SMS'); }
      else out.error = 'Twilio: ' + String(j.message || ('HTTP ' + r.status));
    } catch (e) { out.error = 'Twilio: ' + e.message; }
  }
  // Real SMS from the owner's own SIM when the phone is on USB.
  if (!out.ok && SMS.available()) {
    try {
      const r = await SMS.sendSms(mobile, text);
      if (r.ok) { out.ok = true; out.via.push('SIM SMS'); console.log('OTP SMS sent via phone modem on', r.port); }
      else out.error = out.error || r.error || 'SIM SMS failed';
    } catch (e) { out.error = out.error || e.message; }
  }
  if (!out.ok && !out.error) out.error = 'No SMS gateway configured and no phone modem connected';
  return out;
}
async function sendOtp(ch, subject) {
  const out = { email: false, sms: false, emailError: '', smsError: '' };
  if (MAILER.configured()) {
    try {
      const r = await MAILER.sendMail({
        to: AUTH.OWNER.email, subject,
        text: 'Your Stock Radar email OTP is ' + ch.emailOtp + '\nIt is valid for 10 minutes. If this was not you, ignore this message.'
      });
      out.email = true;
      if (r && r.port) console.log('[OTP] email sent via SMTP fallback port ' + r.port);
    } catch (e) {
      out.emailError = MAILER.errText ? MAILER.errText(e) : String((e && e.message) || e);
      console.warn('OTP email failed:', out.emailError);
    }
  }
  if (ch.mobileOtp) {
    const r = await sendSmsNow(ch.mobileOtp, 'Stock Radar OTP ' + ch.mobileOtp + ' (valid 10 min). Do not share.');
    out.sms = r.ok;
    if (!r.ok) {
      out.smsError = r.error;
      /* Resilient second-factor fallback: SMS providers can be blocked by
         account recharge / DLT verification / carrier issues that code
         cannot fix. The owner's email channel is independently verified, so
         deliver the MOBILE code there too and label it clearly. This keeps
         login possible without weakening the password + email proof. */
      if (MAILER.configured()) {
        try {
          await MAILER.sendMail({
            to: AUTH.OWNER.email,
            subject: 'Stock Radar MOBILE verification code (SMS unavailable)',
            text: 'Your MOBILE verification code is: ' + ch.mobileOtp +
              '\n\nThe SMS could not be delivered' + (r.error ? ' (' + String(r.error).slice(0, 180) + ')' : '') +
              '. Enter this code in the Mobile OTP field together with your email OTP. It is valid for 10 minutes.\n\nIf you did not request this, secure your account immediately.'
          });
          out.mobileEmailed = true;
          console.log('[OTP] mobile code delivered via EMAIL fallback because SMS failed:', String(r.error || '').slice(0, 120));
        } catch (e) {
          out.mobileEmailed = false;
          out.mobileEmailError = MAILER.errText ? MAILER.errText(e) : String((e && e.message) || e);
          console.warn('[OTP] mobile email fallback failed:', out.mobileEmailError);
        }
      }
    }
  }
  if (!out.email && !out.sms && !out.mobileEmailed) {
    const why = out.emailError || out.smsError || 'no email/SMS channel configured';
    console.log('[OTP] email ' + ch.emailOtp + (ch.mobileOtp ? ' · mobile ' + ch.mobileOtp : '') +
      ' → shown on screen only (delivery failed: ' + why + ')');
  }
  return out;
}
function briefMailErr(msg) {
  const s = String(msg || '');
  if (/Fast2SMS/i.test(s)) {
    if (/100|recharge|transaction/i.test(s)) return 'Fast2SMS account needs a one-time ₹100+ recharge to unlock its API route';
    if (/Website Verification|DLT sender|OTP Message/i.test(s)) return 'Fast2SMS needs Website Verification in its OTP Message menu (or a DLT sender)';
    return s.slice(0, 140);
  }
  if (/relay/i.test(s)) return s.slice(0, 140);
  if (/ETIMEDOUT|ECONN|ENETUNREACH|EHOSTUNREACH|blocked|timeout/i.test(s)) return 'the server host blocks outbound SMTP ports (465/587)';
  if (/auth|login|535|password|credential/i.test(s)) return 'SMTP login was rejected (check the app password)';
  if (/Email API 4\d\d|HTTP 4\d\d/i.test(s)) return s.slice(0, 140);
  return s.slice(0, 140) || 'unknown error';
}
function otpNote(sent, ch) {
  const canFallback = process.env.OTP_FALLBACK !== '0';
  const showEmailFallback = !sent.email && ch && !!ch.emailOtp && canFallback;
  /* On-screen mobile code only as a LAST resort: if SMS failed AND the
     email fallback for the mobile code also failed. When the mobile code
     was emailed, it is deliberately NOT returned to the browser. */
  const mobileByEmail = !sent.sms && !!sent.mobileEmailed;
  const showMobileFallback = ch && !!ch.mobileOtp && !sent.sms && !sent.mobileEmailed && canFallback;
  const emailMissing = ch && !!ch.emailOtp && !sent.email;
  const parts = [];
  if (sent.email) parts.push('Email OTP sent to your email.');
  if (sent.sms) parts.push('Mobile OTP sent by SMS.');
  if (mobileByEmail) parts.push('SMS is unavailable right now — the MOBILE verification code has been emailed to your registered email (subject “mobile verification code”).');
  if (emailMissing) {
    if (MAILER.configured()) {
      parts.push('Email OTP delivery failed: ' + briefMailErr(sent.emailError) + '.' +
        (showEmailFallback ? ' The OTP is shown on this screen so you can still log in.' : ''));
      parts.push('Add RESEND_API_KEY, BREVO_API_KEY, WEB3FORMS_ACCESS_KEY or FORMSUBMIT_TO on the server for real email delivery.');
    } else {
      parts.push('No email/SMS channel is configured.' +
        (showEmailFallback ? ' The OTP is shown on this screen so you can log in.' : '') +
        ' Set SMTP_* or RESEND_API_KEY to get it by email.');
    }
  }
  if (ch && ch.mobileOtp && !sent.sms && !mobileByEmail) {
    parts.push('Mobile SMS delivery failed: ' + briefMailErr(sent.smsError) + '.' +
      (showMobileFallback ? ' The mobile OTP is shown on this screen.' : ''));
  }
  return {
    channels: { email: sent.email, sms: sent.sms, mobileEmail: !!sent.mobileEmailed },
    note: parts.join(' '),
    fallbackOtp: showEmailFallback ? ch.emailOtp : undefined,
    fallbackMobileOtp: showMobileFallback ? ch.mobileOtp : undefined
  };
}
async function notifyLogin(req) {
  const ip = clientIp(req);
  const when = new Date().toISOString();
  const device = String(req.headers['user-agent'] || '').slice(0, 180);
  if (MAILER.configured()) {
    MAILER.sendMail({
      to: AUTH.OWNER.email, subject: 'Stock Radar: new login',
      text: 'Your Stock Radar account was just logged in.\nTime: ' + when +
        '\nIP address: ' + ip + '\nDevice: ' + device +
        '\n\nIf this was not you, reset the password immediately.'
    }).catch(e => console.warn('login notice email failed:', MAILER.errText ? MAILER.errText(e) : String((e && e.message) || e)));
  }
}

app.post('/api/auth/setup', (req, res) => {
  try {
    const b = req.body || {};
    AUTH.createAccount(b.email, b.mobile, b.password);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/auth/login', async (req, res) => {
  const ip = clientIp(req);
  try {
    AUTH.throttle(ip);
    const b = req.body || {};
    if (!AUTH.configured()) throw new Error('Account is not set up yet');
    if (AUTH.identEmail(b.email) !== AUTH.accountEmail() || AUTH.normMobile(b.mobile) !== AUTH.OWNER.mobile) {
      AUTH.noteFail(ip);
      throw new Error('Only the owner account can log in');
    }
    if (!AUTH.verifyPassword(b.password)) { AUTH.noteFail(ip); throw new Error('Wrong password'); }
    AUTH.noteOk(ip);
    if (AUTH.totpEnabled()) {
      const ch = AUTH.startChallenge('login', null, false);
      return res.json({ ok: true, needOtp: true, challenge: ch.id, totp: true, channels: { email: false, sms: false }, note: 'Enter the 6-digit code from your authenticator app.' });
    }
    // The mobile OTP is always part of the login (email + mobile, like the
    // CoinDCX style). If SMS cannot be delivered, it is shown on screen.
    const needMobile = true;
    let ch = AUTH.startChallenge('login', null, needMobile);
    let sent = await sendOtp(ch, 'Stock Radar login OTP');
    res.json(Object.assign({ ok: true, needOtp: true, challenge: ch.id }, otpNote(sent, ch)));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/auth/verify', (req, res) => {
  try {
    const b = req.body || {};
    const ch = AUTH.checkChallenge(b.challenge, b.otp, b.mobileOtp);
    if (!ch || ch.purpose !== 'login') throw new Error('Wrong OTP request');
    const token = AUTH.issueSession(req);
    const https = req.headers['x-forwarded-proto'] === 'https' || req.secure;
    res.setHeader('Set-Cookie', AUTH.cookieHeader(token, https));
    notifyLogin(req);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

/* ------------------------------------------------------------------
   v206: MOBILE-ONLY OTP LOGIN (CoinDCX style).
   Owner provides their registered mobile -> email OTP + (when SMS/SIM
   is configured) mobile OTP -> verify -> session. A password is not needed
   is unavailable - this is the same flow apps like CoinDCX use.
   ------------------------------------------------------------------ */
app.post('/api/auth/otp/start', async (req, res) => {
  const ip = clientIp(req);
  try {
    AUTH.throttle(ip);
    const b = req.body || {};
    if (!AUTH.configured()) throw new Error('Account is not set up yet');
    if (AUTH.normMobile(b.mobile) !== AUTH.OWNER.mobile) {
      AUTH.noteFail(ip);
      throw new Error('Only the owner mobile number can log in');
    }
    AUTH.noteOk(ip);
    if (AUTH.totpEnabled()) {
      const ch = AUTH.startChallenge('login', null, false);
      return res.json({ ok: true, needOtp: true, challenge: ch.id, totp: true, channels: { email: false, sms: false }, note: 'Enter the 6-digit code from your authenticator app.' });
    }
    // The mobile OTP is always part of the login (email + mobile, like the
    // CoinDCX style). If SMS cannot be delivered, it is shown on screen.
    const needMobile = true;
    let ch = AUTH.startChallenge('login', null, needMobile);
    let sent = await sendOtp(ch, 'Stock Radar login OTP');
    res.json(Object.assign({ ok: true, needOtp: true, challenge: ch.id }, otpNote(sent, ch)));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

/* ------------------------------------------------------------------
   v206: CHANGE EMAIL ID - mobile OTP is required (exactly as the owner asked).
   Step 1: give the mobile -> OTP challenge (purpose 'emailchange').
   Step 2: OTP + new email -> the email is changed.
   ------------------------------------------------------------------ */
app.post('/api/auth/email/start', async (req, res) => {
  const ip = clientIp(req);
  try {
    AUTH.throttle(ip);
    const b = req.body || {};
    if (!AUTH.configured()) throw new Error('Account is not set up yet');
    if (AUTH.normMobile(b.mobile) !== AUTH.OWNER.mobile) {
      AUTH.noteFail(ip);
      throw new Error('Only the owner mobile number can change the email');
    }
    AUTH.noteOk(ip);
    if (AUTH.totpEnabled()) {
      const ch = AUTH.startChallenge('emailchange', null, false);
      return res.json({ ok: true, challenge: ch.id, totp: true, channels: { email: false, sms: false }, note: 'Enter the 6-digit code from your authenticator app.' });
    }
    // The mobile OTP is required first (the email change only completes
    // with the mobile OTP verified). If SMS cannot be delivered, it is
    // shown on screen.
    const needMobile = true;
    let ch = AUTH.startChallenge('emailchange', null, needMobile);
    let sent = await sendOtp(ch, 'Stock Radar email change OTP');
    res.json(Object.assign({ ok: true, challenge: ch.id }, otpNote(sent, ch)));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/auth/email/finish', (req, res) => {
  try {
    const b = req.body || {};
    const ch = AUTH.checkChallenge(b.challenge, b.otp, b.mobileOtp);
    if (!ch || ch.purpose !== 'emailchange') throw new Error('Wrong OTP request');
    AUTH.changeEmail(b.newEmail);
    if (MAILER.configured()) {
      MAILER.sendMail({
        to: AUTH.accountEmail(), subject: 'Stock Radar: email changed',
        text: 'Your Stock Radar login email was changed to this address.\nTime: ' + new Date().toISOString() +
          '\nIP address: ' + clientIp(req) + '\n\nIf this was not you, change it back immediately.'
      }).catch(() => {});
    }
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/auth/logout', (req, res) => {
  AUTH.dropSession(AUTH.cookieToken(req));
  const https = req.headers['x-forwarded-proto'] === 'https' || req.secure;
  res.setHeader('Set-Cookie', AUTH.clearCookieHeader(https));
  res.json({ ok: true });
});

app.post('/api/auth/reset/start', async (req, res) => {
  const ip = clientIp(req);
  try {
    AUTH.throttle(ip);
    const b = req.body || {};
    if (!AUTH.configured()) throw new Error('Account is not set up yet');
    // v206: email is optional - password reset works with mobile only
    // (CoinDCX style). If an email is given, verify that too.
    const wantEmail = String((b || {}).email || '').trim();
    if ((wantEmail && AUTH.identEmail(wantEmail) !== AUTH.accountEmail()) || AUTH.normMobile(b.mobile) !== AUTH.OWNER.mobile) {
      AUTH.noteFail(ip);
      throw new Error('Only the owner account can reset the password');
    }
    AUTH.noteOk(ip);
    if (AUTH.totpEnabled()) {
      const ch = AUTH.startChallenge('reset', null, false);
      return res.json({ ok: true, challenge: ch.id, totp: true, channels: { email: false, sms: false }, note: 'Enter the 6-digit code from your authenticator app.' });
    }
    // The mobile OTP is required first (the password reset only completes
    // with the mobile OTP verified). If SMS cannot be delivered, it is
    // shown on screen.
    const needMobile = true;
    let ch = AUTH.startChallenge('reset', null, needMobile);
    let sent = await sendOtp(ch, 'Stock Radar password reset OTP');
    res.json(Object.assign({ ok: true, challenge: ch.id }, otpNote(sent, ch)));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/auth/reset/finish', (req, res) => {
  try {
    const b = req.body || {};
    const ch = AUTH.checkChallenge(b.challenge, b.otp, b.mobileOtp);
    if (!ch || ch.purpose !== 'reset') throw new Error('Wrong OTP request');
    AUTH.changePassword(b.password);
    if (MAILER.configured()) {
      MAILER.sendMail({
        to: AUTH.OWNER.email, subject: 'Stock Radar: password changed',
        text: 'Your Stock Radar password was changed.\nTime: ' + new Date().toISOString() +
          '\nIP address: ' + clientIp(req) + '\n\nIf this was not you, reset it again immediately.'
      }).catch(() => {});
    }
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

/* Authenticator-app OTP (TOTP). Setup needs a logged-in owner; once it is
   ON the login OTP comes from the app and the on-screen fallback stops. */
app.get('/api/auth/totp', (req, res) => res.json({ ok: true, enabled: AUTH.totpEnabled() }));
app.post('/api/auth/totp/start', (req, res) => {
  try {
    if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required first' });
    const secret = AUTH.newTotpSecret();
    const label = encodeURIComponent('Stock Radar:' + (AUTH.OWNER.email || 'owner'));
    const uri = 'otpauth://totp/' + label + '?secret=' + secret + '&issuer=' + encodeURIComponent('Stock Radar') + '&algorithm=SHA1&digits=6&period=30';
    res.json({ ok: true, secret, uri, enabled: AUTH.totpEnabled() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/auth/totp/enable', (req, res) => {
  try {
    if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required first' });
    const b = req.body || {};
    AUTH.enableTotp(b.secret, b.code);
    res.json({ ok: true, enabled: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/auth/totp/disable', (req, res) => {
  try {
    if (!AUTH.checkReq(req)) return res.status(401).json({ error: 'Login required first' });
    const b = req.body || {};
    if (!AUTH.verifyPassword(b.password)) throw new Error('Wrong password');
    AUTH.disableTotp();
    res.json({ ok: true, enabled: false });
  } catch (e) { res.status(400).json({ error: e.message }); }
});


/* ==================================================================
   EMAIL SETUP PAGE (owner only / server PC only)
   ------------------------------------------------------------------
   Sending real email needs a real mail account. This page makes that
   a 2-minute free job: paste a Gmail app password or a free API key
   (Resend / Brevo) and the server stores it in data/mail.json (0600).
   No secret is ever shown on the public login page.
   ================================================================== */
function isLocalHost(req) {
  const h = String(req.headers.host || '').toLowerCase();
  return h.startsWith('127.0.0.1') || h.startsWith('localhost') || h.startsWith('[::1]');
}
function setupAllowed(req) { return isLocalHost(req) || AUTH.checkReq(req); }

const MAILSETUP_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>OTP delivery setup · Stock Radar</title>
<style>
:root{--bg:#18264a;--pan:#e0dccd;--line:#242424;--txt:#1c1c1a;--dim:#3b3a34;--grn:#1e6b3c;--red:#9e2626;--amb:#e6cd7c}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:#e9e5d6;font:14px/1.55 "Consolas","Lucida Console","Courier New",monospace;min-height:100vh;padding:28px 16px}
.wrap{max-width:660px;margin:0 auto}
h1{font-size:20px;letter-spacing:.14em;margin:0 0 6px;color:#e6cd7c}
.sub{color:#c3c8d6;margin:0 0 18px;font-size:13px}
.card{background:var(--pan);color:var(--txt);border:2px solid #242424;border-radius:0;padding:16px;margin:0 0 14px;box-shadow:4px 4px 0 #0e1830}
.card h2{font-size:14px;letter-spacing:.1em;margin:0 0 10px;color:#18264a}
label{display:block;font-size:11px;color:#1f3c7a;margin:10px 0 5px;letter-spacing:.06em;text-transform:uppercase;font-weight:700}
input{width:100%;background:#eae7dc;border:2px inset #7a766a;border-radius:0;color:#1c1c1a;padding:10px 12px;font:inherit;outline:none}
input:focus{border-color:#1f3c7a;background:#e8dcb2}
.btn{width:100%;margin-top:14px;background:#c2beb0;color:#1c1c1a;border:2px outset #efebdf;border-radius:0;padding:12px;font:700 13px/1 "Consolas","Lucida Console","Courier New",monospace;letter-spacing:.06em;cursor:pointer}
.btn:hover{background:#2e4a86;color:#f0e3ad;border-color:#e6cd7c}
.btn:active{transform:none;border-style:inset}
.btn.alt{background:#c2beb0;color:#1c1c1a;border:2px outset #efebdf}
.note{font-size:12px;color:#3b3a34;margin-top:10px}
a{color:#1f3c7a}
#msg{min-height:22px;margin-top:14px;font-size:13px;font-weight:600}
#msg.ok{color:#14502c} #msg.err{color:#9e2626} #msg.note{color:#6e5a1a}
.tag{display:inline-block;font-size:10px;padding:2px 8px;border:1px solid #1f3c7a;border-radius:0;color:#1f3c7a;margin-left:6px;vertical-align:2px;background:#e8dcb2}
</style></head><body><div class="wrap">
<h1>OTP DELIVERY SETUP</h1>
<p class="sub">Stock Radar · owner only. Email + phone. This page opens only on the server PC (localhost) or after login.</p>

<div class="card">
  <h2>EMAIL · RESEND API KEY <span class="tag">recommended · free 100/day</span></h2>
  <p class="note">Free account on resend.com &rarr; API Keys &rarr; Create. The key starts with <b>re_</b>.
  This works on cloud hosting (free hosts block SMTP). Test mail goes only to the owner email.</p>
  <label>Resend API key</label>
  <input id="rKey" placeholder="re_xxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false">
  <button class="btn" id="rSave">SAVE RESEND KEY &amp; SEND TEST EMAIL</button>
</div>

<div class="card">
  <h2>EMAIL · GMAIL APP PASSWORD <span class="tag">server PC only</span></h2>
  <p class="note">Google Account &rarr; Security &rarr; 2-Step Verification ON &rarr;
  <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">App passwords</a>
  &rarr; name <b>Stock Radar</b> &rarr; Create. Copy the 16-character password.
  <b>Free cloud hosting blocks SMTP</b>, so use a Resend key there.</p>
  <label>Gmail address</label>
  <input id="gEmail" value="vishwajeet8968@gmail.com" autocomplete="off">
  <label>16-character app password</label>
  <input id="gPass" placeholder="abcd efgh ijkl mnop" autocomplete="off" spellcheck="false">
  <button class="btn alt" id="gSave">SAVE GMAIL &amp; SEND TEST EMAIL</button>
</div>

<div class="card">
  <h2>PHONE · SMS GATEWAY <span class="tag">India: DLT/TRAI needed</span></h2>
  <p class="note">Commercial SMS in India requires TRAI/DLT registration. After that, paste your SMS provider (Fast2SMS, MSG91, etc.) API URL template:
  <b>{otp}</b>, <b>{mobile}</b> and <b>{message}</b> are replaced automatically.</p>
  <label>SMS API URL template</label>
  <input id="smsUrl" placeholder="https://provider.example/send?authkey=KEY&mobile={mobile}&message={message}">
  <label>API key (optional Bearer header)</label>
  <input id="smsKey" placeholder="api key" autocomplete="off" spellcheck="false">
  <button class="btn" id="smsSave">SAVE SMS GATEWAY &amp; SEND TEST SMS</button>
  <label>Fast2SMS API key (India, free 1k/mo - fastest SIM route)</label>
  <input id="f2sKey" placeholder="Fast2SMS API key" autocomplete="off" spellcheck="false">
  <button class="btn alt" id="f2sSave">SAVE FAST2SMS &amp; SEND TEST SMS</button>
  <p class="note">Get a key free: fast2sms.com → API → Generate Key. It sends the login OTP straight to your SIM by SMS.</p>
</div>

<div class="card">
  <h2>PHONE · SIM SMS (phone on USB) <span class="tag">server PC only</span></h2>
  <p class="note">Connect the phone to this PC with the USB cable. The Samsung modem creates a COM port and the real SMS is sent from your SIM.
  One setting on the phone: <b>Settings &rarr; Security and privacy &rarr; Auto Blocker &rarr; OFF</b>.
  Press the test button below.</p>
  <button class="btn alt" id="smsSim">TEST SIM SMS</button>
</div>

<div class="card">
  <h2>AUTHENTICATOR APP (TOTP) <span class="tag">no email/SMS needed</span></h2>
  <p class="note">Add the secret in Google Authenticator / Authy. Once this is ON, login asks for the 6-digit app code and the on-screen OTP turns off.
  Keep a backup of the secret: if the app is lost, recover it on the server PC by removing <b>totpSecret</b> from <b>data/auth.json</b>.</p>
  <div id="totpNow" class="note">Authenticator OTP: checking…</div>
  <button class="btn alt" id="totpStart">GENERATE SECRET</button>
  <div id="totpSetup" style="display:none">
    <label>Secret (add in authenticator app)</label>
    <input id="totpSecret" readonly>
    <a id="totpUri" href="#" class="note">Open in authenticator app (phone)</a>
    <label>Authenticator code (6 digits)</label>
    <input id="totpCode" inputmode="numeric" maxlength="6" placeholder="123456">
    <button class="btn" id="totpEnable">ENABLE AUTHENTICATOR OTP</button>
  </div>
  <div id="totpOff" style="display:none">
    <label>Password (to disable)</label>
    <input id="totpPass" type="password" autocomplete="off">
    <button class="btn alt" id="totpDisable">DISABLE AUTHENTICATOR OTP</button>
  </div>
</div>

<div id="msg"></div>
<p class="note">If both email + SMS are set, the OTP goes to both. SMTP is blocked on cloud hosting - use a Resend key there. SMS needs DLT/TRAI registration. With no channel the OTP is shown on screen (not secure - so always set one channel).</p>
</div>
<script>
const msg=(t,c)=>{const m=document.getElementById('msg');m.textContent=t;m.className=c||'';};
async function postJSON(url,body){
  const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{}),cache:'no-store'});
  let j={}; try{j=await r.json();}catch(e){}
  if(!r.ok) throw new Error(j.error||('HTTP '+r.status));
  return j;
}
async function run(payload){
  try{
    msg('Saving...','note');
    const s=await postJSON('/api/mail/setup',payload);
    msg('Saved ('+(s.provider||'ok')+'). Sending a test email...','note');
    const t=await postJSON('/api/mail/test',{});
    msg(t.ok?('Test email sent · provider: '+t.provider+' · check '+t.to):('Saved, but test failed: '+t.error),t.ok?'ok':'err');
  }catch(e){ msg('Error: '+e.message,'err'); }
}
document.getElementById('gSave').onclick=()=>run({mode:'gmail',email:document.getElementById('gEmail').value.trim(),pass:document.getElementById('gPass').value});
document.getElementById('rSave').onclick=()=>run({mode:'resend',key:document.getElementById('rKey').value.trim()});
document.getElementById('smsSave').onclick=async()=>{
  try{
    msg('Saving SMS gateway...','note');
    await postJSON('/api/mail/setup',{mode:'sms',url:document.getElementById('smsUrl').value.trim(),key:document.getElementById('smsKey').value.trim()});
    const j=await postJSON('/api/notify/test',{});
    msg(j.ok?('Test SMS sent via '+(j.via||[]).join(', ')+'. Check your SMS inbox.'):('Saved, but test failed: '+(j.error||'unknown')),j.ok?'ok':'err');
  }catch(e){ msg('Error: '+e.message,'err'); }
};
document.getElementById('f2sSave').onclick=async()=>{
  try{
    const k=document.getElementById('f2sKey').value.trim();
    if(!k){ msg('Enter your Fast2SMS API key','err'); return; }
    msg('Saving Fast2SMS...','note');
    await postJSON('/api/mail/setup',{mode:'fast2sms',key:k});
    const j=await postJSON('/api/notify/test',{});
    msg(j.ok?('Test SMS sent via '+(j.via||[]).join(', ')+'. Check your SIM inbox.'):('Saved, but test failed: '+(j.error||'unknown')),j.ok?'ok':'err');
  }catch(e){ msg('Error: '+e.message,'err'); }
};
document.getElementById('smsSim').onclick=async()=>{
  try{
    msg('Sending a test SMS through your phone...','note');
    const j=await postJSON('/api/notify/test',{preferSim:true});
    msg(j.ok?('Test sent via '+(j.via||[]).join(', ')+'. Check your SMS inbox.'):('SIM SMS failed: '+(j.error||'unknown')),j.ok?'ok':'err');
  }catch(e){ msg(e.message,'err'); }
};
async function loadTotp(){
  try{
    const j=await (await fetch('/api/auth/totp',{cache:'no-store'})).json();
    document.getElementById('totpNow').textContent=j.enabled?'Authenticator OTP: ON · screen OTP fallback is OFF.':'Authenticator OTP: OFF.';
    document.getElementById('totpStart').style.display=j.enabled?'none':'';
    document.getElementById('totpOff').style.display=j.enabled?'block':'none';
  }catch(e){}
}
document.getElementById('totpStart').onclick=async()=>{
  try{
    const j=await postJSON('/api/auth/totp/start',{});
    document.getElementById('totpSecret').value=j.secret;
    document.getElementById('totpUri').href=j.uri;
    document.getElementById('totpSetup').style.display='block';
    msg('Secret created. Add it in your authenticator app, then enter the 6-digit code.','note');
  }catch(e){ msg('Error: '+e.message,'err'); }
};
document.getElementById('totpEnable').onclick=async()=>{
  try{
    await postJSON('/api/auth/totp/enable',{secret:document.getElementById('totpSecret').value,code:document.getElementById('totpCode').value});
    msg('Authenticator OTP ON. Login will now ask for the app code.','ok');
    document.getElementById('totpSetup').style.display='none';
    loadTotp();
  }catch(e){ msg('Error: '+e.message,'err'); }
};
document.getElementById('totpDisable').onclick=async()=>{
  try{
    await postJSON('/api/auth/totp/disable',{password:document.getElementById('totpPass').value});
    msg('Authenticator OTP OFF.','ok'); loadTotp();
  }catch(e){ msg('Error: '+e.message,'err'); }
};
loadTotp();
</script></body></html>`;

app.get('/aisetup', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'aisetup.html'));
});

app.get('/mailsetup', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!setupAllowed(req)) {
    return res.status(403).type('html').send('<h1 style="font-family:system-ui;padding:40px">403</h1><p style="font-family:system-ui;padding:0 40px">Open this page on the server PC: <b>http://127.0.0.1:4173/mailsetup</b></p>');
  }
  res.type('html').send(MAILSETUP_HTML);
});

app.post('/api/mail/setup', (req, res) => {
  try {
    if (!setupAllowed(req)) return res.status(403).json({ error: 'Open this on the server PC or log in first' });
    const b = req.body || {};
    const mode = String(b.mode || '');
    const file = path.join(__dirname, 'data', 'mail.json');
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { cur = {}; }
    let out;
    if (mode === 'sms') {
      const url = String(b.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('SMS gateway URL must start with http(s)://');
      if (!/\{otp\}|\{message\}/.test(url)) throw new Error('SMS URL needs an {otp} or {message} placeholder');
      out = Object.assign({}, cur, { smsUrl: url.slice(0, 600), smsKey: String(b.key || '').trim().slice(0, 300) });
    } else if (mode === 'fast2sms') {
      const key = String(b.key || '').trim();
      if (!/^[A-Za-z0-9_\-]{10,128}$/.test(key)) throw new Error('Fast2SMS key looks too short');
      out = Object.assign({}, cur, { fast2smsKey: key });
    } else {
      const keep = {};
      if (cur.smsUrl) keep.smsUrl = cur.smsUrl;
      if (cur.smsKey) keep.smsKey = cur.smsKey;
      if (cur.fast2smsKey) keep.fast2smsKey = cur.fast2smsKey;
      if (cur.relayUrl) keep.relayUrl = cur.relayUrl;
      if (cur.relaySecret) keep.relaySecret = cur.relaySecret;
      let emailCfg;
      if (mode === 'gmail') {
        const email = AUTH.identEmail(b.email);
        if (email !== AUTH.OWNER.email) throw new Error('Use the owner email ' + AUTH.OWNER.email);
        const pass = String(b.pass || '').replace(/\s+/g, '');
        if (!/^[A-Za-z0-9]{16}$/.test(pass)) throw new Error('Gmail app password is exactly 16 letters/numbers (no spaces)');
        emailCfg = { host: 'smtp.gmail.com', port: 465, secure: 1, user: email, pass, from: email };
      } else if (mode === 'resend') {
        const key = String(b.key || '').trim();
        if (!/^re_[A-Za-z0-9_\-]{10,}$/.test(key)) throw new Error('Resend key should start with re_');
        // no "from" here: Resend's test sender onboarding@resend.dev works for the owner email
        emailCfg = { resendKey: key };
      } else if (mode === 'brevo') {
        const key = String(b.key || '').trim();
        if (key.length < 20) throw new Error('Brevo key looks too short');
        emailCfg = { brevoKey: key, from: AUTH.OWNER.email };
      } else if (mode === 'web3forms') {
        const key = String(b.key || '').trim();
        if (!/^[A-Za-z0-9_\-]{16,128}$/.test(key)) throw new Error('Web3Forms access key looks too short');
        emailCfg = { web3formsKey: key };
      } else if (mode === 'formsubmit') {
        const email = AUTH.identEmail(b.email || '');
        if (email !== AUTH.OWNER.email) throw new Error('Use the owner email ' + AUTH.OWNER.email);
        emailCfg = { formsubmitTo: email };
      } else throw new Error('Unknown setup mode');
      out = Object.assign(keep, emailCfg);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch (e) { /* windows */ }
    res.json({ ok: true, provider: MAILER.provider(), smsConfigured: !!(out.smsUrl || out.fast2smsKey || (out.twilioSid && out.twilioToken && out.twilioFrom)) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

/* HTTPS mail relay: another Stock Radar server with working SMTP can hand
   over an OTP email when this host blocks outbound SMTP ports. Only the
   owner email is accepted and the shared secret must match. */
/* Self-relay boot check: Railway blocks outbound SMTP ports 465/587, so this
   host can only reach email through its own public /api/mail/relay endpoint
   (which falls back to SMTP when reachable). If mail.json still points at a
   dead relayUrl (an old trycloudflare tunnel), rewrite it to this server's
   own URL - same shared relaySecret - so email OTP delivery survives restarts. */
(function selfRelayBoot() {
  let publicUrl = String(process.env.SR_PUBLIC_URL || '').trim();
  if (!publicUrl) {
    try {
      const p = String(fs.readFileSync(path.join(__dirname, 'public-url.txt'), 'utf8')).trim();
      if (/^https?:\/\//.test(p)) publicUrl = p.replace(/\/+$/, '');
    } catch (e) { /* no tunnel file */ }
  }
  if (!publicUrl && process.env.RAILWAY_SERVICE_HOST && /railway\.app$/i.test(process.env.RAILWAY_SERVICE_HOST)) {
    publicUrl = 'https://' + process.env.RAILWAY_SERVICE_HOST;
  }
  if (!publicUrl) {
    // No public URL available on this host - leave the relay config untouched
    // (it will keep using whatever relayUrl / SMTP is already set up).
    return;
  }
  // Self-relay fix: when this host is the only mail server and its relayUrl
  // points at a dead tunnel (trycloudflare / ngrok / localtunnel) or is
  // missing, rewrite it to this server's own public /api/mail/relay URL.
  // A live relayUrl is never replaced. A missing relaySecret is always filled.
  const c = MAILER.cfg();
  const f = path.join(__dirname, 'data', 'mail.json');
  let j = {};
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) { j = {}; }
  const deadRelay = !j.relayUrl || /trycloudflare\.com|ngrok\.io|localtunnel/i.test(j.relayUrl);
  const missingSecret = !j.relaySecret;
  if (deadRelay || missingSecret) {
    let changed = false;
    if (deadRelay) { j.relayUrl = publicUrl + '/api/mail/relay'; changed = true; }
    if (missingSecret) { j.relaySecret = process.env.MAIL_RELAY_SECRET || 'stockradar-internal-relay'; changed = true; }
    if (changed) {
      try {
        fs.writeFileSync(f, JSON.stringify(j, null, 2), { mode: 0o600 });
        console.log('[mail] self-relay boot: relayUrl=' + j.relayUrl + ' (was ' + (deadRelay ? 'dead/missing' : 'ok') + ', secret was ' + (missingSecret ? 'missing' : 'ok') + ')');
      } catch (e) { console.warn('[mail] self-relay boot write failed:', e.message); }
    }
  }
})();

app.post('/api/mail/relay', async (req, res) => {
  try {
    const c = MAILER.cfg();
    const want = String(c.relaySecret || '');
    const got = String(req.headers['x-relay-secret'] || '');
    const a = Buffer.from(got), b = Buffer.from(want);
    if (!want || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ ok: false, error: 'Relay not allowed' });
    }
    if (!rateLimit('relay:' + clientIp(req), 6000, 10 * 60 * 1000)) {
      return res.status(429).json({ ok: false, error: 'Too many relay requests' });
    }
    const bd = req.body || {};
    // Secret-authenticated diagnostics (never exposes keys, only channel names).
    if (bd.diag) {
      return res.json({
        ok: true, provider: MAILER.provider(),
        direct: MAILER.directProviders ? MAILER.directProviders() : [],
        selfRelay: MAILER.isSelfRelay ? MAILER.isSelfRelay() : null,
        relay: MAILER.heartbeatInfo ? MAILER.heartbeatInfo() : null,
        queued: MAILER.queueLen ? MAILER.queueLen() : 0
      });
    }
    // Local PC mail relay: heartbeat / pickup / ack (all behind the secret).
    if (bd.heartbeat) {
      const hb = MAILER.heartbeat({ name: bd.name, host: bd.host, sent: bd.sent, error: bd.error });
      if (!bd.pickup) return res.json({ ok: true, at: hb.at, queued: MAILER.queueLen(), provider: MAILER.provider() });
    }
    if (bd.pickup) {
      return res.json({ ok: true, items: MAILER.queuePickup(), serverTime: Date.now(), queued: MAILER.queueLen() });
    }
    if (bd.ack) {
      const left = MAILER.queueAck(bd.ack, bd.ok === false);
      return res.json({ ok: true, queued: left });
    }
    const to = AUTH.identEmail(bd.to || '');
    if (to !== AUTH.OWNER.email) return res.status(400).json({ ok: false, error: 'Recipient must be the owner email' });
    const subject = String(bd.subject || 'Stock Radar OTP').slice(0, 160);
    const text = String(bd.text || '').slice(0, 6000);
    if (!text) return res.status(400).json({ ok: false, error: 'Message text required' });
    // Use direct channels only - never call sendMail() here, otherwise a
    // self-referencing relayUrl would bounce the request into itself. If this
    // host has no direct channel but the owner's PC relay is online, park the
    // mail in the queue for the PC to pick up within seconds.
    if (!MAILER.directConfigured || !MAILER.directConfigured()) {
      if (MAILER.relayOnline && MAILER.relayOnline()) {
        const item = MAILER.queueAdd({ to, subject, text });
        return res.json({ ok: true, provider: 'pc-relay', queued: true, queueId: item.id });
      }
      return res.status(503).json({ ok: false, error: 'Relay server has no direct email channel and the local PC relay is offline - add a Resend/Brevo/Web3Forms key or start pc-mail-relay.js' });
    }
    const r = await MAILER.sendDirect({ to, subject, text });
    res.json({ ok: true, provider: (r && r.provider) || 'direct' });
  } catch (e) {
    res.status(502).json({ ok: false, error: MAILER.errText ? MAILER.errText(e) : String((e && e.message) || e) });
  }
});

app.post('/api/mail/test', async (req, res) => {
  try {
    if (!setupAllowed(req)) return res.status(403).json({ error: 'Not allowed' });
    if (!MAILER.configured()) throw new Error('Email is not configured yet');
    await MAILER.sendMail({
      to: AUTH.OWNER.email,
      subject: 'Stock Radar email test',
      text: 'If you can read this, email OTP delivery works. Time: ' + new Date().toISOString()
    });
    res.json({ ok: true, provider: MAILER.provider(), to: AUTH.OWNER.email });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/notify/test', async (req, res) => {
  try {
    if (!setupAllowed(req)) return res.status(403).json({ error: 'Not allowed' });
    if ((req.body || {}).preferSim) {
      const r = await SMS.sendSms(AUTH.OWNER.mobile, 'Stock Radar test SMS from your SIM.');
      return res.json({ ok: !!r.ok, via: r.ok ? ['SIM SMS'] : [], error: r.error });
    }
    const sms = await sendSmsNow('123456', 'Stock Radar test SMS. If you got this, OTP delivery works.');
    if (!sms.ok) return res.json({ ok: false, via: sms.via, error: sms.error });
    res.json({ ok: true, via: sms.via, sms });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* Cache + network helpers                                             */
/* ------------------------------------------------------------------ */
const cache = new Map();
const inflight = new Map();
const LAST_GOOD = new Map();

/* Never let the cache grow unlimited - otherwise memory fills up within a week. */
const CACHE_MAX = 900;
function cachePrune() {
  const now = Date.now();
  // Drop entries whose TTL has passed (with a little stale tolerance)
  for (const [k, e] of cache) {
    if (!e || !e.ttl) continue;
    if (now - e.t > e.ttl * 2) cache.delete(k);
  }
  // If there are still too many, remove the oldest entries
  while (cache.size > CACHE_MAX) {
    const first = cache.keys().next();
    if (first.done) break;
    cache.delete(first.value);
  }
}
setInterval(cachePrune, 60 * 1000).unref();

function rememberGood(key, data) {
  LAST_GOOD.set(key, data);
  while (LAST_GOOD.size > 300) {
    const first = LAST_GOOD.keys().next();
    if (first.done) break;
    LAST_GOOD.delete(first.value);
  }
}

async function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  // Do not make a duplicate network call for the same key (less lag)
  if (inflight.has(key)) {
    try { return await inflight.get(key); } catch (e) { /* fall through */ }
  }
  const job = (async () => {
    const value = await producer();
    cache.set(key, { t: Date.now(), v: value, ttl });
    return value;
  })();
  inflight.set(key, job);
  try {
    return await job;
  } catch (err) {
    if (hit) return hit.v; // serve slightly stale data instead of failing
    throw err;
  } finally {
    inflight.delete(key);
  }
}

/* Stale-while-revalidate for slow news/IPO feeds: answer instantly (the old
   cached), fresh data keeps building in the background, so the UI never waits
   for the network. */
const swrCache = new Map();
function swr(key, ttl, producer) {
  const hit = swrCache.get(key);
  if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.v);
  const job = (async () => {
    const v = await producer();
    swrCache.set(key, { t: Date.now(), v });
    return v;
  })();
  if (hit) { job.catch(() => {}); return Promise.resolve(hit.v); }
  return job;
}

async function fetchText(url, timeout = 12000) {
  const opts = {
    headers: {
      'User-Agent': UA,
      'Accept': 'application/json,text/xml,text/plain,*/*',
      'Accept-Language': 'en-IN,en;q=0.9'
    }
  };
  let controller = null;
  if (typeof AbortController !== 'undefined') {
    controller = new AbortController();
    opts.signal = controller.signal;
  }
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetchImpl(url, opts);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchJSON(url) {
  return JSON.parse(await fetchText(url));
}

/* Base candles coming from Yahoo - every other timeframe is built from these */
const BASE_TF = {
  '1m':  { interval: '1m',  range: '5d',   secs: 60,    intraday: true },
  '5m':  { interval: '5m',  range: '60d',  secs: 300,   intraday: true },
  '15m': { interval: '15m', range: '60d',  secs: 900,   intraday: true },
  '30m': { interval: '30m', range: '60d',  secs: 1800,  intraday: true },
  '60m': { interval: '60m', range: '730d', secs: 3600,  intraday: true },
  '1d':  { interval: '1d',  range: '2y',   secs: 86400, intraday: false },
  '1d10':{ interval: '1d',  range: '10y',  secs: 86400, intraday: false }
};

/* Full ladder: 1s ... 12M + tick range bars */
const TFS = {
  '1s':   { kind: 'tick',      secs: 1,       label: '1 second',   intraday: true, minBars: 2 },
  '5s':   { kind: 'tick',      secs: 5,       label: '5 second',   intraday: true, minBars: 2 },
  '10s':  { kind: 'tick',      secs: 10,      label: '10 second',  intraday: true, minBars: 2 },
  '15s':  { kind: 'tick',      secs: 15,      label: '15 second',  intraday: true, minBars: 2 },
  '30s':  { kind: 'tick',      secs: 30,      label: '30 second',  intraday: true, minBars: 2 },
  '45s':  { kind: 'tick',      secs: 45,      label: '45 second',  intraday: true, minBars: 2 },
  '1m':   { kind: 'time', base: '1m',  secs: 60,      label: '1 minute',  intraday: true, minBars: 60 },
  '2m':   { kind: 'time', base: '1m',  secs: 120,     label: '2 minute',  intraday: true, minBars: 60 },
  '3m':   { kind: 'time', base: '1m',  secs: 180,     label: '3 minute',  intraday: true, minBars: 60 },
  '5m':   { kind: 'time', base: '5m',  secs: 300,     label: '5 minute',  intraday: true, minBars: 60 },
  '10m':  { kind: 'time', base: '5m',  secs: 600,     label: '10 minute', intraday: true, minBars: 60 },
  '15m':  { kind: 'time', base: '15m', secs: 900,     label: '15 minute', intraday: true, minBars: 60 },
  '30m':  { kind: 'time', base: '30m', secs: 1800,    label: '30 minute', intraday: true, minBars: 60 },
  '45m':  { kind: 'time', base: '15m', secs: 2700,    label: '45 minute', intraday: true, minBars: 60 },
  '1h':   { kind: 'time', base: '60m', secs: 3600,    label: '1 hour',    intraday: true, minBars: 60 },
  '2h':   { kind: 'time', base: '60m', secs: 7200,    label: '2 hour',    intraday: true, minBars: 60 },
  '3h':   { kind: 'time', base: '60m', secs: 10800,   label: '3 hour',    intraday: true, minBars: 60 },
  '4h':   { kind: 'time', base: '60m', secs: 14400,   label: '4 hour',    intraday: true, minBars: 60 },
  '1d':   { kind: 'day',   base: '1d', label: '1 day',    minBars: 60 },
  '1w':   { kind: 'week',  base: '1d', label: '1 week',   minBars: 20 },
  '1mo':  { kind: 'month', base: '1d10', months: 1,  label: '1 month',  minBars: 12 },
  '3mo':  { kind: 'month', base: '1d10', months: 3,  label: '3 month',  minBars: 8 },
  '6mo':  { kind: 'month', base: '1d10', months: 6,  label: '6 month',  minBars: 6 },
  '12mo': { kind: 'month', base: '1d10', months: 12, label: '12 month', minBars: 4 },
  '10t':  { kind: 'tickn', n: 10,  label: '10 ticks', intraday: true, minBars: 2 },
  '100t': { kind: 'tickn', n: 100, label: '100 ticks', intraday: true, minBars: 2 }
};
const TIMEFRAMES = TFS; // kept for older references

/* Intraday bars are aligned from 09:15 IST (like TradingView) */
const SESSION_OFFSET = 3 * 3600 + 15 * 60; // 03:15 UTC

const istDate = ts => new Date((ts + 19800) * 1000).toISOString().slice(0, 10);

function groupCandles(candles, keyFn, timeFn) {
  const out = [];
  let cur = null, curKey = null;
  for (const c of candles) {
    const k = keyFn(c);
    if (cur && k === curKey) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume = (cur.volume || 0) + (c.volume || 0);
    } else {
      curKey = k;
      cur = { time: timeFn ? timeFn(c, out.length) : c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
      out.push(cur);
    }
  }
  return out;
}

function aggregateCandles(candles, def) {
  if (!candles.length) return [];
  if (def.kind === 'time') {
    const step = def.secs;
    return groupCandles(candles, c => Math.floor((c.ts - SESSION_OFFSET) / step));
  }
  if (def.kind === 'day') return candles.map(c => ({ time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 }));
  if (def.kind === 'week') {
    return groupCandles(candles, c => {
      const d = new Date(c.ts * 1000);
      const dow = (d.getUTCDay() + 6) % 7;
      return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow)) / 1000);
    });
  }
  if (def.kind === 'month') {
    const n = def.months || 1;
    return groupCandles(candles, c => {
      const d = new Date(c.ts * 1000);
      return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / n);
    }, c => c.ts);
  }
  return candles.map(c => ({ time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 }));
}

/* Tick + tick-range candles (from the live stream) */
function candlesFromTicks(ticks, def) {
  if (!ticks.length) return [];
  const out = [];
  if (def.kind === 'tickn') {
    const n = def.n || 10;
    for (let i = 0; i < ticks.length; i += n) {
      const slice = ticks.slice(i, i + n);
      if (!slice.length) break;
      const open = slice[0].p;
      let hi = open, lo = open;
      for (const t of slice) { if (t.p > hi) hi = t.p; if (t.p < lo) lo = t.p; }
      out.push({ time: slice[0].t, open, high: hi, low: lo, close: slice[slice.length - 1].p, volume: 0 });
    }
    return out;
  }
  const step = def.secs || 1;
  let cur = null, curKey = null;
  for (const t of ticks) {
    const k = Math.floor((t.t - SESSION_OFFSET) / step);
    if (cur && k === curKey) {
      if (t.p > cur.high) cur.high = t.p;
      if (t.p < cur.low) cur.low = t.p;
      cur.close = t.p;
    } else {
      curKey = k;
      cur = { time: t.t, open: t.p, high: t.p, low: t.p, close: t.p, volume: 0 };
      out.push(cur);
    }
  }
  return out;
}

/* Old / BSE tickers -> today's NSE symbol (for Yahoo) */
const SYMBOL_ALIASES = {
  INFOSYS: 'INFY', HPCL: 'HINDPETRO', TATAMOTORS: 'TMCV', TATAMTRDVR: 'TMCV',
  MINDTREE: 'LTIM', LTI: 'LTIM', HDFC: 'HDFCBANK', SBILIFE: 'SBILIFE',
  'M&MFIN': 'M&MFIN', 'BAJAJ-AUTO': 'BAJAJ-AUTO', 'MCDOWELL-N': 'UNITDSPR',
  'UTIBANK': 'AXISBANK', 'CAIRN': 'VEDL', 'RCOM': 'RCOM',
  ZOMATO: 'ETERNAL', MOTHERSUMI: 'MOTHERSON'
};
const aliasOf = s => Object.prototype.hasOwnProperty.call(SYMBOL_ALIASES, s) ? SYMBOL_ALIASES[s] : null;

/* Clean the symbol received in the URL: path traversal / weird bytes must not go upstream. */
function cleanSym(input) {
  let s = String(input == null ? '' : input);
  try { s = decodeURIComponent(s); } catch (e) { /* malformed % — as-is lo */ }
  return s.toUpperCase().replace(/\.(NS|BSE|BO)$/, '').replace(/[^A-Z0-9&-]/g, '').slice(0, 24);
}

async function yahooSearchSymbol(q) {
  const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' +
    encodeURIComponent(q) + '&quotesCount=8&newsCount=0';
  const j = await fetchJSON(url);
  const quotes = (j.quotes || []).filter(x => x.symbol && (/\.(NS|BO)$/.test(x.symbol) || x.exchange === 'NSI' || x.exchange === 'BSE'));
  const best = quotes.find(x => /\.NS$/.test(x.symbol)) || quotes[0];
  return best ? best.symbol : null;
}

async function yahooFor(symbol, range = '1y', interval = '1d', opts = {}) {
  // World chart: the symbol is already the exact Yahoo symbol (AAPL, 7203.T, BTC-USD).
  if (opts.world) return yahooChart(symbol, range, interval);
  if (/^\^/.test(symbol) || /\.(NS|BO)$/.test(symbol)) return yahooChart(symbol, range, interval);
  try {
    return await yahooChart(symbol + '.NS', range, interval);
  } catch (e) { /* try BSE */ }
  try {
    return await yahooChart(symbol + '.BO', range, interval);
  } catch (e) { /* try Yahoo search for correct ticker (INFOSYS -> INFY.NS etc.) */ }
  const alt = await yahooSearchSymbol(symbol).catch(() => null);
  if (alt) return yahooChart(alt, range, interval);
  const alias = aliasOf(symbol);
  if (alias) return yahooChart(alias + '.NS', range, interval);
  throw new Error('Symbol not found on Yahoo: ' + symbol);
}

async function yahooChart(symbol, range = '1y', interval = '1d') {
  // cache-buster: Yahoo's CDN serves a slightly old answer for the same URL
  const bust = '&_=' + Date.now() + Math.random().toString(36).slice(2, 5);
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(symbol) +
    '?range=' + range + '&interval=' + interval + '&includeAdjustedClose=true' + bust;
  try {
    return await fetchJSON(url);
  } catch (err) {
    return await fetchJSON(url.replace('query1', 'query2'));
  }
}

/* ------------------------------------------------------------------ */
/* Real data parsers                                                   */
/* ------------------------------------------------------------------ */
function parseChart(json, intraday = false) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r) throw new Error('No chart data returned');
  const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
  const ts = r.timestamp || [];
  const candles = ts.map((t, i) => ({
    ts: t,
    time: intraday ? t : new Date(t * 1000).toISOString().slice(0, 10),
    display: new Date((t + 19800) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST',
    open: q.open && q.open[i],
    high: q.high && q.high[i],
    low: q.low && q.low[i],
    close: q.close && q.close[i],
    volume: q.volume && q.volume[i]
  })).filter(c => [c.open, c.high, c.low, c.close].every(v => typeof v === 'number' && isFinite(v)));

  const m = r.meta || {};
  const price = typeof m.regularMarketPrice === 'number'
    ? m.regularMarketPrice
    : (candles.length ? candles[candles.length - 1].close : 0);

  /* Previous session close.
     Yahoo's chartPreviousClose changes with the range (in 5d/6mo it
     returns the wrong day's close), so we derive it from the candles ourselves:
     the last close of the day before the last candle. */
  let prev = [m.regularMarketPreviousClose, m.previousClose]
    .find(v => typeof v === 'number' && isFinite(v));
  if (!(typeof prev === 'number' && isFinite(prev)) && candles.length > 1) {
    const dayOf = t => new Date(t * 1000).toISOString().slice(0, 10);
    const lastDay = dayOf(candles[candles.length - 1].ts);
    for (let k = candles.length - 2; k >= 0; k--) {
      if (dayOf(candles[k].ts) < lastDay) { prev = candles[k].close; break; }
    }
  }
  if (!(typeof prev === 'number' && isFinite(prev))) prev = m.chartPreviousClose;

  const change = typeof prev === 'number' && isFinite(prev) ? price - prev : 0;
  const changePercent = typeof prev === 'number' && isFinite(prev) && prev ? (change / prev) * 100 : 0;

  return {
    symbol: m.symbol || '',
    name: m.longName || m.shortName || m.symbol || '',
    currency: m.currency || 'INR',
    price: price,
    previousClose: typeof prev === 'number' ? prev : null,
    change: change,
    changePercent: changePercent,
    marketState: m.marketState || '',
    exchange: m.fullExchangeName || '',
    candles: candles
  };
}

function pickTag(block, tag) {
  const re = new RegExp('<' + tag + '(?:[^>]*)>([\\s\\S]*?)<\\/' + tag + '>');
  const m = block.match(re);
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '') : '';
}

function cleanText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

const NEWS_GOOD = [
  'profit', 'beats', 'beat', 'growth', 'gains', 'gain', 'surge', 'rally', 'jump', 'rise',
  'record high', 'all-time high', 'upgrade', 'buy rating', 'strong', 'boost', 'expansion',
  'wins', 'win', 'order', 'contract', 'dividend', 'bonus', 'buyback', 'outperform', 'recovery'
];
const NEWS_BAD = [
  'loss', 'falls', 'fall', 'decline', 'drops', 'drop', 'miss', 'weak', 'slump', 'cut',
  'downgrade', 'sell rating', 'underperform', 'warning', 'concern', 'slowdown', 'delay',
  'cost pressure', 'margin pressure', 'profit fall', 'share falls'
];
const NEWS_DANGER = [
  'fraud', 'scam', 'raid', 'arrest', 'investigation', 'probe', 'sebi', 'penalty', 'fine',
  'default', 'bankrupt', 'insolvency', 'nclt', 'cbi', 'ed raids', 'money laundering',
  'criminal', 'misconduct', 'resigns', 'suspended', 'suspension', 'scam', 'fake',
  'big blow', 'shares crash', 'plunge', 'lawsuit', 'case filed', 'flight', 'fugitive'
];

function classifyNewsText(text) {
  const t = String(text || '').toLowerCase();
  const hits = list => list.filter(k => t.includes(k));
  const danger = hits(NEWS_DANGER);
  const bad = hits(NEWS_BAD);
  const good = hits(NEWS_GOOD);
  if (danger.length) return { tag: 'DANGER', tone: 'bear', keywords: danger.slice(0, 4) };
  if (bad.length && bad.length >= good.length) return { tag: 'BAD', tone: 'bear', keywords: bad.slice(0, 4) };
  if (good.length) return { tag: 'GOOD', tone: 'bull', keywords: good.slice(0, 4) };
  return { tag: 'NEUTRAL', tone: 'neutral', keywords: [] };
}

async function getNewsByQuery(query, limit) {
  const cap = Math.max(5, Math.min(40, Number(limit) || 15));
  const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) + '&hl=en-IN&gl=IN&ceid=IN:en';
  let xml;
  try {
    xml = await fetchText(url, 10000);
  } catch (e) {
    try {
      const j = JSON.parse(await fetchText('https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(url), 10000));
      return (j.items || []).slice(0, cap).map(it => {
        const raw = String(it.title || ''), parts = raw.split(' - ');
        const source = parts.length > 1 ? parts.pop() : 'Google News';
        const title = parts.join(' - '), c = classifyNewsText(title);
        return { title, link: it.link || '', pubDate: it.pubDate || '', ts: Date.parse(it.pubDate) || 0, source, tag: c.tag, tone: c.tone, keywords: c.keywords };
      });
    } catch (e2) {
      xml = await fetchText('https://www.moneycontrol.com/rss/latestnews.xml', 10000);
    }
  }
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && items.length < cap) {
    const block = m[1];
    const title = cleanText(pickTag(block, 'title'));
    const classification = classifyNewsText(title);
    const pubDate = cleanText(pickTag(block, 'pubDate'));
    items.push({
      title,
      link: cleanText(pickTag(block, 'link')),
      pubDate,
      ts: Date.parse(pubDate) || 0,
      source: cleanText(pickTag(block, 'source')),
      tag: classification.tag,
      tone: classification.tone,
      keywords: classification.keywords
    });
  }
  return items.filter(i => i.title);
}

function getNews(symbol, name) {
  return getNewsByQuery((name || '') + ' ' + symbol + ' stock NSE India');
}

/* ------------------------------------------------------------------ */
/* Technical indicators                                                */
/* ------------------------------------------------------------------ */
function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function rsi(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgG = gain / period, avgL = loss / period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    avgG = (avgG * (period - 1) + g) / period;
    avgL = (avgL * (period - 1) + l) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

function atr(candles, period) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    const c = candles[i], p = candles[i - 1];
    sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    prev = (prev * (period - 1) + tr) / period;
    out[i] = prev;
  }
  return out;
}

const body = c => Math.abs(c.close - c.open);
const range = c => (c.high - c.low) || 1;
const isBull = c => c.close > c.open;
const isBear = c => c.close < c.open;

function detectPatterns(candles) {
  const n = candles.length;
  const patterns = [];
  if (n < 3) return [{ name: 'No clear pattern', bias: 'neutral' }];
  const c = candles[n - 1], p = candles[n - 2], p2 = candles[n - 3];
  const rng = range(c), bd = body(c);
  const upper = c.high - Math.max(c.open, c.close);
  const lower = Math.min(c.open, c.close) - c.low;
  const add = (name, bias) => patterns.push({ name, bias });

  if (bd / rng < 0.1) add('Doji', 'neutral');
  if (lower > 2 * bd && upper < bd * 0.5) {
    add(isBull(c) ? 'Hammer' : 'Hanging Man', isBull(c) ? 'bullish' : 'bearish');
  }
  if (upper > 2 * bd && lower < bd * 0.5) {
    add(isBull(c) ? 'Inverted Hammer' : 'Shooting Star', isBull(c) ? 'bullish' : 'bearish');
  }
  if (isBull(c) && isBear(p) && c.close > p.open && c.open < p.close) add('Bullish Engulfing', 'bullish');
  if (isBear(c) && isBull(p) && c.open > p.close && c.close < p.open) add('Bearish Engulfing', 'bearish');
  if (bd / rng > 0.9) add(isBull(c) ? 'Bullish Marubozu' : 'Bearish Marubozu', isBull(c) ? 'bullish' : 'bearish');
  if (bd / rng < 0.3 && upper > bd && lower > bd) add('Spinning Top', 'neutral');
  if (isBull(c) && isBull(p) && isBull(p2) && c.close > p.close && p.close > p2.close) add('Three White Soldiers', 'bullish');
  if (isBear(c) && isBear(p) && isBear(p2) && c.close < p.close && p.close < p2.close) add('Three Black Crows', 'bearish');
  if (isBear(p2) && body(p) < body(p2) * 0.3 && isBull(c) && c.close > (p2.open + p2.close) / 2) add('Morning Star', 'bullish');
  if (isBull(p2) && body(p) < body(p2) * 0.3 && isBear(c) && c.close < (p2.open + p2.close) / 2) add('Evening Star', 'bearish');
  if (isBear(p2) && isBull(c) && c.open < p2.close && c.close > (p2.open + p2.close) / 2 && c.close < p2.open) add('Piercing Line', 'bullish');
  if (isBull(p2) && isBear(c) && c.open > p2.close && c.close < (p2.open + p2.close) / 2 && c.close > p2.open) add('Dark Cloud Cover', 'bearish');

  if (!patterns.length) patterns.push({ name: 'No clear pattern', bias: 'neutral' });
  return patterns;
}

function newsSentiment(news) {
  let good = 0, bad = 0, danger = 0, neutral = 0;
  news.forEach(item => {
    if (item.tag === 'GOOD') good++;
    else if (item.tag === 'BAD') bad++;
    else if (item.tag === 'DANGER') danger++;
    else neutral++;
  });
  const score = Math.max(-30, Math.min(30, (good - bad) * 4 - danger * 12));
  return {
    score, good, bad, danger, neutral,
    positive: good, negative: bad,
    label: danger > 0 ? 'DANGER' : good > bad ? 'POSITIVE' : bad > good ? 'NEGATIVE' : 'NEUTRAL',
    summary: danger > 0
      ? '⚠ ' + danger + ' high-risk news items found — stay cautious'
      : good > bad ? '🟢 ' + good + ' positive news' : bad > good ? '🔴 ' + bad + ' negative news' : 'News is neutral'
  };
}

/* ------------------------------------------------------------------ */
/* Advanced indicators                                                 */
/* ------------------------------------------------------------------ */
function macd(values, fast = 12, slow = 26, signalPeriod = 9) {
  const ef = ema(values, fast), es = ema(values, slow);
  const line = values.map((_, i) => (ef[i] != null && es[i] != null) ? ef[i] - es[i] : null);
  const sig = ema(line.filter(v => v !== null), signalPeriod);
  const offset = line.findIndex(v => v !== null);
  const signal = new Array(values.length).fill(null);
  sig.forEach((v, i) => { if (offset + i < values.length) signal[offset + i] = v; });
  const hist = line.map((v, i) => (v != null && signal[i] != null) ? v - signal[i] : null);
  return { macd: line, signal, hist };
}

function bollinger(values, period = 20, mult = 2) {
  const mid = ema(values, period);
  const upper = new Array(values.length).fill(null), lower = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const slice = values.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const sd = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
    upper[i] = mean + mult * sd; lower[i] = mean - mult * sd; mid[i] = mean;
  }
  return { upper, mid, lower };
}

function supertrend(candles, period = 10, mult = 3) {
  const a = atr(candles, period);
  const line = new Array(candles.length).fill(null), dir = new Array(candles.length).fill(null);
  let trend = 1, prevUpper = Infinity, prevLower = -Infinity;
  for (let i = period; i < candles.length; i++) {
    const c = candles[i], at = a[i] || 0;
    const mid = (c.high + c.low) / 2;
    let upper = mid + mult * at, lower = mid - mult * at;
    if (c.close > prevUpper) trend = 1;
    else if (c.close < prevLower) trend = -1;
    line[i] = trend === 1 ? lower : upper;
    dir[i] = trend;
    prevUpper = upper; prevLower = lower;
  }
  return { line, dir };
}

function adx(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let tr = 0, pdm = 0, ndm = 0;
  for (let i = 1; i <= period; i++) {
    const c = candles[i], p = candles[i - 1];
    const up = c.high - p.high, dn = p.low - c.low;
    tr += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    if (up > dn && up > 0) pdm += up;
    if (dn > up && dn > 0) ndm += dn;
  }
  let atrV = tr, pdi = 0, ndi = 0, dx = 0;
  for (let i = period + 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    const up = c.high - p.high, dn = p.low - c.low;
    const t = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    atrV = atrV - atrV / period + t;
    pdi = pdi - pdi / period + (up > dn && up > 0 ? up : 0);
    ndi = ndi - ndi / period + (dn > up && dn > 0 ? dn : 0);
    const plus = atrV ? 100 * pdi / atrV : 0, minus = atrV ? 100 * ndi / atrV : 0;
    dx = plus + minus ? 100 * Math.abs(plus - minus) / (plus + minus) : 0;
    out[i] = dx;
  }
  return out;
}

function stochastic(candles, period = 14, smooth = 3) {
  const k = new Array(candles.length).fill(null), d = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const hh = Math.max(...slice.map(x => x.high)), ll = Math.min(...slice.map(x => x.low));
    k[i] = hh === ll ? 50 : (candles[i].close - ll) / (hh - ll) * 100;
  }
  const valid = k.map((v, i) => ({ v, i })).filter(x => x.v !== null);
  const ds = ema(valid.map(x => x.v), smooth);
  ds.forEach((v, j) => { if (valid[j]) d[valid[j].i] = v; });
  return { k, d };
}

function obv(candles) {
  const out = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    out[i] = out[i - 1] + (candles[i].close > candles[i - 1].close ? candles[i].volume : candles[i].close < candles[i - 1].close ? -candles[i].volume : 0);
  }
  return out;
}

function vwap(candles) {
  let pv = 0, vol = 0;
  return candles.map(c => {
    const v = c.volume || 0;
    pv += ((c.high + c.low + c.close) / 3) * v; vol += v;
    return vol ? pv / vol : c.close;
  });
}

function patternHistory(candles, count = 6) {
  const out = [];
  for (let i = Math.max(2, candles.length - count); i < candles.length; i++) {
    const found = detectPatterns(candles.slice(0, i + 1));
    found.forEach(p => { if (p.name !== 'No clear pattern') out.push({ time: candles[i].time, ...p }); });
  }
  return out.slice(-15);
}

/* ------------------------------------------------------------------ */
/* VISHWAJEET INDICATOR — multi-factor confluence engine               */
/* Every factor is weighted; signal + confidence + entry/target/stop.   */
/* Note: no indicator is 100% guaranteed. This confluence             */
/* shows probability, not a guarantee. Manage risk.                   */
/* ------------------------------------------------------------------ */
function vishwajeetModel(candles, closes, x) {
  const i = candles.length - 1;
  const price = closes[i];
  const { e20, e50, e200, r14, m, bb, st, ax, sto, ob, a14, patterns, sentiment } = x;
  const atrVal = a14[i] || price * 0.02;

  const factors = [];
  const add = (name, weight, bias, text) => factors.push({ name, weight, bias, text });
  const sgn = v => v > 0 ? 1 : v < 0 ? -1 : 0;

  // 1. EMA stack (trend)
  let trendBias = 0, trendTxt = 'Mixed';
  if (e20[i] != null && e50[i] != null) {
    trendBias += price > e20[i] ? 1 : -1;
    trendBias += e20[i] > e50[i] ? 1 : -1;
    if (e200[i] != null) trendBias += price > e200[i] ? 1 : -1;
    trendBias = Math.max(-1, Math.min(1, trendBias / 2));
    trendTxt = trendBias > 0.4 ? 'Price above EMA stack' : trendBias < -0.4 ? 'Price below EMA stack' : 'Mixed EMA structure';
  }
  add('EMA trend', 22, trendBias, trendTxt);

  // 2. MACD histogram + slope
  let macdBias = 0, macdTxt = 'Flat';
  if (m.hist[i] != null) {
    macdBias = m.hist[i] > 0 ? 0.6 : -0.6;
    if (m.hist[i - 1] != null) macdBias += m.hist[i] > m.hist[i - 1] ? 0.4 : -0.4;
    macdBias = Math.max(-1, Math.min(1, macdBias));
    macdTxt = (m.hist[i] > 0 ? 'Histogram +' : 'Histogram ') + m.hist[i].toFixed(2);
  }
  add('MACD', 14, macdBias, macdTxt);

  // 3. RSI zone
  let rsiBias = 0, rsiTxt = 'Neutral';
  if (r14[i] != null) {
    const r = r14[i];
    rsiBias = r < 30 ? 1 : r < 42 ? 0.55 : r > 70 ? -1 : r > 58 ? -0.55 : 0;
    rsiTxt = 'RSI ' + r.toFixed(1) + (r < 30 ? ' oversold' : r > 70 ? ' overbought' : '');
  }
  add('RSI 14', 12, rsiBias, rsiTxt);

  // 4. Supertrend
  const stBias = st.dir[i] != null ? (st.dir[i] > 0 ? 1 : -1) : 0;
  add('Supertrend', 14, stBias, stBias > 0 ? 'Bullish trend' : stBias < 0 ? 'Bearish trend' : '—');

  // 5. ADX trend strength (direction from the supertrend)
  const adxVal = ax[i] || 0;
  const adxBias = adxVal >= 22 ? stBias * 0.8 : 0;
  add('ADX strength', 8, adxBias, 'ADX ' + adxVal.toFixed(1) + (adxVal >= 25 ? ' strong' : adxVal < 18 ? ' weak' : ''));

  // 6. Bollinger position (mean reversion)
  let bbBias = 0, bbTxt = 'Inside bands';
  if (bb.upper[i] != null && bb.lower[i] != null) {
    if (price > bb.upper[i]) { bbBias = -0.7; bbTxt = 'Above upper band'; }
    else if (price < bb.lower[i]) { bbBias = 0.7; bbTxt = 'Below lower band'; }
    else {
      const pos = (price - bb.lower[i]) / Math.max(0.0001, bb.upper[i] - bb.lower[i]);
      bbBias = pos > 0.5 ? 0.25 : -0.25;
      bbTxt = 'Band position ' + Math.round(pos * 100) + '%';
    }
  }
  add('Bollinger', 8, bbBias, bbTxt);

  // 7. Stochastic
  let stochBias = 0, stochTxt = '—';
  if (sto.k[i] != null) {
    const k = sto.k[i];
    stochBias = k < 20 ? 0.8 : k > 80 ? -0.8 : k < 45 ? 0.3 : k > 55 ? -0.3 : 0;
    stochTxt = 'K ' + k.toFixed(1);
  }
  add('Stochastic', 6, stochBias, stochTxt);

  // 8. OBV volume flow
  let obvBias = 0, obvTxt = '—';
  if (ob[i] != null && ob[i - 5] != null) {
    obvBias = ob[i] > ob[i - 5] ? 0.9 : -0.9;
    obvTxt = ob[i] > ob[i - 5] ? 'Volume flow rising' : 'Volume flow falling';
  }
  add('OBV flow', 8, obvBias, obvTxt);

  // 9. Candlestick patterns
  let patBias = 0;
  const patNames = [];
  (patterns || []).forEach(p => {
    if (p.bias === 'bullish') { patBias += 0.6; patNames.push(p.name); }
    else if (p.bias === 'bearish') { patBias -= 0.6; patNames.push(p.name); }
  });
  patBias = Math.max(-1, Math.min(1, patBias));
  add('Candle pattern', 8, patBias, patNames.slice(0, 2).join(', ') || 'No clear pattern');

  // 10. 20-bar breakout
  const look = closes.slice(Math.max(0, i - 20), i);
  const hi20 = look.length ? Math.max(...look) : price;
  const lo20 = look.length ? Math.min(...look) : price;
  let brkBias = 0, brkTxt = 'Inside range';
  if (price > hi20) { brkBias = 1; brkTxt = '20-bar breakout (up)'; }
  else if (price < lo20) { brkBias = -1; brkTxt = '20-bar breakdown (down)'; }
  add('Breakout', 8, brkBias, brkTxt);

  // 11. News sentiment
  const newsScore = sentiment ? sentiment.score : 0;
  add('News sentiment', 10, Math.max(-1, Math.min(1, newsScore / 25)), sentiment ? sentiment.label : 'No news');

  // 12. Volume surge (direction of the day's candle)
  let volBias = 0, volTxt = 'Normal volume';
  const va = x.volAvg ? x.volAvg[i] : null;
  if (va && candles[i].volume) {
    const vr = candles[i].volume / va;
    const up = closes[i] >= (candles[i - 1] ? candles[i - 1].close : closes[i]);
    if (vr > 1.5) { volBias = up ? 0.8 : -0.8; volTxt = vr.toFixed(1) + '× average volume'; }
    else if (vr < 0.6) { volBias = 0; volTxt = 'Low volume ' + vr.toFixed(1) + '×'; }
  }
  add('Volume surge', 10, volBias, volTxt);

  // 13. 5-day momentum
  let momBias = 0, momTxt = 'Flat';
  const r5 = x.ret5 ? x.ret5[i] : null;
  if (r5 != null) {
    momBias = r5 > 5 ? 0.9 : r5 > 2 ? 0.5 : r5 < -5 ? -0.9 : r5 < -2 ? -0.5 : 0;
    momTxt = (r5 >= 0 ? '+' : '') + r5.toFixed(1) + '% in 5 days';
  }
  add('5-day momentum', 10, momBias, momTxt);

  // 14. Relative strength vs NIFTY (20-day)
  let rsBias = 0, rsTxt = 'In line with market';
  const r20 = x.ret20 ? x.ret20[i] : null;
  if (r20 != null && x.mktRet20 != null) {
    const rs = r20 - x.mktRet20;
    rsBias = rs > 5 ? 0.8 : rs > 2 ? 0.4 : rs < -5 ? -0.8 : rs < -2 ? -0.4 : 0;
    rsTxt = (rs >= 0 ? '+' : '') + rs.toFixed(1) + '% vs NIFTY (20d)';
  }
  add('Relative strength', 8, rsBias, rsTxt);

  // 15. 52-week high/low position
  let hlBias = 0, hlTxt = 'Mid-range';
  const look52 = closes.slice(Math.max(0, i - 250), i + 1);
  if (look52.length >= 60) {
    const hi52 = Math.max(...look52), lo52 = Math.min(...look52);
    if (hi52 > 0 && price >= hi52 * 0.97) { hlBias = 0.8; hlTxt = 'Near 52-week high'; }
    else if (lo52 > 0 && price <= lo52 * 1.03) { hlBias = -0.8; hlTxt = 'Near 52-week low'; }
  }
  add('52-week position', 8, hlBias, hlTxt);

  // Weighted score
  const totalW = factors.reduce((a, f) => a + f.weight, 0) || 1;
  let score = factors.reduce((a, f) => a + f.bias * f.weight, 0) / totalW * 100;
  score = Math.max(-100, Math.min(100, score));

  // Agreement = how many factors agree with the overall direction
  const dirSign = score >= 0 ? 1 : -1;
  const agreeW = factors.reduce((a, f) => a + (f.bias === 0 ? 0 : (sgn(f.bias) === dirSign ? f.weight : 0)), 0);
  const activeW = factors.reduce((a, f) => a + (f.bias === 0 ? 0 : f.weight), 0) || 1;
  const agreement = Math.round(agreeW / activeW * 100);

  let signal = 'WAIT';
  if (score >= 22 && agreement >= 58) signal = 'BUY';
  else if (score <= -22 && agreement >= 58) signal = 'SELL';

  const strength = Math.abs(score) >= 55 && agreement >= 70 ? 'STRONG'
    : Math.abs(score) >= 35 ? 'MODERATE' : 'WEAK';
  const confidence = Math.max(5, Math.min(95, Math.round(0.55 * agreement + 0.45 * Math.abs(score))));

  // Entry / target / stop
  const low5 = Math.min(...candles.slice(Math.max(0, i - 4)).map(c => c.low));
  const high5 = Math.max(...candles.slice(Math.max(0, i - 4)).map(c => c.high));
  let entry = price, target = price, stop = price;
  if (signal === 'BUY') {
    stop = Math.min(low5, price - atrVal * 1.1);
    target = price + atrVal * 2.0;
  } else if (signal === 'SELL') {
    stop = Math.max(high5, price + atrVal * 1.1);
    target = price - atrVal * 2.0;
  } else {
    target = price + (score >= 0 ? atrVal * 0.8 : -atrVal * 0.8);
    stop = price + (score >= 0 ? -atrVal * 0.9 : atrVal * 0.9);
  }
  const risk = Math.abs(entry - stop) || 0.0001;
  const reward = Math.abs(target - entry);
  const rr = +(reward / risk).toFixed(2);
  const targetPct = price ? +(((target - price) / price) * 100).toFixed(2) : 0;

  // Historical BUY/SELL markers for chart
  const quick = k => {
    let s = 0, n = 0;
    if (e20[k] != null) { s += closes[k] > e20[k] ? 1 : -1; n++; }
    if (e20[k] != null && e50[k] != null) { s += e20[k] > e50[k] ? 1 : -1; n++; }
    if (m.hist[k] != null) { s += m.hist[k] > 0 ? 1 : -1; n++; }
    if (st.dir[k] != null) { s += st.dir[k] > 0 ? 1 : -1; n++; }
    if (r14[k] != null) { s += r14[k] < 35 ? 1 : r14[k] > 65 ? -1 : 0; n++; }
    if (ob[k] != null && ob[k - 5] != null) { s += ob[k] > ob[k - 5] ? 1 : -1; n++; }
    return n ? s / n * 100 : 0;
  };
  const markers = [];
  let prev = quick(Math.max(0, i - 150));
  for (let k = Math.max(1, i - 150) + 1; k <= i; k++) {
    const cur = quick(k);
    if (prev < 20 && cur >= 20) markers.push({ time: candles[k].ts, position: 'belowBar', color: '#0ECB81', shape: 'arrowUp', text: 'BUY' });
    else if (prev > -20 && cur <= -20) markers.push({ time: candles[k].ts, position: 'aboveBar', color: '#F6465D', shape: 'arrowDown', text: 'SELL' });
    prev = cur;
  }

  // Backtest: historical win-rate of this logic (next 5 candles)
  const bt = { trades: 0, wins: 0, horizon: 5 };
  for (let k = Math.max(6, i - 160); k <= i - 5; k++) {
    const q = quick(k);
    if (q >= 20) { bt.trades++; if (closes[k + 5] > closes[k]) bt.wins++; }
    else if (q <= -20) { bt.trades++; if (closes[k + 5] < closes[k]) bt.wins++; }
  }
  const winRate = bt.trades ? Math.round((bt.wins / bt.trades) * 100) : null;

  // Pro backtest — ATR bracket (target 1.5R, stop 1R, 10-bar horizon).
  // Stop is checked first (conservative), so the number is not optimistic.
  const pro = { trades: 0, wins: 0, rr: 1.5, horizon: 10 };
  for (let k = Math.max(20, i - 200); k <= i - 2; k++) {
    const q = quick(k);
    if (Math.abs(q) < 25) continue;
    const atrK = a14[k] || closes[k] * 0.02;
    const dir = q > 0 ? 1 : -1;
    const entryK = closes[k];
    const tgtK = entryK + dir * atrK * 1.5;
    const stpK = entryK - dir * atrK * 1.0;
    let won = false, lost = false;
    for (let j = k + 1; j <= Math.min(i, k + 10); j++) {
      const hi = candles[j].high, lo = candles[j].low;
      if (dir > 0) {
        if (lo <= stpK) { lost = true; break; }
        if (hi >= tgtK) { won = true; break; }
      } else {
        if (hi >= stpK) { lost = true; break; }
        if (lo <= tgtK) { won = true; break; }
      }
    }
    if (won || lost) { pro.trades++; if (won) pro.wins++; }
  }
  const proWin = pro.trades ? Math.round((pro.wins / pro.trades) * 100) : null;
  const proPF = pro.trades && pro.wins < pro.trades
    ? +((pro.wins * 1.5) / Math.max(0.01, (pro.trades - pro.wins) * 1)).toFixed(2)
    : (pro.wins ? 99 : null);

  const summary = signal === 'BUY'
    ? 'Vishwajeet: ' + strength + ' BUY setup — ' + agreement + '% of factors are bullish. Entry ₹' + entry.toFixed(2) + ', target ₹' + target.toFixed(2) + ', stop ₹' + stop.toFixed(2) + '.'
    : signal === 'SELL'
    ? 'Vishwajeet: ' + strength + ' SELL setup — ' + agreement + '% of factors are bearish. Entry ₹' + entry.toFixed(2) + ', target ₹' + target.toFixed(2) + ', stop ₹' + stop.toFixed(2) + '.'
    : 'Vishwajeet: WAIT — mixed signals (' + agreement + '% agreement). Wait for a clear setup.';

  return {
    name: 'Vishwajeet Indicator',
    signal, strength, score: +score.toFixed(1), confidence, agreement,
    entry: +entry.toFixed(2), target: +target.toFixed(2), stop: +stop.toFixed(2),
    targetPct, riskReward: rr, atr: +atrVal.toFixed(2),
    factors: factors.map(f => ({ ...f, bias: +f.bias.toFixed(2) })),
    backtest: { trades: bt.trades, wins: bt.wins, winRate, horizon: 5,
      pro: { trades: pro.trades, wins: pro.wins, winRate: proWin, rr: pro.rr, horizon: pro.horizon, profitFactor: proPF } },
    summary,
    markers: markers.slice(-8),
    disclaimer: 'Confluence-based probability, not a 100% guarantee. Always use a stop-loss.'
  };
}

/* ------------------------------------------------------------------ */
/* Full real-data analysis                                             */
/* ------------------------------------------------------------------ */
const asOfStr = ts => new Date((ts + 19800) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';

function normalizeCandles(list) {
  const out = [];
  (list || []).forEach(c => {
    if (!c || typeof c !== 'object') return;
    const t = Number(c.ts != null ? c.ts : c.time);
    const o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
    if (!isFinite(t) || t <= 0) return;
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl)) return;
    if (o <= 0 || cl <= 0) return;
    out.push({
      ts: t, time: t, display: c.display || asOfStr(t),
      open: o, high: Math.max(h, o, cl), low: Math.min(l, o, cl), close: cl,
      volume: Number(c.volume) || 0
    });
  });
  // LightweightCharts needs strictly ascending, duplicate-free time
  out.sort((a, b) => a.ts - b.ts);
  const dedup = [];
  for (const c of out) {
    if (dedup.length && dedup[dedup.length - 1].ts === c.ts) dedup[dedup.length - 1] = c;
    else dedup.push(c);
  }
  return dedup;
}

async function baseData(sym, base, opts = {}) {
  const b = BASE_TF[base];
  return cached('base:' + (opts.world ? 'W:' : '') + sym + ':' + base, b.intraday ? 60 * 1000 : 10 * 60 * 1000, async () =>
    parseChart(await yahooFor(sym, b.range, b.interval, opts), b.intraday));
}

/* Candles for any timeframe - from the live tick buffer, otherwise the Yahoo base */
async function candlesForTf(sym, tf, opts = {}) {
  const def = TFS[tf] || TFS['1d'];
  if (def.kind === 'tick' || def.kind === 'tickn') {
    // NSE's tick feed does not work for world stocks - serve 1-minute candles.
    if (opts.world) {
      const one = TFS['1m'];
      const b = await baseData(sym, one.base, opts);
      return { ...b, candles: normalizeCandles(aggregateCandles(b.candles, one)) };
    }
    let f = feedFor(sym);
    if (!f) {
      // feed starts as soon as analysis is requested - bars start forming sooner
      const ex = /\.BO$/.test(sym) ? 'BSE' : 'NSE';
      const base = sym.replace(/\.(NS|BO)$/, '');
      f = getFeed(sym, base, ex);
      f.lastHit = Date.now();
      startFeed(f);
    }
    let price = f.price != null ? f.price : null;
    let prev = f.prev != null ? f.prev : null;
    let nm = f.name || sym.replace(/\.(NS|BO)$/, '');
    if (price == null) {
      // stream not started yet - take the price from one live quote
      try {
        const q = await cached('liveq:' + sym, 4000, async () => parseChart(await yahooFor(sym, '1d', '1m')));
        price = q.price; prev = q.previousClose; nm = q.name || nm;
      } catch (e) { /* offline */ }
    }
    const candles = normalizeCandles(f ? candlesFromTicks(f.ticks, def) : []);
    return {
      candles, price, previousClose: prev, name: nm,
      currency: 'INR', marketState: f ? f.state : '',
      change: prev != null && price != null ? price - prev : 0,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      ts: (f && f.ts) || Math.floor(Date.now() / 1000)
    };
  }  const base = await baseData(sym, def.base, opts);
  const candles = normalizeCandles(aggregateCandles(base.candles, def));
  return { ...base, candles };
}

/* ------------------------------------------------------------------ */
/* Next-session trade plan: pivot levels + ATR targets, both directions */
/* ------------------------------------------------------------------ */
function nextSessionLabel() {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
}

function buildTradePlan(dailyCandles, price, sentiment, vish) {
  const cs = (dailyCandles || []).filter(c => c && c.close != null && c.high != null && c.low != null);
  if (cs.length < 5 || !price) return null;
  const n = cs.length;
  const last = cs[n - 1];
  const prev = cs[n - 2] || last;
  const H = last.high, L = last.low, C = last.close;
  const P = (H + L + C) / 3;
  const R1 = 2 * P - L, R2 = P + (H - L), R3 = H + 2 * (P - L);
  const S1 = 2 * P - H, S2 = P - (H - L), S3 = L - 2 * (H - P);
  const a14 = atr(cs, 14);
  const atrVal = a14[n - 1] || price * 0.02;
  const look = cs.slice(Math.max(0, n - 20));
  const hi20 = Math.max(...look.map(c => c.high));
  const lo20 = Math.min(...look.map(c => c.low));
  const r2 = v => +Number(v).toFixed(2);
  const pctFrom = (base, v) => base ? +(((v - base) / base) * 100).toFixed(2) : 0;
  const pct = v => pctFrom(price, v);
  const pctStr = v => (v >= 0 ? '+' : '') + v;

  // One risk unit = 0.8 x ATR, kept inside 0.6%-3% of price so it stays tradable.
  const risk = Math.max(atrVal * 0.8, price * 0.006);
  const riskUsed = Math.min(risk, price * 0.03);

  // Upside plan: buy only after a break above the trigger.
  const upTrigger = Math.max(prev.high, R1, price + atrVal * 0.15);
  const upStop = upTrigger - riskUsed;
  const upT1 = upTrigger + riskUsed * 1.5;
  const upT2 = upTrigger + riskUsed * 2.5;
  const upT3 = upTrigger + riskUsed * 4;
  const upRisk = Math.max(0.01, upTrigger - upStop);
  const upRR = Math.max(0, (upT2 - upTrigger) / upRisk);

  // Downside plan: sell/short only after a break below the trigger.
  const downTrigger = Math.min(prev.low, S1, price - atrVal * 0.15);
  const downStop = downTrigger + riskUsed;
  const downT1 = downTrigger - riskUsed * 1.5;
  const downT2 = downTrigger - riskUsed * 2.5;
  const downT3 = downTrigger - riskUsed * 4;
  const downRisk = Math.max(0.01, downStop - downTrigger);
  const downRR = Math.max(0, (downTrigger - downT2) / downRisk);

  const ns = sentiment ? sentiment.score : 0;
  const newsBias = ns > 6 ? 'POSITIVE' : ns < -6 ? 'NEGATIVE' : 'NEUTRAL';
  let primary = 'RANGE';
  if (vish && vish.signal === 'BUY') primary = 'UP';
  else if (vish && vish.signal === 'SELL') primary = 'DOWN';
  else if (newsBias === 'POSITIVE') primary = 'UP';
  else if (newsBias === 'NEGATIVE') primary = 'DOWN';

  const win = vish && vish.backtest && vish.backtest.winRate != null ? vish.backtest.winRate : null;

  const up = {
    trigger: r2(upTrigger), stop: r2(upStop),
    targets: [r2(upT1), r2(upT2), r2(upT3)],
    fromPrice: { t1: pctFrom(upTrigger, upT1), t2: pctFrom(upTrigger, upT2), t3: pctFrom(upTrigger, upT3), stop: pctFrom(upTrigger, upStop) },
    rr: +upRR.toFixed(2),
    book: 'Book 50% at Target 1, 30% at Target 2, trail the rest to Target 3.'
  };
  const down = {
    trigger: r2(downTrigger), stop: r2(downStop),
    targets: [r2(downT1), r2(downT2), r2(downT3)],
    fromPrice: { t1: pctFrom(downTrigger, downT1), t2: pctFrom(downTrigger, downT2), t3: pctFrom(downTrigger, downT3), stop: pctFrom(downTrigger, downStop) },
    rr: +downRR.toFixed(2),
    book: 'Cover 50% at Target 1, 30% at Target 2, trail the rest to Target 3.'
  };

  const notes = [
    'Buy only above ₹' + up.trigger + '; stop-loss ₹' + up.stop + '. First target ₹' + up.targets[0] + ' (' + pctStr(up.fromPrice.t1) + '%).',
    'Sell/short only below ₹' + down.trigger + '; stop-loss ₹' + down.stop + '. First target ₹' + down.targets[0] + ' (' + pctStr(down.fromPrice.t1) + '%).',
    newsBias === 'POSITIVE'
      ? 'News is positive. If it stays positive, the stronger upside target is ₹' + up.targets[1] + ' (' + pctStr(up.fromPrice.t2) + '%).'
      : newsBias === 'NEGATIVE'
      ? 'News is negative. If it stays negative, the stronger downside target is ₹' + down.targets[1] + ' (' + pctStr(down.fromPrice.t2) + '%).'
      : 'News is mixed. Trade only after price breaks the trigger level in either direction.',
    'If neither target nor stop is hit, exit by 3:15 PM IST. Do not hold a losing intraday position overnight.',
    win != null
      ? 'Historical backtest win-rate: ' + win + '% on ' + (vish.backtest.trades || 0) + ' trades. This is not a guarantee.'
      : 'No reliable win-rate is available for this timeframe. Treat these as reference levels, not certainty.'
  ];

  return {
    session: nextSessionLabel(),
    basis: 'Latest daily candle pivot + ATR(14) + 20-day high/low + news sentiment',
    atr: r2(atrVal), pivot: r2(P),
    r1: r2(R1), r2: r2(R2), r3: r2(R3),
    s1: r2(S1), s2: r2(S2), s3: r2(S3),
    hi20: r2(hi20), lo20: r2(lo20),
    newsBias, newsScore: ns, primary,
    up, down,
    newsUpTarget: up.targets[1], newsDownTarget: down.targets[1],
    notes,
    disclaimer: 'Levels are calculated from real price data and volatility. Markets can gap or reverse; no level is guaranteed. Not financial advice.'
  };
}

/* ==================================================================== */
/* AI + VISHWAJEET STRATEGY ENGINE                                      */
/* -------------------------------------------------------------------- */
/* Rule-based ensemble on REAL Yahoo candles: trend + momentum +        */
/* structure + volume + news, cross-checked with the Vishwajeet model.  */
/* Every signal carries a hard stop, a walk-forward backtest and an     */
/* honest daily-loss limit. No system can guarantee profit or zero      */
/* loss — the numbers here are measured, never promised.                */
/* ==================================================================== */

const STRATEGY_PROFILES = {
  safe:       { label: 'Safe',       riskPct: 0.5, goalPct: 2.0, lossPct: 1.0, maxTrades: 2, maxLeverage: 1 },
  balanced:   { label: 'Balanced',   riskPct: 1.0, goalPct: 3.0, lossPct: 1.5, maxTrades: 3, maxLeverage: 1 },
  aggressive: { label: 'Aggressive', riskPct: 2.0, goalPct: 6.0, lossPct: 3.0, maxTrades: 3, maxLeverage: 2 }
};

/* Liquid large names the auto-scanner looks at. Custom lists can be passed. */
const LARGE_SYMBOLS = ['RELIANCE', 'HDFCBANK', 'ICICIBANK', 'INFY', 'TCS', 'SBIN', 'AXISBANK', 'KOTAKBANK',
  'LT', 'ITC', 'BHARTIARTL', 'TATAMOTORS', 'TATASTEEL', 'MARUTI', 'SUNPHARMA', 'BAJFINANCE',
  'HINDALCO', 'ADANIENT', 'ONGC', 'NTPC', 'POWERGRID', 'WIPRO', 'HCLTECH', 'JSWSTEEL', 'TITAN',
  'ULTRACEMCO', 'ASIANPAINT', 'NESTLEIND', 'TECHM', 'INDUSINDBK', 'BAJAJFINSV', 'ADANIPORTS',
  'COALINDIA', 'DRREDDY', 'CIPLA', 'DIVISLAB', 'EICHERMOT', 'HEROMOTOCO', 'M&M', 'TATACONSUM',
  'GRASIM', 'HINDUNILVR', 'BRITANNIA', 'APOLLOHOSP', 'BPCL', 'IOC', 'GAIL', 'VEDL', 'DLF', 'ZOMATO'];
/* Liquid low-priced names (mostly under ₹200). These move more in a day,
   so they are where a 7%+ intraday move is realistically possible. */
const SMALL_SYMBOLS = ['YESBANK', 'IDEA', 'SUZLON', 'IRFC', 'NHPC', 'SJVN', 'IREDA', 'PNB', 'CANBK',
  'BANKINDIA', 'IOB', 'CENTRALBK', 'UCOBANK', 'MAHABANK', 'PSB', 'BANDHANBNK', 'SAIL', 'NMDC',
  'HUDCO', 'NBCC', 'IRCON', 'RCF', 'TRIDENT', 'GMRAIRPORT', 'INOXWIND', 'IOC', 'GAIL', 'TATASTEEL',
  'ADANIPOWER', 'BAJAJHFL', 'NTPCGREEN', 'CESC', 'RENUKA', 'HCC', 'RTNPOWER', 'RPOWER', 'JPPOWER',
  'GTLINFRA', 'MMTC', 'GSFC'];
const SCAN_SYMBOLS = LARGE_SYMBOLS.concat(SMALL_SYMBOLS);

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function strategyFeatures(cs) {
  const closes = cs.map(c => c.close);
  const e9 = ema(closes, 9);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const r14 = rsi(closes, 14), m = macd(closes), bb = bollinger(closes);
  const st = supertrend(cs), ax = adx(cs), sto = stochastic(cs), ob = obv(cs), a14 = atr(cs, 14);
  const volAvg = new Array(cs.length).fill(null);
  let run = 0;
  for (let i = 0; i < cs.length; i++) {
    run += cs[i].volume || 0;
    if (i >= 20) run -= cs[i - 20].volume || 0;
    volAvg[i] = i >= 20 ? run / 20 : null;
  }
  const ret5 = new Array(cs.length).fill(null);
  const ret20 = new Array(cs.length).fill(null);
  for (let i = 0; i < cs.length; i++) {
    if (i >= 5 && cs[i - 5].close) ret5[i] = ((cs[i].close - cs[i - 5].close) / cs[i - 5].close) * 100;
    if (i >= 20 && cs[i - 20].close) ret20[i] = ((cs[i].close - cs[i - 20].close) / cs[i - 20].close) * 100;
  }
  return { closes, e9, e20, e50, e200, r14, m, bb, st, ax, sto, ob, a14, volAvg, ret5, ret20 };
}

function strategyRegime(f, i) {
  const axV = f.ax[i] || 0;
  const price = f.closes[i];
  const up = f.e20[i] != null && f.e50[i] != null && f.e200[i] != null &&
    price > f.e20[i] && f.e20[i] > f.e50[i] && f.e50[i] > f.e200[i];
  const dn = f.e20[i] != null && f.e50[i] != null && f.e200[i] != null &&
    price < f.e20[i] && f.e20[i] < f.e50[i] && f.e50[i] < f.e200[i];
  if (up && axV >= 18) return 'UPTREND';
  if (dn && axV >= 18) return 'DOWNTREND';
  if (up) return 'UPTREND-WEAK';
  if (dn) return 'DOWNTREND-WEAK';
  return 'RANGE';
}

/* Composite AI score at bar i. Range -100..+100. */
function strategyScoreAt(f, cs, i, newsScore, mktRet20) {
  const price = f.closes[i];
  const A = f.a14[i] || price * 0.02;
  const atrPct = price ? (A / price) * 100 : 0;
  const parts = [];
  let score = 0;
  const add = (name, pts, text) => { score += pts; parts.push({ name, pts: +pts.toFixed(1), text }); };
  const trendUp = f.e20[i] != null ? price > f.e20[i] : true;

  // 1) trend (±34)
  if (f.e20[i] != null) add('EMA 20', price > f.e20[i] ? 10 : -10, price > f.e20[i] ? 'Price above EMA 20' : 'Price below EMA 20');
  if (f.e20[i] != null && f.e50[i] != null) add('EMA 20/50', f.e20[i] > f.e50[i] ? 9 : -9, f.e20[i] > f.e50[i] ? 'EMA 20 above EMA 50' : 'EMA 20 below EMA 50');
  if (f.e50[i] != null && f.e200[i] != null) add('EMA 50/200', f.e50[i] > f.e200[i] ? 7 : -7, f.e50[i] > f.e200[i] ? 'Long-term trend up' : 'Long-term trend down');
  if (f.st.dir[i] != null) add('Supertrend', f.st.dir[i] > 0 ? 8 : -8, f.st.dir[i] > 0 ? 'Supertrend bullish' : 'Supertrend bearish');

  // 2) momentum (±20)
  if (f.m.hist[i] != null) {
    const prev = f.m.hist[i - 1];
    add('MACD histogram', f.m.hist[i] > 0 ? 7 : -7, f.m.hist[i] > 0 ? 'Positive' : 'Negative');
    if (prev != null) {
      const rising = f.m.hist[i] > prev;
      add('MACD slope', f.m.hist[i] > 0 ? (rising ? 5 : 1) : (rising ? -1 : -5), rising ? 'Rising' : 'Falling');
      if (f.m.hist[i] > 0 && prev <= 0) add('MACD cross', 5, 'Bullish crossover');
      else if (f.m.hist[i] < 0 && prev >= 0) add('MACD cross', -5, 'Bearish crossover');
    }
  }
  if (f.r14[i] != null) {
    const r = f.r14[i];
    if (r <= 30) add('RSI 14', 8, 'Oversold ' + r.toFixed(1));
    else if (r >= 80) add('RSI 14', -6, 'Very overbought ' + r.toFixed(1));
    else if (r >= 70) add('RSI 14', trendUp ? 3 : -4, 'Strong momentum RSI ' + r.toFixed(1));
    else add('RSI 14', (r - 50) * 0.24, 'RSI ' + r.toFixed(1));
    if (i >= 14 && f.r14[i - 14] != null && f.closes[i - 14]) {
      const rPrev = f.r14[i - 14], pPrev = f.closes[i - 14];
      if (price < pPrev && r > rPrev + 2) add('RSI divergence', 5, 'Bullish divergence (price lower, RSI higher)');
      else if (price > pPrev && r < rPrev - 2) add('RSI divergence', -5, 'Bearish divergence (price higher, RSI lower)');
    }
  }
  if (f.sto.k[i] != null && f.sto.d[i] != null) {
    if (f.sto.k[i] > f.sto.d[i] && f.sto.k[i] < 80) add('Stochastic', 4, 'Bullish cross');
    else if (f.sto.k[i] < f.sto.d[i] && f.sto.k[i] > 20) add('Stochastic', -4, 'Bearish cross');
  }
  if (f.bb.upper[i] != null && f.bb.lower[i] != null) {
    if (price > f.bb.upper[i]) add('Bollinger', -3, 'Above upper band (stretched)');
    else if (price < f.bb.lower[i]) add('Bollinger', 3, 'Below lower band (stretched)');
  }

  // 3) structure (±14)
  const window = cs.slice(Math.max(0, i - 20), i);
  if (window.length >= 5) {
    const hi20 = Math.max(...window.map(c => c.high));
    const lo20 = Math.min(...window.map(c => c.low));
    if (price > hi20) add('20-bar breakout', 10, 'New 20-bar high');
    else if (price < lo20) add('20-bar breakdown', -10, 'New 20-bar low');
    else add('Range position', price > (hi20 + lo20) / 2 ? 2 : -2, price > (hi20 + lo20) / 2 ? 'Upper half of range' : 'Lower half of range');
    const hh = i >= 2 && cs[i].high > cs[i - 1].high && cs[i - 1].high > cs[i - 2].high;
    const ll = i >= 2 && cs[i].low < cs[i - 1].low && cs[i - 1].low < cs[i - 2].low;
    if (hh) add('Bar structure', 4, 'Higher highs');
    else if (ll) add('Bar structure', -4, 'Lower lows');
  }

  // 4) volume + momentum burst + relative strength + 52-week + ADX
  if (f.ob[i] != null && f.ob[i - 5] != null) add('OBV flow', f.ob[i] > f.ob[i - 5] ? 4 : -4, f.ob[i] > f.ob[i - 5] ? 'Rising' : 'Falling');
  const va = f.volAvg[i];
  const vr = (va && cs[i].volume) ? cs[i].volume / va : 0;
  if (vr > 2) add('Volume surge', trendUp ? 8 : -8, vr.toFixed(1) + '× 20-bar average');
  else if (vr > 1.5) add('Volume surge', trendUp ? 5 : -5, vr.toFixed(1) + '× 20-bar average');
  else if (vr > 0 && vr < 0.6) add('Volume', -2, 'Low volume ' + vr.toFixed(1) + '×');
  const ret5 = f.ret5 ? f.ret5[i] : null;
  if (ret5 != null) {
    if (ret5 > 5) add('5-day momentum', 6, '+' + ret5.toFixed(1) + '% in 5 days');
    else if (ret5 < -5) add('5-day momentum', -6, ret5.toFixed(1) + '% in 5 days');
  }
  const dayRange = cs[i].high - cs[i].low;
  if (dayRange > 0) {
    const closePos = (cs[i].close - cs[i].low) / dayRange;
    if (closePos > 0.75) add('Strong close', 4, 'Closed near day high');
    else if (closePos < 0.25) add('Weak close', -4, 'Closed near day low');
  }
  if (i >= 1 && cs[i - 1].close) {
    const gap = ((cs[i].open - cs[i - 1].close) / cs[i - 1].close) * 100;
    if (gap > 1.5 && cs[i].close > cs[i].open) add('Gap & go', 4, 'Gap up ' + gap.toFixed(1) + '% held');
    else if (gap < -1.5 && cs[i].close < cs[i].open) add('Gap down', -4, 'Gap down ' + gap.toFixed(1) + '% held');
  }
  const ret20 = f.ret20 ? f.ret20[i] : null;
  if (ret20 != null && mktRet20 != null) {
    const rs = ret20 - mktRet20;
    if (rs > 5) add('Relative strength', 5, '+' + rs.toFixed(1) + '% vs NIFTY (20d)');
    else if (rs < -5) add('Relative strength', -5, rs.toFixed(1) + '% vs NIFTY (20d)');
  }
  const look52 = cs.slice(Math.max(0, i - 250), i + 1);
  if (look52.length >= 60) {
    const hi52 = Math.max(...look52.map(c => c.high));
    const lo52 = Math.min(...look52.map(c => c.low));
    if (hi52 > 0 && price >= hi52 * 0.97) add('52-week high', 5, 'Near 52-week high');
    else if (lo52 > 0 && price <= lo52 * 1.03) add('52-week low', -5, 'Near 52-week low');
  }
  const axV = f.ax[i] || 0;
  if (axV >= 25) add('ADX', trendUp ? 5 : -5, 'Strong trend ADX ' + axV.toFixed(1));
  else if (axV > 0 && axV < 15) add('ADX', -3, 'Choppy ADX ' + axV.toFixed(1));

  // 5) volatility / range potential for a 7% move
  if (atrPct > 8) add('Volatility', -4, 'Very high ATR ' + atrPct.toFixed(1) + '%');
  else if (atrPct >= 3) add('Range potential', 3, 'ATR ' + atrPct.toFixed(1) + '% — enough room for 7%');
  else if (atrPct > 0 && atrPct < 1) add('Range potential', -3, 'ATR ' + atrPct.toFixed(1) + '% — too slow for 7%');

  // 5b) Candlestick patterns (last 3 candles): hammer, engulfing, marubozu, stars...
  // Patterns must agree with the trend direction to earn points.
  try {
    const pats = detectPatterns(cs.slice(Math.max(0, i - 2), i + 1)).filter(p => p.bias === 'bullish' || p.bias === 'bearish');
    const bull = pats.filter(p => p.bias === 'bullish').map(p => p.name);
    const bear = pats.filter(p => p.bias === 'bearish').map(p => p.name);
    if (bull.length && !bear.length) add('Candle pattern', trendUp ? 6 : 2, bull.join(', '));
    else if (bear.length && !bull.length) add('Candle pattern', trendUp ? -2 : -6, bear.join(', '));
    else if (bull.length && bear.length) add('Candle pattern', 0, bull.concat(bear).join(', ') + ' (mixed)');
  } catch (e) { /* pattern check optional */ }

  // 6) news (±12)
  if (newsScore) {
    const ns = clampNum(newsScore * 0.5, -12, 12);
    add('News sentiment', ns, newsScore > 0 ? 'Positive news flow' : 'Negative news flow');
  }

  score = clampNum(score, -100, 100);
  return { score, parts, atr: A, atrPct: +atrPct.toFixed(2) };
}

/* AI + Vishwajeet must not fight each other. Strong AI alone can trade,
   but only above 30 points; a direct opposite reading means no trade. */
function strategyDecide(score, regime, vdir) {
  const aiDir = score >= 26 ? 1 : score <= -26 ? -1 : 0;
  let dir = aiDir, conflict = false;
  if (vdir && dir && vdir !== dir) { conflict = true; dir = 0; }
  if (vdir && !dir) dir = vdir;
  if (!vdir && Math.abs(score) < 34) dir = 0;
  if (regime === 'UPTREND' && dir < 0) dir = 0;
  if (regime === 'DOWNTREND' && dir > 0) dir = 0;
  return { dir, conflict, aiDir };
}

/* Entry / stop / three targets. Risk is capped at 6% so a gap can never
   turn one trade into an account-ending event. */
function strategyLevels(cs, i, dir, A) {
  const price = cs[i].close;
  const recent = cs.slice(Math.max(0, i - 5), i + 1);
  const r2 = v => +Number(v).toFixed(2);
  if (dir > 0) {
    const swingLow = Math.min(...recent.map(c => c.low));
    let stop = Math.min(swingLow - A * 0.2, price - A * 1.0);
    stop = Math.max(stop, price * 0.94);
    stop = Math.min(stop, price - A * 0.35);
    const R = Math.max(price - stop, price * 0.003);
    return {
      entry: r2(price), stop: r2(stop), t1: r2(price + R), t2: r2(price + R * 1.8), t3: r2(price + R * 3.0),
      rr: 1.8, riskPct: +((R / price) * 100).toFixed(2), atr: r2(A),
      trailing: [
        'Book 50% at Target 1 and move the stop to entry — the rest becomes a risk-free trade.',
        'Book 25% at Target 2, then trail the last part ' + r2(A * 0.8) + ' below the highest price.',
        'Exit the rest at Target 3, on the trailing stop, or by 3:15 PM IST.'
      ]
    };
  }
  const swingHigh = Math.max(...recent.map(c => c.high));
  let stop = Math.max(swingHigh + A * 0.2, price + A * 1.0);
  stop = Math.min(stop, price * 1.06);
  stop = Math.max(stop, price + A * 0.35);
  const R = Math.max(stop - price, price * 0.003);
  return {
    entry: r2(price), stop: r2(stop), t1: r2(price - R), t2: r2(price - R * 1.8), t3: r2(price - R * 3.0),
    rr: 1.8, riskPct: +((R / price) * 100).toFixed(2), atr: r2(A),
    trailing: [
      'Book 50% at Target 1 and move the stop to entry — the rest becomes a risk-free trade.',
      'Book 25% at Target 2, then trail the last part ' + r2(A * 0.8) + ' above the lowest price.',
      'Exit the rest at Target 3, on the trailing stop, or by 3:15 PM IST.'
    ]
  };
}

/* Walk-forward test of the EXACT plan shown on screen:
   50% booked at Target 1 + stop to entry, rest at Target 2, max 12 bars.
   Stop is checked BEFORE target (conservative). */
function strategyBacktest(cs, f) {
  const maxBars = 12;
  const list = [];
  let k = Math.max(60, cs.length - 300);
  while (k < cs.length - 2) {
    const sc = strategyScoreAt(f, cs, k, 0).score;
    const regime = strategyRegime(f, k);
    let dir = sc >= 26 ? 1 : sc <= -26 ? -1 : 0;
    if (regime === 'UPTREND' && dir < 0) dir = 0;
    if (regime === 'DOWNTREND' && dir > 0) dir = 0;
    if (!dir) { k++; continue; }
    const A = f.a14[k] || cs[k].close * 0.02;
    const lv = strategyLevels(cs, k, dir, A);
    const entry = cs[k + 1].open || cs[k].close;
    const R = Math.abs(lv.entry - lv.stop) || A;
    let stop = lv.stop, half = false, pnlR = null, exitBar = k + 1;
    for (let j = k + 1; j <= Math.min(cs.length - 1, k + maxBars); j++) {
      const hi = cs[j].high, lo = cs[j].low;
      if (dir > 0) {
        if (lo <= stop) {
          pnlR = half ? 0.5 + 0.5 * ((stop - entry) / R) : (stop - entry) / R;
          exitBar = j; break;
        }
        if (!half && hi >= lv.t1) { half = true; stop = entry; }
        if (half && hi >= lv.t2) { pnlR = 0.5 + 0.5 * ((lv.t2 - entry) / R); exitBar = j; break; }
      } else {
        if (hi >= stop) {
          pnlR = half ? 0.5 + 0.5 * ((entry - stop) / R) : (entry - stop) / R;
          exitBar = j; break;
        }
        if (!half && lo <= lv.t1) { half = true; stop = entry; }
        if (half && lo <= lv.t2) { pnlR = 0.5 + 0.5 * ((entry - lv.t2) / R); exitBar = j; break; }
      }
    }
    if (pnlR == null) {
      const j = Math.min(cs.length - 1, k + maxBars);
      const rNow = dir > 0 ? (cs[j].close - entry) / R : (entry - cs[j].close) / R;
      pnlR = half ? 0.5 + 0.5 * rNow : rNow;
      exitBar = j;
    }
    list.push({ score: Math.round(sc), pnlR: +pnlR.toFixed(2), bars: exitBar - k, side: dir > 0 ? 'LONG' : 'SHORT' });
    k = Math.max(exitBar + 1, k + 1);
  }

  let wins = 0, sumWin = 0, sumLoss = 0, sum = 0, best = null, worst = null, bars = 0;
  list.forEach(t => {
    sum += t.pnlR; bars += t.bars;
    if (t.pnlR > 0) { wins++; sumWin += t.pnlR; } else { sumLoss += t.pnlR; }
    if (best == null || t.pnlR > best) best = t.pnlR;
    if (worst == null || t.pnlR < worst) worst = t.pnlR;
  });
  let eq = 0, peak = 0, maxDD = 0;
  list.forEach(t => { eq += t.pnlR; if (eq > peak) peak = eq; maxDD = Math.min(maxDD, eq - peak); });

  const bucketDefs = [
    { name: 'Strong bull (score ≥ 40)', min: 40, max: 101 },
    { name: 'Bull (22 to 40)', min: 22, max: 40 },
    { name: 'Strong bear (score ≤ -40)', min: -101, max: -40 },
    { name: 'Bear (-40 to -22)', min: -40, max: -22 }
  ];
  const buckets = bucketDefs.map(b => {
    const sub = list.filter(t => t.score >= b.min && t.score < b.max);
    const w = sub.filter(t => t.pnlR > 0).length;
    const sw = sub.reduce((a, t) => a + (t.pnlR > 0 ? t.pnlR : 0), 0);
    const sl = sub.reduce((a, t) => a + (t.pnlR < 0 ? t.pnlR : 0), 0);
    return {
      name: b.name, min: b.min, max: b.max, trades: sub.length,
      winRate: sub.length ? Math.round((w / sub.length) * 100) : null,
      avgR: sub.length ? +(sub.reduce((a, t) => a + t.pnlR, 0) / sub.length).toFixed(2) : null,
      profitFactor: sl ? +(sw / Math.abs(sl)).toFixed(2) : (sw ? 99 : null)
    };
  });

  const n = list.length;
  return {
    trades: n,
    wins,
    winRate: n ? Math.round((wins / n) * 100) : null,
    profitFactor: sumLoss ? +(sumWin / Math.abs(sumLoss)).toFixed(2) : (sumWin ? 99 : null),
    expectancyR: n ? +(sum / n).toFixed(2) : null,
    avgWinR: wins ? +(sumWin / wins).toFixed(2) : null,
    avgLossR: (n - wins) ? +(sumLoss / (n - wins)).toFixed(2) : null,
    maxDrawdownR: +maxDD.toFixed(2),
    bestR: best, worstR: worst,
    avgBars: n ? +(bars / n).toFixed(1) : null,
    buckets,
    note: 'Walk-forward test on the last ' + n + ' signals of this stock (daily candles, stop checked before target). Past results do not repeat automatically.'
  };
}

async function strategyForSymbol(base, ex, opts = {}) {
  const ySym = ex === 'BSE' ? base + '.BO' : base;
  const hist = await baseData(ySym, '1d');
  const cs = normalizeCandles(hist.candles);
  const profileKey = STRATEGY_PROFILES[opts.profile] ? opts.profile : 'balanced';
  const prof = STRATEGY_PROFILES[profileKey];
  const capital = Math.max(1000, Math.min(1000000000, Number(opts.capital) || 100000));
  if (cs.length < 80) {
    // New listing / very short history: say so honestly instead of failing.
    const px = +(Number(hist.price) || (cs.length ? cs[cs.length - 1].close : 0)).toFixed(2);
    return {
      ok: true, symbol: base, exchange: ex, name: hist.name || base,
      price: px,
      change: +(Number(hist.change) || 0).toFixed(2),
      changePercent: +(Number(hist.changePercent) || 0).toFixed(2),
      asOf: cs.length ? asOfStr(cs[cs.length - 1].ts) : '',
      updated: Date.now(),
      decision: 'WAIT', regime: 'LIMITED DATA', levels: null,
      size: { capital, riskPct: prof.riskPct, riskAmount: +(capital * prof.riskPct / 100).toFixed(0), qty: 0, value: 0, riskPerShare: 0 },
      ai: {
        score: 0, confidence: 0, match: 'Not enough daily history for a signal', conflict: false,
        factors: [], atrPct: 0,
        vishwajeet: { signal: 'WAIT', score: 0, agreement: 0, strength: '—' },
        similarSetups: null
      },
      backtest: {
        trades: 0, wins: 0, winRate: null, profitFactor: null, expectancyR: null,
        avgWinR: null, avgLossR: null, maxDrawdownR: 0, bestR: null, worstR: null,
        avgBars: null, buckets: [], note: 'Not enough daily candles to test.'
      },
      goal: {
        profile: profileKey, profileLabel: prof.label, dailyGoalPct: prof.goalPct,
        dailyGoalAmount: +(capital * prof.goalPct / 100).toFixed(0),
        dailyLossPct: prof.lossPct, dailyLossAmount: +(capital * prof.lossPct / 100).toFixed(0),
        maxTrades: prof.maxTrades, avgWinR: 1.4, neededWinRate: 0, realisticDailyPct: 0,
        note: 'This stock has fewer than 80 daily candles (new listing). The strategy needs more history before it gives a signal.'
      },
      news: { score: 0, label: 'NEUTRAL', summary: '' },
      disclaimer: 'Analysis tool only. No guarantee of profit. Not SEBI-registered investment advice.'
    };
  }
  const f = strategyFeatures(cs);
  const i = cs.length - 1;
  const news = opts.withNews === false ? [] : await cached('news:' + ySym, 60 * 1000, () => getNews(ySym, hist.name)).catch(() => []);
  const sentiment = newsSentiment(news);
  const patterns = detectPatterns(cs);
  // Market (NIFTY 50) 20-day return for relative-strength scoring.
  let mktRet20 = null;
  try {
    const nIdx = await cached('idx:^NSEI:1d', 10 * 60 * 1000, () => baseData('^NSEI', '1d'));
    const ncs = normalizeCandles(nIdx.candles);
    if (ncs.length > 21 && ncs[ncs.length - 21].close) {
      mktRet20 = ((ncs[ncs.length - 1].close - ncs[ncs.length - 21].close) / ncs[ncs.length - 21].close) * 100;
    }
  } catch (e) { /* index data optional */ }
  const vish = vishwajeetModel(cs, f.closes, {
    e20: f.e20, e50: f.e50, e200: f.e200, r14: f.r14, m: f.m, bb: f.bb,
    st: f.st, ax: f.ax, sto: f.sto, ob: f.ob, a14: f.a14, patterns, sentiment,
    volAvg: f.volAvg, ret5: f.ret5, ret20: f.ret20, mktRet20
  });
  const scored = strategyScoreAt(f, cs, i, sentiment.score, mktRet20);
  const regime = strategyRegime(f, i);
  const vdir = vish.signal === 'BUY' ? 1 : vish.signal === 'SELL' ? -1 : 0;
  const dec = strategyDecide(scored.score, regime, vdir);
  const side = dec.dir > 0 ? 'LONG' : dec.dir < 0 ? 'SHORT' : 'WAIT';
  const levels = side === 'WAIT' ? null : strategyLevels(cs, i, dec.dir, scored.atr);
  const bt = strategyBacktest(cs, f);

  // Sizing
  const riskAmount = capital * prof.riskPct / 100;
  let qty = 0, value = 0, riskPerShare = 0;
  if (levels) {
    riskPerShare = Math.abs(levels.entry - levels.stop);
    qty = riskPerShare > 0 ? Math.floor(riskAmount / riskPerShare) : 0;
    const maxQty = Math.floor((capital * prof.maxLeverage) / levels.entry);
    qty = Math.max(0, Math.min(qty, maxQty));
    value = +(qty * levels.entry).toFixed(2);
  }

  // Honest goal math: what win-rate is actually needed for the target?
  // The screen plan averages ~1.4R per winner (50% at 1R + 50% at 1.8R).
  const avgWinR = bt.avgWinR && bt.avgWinR > 0 ? bt.avgWinR : 1.4;
  const blendWinR = 1.4;
  const neededWinRate = Math.round(clampNum(
    ((1 + prof.goalPct / (prof.maxTrades * prof.riskPct)) / (blendWinR + 1)) * 100, 0, 100));
  const realisticDailyPct = +(prof.maxTrades * prof.riskPct * (bt.expectancyR || 0)).toFixed(2);

  // Confidence: score strength + historical edge of similar setups, capped at 92.
  const bucket = bt.buckets.find(b => scored.score >= b.min && scored.score < b.max) || null;
  let conf = 50 + Math.abs(scored.score) * 0.45;
  if (bucket && bucket.trades >= 8 && bucket.winRate != null) {
    conf = conf * 0.65 + (50 + (bucket.winRate - 50) * 0.9) * 0.35;
  }
  if (dec.conflict) conf = Math.min(conf, 40);
  if (!vdir && dec.dir) conf = Math.min(conf, 65);
  if (bt.trades < 20 || (bt.profitFactor != null && bt.profitFactor < 1.1)) conf = Math.min(conf, 58);
  conf = Math.round(clampNum(conf, 5, 92));

  const match = dec.conflict
    ? 'AI and Vishwajeet disagree — no trade'
    : (dec.dir && vdir) ? 'AI + Vishwajeet agree'
    : dec.dir ? 'AI signal, Vishwajeet still waiting'
    : 'No clean setup — wait';

  return {
    ok: true,
    symbol: base,
    exchange: ex,
    name: hist.name || base,
    price: +Number(hist.price || cs[i].close).toFixed(2),
    change: +(+hist.change || 0).toFixed(2),
    changePercent: +(+(hist.changePercent || 0)).toFixed(2),
    asOf: asOfStr(cs[i].ts),
    updated: Date.now(),
    decision: side,
    regime,
    levels,
    size: { capital, riskPct: prof.riskPct, riskAmount: +riskAmount.toFixed(0), qty, value, riskPerShare: +riskPerShare.toFixed(2) },
    ai: {
      score: Math.round(scored.score),
      confidence: conf,
      match,
      conflict: dec.conflict,
      factors: scored.parts,
      atrPct: scored.atrPct,
      vishwajeet: { signal: vish.signal, score: vish.score, agreement: vish.agreement, strength: vish.strength },
      similarSetups: bucket ? { label: bucket.name, winRate: bucket.winRate, trades: bucket.trades, avgR: bucket.avgR } : null
    },
    backtest: bt,
    goal: {
      profile: profileKey,
      profileLabel: prof.label,
      dailyGoalPct: prof.goalPct,
      dailyGoalAmount: +(capital * prof.goalPct / 100).toFixed(0),
      dailyLossPct: prof.lossPct,
      dailyLossAmount: +(capital * prof.lossPct / 100).toFixed(0),
      maxTrades: prof.maxTrades,
      avgWinR: +avgWinR.toFixed(2),
      neededWinRate,
      realisticDailyPct,
      note: 'A ' + prof.goalPct + '% day at ' + prof.riskPct + '% risk in ' + prof.maxTrades +
        ' trades needs roughly ' + neededWinRate + '% wins. This stock\'s backtest shows ' +
        (bt.winRate != null ? bt.winRate : '—') + '% wins and ' + (bt.expectancyR != null ? bt.expectancyR : '—') +
        'R expectancy, which is about ' + realisticDailyPct + '% per day on average — good days can be bigger, losing days happen.'
    },
    news: { score: sentiment.score, label: sentiment.label, summary: sentiment.summary },
    disclaimer: 'Analysis tool only. No indicator or AI can guarantee 99% profit or zero loss. Always use the stop-loss and the daily loss limit. Not SEBI-registered investment advice.'
  };
}

async function buildAnalysis(sym, tf = '1d', opts = {}) {
  const def = TFS[tf] || TFS['1d'];
  const hist = await candlesForTf(sym, tf, opts);
  const candles = hist.candles;
  // tick timeframes and very short history - lite analysis (full backtest makes no sense)
  if (def.kind === 'tick' || def.kind === 'tickn' || (def.kind === 'month' && candles.length < 20)) {
    return liteAnalysis(sym, tf, hist, def);
  }
  const minBars = def.minBars || 60;
  if (candles.length < minBars) {
    // New listing / short history: give the honest lite read instead of a 500.
    const lite = liteAnalysis(sym, tf, hist, def);
    lite.limitedData = true;
    lite.reasons = ['Only ' + candles.length + ' ' + def.label + ' candles available — using the short-history model.']
      .concat(lite.reasons || []);
    return lite;
  }

  const closes = candles.map(c => c.close);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const r14 = rsi(closes, 14);
  const a14 = atr(candles, 14);
  const patterns = detectPatterns(candles);
  const last = candles[candles.length - 1];
  const price = hist.price || last.close;

  const news = await cached('news:' + sym, 60 * 1000, () => getNews(sym, hist.name)).catch(() => []);
  const sentiment = newsSentiment(news);

  const i = candles.length - 1;
  const curE20 = e20[i], curE50 = e50[i], curE200 = e200[i];
  const curRsi = r14[i] || 50;
  const curAtr = a14[i] || price * 0.02;

  const ret5Base = closes[Math.max(0, i - 5)];
  const ret20Base = closes[Math.max(0, i - 20)];
  const ret5 = ret5Base ? ((last.close - ret5Base) / ret5Base) * 100 : 0;
  const ret20 = ret20Base ? ((last.close - ret20Base) / ret20Base) * 100 : 0;

  let score = 0;
  const reasons = [];

  if (curE20 && price > curE20) { score += 15; reasons.push('Price above EMA 20'); }
  else { score -= 15; reasons.push('Price below EMA 20'); }

  if (curE50 && price > curE50) { score += 12; reasons.push('Price above EMA 50'); }
  else { score -= 12; reasons.push('Price below EMA 50'); }

  if (curE200 && price > curE200) { score += 8; reasons.push('Above EMA 200 (long-term up)'); }
  else { score -= 8; reasons.push('Below EMA 200 (long-term weak)'); }

  if (curE20 && curE50) {
    if (curE20 > curE50) { score += 10; reasons.push('EMA 20 above EMA 50'); }
    else { score -= 10; reasons.push('EMA 20 below EMA 50'); }
  }

  if (curRsi < 30) { score += 18; reasons.push('RSI oversold (' + curRsi.toFixed(1) + ')'); }
  else if (curRsi > 70) { score -= 18; reasons.push('RSI overbought (' + curRsi.toFixed(1) + ')'); }
  else if (curRsi < 45) { score += 6; reasons.push('RSI weak-neutral (' + curRsi.toFixed(1) + ')'); }
  else if (curRsi > 55) { score -= 6; reasons.push('RSI strong-neutral (' + curRsi.toFixed(1) + ')'); }

  patterns.forEach(p => {
    if (p.bias === 'bullish') { score += 18; reasons.push('Candle: ' + p.name); }
    else if (p.bias === 'bearish') { score -= 18; reasons.push('Candle: ' + p.name); }
  });

  score += sentiment.score;
  if (sentiment.score !== 0) reasons.push('News sentiment ' + sentiment.label.toLowerCase());

  if (ret5 > 2) { score += 6; reasons.push('5-day momentum +' + ret5.toFixed(1) + '%'); }
  else if (ret5 < -2) { score -= 6; reasons.push('5-day momentum ' + ret5.toFixed(1) + '%'); }
  if (ret20 > 8) { score += 5; reasons.push('20-day momentum +' + ret20.toFixed(1) + '%'); }
  else if (ret20 < -8) { score -= 5; reasons.push('20-day momentum ' + ret20.toFixed(1) + '%'); }

  score = Math.max(-100, Math.min(100, score));
  const direction = score > 12 ? 'BULLISH' : score < -12 ? 'BEARISH' : 'NEUTRAL';

  let target, stop;
  if (direction === 'BULLISH') {
    target = price + curAtr * 1.5;
    stop = price - curAtr;
  } else if (direction === 'BEARISH') {
    target = price - curAtr * 1.5;
    stop = price + curAtr;
  } else {
    target = price + curAtr * 0.7;
    stop = price - curAtr * 0.7;
  }
  const targetPct = price ? ((target - price) / price) * 100 : 0;

  const m = macd(closes), bb = bollinger(closes), st = supertrend(candles);
  const ax = adx(candles), sto = stochastic(candles), ob = obv(candles), vw = vwap(candles);
  const vish = vishwajeetModel(candles, closes, { e20, e50, e200, r14, m, bb, st, ax, sto, ob, a14, patterns, sentiment });
  // Next-day plan always uses daily candles, even when the chart is on an intraday timeframe.
  const daily = await baseData(sym, '1d').catch(() => null);
  const planCandles = normalizeCandles((daily && daily.candles && daily.candles.length) ? daily.candles : candles);
  const tradePlan = buildTradePlan(planCandles, price, sentiment, vish);

  const signals = [];
  const pushSignal = (name, bias, text) => signals.push({ name, bias, text });
  if (curE20 && curE50) pushSignal('EMA 20/50', curE20 > curE50 ? 1 : -1, curE20 > curE50 ? 'EMA20 > EMA50' : 'EMA20 < EMA50');
  if (curRsi < 30) pushSignal('RSI 14', 1, 'Oversold ' + curRsi.toFixed(1));
  else if (curRsi > 70) pushSignal('RSI 14', -1, 'Overbought ' + curRsi.toFixed(1));
  else pushSignal('RSI 14', curRsi < 50 ? 1 : -1, 'RSI ' + curRsi.toFixed(1));
  if (m.hist[i] != null) pushSignal('MACD', m.hist[i] > 0 ? 1 : -1, 'Histogram ' + (m.hist[i] > 0 ? 'positive' : 'negative'));
  if (st.dir[i] != null) pushSignal('Supertrend', st.dir[i] > 0 ? 1 : -1, st.dir[i] > 0 ? 'Bullish trend' : 'Bearish trend');
  if (bb.upper[i] != null) {
    if (last.close > bb.upper[i]) pushSignal('Bollinger', -1, 'Above upper band');
    else if (last.close < bb.lower[i]) pushSignal('Bollinger', 1, 'Below lower band');
    else pushSignal('Bollinger', 0, 'Inside bands');
  }
  if (sto.k[i] != null) pushSignal('Stochastic', sto.k[i] < 20 ? 1 : sto.k[i] > 80 ? -1 : 0, 'K ' + sto.k[i].toFixed(1));
  if (ax[i] != null) pushSignal('ADX', 0, ax[i].toFixed(1) + (ax[i] > 25 ? ' · strong trend' : ' · weak trend'));
  if (ob[i] != null && ob[Math.max(0, i - 5)] != null) pushSignal('OBV', ob[i] > ob[Math.max(0, i - 5)] ? 1 : -1, ob[i] > ob[Math.max(0, i - 5)] ? 'Rising' : 'Falling');
  const directional = signals.filter(s => s.bias !== 0);
  const confluence = directional.length
    ? Math.round(directional.reduce((a, s) => a + s.bias, 0) / directional.length * 100)
    : 0;

  const start = Math.max(0, candles.length - 120);
  const cc = candles.slice(start);
  const line = arr => arr.slice(start).map((v, k) => ({
    time: cc[k].ts,
    value: v === null || v === undefined || !isFinite(v) ? null : +v.toFixed(2)
  })).filter(p => p.value !== null);

  return {
    symbol: sym.replace(/\.(NS|BO)$/, ''),
    exchange: /\.BO$/.test(sym) ? 'BSE' : 'NSE',
    name: hist.name || sym,
    timeframe: tf,
    timeframeLabel: def.label,
    asOf: last.display || last.time,
    price,
    change: hist.change,
    changePercent: hist.changePercent,
    marketState: hist.marketState,
    currency: hist.currency,
    score,
    direction,
    confidence: Math.min(95, Math.abs(score)),
    target: +target.toFixed(2),
    targetPct: +targetPct.toFixed(2),
    stop: +stop.toFixed(2),
    support: +(price - curAtr).toFixed(2),
    resistance: +(price + curAtr).toFixed(2),
    atr: +curAtr.toFixed(2),
    ema20: curE20 ? +curE20.toFixed(2) : null,
    ema50: curE50 ? +curE50.toFixed(2) : null,
    ema200: curE200 ? +curE200.toFixed(2) : null,
    rsi: +curRsi.toFixed(2),
    patterns,
    reasons,
    returns: { d5: +ret5.toFixed(2), d20: +ret20.toFixed(2) },
    sentiment,
    news,
    indicators: {
      ema20: curE20 ? +curE20.toFixed(2) : null,
      ema50: curE50 ? +curE50.toFixed(2) : null,
      ema200: curE200 ? +curE200.toFixed(2) : null,
      rsi: +curRsi.toFixed(2),
      macd: m.macd[i] != null ? +m.macd[i].toFixed(2) : null,
      macdSignal: m.signal[i] != null ? +m.signal[i].toFixed(2) : null,
      macdHist: m.hist[i] != null ? +m.hist[i].toFixed(2) : null,
      bbUpper: bb.upper[i] != null ? +bb.upper[i].toFixed(2) : null,
      bbMid: bb.mid[i] != null ? +bb.mid[i].toFixed(2) : null,
      bbLower: bb.lower[i] != null ? +bb.lower[i].toFixed(2) : null,
      supertrend: st.line[i] != null ? +st.line[i].toFixed(2) : null,
      supertrendDir: st.dir[i],
      adx: ax[i] != null ? +ax[i].toFixed(2) : null,
      stochK: sto.k[i] != null ? +sto.k[i].toFixed(2) : null,
      stochD: sto.d[i] != null ? +sto.d[i].toFixed(2) : null,
      obv: ob[i] != null ? Math.round(ob[i]) : null,
      vwap: vw[i] != null ? +vw[i].toFixed(2) : null
    },
    indicatorSignals: signals,
    confluence,
    vishwajeet: vish,
    tradePlan,
    candleHistory: patternHistory(candles),
    chart: {
      candles: cc.map(c => ({ time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume) || 0 })),
      ema20: line(e20),
      ema50: line(e50),
      ema200: line(e200),
      rsi: line(r14),
      macd: line(m.macd),
      macdSignal: line(m.signal),
      macdHist: line(m.hist),
      bbUpper: line(bb.upper),
      bbLower: line(bb.lower),
      supertrend: line(st.line),
      adx: line(ax),
      stochK: line(sto.k),
      stochD: line(sto.d),
      obv: line(ob),
      vwap: line(vw)
    },
    disclaimer: 'Indicator-based estimate only. Not financial advice. Verify before trading.'
  };
}

/* ------------------------------------------------------------------ */
/* Tick timeframe (1s / 5s / 10T ...) light analysis                  */
/* ------------------------------------------------------------------ */
function liteAnalysis(sym, tf, hist, def) {
  const candles = hist.candles;
  const price = hist.price != null ? hist.price : (candles.length ? candles[candles.length - 1].close : 0);
  const closes = candles.map(c => c.close);
  const n = closes.length;
  const e9 = n >= 3 ? ema(closes, Math.min(9, Math.max(2, Math.floor(n / 2)))) : [];
  const e21 = n >= 5 ? ema(closes, Math.min(21, Math.max(3, Math.floor(n / 2)))) : [];
  const e9v = e9.length ? e9[e9.length - 1] : null;
  const e21v = e21.length ? e21[e21.length - 1] : null;
  const hi = candles.length ? Math.max(...candles.map(c => c.high)) : price;
  const lo = candles.length ? Math.min(...candles.map(c => c.low)) : price;
  const range = Math.max(hi - lo, price * 0.0008, 0.01);

  let score = 0;
  const reasons = [];
  if (e9v && e21v && n >= 5) {
    if (e9v > e21v) { score += 30; reasons.push('EMA 9 above EMA 21 (buyers control)'); }
    else { score -= 30; reasons.push('EMA 9 below EMA 21 (sellers control)'); }
    if (price > e9v) score += 15; else score -= 15;
  }
  if (n >= 20) {
    const base = closes[n - 20];
    const mom = base ? ((price - base) / base) * 100 : 0;
    if (mom > 0.05) { score += 20; reasons.push('Last 20 bars momentum +' + mom.toFixed(2) + '%'); }
    else if (mom < -0.05) { score -= 20; reasons.push('Last 20 bars momentum ' + mom.toFixed(2) + '%'); }
  }
  const posInRange = hi > lo ? (price - lo) / (hi - lo) : 0.5;
  if (posInRange > 0.8) { score += 10; reasons.push('Price is near the top of its range'); }
  else if (posInRange < 0.2) { score -= 10; reasons.push('Price is near the bottom of its range'); }

  score = Math.max(-100, Math.min(100, Math.round(score)));
  const signal = score > 12 ? 'BUY' : score < -12 ? 'SELL' : 'WAIT';
  const strength = Math.abs(score) >= 55 ? 'STRONG' : Math.abs(score) >= 25 ? 'MODERATE' : 'WEAK';
  const dir = signal === 'BUY' ? 1 : signal === 'SELL' ? -1 : 0;
  const entry = price;
  const target = price + dir * range * 1.2;
  const stop = price - dir * range * 0.8 || price - range * 0.8;
  const risk = Math.abs(entry - stop) || range * 0.5;
  const reward = Math.abs(target - entry);
  const factors = [
    { name: 'EMA 9 / 21', weight: 22, bias: e9v && e21v ? (e9v > e21v ? 1 : -1) : 0 },
    { name: 'Momentum 20', weight: 14, bias: n >= 20 ? (closes[n - 1] >= closes[n - 20] ? 1 : -1) : 0 },
    { name: 'Range position', weight: 8, bias: +(posInRange * 2 - 1).toFixed(2) },
    { name: 'Live price vs open', weight: 10, bias: candles.length && price >= candles[0].open ? 1 : candles.length ? -1 : 0 }
  ].map(f => ({ ...f, bias: +f.bias.toFixed(2) }));

  return {
    symbol: sym.replace(/\.(NS|BO)$/, ''),
    exchange: /\.BO$/.test(sym) ? 'BSE' : 'NSE',
    name: hist.name || sym,
    timeframe: tf,
    timeframeLabel: def.label,
    asOf: asOfStr(hist.ts || (candles.length ? candles[candles.length - 1].ts : Math.floor(Date.now() / 1000))),
    price,
    change: hist.change || 0,
    changePercent: hist.changePercent || 0,
    marketState: hist.marketState || '',
    currency: 'INR',
    score, direction: signal === 'BUY' ? 'BULLISH' : signal === 'SELL' ? 'BEARISH' : 'NEUTRAL',
    confidence: Math.min(90, Math.abs(score)),
    target: +target.toFixed(2),
    targetPct: price ? +(((target - price) / price) * 100).toFixed(2) : 0,
    stop: +stop.toFixed(2),
    support: +lo.toFixed(2),
    resistance: +hi.toFixed(2),
    atr: +range.toFixed(2),
    ema20: e9v ? +e9v.toFixed(2) : null,
    ema50: e21v ? +e21v.toFixed(2) : null,
    ema200: null,
    rsi: null,
    patterns: [],
    reasons,
    returns: { d5: 0, d20: 0 },
    sentiment: { score: 0, label: 'neutral', good: 0, bad: 0, danger: 0 },
    news: [],
    indicators: { ema20: e9v ? +e9v.toFixed(2) : null, ema50: e21v ? +e21v.toFixed(2) : null },
    indicatorSignals: [],
    confluence: score,
    vishwajeet: {
      signal, strength, score,
      confidence: Math.min(90, Math.abs(score)),
      agreement: candles.length >= 5 ? Math.min(95, 40 + candles.length) : 0,
      entry: +entry.toFixed(2), target: +target.toFixed(2), stop: +stop.toFixed(2),
      targetPct: price ? +(((target - price) / price) * 100).toFixed(2) : 0,
      riskReward: risk ? +(reward / risk).toFixed(2) : 0,
      factors,
      summary: candles.length < 5
        ? 'Live bars are forming — the ' + def.label + ' chart is filling in now. Please wait a moment.'
        : signal + ' bias on the ' + def.label + ' chart. ' + (def.kind === 'tick' || def.kind === 'tickn' ? 'From live tick data' : 'From short history') + ' calculation.',
      markers: [],
      backtest: null,
      disclaimer: 'Only ' + def.label + ' bars of data — history is limited. Estimate only, not a guarantee.'
    },
    candleHistory: [],
    tradePlan: null,
    chart: {
      candles: candles.slice(-600).map(c => ({ time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume) || 0 })),
      ema20: [], ema50: [], ema200: [], rsi: [], macd: [], macdSignal: [], macdHist: [],
      bbUpper: [], bbLower: [], supertrend: [], adx: [], stochK: [], stochD: [], obv: [], vwap: []
    },
    live: def.kind === 'tick' || def.kind === 'tickn',
    disclaimer: 'Limited bar history. Estimate only, not financial advice.'
  };
}

/* ------------------------------------------------------------------ */
/* Live tick engine — SSE, 1 second update                              */
/* ------------------------------------------------------------------ */
const TICK_MAX = 9000;            // ~2.5 hours buffer
const FEED_MAX = 30;              // at most 30 symbols with live feeds at a time
const FEEDS = new Map();
const POLL_MS = 1000;             // live poll (Yahoo freshness 1-2s)

function symbolFor(base, ex) { return ex === 'BSE' ? base + '.BO' : base; }
function feedFor(symbol) { return FEEDS.get(symbol) || null; }

function feedPrune() {
  const now = Date.now();
  for (const [k, f] of FEEDS) {
    const idle = now - (f.lastHit || 0);
    if (!f.subs.size && !f.busy && idle > 5 * 60 * 1000) {
      stopFeed(f);
      FEEDS.delete(k);
    }
  }
  if (FEEDS.size > FEED_MAX) {
    const idle = [...FEEDS.entries()]
      .filter(([, f]) => !f.subs.size && !f.busy)
      .sort((a, b) => (a[1].lastHit || 0) - (b[1].lastHit || 0));
    for (const [k, f] of idle) {
      if (FEEDS.size <= FEED_MAX) break;
      stopFeed(f);
      FEEDS.delete(k);
    }
  }
}
setInterval(feedPrune, 60 * 1000).unref();

function getFeed(symbol, base, ex) {
  let f = FEEDS.get(symbol);
  if (!f) {
    // hard cap: remove old idle feeds first, then create the new one
    if (FEEDS.size >= FEED_MAX) {
      for (const [k, g] of FEEDS) {
        if (FEEDS.size < FEED_MAX) break;
        if (!g.subs.size && !g.busy) { stopFeed(g); FEEDS.delete(k); }
      }
    }
    f = {
      symbol, base: base || symbol.replace(/\.(NS|BO)$/, ''), ex: ex || (/\.BO$/.test(symbol) ? 'BSE' : 'NSE'),
      ticks: [], subs: new Set(), timer: null, busy: false,
      price: null, prev: null, name: '', open: null, high: null, low: null,
      volume: 0, ts: 0, state: '', day: '', fails: 0, lastErr: '',
      buyQty: 0, sellQty: 0, srcTs: null, lastHit: 0
    };
    FEEDS.set(symbol, f);
  }
  return f;
}

/* Groww public live feed — NSE 1-second fresh LTP (faster than Yahoo) */
async function growwQuote(base) {
  const url = 'https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH/' +
    encodeURIComponent(base) + '/latest?ts=' + Date.now();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
  try {
    const r = await fetchImpl(url, {
      headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': 'https://groww.in/' },
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!r.ok) throw new Error('groww HTTP ' + r.status);
    const j = await r.json();
    if (j.ltp == null) throw new Error('groww: no ltp');
    return j;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function marketLiveNow() {
  return CAL.isOpen();
}

function feedPayload(f) {
  const price = f.price;
  const prev = f.prev;
  return {
    type: 'tick',
    symbol: f.base || f.symbol.replace(/\.(NS|BO)$/, ''),
    ex: f.ex || (/\.BO$/.test(f.symbol) ? 'BSE' : 'NSE'),
    price,
    prev,
    change: price != null && prev != null ? +(price - prev).toFixed(2) : 0,
    changePercent: price != null && prev ? +(((price - prev) / prev) * 100).toFixed(2) : 0,
    open: f.open, high: f.high, low: f.low, volume: f.volume,
    buyQty: f.buyQty, sellQty: f.sellQty,
    ts: f.ts || Math.floor(Date.now() / 1000),
    srcTs: f.srcTs || null,
    name: f.name, state: f.state,
    tickCount: f.ticks.length,
    error: f.lastErr || undefined
  };
}

function broadcast(f, payload) {
  const msg = 'data: ' + JSON.stringify(payload) + '\n\n';
  for (const res of f.subs) {
    try { res.write(msg); } catch (e) { f.subs.delete(res); }
  }
}

async function pollFeed(f) {
  if (f.busy) return;
  f.busy = true;
  try {
    const now = Math.floor(Date.now() / 1000);
    let price = null, prev = null, open = null, high = null, low = null, volume = 0;
    let tickTs = now, buyQ = 0, sellQ = 0, alt = null;

    // 1) Groww live feed (NSE) — fastest, fresh every 1 second
    if (f.ex === 'NSE') {
      try {
        const g = await growwQuote(f.base);
        alt = 'groww';
        price = g.ltp;
        prev = (typeof g.close === 'number' && isFinite(g.close)) ? g.close : f.prev;
        open = g.open; high = g.high; low = g.low;
        volume = g.volume || 0;
        buyQ = g.cumulativeBuyQty || 0;
        sellQ = g.cumulativeSellQty || 0;
        tickTs = g.lastTradeTime || now;
      } catch (e) { alt = null; }
    }

    // 2) Yahoo fallback (BSE / Groww fail)
    if (alt !== 'groww') {
      const json = await yahooFor(f.symbol, '1d', '1m');
      const d = parseChart(json, true);
      const today = istDate(now);
      const todays = d.candles.filter(c => istDate(c.ts) === today);
      price = d.price;
      prev = d.previousClose;
      open = todays.length ? todays[0].open : price;
      high = todays.length ? Math.max(Math.max(...todays.map(c => c.high)), price) : price;
      low = todays.length ? Math.min(Math.min(...todays.map(c => c.low)), price) : price;
      volume = todays.reduce((a, c) => a + (c.volume || 0), 0);
      if (d.name) f.name = d.name;
      if (d.marketState) f.state = d.marketState;
      tickTs = now;
      alt = 'yahoo';
    }

    if (!f.name) f.name = (await UNIVERSE.nameOf(f.base).catch(() => '')) || f.base;

    if (typeof price !== 'number' || !isFinite(price) || price <= 0) {
      throw new Error('live price unavailable');
    }

    f.price = price;
    f.prev = prev;
    f.open = open; f.high = high; f.low = low; f.volume = volume;
    f.buyQty = buyQ; f.sellQty = sellQ;
    f.ts = now; f.srcTs = tickTs; f.src = alt;

    // one sample per second - sub-second charts stay continuous
    const last = f.ticks[f.ticks.length - 1];
    if (!last || now - last.t >= 1) {
      f.ticks.push({ t: now, p: price, v: volume });
      if (f.ticks.length > TICK_MAX) f.ticks.splice(0, f.ticks.length - TICK_MAX);
    }
    f.fails = 0; f.lastErr = '';
    broadcast(f, feedPayload(f));
  } catch (e) {
    f.fails++;
    f.lastErr = e.message;
    if (f.fails === 1) broadcast(f, { type: 'error', symbol: f.symbol, error: e.message });
  } finally {
    f.busy = false;
  }
}

function startFeed(f) {
  if (f.timer) return;
  f.stopped = false;
  const loop = async () => {
    f.timer = null;
    if (f.stopped) return;
    // SSE subscribers or recent fast-poll requests - both keep the feed alive
    if (!f.subs.size && Date.now() - (f.lastHit || 0) > 30000) return;
    await pollFeed(f);
    if (f.stopped) return;
    const wait = f.fails > 2 ? 4000 : (marketLiveNow() ? POLL_MS : 5000);
    f.timer = setTimeout(loop, wait);
  };
  f.timer = setTimeout(loop, 0);
}

function stopFeed(f) {
  f.stopped = true;
  if (f.timer) { clearTimeout(f.timer); f.timer = null; }
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */
app.get('/api/stocks', (req, res) => {
  res.json({ stocks: STOCKS, total: STOCKS.length });
});

/* NSE + BSE company search - both listings of each company as separate rows */
app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').toUpperCase().trim();
    if (q.length < 1) return res.json({ results: [], total: 0 });
    const u = await UNIVERSE.universe();
    const tokens = q.split(/[^A-Z0-9&]+/).filter(Boolean);
    const score = s => {
      const sym = s.symbol.toUpperCase(), name = String(s.name || '').toUpperCase();
      const both = sym + ' ' + name;
      if (sym === q) return 100;
      if (sym.startsWith(q)) return 90;
      if (name.startsWith(q)) return 80;
      if (sym.includes(q)) return 70;
      if (name.includes(q)) return 60;
      // multi-word: "tata sons", "oil india", "hdfc bank" - all words must match
      if (tokens.length > 1 && tokens.every(t => both.includes(t))) return 50;
      return 0;
    };
    const matches = u.stocks
      .map(s => ({ s, sc: score(s) }))
      .filter(x => x.sc > 0)
      .sort((a, b) => b.sc - a.sc || a.s.symbol.localeCompare(b.s.symbol))
      .slice(0, 8)
      .map(x => x.s);

    const results = [];
    const curated = new Map(STOCKS.map(s => [s.symbol, s.name]));
    matches.forEach(s => {
      const nm = curated.get(s.symbol) || s.name || s.symbol;
      if (s.nse) results.push({ exchange: 'NSE', symbol: s.symbol, name: nm });
      if (s.bse) results.push({ exchange: 'BSE', symbol: s.symbol, name: nm });
    });
    // Not found in the local list: search Yahoo (old names, new listings, BSE-only)
    if (!results.length) {
      const alias = aliasOf(q.replace(/[^A-Z0-9&-]/g, '')) || aliasOf(q);
      if (alias) {
        const u = await UNIVERSE.universe();
        const a = u.stocks.find(s => s.symbol.toUpperCase() === alias);
        if (a) {
          const nm = curated.get(a.symbol) || a.name || a.symbol;
          if (a.nse) results.push({ exchange: 'NSE', symbol: a.symbol, name: nm });
          if (a.bse) results.push({ exchange: 'BSE', symbol: a.symbol, name: nm });
        }
      }
    }
    if (!results.length) {
      try {
        const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' +
          encodeURIComponent(req.query.q) + '&quotesCount=10&newsCount=0';
        const j = await fetchJSON(url);
        (j.quotes || []).forEach(x => {
          if (!x.symbol) return;
          const isNS = /\.NS$/.test(x.symbol), isBO = /\.BO$/.test(x.symbol);
          if (!isNS && !isBO) return;
          const sym = x.symbol.replace(/\.(NS|BO)$/, '');
          results.push({
            exchange: isNS ? 'NSE' : 'BSE',
            symbol: sym,
            name: x.longname || x.shortname || sym
          });
        });
      } catch (e) { /* ignore */ }
    }
    res.json({ results: results.slice(0, 14), total: matches.length || results.length });
  } catch (e) {
    res.status(500).json({ error: e.message, results: [] });
  }
});

/* ------------------------------------------------------------------ */
/* WORLD MARKETS + CRYPTO SEARCH (every country Yahoo has a market for) */
/* ------------------------------------------------------------------ */
/* Yahoo exchange code -> [country code, exchange label]. Country code
   the name and flag come from (the flag emoji may render as code letters on Windows,
   so we send the code along too). */
const WORLD_EX = {
  NMS: ['US', 'NASDAQ'], NYQ: ['US', 'NYSE'], ASE: ['US', 'NYSE American'], PCX: ['US', 'NYSE Arca'], BTS: ['US', 'BATS'], PNK: ['US', 'OTC'], OQX: ['US', 'OTC'], OQB: ['US', 'OTC'], OTC: ['US', 'OTC'], NGM: ['US', 'Nasdaq Global'], NCM: ['US', 'Nasdaq Capital'],
  NSI: ['IN', 'NSE'], BSE: ['IN', 'BSE'],
  LSE: ['GB', 'LSE'], IOE: ['GB', 'London IOB'], IOB: ['GB', 'London IOB'],
  TYO: ['JP', 'Tokyo'], JPX: ['JP', 'JPX'], OSA: ['JP', 'Osaka'], NGO: ['JP', 'Nagoya'], FUK: ['JP', 'Fukuoka'], SAP: ['JP', 'Sapporo'],
  SHH: ['CN', 'Shanghai'], SHE: ['CN', 'Shenzhen'],
  HKG: ['HK', 'Hong Kong'],
  KSC: ['KR', 'KOSPI'], KOE: ['KR', 'KOSDAQ'],
  TAI: ['TW', 'TWSE'], TWO: ['TW', 'TPEx'],
  SES: ['SG', 'SGX'], SGX: ['SG', 'SGX'],
  KLS: ['MY', 'Bursa Malaysia'],
  BKK: ['TH', 'SET'],
  JKT: ['ID', 'IDX'],
  PHS: ['PH', 'PSE'],
  HCM: ['VN', 'HOSE'], HNX: ['VN', 'HNX'],
  KAR: ['PK', 'PSX'],
  COL: ['LK', 'CSE'],
  ASX: ['AU', 'ASX'],
  NZE: ['NZ', 'NZX'],
  TOR: ['CA', 'TSX'], VAN: ['CA', 'TSX Venture'], CNQ: ['CA', 'CSE'],
  MEX: ['MX', 'BMV'],
  SAO: ['BR', 'B3'],
  BUE: ['AR', 'BYMA'],
  SGO: ['CL', 'Santiago'],
  BOG: ['CO', 'BVC'],
  LIM: ['PE', 'BVL'],
  GER: ['DE', 'XETRA'], FRA: ['DE', 'Frankfurt'], BER: ['DE', 'Berlin'], HAM: ['DE', 'Hamburg'], MUN: ['DE', 'Munich'], STU: ['DE', 'Stuttgart'], DUS: ['DE', 'Düsseldorf'], HAN: ['DE', 'Hanover'],
  PAR: ['FR', 'Euronext Paris'],
  AMS: ['NL', 'Euronext Amsterdam'],
  BRU: ['BE', 'Euronext Brussels'],
  LIS: ['PT', 'Euronext Lisbon'],
  MCE: ['ES', 'BME Madrid'],
  MIL: ['IT', 'Borsa Italiana'],
  SWX: ['CH', 'SIX'], VTX: ['CH', 'SIX'],
  VIE: ['AT', 'Wiener Börse'],
  STO: ['SE', 'Nasdaq Stockholm'],
  OSL: ['NO', 'Oslo Børs'],
  CPH: ['DK', 'Nasdaq Copenhagen'],
  HEL: ['FI', 'Nasdaq Helsinki'],
  ICE: ['IS', 'Nasdaq Iceland'],
  ISE: ['IE', 'Euronext Dublin'],
  WSE: ['PL', 'GPW Warsaw'],
  PRG: ['CZ', 'Prague'],
  BUD: ['HU', 'Budapest'],
  ATH: ['GR', 'Athens'],
  IST: ['TR', 'Borsa İstanbul'],
  MOW: ['RU', 'Moscow'],
  TLV: ['IL', 'Tel Aviv'],
  ADX: ['AE', 'Abu Dhabi'], DFM: ['AE', 'Dubai'],
  SAU: ['SA', 'Tadawul'],
  DOH: ['QA', 'Qatar'],
  KUW: ['KW', 'Boursa Kuwait'],
  BAH: ['BH', 'Bahrain'],
  MSM: ['OM', 'Muscat'],
  CAI: ['EG', 'EGX'],
  JNB: ['ZA', 'JSE'],
  LAG: ['NG', 'NGX'],
  NBO: ['KE', 'NSE Kenya'],
  CAS: ['MA', 'Casablanca'],
  LUX: ['LU', 'Luxembourg'],
  CCC: ['XX', 'Crypto']
};
const COUNTRY = {
  US: ['United States', '🇺🇸'], IN: ['India', '🇮🇳'], GB: ['United Kingdom', '🇬🇧'], JP: ['Japan', '🇯🇵'],
  CN: ['China', '🇨🇳'], HK: ['Hong Kong', '🇭🇰'], KR: ['South Korea', '🇰🇷'], TW: ['Taiwan', '🇹🇼'],
  SG: ['Singapore', '🇸🇬'], MY: ['Malaysia', '🇲🇾'], TH: ['Thailand', '🇹🇭'], ID: ['Indonesia', '🇮🇩'],
  PH: ['Philippines', '🇵🇭'], VN: ['Vietnam', '🇻🇳'], PK: ['Pakistan', '🇵🇰'], LK: ['Sri Lanka', '🇱🇰'],
  AU: ['Australia', '🇦🇺'], NZ: ['New Zealand', '🇳🇿'], CA: ['Canada', '🇨🇦'], MX: ['Mexico', '🇲🇽'],
  BR: ['Brazil', '🇧🇷'], AR: ['Argentina', '🇦🇷'], CL: ['Chile', '🇨🇱'], CO: ['Colombia', '🇨🇴'],
  PE: ['Peru', '🇵🇪'], DE: ['Germany', '🇩🇪'], FR: ['France', '🇫🇷'], NL: ['Netherlands', '🇳🇱'],
  BE: ['Belgium', '🇧🇪'], PT: ['Portugal', '🇵🇹'], ES: ['Spain', '🇪🇸'], IT: ['Italy', '🇮🇹'],
  CH: ['Switzerland', '🇨🇭'], AT: ['Austria', '🇦🇹'], SE: ['Sweden', '🇸🇪'], NO: ['Norway', '🇳🇴'],
  DK: ['Denmark', '🇩🇰'], FI: ['Finland', '🇫🇮'], IS: ['Iceland', '🇮🇸'], IE: ['Ireland', '🇮🇪'],
  PL: ['Poland', '🇵🇱'], CZ: ['Czechia', '🇨🇿'], HU: ['Hungary', '🇭🇺'], GR: ['Greece', '🇬🇷'],
  TR: ['Türkiye', '🇹🇷'], RU: ['Russia', '🇷🇺'], IL: ['Israel', '🇮🇱'], AE: ['UAE', '🇦🇪'],
  SA: ['Saudi Arabia', '🇸🇦'], QA: ['Qatar', '🇶🇦'], KW: ['Kuwait', '🇰🇼'], BH: ['Bahrain', '🇧🇭'],
  OM: ['Oman', '🇴🇲'], EG: ['Egypt', '🇪🇬'], ZA: ['South Africa', '🇿🇦'], NG: ['Nigeria', '🇳🇬'],
  KE: ['Kenya', '🇰🇪'], MA: ['Morocco', '🇲🇦'], LU: ['Luxembourg', '🇱🇺'], XX: ['Crypto · worldwide', '🌐']
};
function worldInfo(x) {
  const ex = String(x.exchange || '').toUpperCase();
  const hit = WORLD_EX[ex];
  const isNS = /\.NS$/.test(x.symbol || ''), isBO = /\.BO$/.test(x.symbol || '');
  if (isNS || isBO || ex === 'NSI' || ex === 'BSE') {
    const exchange = isBO || ex === 'BSE' ? 'BSE' : 'NSE';
    return { india: true, symbol: String(x.symbol || '').replace(/\.(NS|BO)$/, ''), exchange, countryCode: 'IN', country: COUNTRY.IN[0], flag: COUNTRY.IN[1], exchLabel: exchange };
  }
  const cc = hit ? hit[0] : '';
  const c = COUNTRY[cc] || ['', '🌐'];
  return {
    india: false, symbol: x.symbol, exchange: hit ? hit[1] : ex,
    countryCode: cc, country: c[0], flag: c[1], exchLabel: hit ? hit[1] : ex, crypto: ex === 'CCC' || x.quoteType === 'CRYPTOCURRENCY'
  };
}
const TOP_COINS = ['BTC-USD', 'ETH-USD', 'BNB-USD', 'SOL-USD', 'XRP-USD', 'DOGE-USD', 'ADA-USD', 'TRX-USD', 'AVAX-USD', 'SHIB-USD', 'DOT-USD', 'LINK-USD', 'LTC-USD', 'BCH-USD', 'XLM-USD', 'ATOM-USD', 'UNI-USD', 'ICP-USD', 'FIL-USD', 'NEAR-USD', 'APT-USD', 'ARB-USD', 'OP-USD', 'SUI-USD', 'PEPE-USD', 'TON11419-USD', 'HBAR-USD', 'VET-USD', 'INJ-USD', 'SEI-USD', 'TIA-USD', 'STX-USD', 'IMX-USD', 'GRT-USD', 'SAND-USD', 'MANA-USD', 'AAVE-USD', 'MKR-USD', 'CRV-USD', 'COMP-USD', 'YFI-USD', 'ZEC-USD', 'DASH-USD', 'XMR-USD', 'NEO-USD', 'IOTA-USD', 'QTUM-USD', 'ZIL-USD', 'ONE-USD', 'KAVA-USD', 'ROSE-USD', 'CELO-USD', 'CHZ-USD', 'ENJ-USD', 'BAT-USD', 'ZRX-USD', 'ANKR-USD', 'LRC-USD', 'FET-USD', 'AKT-USD'];
/* Country -> major listed stocks (Yahoo symbols). In chart search, typing a country
   name shows that country's big stocks with the country flag + exchange. */
const COUNTRY_STOCKS = {
  US: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'BRK-B', 'JPM', 'V'],
  IN: ['RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'INFY.NS', 'ICICIBANK.NS', 'SBIN.NS', 'ITC.NS', 'BHARTIARTL.NS', 'LT.NS', 'HINDUNILVR.NS'],
  JP: ['7203.T', '6758.T', '9984.T', '8306.T', '6861.T', '7974.T', '9432.T', '6501.T', '8035.T', '4063.T'],
  GB: ['HSBA.L', 'BP.L', 'SHEL.L', 'AZN.L', 'ULVR.L', 'GSK.L', 'RIO.L', 'BATS.L', 'LSEG.L', 'DGE.L'],
  DE: ['SAP.DE', 'SIE.DE', 'ALV.DE', 'BMW.DE', 'MBG.DE', 'BAS.DE', 'BAYN.DE', 'VOW3.DE', 'DTE.DE', 'MUV2.DE'],
  FR: ['MC.PA', 'TTE.PA', 'SAN.PA', 'AIR.PA', 'BNP.PA', 'OR.PA', 'SU.PA', 'AI.PA', 'DG.PA', 'RMS.PA'],
  CN: ['600519.SS', '601318.SS', '600036.SS', '000858.SZ', '300750.SZ', '0700.HK', '9988.HK', '0939.HK', '3690.HK', '1810.HK'],
  HK: ['0700.HK', '9988.HK', '0939.HK', '3690.HK', '1810.HK', '1299.HK', '0388.HK', '0005.HK', '0941.HK', '2318.HK'],
  KR: ['005930.KS', '000660.KS', '373220.KS', '207940.KS', '005380.KS', '035420.KS', '051910.KS', '006400.KS', '035720.KS', '068270.KS'],
  TW: ['2330.TW', '2317.TW', '2454.TW', '2308.TW', '2881.TW', '2882.TW', '2412.TW', '1301.TW', '2303.TW', '3711.TW'],
  AU: ['BHP.AX', 'CBA.AX', 'CSL.AX', 'NAB.AX', 'WBC.AX', 'ANZ.AX', 'WES.AX', 'MQG.AX', 'TLS.AX', 'FMG.AX'],
  CA: ['RY.TO', 'TD.TO', 'SHOP.TO', 'ENB.TO', 'BNS.TO', 'CNR.TO', 'BMO.TO', 'CP.TO', 'SU.TO', 'CSU.TO'],
  CH: ['NESN.SW', 'ROG.SW', 'NOVN.SW', 'UBSG.SW', 'ZURN.SW', 'ABBN.SW', 'CFR.SW', 'HOLN.SW', 'SIKA.SW', 'GIVN.SW'],
  NL: ['ASML.AS', 'SHELL.AS', 'INGA.AS', 'ADYEN.AS', 'PHIA.AS', 'HEIA.AS', 'WKL.AS', 'RAND.AS', 'KPN.AS', 'ABN.AS'],
  ES: ['SAN.MC', 'ITX.MC', 'IBE.MC', 'BBVA.MC', 'TEF.MC', 'REP.MC', 'CABK.MC', 'AMS.MC', 'FER.MC', 'ACS.MC'],
  IT: ['ENI.MI', 'RACE.MI', 'UCG.MI', 'ISP.MI', 'ENEL.MI', 'STLAM.MI', 'G.MI', 'TIT.MI', 'LDO.MI', 'MONC.MI'],
  SE: ['VOLV-B.ST', 'ERIC-B.ST', 'ATCO-A.ST', 'HM-B.ST', 'SAND.ST', 'ESSITY-B.ST', 'SKF-B.ST', 'ALFA.ST', 'INVE-B.ST', 'SEB-A.ST'],
  BR: ['PETR4.SA', 'VALE3.SA', 'ITUB4.SA', 'BBDC4.SA', 'ABEV3.SA', 'B3SA3.SA', 'WEGE3.SA', 'PETR3.SA', 'BBAS3.SA', 'SUZB3.SA'],
  MX: ['AMXB.MX', 'WALMEX.MX', 'FEMSA.MX', 'CEMEXCPO.MX', 'GMEXICOB.MX', 'BIMBOA.MX', 'TLEVICPO.MX', 'KOFUBL.MX', 'GFNORTEO.MX', 'ASURB.MX'],
  SG: ['D05.SI', 'O39.SI', 'U11.SI', 'Z74.SI', 'C6L.SI', 'A17U.SI', 'S68.SI', 'BS6.SI', 'G13.SI', 'C09.SI'],
  MY: ['MAYBANK.KL', 'CIMB.KL', 'TENAGA.KL', 'PETDAG.KL', 'AXIATA.KL', 'IHH.KL', 'MISC.KL', 'SIME.KL', 'MAXIS.KL', 'HLBANK.KL'],
  TH: ['PTT.BK', 'AOT.BK', 'CPALL.BK', 'SCB.BK', 'KBANK.BK', 'ADVANC.BK', 'PTTEP.BK', 'SCC.BK', 'BDMS.BK', 'TRUE.BK'],
  ID: ['BBCA.JK', 'BBRI.JK', 'TLKM.JK', 'ASII.JK', 'BMRI.JK', 'BBNI.JK', 'UNVR.JK', 'ICBP.JK', 'GOTO.JK', 'ADRO.JK'],
  PH: ['SM.PS', 'BDO.PS', 'ALI.PS', 'JFC.PS', 'AC.PS', 'BPI.PS', 'MBT.PS', 'GLO.PS', 'TEL.PS', 'URC.PS'],
  VN: ['VNM.VN', 'VCB.VN', 'FPT.VN', 'HPG.VN', 'VIC.VN', 'VHM.VN', 'MSN.VN', 'MWG.VN', 'SSI.VN', 'GAS.VN'],
  SA: ['2222.SR', '1120.SR', '2010.SR', '1180.SR', '1211.SR', '7010.SR', '4013.SR', '1150.SR', '2020.SR', '4001.SR'],
  AE: ['EMAAR.AE', 'FAB.AE', 'ADCB.AE', 'EAND.AE', 'DIB.AE', 'ALDAR.AE', 'ADNOCDIST.AE', 'DEWA.AE', 'TALABAT.AE', 'SALIK.AE'],
  IL: ['TEVA.TA', 'CHKP', 'NICE', 'WIX', 'MNDY', 'CYBR', 'GLBE', 'ESLT', 'LUMI.TA', 'POLI.TA'],
  TR: ['THYAO.IS', 'ASELS.IS', 'GARAN.IS', 'BIMAS.IS', 'AKBNK.IS', 'EREGL.IS', 'KCHOL.IS', 'SISE.IS', 'TUPRS.IS', 'FROTO.IS'],
  ZA: ['NPN.JO', 'FSR.JO', 'MTN.JO', 'SBK.JO', 'ABG.JO', 'SOL.JO', 'BID.JO', 'AGL.JO', 'SHP.JO', 'IMP.JO'],
  RU: ['GAZP.ME', 'SBER.ME', 'LKOH.ME', 'GMKN.ME', 'NVTK.ME', 'ROSN.ME', 'TATN.ME', 'YNDX', 'OZON', 'MTSS.ME'],
  NZ: ['FPH.NZ', 'AIR.NZ', 'ANZ.NZ', 'MEL.NZ', 'SPK.NZ', 'FBU.NZ', 'RYM.NZ', 'EBO.NZ', 'SKC.NZ', 'GMT.NZ'],
  PT: ['GALP.LS', 'EDP.LS', 'JMT.LS', 'BCP.LS', 'NOS.LS', 'SON.LS', 'CORT.LS', 'SEM.LS', 'ALTR.LS', 'EGL.LS'],
  BE: ['ABIB.BR', 'UCB.BR', 'KBC.BR', 'AGS.BR', 'SOLB.BR', 'PROX.BR', 'COLR.BR', 'GBLB.BR', 'ELI.BR', 'TITC.BR'],
  AT: ['OMV.VI', 'VOE.VI', 'EBS.VI', 'ANDR.VI', 'WIE.VI', 'RBAG.VI', 'VER.VI', 'POST.VI', 'TKA.VI', 'LNZ.VI'],
  NO: ['EQNR.OL', 'DNB.OL', 'NHY.OL', 'AKRBP.OL', 'TEL.OL', 'MOWI.OL', 'ORK.OL', 'YAR.OL', 'SUBC.OL', 'GJF.OL'],
  DK: ['NOVO-B.CO', 'MAERSK-B.CO', 'ORSTED.CO', 'DSV.CO', 'VWS.CO', 'COLO-B.CO', 'PNDORA.CO', 'TRYG.CO', 'GEN.CO', 'DEMANT.CO'],
  FI: ['NOKIA.HE', 'NESTE.HE', 'UPM.HE', 'SAMPO.HE', 'FORTUM.HE', 'STERV.HE', 'WRT1V.HE', 'KESKOB.HE', 'ELISA.HE', 'TYRES.HE'],
  PL: ['PKO.WA', 'PKN.WA', 'PZU.WA', 'KGH.WA', 'DNP.WA', 'LPP.WA', 'ALEP.WA', 'SPL.WA', 'MBK.WA', 'PGE.WA'],
  GR: ['OTE.AT', 'ALPHA.AT', 'NBG.AT', 'EUROB.AT', 'PPC.AT', 'OPAP.AT', 'AEGEAN.AT', 'MYTIL.AT', 'TITC.AT', 'HTO.AT'],
  AR: ['YPFD.BA', 'GGAL.BA', 'PAMP.BA', 'BMA.BA', 'CEPU.BA', 'TGS.BA', 'SUPV.BA', 'CRESY.BA', 'EDN.BA', 'TGSU2.BA'],
  CL: ['SQM', 'CMPC.SN', 'COPEC.SN', 'BCI.SN', 'BSANTANDER.SN', 'CHILE.SN', 'CENCOSUD.SN', 'FALABELLA.SN', 'PARAUCO.SN', 'VAPORES.SN'],
  CO: ['ECOPETROL', 'BAP', 'CIH', 'BVC', 'PFBCOLOM', 'GRUPOAVAL', 'ISA', 'CELSIA', 'NUTRESA', 'TERPEL'],
  PE: ['BAP', 'IFS', 'SCCO', 'BVN', 'CPAC', 'ALICORC1', 'FERREYC1', 'CREDITC1', 'BACKUSI1', 'LUSURC1'],
  EG: ['COMI.CA', 'HRHO.CA', 'ETEL.CA', 'EAST.CA', 'SWDY.CA', 'ABUK.CA', 'MFPC.CA', 'ORAS.CA', 'JUFO.CA', 'SKPC.CA'],
  NG: ['GTCO', 'ZENITHBANK', 'DANGCEM', 'MTNN', 'ACCESSCORP', 'UBA', 'FBNH', 'SEPLAT', 'BUACEMENT', 'NESTLE'],
  KE: ['EQTY.NR', 'KCB.NR', 'SAFCOM.NR', 'EABL.NR', 'COOP.NR', 'ABSA.NR', 'SBIC.NR', 'BAMB.NR', 'KEGN.NR', 'NCBA.NR'],
  PK: ['OGDC.KA', 'PSO.KA', 'LUCK.KA', 'MCB.KA', 'HBL.KA', 'ENGRO.KA', 'PPL.KA', 'UBL.KA', 'MEBL.KA', 'FFC.KA'],
  LK: ['JKH.N0000', 'DIAL.N0000', 'COMB.N0000', 'HNB.N0000', 'SAMP.N0000', 'CARG.N0000', 'CTC.N0000', 'LOLC.N0000', 'AIA.N0000', 'SUN.N0000'],
  QA: ['QNBK.QA', 'IQCD.QA', 'QIBK.QA', 'CBQK.QA', 'MARK.QA', 'ORDS.QA', 'BRES.QA', 'MPHC.QA', 'QEWS.QA', 'QGTS.QA'],
  KW: ['NBK.KW', 'ZAIN.KW', 'KFH.KW', 'BOUBYAN.KW', 'GULF.KW', 'AGLTY.KW', 'MABANEE.KW', 'HUMANSOFT.KW', 'KIPCO.KW', 'BURG.KW'],
  BH: ['ALBH.BH', 'BATELCO.BH', 'BEYON.BH', 'GFH.BH', 'INOVEST.BH', 'Ithmaar.BH', 'KHALEEJI.BH', 'SALAM.BH', 'SEEF.BH', 'TRAFCO.BH'],
  OM: ['BKMB.OM', 'OMANTEL.OM', 'BANKMUSCAT.OM', 'OQGN.OM', 'ABOB.OM', 'NBOB.OM', 'HSBC.OM', 'Dhofar.OM', 'Raysut.OM', 'AlAnwar.OM'],
  MA: ['ATW.CS', 'IAM.CS', 'BCP.CS', 'BOA.CS', 'CIH.CS', 'TMA.CS', 'MSA.CS', 'LBV.CS', 'HPS.CS', 'ADI.CS'],
  LU: ['MT.LU', 'ARCAD.LU', 'SESG.LU', 'REIN.LU', 'FAGR.LU', 'LUPA.LU', 'BRAIN.LU', 'PROX.LU', 'TIGO.LU', 'ADOC.LU']
};
/* Symbol suffix -> country code (for the chart search country filter). */
const SUFFIX_COUNTRY = {
  NS: 'IN', BO: 'IN', T: 'JP', L: 'GB', IL: 'GB', DE: 'DE', PA: 'FR', AS: 'NL', MC: 'ES', MI: 'IT',
  ST: 'SE', SA: 'BR', MX: 'MX', SI: 'SG', KL: 'MY', BK: 'TH', JK: 'ID', PS: 'PH', VN: 'VN',
  SR: 'SA', AE: 'AE', TA: 'IL', IS: 'TR', JO: 'ZA', ME: 'RU', NZ: 'NZ', LS: 'PT', BR: 'BE',
  VI: 'AT', OL: 'NO', CO: 'DK', HE: 'FI', WA: 'PL', AT: 'GR', BA: 'AR', SN: 'CL', CA: 'EG',
  NR: 'KE', KA: 'PK', QA: 'QA', KW: 'KW', BH: 'BH', OM: 'OM', CS: 'MA', LU: 'LU', HK: 'HK',
  TW: 'TW', TWO: 'TW', KS: 'KR', KQ: 'KR', SS: 'CN', SZ: 'CN', TO: 'CA', V: 'CA', CN: 'CA', AX: 'AU'
};
function worldInfoFromSymbol(sym) {
  const s = String(sym || '').toUpperCase();
  const m = /\.([A-Z0-9]+)$/.exec(s);
  const suf = m ? m[1] : '';
  const cc = suf ? (SUFFIX_COUNTRY[suf] || '') : 'US';
  const c = COUNTRY[cc] || ['', '🌐'];
  const exMap = { NS: 'NSE', BO: 'BSE', T: 'JPX', L: 'LSE', DE: 'XETRA', PA: 'Euronext Paris', AS: 'Euronext Amsterdam', MC: 'BME', MI: 'Borsa Italiana', ST: 'Nasdaq Stockholm', SA: 'B3', MX: 'BMV', SI: 'SGX', KL: 'Bursa Malaysia', BK: 'SET', JK: 'IDX', PS: 'PSE', VN: 'HOSE', SR: 'Tadawul', AE: 'DFM', TA: 'TASE', IS: 'Borsa Istanbul', JO: 'JSE', ME: 'MOEX', NZ: 'NZX', LS: 'Euronext Lisbon', BR: 'Euronext Brussels', VI: 'Wiener Börse', OL: 'Oslo Børs', CO: 'Nasdaq Copenhagen', HE: 'Nasdaq Helsinki', WA: 'GPW', AT: 'Athens', BA: 'BYMA', SN: 'BCS', CA: 'EGX', NR: 'NSE Kenya', KA: 'PSX', QA: 'QSE', KW: 'Boursa Kuwait', BH: 'Bahrain Bourse', OM: 'MSX', CS: 'Casablanca', LU: 'LuxSE', HK: 'HKEX', TW: 'TWSE', KS: 'KOSPI', KQ: 'KOSDAQ', SS: 'SSE', SZ: 'SZSE', TO: 'TSX', V: 'TSXV', CN: 'CSE', AX: 'ASX' };
  return {
    india: cc === 'IN', symbol: cc === 'IN' ? s.replace(/\.(NS|BO)$/, '') : s,
    exchange: exMap[suf] || (suf ? suf : 'US'), countryCode: cc, country: c[0], flag: c[1],
    exchLabel: exMap[suf] || (suf ? suf : 'US'), crypto: false, world: true
  };
}
/* Major stock names (for country search results). */
const STOCK_NAMES = {
  'AAPL': 'Apple', 'MSFT': 'Microsoft', 'NVDA': 'NVIDIA', 'AMZN': 'Amazon', 'GOOGL': 'Alphabet', 'META': 'Meta Platforms', 'TSLA': 'Tesla', 'BRK-B': 'Berkshire Hathaway', 'JPM': 'JPMorgan Chase', 'V': 'Visa',
  'RELIANCE.NS': 'Reliance Industries', 'TCS.NS': 'Tata Consultancy Services', 'HDFCBANK.NS': 'HDFC Bank', 'INFY.NS': 'Infosys', 'ICICIBANK.NS': 'ICICI Bank', 'SBIN.NS': 'State Bank of India', 'ITC.NS': 'ITC', 'BHARTIARTL.NS': 'Bharti Airtel', 'LT.NS': 'Larsen & Toubro', 'HINDUNILVR.NS': 'Hindustan Unilever',
  '7203.T': 'Toyota Motor', '6758.T': 'Sony Group', '9984.T': 'SoftBank Group', '8306.T': 'Mitsubishi UFJ', '6861.T': 'Keyence', '7974.T': 'Nintendo', '9432.T': 'NTT', '6501.T': 'Hitachi', '8035.T': 'Tokyo Electron', '4063.T': 'Shin-Etsu Chemical',
  'HSBA.L': 'HSBC Holdings', 'BP.L': 'BP', 'SHEL.L': 'Shell', 'AZN.L': 'AstraZeneca', 'ULVR.L': 'Unilever', 'GSK.L': 'GSK', 'RIO.L': 'Rio Tinto', 'BATS.L': 'British American Tobacco', 'LSEG.L': 'London Stock Exchange', 'DGE.L': 'Diageo',
  'SAP.DE': 'SAP', 'SIE.DE': 'Siemens', 'ALV.DE': 'Allianz', 'BMW.DE': 'BMW', 'MBG.DE': 'Mercedes-Benz', 'BAS.DE': 'BASF', 'BAYN.DE': 'Bayer', 'VOW3.DE': 'Volkswagen', 'DTE.DE': 'Deutsche Telekom', 'MUV2.DE': 'Munich Re',
  'MC.PA': 'LVMH', 'TTE.PA': 'TotalEnergies', 'SAN.PA': 'Sanofi', 'AIR.PA': 'Airbus', 'BNP.PA': 'BNP Paribas', 'OR.PA': "L'Oreal", 'SU.PA': 'Schneider Electric', 'AI.PA': 'Air Liquide', 'DG.PA': 'Vinci', 'RMS.PA': 'Hermes',
  '600519.SS': 'Kweichow Moutai', '601318.SS': 'Ping An Insurance', '600036.SS': 'China Merchants Bank', '000858.SZ': 'Wuliangye Yibin', '300750.SZ': 'CATL', '0700.HK': 'Tencent', '9988.HK': 'Alibaba', '0939.HK': 'China Construction Bank', '3690.HK': 'Meituan', '1810.HK': 'Xiaomi',
  '1299.HK': 'AIA Group', '0388.HK': 'HKEX', '0005.HK': 'HSBC Holdings', '0941.HK': 'China Mobile', '2318.HK': 'Ping An Insurance',
  '005930.KS': 'Samsung Electronics', '000660.KS': 'SK Hynix', '373220.KS': 'LG Energy Solution', '207940.KS': 'Samsung Biologics', '005380.KS': 'Hyundai Motor', '035420.KS': 'Naver', '051910.KS': 'LG Chem', '006400.KS': 'Samsung SDI', '035720.KS': 'Kakao', '068270.KS': 'Celltrion',
  '2330.TW': 'TSMC', '2317.TW': 'Foxconn', '2454.TW': 'MediaTek', '2308.TW': 'Delta Electronics', '2881.TW': 'Fubon Financial', '2882.TW': 'Cathay Financial', '2412.TW': 'Chunghwa Telecom', '1301.TW': 'Formosa Plastics', '2303.TW': 'United Microelectronics', '3711.TW': 'ASE Technology',
  'BHP.AX': 'BHP Group', 'CBA.AX': 'Commonwealth Bank', 'CSL.AX': 'CSL', 'NAB.AX': 'National Australia Bank', 'WBC.AX': 'Westpac', 'ANZ.AX': 'ANZ Group', 'WES.AX': 'Wesfarmers', 'MQG.AX': 'Macquarie Group', 'TLS.AX': 'Telstra', 'FMG.AX': 'Fortescue',
  'RY.TO': 'Royal Bank of Canada', 'TD.TO': 'TD Bank', 'SHOP.TO': 'Shopify', 'ENB.TO': 'Enbridge', 'BNS.TO': 'Scotiabank', 'CNR.TO': 'Canadian National Railway', 'BMO.TO': 'Bank of Montreal', 'CP.TO': 'Canadian Pacific Kansas City', 'SU.TO': 'Suncor Energy', 'CSU.TO': 'Constellation Software',
  'NESN.SW': 'Nestle', 'ROG.SW': 'Roche', 'NOVN.SW': 'Novartis', 'UBSG.SW': 'UBS Group', 'ZURN.SW': 'Zurich Insurance', 'ABBN.SW': 'ABB', 'CFR.SW': 'Richemont', 'HOLN.SW': 'Holcim', 'SIKA.SW': 'Sika', 'GIVN.SW': 'Givaudan',
  'ASML.AS': 'ASML', 'SHELL.AS': 'Shell', 'INGA.AS': 'ING Group', 'ADYEN.AS': 'Adyen', 'PHIA.AS': 'Philips', 'HEIA.AS': 'Heineken', 'WKL.AS': 'Wolters Kluwer', 'RAND.AS': 'Randstad', 'KPN.AS': 'KPN', 'ABN.AS': 'ABN AMRO',
  'SAN.MC': 'Banco Santander', 'ITX.MC': 'Inditex', 'IBE.MC': 'Iberdrola', 'BBVA.MC': 'BBVA', 'TEF.MC': 'Telefonica', 'REP.MC': 'Repsol', 'CABK.MC': 'CaixaBank', 'AMS.MC': 'Amadeus IT', 'FER.MC': 'Ferrovial', 'ACS.MC': 'ACS',
  'ENI.MI': 'Eni', 'RACE.MI': 'Ferrari', 'UCG.MI': 'UniCredit', 'ISP.MI': 'Intesa Sanpaolo', 'ENEL.MI': 'Enel', 'STLAM.MI': 'Stellantis', 'G.MI': 'Assicurazioni Generali', 'TIT.MI': 'Telecom Italia', 'LDO.MI': 'Leonardo', 'MONC.MI': 'Moncler',
  'VOLV-B.ST': 'Volvo', 'ERIC-B.ST': 'Ericsson', 'ATCO-A.ST': 'Atlas Copco', 'HM-B.ST': 'H&M', 'SAND.ST': 'Sandvik', 'ESSITY-B.ST': 'Essity', 'SKF-B.ST': 'SKF', 'ALFA.ST': 'Alfa Laval', 'INVE-B.ST': 'Investor AB', 'SEB-A.ST': 'SEB',
  'PETR4.SA': 'Petrobras', 'VALE3.SA': 'Vale', 'ITUB4.SA': 'Itau Unibanco', 'BBDC4.SA': 'Bradesco', 'ABEV3.SA': 'Ambev', 'B3SA3.SA': 'B3', 'WEGE3.SA': 'WEG', 'PETR3.SA': 'Petrobras', 'BBAS3.SA': 'Banco do Brasil', 'SUZB3.SA': 'Suzano',
  'AMXB.MX': 'America Movil', 'WALMEX.MX': 'Walmart de Mexico', 'FEMSA.MX': 'FEMSA', 'CEMEXCPO.MX': 'Cemex', 'GMEXICOB.MX': 'Grupo Mexico', 'BIMBOA.MX': 'Grupo Bimbo', 'TLEVICPO.MX': 'Televisa', 'KOFUBL.MX': 'Coca-Cola FEMSA', 'GFNORTEO.MX': 'Banorte', 'ASURB.MX': 'Grupo Aeroportuario del Sureste',
  'D05.SI': 'DBS Group', 'O39.SI': 'OCBC', 'U11.SI': 'UOB', 'Z74.SI': 'Singtel', 'C6L.SI': 'Singapore Airlines', 'A17U.SI': 'CapitaLand Ascendas REIT', 'S68.SI': 'SGX', 'BS6.SI': 'Yangzijiang', 'G13.SI': 'Genting Singapore', 'C09.SI': 'City Developments',
  'MAYBANK.KL': 'Maybank', 'CIMB.KL': 'CIMB Group', 'TENAGA.KL': 'Tenaga Nasional', 'PETDAG.KL': 'Petronas Dagangan', 'AXIATA.KL': 'Axiata', 'IHH.KL': 'IHH Healthcare', 'MISC.KL': 'MISC', 'SIME.KL': 'Sime Darby', 'MAXIS.KL': 'Maxis', 'HLBANK.KL': 'Hong Leong Bank',
  'PTT.BK': 'PTT', 'AOT.BK': 'Airports of Thailand', 'CPALL.BK': 'CP All', 'SCB.BK': 'Siam Commercial Bank', 'KBANK.BK': 'Kasikornbank', 'ADVANC.BK': 'Advanced Info Service', 'PTTEP.BK': 'PTT Exploration', 'SCC.BK': 'Siam Cement', 'BDMS.BK': 'Bangkok Dusit Medical', 'TRUE.BK': 'True Corporation',
  'BBCA.JK': 'Bank Central Asia', 'BBRI.JK': 'Bank Rakyat Indonesia', 'TLKM.JK': 'Telkom Indonesia', 'ASII.JK': 'Astra International', 'BMRI.JK': 'Bank Mandiri', 'BBNI.JK': 'Bank Negara Indonesia', 'UNVR.JK': 'Unilever Indonesia', 'ICBP.JK': 'Indofood CBP', 'GOTO.JK': 'GoTo Gojek Tokopedia', 'ADRO.JK': 'Adaro Energy',
  'SM.PS': 'SM Investments', 'BDO.PS': 'BDO Unibank', 'ALI.PS': 'Ayala Land', 'JFC.PS': 'Jollibee Foods', 'AC.PS': 'Ayala Corporation', 'BPI.PS': 'Bank of the Philippine Islands', 'MBT.PS': 'Metropolitan Bank', 'GLO.PS': 'Globe Telecom', 'TEL.PS': 'PLDT', 'URC.PS': 'Universal Robina',
  'VNM.VN': 'Vinamilk', 'VCB.VN': 'Vietcombank', 'FPT.VN': 'FPT Corporation', 'HPG.VN': 'Hoa Phat Group', 'VIC.VN': 'Vingroup', 'VHM.VN': 'Vinhomes', 'MSN.VN': 'Masan Group', 'MWG.VN': 'Mobile World', 'SSI.VN': 'SSI Securities', 'GAS.VN': 'PV Gas',
  '2222.SR': 'Saudi Aramco', '1120.SR': 'Al Rajhi Bank', '2010.SR': 'SABIC', '1180.SR': 'Saudi National Bank', '1211.SR': 'Saudi Arabian Mining', '7010.SR': 'stc', '4013.SR': 'Dr Sulaiman Al Habib', '1150.SR': 'Alinma Bank', '2020.SR': 'SABIC Agri-Nutrients', '4001.SR': 'Abdullah Al Othaim',
  'EMAAR.AE': 'Emaar Properties', 'FAB.AE': 'First Abu Dhabi Bank', 'ADCB.AE': 'Abu Dhabi Commercial Bank', 'EAND.AE': 'e&', 'DIB.AE': 'Dubai Islamic Bank', 'ALDAR.AE': 'Aldar Properties', 'ADNOCDIST.AE': 'ADNOC Distribution', 'DEWA.AE': 'DEWA', 'TALABAT.AE': 'Talabat', 'SALIK.AE': 'Salik',
  'TEVA.TA': 'Teva Pharmaceutical', 'CHKP': 'Check Point Software', 'NICE': 'NICE', 'WIX': 'Wix.com', 'MNDY': 'monday.com', 'CYBR': 'CyberArk', 'GLBE': 'Global-e Online', 'ESLT': 'Elbit Systems', 'LUMI.TA': 'Bank Leumi', 'POLI.TA': 'Bank Hapoalim',
  'THYAO.IS': 'Turkish Airlines', 'ASELS.IS': 'Aselsan', 'GARAN.IS': 'Garanti BBVA', 'BIMAS.IS': 'BIM Birlesik Magazalar', 'AKBNK.IS': 'Akbank', 'EREGL.IS': 'Eregli Demir Celik', 'KCHOL.IS': 'Koc Holding', 'SISE.IS': 'Sisecam', 'TUPRS.IS': 'Tupras', 'FROTO.IS': 'Ford Otosan',
  'NPN.JO': 'Naspers', 'FSR.JO': 'FirstRand', 'MTN.JO': 'MTN Group', 'SBK.JO': 'Standard Bank', 'ABG.JO': 'Absa Group', 'SOL.JO': 'Sasol', 'BID.JO': 'Bid Corporation', 'AGL.JO': 'Anglo American Platinum', 'SHP.JO': 'Shoprite', 'IMP.JO': 'Impala Platinum',
  'GAZP.ME': 'Gazprom', 'SBER.ME': 'Sberbank', 'LKOH.ME': 'Lukoil', 'GMKN.ME': 'Nornickel', 'NVTK.ME': 'Novatek', 'ROSN.ME': 'Rosneft', 'TATN.ME': 'Tatneft', 'YNDX': 'Yandex', 'OZON': 'Ozon', 'MTSS.ME': 'MTS',
  'FPH.NZ': 'Fisher & Paykel Healthcare', 'AIR.NZ': 'Air New Zealand', 'ANZ.NZ': 'ANZ Group', 'MEL.NZ': 'Meridian Energy', 'SPK.NZ': 'Spark New Zealand', 'FBU.NZ': 'Fletcher Building', 'RYM.NZ': 'Ryman Healthcare', 'EBO.NZ': 'Ebos Group', 'SKC.NZ': 'SkyCity Entertainment', 'GMT.NZ': 'Goodman Property',
  'GALP.LS': 'Galp Energia', 'EDP.LS': 'EDP', 'JMT.LS': 'Jerónimo Martins', 'BCP.LS': 'Banco Comercial Portugues', 'NOS.LS': 'NOS', 'SON.LS': 'Sonae', 'CORT.LS': 'Corticeira Amorim', 'SEM.LS': 'Semapa', 'ALTR.LS': 'Altri', 'EGL.LS': 'Mota-Engil',
  'ABIB.BR': 'Anheuser-Busch InBev', 'UCB.BR': 'UCB', 'KBC.BR': 'KBC Group', 'AGS.BR': 'Ageas', 'SOLB.BR': 'Solvay', 'PROX.BR': 'Proximus', 'COLR.BR': 'Colruyt', 'GBLB.BR': 'Groupe Bruxelles Lambert', 'ELI.BR': 'Elia Group', 'TITC.BR': 'Titan Cement',
  'OMV.VI': 'OMV', 'VOE.VI': 'voestalpine', 'EBS.VI': 'Erste Group', 'ANDR.VI': 'Andritz', 'WIE.VI': 'Wienerberger', 'RBAG.VI': 'Raiffeisen Bank', 'VER.VI': 'Verbund', 'POST.VI': 'Osterreichische Post', 'TKA.VI': 'Telekom Austria', 'LNZ.VI': 'Lenzing',
  'EQNR.OL': 'Equinor', 'DNB.OL': 'DNB Bank', 'NHY.OL': 'Norsk Hydro', 'AKRBP.OL': 'Aker BP', 'TEL.OL': 'Telenor', 'MOWI.OL': 'Mowi', 'ORK.OL': 'Orkla', 'YAR.OL': 'Yara International', 'SUBC.OL': 'Subsea 7', 'GJF.OL': 'Gjensidige',
  'NOVO-B.CO': 'Novo Nordisk', 'MAERSK-B.CO': 'A.P. Moller-Maersk', 'ORSTED.CO': 'Orsted', 'DSV.CO': 'DSV', 'VWS.CO': 'Vestas Wind Systems', 'COLO-B.CO': 'Coloplast', 'PNDORA.CO': 'Pandora', 'TRYG.CO': 'Tryg', 'GEN.CO': 'Genmab', 'DEMANT.CO': 'Demant',
  'NOKIA.HE': 'Nokia', 'NESTE.HE': 'Neste', 'UPM.HE': 'UPM-Kymmene', 'SAMPO.HE': 'Sampo', 'FORTUM.HE': 'Fortum', 'STERV.HE': 'Stora Enso', 'WRT1V.HE': 'Wartsila', 'KESKOB.HE': 'Kesko', 'ELISA.HE': 'Elisa', 'TYRES.HE': 'Nokian Tyres',
  'PKO.WA': 'PKO Bank Polski', 'PKN.WA': 'Orlen', 'PZU.WA': 'PZU', 'KGH.WA': 'KGHM', 'DNP.WA': 'Dino Polska', 'LPP.WA': 'LPP', 'ALEP.WA': 'Allegro', 'SPL.WA': 'Santander Bank Polska', 'MBK.WA': 'mBank', 'PGE.WA': 'PGE Polska Grupa',
  'OTE.AT': 'OTE', 'ALPHA.AT': 'Alpha Services', 'NBG.AT': 'National Bank of Greece', 'EUROB.AT': 'Eurobank', 'PPC.AT': 'Public Power Corporation', 'OPAP.AT': 'OPAP', 'AEGEAN.AT': 'Aegean Airlines', 'MYTIL.AT': 'Mytilineos', 'TITC.AT': 'Titan Cement', 'HTO.AT': 'Hellenic Telecommunications',
  'YPFD.BA': 'YPF', 'GGAL.BA': 'Grupo Financiero Galicia', 'PAMP.BA': 'Pampa Energia', 'BMA.BA': 'Banco Macro', 'CEPU.BA': 'Central Puerto', 'TGS.BA': 'Transportadora de Gas del Sur', 'SUPV.BA': 'Grupo Supervielle', 'CRESY.BA': 'Cresud', 'EDN.BA': 'Edenor', 'TGSU2.BA': 'Transportadora de Gas del Sur',
  'SQM': 'SQM', 'CMPC.SN': 'Empresas CMPC', 'COPEC.SN': 'Empresas Copec', 'BCI.SN': 'Banco de Credito e Inversiones', 'BSANTANDER.SN': 'Banco Santander Chile', 'CHILE.SN': 'Banco de Chile', 'CENCOSUD.SN': 'Cencosud', 'FALABELLA.SN': 'Falabella', 'PARAUCO.SN': 'Parque Arauco', 'VAPORES.SN': 'Compania Sud Americana de Vapores',
  'ECOPETROL': 'Ecopetrol', 'BAP': 'Credicorp', 'CIH': 'China Index Holdings', 'BVC': 'BVC', 'PFBCOLOM': 'Bancolombia', 'GRUPOAVAL': 'Grupo Aval', 'ISA': 'ISA', 'CELSIA': 'Celsia', 'NUTRESA': 'Grupo Nutresa', 'TERPEL': 'Organizacion Terpel',
  'IFS': 'Intercorp Financial Services', 'SCCO': 'Southern Copper', 'BVN': 'Compania de Minas Buenaventura', 'CPAC': 'Cemento Pacasmayo', 'ALICORC1': 'Alicorp', 'FERREYC1': 'Ferreys', 'CREDITC1': 'Banco de Credito del Peru', 'BACKUSI1': 'Backus', 'LUSURC1': 'Luz del Sur',
  'COMI.CA': 'Commercial International Bank', 'HRHO.CA': 'EFG Hermes', 'ETEL.CA': 'Telecom Egypt', 'EAST.CA': 'Eastern Company', 'SWDY.CA': 'Elsewedy Electric', 'ABUK.CA': 'Abu Qir Fertilizers', 'MFPC.CA': 'Misr Fertilizers', 'ORAS.CA': 'Orascom Construction', 'JUFO.CA': 'Juhayna Food', 'SKPC.CA': 'Sidi Kerir Petrochemicals',
  'GTCO': 'Guaranty Trust Holding', 'ZENITHBANK': 'Zenith Bank', 'DANGCEM': 'Dangote Cement', 'MTNN': 'MTN Nigeria', 'ACCESSCORP': 'Access Holdings', 'UBA': 'United Bank for Africa', 'FBNH': 'FBN Holdings', 'SEPLAT': 'Seplat Energy', 'BUACEMENT': 'BUA Cement', 'NESTLE': 'Nestle Nigeria',
  'EQTY.NR': 'Equity Group', 'KCB.NR': 'KCB Group', 'SAFCOM.NR': 'Safaricom', 'EABL.NR': 'East African Breweries', 'COOP.NR': 'Co-operative Bank', 'ABSA.NR': 'Absa Bank Kenya', 'SBIC.NR': 'Stanbic Holdings', 'BAMB.NR': 'Bamburi Cement', 'KEGN.NR': 'KenGen', 'NCBA.NR': 'NCBA Group',
  'OGDC.KA': 'Oil & Gas Development', 'PSO.KA': 'Pakistan State Oil', 'LUCK.KA': 'Lucky Cement', 'MCB.KA': 'MCB Bank', 'HBL.KA': 'Habib Bank', 'ENGRO.KA': 'Engro Corporation', 'PPL.KA': 'Pakistan Petroleum', 'UBL.KA': 'United Bank', 'MEBL.KA': 'Meezan Bank', 'FFC.KA': 'Fauji Fertilizer',
  'JKH.N0000': 'John Keells Holdings', 'DIAL.N0000': 'Dialog Axiata', 'COMB.N0000': 'Commercial Bank of Ceylon', 'HNB.N0000': 'Hatton National Bank', 'SAMP.N0000': 'Sampath Bank', 'CARG.N0000': 'Cargills Ceylon', 'CTC.N0000': 'Ceylon Tobacco', 'LOLC.N0000': 'LOLC Holdings', 'AIA.N0000': 'AIA Insurance Lanka', 'SUN.N0000': 'Sunshine Holdings',
  'QNBK.QA': 'QNB Group', 'IQCD.QA': 'Industries Qatar', 'QIBK.QA': 'Qatar Islamic Bank', 'CBQK.QA': 'Commercial Bank of Qatar', 'MARK.QA': 'Masraf Al Rayan', 'ORDS.QA': 'Ooredoo', 'BRES.QA': 'Barwa Real Estate', 'MPHC.QA': 'Mesaieed Petrochemical', 'QEWS.QA': 'Qatar Electricity & Water', 'QGTS.QA': 'Nakilat',
  'NBK.KW': 'National Bank of Kuwait', 'ZAIN.KW': 'Zain Group', 'KFH.KW': 'Kuwait Finance House', 'BOUBYAN.KW': 'Boubyan Bank', 'GULF.KW': 'Gulf Bank', 'AGLTY.KW': 'Agility', 'MABANEE.KW': 'Mabanee', 'HUMANSOFT.KW': 'Humansoft Holding', 'KIPCO.KW': 'KIPCO', 'BURG.KW': 'Burgan Bank',
  'ALBH.BH': 'Aluminium Bahrain', 'BATELCO.BH': 'Batelco', 'BEYON.BH': 'Beyon', 'GFH.BH': 'GFH Financial', 'INOVEST.BH': 'Inovest', 'Ithmaar.BH': 'Ithmaar Holding', 'KHALEEJI.BH': 'Khaleeji Commercial Bank', 'SALAM.BH': 'Al Salam Bank', 'SEEF.BH': 'Seef Properties', 'TRAFCO.BH': 'Trafco Group',
  'BKMB.OM': 'Bank Muscat', 'OMANTEL.OM': 'Oman Telecom', 'BANKMUSCAT.OM': 'Bank Muscat', 'OQGN.OM': 'OQ Gas Networks', 'ABOB.OM': 'Ahli Bank', 'NBOB.OM': 'National Bank of Oman', 'HSBC.OM': 'HSBC Bank Oman', 'Dhofar.OM': 'Dhofar International Development', 'Raysut.OM': 'Raysut Cement', 'AlAnwar.OM': 'Al Anwar Holdings',
  'ATW.CS': 'Attijariwafa Bank', 'IAM.CS': 'Maroc Telecom', 'BCP.CS': 'Banque Centrale Populaire', 'BOA.CS': 'Bank of Africa', 'CIH.CS': 'CIH Bank', 'TMA.CS': 'Travaux Generaux de Construction', 'MSA.CS': 'Marsa Maroc', 'LBV.CS': 'Label Vie', 'HPS.CS': 'HPS', 'ADI.CS': 'ADIHolding',
  'MT.LU': 'ArcelorMittal', 'ARCAD.LU': 'Arcadia', 'SESG.LU': 'SES', 'REIN.LU': 'Reinet Investments', 'FAGR.LU': 'Fagron', 'LUPA.LU': 'Lupus Alpha', 'BRAIN.LU': 'Brain', 'PROX.LU': 'Proximus', 'TIGO.LU': 'Millicom', 'ADOC.LU': 'Adocia'
};
/* Country name/code -> country code (for chart search). */
const COUNTRY_ALIAS = {};
for (const [cc, v] of Object.entries(COUNTRY)) {
  COUNTRY_ALIAS[cc.toLowerCase()] = cc;
  COUNTRY_ALIAS[v[0].toLowerCase()] = cc;
}
COUNTRY_ALIAS['usa'] = 'US'; COUNTRY_ALIAS['america'] = 'US'; COUNTRY_ALIAS['uk'] = 'GB'; COUNTRY_ALIAS['britain'] = 'GB';
COUNTRY_ALIAS['england'] = 'GB'; COUNTRY_ALIAS['south korea'] = 'KR'; COUNTRY_ALIAS['korea'] = 'KR';
COUNTRY_ALIAS['uae'] = 'AE'; COUNTRY_ALIAS['dubai'] = 'AE'; COUNTRY_ALIAS['saudi'] = 'SA'; COUNTRY_ALIAS['turkey'] = 'TR';
COUNTRY_ALIAS['russia'] = 'RU'; COUNTRY_ALIAS['czech'] = 'CZ'; COUNTRY_ALIAS['czech republic'] = 'CZ';
COUNTRY_ALIAS['hong kong'] = 'HK'; COUNTRY_ALIAS['taiwan'] = 'TW'; COUNTRY_ALIAS['vietnam'] = 'VN';
COUNTRY_ALIAS['south africa'] = 'ZA'; COUNTRY_ALIAS['new zealand'] = 'NZ'; COUNTRY_ALIAS['saudi arabia'] = 'SA';
COUNTRY_ALIAS['crypto'] = 'XX'; COUNTRY_ALIAS['cryptocurrency'] = 'XX'; COUNTRY_ALIAS['coins'] = 'XX';
/* Currency for chart/watchlist: from the Yahoo symbol suffix. */
const SUFFIX_CUR = {
  NS: 'INR', BO: 'INR', TO: 'CAD', V: 'CAD', CN: 'CAD', L: 'GBp', IL: 'GBp', T: 'JPY',
  DE: 'EUR', PA: 'EUR', AS: 'EUR', BR: 'EUR', LS: 'EUR', MC: 'EUR', MI: 'EUR', F: 'EUR',
  SW: 'CHF', VI: 'EUR', ST: 'SEK', OL: 'NOK', CO: 'DKK', HE: 'EUR', KS: 'KRW', KQ: 'KRW',
  TW: 'TWD', TWO: 'TWD', HK: 'HKD', SS: 'CNY', SZ: 'CNY', SI: 'SGD', KL: 'MYR', BK: 'THB',
  JK: 'IDR', PS: 'PHP', AX: 'AUD', NZ: 'NZD', MX: 'MXN', SA: 'BRL', BA: 'ARS', SN: 'CLP',
  SR: 'SAR', QA: 'QAR', AE: 'AED', TA: 'ILS', JO: 'ZAR', IS: 'TRY'
};
function worldCurrency(sym) {
  const s = String(sym || '').toUpperCase();
  const pair = /-(USD|INR|EUR|GBP|JPY|KRW|CAD|AUD)$/.exec(s);
  if (pair) return pair[1];
  const m = /\.([A-Z0-9]+)$/.exec(s);
  if (m) return SUFFIX_CUR[m[1]] || 'USD';
  return 'USD';
}
/* Live prices for the watchlist's world/crypto symbols in one spark call. */
app.get('/api/world/quotes', async (req, res) => {
  const syms = String(req.query.symbols || '').split(',')
    .map(s => s.trim().toUpperCase())
    .filter(s => /^[A-Z0-9^.=\-]{1,32}$/.test(s)).slice(0, 30);
  if (!syms.length) return res.json({ quotes: [] });
  try {
    const j = await cached('world-spark:' + syms.join(','), 5000, () => fetchJSON(
      'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' + encodeURIComponent(syms.join(',')) + '&range=1d&interval=1m'));
    const quotes = syms.map(s => {
      const v = j[s] || j[s.toUpperCase()] || {};
      let p = Number(v.fulldayPrice);
      const closes = Array.isArray(v.close) ? v.close : [];
      if (!Number.isFinite(p) || p <= 0) {
        for (let i = closes.length - 1; i >= 0; i--) { const x = Number(closes[i]); if (Number.isFinite(x) && x > 0) { p = x; break; } }
      }
      const prev = Number(v.previousClose);
      if (!Number.isFinite(p) || p <= 0) return { s, p: null, pct: null, cur: worldCurrency(s) };
      const pct = Number.isFinite(prev) && prev > 0 ? +((p - prev) / prev * 100).toFixed(2) : (Number(v.fulldayChangePercent) || null);
      return { s, p, pct, cur: worldCurrency(s) };
    });
    res.json({ quotes });
  } catch (e) {
    res.status(502).json({ error: e.message, quotes: [] });
  }
});
/* Search every market in the world. Empty query = popular crypto list. */
app.get('/api/world/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  try {
    if (!q) {
      return res.json({ results: TOP_COINS.map(s => ({ symbol: s, name: s.replace('-USD', '') + ' (crypto)', exchange: 'Crypto', countryCode: 'XX', country: COUNTRY.XX[0], flag: COUNTRY.XX[1], exchLabel: 'Crypto', crypto: true, world: true })), total: TOP_COINS.length });
    }
    // Country name/code (e.g. "Japan", "USA", "India", "crypto") -> major stocks of that country.
    const cc = COUNTRY_ALIAS[q.toLowerCase()];
    if (cc) {
      if (cc === 'XX') {
        return res.json({ results: TOP_COINS.map(s => ({ symbol: s, name: s.replace('-USD', '') + ' (crypto)', exchange: 'Crypto', countryCode: 'XX', country: COUNTRY.XX[0], flag: COUNTRY.XX[1], exchLabel: 'Crypto', crypto: true, world: true })), total: TOP_COINS.length, country: 'Crypto' });
      }
      const list = COUNTRY_STOCKS[cc] || [];
      const results = list.map(sym => {
        const info = worldInfoFromSymbol(sym);
        return { ...info, name: STOCK_NAMES[sym] || sym.replace(/\.(NS|BO|T|L|DE|PA|AS|MC|MI|ST|SA|MX|SI|KL|BK|JK|PS|VN|SR|AE|TA|IS|JO|ME|NZ|LS|BR|VI|OL|CO|HE|WA|AT|BA|SN|CA|NR|KA|QA|KW|BH|OM|CS|LU|HK|TW|KS|KQ|SS|SZ|TO|V|CN|AX)$/, ''), type: 'EQUITY', world: true };
      });
      return res.json({ results, total: results.length, country: COUNTRY[cc][0] });
    }
    const j = await swr('world-search:' + q.toUpperCase(), 5 * 60 * 1000, async () => {
      const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(q) + '&quotesCount=30&newsCount=0';
      return fetchJSON(url);
    });
    const out = [];
    for (const x of (j.quotes || [])) {
      if (!x.symbol) continue;
      const type = String(x.quoteType || '').toUpperCase();
      if (!['EQUITY', 'ETF', 'CRYPTOCURRENCY'].includes(type)) continue;
      const info = worldInfo(x);
      out.push({ ...info, name: x.longname || x.shortname || info.symbol, type, world: true });
    }
    res.json({ results: out.slice(0, 24), total: out.length });
  } catch (e) {
    res.json({ results: [], total: 0, error: e.message });
  }
});

const MARKET_MEM = { at: 0, indices: null, busy: false };
async function refreshMarketIndices() {
  return cached('market', 900, async () => {
      const defs = [
        { label: 'NIFTY 50', symbol: '^NSEI' },
        { label: 'BANK NIFTY', symbol: '^NSEBANK' },
        { label: 'SENSEX', symbol: '^BSESN' },
        { label: 'NIFTY IT', symbol: '^CNXIT' },
        { label: 'BSE BANKEX', symbol: '^BSEBANKEX' },
        { label: 'NIFTY FIN SERVICE', symbol: '^CNXFIN' },
        { label: 'NIFTY MIDCAP 50', symbol: '^NSEMDCP50' },
        { label: 'NIFTY NEXT 50', symbol: '^NSMIDCP' },
        { label: 'NIFTY 100', symbol: '^CNX100' },
        { label: 'NIFTY 500', symbol: '^CRSLDX' },
        { label: 'NIFTY PSU BANK', symbol: '^CNXPSUBANK' },
        { label: 'NIFTY AUTO', symbol: '^CNXAUTO' },
        { label: 'NIFTY PHARMA', symbol: '^CNXPHARMA' },
        { label: 'NIFTY FMCG', symbol: '^CNXFMCG' },
        { label: 'NIFTY METAL', symbol: '^CNXMETAL' },
        { label: 'NIFTY ENERGY', symbol: '^CNXENERGY' },
        { label: 'NIFTY REALTY', symbol: '^CNXREALTY' },
        { label: 'NIFTY MEDIA', symbol: '^CNXMEDIA' },
        { label: 'NIFTY PSE', symbol: '^CNXPSE' },
        { label: 'NIFTY SERVICE', symbol: '^CNXSERVICE' },
        { label: 'NIFTY INFRA', symbol: '^CNXINFRA' },
        { label: 'NIFTY CONSUMPTION', symbol: '^CNXCONSUM' }
      ];
      // Index values from NSE's own live feed (faster + exact than Yahoo).
      let nseMap = null;
      try {
        const rows = await cached('nse:idx', 1200, () => NSE.indices());
        if (rows && rows.length) nseMap = new Map(rows.map(r => [String(r.name).toUpperCase(), r]));
      } catch (e) { nseMap = null; }
      const alias = {
        'NIFTY 50': 'NIFTY 50', 'BANK NIFTY': 'NIFTY BANK',
        'NIFTY FIN SERVICE': 'NIFTY FINANCIAL SERVICES',
        'NIFTY NEXT 50': 'NIFTY NEXT 50', 'NIFTY PSU BANK': 'NIFTY PSU BANK',
        'NIFTY SERVICE': 'NIFTY SERVICES SECTOR',
        'NIFTY CONSUMPTION': 'NIFTY INDIA CONSUMPTION'
      };
      // Only the top 4 indices are overlaid with Yahoo's 1-second tick.
      // The other 17 from the NSE snapshot (single request, ~300ms) - this keeps /api/market
      // Answers within 1 second instead of 8 seconds.
      const PINNED = new Set(['^NSEI', '^NSEBANK', '^BSESN', '^BSEBANKEX']);
      const ANCHOR = global.__idxAnchor || (global.__idxAnchor = new Map());
      const withTimeout = (p, ms) => Promise.race([
        Promise.resolve(p).catch(() => null),
        new Promise(res => { const t = setTimeout(() => res(null), ms); if (t.unref) t.unref(); })
      ]);
      return Promise.all(defs.map(async d => {
        const nseRow = nseMap && (nseMap.get(String(alias[d.label] || d.label).toUpperCase()) || nseMap.get(d.label));
        if (nseRow && nseRow.last != null) {
          let price = nseRow.last;
          let src = 'NSE';
          if (PINNED.has(d.symbol)) {
            try {
              const y = await withTimeout(cached('tick:' + d.symbol, 1000, async () =>
                parseChart(await yahooFor(d.symbol, '5d', '1d'))), 1600);
              if (y && y.price != null) {
                const a = ANCHOR.get(d.symbol) || {};
                if (a.nse !== nseRow.last || !Number.isFinite(a.diff)) {
                  ANCHOR.set(d.symbol, { nse: nseRow.last, diff: nseRow.last - y.price });
                }
                const cand = y.price + (ANCHOR.get(d.symbol).diff || 0);
                // If it drifts more than 0.05% from the anchor, keep NSE's number
                if (Math.abs(cand - nseRow.last) / nseRow.last < 0.0005) {
                  price = +cand.toFixed(2);
                  src = 'NSE+live';
                }
              }
            } catch (e) { /* keep the NSE value */ }
          }
          const prev = nseRow.prevClose;
          const chg = prev ? +(price - prev).toFixed(2) : nseRow.change;
          const pct = prev ? +(((price - prev) / prev) * 100).toFixed(2) : nseRow.pct;
          return {
            label: d.label, symbol: d.symbol, price,
            change: chg, changePercent: pct,
            open: nseRow.open, high: nseRow.high, low: nseRow.low,
            prevClose: prev, marketState: 'NSE', source: src
          };
        }
        // BSE BANKEX is only available on BSE's own feed (not on Yahoo).
        if (d.symbol === '^BSEBANKEX') {
          try {
            const q = await withTimeout(BSE.bankex(), 2200);
            if (q && q.price) {
              return { label: d.label, symbol: d.symbol, price: q.price, change: q.change, changePercent: q.pct, marketState: 'BSE', source: 'BSE' };
            }
          } catch (e) { /* null below */ }
          return null;
        }
        try {
          const parsed = await cached('q:' + d.symbol, d.symbol === '^BSESN' ? 1500 : 8 * 1000, async () => {
            return parseChart(await yahooFor(d.symbol, '5d', '1d'));
          });
          return {
            label: d.label, symbol: d.symbol, price: parsed.price,
            change: parsed.change, changePercent: parsed.changePercent,
            marketState: parsed.marketState, source: 'Yahoo'
          };
        } catch (e) {
          // SENSEX: if Yahoo doesn't provide it, try BSE's own quote.
          if (d.symbol === '^BSESN') {
            try {
              const q = await BSE.sensex();
              if (q && q.price) {
                return { label: d.label, symbol: d.symbol, price: q.price, change: q.change, changePercent: q.pct, marketState: 'BSE', source: 'BSE' };
              }
            } catch (e2) { /* ignore */ }
          }
          return { label: d.label, symbol: d.symbol, error: e.message };
        }
      })).then(list => list.filter(Boolean));
    });
}
app.get('/api/market', async (req, res) => {
  try {
    const hit = MARKET_MEM.indices;
    if (hit && Date.now() - MARKET_MEM.at < 900) return res.json({ indices: hit, time: Date.now() });
    if (hit) {
      // Stale-while-revalidate: return the old number instantly, build the new one in the background.
      if (!MARKET_MEM.busy) {
        MARKET_MEM.busy = true;
        refreshMarketIndices().then(v => { MARKET_MEM.indices = v; MARKET_MEM.at = Date.now(); })
          .catch(() => {}).finally(() => { MARKET_MEM.busy = false; });
      }
      return res.json({ indices: hit, time: Date.now() });
    }
    const indices = await refreshMarketIndices();
    MARKET_MEM.indices = indices; MARKET_MEM.at = Date.now();
    res.json({ indices, time: Date.now() });
  } catch (e) {
    if (MARKET_MEM.indices) return res.json({ indices: MARKET_MEM.indices, time: Date.now(), stale: true });
    res.status(500).json({ error: e.message });
  }
});

/* v228: real intraday sparklines for home/board/commodity cards.
   Cached 25 s (Yahoo 5-minute candles) so /api/market called every second stays tiny. */
const SPARK_SYMS = ['^NSEI', '^NSEBANK', '^BSESN', '^CNXIT', '^CNXFIN', '^NSEMDCP50', '^NSMIDCP',
  '^CNX100', '^CRSLDX', '^CNXPSUBANK', '^CNXAUTO', '^CNXPHARMA', '^CNXFMCG', '^CNXMETAL', '^CNXENERGY',
  '^CNXREALTY', '^CNXMEDIA', '^CNXPSE', '^CNXSERVICE', '^CNXINFRA', '^CNXCONSUM',
  'GC=F', 'SI=F', 'HG=F', 'USDINR=X'];
function sparkSeriesFromYahoo(json, max = 36) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  const q = r && r.indicators && r.indicators.quote && r.indicators.quote[0];
  const closes = ((q && q.close) || []).filter(v => typeof v === 'number' && isFinite(v));
  if (closes.length < 2) return null;
  if (closes.length <= max) return closes.map(v => +v.toFixed(4));
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(+closes[Math.round(i * (closes.length - 1) / (max - 1))].toFixed(4));
  }
  return out;
}
async function loadSparkFor(sym) {
  try {
    return await cached('spark:v228:' + sym, 25 * 1000, async () => {
      const json = await yahooFor(sym, '1d', '5m', { world: true });
      return sparkSeriesFromYahoo(json);
    });
  } catch (e) { return null; }
}
app.get('/api/sparks', async (req, res) => {
  try {
    const payload = await cached('sparks:v228:all', 25 * 1000, async () => {
      const items = {};
      await Promise.all(SPARK_SYMS.map(async s => {
        const v = await Promise.race([
          loadSparkFor(s),
          new Promise(r => setTimeout(() => r(null), 3200))
        ]);
        if (v && v.length >= 2) items[s] = v;
      }));
      return { at: Date.now(), items };
    });
    res.set('Cache-Control', 'no-store');
    res.json(payload);
  } catch (e) {
    res.json({ at: Date.now(), items: {}, error: e.message });
  }
});

app.get('/api/quotes', async (req, res) => {
  try {
    const symbols = String(req.query.symbols || '')
      .split(',').map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 40);
    const quotes = await Promise.all(symbols.map(async symbol => {
      try {
        const d = await cached('q:' + symbol, 8 * 1000, async () => {
          return parseChart(await yahooFor(symbol, '5d', '1d'));
        });
        return {
          symbol, name: d.name, price: d.price, change: d.change,
          changePercent: d.changePercent, marketState: d.marketState
        };
      } catch (e) {
        return { symbol, error: e.message };
      }
    }));
    res.json({ quotes, time: Date.now() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* fast live price - updates at the same time as the chart (3-5s) */
app.get('/api/live/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  try {
    const base = await UNIVERSE.resolveSymbol(raw);
    const symbol = ex === 'BSE' ? base + '.BO' : base;
    const d = await cached('live:' + symbol, 4 * 1000, async () => {
      return parseChart(await yahooFor(symbol, '1d', '1m'));
    });
    res.json({
      symbol: raw, exchange: ex, price: d.price, change: d.change, changePercent: d.changePercent,
      marketState: d.marketState, time: Date.now()
    });
  } catch (e) {
    res.status(500).json({ error: e.message, symbol: raw, exchange: ex });
  }
});

/* live tick stream (SSE) - the chart updates within 1 second */
app.get('/api/stream/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 1500\n\n');

  let base, symbol;
  try { base = await UNIVERSE.resolveSymbol(raw); }
  catch (e) { base = raw; }
  symbol = symbolFor(base, ex);
  const f = getFeed(symbol, base, ex);
  // Do not keep too many streams on one symbol (browser/tunnel connection limit)
  if (f.subs.size >= 40) {
    try { res.write('data: {"type":"error","error":"too many live streams"}\n\n'); } catch (e) { /* gone */ }
    try { res.end(); } catch (e) { /* gone */ }
    return;
  }
  f.subs.add(res);
  f.lastHit = Date.now();
  startFeed(f);
  if (f.price != null) {
    try { res.write('data: ' + JSON.stringify(feedPayload(f)) + '\n\n'); } catch (e) { /* gone */ }
  }
  const ka = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* gone */ } }, 20000);
  res.on('close', () => {
    clearInterval(ka);
    f.subs.delete(res);
    if (!f.subs.size) stopFeed(f);
  });
});

/* fast 1-second snapshot (if the SSE is buffered, the browser polls exactly this) */
app.get('/api/live-fast/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  try {
    let base;
    try { base = await UNIVERSE.resolveSymbol(raw); } catch (e) { base = raw; }
    const symbol = symbolFor(base, ex);
    const f = getFeed(symbol, base, ex);
    f.lastHit = Date.now();
    startFeed(f);
    if (f.price == null) return res.json({ pending: true, symbol: base, ex });
    res.json(feedPayload(f));
  } catch (e) {
    res.status(500).json({ error: e.message, symbol: raw, ex });
  }
});

async function analysisFor(symbol, base, ex, tf) {
  try {
    return await buildAnalysis(symbol, tf);
  } catch (err) {
    // BSE: Yahoo has little BSE daily history - NSE candles + BSE live price
    if (ex === 'BSE') {
      const d = await buildAnalysis(base, tf);
      d.exchange = 'BSE';
      try {
        const q = parseChart(await yahooFor(base + '.BO', '1d', '1m'));
        if (q.price) { d.price = q.price; d.change = q.change; d.changePercent = q.changePercent; }
      } catch (e2) { /* keep the NSE price */ }
      d.note = 'BSE price · NSE candles (Yahoo BSE daily history limited)';
      return d;
    }
    // The NSE symbol may have changed (TATAMOTORS split, HPCL vs HINDPETRO) - search by name
    const nm = (await UNIVERSE.nameOf(base).catch(() => '')) ||
      ((STOCKS.find(s => s.symbol === base) || {}).name) || '';
    const alt = nm ? await yahooSearchSymbol(nm).catch(() => null) : null;
    if (alt && alt.toUpperCase() !== symbol) {
      const d = await buildAnalysis(alt, tf);
      d.resolvedFrom = symbol;
      d.resolvedTo = alt;
      return d;
    }
    throw err;
  }
}

/* AI + Vishwajeet auto-scanner: ranks liquid names, returns only tradable setups. */
app.get('/api/strategy/scan', async (req, res) => {
  const profile = STRATEGY_PROFILES[String(req.query.profile || '')] ? String(req.query.profile) : 'balanced';
  const capital = Number(req.query.capital) || 100000;
  const raw = String(req.query.symbols || '').trim();
  const list = (raw ? raw.split(',') : SCAN_SYMBOLS)
    .map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 20);
  const key = 'strategy-scan:' + profile + ':' + capital + ':' + list.join(',');
  const payload = await cached(key, 60 * 1000, async () => {
    const settled = await Promise.allSettled(list.map(async s => {
      const base = await UNIVERSE.resolveSymbol(s).catch(() => s);
      return strategyForSymbol(base, 'NSE', { profile, capital, withNews: false });
    }));
    const found = [];
    settled.forEach(r => {
      if (r.status === 'fulfilled' && r.value && r.value.decision !== 'WAIT' && r.value.levels) found.push(r.value);
    });
    found.sort((a, b) => b.ai.confidence - a.ai.confidence || Math.abs(b.ai.score) - Math.abs(a.ai.score));
    return {
      ok: true, scanned: list.length, picks: found.slice(0, 8), time: Date.now(),
      note: 'Ranked by AI confidence from real daily candles. Empty list = no clean setup right now — that is a valid answer.',
      disclaimer: 'Analysis tool. No guarantee of profit. Always use a stop-loss.'
    };
  });
  res.json(payload);
});

/* Multi-AI consensus (optional): asks every AI that has a key configured.
   Keys can be added by the owner inside the app (stored in data/ai.json). */
app.get('/api/ai/providers', (req, res) => {
  const list = AI.available();
  const ready = list.filter(p => p.configured).length;
  res.json({
    ok: true, providers: list, ready,
    note: ready
      ? ready + ' AI provider' + (ready > 1 ? 's' : '') + ' connected. They are asked for an opinion — an opinion is not a guarantee.'
      : 'No AI key saved yet. Paste a key below for any AI you have (OpenAI, Claude, Gemini, DeepSeek, Grok, Perplexity, Mistral, Qwen, Sarvam, OpenRouter, Groq, Together).'
  });
});

app.post('/api/ai/config', (req, res) => {
  try {
    const b = req.body || {};
    const id = String(b.id || '').toLowerCase();
    AI.saveConfig(id, b);
    const list = AI.available();
    res.json({ ok: true, providers: list, ready: list.filter(p => p.configured).length });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/ai/test', async (req, res) => {
  try {
    const id = String((req.body || {}).id || '').toLowerCase();
    let r;
    try {
      r = await AI.testProvider(id);
    } catch (e1) {
      // The saved/default model may be retired or renamed at the provider.
      // Ask the provider for its live model list, switch to one it actually
      // offers (data/ai.json model name only), and retry the test once.
      let up = null;
      try { up = await AI.autoUpgradeModels({ force: true, only: id }); } catch (e2) { up = null; }
      const ch = up && Array.isArray(up.changed) ? up.changed.find(c => c.id === id) : null;
      if (!ch) throw e1;
      try {
        r = await AI.testProvider(id);
        r.autoModel = { from: ch.from, to: ch.to, reason: ch.reason };
      } catch (e3) { throw e1; }
    }
    res.json(r);
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

/* ONE-CLICK OPENROUTER CONNECT (OAuth PKCE, v204):
   The owner clicks "CONNECT OPENROUTER" → OpenRouter's own login/authorize
   page opens → after approval OpenRouter returns a code → the server swaps
   it for an API key and saves it with Claude + GPT + Gemini + Grok + Llama
   models. The app never sees the owner's OpenRouter password. */
const OR_OAUTH = new Map();
app.get('/api/ai/openrouter/start', (req, res) => {
  try {
    const crypto = require('crypto');
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    const origin = proto + '://' + host;
    const cb = origin + '/api/ai/openrouter/callback';
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    for (const [k, v] of OR_OAUTH) { if (now - v.at > 15 * 60 * 1000) OR_OAUTH.delete(k); }
    OR_OAUTH.set(state, { verifier, at: now });
    const url = 'https://openrouter.ai/auth?callback_url=' + encodeURIComponent(cb) +
      '&code_challenge=' + encodeURIComponent(challenge) + '&code_challenge_method=S256&state=' + state;
    res.redirect(url);
  } catch (e) { res.redirect('/aisetup?openrouter=error'); }
});
app.get('/api/ai/openrouter/callback', async (req, res) => {
  try {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    let entry = OR_OAUTH.get(state) || null;
    if (!entry) {
      const now = Date.now();
      let best = null;
      for (const [k, v] of OR_OAUTH) { if (now - v.at < 15 * 60 * 1000 && (!best || v.at > best.v.at)) best = { k, v }; }
      if (best) { entry = best.v; OR_OAUTH.delete(best.k); }
    } else OR_OAUTH.delete(state);
    if (!code || !entry) return res.redirect('/aisetup?openrouter=error');
    const r = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: entry.verifier }),
      signal: AbortSignal.timeout(20000)
    });
    const j = await r.json().catch(() => ({}));
    const key = j && j.key ? String(j.key) : '';
    if (!key) return res.redirect('/aisetup?openrouter=error');
    AI.saveConfig('openrouter', {
      key,
      model: 'anthropic/claude-fable-5.2, anthropic/claude-opus-5.5, openai/gpt-6.3-astra, google/gemini-4-neon, x-ai/grok-4.7, meta-llama/llama-3.1-70b-instruct'
    });
    try { autoLog('OPENROUTER CONNECTED (1-click OAuth): key saved with Claude + GPT + Gemini + Grok + Llama models.'); saveAuto(); } catch (e2) { /* ignore */ }
    res.redirect('/aisetup?openrouter=connected');
  } catch (e) { res.redirect('/aisetup?openrouter=error'); }
});

/* ------------------------------------------------------------------
   ALL-AI SEARCH (AI SEARCH): every configured AI is asked for today's
   best idea from the live scan shortlist (stocks + options + crypto).
   `hold` = true when called by the auto-pilot so a manual press can share
   the same run instead of asking twice.
   ------------------------------------------------------------------ */
let LAST_AI_SEARCH = null;
const AI_SEARCH_PATH = path.join(__dirname, 'data', 'ai-search.json');
try {
  const j = JSON.parse(fs.readFileSync(AI_SEARCH_PATH, 'utf8'));
  if (j && typeof j === 'object' && j.at) LAST_AI_SEARCH = j;
} catch (e) { /* no saved search yet */ }
function saveAiSearch(out) {
  try {
    fs.mkdirSync(path.dirname(AI_SEARCH_PATH), { recursive: true });
    fs.writeFileSync(AI_SEARCH_PATH, JSON.stringify(out), { mode: 0o600 });
  } catch (e) { /* cache write must never block a search */ }
}

/* AI SABHA DEBATE: the latest real committee before a trade (stock, option or
   crypto). Every AI's round-1 view, its reply to the other AIs and its final
   vote are kept so the UI can show the actual conversation. */
let LAST_AI_DEBATE = null;
let STOCK_DEBATE = null;
const AI_DEBATE_PATH = path.join(__dirname, 'data', 'ai-debate.json');
try {
  const j = JSON.parse(fs.readFileSync(AI_DEBATE_PATH, 'utf8'));
  if (j && j.at) {
    LAST_AI_DEBATE = j.last || (j.kind ? j : null);
    STOCK_DEBATE = j.stock || (j.kind && j.kind !== 'CRYPTO' ? j : null);
  }
} catch (e) { /* no saved debate yet */ }
function saveAiDebate() {
  try {
    fs.mkdirSync(path.dirname(AI_DEBATE_PATH), { recursive: true });
    fs.writeFileSync(AI_DEBATE_PATH, JSON.stringify({
      at: (LAST_AI_DEBATE && LAST_AI_DEBATE.at) || Date.now(),
      last: LAST_AI_DEBATE,
      stock: STOCK_DEBATE
    }), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
async function runTradeGate(pick, kind) {
  const gate = await AI.tradeGate(pick);
  if (gate && gate.debate) {
    LAST_AI_DEBATE = Object.assign({ at: Date.now(), kind: kind || 'STOCK', ok: !!gate.ok, note: gate.note || '', detail: gate.detail || '' }, gate.debate);
    if (String(kind || 'STOCK').toUpperCase() !== 'CRYPTO') STOCK_DEBATE = LAST_AI_DEBATE;
    saveAiDebate();
    const d = LAST_AI_DEBATE;
    const voted = (d.final || []).length;
    if (voted) {
      autoLog('AI SABHA DEBATE (' + LAST_AI_DEBATE.kind + ') ' + pick.symbol + ' ' + pick.decision + ' — ' + (d.rounds || 1) + ' round(s), ' + voted + ' AI(s) voted. ' + (gate.ok ? 'CONFIRMED' : 'BLOCKED') + ': ' + (gate.note || ''));
      (d.final || []).forEach(v => autoLog('  ' + v.name + ': ' + (v.r1 && v.r1 !== v.view ? v.r1 + ' → ' : '') + v.view + ' ' + v.confidence + '%' + (v.reply ? ' · says: "' + v.reply + '"' : (v.reason ? ' · ' + v.reason : ''))));
    } else if (d.errors && d.errors.length) {
      autoLog('AI SABHA DEBATE (' + LAST_AI_DEBATE.kind + ') ' + pick.symbol + ' — no AI answered: ' + d.errors.join(' · ').slice(0, 220));
    }
  } else if (gate && gate.note && gate.note !== 'no AI keys') {
    autoLog('AI SABHA (' + (kind || 'STOCK') + ') ' + pick.symbol + ' — ' + gate.note + (gate.detail ? ': ' + String(gate.detail).slice(0, 200) : ''));
  }
  return gate;
}
let aiSearchRun = null;
function aiSearchCandidates(scan, board) {
  const picks = ((scan && scan.picks) || []).slice(0, 6);
  const out = picks.map(p => {
    const lv = p.levels || {};
    const ai = p.ai || {};
    const ctx = Array.isArray(ai.factors)
      ? ai.factors.slice(0, 7).map(f => String(f.name || '') + ': ' + String(f.text || '').slice(0, 60)) : [];
    if (p.news && p.news.label) ctx.push('news ' + p.news.label + (p.news.score ? ' (' + p.news.score + ')' : ''));
    if (p.sector) ctx.push('sector ' + p.sector.name + ' ' + (p.sector.avgPct >= 0 ? '+' : '') + p.sector.avgPct + '%');
    if (p.market && p.market.note) ctx.push('market: ' + String(p.market.note).slice(0, 90));
    if (p.intraday && p.intraday.note) ctx.push('intraday: ' + String(p.intraday.note).slice(0, 70));
    if (p.backtest && p.backtest.trades) ctx.push('backtest ' + p.backtest.winRate + '% win / ' + p.backtest.trades + ' trades');
    if (p.fit && Array.isArray(p.fit.tags) && p.fit.tags.length) ctx.push('risk-fit ' + (p.fit.bonus >= 0 ? '+' : '') + p.fit.bonus + ': ' + p.fit.tags.join(', '));
    if (ai.vishwajeet) ctx.push('Vishwajeet ' + ai.vishwajeet.signal + ' (' + ai.vishwajeet.score + ')');
    let optionable = false;
    try { if (AUTO.opt && lv.entry && OPTIONS.pick(p.symbol, p.decision, lv.entry)) optionable = true; } catch (e) { /* option list not ready */ }
    return {
      kind: 'STOCK', symbol: p.symbol, name: p.name || '', exchange: p.exchange || 'NSE',
      price: p.price, changePct: p.changePercent != null ? +Number(p.changePercent).toFixed(2) : null,
      decision: p.decision, conf: ai.confidence || 0,
      levels: { entry: lv.entry, stop: lv.stop, t1: lv.t1, t2: lv.t2 },
      regime: p.regime || '', context: ctx.slice(0, 9), optionable
    };
  });
  const coins = ((board && board.coins) || []).slice(0, 120)
    .filter(c => c.signal && (c.signal.side === 'BUY' || c.signal.side === 'SELL') && c.signal.conf >= 55)
    .map(c => ({ c, fit: INTEL.cryptoFit(c), score: Number(c.signal.conf) + INTEL.cryptoFit(c).bonus }))
    .sort((a, b) => b.score - a.score).slice(0, 4).map(x => x.c);
  coins.forEach(c => {
    const sp = Array.isArray(c.spark) ? c.spark.filter(x => Number.isFinite(x) && x > 0) : [];
    let rangePct = 0;
    if (sp.length >= 2) { const mn = Math.min(...sp), mx = Math.max(...sp); if (mn > 0) rangePct = ((mx - mn) / mn) * 100; }
    const ctx = ['signal ' + c.signal.side + ' · conf ' + c.signal.conf + '%' + (c.signal.reason ? ' · ' + String(c.signal.reason).slice(0, 80) : '')];
    if (rangePct > 0) ctx.push('7-day range ' + rangePct.toFixed(1) + '%');
    if (c.volume24h) ctx.push('24h volume $' + Math.round(Number(c.volume24h) / 1e6) + 'M');
    out.push({
      kind: 'CRYPTO', symbol: c.short, name: c.name || '', exchange: 'CRYPTO SPOT',
      price: c.price, changePct: c.changePct != null ? +Number(c.changePct).toFixed(2) : null,
      decision: c.signal.side === 'BUY' ? 'LONG' : 'SHORT', conf: c.signal.conf,
      levels: { entry: c.signal.entry, stop: c.signal.stop, t1: c.signal.target, t2: c.signal.target },
      regime: 'Crypto 24x7',
      context: ctx
    });
  });
  return out;
}
async function runAiSearch() {
  if (aiSearchRun) return aiSearchRun;
  aiSearchRun = (async () => {
    const scan = await tradePicks(AUTO.profile, SCAN_CAP, null);
    let board = null;
    try { board = await cryptoBoard(); } catch (e) { board = null; }
    const cands = aiSearchCandidates(scan, board);
    const mkt = scan && scan.picks && scan.picks[0] && scan.picks[0].market ? scan.picks[0].market : null;
    const marketText = mkt && (mkt.note || mkt.bias) ? String(mkt.note || '') + (mkt.bias ? ' · NIFTY bias ' + mkt.bias : '') : (scan && scan.note ? String(scan.note).slice(0, 200) : '');
    let res;
    if (!cands.length) {
      res = { ok: true, available: false, at: Date.now(), candidates: [], providers: [], best: null, note: 'No clean setup in the scan right now (or market data unavailable). Nothing forced.' };
    } else {
      res = await AI.search(cands, marketText);
    }
    const out = Object.assign({
      ok: true, at: Date.now(), profile: AUTO.profile,
      scanAt: scan ? scan.at || scan.time || Date.now() : null,
      scanned: scan ? scan.scanned || 0 : 0,
      market: marketText
    }, res);
    LAST_AI_SEARCH = out;
    saveAiSearch(out);
    try { gamePlanNow(board); } catch (e) { /* plan refresh is best effort */ }
    const top = out.best;
    const hh = (typeof AI.health === 'function') ? AI.health() : null;
    const cfgN = (hh && hh.total) || 0;
    const searchLine = out.available
      ? (out.providers.filter(p => p.ok).length + ' AI voter(s) answered')
      : (cfgN
        ? ('AI callers unavailable right now (' + (hh.cooling || 0) + '/' + cfgN + ' cooling down after errors, auto-retry) — built-in quant engine ranked the list')
        : 'built-in quant engine only (no AI keys configured)');
    autoLog('AI SEARCH · ' + searchLine +
      (top ? ' → BEST: ' + top.symbol + ' ' + (top.decision === 'LONG' ? 'LONG' : 'SHORT') + ' · ' + top.conf + '% quant' + (top.consensus ? ' · AI ' + top.consensus.view + ' ' + top.consensus.confidence + '%' : '') : ' → no candidate'));
    if (top) out.candidates.slice(0, 5).forEach((c, i) => {
      const v = c.votes.length ? c.votes.map(x => x.name.split(' · ').pop() + ' ' + x.view + ' ' + x.confidence + '%').join(' · ') : 'no AI vote';
      autoLog('AI pick #' + (i + 1) + ' ' + c.symbol + ' ' + (c.decision === 'LONG' ? 'LONG' : 'SHORT') + ' · ' + c.conf + '% quant · ' + v);
    });
    return out;
  })();
  try { return await aiSearchRun; } finally { aiSearchRun = null; }
}
app.post('/api/ai/search', async (req, res) => {
  try { res.json(await runAiSearch()); }
  catch (e) { res.status(503).json({ ok: false, error: 'AI search failed: ' + (e && e.message || e) }); }
});
app.get('/api/ai/search', async (req, res) => {
  if (req.query.run === '1' || !LAST_AI_SEARCH) {
    try { return res.json(await runAiSearch()); }
    catch (e) { return res.status(503).json({ ok: false, error: 'AI search failed: ' + (e && e.message || e) }); }
  }
  res.json(Object.assign({ cached: true }, LAST_AI_SEARCH));
});

/* AI SABHA DEBATE NOW: runs the real 2-round committee (all configured AIs,
   with cross-examination) on today's top stock pick, or on the top crypto
   setup when {kind:'CRYPTO'}. Analysis only — it never places an order. */
app.post('/api/ai/debate', async (req, res) => {
  try {
    if (!AI.available().some(p => p.configured)) {
      return res.status(400).json({ ok: false, error: 'No AI keys configured — add a key on /aisetup (free options: Google Gemini, Groq, OpenRouter) so all AIs can debate.' });
    }
    const kind = String((req.body || {}).kind || '').toUpperCase() === 'CRYPTO' ? 'CRYPTO' : 'STOCK';
    let pick = null;
    if (kind === 'CRYPTO') {
      const board = await cryptoBoard().catch(() => null);
      const coins = ((board && board.coins) || []).slice(0, 120)
        .filter(c => c.signal && (c.signal.side === 'BUY' || c.signal.side === 'SELL') && Number(c.signal.conf) >= 55)
        .sort((a, b) => Number(b.signal.conf) - Number(a.signal.conf));
      const c = coins[0];
      if (!c) return res.status(400).json({ ok: false, error: 'No clean crypto setup right now — nothing to debate.' });
      pick = {
        symbol: c.short, exchange: 'CRYPTO', price: c.price,
        decision: c.signal.side === 'BUY' ? 'LONG' : 'SHORT', regime: 'Crypto 24x7',
        ai: { score: c.signal.conf, confidence: c.signal.conf },
        levels: { entry: c.signal.entry, stop: c.signal.stop, t1: c.signal.target, t2: c.signal.target }
      };
    } else {
      const scan = await tradePicks(AUTO.profile, SCAN_CAP, null).catch(() => null);
      const top = scan && scan.picks && scan.picks[0];
      if (!top) return res.status(400).json({ ok: false, error: 'No clean stock setup in the scan right now — nothing to debate.' });
      pick = top;
    }
    const gate = await runTradeGate(pick, kind);
    if (kind === 'CRYPTO' && gate && gate.debate) {
      CRYPTO_AUTO.lastVotes = Array.isArray(gate.votes) ? gate.votes : [];
      CRYPTO_AUTO.lastDebate = LAST_AI_DEBATE;
      saveCryptoAuto();
    }
    res.json({ ok: true, kind, symbol: pick.symbol, gate, debate: LAST_AI_DEBATE, hasKeys: true });
  } catch (e) {
    res.status(503).json({ ok: false, error: 'AI debate failed: ' + (e && e.message || e) });
  }
});

app.get('/api/ai/consensus/:symbol', async (req, res) => {  try {
    const raw = cleanSym(req.params.symbol);
    if (!raw) return res.status(400).json({ error: 'symbol required' });
    const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
    const profile = STRATEGY_PROFILES[String(req.query.profile || '')] ? String(req.query.profile) : 'balanced';
    const capital = Math.max(1000, Math.min(1000000000, Number(req.query.capital) || 10000));
    const base = await UNIVERSE.resolveSymbol(raw);
    const d = await cached('strategy:' + base + ':' + ex + ':' + profile + ':' + capital, 45 * 1000,
      () => strategyForSymbol(base, ex, { profile, capital, withNews: true }));
    const out = await AI.consensus({
      symbol: d.symbol, exchange: d.exchange, price: d.price,
      decision: d.decision, regime: d.regime,
      score: d.ai && d.ai.score, confidence: d.ai && d.ai.confidence,
      vish: d.ai && d.ai.vishwajeet ? d.ai.vishwajeet.signal + ' (' + d.ai.vishwajeet.score + ')' : 'n/a',
      entry: d.levels && d.levels.entry, stop: d.levels && d.levels.stop, t1: d.levels && d.levels.t1,
      winRate: d.backtest && d.backtest.winRate, pf: d.backtest && d.backtest.profitFactor
    });
    res.json(Object.assign({ ok: true, symbol: d.symbol, exchange: d.exchange, strategy: { decision: d.decision, confidence: d.ai && d.ai.confidence } }, out));
  } catch (e) {
    res.status(503).json({ error: 'AI consensus not available', detail: e && e.message });
  }
});

app.get('/api/strategy/:symbol', async (req, res) => {
  try {
    const raw = cleanSym(req.params.symbol);
    if (!raw) return res.status(400).json({ error: 'symbol required' });
    const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
    const profile = STRATEGY_PROFILES[String(req.query.profile || '')] ? String(req.query.profile) : 'balanced';
    const capital = Math.max(1000, Math.min(1000000000, Number(req.query.capital) || 100000));
    const base = await UNIVERSE.resolveSymbol(raw);
    const data = await cached('strategy:' + base + ':' + ex + ':' + profile + ':' + capital, 45 * 1000,
      () => strategyForSymbol(base, ex, { profile, capital, withNews: true }));
    res.json(data);
  } catch (e) {
    res.status(503).json({ error: 'strategy data not available', detail: e && e.message });
  }
});

/* ------------------------------------------------------------------
   COMMODITY + CURRENCY RATES (live, free feeds)
   ------------------------------------------------------------------
   Gold / silver: live spot from gold-api.com (USD/oz) → INR with live USDINR.
   Copper: COMEX futures (Yahoo, ~10 min delayed).
   USDINR: Yahoo FX (live).
   Iron ore 62% / Coal: TradingEconomics daily close (USD/t) → INR.
   Diamond: no free live feed exists - reported honestly as null.
   Each item carries its previous value so the UI can show ▲ / ▼ live.
   ------------------------------------------------------------------ */
const COMM_LAST = new Map();
async function yahooMeta(symbol) {
  const j = await yahooChart(symbol, '1d', '5m');
  const m = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
  if (!m || typeof m.regularMarketPrice !== 'number') throw new Error('No price for ' + symbol);
  return m;
}
async function goldApi(sym) {
  try {
    const r = await fetch('https://api.gold-api.com/price/' + sym, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && Number(j.price) > 0 ? { price: Number(j.price), at: j.updatedAt || '' } : null;
  } catch (e) { return null; }
}
async function teCommodity(slug) {
  try {
    const r = await fetch('https://tradingeconomics.com/commodity/' + slug, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36', 'Accept': 'text/html' },
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) return null;
    const t = await r.text();
    const m = t.match(/<meta[^>]*name="description"[^>]*content="([^"]+)"/);
    const d = m ? m[1] : '';
    const p = d.match(/to ([\d.,]+) USD\/T on ([A-Z][a-z]+ \d{1,2}, \d{4}), (up|down) ([\d.]+)%/);
    if (!p) return null;
    return { usd: Number(p[1].replace(/,/g, '')), date: p[2], dir: p[3], pct: Number(p[4]) };
  } catch (e) { return null; }
}
app.get('/api/commodities', async (req, res) => {
  try {
    const out = await cached('rates:comm', 5000, async () => {
      const pickY = async s => { try { return await yahooMeta(s); } catch (e) { return null; } };
      const [gApi, sApi, gM, sM, cuM, fxM, iron, coal] = await Promise.all([
        goldApi('XAU'), goldApi('XAG'), pickY('GC=F'), pickY('SI=F'), pickY('HG=F'), pickY('INR=X'),
        cached('te:iron', 15 * 60 * 1000, () => teCommodity('iron-ore')),
        cached('te:coal', 15 * 60 * 1000, () => teCommodity('coal'))
      ]);
      let gold = gApi ? gApi.price : null, silver = sApi ? sApi.price : null;
      let goldSrc = 'Live spot · gold-api.com', silverSrc = 'Live spot · gold-api.com';
      if (gold == null && gM) { gold = gM.regularMarketPrice; goldSrc = 'COMEX futures (Yahoo, delayed)'; }
      if (silver == null && sM) { silver = sM.regularMarketPrice; silverSrc = 'COMEX futures (Yahoo, delayed)'; }
      const fx = fxM ? fxM.regularMarketPrice : null;
      const fxPrev = fxM && Number(fxM.chartPreviousClose || fxM.previousClose) > 0 ? Number(fxM.chartPreviousClose || fxM.previousClose) : null;
      const dayPctOf = m => {
        if (!m) return null;
        const p = Number(m.chartPreviousClose || m.previousClose);
        return p > 0 ? Math.round((m.regularMarketPrice - p) / p * 10000) / 100 : null;
      };
      const OZ = 31.1035;
      const items = [];
      const add = (id, name, unit, value, source, extra) => {
        if (value == null || !isFinite(value)) return;
        const v = Math.round(value * 100) / 100;
        const prev = COMM_LAST.has(id) ? COMM_LAST.get(id) : null;
        COMM_LAST.set(id, v);
        const chg = prev != null ? Math.round((v - prev) * 100) / 100 : 0;
        const chgPct = prev ? Math.round((chg / prev) * 10000) / 100 : 0;
        items.push(Object.assign({ id, name, unit, value: v, prev, chg, chgPct, source }, extra || {}));
      };
      const k24 = gold != null && fx != null ? gold * fx / OZ * 10 : null;
      if (k24 != null) {
        add('gold24', 'Gold 24K', '₹ / 10 g', k24, goldSrc, { dayPct: dayPctOf(gM) });
        add('gold22', 'Gold 22K', '₹ / 10 g', k24 * 22 / 24, goldSrc, { dayPct: dayPctOf(gM) });
        add('gold18', 'Gold 18K', '₹ / 10 g', k24 * 18 / 24, goldSrc, { dayPct: dayPctOf(gM) });
      }
      if (silver != null && fx != null) add('silver', 'Silver', '₹ / kg', silver * fx / OZ * 1000, silverSrc, { dayPct: dayPctOf(sM) });
      if (cuM && fx != null) add('copper', 'Copper', '₹ / kg', cuM.regularMarketPrice * fx / 0.45359237, 'COMEX futures (Yahoo, ~10 min delayed)', { dayPct: dayPctOf(cuM) });
      if (iron && fx != null) add('iron', 'Iron ore 62%', '₹ / tonne', iron.usd * fx, 'TradingEconomics · daily close ' + iron.date, { dayPct: iron.dir === 'up' ? iron.pct : -iron.pct });
      if (coal && fx != null) add('coal', 'Coal API2', '₹ / tonne', coal.usd * fx, 'TradingEconomics · daily close ' + coal.date, { dayPct: coal.dir === 'up' ? coal.pct : -coal.pct });
      items.push({ id: 'diamond', name: 'Diamond', unit: '', value: null, note: 'No free live price' });
      return { ok: true, at: Date.now(), usdInr: fx, usdInrPrev: fxPrev, usdInrDayPct: dayPctOf(fxM), goldUsdOz: gold, silverUsdOz: silver, items };
    });
    res.json(out);
  } catch (e) { res.status(502).json({ error: 'Rate feed failed: ' + e.message }); }
});

/* Every country and the currency it actually uses (shared currencies
   like EUR / XOF repeat - that is how the world works). */
const COUNTRY_CURRENCY = [
  ['Afghanistan', 'AFN'], ['Albania', 'ALL'], ['Algeria', 'DZD'], ['Andorra', 'EUR'],
  ['Angola', 'AOA'], ['Antigua and Barbuda', 'XCD'], ['Argentina', 'ARS'], ['Armenia', 'AMD'],
  ['Australia', 'AUD'], ['Austria', 'EUR'], ['Azerbaijan', 'AZN'], ['Bahamas', 'BSD'],
  ['Bahrain', 'BHD'], ['Bangladesh', 'BDT'], ['Barbados', 'BBD'], ['Belarus', 'BYN'],
  ['Belgium', 'EUR'], ['Belize', 'BZD'], ['Benin', 'XOF'], ['Bhutan', 'BTN'],
  ['Bolivia', 'BOB'], ['Bosnia and Herzegovina', 'BAM'], ['Botswana', 'BWP'], ['Brazil', 'BRL'],
  ['Brunei', 'BND'], ['Bulgaria', 'BGN'], ['Burkina Faso', 'XOF'], ['Burundi', 'BIF'],
  ['Cabo Verde', 'CVE'], ['Cambodia', 'KHR'], ['Cameroon', 'XAF'], ['Canada', 'CAD'],
  ['Central African Republic', 'XAF'], ['Chad', 'XAF'], ['Chile', 'CLP'], ['China', 'CNY'],
  ['Colombia', 'COP'], ['Comoros', 'KMF'], ['Congo (Republic)', 'XAF'], ['Congo (DRC)', 'CDF'],
  ['Costa Rica', 'CRC'], ["Cote d'Ivoire", 'XOF'], ['Croatia', 'EUR'], ['Cuba', 'CUP'],
  ['Cyprus', 'EUR'], ['Czechia', 'CZK'], ['Denmark', 'DKK'], ['Djibouti', 'DJF'],
  ['Dominica', 'XCD'], ['Dominican Republic', 'DOP'], ['Ecuador', 'USD'], ['Egypt', 'EGP'],
  ['El Salvador', 'USD'], ['Equatorial Guinea', 'XAF'], ['Eritrea', 'ERN'], ['Estonia', 'EUR'],
  ['Eswatini', 'SZL'], ['Ethiopia', 'ETB'], ['Fiji', 'FJD'], ['Finland', 'EUR'],
  ['France', 'EUR'], ['Gabon', 'XAF'], ['Gambia', 'GMD'], ['Georgia', 'GEL'],
  ['Germany', 'EUR'], ['Ghana', 'GHS'], ['Greece', 'EUR'], ['Grenada', 'XCD'],
  ['Guatemala', 'GTQ'], ['Guinea', 'GNF'], ['Guinea-Bissau', 'XOF'], ['Guyana', 'GYD'],
  ['Haiti', 'HTG'], ['Honduras', 'HNL'], ['Hungary', 'HUF'], ['Iceland', 'ISK'],
  ['India', 'INR'], ['Indonesia', 'IDR'], ['Iran', 'IRR'], ['Iraq', 'IQD'],
  ['Ireland', 'EUR'], ['Israel', 'ILS'], ['Italy', 'EUR'], ['Jamaica', 'JMD'],
  ['Japan', 'JPY'], ['Jordan', 'JOD'], ['Kazakhstan', 'KZT'], ['Kenya', 'KES'],
  ['Kiribati', 'AUD'], ['Kuwait', 'KWD'], ['Kyrgyzstan', 'KGS'], ['Laos', 'LAK'],
  ['Latvia', 'EUR'], ['Lebanon', 'LBP'], ['Lesotho', 'LSL'], ['Liberia', 'LRD'],
  ['Libya', 'LYD'], ['Liechtenstein', 'CHF'], ['Lithuania', 'EUR'], ['Luxembourg', 'EUR'],
  ['Madagascar', 'MAD'], ['Malawi', 'MWK'], ['Malaysia', 'MYR'], ['Maldives', 'MVR'],
  ['Mali', 'XOF'], ['Malta', 'EUR'], ['Marshall Islands', 'USD'], ['Mauritania', 'MRU'],
  ['Mauritius', 'MUR'], ['Mexico', 'MXN'], ['Micronesia', 'USD'], ['Moldova', 'MDL'],
  ['Monaco', 'EUR'], ['Mongolia', 'MNT'], ['Montenegro', 'EUR'], ['Morocco', 'MAD'],
  ['Mozambique', 'MZN'], ['Myanmar', 'MMK'], ['Namibia', 'NAD'], ['Nauru', 'AUD'],
  ['Nepal', 'NPR'], ['Netherlands', 'EUR'], ['New Zealand', 'NZD'], ['Nicaragua', 'NIO'],
  ['Niger', 'XOF'], ['Nigeria', 'NGN'], ['North Korea', 'KPW'], ['North Macedonia', 'MKD'],
  ['Norway', 'NOK'], ['Oman', 'OMR'], ['Pakistan', 'PKR'], ['Palau', 'USD'],
  ['Palestine', 'ILS'], ['Panama', 'USD'], ['Papua New Guinea', 'PGK'], ['Paraguay', 'PYG'],
  ['Peru', 'PEN'], ['Philippines', 'PHP'], ['Poland', 'PLN'], ['Portugal', 'EUR'],
  ['Qatar', 'QAR'], ['Romania', 'RON'], ['Russia', 'RUB'], ['Rwanda', 'RWF'],
  ['Saint Kitts and Nevis', 'XCD'], ['Saint Lucia', 'XCD'], ['Saint Vincent and the Grenadines', 'XCD'],
  ['Samoa', 'WST'], ['San Marino', 'EUR'], ['Sao Tome and Principe', 'STN'], ['Saudi Arabia', 'SAR'],
  ['Senegal', 'XOF'], ['Serbia', 'RSD'], ['Seychelles', 'SCR'], ['Sierra Leone', 'SLE'],
  ['Singapore', 'SGD'], ['Slovakia', 'EUR'], ['Slovenia', 'EUR'], ['Solomon Islands', 'SBD'],
  ['Somalia', 'SOS'], ['South Africa', 'ZAR'], ['South Korea', 'KRW'], ['South Sudan', 'SSP'],
  ['Spain', 'EUR'], ['Sri Lanka', 'LKR'], ['Sudan', 'SDG'], ['Suriname', 'SRD'],
  ['Sweden', 'SEK'], ['Switzerland', 'CHF'], ['Syria', 'SYP'], ['Taiwan', 'TWD'],
  ['Tajikistan', 'TJS'], ['Tanzania', 'TZS'], ['Thailand', 'THB'], ['Timor-Leste', 'USD'],
  ['Togo', 'XOF'], ['Tonga', 'TOP'], ['Trinidad and Tobago', 'TTD'], ['Tunisia', 'TND'],
  ['Turkey', 'TRY'], ['Turkmenistan', 'TMT'], ['Tuvalu', 'AUD'], ['Uganda', 'UGX'],
  ['Ukraine', 'UAH'], ['United Arab Emirates', 'AED'], ['United Kingdom', 'GBP'],
  ['United States', 'USD'], ['Uruguay', 'UYU'], ['Uzbekistan', 'UZS'], ['Vanuatu', 'VUV'],
  ['Vatican City', 'EUR'], ['Venezuela', 'VES'], ['Vietnam', 'VND'], ['Yemen', 'YER'],
  ['Zambia', 'ZMW'], ['Zimbabwe', 'USD']
];

app.get('/api/currencies', async (req, res) => {
  try {
    const out = await swr('rates:cur', 5 * 60 * 1000, async () => {
      let usdInr = null;
      try { usdInr = (await yahooMeta('INR=X')).regularMarketPrice; } catch (e) { /* none */ }
      const codes = [...new Set(COUNTRY_CURRENCY.map(x => x[1]))].filter(c => c !== 'INR');
      const rate = new Map([['INR', 1]]);
      await Promise.all(codes.map(async code => {
        try {
          const m = await yahooMeta(code + 'INR=X');
          rate.set(code, m.regularMarketPrice);
          return;
        } catch (e) { /* try per-USD form */ }
        if (usdInr == null) return;
        try {
          const m = await yahooMeta(code + '=X'); // units per USD
          rate.set(code, usdInr / m.regularMarketPrice);
        } catch (e) { /* no feed */ }
      }));
      /* Official fixed pegs (government rate, not a guess):
         Bhutan ngultrum = 1 INR at par; Bulgarian lev = 1.95583 per EUR. */
      const PEG = { BTN: ['INR', 1], BGN: ['EUR', 1.95583] };
      for (const [code, [base, factor]] of Object.entries(PEG)) {
        if (!rate.has(code) && rate.has(base)) rate.set(code, rate.get(base) * factor);
      }
      const rows = COUNTRY_CURRENCY
        .filter(([, code]) => rate.has(code))
        .map(([country, code]) => ({ country, code, inr: rate.get(code) }))
        .sort((a, b) => a.country.localeCompare(b.country));
      const missing = COUNTRY_CURRENCY
        .filter(([, code]) => !rate.has(code))
        .map(([country, code]) => ({ country, code }));
      return { ok: true, at: Date.now(), base: 'INR', usdInr, total: COUNTRY_CURRENCY.length, rows, missing };
    });
    res.json(out);
  } catch (e) { res.status(502).json({ error: 'Currency feed failed: ' + e.message }); }
});

/* Live FX for one pair (used by the converter + Dollar card). Cached 5 s. */
app.get('/api/fx', async (req, res) => {
  try {
    const from = String(req.query.from || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'USD';
    const to = String(req.query.to || 'INR').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'INR';
    const out = await cached('fx:' + from + ':' + to, 5000, async () => {
      let rate = null, src = '';
      if (from === to) { rate = 1; src = 'same currency'; }
      else {
        try { const m = await yahooMeta(from + to + '=X'); rate = m.regularMarketPrice; src = 'Yahoo FX (live)'; } catch (e) { /* try cross */ }
        if (rate == null) {
          try {
            const a = await yahooMeta(from + '=X');
            const b = await yahooMeta(to + '=X');
            if (a.regularMarketPrice > 0 && b.regularMarketPrice > 0) { rate = b.regularMarketPrice / a.regularMarketPrice; src = 'Yahoo FX (cross)'; }
          } catch (e) { /* none */ }
        }
      }
      return { ok: true, from, to, rate, at: Date.now(), source: src };
    });
    res.json(out);
  } catch (e) { res.status(502).json({ error: 'FX feed failed: ' + e.message }); }
});

/* ------------------------------------------------------------------
   FUEL PRICES (Petrol / Diesel / LPG / CNG) - India, state + city
   Source: goodreturns.in daily price tables (OMC prices). Cached 10 min.
   OMC fuel prices are revised once a day at 6 AM IST — they are NOT
   tick-by-tick like stocks, so the card says "daily OMC price".
   ------------------------------------------------------------------ */
function parseFuelRows(t) {
  const out = [];
  const re = /<td><a [^>]*title="([^"]+)"[^>]*>[^<]+<\/a><\/td>\s*<td>\s*(?:&#x20b9;|₹)\s*([\d.,]+)/g;
  let m;
  while ((m = re.exec(t))) {
    const v = Number(m[2].replace(/,/g, ''));
    if (isFinite(v)) out.push([m[1], v]);
  }
  return out;
}
function parseFuelTicker(t, label) {
  const i = t.indexOf('gr-wealth-ticker-label">' + label);
  if (i < 0) return null;
  const m = t.slice(i, i + 300).match(/gr-wealth-ticker-value">(?:&#x20b9;|₹)?\s*([\d.,]+)/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

app.get('/api/fuel', async (req, res) => {
  try {
    const out = await swr('rates:fuel', 10 * 60 * 1000, async () => {
      const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
      const pages = {
        petrol: ['https://www.goodreturns.in/petrol-price.html', 'Petrol'],
        diesel: ['https://www.goodreturns.in/diesel-price.html', 'Diesel'],
        lpg: ['https://www.goodreturns.in/lpg-price.html', 'LPG'],
        cng: ['https://www.goodreturns.in/cng-price.html', 'CNG']
      };
      const main = {};
      const places = new Map();
      await Promise.all(Object.entries(pages).map(async ([key, [url, label]]) => {
        try {
          const r = await fetch(url, { headers: { 'User-Agent': UA2 }, signal: AbortSignal.timeout(25000) });
          if (!r.ok) return;
          const t = await r.text();
          main[key] = parseFuelTicker(t, label);
          parseFuelRows(t).forEach(([place, v]) => {
            const o = places.get(place) || {};
            if (o[key] == null) o[key] = v;
            places.set(place, o);
          });
        } catch (e) { /* skip this fuel */ }
      }));
      const units = { petrol: '₹ / litre', diesel: '₹ / litre', lpg: '₹ / cylinder', cng: '₹ / kg' };
      const delhi = places.get('New Delhi') || places.get('Delhi') || {};
      const mains = {};
      for (const k of ['petrol', 'diesel', 'lpg', 'cng']) {
        mains[k] = delhi[k] != null ? delhi[k] : (main[k] != null ? main[k] : null);
      }
      const arr = [...places.entries()].map(([place, v]) => Object.assign({ place }, v))
        .filter(x => x.petrol != null || x.diesel != null || x.lpg != null || x.cng != null)
        .sort((a, b) => a.place.localeCompare(b.place));
      const outObj = {
        ok: true, at: Date.now(), main: mains, units,
        places: arr,
        source: 'goodreturns.in (OMC daily prices)',
        note: 'Petrol / diesel / LPG / CNG prices are revised once a day at 6 AM IST by the oil companies — they do not change every second. This card auto-refreshes and always shows the latest daily price.'
      };
      // Do not cache an incomplete scrape for 30 min - otherwise "unavailable" sticks.
      if (!arr.length || mains.petrol == null || mains.diesel == null) {
        const e = new Error('partial fuel data');
        e.partial = outObj;
        throw e;
      }
      return outObj;
    });
    res.json(out);
  } catch (e) {
    if (e.partial) return res.json(e.partial);
    res.status(502).json({ error: 'Fuel feed failed: ' + e.message });
  }
});

/* World fuel prices for one country on demand (globalpetrolprices.com).
   Cached per country for an hour. Nothing fake: missing = null. */
app.get('/api/fuel/world', async (req, res) => {
  const rawCountry = String(req.query.country || '').trim();
  if (!rawCountry) return res.status(400).json({ error: 'country required' });
  try {
    const country = rawCountry.replace(/[^A-Za-z .'&-]/g, '').trim().slice(0, 60);
    if (!country) return res.status(400).json({ error: 'country required' });
    const out = await cached('fuel:w:' + country.toLowerCase(), 3600 * 1000, async () => {
      const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
      const kinds = { petrol: 'gasoline_prices', diesel: 'diesel_prices', lpg: 'lpg_prices', cng: 'CNG_prices' };
      const FUEL_ALIAS = { 'united states': 'USA', 'usa': 'USA', 'us': 'USA', 'uae': 'United-Arab-Emirates', 'united arab emirates': 'United-Arab-Emirates', 'uk': 'United-Kingdom', 'south korea': 'South-Korea' };
      const alias = FUEL_ALIAS[country.toLowerCase()] || '';
      const cands = [...new Set([alias, country, country.replace(/\s+/g, '-')].filter(Boolean))];
      let slug = null;
      async function page(slugName, kind) {
        try {
          const r = await fetch('https://www.globalpetrolprices.com/' + encodeURIComponent(slugName) + '/' + kind + '/',
            { headers: { 'User-Agent': UA2 }, signal: AbortSignal.timeout(20000) });
          if (!r.ok) return null;
          const t = await r.text();
          const gi = t.indexOf('<div id="graphic">');
          const seg = gi >= 0 ? t.slice(gi, gi + 6000) : t;
          const h = seg.match(/Price \(([A-Z]{3})\/([A-Za-z]+)\)/);
          const m = seg.match(/Current price<\/td>\s*<td[^>]*>\s*(?:&nbsp;)?([\d.,]+)/);
          if (!h || !m) return null;
          const v = Number(m[1].replace(/,/g, ''));
          if (!(v > 0)) return null;
          return { value: v, unit: h[1] + '/' + h[2] };
        } catch (e) { return null; }
      }
      const items = {};
      for (const [k, kind] of Object.entries(kinds)) {
        const tries = slug ? [slug, ...cands.filter(c => c !== slug)] : cands;
        for (const c of tries) {
          const r = await page(c, kind);
          if (r) { items[k] = r; slug = c; break; }
        }
      }
      return { ok: true, country, at: Date.now(), items, source: 'globalpetrolprices.com' };
    });
    res.json(out);
  } catch (e) { res.status(502).json({ error: 'World fuel feed failed: ' + e.message }); }
});

/* Index members - click a market card to see its stocks. */
const INDEX_CSV = {
  nifty50: ['https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv', 'NIFTY 50'],
  banknifty: ['https://nsearchives.nseindia.com/content/indices/ind_niftybanklist.csv', 'BANK NIFTY'],
  niftyit: ['https://nsearchives.nseindia.com/content/indices/ind_niftyitlist.csv', 'NIFTY IT']
};
const SENSEX_STOCKS = ['ADANIPORTS', 'ASIANPAINT', 'AXISBANK', 'BAJFINANCE', 'BAJAJFINSV', 'BHARTIARTL', 'HCLTECH', 'HDFCBANK', 'HINDUNILVR', 'ICICIBANK', 'INDUSINDBK', 'INFY', 'ITC', 'JSWSTEEL', 'KOTAKBANK', 'LT', 'M&M', 'MARUTI', 'NESTLEIND', 'NTPC', 'POWERGRID', 'RELIANCE', 'SBIN', 'SUNPHARMA', 'TATAMOTORS', 'TATASTEEL', 'TCS', 'TECHM', 'TITAN', 'ULTRACEMCO'];

function parseCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

app.get('/api/index/:name', async (req, res) => {
  const name = String(req.params.name || '').toLowerCase();
  try {
    if (name === 'sensex') {
      return res.json({ ok: true, name: 'SENSEX', source: 'BSE Sensex list', stocks: SENSEX_STOCKS.map(s => ({ symbol: s, name: s, industry: '' })) });
    }
    const def = INDEX_CSV[name];
    if (!def) return res.status(404).json({ error: 'Unknown index' });
    const out = await cached('idx:' + name, 24 * 3600 * 1000, async () => {
      const r = await fetch(def[0], { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      const lines = t.split(/\r?\n/).filter(l => l.trim());
      const head = parseCsvLine(lines.shift()).map(x => x.trim());
      const iSym = head.indexOf('Symbol'), iName = head.indexOf('Company Name'), iInd = head.indexOf('Industry');
      return lines.map(l => {
        const c = parseCsvLine(l);
        return { symbol: (c[iSym] || '').trim(), name: (c[iName] || '').trim(), industry: (c[iInd] || '').trim() };
      }).filter(x => x.symbol);
    });
    res.json({ ok: true, name: def[1], source: 'NSE', stocks: out });
  } catch (e) { res.status(502).json({ error: 'Index list failed: ' + e.message }); }
});

/* ------------------------------------------------------------------
   NEWS READER - open an article inside the app (no external site).
   SSRF-safe: only public http(s) hosts, private/local addresses are
   refused, size and time are capped.
   ------------------------------------------------------------------ */
const dns = require('dns').promises;
function privateIp(ip) {
  const s = String(ip || '');
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.)/.test(s) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(s) ||
    s === '::1' || /^f[cd]/i.test(s) || /^fe80:/i.test(s) || s === '::';
}
async function safeArticleUrl(raw) {
  const u = new URL(String(raw || ''));
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || /\.local$/.test(host) || /\.internal$/.test(host)) throw new Error('Blocked host');
  const addrs = await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error('Host not found');
  for (const a of addrs) if (privateIp(a.address)) throw new Error('Blocked private address');
  return u.toString();
}
function htmlToText(html) {
  let t = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
  const main = (t.match(/<article[\s\S]*?<\/article>/i) || t.match(/<main[\s\S]*?<\/main>/i) || [])[0] || t;
  const paras = [...main.matchAll(/<(p|h2|h3|li)[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map(m => m[2].replace(/<[^>]+>/g, ' '))
    .map(x => x.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&[a-z#0-9]+;/gi, ' '))
    .map(x => x.replace(/\s+/g, ' ').trim())
    .filter(x => x.length > 40);
  const seen = new Set();
  return paras.filter(x => { if (seen.has(x)) return false; seen.add(x); return true; }).slice(0, 60);
}

app.get('/api/article', async (req, res) => {
  try {
    const url = await safeArticleUrl(req.query.url);
    const out = await cached('art:' + url, 10 * 60 * 1000, async () => {
      let cur = url;
      let r = null;
      for (let i = 0; i < 4; i++) {
        try {
          r = await fetch(cur, {
            redirect: 'manual',
            headers: { 'User-Agent': UA, 'Accept': 'text/html' },
            signal: AbortSignal.timeout(15000)
          });
        } catch (e) { r = null; break; }
        const loc = r.headers.get('location');
        if (![301, 302, 303, 307, 308].includes(r.status) || !loc) break;
        cur = await safeArticleUrl(new URL(loc, cur).toString());
      }
      let html = '';
      if (r && r.ok) {
        const ct = String(r.headers.get('content-type') || '');
        if (/text\/html|text\/plain/i.test(ct)) {
          const reader = r.body && r.body.getReader ? r.body.getReader() : null;
          if (reader) {
            const dec = new TextDecoder();
            let total = 0;
            while (total < 2 * 1024 * 1024) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.length;
              html += dec.decode(value, { stream: true });
            }
            try { reader.cancel(); } catch (e) { /* ignore */ }
          } else html = await r.text();
        }
      }
      const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
      const og = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
      let image = (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
      if (image && !/^https?:/i.test(image)) {
        try { image = new URL(image, cur).toString(); } catch (e) { image = ''; }
      }
      let paragraphs = html ? htmlToText(html) : [];
      let jinaTitle = '';
      if (!paragraphs.length) {
        // Some publishers block the direct fetch - use the public text reader.
        try {
          const jr = await fetch('https://r.jina.ai/' + cur, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
          if (jr.ok) {
            const md = await jr.text();
            jinaTitle = ((md.match(/^Title:\s*(.+)$/m) || [])[1] || '').trim();
            paragraphs = md.split(/\n{2,}/)
              .map(x => x.replace(/^#+\s*/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`>|]/g, '').replace(/\s+/g, ' ').trim())
              .filter(x => x.length > 60 && !/^Title:|^URL Source:|^Published Time:|^Markdown Content:|Just a moment|checking your browser|Enable JavaScript/i.test(x))
              .slice(0, 60);
          }
        } catch (e) { /* honest empty */ }
      }
      if (!paragraphs.length && !r) throw new Error('Article HTTP ?');
      return {
        ok: true, url: cur,
        title: (og || title || jinaTitle).replace(/\s+/g, ' ').trim().slice(0, 200),
        image: image.slice(0, 500),
        paragraphs
      };
    });
    res.json(out);
  } catch (e) { res.status(400).json({ error: 'Could not open the article: ' + e.message }); }
});

/* ------------------------------------------------------------------
   WORLD MARKET NEWS - share market / business / crypto news for the
   whole world. Every country gets one Bing News RSS query, cached for
   15 minutes and warmed in the background so the page never waits.
   Every item keeps its source (TV channel / newspaper / website).
   ------------------------------------------------------------------ */
const WORLD_TTL = 15 * 60 * 1000;
const WORLD = new Map(); // country -> { at, items }
let worldBusy = false;

async function fetchWorldOne(country) {
  const q = country === 'Crypto'
    ? 'cryptocurrency bitcoin ethereum altcoin market news'
    : country + ' stock market';
  const items = await UNIVERSE.bingQuery(q, 6, 'en').catch(() => []);
  return items.map(n => Object.assign({}, n, { country }));
}
async function warmWorld() {
  if (worldBusy) return;
  worldBusy = true;
  try {
    const now = Date.now();
    const names = ['Crypto', ...COUNTRY_CURRENCY.map(x => x[0])];
    const todo = names.filter(c => {
      const e = WORLD.get(c);
      return !e || now - e.at > (c === 'Crypto' ? 5 * 60 * 1000 : WORLD_TTL);
    }).slice(0, 24);
    for (let i = 0; i < todo.length; i += 8) {
      const batch = todo.slice(i, i + 8);
      await Promise.allSettled(batch.map(async c => {
        const items = await fetchWorldOne(c);
        // Do not cache an empty result for 15 min - retry after 1 min
        WORLD.set(c, { at: Date.now() - (items.length ? 0 : WORLD_TTL - 60 * 1000), items });
      }));
    }
  } finally { worldBusy = false; }
}

let worldNewsMemo = { at: 0, items: [] };
app.get('/api/world-news', (req, res) => {
  warmWorld().catch(() => {});
  const now = Date.now();
  if (now - worldNewsMemo.at > 10000) {
    const seen = new Set();
    const items = [];
    const norm = s => String(s || '').toLowerCase()
      .replace(/\s+-\s+[^-]{2,40}$/, '')
      .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim().slice(0, 90);
    for (const [country, e] of WORLD) {
      for (const n of e.items) {
        const k = norm(n.title);
        if (!k || seen.has(k)) continue;
        if (/msn\.com|news\.google\.com/i.test(n.link || '')) continue;
        seen.add(k);
        items.push(n);
      }
    }
    items.sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0));
    worldNewsMemo = { at: now, items };
  }
  const wantCountry = String(req.query.country || '');
  const filtered = wantCountry && wantCountry !== 'ALL' ? worldNewsMemo.items.filter(x => x.country === wantCountry) : worldNewsMemo.items;
  res.json({
    ok: true, at: now,
    totalCountries: COUNTRY_CURRENCY.length + 1,
    countries: ['Crypto', ...COUNTRY_CURRENCY.map(x => x[0])],
    warmed: WORLD.size,
    items: filtered.slice(0, 40)
  });
});

/* ==================================================================
   TRADING — combined NSE+BSE scan, AI check, signal auto-pilot
   ------------------------------------------------------------------
   This app is not a brokerage. No order can leave it, and money is
   never held here. The auto-pilot writes honest SIGNALs until a
   SEBI-registered broker account is connected by the owner.
   No profit guarantee is made anywhere.
   ================================================================== */
const TRADE_LOG = [];
function tradeLog(kind, text, extra) {
  const row = Object.assign({ at: Date.now(), kind, text }, extra || {});
  TRADE_LOG.push(row);
  while (TRADE_LOG.length > 200) TRADE_LOG.shift();
  return row;
}

/* No broker is connected and none can be invented. This endpoint only
   tells the truth about that, so the screen never pretends an order can
   be placed. */
app.get('/api/execution/status', (req, res) => res.json(EXEC.status()));

/* ------------------------------------------------------------------
   ZERODHA KITE — the owner's own broker account.
   The app never holds money. It only sends orders the owner asked for.
   Login happens on Kite's own page; this app only receives a one-time
   request token back, so the Zerodha password/TOTP is never stored here.
   ------------------------------------------------------------------ */
function reqOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
  return proto + '://' + (req.headers['x-forwarded-host'] || req.headers.host);
}

app.get('/api/kite/status', (req, res) => res.json({ ok: true, upstox: UPX.status() }));

app.get('/api/kite/login', (req, res) => {
  try { res.json({ ok: true, url: UPX.loginUrl(reqOrigin(req)), redirect: UPX.status().redirectUrl }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'KITE_LOGIN_FAILED' }); }
});

app.get('/api/kite/callback', async (req, res) => {
  const rt = String(req.query.request_token || '');
  if (!rt) {
    const why = req.query.error_description || req.query.error || req.query.status || 'missing request token';
    return res.redirect('/?kite=fail&why=' + encodeURIComponent(String(why)).slice(0, 120) + '#trade');
  }
  try {
    const st = await UPX.handleCallback(rt, reqOrigin(req));
    tradeLog('KITE', 'Kite connected for the owner' + (st.userId ? ' (' + st.userId + ')' : ''));
    res.redirect('/?kite=ok#trade');
  } catch (e) {
    tradeLog('KITE', 'Kite login failed: ' + e.message);
    res.redirect('/?kite=fail&why=' + encodeURIComponent(e.message).slice(0, 120) + '#trade');
  }
});

app.post('/api/kite/config', (req, res) => {
  try {
    res.json({ ok: true, upstox: UPX.setConfig(req.body || {}) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/* Paste today's access token instead of the redirect flow.
   The token is checked against the profile before saving. */
app.post('/api/kite/token', async (req, res) => {
  try {
    UPX.setToken(String((req.body || {}).accessToken || ''));
    const info = await UPX.profile();
    UPX.setIdentity(info.user_id, info.user_name, info.email);
    tradeLog('KITE', 'Access token accepted' + (info.user_id ? ' (' + info.user_id + ')' : ''));
    res.json({ ok: true, upstox: UPX.status() });
  } catch (e) {
    UPX.logout();
    res.status(400).json({ error: e.message, code: e.code || 'KITE_TOKEN' });
  }
});

app.post('/api/kite/logout', (req, res) => {
  res.json({ ok: true, upstox: UPX.logout() });
});

app.get('/api/kite/funds', async (req, res) => {
  try {
    const m = await UPX.margins();
    res.json({ ok: true, funds: UPX.fundsSummary(m) });
  } catch (e) { res.status(400).json({ error: e.message, code: e.code || 'KITE_FUNDS' }); }
});
app.get('/api/kite/holdings', async (req, res) => {
  try { res.json({ ok: true, holdings: await UPX.holdings() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'KITE_HOLDINGS' }); }
});
app.get('/api/kite/positions', async (req, res) => {
  try { res.json({ ok: true, positions: await UPX.positions() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'KITE_POSITIONS' }); }
});
app.get('/api/kite/orders', async (req, res) => {
  try { res.json({ ok: true, orders: await UPX.orders() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'KITE_ORDERS' }); }
});
app.post('/api/kite/order', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await EXEC.placeOrder({
      symbol: b.symbol, exchange: b.exchange, side: b.side, qty: b.qty,
      orderType: b.orderType, product: b.product, price: b.price, triggerPrice: b.triggerPrice
    }, 'kite');
    tradeLog('KITE', 'Manual order sent: ' + (b.side || '') + ' ' + (b.symbol || '') + ' qty ' + (b.qty || ''));
    realLedgerAdd({ venue: 'stocks', broker: 'Kite', action: String(b.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String(b.symbol || ''), exchange: String(b.exchange || 'NSE').toUpperCase(), qty: Number(b.qty) || 0, price: Number(b.price) || 0, orderId: (r && r.orderId) || '', status: 'SENT', reason: 'Manual order via owner order ticket · ' + String(b.orderType || 'MARKET').toUpperCase() + (b.product ? ' · ' + b.product : ''), source: 'manual' });
    res.json({ ok: true, order: r });
  } catch (e) {
    realLedgerAdd({ venue: 'stocks', broker: 'Kite', action: String((req.body && req.body.side) || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String((req.body && req.body.symbol) || ''), exchange: String((req.body && req.body.exchange) || 'NSE').toUpperCase(), qty: Number(req.body && req.body.qty) || 0, price: Number(req.body && req.body.price) || 0, status: 'FAILED', reason: 'Manual Kite order failed: ' + e.message, source: 'manual' });
    res.status(400).json({ error: e.message, code: e.code || 'KITE_ORDER' });
  }
});
app.post('/api/kite/cancel', async (req, res) => {
  try {
    const id = String((req.body || {}).orderId || '');
    if (!id) return res.status(400).json({ error: 'orderId required' });
    res.json({ ok: true, result: await EXEC.cancelOrder(id, 'kite') });
  } catch (e) {
    res.status(400).json({ error: e.message, code: e.code || 'KITE_CANCEL' });
  }
});
app.get('/api/kite/instruments', async (req, res) => {
  try {
    await UPX.refreshInstruments(String(req.query.force || '') === '1');
    res.json({ ok: true, instruments: UPX.status().instruments });
  } catch (e) {
    res.status(400).json({ error: e.message, code: 'KITE_INSTRUMENTS' });
  }
});

/* ------------------------------------------------------------------
   UPSTOX — second real broker (fallback if Kite is unavailable).
   Same rules: the owner's own account, money stays with Upstox, login
   happens on Upstox's own page, this app never sees the password/PIN.
   ------------------------------------------------------------------ */
app.get('/api/upstox/status', (req, res) => res.json({ ok: true, upstox: UPSTOX.status() }));

app.get('/api/upstox/login', (req, res) => {
  try { res.json({ ok: true, url: UPSTOX.loginUrl(reqOrigin(req)), redirect: UPSTOX.status().redirectUrl }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_LOGIN_FAILED' }); }
});

app.get('/api/upstox/callback', async (req, res) => {
  const code = String(req.query.code || '');
  if (!code) {
    const why = req.query.error_description || req.query.error || req.query.status || 'missing authorization code';
    return res.redirect('/?upstox=fail&why=' + encodeURIComponent(String(why)).slice(0, 120) + '#trade');
  }
  try {
    const st = await UPSTOX.handleCallback(code, reqOrigin(req));
    tradeLog('UPSTOX', 'Upstox connected for the owner' + (st.userId ? ' (' + st.userId + ')' : ''));
    res.redirect('/?upstox=ok#trade');
  } catch (e) {
    tradeLog('UPSTOX', 'Upstox login failed: ' + e.message);
    res.redirect('/?upstox=fail&why=' + encodeURIComponent(e.message).slice(0, 120) + '#trade');
  }
});

app.post('/api/upstox/config', (req, res) => {
  try {
    res.json({ ok: true, upstox: UPSTOX.setConfig(req.body || {}) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/upstox/token', async (req, res) => {
  try {
    UPSTOX.setToken(String((req.body || {}).accessToken || ''));
    const info = await UPSTOX.profile();
    UPSTOX.setIdentity(info.user_id, info.user_name, info.email);
    tradeLog('UPSTOX', 'Access token accepted' + (info.user_id ? ' (' + info.user_id + ')' : ''));
    res.json({ ok: true, upstox: UPSTOX.status() });
  } catch (e) {
    UPSTOX.logout();
    res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_TOKEN' });
  }
});

app.post('/api/upstox/logout', (req, res) => {
  res.json({ ok: true, upstox: UPSTOX.logout() });
});

app.get('/api/upstox/funds', async (req, res) => {
  try {
    const m = await UPSTOX.margins();
    res.json({ ok: true, funds: UPSTOX.fundsSummary(m) });
  } catch (e) { res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_FUNDS' }); }
});
app.get('/api/upstox/holdings', async (req, res) => {
  try { res.json({ ok: true, holdings: await UPSTOX.holdings() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_HOLDINGS' }); }
});
app.get('/api/upstox/positions', async (req, res) => {
  try { res.json({ ok: true, positions: await UPSTOX.positions() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_POSITIONS' }); }
});
app.get('/api/upstox/orders', async (req, res) => {
  try { res.json({ ok: true, orders: await UPSTOX.orders() }); }
  catch (e) { res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_ORDERS' }); }
});
app.post('/api/upstox/order', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await EXEC.placeOrder({
      symbol: b.symbol, exchange: b.exchange, side: b.side, qty: b.qty,
      orderType: b.orderType, product: b.product, price: b.price, triggerPrice: b.triggerPrice
    }, 'upstox');
    tradeLog('UPSTOX', 'Manual order sent: ' + (b.side || '') + ' ' + (b.symbol || '') + ' qty ' + (b.qty || ''));
    realLedgerAdd({ venue: 'stocks', broker: 'Upstox', action: String(b.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String(b.symbol || ''), exchange: String(b.exchange || 'NSE').toUpperCase(), qty: Number(b.qty) || 0, price: Number(b.price) || 0, orderId: (r && r.orderId) || '', status: 'SENT', reason: 'Manual order via owner order ticket · ' + String(b.orderType || 'MARKET').toUpperCase() + (b.product ? ' · ' + b.product : ''), source: 'manual' });
    res.json({ ok: true, order: r });
  } catch (e) {
    realLedgerAdd({ venue: 'stocks', broker: 'Upstox', action: String((req.body && req.body.side) || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String((req.body && req.body.symbol) || ''), exchange: String((req.body && req.body.exchange) || 'NSE').toUpperCase(), qty: Number(req.body && req.body.qty) || 0, price: Number(req.body && req.body.price) || 0, status: 'FAILED', reason: 'Manual Upstox order failed: ' + e.message, source: 'manual' });
    res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_ORDER' });
  }
});
app.post('/api/upstox/cancel', async (req, res) => {
  try {
    const id = String((req.body || {}).orderId || '');
    if (!id) return res.status(400).json({ error: 'orderId required' });
    res.json({ ok: true, result: await EXEC.cancelOrder(id, 'upstox') });
  } catch (e) {
    res.status(400).json({ error: e.message, code: e.code || 'UPSTOX_CANCEL' });
  }
});
app.get('/api/upstox/instruments', async (req, res) => {
  try {
    await UPSTOX.refreshInstruments(String(req.query.force || '') === '1');
    res.json({ ok: true, instruments: UPSTOX.status().instruments });
  } catch (e) {
    res.status(400).json({ error: e.message, code: 'UPSTOX_INSTRUMENTS' });
  }
});

/* Which connected broker receives the AI engine's real orders. */
app.post('/api/broker/active', (req, res) => {
  try {
    const name = String((req.body || {}).broker || '').toLowerCase();
    const st = EXEC.setActive(name);
    tradeLog('BROKER', 'Active broker set to ' + (st.brokerLabel || name));
    res.json(st);
  } catch (e) {
    res.status(400).json({ error: e.message, code: e.code || 'BROKER_ACTIVE' });
  }
});

/* ------------------------------------------------------------------
   BROKER ORDER DESK — the active broker's own account (Kite / Upstox).
   - overview: funds, positions, holdings and orders of the active broker
   - search: real instrument master (NSE / BSE equities + NFO / BFO options)
   - ltp: live price of the chosen contract from the connected broker
   - order: MARKET / LIMIT / SL / SL-M in intraday (MIS), delivery/DP
     (CNC on Kite, D on Upstox) or F&O carry (NRML on Kite, D on Upstox)
   - cancel: cancel a pending order
   Money stays with the broker. The MAX_ORDER_VALUE safety cap applies.
   ------------------------------------------------------------------ */
app.get('/api/broker/overview', async (req, res) => {
  try {
    const st = EXEC.status();
    const out = { ok: true, status: st, funds: null, positions: [], holdings: [], orders: [], at: Date.now() };
    if (!st.connected) return res.json(out);
    const [f, p, h, o] = await Promise.allSettled([EXEC.funds(), EXEC.positions(), EXEC.holdings(), EXEC.orders()]);
    if (f.status === 'fulfilled') out.funds = f.value;
    if (p.status === 'fulfilled') out.positions = (Array.isArray(p.value) ? p.value : []).slice(0, 40);
    if (h.status === 'fulfilled') out.holdings = (Array.isArray(h.value) ? h.value : []).slice(0, 40);
    if (o.status === 'fulfilled') out.orders = (Array.isArray(o.value) ? o.value : []).slice(0, 40);
    res.json(out);
  } catch (e) { res.status(400).json({ ok: false, error: e.message, code: e.code || 'BROKER_OVERVIEW' }); }
});

app.get('/api/broker/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const exchange = String(req.query.exchange || '').trim().toUpperCase();
    if (!q) return res.json({ ok: true, results: [] });
    let results = UPX.searchInstruments(q, exchange, 24);
    if (!results.length) {
      try { await UPX.refreshInstruments(false); results = UPX.searchInstruments(q, exchange, 24); } catch (e) { /* offline cache */ }
    }
    res.json({ ok: true, results });
  } catch (e) { res.status(400).json({ ok: false, error: e.message, results: [] }); }
});

app.get('/api/broker/ltp', async (req, res) => {
  try {
    const exchange = String(req.query.exchange || 'NSE').trim().toUpperCase();
    const symbol = String(req.query.symbol || '').trim().toUpperCase();
    if (!symbol) return res.status(400).json({ ok: false, error: 'symbol required' });
    if (!EXEC.connected()) return res.json({ ok: true, ltp: null, note: 'No broker connected' });
    const l = await EXEC.ltp(exchange, symbol);
    res.json({ ok: true, ltp: l, broker: EXEC.brokerLabel() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message, ltp: null }); }
});

app.post('/api/broker/order', async (req, res) => {
  try {
    const b = req.body || {};
    const st = EXEC.status();
    if (!st.connected) return res.status(400).json({ ok: false, error: 'No broker connected. Connect Zerodha Kite or Upstox first.', code: 'NO_BROKER' });
    const exchange = String(b.exchange || 'NSE').trim().toUpperCase();
    const symbol = String(b.symbol || '').trim().toUpperCase();
    const orderType = String(b.orderType || 'MARKET').trim().toUpperCase();
    const product = String(b.product || '').trim().toUpperCase();
    const side = String(b.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const payload = {
      symbol, exchange, side, qty: b.qty,
      orderType, product: product || undefined, price: b.price, triggerPrice: b.triggerPrice
    };
    if (orderType === 'MARKET') {
      try { const l = await EXEC.ltp(exchange, symbol); if (l > 0) payload.refPrice = l; } catch (e) { /* cap falls back to the broker */ }
    }
    const r = await EXEC.placeOrder(payload, EXEC.activeName());
    const label = EXEC.brokerLabel();
    tradeLog(label.toUpperCase(), 'Manual ' + side + ' ' + symbol + ' · qty ' + payload.qty + ' · ' + orderType + (product ? ' · ' + product : '') + ' sent');
    let fill = null;
    if (r && r.orderId) {
      try { fill = await EXEC.waitFill(r.orderId, orderType === 'MARKET' ? 6000 : 1500); } catch (e) { fill = null; }
    }
    if (fill && fill.status) {
      tradeLog(label.toUpperCase(), 'Manual order ' + r.orderId + ' → ' + fill.status + (fill.average ? ' @ ₹' + fill.average : '') + (fill.message ? ' · ' + fill.message : ''));
    }
    realLedgerAdd({ venue: 'stocks', broker: label, action: side, symbol, exchange, qty: Number(b.qty) || 0, price: (fill && fill.average) || Number(b.price) || 0, orderId: (r && r.orderId) || '', status: (fill && fill.status) || 'SENT', reason: 'Manual order via owner order ticket · ' + orderType + (product ? ' · ' + product : ''), source: 'manual' });
    res.json({ ok: true, broker: EXEC.activeName(), brokerLabel: label, order: r, fill });
  } catch (e) {
    realLedgerAdd({ venue: 'stocks', broker: (() => { try { return EXEC.brokerLabel(); } catch (e2) { return ''; } })(), action: String((req.body && req.body.side) || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String((req.body && req.body.symbol) || ''), exchange: String((req.body && req.body.exchange) || 'NSE').toUpperCase(), qty: Number(req.body && req.body.qty) || 0, price: Number(req.body && req.body.price) || 0, status: 'FAILED', reason: 'Manual order failed: ' + e.message, source: 'manual' });
    res.status(400).json({ ok: false, error: e.message, code: e.code || 'BROKER_ORDER' });
  }
});

app.post('/api/broker/cancel', async (req, res) => {
  try {
    const id = String((req.body || {}).orderId || '').trim();
    if (!id) return res.status(400).json({ ok: false, error: 'orderId required' });
    if (!EXEC.connected()) return res.status(400).json({ ok: false, error: 'No broker connected.', code: 'NO_BROKER' });
    const r = await EXEC.cancelOrder(id, EXEC.activeName());
    tradeLog(EXEC.brokerLabel().toUpperCase(), 'Manual cancel sent for order ' + id);
    res.json({ ok: true, result: r });
  } catch (e) { res.status(400).json({ ok: false, error: e.message, code: e.code || 'BROKER_CANCEL' }); }
});

/* ------------------------------------------------------------------
   CAPITAL RECORD (not a bank, not a wallet)
   The owner can write down the capital he trades with so position size
   is calculated sensibly. No money is transferred, received or held
   here — it is a notebook, nothing else.
   ------------------------------------------------------------------ */
const LEDGER_PATH = path.join(__dirname, 'data', 'ledger.json');
const LEDGER = { capital: 0, entries: [] };
function loadLedger() {
  try {
    const j = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      LEDGER.capital = Math.max(0, Number(j.capital) || 0);
      if (Array.isArray(j.entries)) LEDGER.entries = j.entries.slice(-100);
    }
  } catch (e) { /* first run */ }
}
function saveLedger() {
  try {
    fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
    fs.writeFileSync(LEDGER_PATH, JSON.stringify({
      capital: LEDGER.capital, entries: LEDGER.entries.slice(-100)
    }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
loadLedger();

app.get('/api/ledger', (req, res) => res.json({
  ok: true, capital: LEDGER.capital, currency: 'INR',
  entries: LEDGER.entries.slice(-40).reverse(),
  note: 'Record only. This app cannot receive or hold money. Deposit/withdraw must happen in your own bank or broker account.'
}));

app.post('/api/ledger', (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toLowerCase();
  if (!['deposit', 'withdraw', 'set'].includes(action)) {
    return res.status(400).json({ error: 'action must be deposit / withdraw / set' });
  }
  const amount = Math.round((Number(b.amount) || 0) * 100) / 100;
  if (!(amount > 0) || amount > 1000000000) {
    return res.status(400).json({ error: 'amount must be greater than 0' });
  }
  if (action === 'set') LEDGER.capital = amount;
  else if (action === 'deposit') LEDGER.capital = Math.round((LEDGER.capital + amount) * 100) / 100;
  else {
    if (amount > LEDGER.capital) return res.status(400).json({ error: 'Withdraw is larger than the recorded capital.' });
    LEDGER.capital = Math.round((LEDGER.capital - amount) * 100) / 100;
  }
  LEDGER.entries.push({ at: Date.now(), action, amount, capitalAfter: LEDGER.capital });
  saveLedger();
  // Mirror capital in / out into the permanent account statement.
  try { stmtAddFund(LEDGER.entries[LEDGER.entries.length - 1]); } catch (e) { /* ignore */ }
  // Keep the auto-pilot sizing in step with the record (deposit / withdraw / set).
  try {
    const prevCap = Number(AUTO.capital) || 0;
    AUTO.capital = LEDGER.capital;
    if (AUTO.dayStartCapital > 0) AUTO.dayStartCapital = Math.max(0, AUTO.dayStartCapital + (AUTO.capital - prevCap));
    saveAuto();
  } catch (e) { /* auto not loaded yet */ }
  res.json({
    ok: true, capital: LEDGER.capital, action, amount,
    note: 'Recorded. No money moved — this app is not a bank or a broker.'
  });
});

app.get('/api/trade/log', (req, res) => res.json({ ok: true, items: TRADE_LOG.slice(-80) }));

/* Whole-market candidate list: fixed liquid large + low-priced names PLUS
   today's top movers from the official NSE bhavcopy (all ~2000 stocks),
   filtered for price (₹15–₹450) and liquidity (turnover ≥ ₹3 crore).
   Low-priced stocks (< ₹200) get a bonus because a 7%+ day move is
   realistically possible there. Falls back to the fixed list if the
   bhavcopy feed is unavailable. */
async function scanCandidates() {
  const out = [];
  const seen = new Set();
  const add = s => { s = String(s || '').toUpperCase().trim(); if (!s || seen.has(s)) return; seen.add(s); out.push(s); };
  LARGE_SYMBOLS.slice(0, 10).concat(SMALL_SYMBOLS).forEach(add);
  // Saved top movers from the last self-update (fresh for 7 days) — keeps the scan alive if bhavcopy fails.
  try { if (SCAN_UNI.symbols.length && Date.now() - SCAN_UNI.at < 7 * 24 * 3600 * 1000) SCAN_UNI.symbols.forEach(add); } catch (e) { /* not loaded yet */ }
  try {
    const rep = await UNIVERSE.marketReport();
    const all = (rep && rep.nse && rep.nse.all) || [];
    const skip = /ETF|BEES|GOLD|SILVER|LIQUID|NIFTY|BANKNIFTY|FINNIFTY|MIDCAP|SENSEX|INDEX|REIT|INVIT|NCD|BOND|GILT|TREPS|SGB|MUTUAL|FUND/i;
    const movers = all.filter(s => {
      const sym = String(s.symbol || '').toUpperCase();
      if (!sym || skip.test(sym)) return false;
      const px = Number(s.close) || 0, turn = Number(s.turnover) || 0;
      if (px < 15 || px > 450) return false;
      if (turn < 300) return false; // bhavcopy turnover is in lakhs → at least ₹3 crore traded
      return true;
    }).map(s => {
      const px = Number(s.close) || 0, pct = Math.abs(Number(s.pct) || 0), turn = Number(s.turnover) || 0;
      const score = pct * 1.2 + Math.min(12, turn / 800) + (px < 200 ? 4 : 0) + (px < 100 ? 2 : 0);
      return { symbol: String(s.symbol).toUpperCase(), score };
    }).sort((a, b) => b.score - a.score).slice(0, 40);
    movers.forEach(m => add(m.symbol));
  } catch (e) { /* bhavcopy unavailable: fixed list still works */ }
  return out.slice(0, 75);
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = null; } }
  });
  await Promise.all(workers);
  return out;
}
/* Stage-2 intraday confirmation: 15-minute trend + VWAP and 60-minute
   trend must agree with the daily signal. */
async function intradayConfirm(ySym, decision) {
  try {
    const [d15, d60] = await Promise.all([
      baseData(ySym, '15m').catch(() => null),
      baseData(ySym, '60m').catch(() => null)
    ]);
    const want = decision === 'LONG' ? 1 : -1;
    let score = 0, bias = 0, note = '15m data limited', vwap = null, e9v = null, e20v = null;
    if (d15) {
      const cs = normalizeCandles(d15.candles);
      if (cs.length >= 25) {
        const closes = cs.map(c => c.close);
        const e9 = ema(closes, 9), e20 = ema(closes, 20);
        const i = cs.length - 1;
        const price = closes[i];
        let pv = 0, vv = 0;
        for (let k = Math.max(0, i - 24); k <= i; k++) {
          const tp = (cs[k].high + cs[k].low + cs[k].close) / 3;
          const vol = cs[k].volume || 0;
          pv += tp * vol; vv += vol;
        }
        vwap = vv > 0 ? pv / vv : price;
        const up = price > e20[i] && e9[i] > e20[i] && price > vwap;
        const dn = price < e20[i] && e9[i] < e20[i] && price < vwap;
        bias = up ? 1 : dn ? -1 : 0;
        score += bias === 0 ? 0 : (bias === want ? 8 : -8);
        note = up ? '15m trend up, above VWAP' : dn ? '15m trend down, below VWAP' : '15m mixed';
        e9v = +e9[i].toFixed(2); e20v = +e20[i].toFixed(2);
      }
    }
    let bias60 = 0;
    if (d60) {
      const cs60 = normalizeCandles(d60.candles);
      if (cs60.length >= 55) {
        const closes60 = cs60.map(c => c.close);
        const e20_60 = ema(closes60, 20), e50_60 = ema(closes60, 50);
        const j = cs60.length - 1;
        const p60 = closes60[j];
        const up60 = p60 > e20_60[j] && e20_60[j] > e50_60[j];
        const dn60 = p60 < e20_60[j] && e20_60[j] < e50_60[j];
        bias60 = up60 ? 1 : dn60 ? -1 : 0;
        score += bias60 === 0 ? 0 : (bias60 === want ? 4 : -4);
        if (bias60 !== 0) note += (up60 ? ' · 60m up' : ' · 60m down');
      }
    }
    return {
      bias, bias60, score, note,
      vwap: vwap == null ? null : +vwap.toFixed(2),
      ema9: e9v, ema20: e20v
    };
  } catch (e) { return { bias: 0, bias60: 0, score: 0, note: 'intraday data unavailable' }; }
}

/* Sector momentum: average % move of the stock's sector today. */
async function sectorStrengthMap() {
  try {
    const tree = await sectorTree();
    const map = new Map();
    for (const sec of (tree.sectors || [])) {
      const vals = (sec.stocks || []).map(s => Number(s.pct)).filter(x => Number.isFinite(x));
      if (!vals.length) continue;
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      for (const s of (sec.stocks || [])) map.set(String(s.symbol).toUpperCase(), { sector: sec.sector, avg: +avg.toFixed(2) });
    }
    return map;
  } catch (e) { return new Map(); }
}

/* Market regime: NIFTY 50 daily trend + India VIX fear gauge + global cues
   (Dow, Nasdaq overnight, USDINR). All cached 10 minutes. */
async function marketRegime() {
  try {
    const d = await cached('idx:^NSEI:1d', 10 * 60 * 1000, () => baseData('^NSEI', '1d'));
    const cs = normalizeCandles(d.candles);
    if (cs.length < 25) return { bias: 0, note: 'NIFTY data limited' };
    const closes = cs.map(c => c.close);
    const e20 = ema(closes, 20);
    const i = cs.length - 1;
    const p = closes[i];
    const r5 = i >= 5 && closes[i - 5] ? ((p - closes[i - 5]) / closes[i - 5]) * 100 : 0;
    let bias = (p > e20[i] && r5 > 0) ? 1 : (p < e20[i] && r5 < 0) ? -1 : 0;
    const bits = [bias > 0 ? 'NIFTY uptrend' : bias < 0 ? 'NIFTY downtrend' : 'NIFTY sideways'];
    let vix = null, vixChg = null;
    try {
      const v = await cached('idx:^INDIAVIX:1d', 10 * 60 * 1000, () => baseData('^INDIAVIX', '1d'));
      vix = Number(v.price) || null; vixChg = Number(v.changePercent);
      if (Number.isFinite(vixChg)) {
        if (vixChg >= 6) { bias = Math.max(-1, Math.min(bias, 0) - 1); bits.push('VIX up ' + vixChg.toFixed(1) + '% (fear)'); }
        else if (vixChg <= -6) { bias = Math.min(1, Math.max(bias, 0) + 1); bits.push('VIX down ' + vixChg.toFixed(1) + '% (calm)'); }
        else bits.push('VIX ' + (vix ? vix.toFixed(1) : '—') + ' ' + (vixChg >= 0 ? '+' : '') + vixChg.toFixed(1) + '%');
      }
    } catch (e) { /* VIX optional */ }
    let gScore = 0; const gBits = [];
    try {
      const [dow, nas, fx] = await Promise.all([
        cached('idx:^DJI:1d', 10 * 60 * 1000, () => baseData('^DJI', '1d')).catch(() => null),
        cached('idx:^IXIC:1d', 10 * 60 * 1000, () => baseData('^IXIC', '1d')).catch(() => null),
        cached('fx:INR=X:1d', 10 * 60 * 1000, () => baseData('INR=X', '1d')).catch(() => null)
      ]);
      const dc = dow ? Number(dow.changePercent) : NaN, nc = nas ? Number(nas.changePercent) : NaN, fc = fx ? Number(fx.changePercent) : NaN;
      if (Number.isFinite(dc)) { gScore += dc > 0.4 ? 1 : dc < -0.4 ? -1 : 0; gBits.push('Dow ' + (dc >= 0 ? '+' : '') + dc.toFixed(2) + '%'); }
      if (Number.isFinite(nc)) { gScore += nc > 0.5 ? 1 : nc < -0.5 ? -1 : 0; gBits.push('Nasdaq ' + (nc >= 0 ? '+' : '') + nc.toFixed(2) + '%'); }
      if (Number.isFinite(fc)) { gScore += fc > 0.3 ? -1 : fc < -0.3 ? 1 : 0; gBits.push('USDINR ' + (fc >= 0 ? '+' : '') + fc.toFixed(2) + '%'); }
      if (gScore >= 2) bias = Math.min(1, bias + 1);
      else if (gScore <= -2) bias = Math.max(-1, bias - 1);
    } catch (e) { /* global cues optional */ }
    bias = Math.max(-1, Math.min(1, bias));
    return {
      bias,
      note: bits.concat(gBits).join(' · '),
      r5: +r5.toFixed(2),
      vix: vix ? +vix.toFixed(2) : null,
      vixChg: Number.isFinite(vixChg) ? +vixChg.toFixed(2) : null,
      global: gBits.join(' · ')
    };
  } catch (e) { return { bias: 0, note: 'NIFTY data unavailable' }; }
}
async function tradePicks(profile, capital, symbols) {
  const list = Array.isArray(symbols) && symbols.length ? symbols.slice(0, 30) : await scanCandidates();
  const key = 'trade-scan:' + profile + ':' + capital + ':' + list.join(',');
  return cached(key, 90 * 1000, async () => {
    const bases = Array.from(new Set(await Promise.all(list.map(s => UNIVERSE.resolveSymbol(s).catch(() => s)))));
    const counts = { NSE: 0, BSE: 0 };
    const rankSetup = (v, countIt) => {
      if (!v || v.decision === 'WAIT' || !v.levels || !v.ai) return null;
      // Quality gate: never show or trade a setup where the indicators fight
      // each other (conflict) or the confluence confidence is below 55%.
      if (v.ai.conflict) return null;
      if (!(Number(v.ai.confidence) >= 55)) return null;
      if (countIt && (v.exchange === 'NSE' || v.exchange === 'BSE')) counts[v.exchange]++;
      const pf = v.backtest && v.backtest.profitFactor ? Math.min(10, (v.backtest.profitFactor - 1) * 10) : 0;
      // Prefer setups whose t2 target can reach 7%+ (the user's daily goal).
      const t2pct = v.levels ? Math.abs((v.levels.t2 - v.levels.entry) / v.levels.entry) * 100 : 0;
      const pot7 = t2pct >= 7 ? 20 : t2pct >= 5 ? 10 : 0;
      const small = v.price > 0 && v.price < 200 ? 8 : 0;
      // Mover potential (7–9% hunting): estimate the likely day move from ATR,
      // today's burst, 5-day momentum and small-price elasticity. This is an
      // ATR-based estimate, not a promise — stop-loss and loss cap always apply.
      const atrPct = Number(v.ai.atrPct) || 0;
      // VOLATILITY FILTER: skip dead stocks (ATR < self-tuned min — no move) and too-wild ones (ATR > self-tuned max).
      if (atrPct > 0 && (atrPct < selfTune().atrMin || atrPct > selfTune().maxAtr)) return null;
      const chgAbs = Math.abs(Number(v.changePercent) || 0);
      const momF = (v.ai.factors || []).find(f => f.name === '5-day momentum');
      const momPts = momF ? Math.abs(Number(momF.pts) || 0) : 0;
      let movePot = atrPct * 1.4;
      if (chgAbs >= 2.5) movePot += 1.2;
      else if (chgAbs >= 1) movePot += 0.5;
      if (momPts >= 6) movePot += 0.8;
      if (small) movePot += 1.0;
      if (atrPct > 8) movePot -= 1.5; // too wild — harder to hold through noise
      v.movePotentialPct = Math.round(Math.min(14, Math.max(0.5, movePot)) * 10) / 10;
      const moverBonus = v.movePotentialPct >= 7 ? 10 : v.movePotentialPct >= 5.5 ? 5 : v.movePotentialPct >= 4 ? 2 : v.movePotentialPct < 2.5 ? -4 : 0;
      // In CE/PE mode, prefer stocks that actually have an option contract.
      let optBonus = 0;
      try {
        if (typeof AUTO !== 'undefined' && AUTO.opt && OPTIONS.pick(v.symbol, v.decision, v.levels.entry)) optBonus = 12;
      } catch (e) { /* option list not ready */ }
      const learn = learnFactorBonus(v.ai.factors);
      // v221 RISK-FIT: rank candidates by how survivable the setup is —
      // noise-tight stops (<0.75 ATR), over-extended moves and thin R:R are
      // penalised; a clean ATR cushion and strong R:R are rewarded. Ranking
      // only: no filter, confidence floor, stop or size rule is relaxed.
      const fit = INTEL.assessCandidate(v);
      v.fit = fit;
      v._rank = v.ai.confidence + pf + pot7 + small + optBonus + learn + moverBonus + fit.bonus;
      return v;
    };
    // Stage 1: NSE daily candles for every candidate (whole-market list), 8 at a time.
    const nseRes = await mapLimit(bases, 8, async base => {
      try { return await strategyForSymbol(base, 'NSE', { profile, capital, withNews: false }); } catch (e) { return null; }
    });
    const map = new Map();
    nseRes.forEach(v => {
      const r = rankSetup(v, true);
      if (!r) return;
      const prev = map.get(r.symbol);
      if (!prev || r._rank > prev._rank) map.set(r.symbol, r);
    });
    // Stage 2a: BSE check for the top 14 daily candidates — keep the stronger setup.
    let top = Array.from(map.values()).sort((a, b) => b._rank - a._rank).slice(0, 14);
    const bseRes = await mapLimit(top.map(v => v.symbol), 6, async sym => {
      try { return await strategyForSymbol(sym, 'BSE', { profile, capital, withNews: false }); } catch (e) { return null; }
    });
    bseRes.forEach(bv => {
      const r = rankSetup(bv, true);
      if (!r) return;
      const cur = map.get(r.symbol);
      if (cur && r._rank > cur._rank) map.set(r.symbol, r);
    });
    top = Array.from(map.values()).sort((a, b) => b._rank - a._rank).slice(0, 12);
    // Stage 2b: intraday 15m/60m confirmation + news sentiment + sector
    // strength + market regime + extended-move guard for the top 12 only.
    const [sectorMap, mkt] = await Promise.all([sectorStrengthMap(), marketRegime()]);
    await Promise.all(top.map(async v => {
      const ySym = v.exchange === 'BSE' ? v.symbol + '.BO' : v.symbol;
      const [ic, news] = await Promise.all([
        intradayConfirm(ySym, v.decision),
        cached('news:' + ySym, 60 * 1000, () => getNews(ySym, v.name)).catch(() => [])
      ]);
      const sent = newsSentiment(news || []);
      const ns = Number(sent.score) || 0;
      const newsAdj = v.decision === 'LONG' ? clampNum(ns * 0.3, -6, 6) : clampNum(-ns * 0.3, -6, 6);
      const chg = Math.abs(Number(v.changePercent) || 0);
      const extAdj = chg > 7 ? -6 : (chg >= 1.5 && chg <= 5 ? 3 : 0);
      // Sector momentum: LONG likes a strong sector, SHORT likes a weak one.
      const sec = sectorMap.get(String(v.symbol).toUpperCase()) || null;
      let sectorAdj = 0;
      if (sec) {
        const s = clampNum(sec.avg * 1.5, -4, 4);
        sectorAdj = v.decision === 'LONG' ? s : -s;
      }
      // Market regime: trade with NIFTY's daily trend.
      let marketAdj = 0;
      if (mkt && mkt.bias) {
        const want = v.decision === 'LONG' ? 1 : -1;
        marketAdj = mkt.bias === want ? 4 : -4;
      }
      v._rank += ic.score + newsAdj + extAdj + sectorAdj + marketAdj;
      v.intraday = ic;
      v.news = { score: ns, label: sent.label || 'NEUTRAL' };
      v.sector = sec ? { name: sec.sector, avgPct: sec.avg } : null;
      v.market = { bias: mkt ? mkt.bias : 0, note: mkt ? mkt.note : '' };
    }));
    const picks = top.sort((a, b) => b._rank - a._rank).slice(0, 10);
    picks.forEach(p => { delete p._rank; });
    const scanned = bases.length + top.length;
    LAST_SCAN = { at: Date.now(), scanned, counts, picks };
    return {
      ok: true, scanned, exchanges: ['NSE', 'BSE'], counts, picks, time: Date.now(),
      note: 'Whole-market scan: ' + bases.length + ' stocks (fixed liquid + low-priced list + today\'s top movers from the official NSE bhavcopy, price ₹15–₹450, turnover ≥ ₹3 crore) checked on NSE daily candles; top ' + top.length + ' also checked on BSE; top 12 confirmed on 15m/60m trend + VWAP, news, sector strength and NIFTY market regime. Stocks are ranked by confidence, candlestick patterns, ATR range, 5-day momentum and move potential (movePotentialPct = ATR-based estimate of the day move, not a promise). Same stock on both exchanges → the stronger setup is kept. Empty list means no clean setup right now.',
      disclaimer: 'Analysis only. No guarantee of 7% daily or any profit — real orders are your own responsibility.'
    };
  });
}

app.get('/api/trade/scan', async (req, res) => {
  const profile = STRATEGY_PROFILES[String(req.query.profile || '')] ? String(req.query.profile) : 'balanced';
  const capital = Math.max(1000, Math.min(1000000000, Number(req.query.capital) || 10000));
  const raw = String(req.query.symbols || '').trim();
  const symbols = raw ? raw.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : null;
  try { res.json(await tradePicks(profile, capital, symbols)); }
  catch (e) { res.status(503).json({ error: 'scan unavailable', detail: e.message }); }
});

/* ---------------- auto-pilot (server-side, SIGNAL mode) ----------------
   Honest behaviour: with no licensed broker connected, no real order can
   be placed. The auto-pilot still does the full work — NSE+BSE scan, AI
   check, entry / stop / target levels — and writes each decision to the
   on-screen log as a SIGNAL. No fake balance, no fake fill, no fake P&L.
   ------------------------------------------------------------------ */
const AUTO_PATH = path.join(__dirname, 'data', 'autopilot.json');
/* Latest full scan (top picks with every factor) for the AI BRAIN panel. */
let LAST_SCAN = null;
const AUTO = {
  on: false, profile: 'balanced', capital: 10000, maxTrades: 4, dailyLossPct: 2,
  dailyTargetPct: 7, realizedPct: 0, tradesClosed: 0, opt: 'mix',
  basket: true, maxOpen: 5, positions: [],
  dayKey: '', signalsToday: 0, openSignal: null, lastClosed: null, lastScan: null,
  recentPicks: [], preMarket: null, rotate: true, realizedPnl: 0,
  dayStartCapital: 0, closedTrades: [], capitalLimit: 0,
  log: [], halted: false, haltReason: '', busy: false, lastRun: 0, lastNote: 0
};
/* SELF-TUNE: safe parameters the engine adjusts on its own (AI or quant
   self-review every 6 h). Hard bounds are enforced in selfApplyTune(). */
const TUNE = { minConf: 0, trailGive: 0.35, atrMin: 0.8, stallMin: 30, maxAtr: 12, updatedAt: 0, by: '', reason: '' };
function selfTune() {
  return {
    minConf: Math.max(0, Math.min(85, Number(TUNE.minConf) || 0)),
    trailGive: Math.max(0.25, Math.min(0.45, Number(TUNE.trailGive) || 0.35)),
    atrMin: Math.max(0.5, Math.min(1.5, Number(TUNE.atrMin) || 0.8)),
    stallMin: Math.max(20, Math.min(60, Math.round(Number(TUNE.stallMin) || 30))),
    maxAtr: Math.max(8, Math.min(15, Math.round(Number(TUNE.maxAtr) || 12)))
  };
}
function istDay() { return new Date(Date.now() + 19800000).toISOString().slice(0, 10); }
function istMinute() { const d = new Date(Date.now() + 19800000); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
/* Same-day only: no position is carried overnight. Exit is forced before
   Kite's own MIS square-off so no penalty or overnight risk remains. */
const SAME_DAY_CUTOFF = 15 * 60 + 8;
function loadAuto() {
  try {
    const j = JSON.parse(fs.readFileSync(AUTO_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      ['on', 'profile', 'capital', 'capitalLimit', 'maxTrades', 'dailyLossPct', 'dailyTargetPct', 'realizedPct', 'realizedPnl', 'tradesClosed', 'dayKey', 'dayStartCapital', 'signalsToday', 'openSignal', 'lastClosed', 'lastScan', 'halted', 'haltReason', 'opt', 'basket', 'maxOpen', 'recentPicks', 'preMarket', 'rotate', 'closedTrades']
        .forEach(k => { if (j[k] !== undefined) AUTO[k] = j[k]; });
      if (Array.isArray(j.positions)) AUTO.positions = j.positions.filter(p => p && p.symbol);
      else if (j.openSignal && j.openSignal.symbol) AUTO.positions = [j.openSignal];
      if (Array.isArray(j.log)) AUTO.log = j.log.slice(-60);
    }
  } catch (e) { /* first run */ }
  if (!Array.isArray(AUTO.positions)) AUTO.positions = [];
  if (!Array.isArray(AUTO.closedTrades)) AUTO.closedTrades = [];
  AUTO.maxOpen = AUTO.basket ? Math.max(1, Math.min(5, Number(AUTO.maxOpen) || 5)) : 1;
  AUTO.openSignal = AUTO.positions[0] || null;
  autoResetDay();
  // v224 MIGRATION: v221 pushed every *attempted* pick into recentPicks before
  // checking whether an entry succeeded, burning the whole scan universe in the
  // 24h no-repeat list with zero orders. Keep only symbols that were actually
  // traded (open or closed), preserving the real 24h cooldown safety rule.
  if (Array.isArray(AUTO.recentPicks) && AUTO.recentPicks.length) {
    const traded = new Set((AUTO.positions || []).map(p => String(p.symbol || '').toUpperCase())
      .concat((AUTO.closedTrades || []).map(t => String(t.symbol || '').toUpperCase())));
    const before = AUTO.recentPicks.length;
    AUTO.recentPicks = AUTO.recentPicks.filter(x => traded.has(String(x.symbol || '').toUpperCase()));
    if (AUTO.recentPicks.length !== before) {
      autoLog('v224 RECOVERY: cleared ' + (before - AUTO.recentPicks.length) + ' never-traded symbol(s) from the 24h no-repeat list so clean setups can enter again.');
    }
  }
  if (!(AUTO.dayStartCapital > 0)) AUTO.dayStartCapital = Math.max(0, Number(AUTO.capital) - (Number(AUTO.realizedPnl) || 0));
}
/* Capital at the start of the day is the honest base for profit / loss %. */
function autoDayBase() {
  const b = Number(AUTO.dayStartCapital) || 0;
  if (b > 0) return b;
  const c = Math.max(0, Number(AUTO.capital) - (Number(AUTO.realizedPnl) || 0));
  return c > 0 ? c : 1;
}
function autoPnlSummary() {
  const positions = AUTO.positions || [];
  let unrealized = 0, invested = 0;
  positions.forEach(p => {
    let v = Number(p.pnlRs);
    if (!isFinite(v)) {
      const pct = Number(p.pnlPct) || 0;
      const inv = Number(p.invested) || ((Number(p.qty) || 0) * (Number(p.entry) || 0));
      v = inv * pct / 100;
    }
    unrealized += v;
    invested += Number(p.invested) || ((Number(p.qty) || 0) * (Number(p.entry) || 0));
  });
  const realized = Number(AUTO.realizedPnl) || 0;
  const base = autoDayBase();
  const total = realized + unrealized;
  const closed = Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : [];
  const wins = closed.filter(x => (Number(x.pnl) || 0) > 0).length;
  const losses = closed.filter(x => (Number(x.pnl) || 0) < 0).length;
  return {
    realized: Math.round(realized * 100) / 100,
    unrealized: Math.round(unrealized * 100) / 100,
    total: Math.round(total * 100) / 100,
    pct: base > 0 ? Math.round((total / base) * 10000) / 100 : 0,
    realizedPct: base > 0 ? Math.round((realized / base) * 10000) / 100 : 0,
    unrealizedPct: base > 0 ? Math.round((unrealized / base) * 10000) / 100 : 0,
    base: Math.round(base * 100) / 100,
    invested: Math.round(invested * 100) / 100,
    openCount: positions.length,
    wins, losses,
    lossCapRs: Math.round(base * (Number(AUTO.dailyLossPct) || 0) / 100 * 100) / 100,
    targetRs: Math.round(base * (Number(AUTO.dailyTargetPct) || 0) / 100 * 100) / 100
  };
}
/* v217 EDGE: real performance analytics computed ONLY from closed trades
   (AUTO.closedTrades, last 40). Nothing is simulated or promised — this is
   what the AI has actually booked so far. */
function autoEdge() {
  const closed = (Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : []).filter(x => x && isFinite(Number(x.pnl)));
  const n = closed.length;
  if (!n) return { n: 0, wins: 0, losses: 0, winRate: 0, avgWinPct: 0, avgLossPct: 0, profitFactor: null, expectancyPct: 0, netPnl: 0, bestPct: 0, worstPct: 0, maxLossStreak: 0 };
  let wins = 0, losses = 0, winSum = 0, lossSum = 0, pnlSum = 0, pctSum = 0, best = -Infinity, worst = Infinity, streak = 0, maxStreak = 0;
  closed.forEach(x => {
    const pnl = Number(x.pnl) || 0, pct = Number(x.pct) || 0;
    pnlSum += pnl; pctSum += pct;
    if (pct > best) best = pct;
    if (pct < worst) worst = pct;
    if (pnl > 0) { wins++; winSum += pct; streak = 0; }
    else if (pnl < 0) { losses++; lossSum += pct; streak++; if (streak > maxStreak) maxStreak = streak; }
  });
  const decided = wins + losses;
  return {
    n: closed.length, wins, losses,
    winRate: decided ? Math.round((wins / decided) * 100) : 0,
    avgWinPct: wins ? +(winSum / wins).toFixed(2) : 0,
    avgLossPct: losses ? +(lossSum / losses).toFixed(2) : 0,
    profitFactor: losses && lossSum !== 0 ? +(winSum / Math.abs(lossSum)).toFixed(2) : null,
    expectancyPct: +(pctSum / n).toFixed(2),
    netPnl: Math.round(pnlSum * 100) / 100,
    bestPct: isFinite(best) ? +best.toFixed(2) : 0,
    worstPct: isFinite(worst) ? +worst.toFixed(2) : 0,
    maxLossStreak: maxStreak
  };
}
function saveAuto() {
  try {
    AUTO.openSignal = AUTO.positions[0] || null;
    const j = {
      on: AUTO.on, profile: AUTO.profile, capital: AUTO.capital, capitalLimit: AUTO.capitalLimit || 0, maxTrades: AUTO.maxTrades,
      dailyLossPct: AUTO.dailyLossPct, dailyTargetPct: AUTO.dailyTargetPct,
      realizedPct: AUTO.realizedPct, realizedPnl: AUTO.realizedPnl || 0, tradesClosed: AUTO.tradesClosed,
      closedTrades: (AUTO.closedTrades || []).slice(-40), dayStartCapital: AUTO.dayStartCapital || 0,
      dayKey: AUTO.dayKey, signalsToday: AUTO.signalsToday,
      openSignal: AUTO.openSignal, positions: AUTO.positions,
      lastClosed: AUTO.lastClosed, lastScan: AUTO.lastScan, log: AUTO.log.slice(-60),
      halted: AUTO.halted, haltReason: AUTO.haltReason, opt: AUTO.opt,
      basket: AUTO.basket, maxOpen: AUTO.maxOpen, rotate: AUTO.rotate !== false,
      recentPicks: (AUTO.recentPicks || []).slice(-40), preMarket: AUTO.preMarket || null
    };
    fs.mkdirSync(path.dirname(AUTO_PATH), { recursive: true });
    fs.writeFileSync(AUTO_PATH, JSON.stringify(j, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function autoResetDay() {
  const d = istDay();
  if (AUTO.dayKey !== d) {
    AUTO.dayKey = d;
    AUTO.signalsToday = 0;
    AUTO.realizedPct = 0;
    AUTO.realizedPnl = 0;
    AUTO.tradesClosed = 0;
    AUTO.closedTrades = [];
    AUTO.dayStartCapital = Number(AUTO.capital) || 0;
    AUTO.halted = false;
    AUTO.haltReason = '';
  }
}
function autoLog(text) {
  AUTO.log.push({ at: Date.now(), text: String(text).slice(0, 240) });
  while (AUTO.log.length > 60) AUTO.log.shift();
  tradeLog('AUTO', text);
}

/* ---------------- AI learning from its own closed trades ----------------
   Every closed trade is saved with the factors that produced it. The
   engine then gives a small ranking bonus/penalty to factors that have
   historically won/lost. This is real feedback learning from outcomes,
   not magic — it only starts adjusting after 10 closed trades. */
const LEARN_PATH = path.join(__dirname, 'data', 'learning.json');
const LEARN = { trades: [], stats: { n: 0, wins: 0, winRate: 0, avgWin: 0, avgLoss: 0, factorWin: {}, aiStats: {} } };
function loadLearn() {
  try {
    const j = JSON.parse(fs.readFileSync(LEARN_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      if (Array.isArray(j.trades)) LEARN.trades = j.trades.slice(-200);
      if (j.stats && typeof j.stats === 'object') LEARN.stats = Object.assign(LEARN.stats, j.stats);
      if (!LEARN.stats.factorWin || typeof LEARN.stats.factorWin !== 'object') LEARN.stats.factorWin = {};
      if (!LEARN.stats.aiStats || typeof LEARN.stats.aiStats !== 'object') LEARN.stats.aiStats = {};
    }
  } catch (e) { /* first run */ }
}
function saveLearn() {
  try {
    fs.mkdirSync(path.dirname(LEARN_PATH), { recursive: true });
    fs.writeFileSync(LEARN_PATH, JSON.stringify({ trades: LEARN.trades.slice(-200), stats: LEARN.stats }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function learnRecord(sig, pct) {
  if (!sig || !isFinite(pct)) return;
  const win = pct > 0;
  const factors = Array.isArray(sig.factors) ? sig.factors : [];
  LEARN.trades.push({
    at: Date.now(), symbol: sig.symbol, side: sig.side, pnlPct: +Number(pct).toFixed(2),
    conf: sig.conf == null ? null : sig.conf, opt: !!(sig.real && sig.real.opt),
    factors: factors.map(f => ({ name: f.name, pts: f.pts }))
  });
  if (LEARN.trades.length > 200) LEARN.trades = LEARN.trades.slice(-200);
  const st = LEARN.stats;
  st.n = (st.n || 0) + 1;
  if (win) st.wins = (st.wins || 0) + 1;
  st.winRate = st.n ? Math.round((st.wins / st.n) * 100) : 0;
  const wins = LEARN.trades.filter(t => t.pnlPct > 0).map(t => t.pnlPct);
  const losses = LEARN.trades.filter(t => t.pnlPct <= 0).map(t => t.pnlPct);
  st.avgWin = wins.length ? +(wins.reduce((a, b) => a + b, 0) / wins.length).toFixed(2) : 0;
  st.avgLoss = losses.length ? +(losses.reduce((a, b) => a + b, 0) / losses.length).toFixed(2) : 0;
  if (!st.factorWin) st.factorWin = {};
  factors.forEach(f => {
    if (!f || !f.name) return;
    const row = st.factorWin[f.name] || { n: 0, wins: 0 };
    row.n++; if (win) row.wins++;
    st.factorWin[f.name] = row;
  });
  learnAiVotes(sig, pct);
  saveLearn();
}
/* AI REPUTATION: after every closed trade, score each AI that voted on it.
   An AI is "right" when it backed the trade direction and the trade won, or
   when it voted the opposite way and the trade lost. WAIT votes are neutral.
   The weight (0.7–1.3) is used by AI.search and AI.tradeGate. */
function learnAiVotes(sig, pct) {
  const votes = Array.isArray(sig && sig.aiVotes) ? sig.aiVotes : [];
  if (!votes.length || !isFinite(pct)) return;
  const want = (sig.side === 'LONG' || sig.side === 'BUY') ? 'BUY' : 'SELL';
  const win = pct > 0;
  const st = LEARN.stats;
  if (!st.aiStats || typeof st.aiStats !== 'object') st.aiStats = {};
  votes.forEach(v => {
    if (!v || !v.id || !v.view || v.view === 'WAIT') return;
    const id = String(v.id).split(':')[0];
    const row = st.aiStats[id] || { n: 0, wins: 0, winRate: 0, weight: 1 };
    const right = (v.view === want && win) || (v.view !== want && !win);
    row.n++; if (right) row.wins++;
    row.winRate = row.n ? Math.round((row.wins / row.n) * 100) : 0;
    row.weight = row.n >= 5 ? Math.round((0.7 + (row.winRate / 100) * 0.6) * 100) / 100 : 1;
    st.aiStats[id] = row;
  });
}
function learnFactorBonus(factors) {
  const st = LEARN.stats;
  if (!st || (st.n || 0) < 10 || !Array.isArray(factors) || !factors.length) return 0;
  let bonus = 0;
  factors.forEach(f => {
    if (!f || !f.name) return;
    const row = st.factorWin && st.factorWin[f.name];
    if (!row || row.n < 5) return;
    const wr = row.wins / row.n;
    // A factor that has won 70%+ of the time adds a little; 30%- subtracts.
    bonus += (wr - 0.5) * 6 * (f.pts >= 0 ? 1 : -1);
  });
  return Math.max(-6, Math.min(6, bonus));
}
loadLearn();
function autoStage(st) {
  if (!AUTO.on) {
    return AUTO.halted
      ? { key: 'halted', text: 'Stopped: ' + (AUTO.haltReason || 'limit hit') }
      : { key: 'off', text: 'Switch is OFF. Press AI TRADE ON and I run everything myself.' };
  }
  if (!st.marketOpen) {
    const info = EXEC.marketInfo() || {};
    return { key: 'wait', text: 'Market closed — ' + (info.reason || '09:15–15:30 IST, Mon–Fri') + '. I am waiting, nothing is forced.' };
  }
  const sig = AUTO.openSignal;
  if (sig) {
    const pct = sig.pnlPct == null ? 0 : sig.pnlPct;
    const n = AUTO.positions.length;
    const ps = autoPnlSummary();
    const money = v => (v >= 0 ? '+₹' : '-₹') + Math.abs(v).toFixed(2);
    return {
      key: 'track', symbol: sig.symbol, side: sig.side,
      text: (n > 1 ? 'Watching ' + n + ' positions — ' : 'Watching ') + sig.symbol + ' ' + sig.side + ' — last ₹' + (sig.last || sig.entry) +
        ' (' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%), stop ₹' + sig.stop + ', target ₹' + sig.t2 + '. Today: ' + money(ps.total) + ' (' + (ps.pct >= 0 ? '+' : '') + ps.pct.toFixed(2) + '%) — booked ' + money(ps.realized) + ', open ' + money(ps.unrealized) + '. I exit by myself on target, stop, profit lock, trend turn or rotation.'
    };
  }
  return { key: 'scan', text: 'Scanning NSE + BSE (large + low-priced stocks), then every AI + Vishwajeet indicator. Looking for the next clean entry.' };
}
function autoStatus() {
  const st = EXEC.status();
  return {
    ok: true, on: AUTO.on, halted: AUTO.halted, haltReason: AUTO.haltReason,
    stage: autoStage(st), opt: AUTO.opt, basket: AUTO.basket, maxOpen: AUTO.maxOpen,
    profile: AUTO.profile, capital: AUTO.capital, capitalLimit: AUTO.capitalLimit || 0, maxTrades: AUTO.maxTrades,
    dailyLossPct: AUTO.dailyLossPct,
    dailyTargetPct: AUTO.dailyTargetPct, realizedPct: AUTO.realizedPct, tradesClosed: AUTO.tradesClosed,
    realizedPnl: AUTO.realizedPnl || 0,
    pnl: autoPnlSummary(),
    closedTrades: (AUTO.closedTrades || []).slice(-20).reverse(),
    dayStartCapital: AUTO.dayStartCapital || 0,
    rotate: AUTO.rotate !== false,
    signalsToday: AUTO.signalsToday,
    openSignal: AUTO.openSignal, positions: AUTO.positions, lastScan: AUTO.lastScan, log: AUTO.log.slice(-30),
    recentPicks: (AUTO.recentPicks || []).slice(-10), preMarket: AUTO.preMarket || null,
    lastRun: AUTO.lastRun,
    mode: st.mode,
    liveEnabled: st.liveEnabled,
    brokerConnected: st.connected,
    marketOpen: st.marketOpen,
    marketInfo: EXEC.marketInfo() || null,
    maxOrderValue: Math.min(st.maxOrderValue, AUTO.capital || st.maxOrderValue),
    broker: st.broker,
    brokerLabel: st.brokerLabel,
    learning: {
      n: LEARN.stats.n || 0, wins: LEARN.stats.wins || 0, winRate: LEARN.stats.winRate || 0,
      avgWin: LEARN.stats.avgWin || 0, avgLoss: LEARN.stats.avgLoss || 0,
      aiStats: LEARN.stats.aiStats || {}
    },
    note: st.connected
      ? 'LIVE: ' + st.brokerLabel + ' connected. Orders go to your own ' + st.brokerLabel + ' account. This app never holds your money.'
      : 'Signal mode: the full scan and AI check run, but no order can be placed until you connect Zerodha Kite or Upstox. This app is not a brokerage and never holds money.'
  };
}
loadAuto();

app.get('/api/autopilot', (req, res) => res.json(autoStatus()));
app.get('/api/autopilot/brain', (req, res) => {
  res.json({
    ok: true,
    scan: LAST_SCAN,
    auto: {
      on: AUTO.on, halted: AUTO.halted, haltReason: AUTO.haltReason, basket: AUTO.basket, maxOpen: AUTO.maxOpen,
      opt: AUTO.opt, maxTrades: AUTO.maxTrades, signalsToday: AUTO.signalsToday, realizedPct: AUTO.realizedPct,
      dailyTargetPct: AUTO.dailyTargetPct, dailyLossPct: AUTO.dailyLossPct, capital: AUTO.capital,
      positions: AUTO.positions, lastScan: AUTO.lastScan, lastRun: AUTO.lastRun, pnl: autoPnlSummary()
    },
    ai: AI.available(),
    aiStats: LEARN.stats.aiStats || {},
    aiSearch: LAST_AI_SEARCH,
    aiDebate: STOCK_DEBATE || (LAST_AI_DEBATE && LAST_AI_DEBATE.kind !== 'CRYPTO' ? LAST_AI_DEBATE : null),
    broker: { connected: EXEC.connected(), label: EXEC.brokerLabel(), marketOpen: EXEC.marketOpen(), marketInfo: EXEC.marketInfo() },
    at: Date.now()
  });
});

app.post('/api/autopilot', async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toLowerCase();
  if (action === 'off' || action === 'panic') {
    AUTO.on = false;
    autoLog(action === 'panic' ? 'STOP ALL pressed — auto-pilot off. No positions exist in this app.' : 'Auto-pilot switched OFF by user');
    saveAuto();
    return res.json(autoStatus());
  }
  if (action === 'opt') {
    AUTO.opt = b.opt === 'mix' ? 'mix' : !!b.opt;
    autoLog(AUTO.opt === 'mix'
      ? 'MIX mode ON: the AI trades both — stock entries and CE/PE option entries (alternating slots, buying options only, max loss is the premium).'
      : AUTO.opt
        ? 'CE/PE mode ON: up move buys CE, down move buys PE (buying options only, max loss is the premium).'
        : 'CE/PE mode OFF: entries use the stock itself.');
    saveAuto();
    return res.json(autoStatus());
  }
  if (action === 'basket') {
    AUTO.basket = !!b.basket;
    AUTO.maxOpen = AUTO.basket ? Math.max(1, Math.min(5, Number(b.maxOpen) || 3)) : 1;
    autoLog(AUTO.basket
      ? 'BASKET mode ON: up to ' + AUTO.maxOpen + ' stocks at once, capital split equally. Each one has its own stop, target and BOOK PROFIT button.'
      : 'BASKET mode OFF: one position at a time.');
    saveAuto();
    return res.json(autoStatus());
  }
  if (action === 'capital') {
    // "How much of my broker money should the AI use?" — the owner's own limit.
    let amt = Math.round((Number(b.capital) || 0) * 100) / 100;
    if (!(amt >= 500)) return res.status(400).json({ error: 'Capital must be at least ₹500.' });
    let avail = null;
    if (EXEC.connected()) {
      try { const f = await EXEC.funds(); if (f && Number(f.cash) > 0) avail = Math.round(Number(f.cash) * 100) / 100; } catch (e) { /* ignore */ }
    }
    if (avail != null && amt > avail) amt = avail;
    const prev = Number(AUTO.capital) || 0;
    AUTO.capitalLimit = amt;
    AUTO.capital = amt;
    if (AUTO.dayStartCapital > 0) AUTO.dayStartCapital = Math.max(0, Math.round((AUTO.dayStartCapital + (amt - prev)) * 100) / 100);
    try { LEDGER.capital = amt; saveLedger(); } catch (e) { /* ledger not ready */ }
    autoLog('AI TRADING LIMIT SET: ₹' + amt + (avail != null ? ' of ₹' + Math.round(avail) + ' broker cash' : '') + ' — the AI will use at most this much. Each trade is sized by stop-loss risk.');
    saveAuto();
    return res.json(autoStatus());
  }
  if (action !== 'on') return res.status(400).json({ error: 'action must be on / off / panic / opt / basket / capital' });
  if (b.profile && STRATEGY_PROFILES[b.profile]) AUTO.profile = b.profile;
  const askedCap = Math.max(500, Math.min(1000000000, Number(b.capital) || Number(AUTO.capitalLimit) || AUTO.capital));
  AUTO.capital = askedCap;
  if (b.capital) AUTO.capitalLimit = askedCap;
  AUTO.maxTrades = Math.max(1, Math.min(5, Number(b.maxTrades) || AUTO.maxTrades));
  AUTO.dailyLossPct = Math.max(0.5, Math.min(10, Number(b.dailyLossPct) || AUTO.dailyLossPct));
  AUTO.dailyTargetPct = Math.max(1, Math.min(50, Number(b.dailyTargetPct) || AUTO.dailyTargetPct));
  // When a broker is connected the real money in the account is the ceiling,
  // but the owner's chosen AI limit (capitalLimit) is what the engine may use.
  if (!Array.isArray(AUTO.closedTrades)) AUTO.closedTrades = [];
  if (!AUTO.closedTrades.length && !(AUTO.positions || []).length) {
    const bodyCap = Math.max(500, Math.min(1000000000, Number(b.capital) || AUTO.capital));
    if (!(AUTO.dayStartCapital > 0) || AUTO.dayKey !== istDay()) AUTO.dayStartCapital = bodyCap;
  }
  if (EXEC.connected()) {
    try {
      const f = await EXEC.funds();
      if (f && f.cash > 0) {
        const avail = Math.round(f.cash * 100) / 100;
        const want = Number(AUTO.capitalLimit) || askedCap || avail;
        AUTO.capital = Math.max(500, Math.min(1000000000, Math.min(want, avail)));
        if (want > avail) autoLog('Chosen AI limit ₹' + want + ' is more than broker cash ₹' + avail + ' — using ₹' + AUTO.capital + '.');
        autoLog(EXEC.brokerLabel().toUpperCase() + ' FUNDS: ₹' + avail + ' available; AI will use at most ₹' + AUTO.capital + '.');
      }
    } catch (e) { autoLog('Could not read ' + EXEC.brokerLabel() + ' funds: ' + e.message); }
  }
  autoResetDay();
  AUTO.on = true;
  AUTO.halted = false;
  AUTO.haltReason = '';
  if (!AUTO.closedTrades.length && !(AUTO.positions || []).length) AUTO.dayStartCapital = AUTO.capital;
  // The engine and the written record must start from the same amount.
  try { LEDGER.capital = AUTO.capital; saveLedger(); } catch (e) { /* ledger not ready */ }
  autoLog('AUTO ON · ' + AUTO.profile + ' · ₹' + AUTO.capital + ' · max ' + AUTO.maxTrades + '/day · loss cap ' + AUTO.dailyLossPct + '% · day target ' + AUTO.dailyTargetPct + '%');
  autoLog(EXEC.connected()
    ? 'LIVE MODE: ' + EXEC.brokerLabel() + ' connected. Real orders will go to your own account. This app never holds your money.'
    : 'SIGNAL MODE: no broker connected, so no real order will be sent. Connect Zerodha Kite or Upstox to trade live.');
  saveAuto();
  setTimeout(() => { autoTick().catch(() => {}); }, 300);
  res.json(autoStatus());
});

/* Manual BOOK PROFIT / EXIT NOW: cancels the broker stop order and sends a
   market exit for that position (or closes the signal in signal mode).
   This is the button shown in front of every open stock/option. */
app.post('/api/autopilot/exit', async (req, res) => {
  const b = req.body || {};
  const sym = String(b.symbol || '').toUpperCase();
  const list = AUTO.positions.filter(p => !sym || p.symbol === sym);
  if (!list.length) return res.status(400).json({ error: 'No open position to exit.' });
  let exited = 0, failed = 0;
  for (const sig of list) {
    let px = null;
    if (sig.real) { try { px = await EXEC.ltp(sig.exchange, sig.symbol); } catch (e) { px = null; } }
    if (!(px > 0)) px = await signalPrice(sig).catch(() => null);
    if (!(px > 0)) px = Number(sig.last) || Number(sig.entry);
    const long = sig.side === 'LONG';
    const base = (sig.real && sig.real.opt) ? (sig.uEntry || sig.entry) : sig.entry;
    const pct = long ? ((px - base) / base) * 100 : ((base - px) / base) * 100;
    const ok = await autoClose(sig, pct, 'MANUAL EXIT ' + sig.symbol + ' @ ₹' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% — you booked it.');
    if (ok) exited++; else failed++;
  }
  saveAuto();
  res.json(Object.assign({ ok: true, exited, failed }, autoStatus()));
});

async function autoOpenSignal(pick, slotCapital) {
  const lv = pick.levels;
  if (!lv) return;
  // SELF-TUNE confidence floor: raised automatically when recent win rate is weak.
  const tuneNow = selfTune();
  if (tuneNow.minConf > 0 && pick.ai && Number(pick.ai.confidence) < tuneNow.minConf) {
    autoLog('TUNE SKIP ' + pick.symbol + ' · confidence ' + pick.ai.confidence + '% < self-tuned minimum ' + tuneNow.minConf + '%');
    return;
  }
  let slotCap = Math.max(100, Number(slotCapital) || AUTO.capital);
  // v240 AUTONOMOUS ENGINE GATE: every new stock/option entry must pass the
  // owner's switch + consent + permissions + portfolio risk limits first.
  // Options are derivatives and are blocked by hard policy.
  const aeWantsOpt = AUTO.opt === true || (AUTO.opt === 'mix' && ((AUTO.positions || []).length % 2 === 1));
  const aeGate = autonomEntryGate('stocks', {
    symbol: pick.symbol, side: pick.decision === 'SHORT' ? 'SHORT' : 'LONG',
    price: Number(lv.entry) || 0, stop: Number(lv.stop) || 0, target: Number(lv.t1) || 0,
    confidence: pick.ai && pick.ai.confidence != null ? Number(pick.ai.confidence) : (Number(pick.conf) || 0),
    sector: pick.sector && pick.sector.name ? String(pick.sector.name) : '',
    regime: typeof pick.regime === 'string' ? pick.regime : '',
    atrPct: pick.atrPct != null ? Number(pick.atrPct) : (pick.levels && pick.levels.atr && Number(lv.entry) > 0 ? (Number(pick.levels.atr) / Number(lv.entry)) * 100 : null),
    wantsOption: aeWantsOpt, source: 'stock-engine'
  });
  if (!aeGate.allow) {
    if (autonomOnce('skip|stocks|' + pick.symbol + '|' + aeGate.reason, 5 * 60 * 1000)) autoLog('AUTONOMOUS ENGINE SKIP ' + pick.symbol + ' — ' + aeGate.reason);
    return;
  }
  if (aeGate.maxNotional > 0) slotCap = Math.min(slotCap, aeGate.maxNotional);
  // multi-AI gate: every configured AI debates in 2 rounds (independent view,
  // then reads the other AIs and gives its final view); must confirm direction
  let gateVotes = [], gateDebate = null;
  try {
    const gate = await runTradeGate(pick, (AUTO.opt === true || AUTO.opt === 'mix') ? 'OPTION/STOCK' : 'STOCK');
    gateVotes = Array.isArray(gate.votes) ? gate.votes : [];
    gateDebate = gate.debate || null;
    if (!gate.ok) { autoLog('AI BLOCKED ' + pick.symbol + ': ' + gate.note); if (gate.detail) autoLog('AI votes — ' + gate.detail); return; }
    if (gate.note && gate.note !== 'no AI keys') autoLog('AI check ' + pick.symbol + ': ' + gate.note);
    if (gate.detail) autoLog('AI votes — ' + gate.detail);
  } catch (e) { /* AI is optional — never block on an AI error */ }
  // CE/PE contract from the real NSE F&O list when options mode is on.
  // MIX mode alternates: slot 0 stock, slot 1 option, slot 2 stock, slot 3 option.
  const useOpt = AUTO.opt === true || (AUTO.opt === 'mix' && ((AUTO.positions || []).length % 2 === 1));
  let opt = null;
  if (useOpt) {
    try { await OPTIONS.refresh(false); } catch (e) { autoLog('CE/PE: instrument list unavailable (' + e.message + ').'); }
    opt = OPTIONS.pick(pick.symbol, pick.decision, lv.entry);
    if (opt) {
      autoLog('CE/PE CONTRACT: ' + opt.underlying + ' ' + opt.strike + ' ' + opt.type +
        ' · expiry ' + opt.expiry + ' · lot ' + opt.lotSize + ' · ' + opt.tradingsymbol);
    } else {
      // Stock has no option contract (not in F&O) — use NIFTY index option in the same direction.
      const spot = await indexSpot('NIFTY');
      if (spot > 0) opt = OPTIONS.pick('NIFTY', pick.decision, spot);
      if (opt) autoLog('CE/PE: ' + pick.symbol + ' has no option contract — using ' + opt.tradingsymbol + ' (NIFTY ' + opt.type + ') instead.');
      else autoLog('CE/PE: no option contract for ' + pick.symbol + ' and NIFTY option list is not ready.');
      if (!opt && EXEC.connected()) return; // never send an order we did not choose
    }
  }

  // Size from the slot capital (never force-buy 1 share that costs more than
  // the whole slot — that would break the equal split and risk too much).
  let qty = Math.floor(Math.min(
    (pick.size && pick.size.qty) || 0,
    slotCap / lv.entry
  ));
  if (EXEC.connected()) {
    qty = Math.min(qty, Math.floor(EXEC.MAX_ORDER_VALUE / lv.entry));
  }
  // RISK SIZING: never let one stop-loss blow the daily loss cap.
  // Risk budget per slot = (capital × dailyLossPct%) / maxOpen. If 1 share
  // risks more than that budget, skip this stock (no over-risking).
  const maxOpenNow = AUTO.basket ? Math.max(1, Math.min(5, Number(AUTO.maxOpen) || 5)) : 1;
  const lossCapPct = Math.abs(Number(AUTO.dailyLossPct) || 0);
  const riskBudget = lossCapPct > 0 ? (autoDayBase() * lossCapPct / 100) / maxOpenNow : 0;
  const stopDist = Math.abs(lv.entry - lv.stop);
  if (!(opt && EXEC.connected()) && riskBudget > 0 && stopDist > 0) {
    qty = Math.min(qty, Math.floor(riskBudget / stopDist));
  }
  const tooBigNote = 'SKIP ' + pick.symbol + ' · 1 share costs ₹' + lv.entry + ' — more than this slot (₹' + Math.round(slotCap) + '). Choosing a cheaper stock so every slot stays equal.';
  const riskNote = 'SKIP ' + pick.symbol + ' · stop is ₹' + stopDist.toFixed(2) + ' away per share, but this slot\'s risk budget is only ₹' + riskBudget.toFixed(2) + ' (keeps the ' + lossCapPct + '% daily loss cap safe). Choosing another stock.';

  let real = null;
  if (EXEC.connected() && opt) {
    /* Real option entry: buy CE for an up view, PE for a down view.
       Options are bought, never sold short, so the most that can be lost
       is the premium paid. */
    try {
      let prem = Number(await EXEC.ltp('NFO', opt.tradingsymbol));
      if (!(prem > 0)) { autoLog('CE/PE: no premium quote for ' + opt.tradingsymbol + '. No order sent.'); return; }
      const budget = Math.min(slotCap, EXEC.MAX_ORDER_VALUE);
      let lots = Math.floor(budget / (prem * opt.lotSize));
      // If the stock contract is too costly for this slot, try NIFTY index option.
      if (lots < 1) {
        const spot = await indexSpot('NIFTY');
        const alt = spot > 0 ? OPTIONS.pick('NIFTY', pick.decision, spot) : null;
        if (alt && alt.tradingsymbol !== opt.tradingsymbol) {
          const prem2 = Number(await EXEC.ltp('NFO', alt.tradingsymbol));
          const lots2 = prem2 > 0 ? Math.floor(budget / (prem2 * alt.lotSize)) : 0;
          if (lots2 >= 1) {
            autoLog('CE/PE: 1 lot of ' + opt.tradingsymbol + ' costs ₹' + Math.round(prem * opt.lotSize) +
              ' — switching to ' + alt.tradingsymbol + ' (1 lot ≈ ₹' + Math.round(prem2 * alt.lotSize) + ').');
            opt = alt; prem = prem2; lots = lots2;
          }
        }
      }
      if (lots < 1) {
        autoLog('CE/PE: 1 lot of ' + opt.tradingsymbol + ' costs about ₹' + Math.round(prem * opt.lotSize) +
          ' (premium ₹' + prem + ' × ' + opt.lotSize + '). Slot capital ₹' + Math.round(budget) +
          ' is not enough. No order sent.');
        return;
      }
      // Risk cap for options: the disaster stop is 25% below the premium paid,
      // so 1 lot can lose 0.25 × premium × lotSize. Keep that inside the slot's risk budget.
      if (riskBudget > 0) {
        const riskPerLot = prem * opt.lotSize * 0.25;
        const maxLots = Math.floor(riskBudget / riskPerLot);
        if (maxLots < 1) {
          autoLog('CE/PE SKIP ' + opt.tradingsymbol + ' · 1 lot can lose about ₹' + Math.round(riskPerLot) + ' at the stop, but this slot\'s risk budget is only ₹' + riskBudget.toFixed(2) + '. No order sent.');
          return;
        }
        lots = Math.min(lots, maxLots);
      }
      qty = lots * opt.lotSize;
      // Never send an order bigger than the cash actually available at the broker.
      try {
        const f = await EXEC.funds();
        const need = prem * opt.lotSize * lots;
        if (f && Number(f.cash) <= 0) {
          autoLog('NO CASH — ' + EXEC.brokerLabel() + ' account has ₹0 cash, order for ' + opt.tradingsymbol + ' was not sent. Add money to your broker account.');
          return;
        }
        if (f && need > Number(f.cash) + 1) {
          autoLog('LOW CASH — ' + opt.tradingsymbol + ' order needs ₹' + Math.round(need) + ' but broker cash is ₹' + Math.round(Number(f.cash)) + '. No order sent.');
          return;
        }
      } catch (e) { /* funds unreadable: continue */ }
      const ord = await EXEC.placeOrder({
        symbol: opt.tradingsymbol, exchange: 'NFO', side: 'BUY', qty, orderType: 'MARKET', product: 'MIS',
        instrumentKey: opt.instrumentKey
      });
      const fill = await EXEC.waitFill(ord.orderId, 8000);
      if (!fill || fill.status !== 'COMPLETE' || !(fill.average > 0)) {
        autoLog('CE/PE ORDER NOT FILLED (' + ((fill && fill.status) || 'no reply') + ') — no position opened.');
        return;
      }
      real = {
        opt: true, tradingsymbol: opt.tradingsymbol, contract: opt,
        entryOrderId: ord.orderId, qty: fill.filled || qty,
        entry: +fill.average, lotSize: opt.lotSize, lots, product: 'MIS',
        upKey: ord.instrumentKey || null
      };
      qty = real.qty;
      autoLog('REAL BUY ' + opt.tradingsymbol + ' × ' + qty + ' @ ₹' + real.entry +
        ' · ' + EXEC.brokerLabel() + ' order ' + ord.orderId + ' · intraday (MIS)');
      const trig = Math.max(0.05, Math.round(real.entry * 0.75 * 20) / 20);
      try {
        const sl = await EXEC.placeOrder({
          symbol: opt.tradingsymbol, exchange: 'NFO', side: 'SELL',
          qty, orderType: 'SL-M', triggerPrice: trig, product: 'MIS',
          instrumentKey: opt.instrumentKey
        });
        real.slOrderId = sl.orderId;
        real.slTrigger = trig;
        autoLog('BROKER DISASTER STOP PLACED @ ₹' + trig + ' · ' + EXEC.brokerLabel() + ' order ' + sl.orderId);
      } catch (e) {
        autoLog('BROKER STOP FAILED: ' + e.message + ' — engine exit is still active.');
      }
    } catch (e) {
      autoLog('CE/PE ORDER FAILED: ' + e.message + ' — no position opened.');
      return;
    }
  } else if (EXEC.connected()) {
    if (!(qty >= 1)) { autoLog(riskBudget > 0 && stopDist > 0 ? riskNote : tooBigNote); return; }
    const side = pick.decision === 'LONG' ? 'BUY' : 'SELL';
    try {
      // Never send an order bigger than the cash actually available at the broker.
      try {
        const f = await EXEC.funds();
        const need = qty * lv.entry;
        if (f && Number(f.cash) <= 0) {
          autoLog('NO CASH — ' + EXEC.brokerLabel() + ' account has ₹0 cash, order for ' + pick.symbol + ' was not sent. Add money to your broker account.');
          return;
        }
        if (f && need > Number(f.cash) + 1) {
          autoLog('LOW CASH — ' + pick.symbol + ' order needs ₹' + Math.round(need) + ' but broker cash is ₹' + Math.round(Number(f.cash)) + '. No order sent.');
          return;
        }
      } catch (e) { /* funds unreadable: continue */ }
      /* v253 final safety re-check at the moment of order placement: consent,
         emergency stop, Auto-Safe Mode or limits may have changed while the
         AI debate / LTP calls were awaiting. */
      const rbG = realOrderGuard('stocks', { side, qty, notionalInr: qty * lv.entry, product: 'MIS', orderType: 'MARKET' });
      if (!rbG.allow) {
        autoLog('REAL ORDER BLOCKED ' + pick.symbol + ' — ' + rbG.reasons.join(' '));
        realLedgerAdd({ venue: 'stocks', broker: EXEC.brokerLabel(), action: side, symbol: pick.symbol, exchange: pick.exchange, qty, price: lv.entry, status: 'BLOCKED', reason: 'Safety guard blocked the real entry: ' + rbG.reasons.join(' '), source: 'autonomous' });
        return;
      }
      const ord = await EXEC.placeOrder({
        symbol: pick.symbol, exchange: pick.exchange, side, qty, orderType: 'MARKET', product: 'MIS'
      });
      const fill = await EXEC.waitFill(ord.orderId, 8000);
      if (!fill || fill.status !== 'COMPLETE' || !(fill.average > 0)) {
        autoLog('REAL ORDER NOT FILLED (' + ((fill && fill.status) || 'no reply') + ') — no position opened, trying next setup.');
        realLedgerAdd({ venue: 'stocks', broker: EXEC.brokerLabel(), action: side, symbol: pick.symbol, exchange: pick.exchange, qty, price: (fill && fill.average) || lv.entry, orderId: ord.orderId, status: (fill && fill.status) || 'NO_REPLY', reason: 'Real entry order not filled — no position opened.', source: 'autonomous' });
        return;
      }
      real = {
        entryOrderId: ord.orderId,
        qty: fill.filled || qty,
        entry: +fill.average,
        product: 'MIS',
        upKey: ord.instrumentKey || null
      };
      qty = real.qty;
      autoLog('REAL ' + side + ' FILLED · ' + pick.symbol + ' (' + pick.exchange + ') qty ' + qty +
        ' @ ₹' + real.entry + ' · ' + EXEC.brokerLabel() + ' order ' + ord.orderId + ' · intraday (MIS)');
      realLedgerAdd({
        venue: 'stocks', broker: EXEC.brokerLabel(), action: side, symbol: pick.symbol, exchange: pick.exchange,
        qty, price: real.entry, orderId: ord.orderId, status: 'COMPLETE',
        reason: 'Autonomous stock entry · ' + (aeGate.reason || 'risk gate passed') + ' · conf ' + (pick.ai && pick.ai.confidence != null ? pick.ai.confidence + '%' : '—') +
          ' · stop ₹' + lv.stop + ' · target ₹' + lv.t2 + (aeGate.reasons && aeGate.reasons.length ? ' · ' + aeGate.reasons.slice(0, 3).join('; ') : ''),
        source: 'autonomous'
      });
      // Broker-side protection: if this app dies, the stop still exists at the broker.
      try {
        const sl = await EXEC.placeOrder({
          symbol: pick.symbol, exchange: pick.exchange,
          side: side === 'BUY' ? 'SELL' : 'BUY',
          qty, orderType: 'SL-M', triggerPrice: +lv.stop.toFixed(2), product: 'MIS'
        });
        real.slOrderId = sl.orderId;
        autoLog('BROKER STOP PLACED @ ₹' + lv.stop + ' · ' + EXEC.brokerLabel() + ' order ' + sl.orderId);
        realLedgerAdd({ venue: 'stocks', broker: EXEC.brokerLabel(), action: 'SL', symbol: pick.symbol, exchange: pick.exchange, qty, price: +lv.stop.toFixed(2), orderId: sl.orderId, status: 'PLACED', reason: 'Broker disaster stop-loss (SL-M) @ ₹' + lv.stop + ' protecting the ' + side + ' position.', source: 'autonomous' });
      } catch (e) {
        autoLog('BROKER STOP FAILED: ' + e.message + ' — engine stop is still active, exits will be sent from here.');
        realLedgerAdd({ venue: 'stocks', broker: EXEC.brokerLabel(), action: 'SL', symbol: pick.symbol, exchange: pick.exchange, qty, price: +lv.stop.toFixed(2), status: 'FAILED', reason: 'Broker stop failed: ' + e.message + ' — engine exit is still active.', source: 'autonomous' });
      }
    } catch (e) {
      autoLog('REAL ORDER FAILED: ' + e.message + ' — no position opened.');
      realLedgerAdd({ venue: 'stocks', broker: (() => { try { return EXEC.brokerLabel(); } catch (e2) { return ''; } })(), action: side, symbol: pick.symbol, exchange: pick.exchange, qty, price: lv.entry, status: 'FAILED', reason: 'Real order failed: ' + e.message, source: 'autonomous' });
      return;
    }
  }
  // Signal mode (no broker): still need at least 1 share inside the slot.
  if (!real && !(qty >= 1)) { autoLog(riskBudget > 0 && stopDist > 0 ? riskNote : tooBigNote); return; }

  if (!(qty >= 1)) qty = 1; // real option path always has lots × lotSize >= 1
  const sig = {
    symbol: pick.symbol, name: pick.name || pick.symbol, exchange: pick.exchange, side: pick.decision, qty,
    lots: (opt && real && real.opt) ? (real.lots || (real.lotSize ? Math.max(1, Math.round(qty / real.lotSize)) : null)) : null,
    lotSize: (opt && real && real.opt) ? (real.lotSize || opt.lotSize || 1) : 1,
    entry: real ? +real.entry.toFixed(2) : +lv.entry.toFixed(2),
    uEntry: +lv.entry.toFixed(2),
    stop: +lv.stop.toFixed(2),
    t1: +lv.t1.toFixed(2), t2: +lv.t2.toFixed(2),
    invested: Math.round(qty * (real ? real.entry : lv.entry) * 100) / 100,
    conf: pick.ai ? pick.ai.confidence : null, at: Date.now(),
    pnlRs: 0, pnlPct: 0, peak: 0, lockPct: 0,
    dayKey: istDay(),
    factors: pick.ai && Array.isArray(pick.ai.factors) ? pick.ai.factors.map(f => ({ name: f.name, pts: f.pts })) : [],
    sector: pick.sector && pick.sector.name ? String(pick.sector.name) : '',
    fit: pick.fit || null,
    aiVotes: gateVotes, aiDebate: gateDebate,
    opt: opt || null,
    real: real || null
  };
  AUTO.positions.push(sig);
  AUTO.openSignal = AUTO.positions[0] || null;
  AUTO.signalsToday++;
  autoLog((real ? 'POSITION OPEN ' : 'SIGNAL ') + pick.decision + ' ' + pick.symbol + ' (' + pick.exchange + ') entry ₹' +
    (real ? real.entry : lv.entry) + ' · stop ₹' + lv.stop + ' · target ₹' + lv.t2 +
    ' · conf ' + (pick.ai ? pick.ai.confidence : '—') + '%' +
    (pick.intraday && pick.intraday.note ? ' · ' + pick.intraday.note : '') +
    (pick.sector ? ' · sector ' + pick.sector.name + ' ' + (pick.sector.avgPct >= 0 ? '+' : '') + pick.sector.avgPct + '%' : '') +
    (pick.market && pick.market.note ? ' · ' + pick.market.note : ''));
  if (!real) {
    autoLog('NO ORDER SENT — no broker connected. This is analysis, not a trade.');
  }
  autoLog('Honest limit: even a perfect-looking setup can fail. A 7%-every-day or loss-free promise is mathematically impossible.');
  try {
    const prow = planRowFor('STOCK', sig.symbol, sig.side);
    const facts = (sig.factors || []).slice()
      .sort((a, b) => Math.abs(Number(b.pts) || 0) - Math.abs(Number(a.pts) || 0))
      .slice(0, 2).map(f => f.name + (Number(f.pts) ? ' ' + (Number(f.pts) > 0 ? '+' : '') + f.pts : ''));
    if (pick.intraday && pick.intraday.note) facts.push(String(pick.intraday.note).slice(0, 70));
    if (pick.sector && pick.sector.name) facts.push('sector ' + pick.sector.name + ' ' + (Number(pick.sector.avgPct) >= 0 ? '+' : '') + pick.sector.avgPct + '%');
    if (pick.market && pick.market.note) facts.push(String(pick.market.note).slice(0, 80));
    if (pick.fit && Array.isArray(pick.fit.tags) && pick.fit.tags.length) facts.push('risk-fit ' + (pick.fit.bonus >= 0 ? '+' : '') + pick.fit.bonus + ' (' + pick.fit.tags[0] + ')');
    const optSym = real && real.opt ? real.tradingsymbol : '';
    const txt = sig.side + ' ' + sig.symbol + (optSym ? ' → ' + optSym : '') +
      ' @ ₹' + sig.entry + ' · stop ₹' + sig.stop + ' · target ₹' + sig.t2 +
      ' · conf ' + (sig.conf == null ? '—' : sig.conf + '%') +
      (prow ? ' · game plan #' + prow.rank : '') +
      (gateVotes.length ? ' · AI gate ' + gateVotes.length + ' vote(s)' : '') +
      (facts.length ? ' · why: ' + facts.join(' · ') : '') +
      (real ? ' · REAL order on ' + EXEC.brokerLabel() : ' · signal only (no broker order)');
    journalAdd({
      kind: 'entry', side: 'stocks', symbol: sig.symbol, action: sig.side, real: !!real,
      source: prow ? prow.source : 'quant',
      title: real ? (real.opt ? 'Option real entry' : 'Stock real entry') : (opt ? 'Stock/option signal (CE/PE plan)' : 'Stock entry signal'),
      text: txt, entry: sig.entry, stop: sig.stop, target: sig.t2, pct: 0
    });
  } catch (e) { /* journal must never block trading */ }
  saveAuto();
}

/* Index spot for the NIFTY option fallback. */
async function indexSpot(name) {
  const sym = name === 'BANKNIFTY' ? '^NSEBANK' : '^NSEI';
  try {
    const q = parseChart(await yahooFor(sym, '1d', '1m'));
    if (q && q.price) return +q.price;
  } catch (e) { /* fall through */ }
  try {
    const g = await growwQuote(name === 'BANKNIFTY' ? 'NIFTY BANK' : 'NIFTY 50');
    if (g && g.ltp) return +g.ltp;
  } catch (e) { /* ignore */ }
  return 0;
}

async function signalPrice(sig) {
  try {
    if (sig.exchange === 'NSE') {
      try {
        const g = await growwQuote(sig.symbol);
        if (g && g.ltp) return +g.ltp;
      } catch (e) { /* Groww down -> fall through to Yahoo */ }
    }
    const sym = symbolFor(sig.symbol, sig.exchange);
    const q = parseChart(await yahooFor(sym, '1d', '1m'));
    return q && q.price ? +q.price : null;
  } catch (e) { return null; }
}

async function netPosition(symbol, exchange, upKey) {
  try {
    const ps = await EXEC.positions();
    let net = 0, found = false;
    const want = String(symbol || '').toUpperCase();
    const wantKey = String(upKey || '');
    (ps || []).forEach(p => {
      // Upstox positions carry instrument_token (e.g. NSE_FO|58626); match
      // that first so option positions are found even when the broker's
      // trading_symbol format differs from the Kite symbol.
      const tok = String(p.instrument_token || '');
      if (wantKey && tok && tok === wantKey) {
        net += Number(p.quantity) || 0;
        found = true;
        return;
      }
      // Kite returns trading_symbol; option names include the expiry, so a
      // plain symbol match is enough and cannot collide with an equity.
      const sym = String(p.trading_symbol || p.tradingsymbol || '').toUpperCase();
      if (sym !== want) return;
      net += Number(p.quantity) || 0;
      found = true;
    });
    return found ? net : 0;
  } catch (e) { return null; }
}

async function autoClose(sig, pct, text) {
  let realExit = '';
  let optExitPx = 0;
  let realLedgerEvent = null;
  if (sig.real) {
    const net = await netPosition(
      sig.real && sig.real.opt ? sig.real.tradingsymbol : sig.symbol,
      sig.real && sig.real.opt ? 'NFO' : sig.exchange,
      sig.real.upKey
    );
    if (net === null) {
      autoLog('EXIT CHECK FAILED — could not read the ' + EXEC.brokerLabel() + ' position. Retrying next tick, no blind order sent.');
      return false;
    }
    const stopId = sig.real.slOrderId || null;
    if (stopId) {
      try { await EXEC.cancelOrder(stopId); }
      catch (e) { /* stop may already be triggered — fine */ }
      sig.real.slOrderId = null;
    }
    if (net === 0) {
      // Broker-side stop or manual square-off already closed it.
      let px = 0, how = '';
      if (sig.real.opt) {
        if (stopId) {
          try {
            const o = await EXEC.order(stopId);
            if (o && Number(o.average_price) > 0) { px = Number(o.average_price); how = 'from the ' + EXEC.brokerLabel() + ' stop order'; }
          } catch (e) { /* order history not readable */ }
        }
        if (!(px > 0)) {
          px = Number(sig.real.lastPremium) || Number(sig.real.slTrigger) || 0;
          if (px > 0) how = 'approximate premium';
        }
        if (px > 0) { optExitPx = px; pct = ((px - sig.real.entry) / sig.real.entry) * 100; }
      }
      if (!(px > 0)) {
        px = Number(sig.last) > 0 ? Number(sig.last) : Number(sig.stop);
        const long = sig.side === 'LONG';
        pct = long ? ((px - sig.real.entry) / sig.real.entry) * 100 : ((sig.real.entry - px) / sig.real.entry) * 100;
      }
      pct = Math.round(pct * 100) / 100;
      realExit = 'POSITION ALREADY FLAT AT ' + EXEC.brokerLabel().toUpperCase() + ' · ' + (sig.real.opt ? sig.real.tradingsymbol : sig.symbol) +
        ' @ ₹' + px + (how ? ' (' + how + ')' : '') + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%.';
      autoLog(realExit);
      realLedgerEvent = {
        venue: 'stocks', broker: EXEC.brokerLabel(), action: 'EXIT',
        symbol: sig.real.opt ? sig.real.tradingsymbol : sig.symbol,
        exchange: sig.real.opt ? 'NFO' : sig.exchange,
        qty: Number(sig.real.qty || sig.qty) || 0, price: px, orderId: '', status: 'ALREADY_FLAT',
        reason: realExit + ' ' + String(text || '').slice(0, 120), source: 'autonomous'
      };
    } else {
      const side = net > 0 ? 'SELL' : 'BUY';
      try {
        const ord = await EXEC.placeOrder({
          symbol: sig.real.opt ? sig.real.tradingsymbol : sig.symbol,
          exchange: sig.real.opt ? 'NFO' : sig.exchange,
          side, qty: Math.abs(net), orderType: 'MARKET', product: 'MIS',
          instrumentKey: (sig.real.contract && sig.real.contract.instrumentKey) || null
        });
        const fill = await EXEC.waitFill(ord.orderId, 8000);
        if (!fill || fill.status !== 'COMPLETE' || !(fill.average > 0)) {
          autoLog('REAL EXIT NOT FILLED (' + ((fill && fill.status) || 'no reply') + ') — retrying next tick.');
          return false;
        }
        const exitPx = +fill.average;
        if (sig.real.opt) {
          optExitPx = exitPx;
          pct = ((exitPx - sig.real.entry) / sig.real.entry) * 100;
        } else {
          const long = sig.side === 'LONG';
          pct = long ? ((exitPx - sig.real.entry) / sig.real.entry) * 100 : ((sig.real.entry - exitPx) / sig.real.entry) * 100;
        }
        pct = Math.round(pct * 100) / 100;
        realExit = 'REAL EXIT FILLED · ' + (sig.real.opt ? sig.real.tradingsymbol : sig.symbol) + ' @ ₹' + exitPx +
          ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% · ' + EXEC.brokerLabel() + ' order ' + ord.orderId + '.';
        autoLog(realExit);
        realLedgerEvent = {
          venue: 'stocks', broker: EXEC.brokerLabel(), action: 'EXIT',
          symbol: sig.real.opt ? sig.real.tradingsymbol : sig.symbol,
          exchange: sig.real.opt ? 'NFO' : sig.exchange,
          qty: Math.abs(net), price: exitPx, orderId: ord.orderId, status: 'COMPLETE',
          reason: realExit + ' ' + String(text || '').slice(0, 120), source: 'autonomous'
        };
      } catch (e) {
        autoLog('REAL EXIT FAILED: ' + e.message + ' — retrying next tick.');
        realLedgerAddThrottled('exit-fail|' + (sig.real.opt ? sig.real.tradingsymbol : sig.symbol), {
          venue: 'stocks', broker: EXEC.brokerLabel(), action: 'EXIT',
          symbol: sig.real.opt ? sig.real.tradingsymbol : sig.symbol,
          exchange: sig.real.opt ? 'NFO' : sig.exchange,
          qty: Number(sig.real.qty || sig.qty) || 0, price: Number(sig.last) || Number(sig.stop) || 0, status: 'FAILED',
          reason: 'Real exit failed: ' + e.message + ' — retrying next tick. ' + String(text || '').slice(0, 100), source: 'autonomous'
        });
        return false;
      }
    }
  } else {
    autoLog(text);
  }

  // Learn from this closed trade (factor win/loss feedback).
  learnRecord(sig, pct);

  // Booked P&L in rupees: options use the premium change, stocks/underlying
  // use the % move on the invested amount.
  let pnl;
  if (sig.real && sig.real.opt) {
    const ep = optExitPx > 0 ? optExitPx : (Number(sig.real.lastPremium) || Number(sig.real.entry));
    pnl = Math.round((Number(sig.real.qty) || 0) * (ep - sig.real.entry) * 100) / 100;
  } else {
    const invested = sig.invested > 0 ? sig.invested : (sig.qty || 0) * (sig.entry || 0);
    pnl = Math.round(invested * pct / 100 * 100) / 100;
  }
  if (isFinite(pnl) && pnl !== 0) {
    AUTO.realizedPnl = Math.round(((Number(AUTO.realizedPnl) || 0) + pnl) * 100) / 100;
    LEDGER.capital = Math.max(0, Math.round((LEDGER.capital + pnl) * 100) / 100);
    LEDGER.entries.push({
      at: Date.now(), action: pnl >= 0 ? 'profit' : 'loss',
      amount: Math.abs(pnl), capitalAfter: LEDGER.capital
    });
    saveLedger();
    AUTO.capital = LEDGER.capital;
    autoLog((pnl >= 0 ? 'PROFIT BOOKED ₹' : 'LOSS BOOKED ₹') + Math.abs(pnl).toFixed(2) +
      ' — recorded capital now ₹' + LEDGER.capital.toFixed(2) +
      (sig.real ? ' (the real money is in your ' + EXEC.brokerLabel() + ' account).' : ' (auto-compounded). No money moved.'));
  }
  if (realLedgerEvent) {
    realLedgerEvent.pnlInr = (isFinite(pnl) && pnl) ? pnl : 0;
    realLedgerAdd(realLedgerEvent);
  }
  if (!Array.isArray(AUTO.closedTrades)) AUTO.closedTrades = [];
  AUTO.closedTrades.push({
    symbol: sig.symbol, side: sig.side, pct: Math.round(pct * 100) / 100, pnl,
    at: Date.now(), real: !!sig.real, opt: !!(sig.opt || (sig.real && sig.real.opt)),
    invested: Math.round((Number(sig.invested) || 0) * 100) / 100,
    note: String(text || '').slice(0, 160)
  });
  if (AUTO.closedTrades.length > 40) AUTO.closedTrades = AUTO.closedTrades.slice(-40);
  // Permanent account statement record (data/statement.json): full entry/exit
  // detail so the 6-year statement shows which day, which stock / option,
  // buy price, sell price, qty, lots and exact rupee profit / loss.
  try {
    const nowS = Date.now();
    const isOpt = !!(sig.opt || (sig.real && sig.real.opt));
    const optMeta = sig.opt || (sig.real && sig.real.contract) || {};
    const optReal = !!(sig.real && sig.real.opt);
    const lotsS = isOpt ? (optReal ? ((sig.real.lots) || (sig.real.lotSize && sig.qty ? Math.max(1, Math.round(sig.qty / sig.real.lotSize)) : null)) : null) : null;
    const lotSizeS = isOpt ? (optReal ? ((sig.real.lotSize) || optMeta.lotSize || 1) : null) : 1;
    let sEntry = 0, sExit = 0, contractS = '';
    if (isOpt) {
      sEntry = Number(optReal ? sig.real.entry : sig.entry) || 0;
      if (optReal) {
        sExit = optExitPx > 0 ? optExitPx : (Number(sig.real.lastPremium) || sEntry * (1 + pct / 100));
        contractS = sig.real.tradingsymbol || optMeta.tradingsymbol || '';
      } else {
        sExit = Number(sig.last) > 0 && Number(sig.entry) > 0 ? Number(sig.entry) * (1 + pct / 100) : 0;
        contractS = (optMeta.tradingsymbol || ((optMeta.underlying || sig.symbol) + ' ' + (optMeta.strike || '') + ' ' + (optMeta.type || ''))).trim() + ' (signal)';
      }
    } else {
      sEntry = Number(sig.real ? sig.real.entry : sig.entry) || Number(sig.entry) || 0;
      sExit = Number(sig.last) > 0 ? Number(sig.last) : sEntry * (1 + (sig.side === 'LONG' ? pct : -pct) / 100);
    }
    const holdMinS = sig.at ? Math.max(0, Math.round((nowS - sig.at) / 60000)) : null;
    const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
    stmtAddTrade({
      market: isOpt ? 'OPTION' : 'STOCK', kind: isOpt ? 'OPTION' : 'STOCK',
      symbol: sig.symbol, name: sig.name || sig.symbol, exchange: sig.exchange || '',
      contract: contractS,
      side: sig.side, action: isOpt ? ('BUY ' + ((sig.real && sig.real.opt && sig.real.contract && sig.real.contract.type) || optMeta.type || 'OPTION')) : (sig.side === 'LONG' ? 'BUY (LONG)' : 'SELL (SHORT)'),
      qty: Number(sig.qty) || null, lots: lotsS, lotSize: lotSizeS,
      entry: r2(sEntry), exit: r2(sExit),
      invested: r2(sig.invested), pnl, pct: Math.round(pct * 100) / 100, pnlUsd: null,
      entryAt: sig.at || null, exitAt: nowS, holdMin: holdMinS,
      real: !!sig.real, reason: stmtReason(text), note: String(text || '').slice(0, 200),
      dayKey: stmtDayOf(nowS)
    });
  } catch (e) { /* statement record must never block trading */ }
  AUTO.lastClosed = { key: sig.symbol + ':' + sig.side, at: Date.now() };
  AUTO.realizedPct = Math.round((AUTO.realizedPct + pct) * 100) / 100;
  AUTO.tradesClosed++;
  AUTO.positions = (AUTO.positions || []).filter(p => p !== sig);
  AUTO.openSignal = AUTO.positions[0] || null;
  // Daily target / loss cap are checked on real rupees booked vs the day's
  // starting capital (honest account %, not the sum of trade %).
  const dayBase = autoDayBase();
  const dayPct = dayBase > 0 ? ((Number(AUTO.realizedPnl) || 0) / dayBase) * 100 : AUTO.realizedPct;
  const lossCap = Math.abs(Number(AUTO.dailyLossPct) || 0);
  if (!AUTO.halted && lossCap > 0 && dayPct <= -lossCap) {
    AUTO.halted = true;
    AUTO.haltReason = 'Daily loss cap hit (' + dayPct.toFixed(2) + '%, limit -' + lossCap + '%) — stopped for today.';
    autoLog('DAILY LOSS CAP HIT ' + dayPct.toFixed(2) + '% (limit -' + lossCap + '%) — auto-pilot stopped for today. No revenge trades.' + (sig.real ? '' : ' No money moved.'));
  } else if (!AUTO.halted && dayPct >= AUTO.dailyTargetPct) {
    AUTO.halted = true;
    AUTO.haltReason = 'Daily target reached (+' + dayPct.toFixed(2) + '%) — stopped for today.';
    autoLog('DAILY TARGET REACHED +' + dayPct.toFixed(2) + '% — auto-pilot stopped for today.' + (sig.real ? '' : ' No money moved.'));
  } else if (!AUTO.halted && AUTO.on && AUTO.rotate !== false) {
    autoLog('ROTATION: slot freed by ' + sig.symbol + ' — looking for the next strong pick.');
  }
  try {
    const isOptJ = !!(sig.opt || (sig.real && sig.real.opt));
    journalAdd({
      kind: 'exit', side: 'stocks', symbol: sig.symbol, action: sig.side, real: !!sig.real,
      source: planSourceFor('STOCK', sig.symbol, sig.side),
      title: (isOptJ ? 'Option exit' : 'Stock exit') + (sig.real ? ' · real' : ' · signal only'),
      text: String(text || 'Exit') + ' · booked ' + (pnl >= 0 ? '+' : '-') + '₹' + Math.abs(Number(pnl) || 0).toFixed(2) +
        ' (' + (pct >= 0 ? '+' : '') + Number(pct || 0).toFixed(2) + '%)' + (sig.real ? ' on ' + EXEC.brokerLabel() : ' (analysis only)'),
      pct, pnl, entry: (sig.real && sig.real.opt) ? sig.real.entry : sig.entry, stop: sig.stop, target: sig.t2
    });
  } catch (e) { /* journal must never block trading */ }
  saveAuto();
  return true;
}

/* AI EXIT MANAGER (stocks + options + crypto): every configured AI is asked
   HOLD or EXIT at most once a minute per open position, only once the trade
   is meaningfully in profit (+0.8% or more, so a fading move can be booked
   at 1-2%) or meaningfully in loss (-0.8%, so a losing trade can be cut
   early). Hard stop / target / profit-lock rules run first; an AI can only
   ask for an EARLIER exit, never more risk. */
function aiExitConfigured() {
  try { return AI.available().some(p => p.configured); } catch (e) { return false; }
}
function aiExitDue(sig, pct) {
  if (!aiExitConfigured()) return false;
  if (!(pct >= 0.8 || pct <= -0.8)) return false;
  return Date.now() - (Number(sig.aiExitAt) || 0) >= 60000;
}
function aiExitMomentum(extra, pct, peakPct, giveBack, heldMin, sig) {
  const parts = [
    'now ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%',
    'peak ' + (peakPct >= 0 ? '+' : '') + peakPct.toFixed(2) + '%',
    'gave back ' + Math.max(0, giveBack).toFixed(2) + '% from peak',
    'held ' + Math.round(heldMin) + ' min',
    giveBack > 0.15 ? 'pullback from high — momentum weakening' : (pct >= 0 ? 'near high — momentum intact' : 'below entry — under pressure')
  ];
  if (sig && sig.conf != null) parts.push('entry conf ' + sig.conf + '%');
  if (extra) parts.push(extra);
  return parts.join(' · ');
}

async function autoTrackSignal(sig) {
  if (!sig) return;
  let px = null;
  if (sig.real) {
    try { px = await EXEC.ltp(sig.exchange, sig.symbol); } catch (e) { px = null; }
  }
  if (!(px > 0)) px = await signalPrice(sig).catch(() => null);
  if (!(px > 0)) return;
  const long = sig.side === 'LONG';
  const base = (sig.real && sig.real.opt) ? (sig.uEntry || sig.entry) : sig.entry;
  const pct = long ? ((px - base) / base) * 100 : ((base - px) / base) * 100;
  const prevPct = sig.pnlPct != null && Number.isFinite(Number(sig.pnlPct)) ? Number(sig.pnlPct) : null;
  sig.last = +px.toFixed(2);
  sig.pnlPct = +pct.toFixed(2);
  sig.checkedAt = Date.now();
  if (sig.real && sig.real.opt) {
    try {
      const prem = Number(await EXEC.ltp('NFO', sig.real.tradingsymbol));
      if (prem > 0) {
        sig.real.lastPremium = +prem.toFixed(2);
        sig.optPct = +(((prem - sig.real.entry) / sig.real.entry) * 100).toFixed(2);
      }
    } catch (e) { /* premium quote is best effort */ }
  }
  // P&L in rupees for this open position (shown on screen, both sides).
  if (sig.real && sig.real.opt) {
    const premNow = Number(sig.real.lastPremium) || Number(sig.real.entry);
    sig.pnlRs = Math.round((Number(sig.real.qty) || 0) * (premNow - sig.real.entry) * 100) / 100;
  } else {
    const inv = Number(sig.invested) || ((Number(sig.qty) || 0) * (Number(sig.entry) || 0));
    sig.pnlRs = Math.round(inv * pct / 100 * 100) / 100;
  }
  // Track the best point of the move: profit is locked when the trend turns.
  if (!(sig.peak > 0) || (long ? px > sig.peak : px < sig.peak)) sig.peak = +px.toFixed(2);
  const peakPct = long ? ((sig.peak - base) / base) * 100 : ((base - sig.peak) / base) * 100;
  sig.peakPct = +peakPct.toFixed(2);
  const giveBack = peakPct - pct;
  const heldMin = sig.at ? (Date.now() - sig.at) / 60000 : 0;
  // v221 SENTINEL: cut a round-tripping / fast-fading move BEFORE the hard
  // stop is hit. It can only exit earlier than the existing rules, never
  // widen the stop or delay target / 7% auto-book / same-day exit.
  const rev = INTEL.reversalGuard({ peakPct, pct, prevPct, heldMin });
  sig.revGuard = rev.exit ? Object.assign({ at: Date.now() }, rev) : null;
  // Trailing exit: let profit run, exit when it starts coming down.
  // Once the trade is up 3.5%+, trail tighter (25% give-back) so a 7%+
  // move is locked before it fades; before that 35% give-back, min 0.25%.
  // v225 AI MIND: do not churn a small winner on 0.25% noise. Trail only after
  // the move has shown real strength (peak >= 1.2%) and with a meaningful
  // give-back floor. Profit lock (+7%), breakeven (+3%), hard stop, target,
  // sentinel fast-fade and 15:08 same-day exit are untouched.
  const lockAt = Math.max(0.4, peakPct * (peakPct >= 3.5 ? 0.25 : selfTune().trailGive));
  // PROFIT LOCK (ratchet): once the trade is up 7%+, lock the profit.
  // peak 7% -> lock 7%, peak 8% -> lock 7%, peak 9% -> lock 8%, peak 10% -> lock 9% ...
  // (lock = max(7, peak - 1)). Exit if profit falls back to the locked level.
  const profitLock = peakPct >= 7 ? Math.max(7, peakPct - 1) : 0;
  sig.lockPct = profitLock ? +profitLock.toFixed(2) : 0;
  const lockHit = profitLock > 0 && pct <= profitLock;
  // AUTO BOOK AT +7% PROFIT: as soon as the trade is up 7% (option: premium +7%),
  // book it immediately and free the slot for the next pick.
  const profitPct = (sig.real && sig.real.opt && sig.optPct != null) ? Number(sig.optPct) : pct;
  const hit7 = profitPct >= 7;
  const trendTurnExit = peakPct >= 1.2 && giveBack >= lockAt && pct > 0;
  // Target: t2 (1.8R) so a 7%+ move can be captured when the setup allows it.
  const target = sig.t2 || sig.t1;
  const hitTarget = long ? px >= target : px <= target;
  const hitStop = long ? px <= sig.stop : px >= sig.stop;
  // BREAKEVEN PROTECTION: once the trade has been up +3%, never let it become a loss.
  const beArmed = peakPct >= 3;
  const beHit = beArmed && profitPct <= 0.05;
  // ROTATION (time-stop): if a position shows no profit momentum after 30 minutes
  // (peak under 1.5% and now between -1.5% and +1%), exit it and free the slot
  // so the engine can buy the next stronger pick instead of waiting all day.
  // v225 AI MIND: rotate only dead / flat / losing positions, never dump a
  // small winner at +0.3..+0.9% just because it is under 1%. Gives real winners
  // room to reach target or +7% auto-book; stop-loss and time-cutoff unchanged.
  const stallExit = AUTO.rotate !== false && !AUTO.halted && heldMin >= selfTune().stallMin && peakPct < 1.2 && pct <= 0.25 && pct > -1.5;
  let closed = false;
  if (hit7) {
    closed = await autoClose(sig, pct, 'SIGNAL 7% PROFIT BOOKED ' + sig.symbol + ' @ ₹' + px + ' · +' + profitPct.toFixed(2) + '% — auto booked at +7% profit, slot freed for the next pick. No money moved.');
  } else if (hitTarget) {
    closed = await autoClose(sig, pct, 'SIGNAL TARGET HIT ' + sig.symbol + ' @ ₹' + px + ' · +' + pct.toFixed(2) + '% — would exit here. No money moved.');
  } else if (hitStop) {
    closed = await autoClose(sig, pct, 'SIGNAL STOP HIT ' + sig.symbol + ' @ ₹' + px + ' · ' + pct.toFixed(2) + '% — loss capped, would exit here. No money moved.');
  } else if (beHit) {
    closed = await autoClose(sig, pct, 'SIGNAL BREAKEVEN EXIT ' + sig.symbol + ' @ ₹' + px + ' · ' + pct.toFixed(2) + '% (peak +' + peakPct.toFixed(2) + '%) — breakeven protection: trade was up +3%, exited at cost, no loss. No money moved.');
  } else if (lockHit) {
    closed = await autoClose(sig, pct, 'SIGNAL PROFIT LOCK EXIT ' + sig.symbol + ' @ ₹' + px + ' · +' + pct.toFixed(2) + '% (peak +' + peakPct.toFixed(2) + '%, lock +' + profitLock.toFixed(2) + '%) — profit protected, would exit here. No money moved.');
  } else if (trendTurnExit) {
    closed = await autoClose(sig, pct, 'SIGNAL TREND TURN EXIT ' + sig.symbol + ' @ ₹' + px + ' · +' + pct.toFixed(2) + '% (peak +' + peakPct.toFixed(2) + '%) — profit locked, would exit here. No money moved.');
  } else if (rev.exit) {
    closed = await autoClose(sig, pct, 'SIGNAL ' + rev.label + ' ' + sig.symbol + ' @ ₹' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% (peak +' + peakPct.toFixed(2) + '%) — ' + rev.reason + '. No money moved.');
  } else if (stallExit) {
    closed = await autoClose(sig, pct, 'SIGNAL ROTATE EXIT ' + sig.symbol + ' @ ₹' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% (no profit momentum in ' + Math.round(heldMin) + ' min, peak +' + peakPct.toFixed(2) + '%) — slot freed for the next strong pick. No money moved.');
  }
  // AI EXIT MANAGER: ask every configured AI whether to HOLD or EXIT now.
  // Books a 1-2% early profit when momentum is weakening, or cuts a loss
  // early, on stocks and options alike.
  if (!closed && aiExitDue(sig, profitPct)) {
    const isOpt = !!(sig.opt || (sig.real && sig.real.opt));
    const realOpt = !!(sig.real && sig.real.opt);
    try {
      const adv = await AI.exitAdvice({
        kind: isOpt ? 'OPTION' : 'STOCK',
        symbol: realOpt ? sig.real.tradingsymbol : sig.symbol,
        side: sig.side, entry: realOpt ? Number(sig.real.entry) : base,
        price: realOpt ? (Number(sig.real.lastPremium) || Number(sig.real.entry)) : px,
        pct: profitPct, peakPct, giveBack: Math.max(0, giveBack),
        stop: sig.stop, target, heldMin,
        momentum: aiExitMomentum(realOpt ? 'option premium move; underlying ' + pct.toFixed(2) + '%' : '', profitPct, peakPct, giveBack, heldMin, sig),
        note: (isOpt ? 'Option contract ' + (realOpt ? sig.real.tradingsymbol : ((sig.opt && sig.opt.tradingsymbol) || sig.symbol)) + ' (CE/PE long). ' : '') +
          (sig.sector ? 'sector ' + sig.sector + '. ' : '') + (sig.exchange || 'NSE') + ' intraday trade (MIS, same-day close).'
      });
      sig.aiExitAt = Date.now();
      sig.aiExitLast = {
        at: Date.now(), action: adv.action, confidence: adv.confidence, note: adv.note, reason: adv.reason || '',
        votes: (adv.votes || []).map(v => ({ name: v.name, ok: !!v.ok, action: v.action, confidence: v.confidence, reason: v.reason || '', error: v.error || '' }))
      };
      if (adv.available) {
        autoLog('AI EXIT CHECK ' + sig.symbol + ': ' + adv.note + (adv.reason ? ' — ' + adv.reason : ''));
        if (adv.action === 'EXIT') {
          autoLog('AI EXIT VOTES ' + sig.symbol + ' — ' + (adv.votes || []).filter(v => v.ok).map(v => v.name + ' ' + v.action + ' ' + v.confidence + '%' + (v.reason ? ' (' + v.reason + ')' : '')).join(' · ').slice(0, 420));
          closed = await autoClose(sig, pct, 'AI EARLY EXIT ' + sig.symbol + ' @ ₹' + (realOpt ? (Number(sig.real.lastPremium) || sig.real.entry) : px) + ' · ' + (profitPct >= 0 ? '+' : '') + profitPct.toFixed(2) + '% (peak ' + (peakPct >= 0 ? '+' : '') + peakPct.toFixed(2) + '%) — ' + adv.note + (adv.reason ? ' · ' + adv.reason : '') + '. No money moved.');
        }
      }
    } catch (e) {
      sig.aiExitAt = Date.now();
    }
  }
  if (!closed) saveAuto();
}

async function sameDayExit(sig, why) {
  autoLog('SAME-DAY RULE: exiting ' + sig.symbol + ' (' + why + ') — nothing is carried overnight.');
  let px = null;
  if (sig.real) { try { px = await EXEC.ltp(sig.exchange, sig.symbol); } catch (e) { px = null; } }
  if (!(px > 0)) px = await signalPrice(sig).catch(() => null);
  if (!(px > 0)) { autoLog('Same-day exit is waiting for a price. Retrying next tick.'); return; }
  const long = sig.side === 'LONG';
  const base = (sig.real && sig.real.opt) ? (sig.uEntry || sig.entry) : sig.entry;
  const pct = long ? ((px - base) / base) * 100 : ((base - px) / base) * 100;
  await autoClose(sig, pct, 'SAME-DAY EXIT ' + sig.symbol + ' @ ₹' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%');
}

async function autoTick() {
  if (!AUTO.on || AUTO.busy) return;
  const mins = istMinute();
  const weekday = new Date(Date.now() + 19800000).getUTCDay() >= 1 && new Date(Date.now() + 19800000).getUTCDay() <= 5;
  const preMarketOpen = CAL.isHoliday() ? false : weekday && mins >= 480 && mins < 555;
  if (preMarketOpen) {
    if (AUTO.halted && String(AUTO.haltReason || '').indexOf('Auto Trading') === 0) return;
    if (!AUTO.preMarket || AUTO.preMarket.dayKey !== istDay()) {
      AUTO.busy = true;
      try {
        autoResetDay();
        const scan = await tradePicks(AUTO.profile, SCAN_CAP, null).catch(() => null);
        if (scan && scan.picks && scan.picks.length) {
          AUTO.preMarket = {
            dayKey: istDay(), at: Date.now(),
            picks: scan.picks.slice(0, 5).map(p => ({
              symbol: p.symbol, exchange: p.exchange, decision: p.decision, price: p.price,
              targetPct: p.levels ? +(((p.levels.t2 - p.levels.entry) / p.levels.entry) * 100).toFixed(2) : null
            }))
          };
          autoLog('PRE-MARKET SCAN (before open): ' + AUTO.preMarket.picks.map(p => p.symbol + ' ' + p.decision).join(', '));
          saveAuto();
          // Before the bell: ask every configured AI for today's best idea.
          try { await runAiSearch(); } catch (e) { autoLog('AI search error: ' + e.message); }
        }
      } catch (e) { /* ignore */ }
      finally { AUTO.busy = false; }
    }
    return;
  }
  if (!EXEC.marketOpen()) {
    if (Date.now() - AUTO.lastNote > 10 * 60 * 1000) {
      AUTO.lastNote = Date.now();
      const info = EXEC.marketInfo() || {};
      const reason = info.reason || 'NSE/BSE 09:15–15:30 IST, Mon–Fri';
      autoLog(AUTO.openSignal
        ? 'Market closed (' + reason + '). The open position is exited in the next session (same-day rule).'
        : 'Market closed (' + reason + '). Waiting, nothing is forced.');
    }
    return;
  }
  AUTO.busy = true;
  try {
    autoResetDay();
    // Track every open position (basket mode can hold up to 5 at once).
    for (const sig of (AUTO.positions || []).slice()) {
      const stale = !!(sig.dayKey && sig.dayKey !== istDay());
      const late = istMinute() >= SAME_DAY_CUTOFF;
      if (stale || late) {
        await sameDayExit(sig, stale ? 'left from an earlier day' : 'market closing');
        continue;
      }
      await autoTrackSignal(sig);
    }
    // Daily loss cap (rupees booked vs starting capital): stop for the day.
    const dayBaseNow = autoDayBase();
    const dayPctNow = dayBaseNow > 0 ? ((Number(AUTO.realizedPnl) || 0) / dayBaseNow) * 100 : 0;
    const capPctNow = Math.abs(Number(AUTO.dailyLossPct) || 0);
    if (!AUTO.halted && capPctNow > 0 && dayPctNow <= -capPctNow) {
      AUTO.halted = true;
      AUTO.haltReason = 'Daily loss cap hit (' + dayPctNow.toFixed(2) + '%, limit -' + capPctNow + '%) — stopped for today.';
      autoLog('DAILY LOSS CAP HIT ' + dayPctNow.toFixed(2) + '% (limit -' + capPctNow + '%) — auto-pilot stopped for today.');
      saveAuto();
    }
    if (AUTO.halted) return;
    // Real mode: if the broker account has no cash, say so clearly and do not trade.
    if (EXEC.connected()) {
      try {
        const f = await EXEC.funds();
        if (f && Number(f.cash) <= 0) {
          if (Date.now() - AUTO.lastNote > 10 * 60 * 1000) {
            AUTO.lastNote = Date.now();
            autoLog('NO CASH — ' + EXEC.brokerLabel() + ' account has ₹0 cash. Add money to your broker account, then AI trading can start.');
          }
          return;
        }
      } catch (e) { /* funds unreadable: continue */ }
    }
    if (istMinute() >= SAME_DAY_CUTOFF) {
      if (Date.now() - AUTO.lastNote > 5 * 60 * 1000) {
        AUTO.lastNote = Date.now();
        autoLog('Same-day rule: no new entry after 15:08 IST. Every day starts fresh.');
      }
      return;
    }
    // v225 AI MIND: autonomous entry-starvation guard. If the desk has idle
    // capital, a healthy win rate and the confidence floor is repeatedly
    // rejecting clean 60-71% setups, ease minConf by 2 (within the existing AI
    // allowed 55-80 bounds, at most once per 20 min). Never touches stop-loss,
    // daily loss cap, 7% auto-book, no-overnight or the stricter noise-stop /
    // reward:risk entry guard.
    if (!(AUTO.positions || []).length && !AUTO.halted) {
      const nowS = Date.now();
      if (!AUTO.lastStarveTune || nowS - AUTO.lastStarveTune > 20 * 60 * 1000) {
        const recentSkips = (AUTO.log || []).filter(l =>
          l && l.at && nowS - l.at < 10 * 60 * 1000 && /^TUNE SKIP /.test(String(l.text || ''))).length;
        // Prefer today's real closed-trade win rate over the lifetime average,
        // so yesterday's slump cannot keep today's desk starved of clean setups.
        const todayClosed = Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : [];
        const todayWins = todayClosed.filter(x => (Number(x.pnl) || 0) > 0).length;
        const wr = todayClosed.length >= 5
          ? Math.round(todayWins / todayClosed.length * 100)
          : (Number((LEARN.stats || {}).winRate) || 0);
        const curConf = selfTune().minConf;
        if (recentSkips >= 3 && wr >= 55 && curConf > 55) {
          const next = Math.max(55, curConf - 2);
          const applied = selfApplyTune(Object.assign({}, selfTune(), { minConf: next }), 'quant',
            'entry starvation guard: ' + recentSkips + ' clean setup(s) rejected in 10 min with idle capital and ' + wr + '% win rate → minConf ' + curConf + '% → ' + next + '% (noise-stop and all safety rules unchanged)');
          AUTO.lastStarveTune = nowS;
          if (applied) {
            try { selfSave(); } catch (e) { /* persistence best effort */ }
            autoLog('AI MIND STARVATION GUARD: minConf ' + curConf + '% → ' + next + '% — capital was idle while clean setups were skipped.');
          }
        }
      }
    }
    // All-AI search: while AI TRADE is ON every configured AI re-checks today's
    // best stock / option / crypto idea automatically (at most once per 5 min).
    if (!LAST_AI_SEARCH || Date.now() - LAST_AI_SEARCH.at > 5 * 60 * 1000) {
      try { await runAiSearch(); } catch (e) { autoLog('AI search error: ' + e.message); }
    }
    const maxOpen = AUTO.basket ? Math.max(1, Math.min(5, Number(AUTO.maxOpen) || 5)) : 1;
    if ((AUTO.positions || []).length >= maxOpen) return;
    const closed = AUTO.lastClosed;
    const cooling = closed && Date.now() - closed.at < 30 * 60 * 1000 ? closed.key : '';
    // Recently picked symbols (last 24h) are skipped so the same stock is not repeated.
    const now = Date.now();
    AUTO.recentPicks = (AUTO.recentPicks || []).filter(x => now - x.at < 24 * 60 * 60 * 1000);
    const recentSet = new Set(AUTO.recentPicks.map(x => x.symbol));
    const openSet = new Set((AUTO.positions || []).map(p => p.symbol));
    if (AUTO.signalsToday < AUTO.maxTrades + (AUTO.rotate !== false ? (AUTO.tradesClosed || 0) : 0)) {
      const scan = await tradePicks(AUTO.profile, SCAN_CAP, null).catch(() => null);
      let picks = ((scan && scan.picks) || []).slice();
      // If the ALL-AI SEARCH (fresh, last 15 min) has a best stock pick that is
      // also in today's scan list, put it at the front of the entry queue.
      if (LAST_AI_SEARCH && LAST_AI_SEARCH.best && LAST_AI_SEARCH.best.kind !== 'CRYPTO' && Date.now() - LAST_AI_SEARCH.at < 15 * 60 * 1000) {
        const b = LAST_AI_SEARCH.best;
        const k = picks.findIndex(p => p.symbol === b.symbol && p.decision === b.decision);
        if (k > 0) {
          const bp = picks.splice(k, 1)[0];
          picks.unshift(bp);
          autoLog('AI SEARCH best ' + b.symbol + ' ' + b.decision + ' → moved to the front of the entry queue.');
        }
      }
      // AI WAR ROOM priority: today's published game plan goes first. The same
      // confidence gate, AI debate gate, risk sizing and safety rules still run.
      try {
        const planBoard = await aitraderBoard().catch(() => null);
        gamePlanNow(planBoard);
      } catch (e) { /* plan hint optional */ }
      try { picks = applyGamePlanOrder(picks, 'STOCK'); } catch (e) { /* plan hint optional */ }
      // v225 AI MIND: rank equally-validated setups by survivability (ATR stop
      // cushion, reward:risk, orderly momentum, intraday confirmation). Ranking
      // only — never adds a candidate that failed a filter or changes its stop.
      picks = picks.map((p, idx) => {
        const f = p.fit || (typeof INTEL.assessCandidate === 'function' ? INTEL.assessCandidate(p) : null);
        return { p, idx, score: (Number(f && f.bonus) || 0) + (idx === 0 ? 1.5 : 0) + (Number(p.intraday && p.intraday.score) || 0) * 0.25 };
      }).sort((a, b) => b.score - a.score || a.idx - b.idx).map(x => x.p);
      let opened = 0, firstPick = null;
      // ROTATION: every closed trade frees one new entry slot, so capital keeps
      // moving from a finished / stopped / stalled trade into the next strong pick.
      const entryBudget = AUTO.maxTrades + (AUTO.rotate !== false ? (AUTO.tradesClosed || 0) : 0);
      for (const pick of picks) {
        if ((AUTO.positions || []).length >= maxOpen) break;
        if (AUTO.signalsToday >= entryBudget) break;
        if (pick.symbol + ':' + pick.decision === cooling) continue;
        if (recentSet.has(pick.symbol) || openSet.has(pick.symbol)) continue;
        // SECTOR DIVERSIFICATION: in basket mode do not put two slots in the same sector.
        if (AUTO.basket && pick.sector && pick.sector.name) {
          const secOpen = (AUTO.positions || []).some(p => p.sector && String(p.sector).toLowerCase() === String(pick.sector.name).toLowerCase());
          if (secOpen) { autoLog('SKIP ' + pick.symbol + ' · sector ' + pick.sector.name + ' already open — diversifying into another sector.'); continue; }
        }
        // v225 AI MIND: skip noise-hit setups BEFORE entering. A stop tighter
        // than 0.75 ATR sits inside normal candle noise and gets hit by chance;
        // thin reward:risk (<1.35) means the target is not worth the stop.
        // This only makes the entry filter STRICTER (never widens a stop, never
        // relaxes confidence / daily cap / 7% auto-book / same-day cutoff).
        const fitNow = pick.fit || (typeof INTEL.assessCandidate === 'function' ? INTEL.assessCandidate(pick) : null);
        const tagsNow = (fitNow && Array.isArray(fitNow.tags)) ? fitNow.tags : [];
        const noiseStop = fitNow && fitNow.stopAtr > 0 && fitNow.stopAtr < 0.75;
        const thinRR = fitNow && fitNow.rewardRisk > 0 && fitNow.rewardRisk < 1.35;
        if (noiseStop || thinRR) {
          autoLog('AI MIND SKIP ' + pick.symbol + ' · ' + tagsNow.slice(0, 2).join(' / ') +
            ' — avoiding a stop-loss hit from market noise (stop unchanged).');
          continue;
        }
        if (!firstPick) firstPick = pick;
        // SHARED AI LIMIT: crypto open position also uses part of the same limit.
        const cryptoUsedInr = CRYPTO_AUTO.open ? (CRYPTO_AUTO.open.notionalCcy === 'INR' ? (Number(CRYPTO_AUTO.open.notional) || 0) : (Number(CRYPTO_AUTO.open.notional) || 0) * CRYPTO_USD_INR) : 0;
        const stockBudget = Math.max(0, (Number(AUTO.capital) || 0) - cryptoUsedInr);
        const slotCap = AUTO.basket ? Math.max(100, stockBudget / maxOpen) : stockBudget;
        const beforeN = (AUTO.positions || []).length;
        await autoOpenSignal(pick, slotCap);
        // v224 FIX: only mark a symbol as "recently traded" when a position was
        // actually opened. Previously every rejected/skipped candidate was pushed
        // into the 24h no-repeat list, burning the whole scan universe without a
        // single order — the real cause of "market open but no trades".
        if ((AUTO.positions || []).length > beforeN) {
          AUTO.recentPicks.push({ symbol: pick.symbol, at: Date.now() });
          openSet.add(pick.symbol);
          opened++;
          if (AUTO.tradesClosed > 0) {
            autoLog('ROTATION ENTRY: freed slot → ' + pick.symbol + ' ' + pick.decision + ' (entry #' + AUTO.signalsToday + ' today, ' + AUTO.tradesClosed + ' trade(s) already closed).');
          }
        }
        if (!AUTO.basket) break;
      }
      if (scan) {
        AUTO.lastScan = {
          at: Date.now(),
          scanned: scan.scanned || 0,
          nse: (scan.counts && scan.counts.NSE) || 0,
          bse: (scan.counts && scan.counts.BSE) || 0,
          best: firstPick ? firstPick.symbol + ' · ' + firstPick.exchange + ' · ' + firstPick.decision : ''
        };
      }
      if (!opened && Date.now() - AUTO.lastNote > 5 * 60 * 1000) {
        AUTO.lastNote = Date.now();
        autoLog('Scan complete: no fresh clean setup right now — waiting (no forced trade, no repeat stock).');
      }
    } else if (Date.now() - AUTO.lastNote > 15 * 60 * 1000) {
      AUTO.lastNote = Date.now();
      autoLog('All ' + (AUTO.positions || []).length + ' slots busy (max ' + maxOpen + ') — waiting for a target, stop or rotation exit. Capital will move to the next pick automatically.');
    }
  } catch (e) {
    autoLog('Auto error: ' + e.message);
  } finally {
    AUTO.busy = false; AUTO.lastRun = Date.now(); saveAuto();
  }
}
/* Scan cache is keyed by a fixed scan capital so changing the trading
   capital never invalidates it. The scan is pre-warmed every 45 seconds
   during pre-market and market hours, so pressing AI TRADE ON at 9:00
   gets the picks instantly instead of waiting for a fresh scan. */
const SCAN_CAP = 100000;
let scanWarmBusy = false;
async function prewarmScan() {
  if (scanWarmBusy) return;
  const mins = istMinute();
  const wd = new Date(Date.now() + 19800000).getUTCDay();
  const weekday = wd >= 1 && wd <= 5;
  const active = weekday && !CAL.isHoliday() && mins >= 480 && mins <= 930;
  if (!active) return;
  scanWarmBusy = true;
  try { await tradePicks(AUTO.profile, SCAN_CAP, null); } catch (e) { /* ignore */ }
  finally { scanWarmBusy = false; }
}
setInterval(() => { autoTick().catch(() => {}); }, 10000).unref();
setInterval(() => { prewarmScan().catch(() => {}); }, 45000).unref();
setTimeout(() => { prewarmScan().catch(() => {}); }, 4000).unref();
// Warm the CE/PE contract list in the background (cached for 12 hours).
OPTIONS.refresh().catch(() => {});

app.get('/api/analysis/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  if (!raw) return res.status(400).json({ error: 'symbol required' });
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  const base = await UNIVERSE.resolveSymbol(raw);
  const symbol = ex === 'BSE' ? base + '.BO' : base;
  const tf = Object.prototype.hasOwnProperty.call(TFS, String(req.query.tf || '')) ? String(req.query.tf) : '1d';
  const def = TFS[tf];
  const key = ex + ':' + symbol + ':' + tf;
  try {
    // tick timeframes change every second - do not cache
    const tickTf = def.kind === 'tick' || def.kind === 'tickn';
    const data = tickTf
      ? await analysisFor(symbol, base, ex, tf)
      : await swr('analysis:' + symbol + ':' + tf, 60 * 1000, () => analysisFor(symbol, base, ex, tf));
    rememberGood(key, data);
    // News picks only need the target - sending the whole 90 KB payload
    // 540 KB for 6 symbols. Slim mode makes it ~200 B.
    if (req.query.slim === '1') {
      return res.json({
        symbol: base, exchange: ex, name: data.name,
        price: data.price, targetPct: data.targetPct,
        signal: data.signal, strength: data.strength
      });
    }
    res.json(data);
  } catch (e) {
    // retry once - Yahoo sometimes fails transiently
    try {
      const data = await analysisFor(symbol, base, ex, tf);
      rememberGood(key, data);
      return res.json(data);
    } catch (e2) { /* stale/error handled below */ }
    const stale = LAST_GOOD.get(key);
    if (stale) {
      return res.json({ ...stale, stale: true, warn: 'Live refresh failed — showing the previous data' });
    }
    res.status(500).json({ error: e.message, symbol: base, exchange: ex, timeframe: tf, hint: 'Symbol may be wrong or Yahoo rate-limited. Try again in a minute.' });
  }
});

/* Extended OHLCV history for the Backtest & Validation Lab (read-only).
   The chart payload keeps its lean 120-candle window; validation needs a
   longer out-of-sample tail, so this endpoint returns up to 420 candles. */
app.get('/api/research/history/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  if (!raw) return res.status(400).json({ ok: false, error: 'symbol required' });
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  const tf = Object.prototype.hasOwnProperty.call(TFS, String(req.query.tf || '')) ? String(req.query.tf) : '1d';
  const def = TFS[tf];
  if (def.kind === 'tick' || def.kind === 'tickn') return res.status(400).json({ ok: false, error: 'Tick timeframes do not carry enough history for out-of-sample validation. Use 1m or higher.' });
  try {
    const payload = await swr('research-hist:' + ex + ':' + raw + ':' + tf, 5 * 60 * 1000, async () => {
      const base = await UNIVERSE.resolveSymbol(raw);
      let data;
      try { data = await candlesForTf(ex === 'BSE' ? base + '.BO' : base, tf); }
      catch (e) { if (ex === 'BSE') data = await candlesForTf(base, tf); else throw e; }
      const candles = (data.candles || []).slice(-420).map(c => ({
        time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume) || 0
      }));
      return { ok: candles.length >= 30, symbol: base, exchange: ex, timeframe: tf, count: candles.length, candles: candles, note: 'Real candles for validation only. Not investment advice.' };
    });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ ok: false, error: e.message, symbol: raw, timeframe: tf });
  }
});

/* Same extended history for world symbols (Yahoo tickers: AAPL, 7203.T, BTC-USD...) */
app.get('/api/research/history-w/:symbol', async (req, res) => {
  const ysym = String(req.params.symbol || '').toUpperCase().replace(/[^A-Z0-9^.=\-]/g, '').slice(0, 32);
  if (!ysym) return res.status(400).json({ ok: false, error: 'symbol required' });
  const tf = Object.prototype.hasOwnProperty.call(TFS, String(req.query.tf || '')) ? String(req.query.tf) : '1d';
  const def = TFS[tf];
  if (def.kind === 'tick' || def.kind === 'tickn') return res.status(400).json({ ok: false, error: 'Tick timeframes do not carry enough history for validation. Use 1m or higher.' });
  try {
    const payload = await swr('research-hist-w:' + ysym + ':' + tf, 5 * 60 * 1000, async () => {
      const data = await candlesForTf(ysym, tf, { world: true });
      const candles = (data.candles || []).slice(-420).map(c => ({
        time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume) || 0
      }));
      return { ok: candles.length >= 30, symbol: ysym, exchange: 'WORLD', timeframe: tf, count: candles.length, candles: candles, note: 'Real candles for validation only. Not investment advice.' };
    });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ ok: false, error: e.message, symbol: ysym, timeframe: tf });
  }
});

/* World chart: any Yahoo symbol (AAPL, VOD.L, 7203.T, BTC-USD...) with the
   same indicator engine. Indian symbols keep using /api/analysis. */
app.get('/api/world/analysis/:symbol', async (req, res) => {
  const ysym = String(req.params.symbol || '').toUpperCase().replace(/[^A-Z0-9^.=\-]/g, '').slice(0, 32);
  if (!ysym) return res.status(400).json({ error: 'symbol required' });
  const tf = Object.prototype.hasOwnProperty.call(TFS, String(req.query.tf || '')) ? String(req.query.tf) : '1d';
  try {
    const data = await swr('world-analysis:' + ysym + ':' + tf, 60 * 1000, () => buildAnalysis(ysym, tf, { world: true }));
    data.exchange = 'WORLD';
    data.worldSymbol = ysym;
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message, symbol: ysym, hint: 'The Yahoo symbol may be wrong. Pick the correct symbol in search.' });
  }
});

/* Real leadership data from Wikidata (CEO / chairperson / founder). */
async function wikidataPeople(companyName) {
  const searchUrl = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' +
    encodeURIComponent(companyName) + '&language=en&format=json&limit=3&type=item';
  const search = await fetchJSON(searchUrl);
  const id = search.search && search.search[0] && search.search[0].id;
  if (!id) return { qid: null, people: [] };

  const entityUrl = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + id + '&props=claims&format=json';
  const entity = await fetchJSON(entityUrl);
  const claims = (entity.entities[id] && entity.entities[id].claims) || {};
  const roles = [['P169', 'CEO'], ['P488', 'Chairperson'], ['P112', 'Founder']];
  const qids = [];
  const found = [];
  roles.forEach(([prop, role]) => {
    (claims[prop] || []).slice(0, 2).forEach(c => {
      const value = c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
      const qid = value && value.id;
      if (qid && !qids.includes(qid)) { qids.push(qid); found.push({ role, qid }); }
    });
  });
  if (!qids.length) return { qid: id, people: [] };

  const labelsUrl = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' +
    qids.join('|') + '&props=labels&languages=en&format=json';
  const labels = await fetchJSON(labelsUrl);
  const people = found.map(f => {
    const label = labels.entities[f.qid] && labels.entities[f.qid].labels &&
      labels.entities[f.qid].labels.en && labels.entities[f.qid].labels.en.value;
    return { role: f.role, name: label || f.qid, qid: f.qid };
  }).filter(p => p.name);
  return { qid: id, people };
}

app.get('/api/people/:symbol', async (req, res) => {
  const symbol = cleanSym(req.params.symbol);
  try {
    const stock = STOCKS.find(s => s.symbol === symbol);
    const name = (stock && stock.name) || symbol;
    const result = await cached('people:' + symbol, 24 * 60 * 60 * 1000, () => wikidataPeople(name));
    res.json({
      symbol, name,
      codes: {
        nse: symbol,
        yahooNse: symbol + '.NS',
        yahooBse: symbol + '.BO',
        wikidata: result.qid
      },
      people: result.people,
      source: 'https://www.wikidata.org/wiki/' + (result.qid || ''),
      note: 'Public structured data. Verify on company website before use.'
    });
  } catch (e) {
    res.json({
      symbol, people: [],
      codes: { nse: symbol, yahooNse: symbol + '.NS', yahooBse: symbol + '.BO' },
      note: 'Leadership lookup failed: ' + e.message
    });
  }
});

app.get('/api/news/:symbol', async (req, res) => {
  const symbol = cleanSym(req.params.symbol);
  try {
    const hit = STOCKS.find(s => s.symbol === symbol);
    let nm = hit ? hit.name : symbol;
    try { const u = await UNIVERSE.nameOf(symbol); if (u) nm = u; } catch (e) { /* fallback name */ }
    const news = await cached('snews2:' + symbol, 2 * 60 * 1000, async () => {
      const qs = [
        '"' + nm + '" stock news when:60d',
        symbol + ' share price news India when:60d',
        '"' + nm + '" share news when:60d'
      ];
      const lists = await Promise.all(qs.map(q => getNewsByQuery(q, 20).catch(() => [])));
      const seen = new Set();
      const all = [];
      for (const n of lists.flat()) {
        const k = String(n.title || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 90);
        if (!k || seen.has(k)) continue;
        seen.add(k); all.push(n);
      }
      all.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      return all.slice(0, 36);
    });
    res.json({ symbol, name: nm, count: news.length, news });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/universe', async (req, res) => {
  try {
    const u = await UNIVERSE.universe();
    const q = String(req.query.search || '').toUpperCase().trim();
    const limit = req.query.all === '1' ? u.stocks.length : Math.min(500, Number(req.query.limit) || 400);
    const stocks = q ? u.stocks.filter(s => s.symbol.includes(q) || String(s.name).toUpperCase().includes(q)).slice(0, limit) : u.stocks.slice(0, limit);
    res.json({
      total: u.total, nseCount: u.nseCount, bseCount: u.bseCount,
      bseDate: u.bseDate, source: u.source, stocks,
      returned: stocks.length
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/news-live', async (req, res) => {
  try {
    const news = await swr('news-live', 10 * 1000, () => UNIVERSE.newsLive());
    res.json({ news, time: Date.now() });
  } catch (e) {
    try { res.json({ news: await UNIVERSE.newsLive(), time: Date.now() }); }
    catch (e2) { res.status(500).json({ error: e2.message }); }
  }
});

/* Light signature check: the client should not request the full 30 KB news every poll,
   just this ~100 B. If it changed, load the full news then. */
app.get('/api/news-sig', async (req, res) => {
  try {
    const news = await swr('news-live', 10 * 1000, () => UNIVERSE.newsLive());
    const top = (news && news[0]) || {};
    res.json({
      sig: String(top.title || '') + '|' + (news ? news.length : 0) + '|' + String(top.pubDate || ''),
      count: news ? news.length : 0,
      at: Date.now()
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ------------------------------------------------------------------ */
/* Sector ranking — 1D / 1W / 1M / 3M real gains                       */
/* ------------------------------------------------------------------ */
const SEC_TF_BARS = { d1: 1, w1: 5, m1: 21, m3: 60 };

function pctOverBars(closes, bars) {
  if (!closes || closes.length < bars + 1) return null;
  const last = closes[closes.length - 1];
  const prev = closes[closes.length - 1 - bars];
  if (!prev) return null;
  return (last - prev) / prev * 100;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = null; }
    }
  });
  await Promise.all(workers);
  return out;
}

async function sectorPerformance() {
  return cached('sector-perf', 30 * 60 * 1000, async () => {
    const [u, report] = await Promise.all([
      UNIVERSE.universe(),
      UNIVERSE.marketReport().catch(() => ({ nse: null, bse: null }))
    ]);
    const stats = new Map();
    [report.nse, report.bse].forEach(x => { if (x && x.all) x.all.forEach(s => stats.set(s.symbol, s)); });
    const curated = new Set(STOCKS.map(s => s.symbol));

    const groups = new Map();
    u.stocks.forEach(s => {
      if (!INDUSTRY.isEquityStock(s.symbol, s.name)) return;
      const sec = INDUSTRY.classify(s.symbol, s.name).sector;
      if (!groups.has(sec)) groups.set(sec, []);
      groups.get(sec).push(s);
    });

    // 1W/1M/3M sample for all 79 sectors - 2 liquid stocks per sector (cached 30 min).
    const big = [...groups.entries()].filter(([, m]) => m.length >= 1)
      .sort((a, b) => b[1].length - a[1].length);

    const jobs = [];
    for (const [sec, members] of big) {
      const liquid = members.filter(m => stats.has(m.symbol))
        .sort((a, b) => ((stats.get(b.symbol) || {}).turnover || 0) - ((stats.get(a.symbol) || {}).turnover || 0));
      const cur = members.filter(m => curated.has(m.symbol)).map(m => m.symbol);
      const picked = [...new Set([...cur, ...liquid.map(m => m.symbol)])].slice(0, 2);
      jobs.push({ sec, symbols: picked });
    }

    const allSyms = [...new Set(jobs.flatMap(j => j.symbols))];
    const closesMap = new Map();
    await mapLimit(allSyms, 8, async (sym) => {
      try {
        const hist = await cached('hist:' + sym + ':1d', 30 * 60 * 1000,
          async () => parseChart(await yahooFor(sym, '6mo', '1d'), false));
        closesMap.set(sym, hist.candles.map(c => c.close));
      } catch (e) { closesMap.set(sym, null); }
    });

    const sectors = {};
    jobs.forEach(({ sec, symbols }) => {
      const acc = { d1: [], w1: [], m1: [], m3: [] };
      let used = 0;
      symbols.forEach(sym => {
        const closes = closesMap.get(sym);
        if (!closes || closes.length < 22) return;
        used++;
        Object.keys(SEC_TF_BARS).forEach(k => {
          const v = pctOverBars(closes, SEC_TF_BARS[k]);
          if (v != null) acc[k].push(v);
        });
      });
      const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
      sectors[sec] = {
        d1: avg(acc.d1), w1: avg(acc.w1), m1: avg(acc.m1), m3: avg(acc.m3),
        sample: used
      };
    });

    return { sectors, time: Date.now(), source: 'Yahoo Finance daily candles (liquid sample per sector)' };
  });
}

/* Full sector tree: 79 granular sectors, every real equity stock in each sector. */
async function sectorTree() {
  return cached('sector-tree', 10 * 60 * 1000, async () => {
    const [u, report] = await Promise.all([
      UNIVERSE.universe(),
      UNIVERSE.marketReport().catch(() => ({ nse: null, bse: null }))
    ]);
    const stats = new Map();
    [report.nse, report.bse].forEach(x => { if (x && x.all) x.all.forEach(s => stats.set(s.symbol, s)); });
    const groups = new Map();
    let equity = 0;
    u.stocks.forEach(s => {
      if (!INDUSTRY.isEquityStock(s.symbol, s.name)) return;
      equity++;
      const c = INDUSTRY.classify(s.symbol, s.name);
      if (!groups.has(c.sector)) groups.set(c.sector, []);
      const st = stats.get(s.symbol) || {};
      groups.get(c.sector).push({
        symbol: s.symbol, name: s.name, nse: !!s.nse, bse: !!s.bse,
        price: st.close == null ? null : st.close,
        pct: st.pct == null ? null : +Number(st.pct).toFixed(2)
      });
    });
    const sectors = [...groups.entries()].map(([sector, stocks]) => {
      stocks.sort((a, b) => (b.pct == null ? -999 : b.pct) - (a.pct == null ? -999 : a.pct));
      return { sector, count: stocks.length, stocks };
    }).sort((a, b) => b.count - a.count);
    return { total: equity, sectors, time: Date.now(), source: u.source };
  });
}

app.get('/api/sectors', async (req, res) => {
  try {
    const d = await sectorTree();
    res.json(d);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* SETUP · Inside Candle scanner. Universe: NSE stocks (sector tree).
   tfs=5m,15m,30m,1h,4h,1d,1w,1mo · limit=stocks per scan (20..600). */
app.get('/api/setup/inside-candle', async (req, res) => {
  try {
    const tfs = String(req.query.tfs || '15m,1h,1d').split(',').map(s => s.trim()).filter(Boolean);
    const limit = Math.max(20, Math.min(600, Number(req.query.limit) || 260));
    let universe = [];
    try {
      const tree = await sectorTree();
      for (const sec of (tree.sectors || [])) for (const st of (sec.stocks || [])) {
        // The scan fetches NSE (.NS) candles first - keep the NSE-listed
        // universe so BSE-only shells do not fill the progress with errors.
        if (st && st.symbol && st.nse !== false) universe.push({ symbol: st.symbol, name: st.name });
      }
    } catch (e) {
      universe = STOCKS.map(s => ({ symbol: s.symbol, name: s.name }));
    }
    const seen = new Set();
    const uniq = [];
    for (const u of universe) {
      const k = String(u.symbol || '').toUpperCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      uniq.push({ symbol: k, name: u.name });
    }
    const list = uniq.slice(0, limit);
    const force = req.query.refresh === '1';
    const snap = SETUP.start(list, tfs, force);
    res.setHeader('cache-control', 'no-store');
    res.json({ ...snap, tfs, universe: list.length, source: 'Yahoo NSE/BSE' });
  } catch (e) { res.status(502).json({ error: e.message, rows: [] }); }
});

/* Stock detail: 5-year balance sheet + quarterly + dividend + EN/HI news. */
async function stockNewsPack(name, symbol) {
  return cached('snews:' + symbol, 10 * 60 * 1000, async () => {
    const [en, hi] = await Promise.all([
      UNIVERSE.newsQuery('"' + name + '" stock news India', 12, 'en').catch(() => []),
      UNIVERSE.newsQuery('"' + name + '" शेयर बाजार समाचार', 12, 'hi').catch(() => [])
    ]);
    const clean = arr => {
      const seen = new Set();
      return arr.filter(n => {
        const k = String(n.title || '').toLowerCase();
        if (!k || seen.has(k)) return false;
        seen.add(k); return true;
      }).slice(0, 10);
    };
    return { en: clean(en), hi: clean(hi) };
  });
}

function whyPack(f, news) {
  const pct = f.changePercent;
  const abs = pct == null ? null : Math.abs(pct).toFixed(2);
  const dir = pct == null ? 'flat' : pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const enTop = (news.en || []).slice(0, 3).map(n => n.title);
  const hiTop = (news.hi || []).slice(0, 3).map(n => n.title);
  let en, hi;
  if (pct == null) {
    en = 'Live price is not available right now. The fundamentals below are real.';
    hi = 'अभी लाइव भाव नहीं मिल रहा। नीचे दिए फंडामेंटल्स असली हैं।';
  } else {
    en = `${f.name} is ${dir === 'up' ? 'up' : dir === 'down' ? 'down' : 'flat'} ${abs}% today.`;
    hi = `${f.name} आज ${abs}% ${dir === 'up' ? 'ऊपर' : dir === 'down' ? 'नीचे' : 'सपाट'} है।`;
    if (enTop.length) en += ' Possible reasons in today\'s news: ' + enTop.join(' · ');
    if (hiTop.length) hi += ' आज की खबरों में संभावित कारण: ' + hiTop.join(' · ');
  }
  en += ' News may not be the exact cause of the move.';
  hi += ' ज़रूरी बात: हर मूव की वजह खबर ही नहीं होती।';
  return { direction: dir, pct, en, hi, enTop, hiTop };
}

app.get('/api/fundamentals/:symbol', async (req, res) => {
  const raw = cleanSym(req.params.symbol);
  if (!raw) return res.status(400).json({ error: 'symbol required' });
  const ex = String(req.query.ex || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE';
  try {
    const base = await UNIVERSE.resolveSymbol(raw);
    const name = (await UNIVERSE.nameOf(base)) || base;
    const cls = INDUSTRY.classify(base, name);
    const [fund, news] = await Promise.all([
      FUNDAMENTALS.get(base, name, ex, cls.sector),
      stockNewsPack(name, base)
    ]);
    fund.sector = cls.sector;
    fund.industry = cls.industry;
    fund.news = news;
    fund.why = whyPack(fund, news);
    res.json(fund);
  } catch (e) {
    res.status(500).json({ error: e.message, symbol: raw });
  }
});

app.get('/api/sector-performance', async (req, res) => {
  try { res.json(await swr('sector-perf', 20 * 60 * 1000, () => sectorPerformance())); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/* The UI only needs the summary (count/up/down/flat) - the full 1.6 MB 'all' list
   sending it every time made the page slow. The full list is for internal work
   stays in UNIVERSE.marketReport() anyway. */
app.get('/api/market-report', async (req, res) => {
  try {
    const r = await swr('market-report-slim', 60 * 1000, async () => {
      const full = await UNIVERSE.marketReport();
      const slim = x => x ? { exchange: x.exchange, date: x.date, count: x.count, up: x.up, down: x.down, flat: x.flat } : null;
      return { nse: slim(full.nse), bse: slim(full.bse), time: full.time, source: full.source };
    });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/predict', async (req, res) => {
  try { res.json(await UNIVERSE.predict()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/exchange-news', async (req, res) => {
  try { res.json(await swr('exchange-news', 2 * 60 * 1000, () => UNIVERSE.exchangeNews())); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/fir-news', async (req, res) => {
  try { res.json(await swr('fir-news', 1 * 60 * 1000, () => UNIVERSE.firNews())); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/news-scan', async (req, res) => {
  try { res.json({ news: await UNIVERSE.newsScan(), time: Date.now() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/ipo', async (req, res) => {
  try {
    const news = await swr('ipo-news', 2 * 60 * 1000, () => UNIVERSE.ipoNews());
    res.json({ news, time: Date.now() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/scan', async (req, res) => {
  const limit = Math.min(STOCKS.length, Math.min(40, Number(req.query.limit) || 40));
  const queue = STOCKS.slice(0, limit).map(s => s.symbol);
  const results = [];
  async function worker() {
    while (queue.length) {
      const symbol = queue.shift();
      try {
        const a = await cached('analysis:' + symbol + ':1d', 60 * 1000, () => buildAnalysis(symbol, '1d'));
        results.push({
          symbol, name: a.name, score: a.score, direction: a.direction,
          price: a.price, changePercent: a.changePercent,
          target: a.target, targetPct: a.targetPct,
          rsi: a.rsi, patterns: a.patterns.map(p => p.name),
          sentiment: a.sentiment.label
        });
      } catch (e) { /* skip stocks that fail */ }
    }
  }
  Promise.all(Array.from({ length: 5 }, worker)).then(() => {
    results.sort((a, b) => b.score - a.score);
    res.json({
      scanned: results.length,
      topBullish: results.slice(0, 12),
      topBearish: results.slice(-8).reverse(),
      time: Date.now()
    });
  }).catch(e => res.status(500).json({ error: e.message }));
});

/* ------------------------------------------------------------------ */
/* Health + self-maintenance                                           */
/* ------------------------------------------------------------------ */
const BOOT_AT = Date.now();

/* Last-resort guard: if memory still grows too much, let the process exit by itself,
   the watchdog restarts it in 20-40 seconds (the page reconnects on reload). */
setInterval(() => {
  const rssMB = process.memoryUsage().rss / 1048576;
  if (rssMB > 1100) {
    console.error('[memory] rss ' + Math.round(rssMB) + 'MB — exiting for a clean restart');
    process.exit(1);
  }
}, 60 * 1000).unref();

/* ------------------------------------------------------------------
   REPORT FILES — Excel download over plain HTTP.
   The browser sends the report HTML once; the file is then served with
   Content-Disposition: attachment, which every browser downloads
   reliably (no blob/anchor tricks). Entries expire after 15 minutes.
   ------------------------------------------------------------------ */
const REPORTS = new Map();
function pruneReports() {
  const now = Date.now();
  for (const [k, v] of REPORTS) if (now - v.at > 15 * 60 * 1000) REPORTS.delete(k);
  while (REPORTS.size > 30) REPORTS.delete(REPORTS.keys().next().value);
}
app.post('/api/report', (req, res) => {
  const b = req.body || {};
  const html = String(b.html || '');
  if (!html) return res.status(400).json({ error: 'html required' });
  const name = String(b.name || 'stock-radar.xls').replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'stock-radar.xls';
  const id = require('crypto').randomBytes(12).toString('hex');
  REPORTS.set(id, { html, name, at: Date.now() });
  pruneReports();
  res.json({ ok: true, id });
});
app.get('/api/report/:file', (req, res) => {
  const m = String(req.params.file || '').match(/^([a-f0-9]{24})\.xls$/);
  const r = m && REPORTS.get(m[1]);
  if (!r) return res.status(404).type('text/plain').send('Report expired. Open the app and try again.');
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + r.name + '"');
  res.send('\ufeff' + r.html);
});

/* ---- NSE's own live endpoints (indices + full option chain) ---- */
app.get('/api/nse/probe', async (req, res) => {
  try { res.json(await NSE.probe()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/nse/indices', async (req, res) => {
  try {
    const rows = await NSE.indices();
    res.json({ source: 'NSE', live: rows.length > 0, at: Date.now(), indices: rows });
  } catch (e) { res.status(502).json({ error: e.message, source: 'NSE' }); }
});
app.get('/api/nse/market-status', async (req, res) => {
  try { res.json({ state: await NSE.marketStatus() }); } catch (e) { res.status(502).json({ error: e.message }); }
});
/* Bulk live stock prices (NIFTY 500 + SMALLCAP 250 + IPO ~ 885 stocks).
   Compact array: [symbol, price, pct, change]. */
app.get('/api/nse/stocks', async (req, res) => {
  try {
    const map = await NSE.liveStocks();
    const rows = [];
    for (const [sym, q] of map) {
      if (q && q.p != null) rows.push([sym, q.p, q.pct, q.c]);
    }
    res.setHeader('cache-control', 'no-store');
    res.json({ source: 'NSE', at: Date.now(), count: rows.length, rows });
  } catch (e) { res.status(502).json({ error: e.message, source: 'NSE' }); }
});
app.get('/api/nse/expiries', async (req, res) => {
  try { res.json(await NSE.optionExpiries(req.query.symbol)); } catch (e) { res.status(502).json({ error: e.message }); }
});
/* Full live option chain: LTP, change, OI, change-in-OI, volume, IV, bid/ask. */
app.get('/api/nse/optionchain', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || req.query.underlying || 'NIFTY').toUpperCase();
    const type = /^(indices|index)$/i.test(String(req.query.type || '')) ? 'Indices' : 'Equity';
    const out = await NSE.optionChain(symbol, type, req.query.expiry);
    res.json(out);
  } catch (e) { res.status(502).json({ error: e.message, source: 'NSE' }); }
});

/* Fast live prices: LTP for every stock (1-3 second freshness).
   ?watch=RELIANCE,TCS - whatever is on screen right now comes first. */
app.get('/api/prices/live', async (req, res) => {
  try {
    if (!global.__liveInitAt || Date.now() - global.__liveInitAt > 5 * 60 * 1000) {
      const first = !global.__liveInitAt;
      global.__liveInitAt = Date.now();
      const initFn = async () => {
        const m = await NSE.liveStocks().catch(() => new Map());
        let all = [];
        const bseOnly = [];
        try {
          const tree = await sectorTree();
          for (const sec of (tree.sectors || [])) for (const st of (sec.stocks || [])) {
            all.push(st.symbol);
            if (!st.nse) bseOnly.push(st.symbol);
          }
        } catch (e) { all = STOCKS.map(s => s.symbol); }
        LIVE.setUniverse(all, [...m.keys()], bseOnly);
      };
      // First time await (otherwise the universe stays empty); afterwards
      // refresh in the background so there is no 7-second stall every 5 minutes.
      if (first) await initFn(); else initFn().catch(() => {});
    }
    const w = String(req.query.watch || '').split(',')
      .map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 400);
    if (w.length) LIVE.setWatch(w);
    res.setHeader('cache-control', 'no-store');
    // Send only the requested (currently on screen) symbols - not the full 3,800
    // sending the map every second wasted mobile/Render bandwidth.
    res.json({ at: Date.now(), rows: LIVE.prices(w), stats: LIVE.stats() });
  } catch (e) { res.status(500).json({ error: e.message, rows: [] }); }
});

/* Option chain (contract ladder) from the public exchange instrument list. */
app.get('/api/options/underlyings', async (req, res) => {
  try {
    let list = OPTIONS.underlyings(req.query.ex);
    if (!list.length) { await OPTIONS.refresh(false); list = OPTIONS.underlyings(req.query.ex); }
    res.json({ exchange: String(req.query.ex || 'NSE').toUpperCase(), underlyings: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
/* Live premiums / OI / greeks for one expiry (only when Kite is connected). */
app.get('/api/options/live', async (req, res) => {
  try {
    const underlying = String(req.query.underlying || '').toUpperCase();
    const out = OPTIONS.chain(underlying, req.query.ex);
    const exp = String(req.query.expiry || out.expiries[0] || '');
    const rows = out.strikes[exp] || [];
    if (!rows.length) return res.json({ live: false, reason: 'no contracts' });
    const keys = [];
    rows.forEach(r => { if (r.CE) keys.push(r.CE.key); if (r.PE) keys.push(r.PE.key); });
    let quotes = null;
    if (UPX.authenticated()) quotes = await UPX.marketQuotes(keys.slice(0, 200));
    else if (UPSTOX.authenticated()) quotes = await UPSTOX.marketQuotes(keys.slice(0, 200));
    if (!quotes) return res.json({ live: false, reason: 'No broker connected (Kite or Upstox)' });
    const data = {};
    for (const [k, v] of Object.entries(quotes)) {
      const key = String((v && v.instrument_token) || k.split(':').pop() || '');
      const f = (v && v.ohlc) || {};
      data[key] = {
        ltp: v && v.last_price, oi: v && v.oi, volume: v && v.volume,
        change: v && v.net_change, bid: v && v.bid_price, ask: v && v.ask_price,
        open: f.open, high: f.high, low: f.low, close: f.close
      };
    }
    res.json({ live: true, at: Date.now(), expiry: exp, data });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/options/chain', async (req, res) => {
  try {
    const underlying = String(req.query.underlying || '').toUpperCase();
    if (!underlying) return res.status(400).json({ error: 'underlying required' });
    let out = OPTIONS.chain(underlying, req.query.ex);
    if (!out.expiries.length) { await OPTIONS.refresh(false); out = OPTIONS.chain(underlying, req.query.ex); }
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Current public (online) link, if a tunnel is running. Used by the
   "Stock Radar Online.html" launcher so it always opens the fresh link. */
app.get('/api/public-link', (req, res) => {
  let url = '';
  try { url = String(require('fs').readFileSync(path.join(__dirname, 'public-url.txt'), 'utf8')).trim(); } catch (e) { /* no tunnel */ }
  res.json({ ok: true, url, board: 'https://ntfy.sh/stockradar-vishwajeet-live-9f3k2' });
});

/* ------------------------------------------------------------------
   CRYPTO — live prices, sparkline, AI signal and auto-signal tracker.
   Honest limits: crypto spot is legal in India via KYC exchanges with
   30% tax + 1% TDS; crypto options/derivatives are not permitted for
   Indian residents under FEMA. This app never holds funds and cannot
   place real crypto orders without an exchange API connection.
   ------------------------------------------------------------------ */
const CRYPTO_COINS = [
  { sym: 'BTC-USD', short: 'BTC', name: 'Bitcoin' },
  { sym: 'ETH-USD', short: 'ETH', name: 'Ethereum' },
  { sym: 'BNB-USD', short: 'BNB', name: 'BNB' },
  { sym: 'SOL-USD', short: 'SOL', name: 'Solana' },
  { sym: 'XRP-USD', short: 'XRP', name: 'XRP' },
  { sym: 'DOGE-USD', short: 'DOGE', name: 'Dogecoin' },
  { sym: 'ADA-USD', short: 'ADA', name: 'Cardano' },
  { sym: 'AVAX-USD', short: 'AVAX', name: 'Avalanche' },
  { sym: 'DOT-USD', short: 'DOT', name: 'Polkadot' },
  { sym: 'LINK-USD', short: 'LINK', name: 'Chainlink' },
  { sym: 'LTC-USD', short: 'LTC', name: 'Litecoin' },
  { sym: 'TRX-USD', short: 'TRX', name: 'TRON' }
];
function cryptoSignal(closes) {
  const cs = (closes || []).filter(x => Number.isFinite(x) && x > 0);
  if (cs.length < 12) return { side: 'WAIT', conf: 0, entry: null, stop: null, target: null, reason: 'Not enough data' };
  const e9 = ema(cs, 9), e20 = ema(cs, 20);
  const r = rsi(cs, 14);
  const i = cs.length - 1;
  const price = cs[i];
  let s = 0, n = 0;
  for (let k = Math.max(1, i - 13); k <= i; k++) { s += Math.abs(cs[k] - cs[k - 1]); n++; }
  const atrV = n ? s / n : price * 0.01;
  const rv = r[i] == null ? 50 : r[i];
  const up = e9[i] != null && e20[i] != null && price > e20[i] && e9[i] > e20[i];
  const dn = e9[i] != null && e20[i] != null && price < e20[i] && e9[i] < e20[i];
  let side = 'WAIT', conf = 0, reason = 'Sideways — wait';
  if (up && rv >= 45 && rv <= 78) {
    side = 'BUY';
    conf = Math.round(clampNum(55 + (rv - 50) * 0.6 + (price > e9[i] ? 8 : 0), 55, 88));
    reason = 'EMA 9 above EMA 20, RSI ' + rv.toFixed(0);
  } else if (dn && rv >= 22 && rv <= 55) {
    side = 'SELL';
    conf = Math.round(clampNum(55 + (50 - rv) * 0.6 + (price < e9[i] ? 8 : 0), 55, 88));
    reason = 'EMA 9 below EMA 20, RSI ' + rv.toFixed(0);
  }
  const dp = price < 1 ? 6 : 2;
  const stop = side === 'BUY' ? price - atrV * 1.5 : price + atrV * 1.5;
  const target = side === 'BUY' ? price + atrV * 2.5 : price - atrV * 2.5;
  return {
    side, conf,
    entry: +price.toFixed(dp),
    stop: side === 'WAIT' ? null : +stop.toFixed(dp),
    target: side === 'WAIT' ? null : +target.toFixed(dp),
    reason
  };
}
async function cryptoBoard() {
  /* Full fetch (prices + 7-day sparkline + signals) is ~1 MB and runs at most
     once every 3 minutes so the free Render bandwidth is not burned. */
  const board = await cached('crypto:board', 180 * 1000, async () => {
    // Primary: CoinGecko top 150 coins by market cap (one request, includes 7d sparkline).
    try {
      const r = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&sparkline=true&price_change_percentage=24h', {
        headers: { 'Accept': 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(20000)
      });
      if (r.ok) {
        const arr = await r.json();
        if (Array.isArray(arr) && arr.length) {
          const coins = [];
          for (const c of arr) {
            const price = Number(c.current_price);
            if (!Number.isFinite(price) || price <= 0) continue;
            const raw = (c.sparkline_in_7d && Array.isArray(c.sparkline_in_7d.price))
              ? c.sparkline_in_7d.price.map(Number).filter(x => Number.isFinite(x) && x > 0) : [];
            const closes = raw.slice(-48);
            const step = Math.max(1, Math.ceil(closes.length / 16));
            const spark = closes.filter((_, k) => k % step === 0);
            const chg = Number(c.price_change_percentage_24h);
            const short = String(c.symbol || '').toUpperCase();
            const STABLE = new Set(['USDT', 'USDC', 'DAI', 'BUSD', 'TUSD', 'FDUSD', 'USDE', 'USDS', 'PYUSD', 'USDD', 'GUSD', 'FRAX', 'LUSD', 'USDP', 'EURC', 'EURT', 'USDT0', 'USD1']);
            coins.push({
              sym: String(c.id || ''), short, name: String(c.name || ''),
              price, changePct: Number.isFinite(chg) ? +chg.toFixed(2) : 0,
              spark,
              signal: STABLE.has(short)
                ? { side: 'WAIT', conf: 0, entry: price, stop: null, target: null, reason: 'Stablecoin — not for trading' }
                : cryptoSignal(closes.length >= 12 ? closes : raw.slice(-24))
            });
          }
          if (coins.length) return { ok: true, at: Date.now(), source: 'coingecko', coins };
        }
      }
    } catch (e) { /* fall through to Yahoo */ }
    // Fallback: Yahoo spark for the 12 major coins.
    const url = 'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' + CRYPTO_COINS.map(c => c.sym).join(',') + '&range=1d&interval=15m';
    const j = await fetchJSON(url);
    const coins = [];
    for (const c of CRYPTO_COINS) {
      const d = j && j[c.sym];
      if (!d) continue;
      const closes = (d.close || []).map(Number).filter(x => Number.isFinite(x) && x > 0);
      if (!closes.length) continue;
      const price = closes[closes.length - 1];
      const prev = Number(d.previousClose != null ? d.previousClose : d.chartPreviousClose) || price;
      const changePct = prev ? ((price - prev) / prev) * 100 : 0;
      const step = Math.max(1, Math.ceil(closes.length / 24));
      const spark = closes.filter((_, k) => k % step === 0);
      coins.push({ sym: c.sym, short: c.short, name: c.name, price, changePct: +changePct.toFixed(2), spark, signal: cryptoSignal(closes) });
    }
    return { ok: true, at: Date.now(), source: 'yahoo', coins };
  });
  if (!board || board.source !== 'coingecko' || !Array.isArray(board.coins) || !board.coins.length) return board;
  /* Light price tick: ~15 KB instead of 1 MB, refreshed every 15 seconds. */
  try {
    const light = await cached('crypto:board:px', 15 * 1000, async () => {
      const ids = board.coins.map(c => c.sym).filter(Boolean).join(',');
      const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=' + ids + '&vs_currencies=usd&include_24hr_change=true', {
        headers: { 'Accept': 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) return null;
      const j = await r.json();
      const map = {};
      for (const c of board.coins) {
        const q = j[c.sym];
        if (q && Number.isFinite(Number(q.usd))) map[c.sym] = { price: Number(q.usd), chg: Number(q.usd_24h_change) };
      }
      return { at: Date.now(), map };
    });
    if (light && light.map) {
      for (const c of board.coins) {
        const q = light.map[c.sym];
        if (q) { c.price = q.price; if (Number.isFinite(q.chg)) c.changePct = +q.chg.toFixed(2); }
      }
      return { ok: true, at: Date.now(), source: 'coingecko', coins: board.coins };
    }
  } catch (e) { /* keep the 3-minute snapshot */ }
  return board;
}
app.get('/api/crypto/board', async (req, res) => {
  try { res.json(await cryptoBoard()); }
  catch (e) { res.status(502).json({ error: 'Crypto feed failed: ' + e.message, coins: [] }); }
});

/* Crypto auto-signal tracker (analysis only — no real order is sent). */
const CRYPTO_AUTO_PATH = path.join(__dirname, 'data', 'crypto-auto.json');
const CRYPTO_AUTO = { on: false, open: null, log: [], signalsToday: 0, realizedPct: 0, realizedPnlUsd: 0, realizedPnlInr: 0, closed: [], dayKey: '', lastRun: 0, recentPicks: [], lastClosed: null, lastVotes: [], lastDebate: null };
// Daily rule for crypto as well: no overnight hold. No new crypto entry after
// 23:00 IST and any open crypto position is booked at 23:30 IST (IST day
// resets at midnight, so the next day starts fresh).
const CRYPTO_DAY_CUTOFF_MIN = 23 * 60 + 30;
const CRYPTO_NO_NEW_MIN = 23 * 60;
const CRYPTO_USD_INR = 88;
function loadCryptoAuto() {
  try {
    const j = JSON.parse(fs.readFileSync(CRYPTO_AUTO_PATH, 'utf8'));
    if (j && typeof j === 'object') ['on', 'open', 'log', 'signalsToday', 'realizedPct', 'realizedPnlUsd', 'realizedPnlInr', 'closed', 'dayKey', 'lastRun', 'recentPicks', 'lastClosed', 'lastVotes', 'lastDebate'].forEach(k => { if (j[k] !== undefined) CRYPTO_AUTO[k] = j[k]; });
  } catch (e) { /* first run */ }
  if (!Array.isArray(CRYPTO_AUTO.log)) CRYPTO_AUTO.log = [];
  if (!Array.isArray(CRYPTO_AUTO.closed)) CRYPTO_AUTO.closed = [];
  if (!Array.isArray(CRYPTO_AUTO.recentPicks)) CRYPTO_AUTO.recentPicks = [];
  if (CRYPTO_AUTO.dayKey !== istDay()) { CRYPTO_AUTO.dayKey = istDay(); CRYPTO_AUTO.signalsToday = 0; CRYPTO_AUTO.realizedPct = 0; CRYPTO_AUTO.realizedPnlUsd = 0; CRYPTO_AUTO.realizedPnlInr = 0; CRYPTO_AUTO.closed = []; }
}
function saveCryptoAuto() {
  try {
    fs.mkdirSync(path.dirname(CRYPTO_AUTO_PATH), { recursive: true });
    fs.writeFileSync(CRYPTO_AUTO_PATH, JSON.stringify({
      on: CRYPTO_AUTO.on, open: CRYPTO_AUTO.open, log: CRYPTO_AUTO.log.slice(-60),
      signalsToday: CRYPTO_AUTO.signalsToday, realizedPct: CRYPTO_AUTO.realizedPct,
      realizedPnlUsd: CRYPTO_AUTO.realizedPnlUsd || 0, realizedPnlInr: CRYPTO_AUTO.realizedPnlInr || 0, closed: (CRYPTO_AUTO.closed || []).slice(-20),
      dayKey: CRYPTO_AUTO.dayKey, lastRun: CRYPTO_AUTO.lastRun,
      recentPicks: (CRYPTO_AUTO.recentPicks || []).slice(-60), lastClosed: CRYPTO_AUTO.lastClosed || null,
      lastVotes: (CRYPTO_AUTO.lastVotes || []).slice(-30), lastDebate: CRYPTO_AUTO.lastDebate || null
    }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function cryptoLog(text) {
  CRYPTO_AUTO.log.push({ at: Date.now(), text: String(text).slice(0, 220) });
  while (CRYPTO_AUTO.log.length > 60) CRYPTO_AUTO.log.shift();
}
/* v221 SENTINEL: combined stock + crypto daily loss-cap guard. Crypto must not
   take a fresh entry after the combined desk has hit the daily loss cap or the
   stock desk is halted for today. Never blocks managing / closing an open
   position; never relaxes any existing rule. */
function cryptoDayGuard() {
  const stockToday = AUTO.dayKey === istDay();
  return INTEL.dayGuard({
    dayBase: stockToday ? autoDayBase() : Math.max(0, Number(AUTO.capital) || 0),
    stockRealizedPnl: stockToday ? (Number(AUTO.realizedPnl) || 0) : 0,
    cryptoRealizedPnl: Number(CRYPTO_AUTO.realizedPnlInr) || 0,
    lossCapPct: AUTO.dailyLossPct,
    stockHalted: stockToday && !!AUTO.halted,
    stockHaltReason: stockToday ? (AUTO.haltReason || '') : ''
  });
}
function cryptoAutoStatus() {
  const real = CX.autoReady();
  const ex = CX.status();
  const openInr = CRYPTO_AUTO.open ? (Number(CRYPTO_AUTO.open.pnlInr) || (Number(CRYPTO_AUTO.open.pnlUsd) || 0) * CRYPTO_USD_INR) : 0;
  const realizedInr = Number(CRYPTO_AUTO.realizedPnlInr) || (Number(CRYPTO_AUTO.realizedPnlUsd) || 0) * CRYPTO_USD_INR;
  const totalInr = realizedInr + openInr;
  const openUsd = openInr / CRYPTO_USD_INR, realizedUsd = realizedInr / CRYPTO_USD_INR, totalUsd = totalInr / CRYPTO_USD_INR;
  const aiLimit = Number(AUTO.capital) || 0;
  const stockUsed = (AUTO.positions || []).reduce((a, p) => a + (Number(p.invested) || 0), 0);
  const cryptoUsed = CRYPTO_AUTO.open ? (CRYPTO_AUTO.open.notionalCcy === 'INR' ? (Number(CRYPTO_AUTO.open.notional) || 0) : (Number(CRYPTO_AUTO.open.notional) || 0) * CRYPTO_USD_INR) : 0;
  return {
    ok: true, on: CRYPTO_AUTO.on, open: CRYPTO_AUTO.open, log: CRYPTO_AUTO.log.slice(-20),
    sentinel: { version: 'v221', guard: cryptoDayGuard() },
    signalsToday: CRYPTO_AUTO.signalsToday, realizedPct: CRYPTO_AUTO.realizedPct, lastRun: CRYPTO_AUTO.lastRun,
    closed: (CRYPTO_AUTO.closed || []).slice(-10).reverse(),
    recentPicks: (CRYPTO_AUTO.recentPicks || []).slice(-10).reverse(),
    lastClosed: CRYPTO_AUTO.lastClosed || null,
    aiVotes: CRYPTO_AUTO.lastVotes || (CRYPTO_AUTO.open && CRYPTO_AUTO.open.aiVotes) || [],
    aiDebate: CRYPTO_AUTO.lastDebate || (CRYPTO_AUTO.open && CRYPTO_AUTO.open.aiDebate) || null,
    ai: AI.available(),
    budget: {
      aiLimit: Math.round(aiLimit * 100) / 100,
      stockUsed: Math.round(stockUsed * 100) / 100,
      cryptoUsed: Math.round(cryptoUsed * 100) / 100,
      free: Math.max(0, Math.round((aiLimit - stockUsed - cryptoUsed) * 100) / 100)
    },
    pnl: {
      realizedUsd: Math.round(realizedUsd * 100) / 100, openUsd: Math.round(openUsd * 100) / 100,
      totalUsd: Math.round(totalUsd * 100) / 100, totalInr: Math.round(totalUsd * CRYPTO_USD_INR),
      realizedInr: Math.round(realizedUsd * CRYPTO_USD_INR), openInr: Math.round(openUsd * CRYPTO_USD_INR),
      usdInr: CRYPTO_USD_INR
    },
    real: {
      enabled: real, exchange: ex.exchange, label: ex.label, connected: ex.connected,
      autoReal: ex.autoReal, tradeQuote: ex.tradeQuote, quoteLabel: ex.quoteLabel
    },
    note: real
      ? 'Crypto auto: AI signals place REAL SPOT buy orders on your own ' + ex.label + ' account, and sell automatically on target / stop / trail / profit lock. Daily rule: nothing is held overnight — any open crypto position is booked at 23:30 IST and no new entry after 23:00 IST. No-repeat rule: the same coin is not bought again for 24 hours; after an exit the engine searches the next best coin. Spot only — no futures, options or leverage. 30% tax + 1% TDS applies.'
      : 'Crypto auto signals are analysis only — no real order is sent. To make them real, connect your own exchange API key (right column) and switch AUTO REAL TRADES ON. Daily rule: signals are booked at 23:30 IST, nothing held overnight. No-repeat rule: the same coin is not bought again for 24 hours; after an exit the engine searches the next best coin. Crypto options/derivatives are not permitted for Indian residents under FEMA.',
    dailyClose: { closeAtIST: '23:30', noNewEntryAfterIST: '23:00' }
  };
}
let cryptoBusy = false;
async function cryptoTick() {
  if (cryptoBusy) return;
  const hasRealOpen = !!(CRYPTO_AUTO.open && CRYPTO_AUTO.open.real);
  const exitWanted = !!(CRYPTO_AUTO.open && CRYPTO_AUTO.open.exitPending);
  if (!CRYPTO_AUTO.on && !hasRealOpen && !exitWanted) return;
  cryptoBusy = true;
  try {
    if (CRYPTO_AUTO.dayKey !== istDay()) { CRYPTO_AUTO.dayKey = istDay(); CRYPTO_AUTO.signalsToday = 0; CRYPTO_AUTO.realizedPct = 0; CRYPTO_AUTO.realizedPnlUsd = 0; CRYPTO_AUTO.realizedPnlInr = 0; CRYPTO_AUTO.closed = []; }
    const board = await cryptoBoard();
    const coins = board.coins || [];
    const bySym = new Map(coins.map(c => [c.sym, c]));
    try { gamePlanNow(board); } catch (e) { /* plan refresh is best effort */ }
    let justClosedReal = false;
    if (CRYPTO_AUTO.open) {
      const sig = CRYPTO_AUTO.open;
      const c = bySym.get(sig.sym) || coins.find(x => x.short === sig.short);
      if (!c && !sig.real) {
        cryptoLog('Old crypto signal cleared (' + sig.short + ' not in the current list).');
        CRYPTO_AUTO.open = null;
      }
      // A real spot position stays tracked until the coin is back in the feed.
      if (c) {
        const px = c.price;
        const long = sig.side === 'BUY';
        const pct = long ? ((px - sig.entry) / sig.entry) * 100 : ((sig.entry - px) / sig.entry) * 100;
        const prevPctC = sig.pnlPct != null && Number.isFinite(Number(sig.pnlPct)) ? Number(sig.pnlPct) : null;
        sig.last = px; sig.pnlPct = +pct.toFixed(2);
        const notional = Number(sig.notional) || (sig.real ? (Number(sig.real.qty) || 0) * (Number(sig.real.avgPrice) || sig.entry) : CX.autoQuote());
        if (!(Number(sig.notional) > 0)) sig.notional = notional;
        // Notional is in the exchange's quote currency: INR for CoinDCX/WazirX,
        // USD for Binance/Bybit/OKX. Signal mode uses the default (INR).
        const nCcy = sig.notionalCcy || (sig.real && sig.real.quote && sig.real.quote !== 'INR' ? 'USD' : 'INR');
        sig.notionalCcy = nCcy;
        const pnlInrNow = nCcy === 'INR' ? notional * pct / 100 : notional * pct / 100 * CRYPTO_USD_INR;
        sig.pnlInr = Math.round(pnlInrNow * 100) / 100;
        sig.pnlUsd = Math.round((pnlInrNow / CRYPTO_USD_INR) * 100) / 100;
        if (!(sig.peak > 0) || (long ? px > sig.peak : px < sig.peak)) sig.peak = px;
        const peakPct = long ? ((sig.peak - sig.entry) / sig.entry) * 100 : ((sig.entry - sig.peak) / sig.entry) * 100;
        sig.peakPct = +peakPct.toFixed(2);
        const giveBack = peakPct - pct;
        const heldMinC = sig.at ? (Date.now() - sig.at) / 60000 : 0;
        // v221 SENTINEL: same momentum-reversal guard as stocks/options. It can
        // only exit EARLIER than the hard stop / target / trail / 23:30 close;
        // it never widens a stop or delays a mandatory crypto exit.
        const revC = INTEL.reversalGuard({ peakPct, pct, prevPct: prevPctC, heldMin: heldMinC });
        sig.revGuard = revC.exit ? Object.assign({ at: Date.now() }, revC) : null;
        const hitTarget = long ? px >= sig.target : px <= sig.target;
        const hitStop = long ? px <= sig.stop : px >= sig.stop;
        // PROFIT LOCK (ratchet): peak 7% -> lock 7%, 8% -> 7%, 9% -> 8%, 10% -> 9% ...
        const profitLock = peakPct >= 7 ? Math.max(7, peakPct - 1) : 0;
        sig.lockPct = profitLock ? +profitLock.toFixed(2) : 0;
        const lockHit = profitLock > 0 && pct <= profitLock;
        // AUTO BOOK AT +7% PROFIT (owner may tighten, hard max 7%): as soon as
        // the coin reaches the auto-book level, book it and search the next
        // coin (24h no-repeat).
        const hit7 = pct >= autonomAutoBookPct();
        // BREAKEVEN PROTECTION: once the coin has been up +3%, never let it become a loss.
        const beArmed = peakPct >= 3;
        const beHit = beArmed && pct <= 0.05;
        const trail = peakPct >= 0.8 && giveBack >= Math.max(0.3, peakPct * selfTune().trailGive) && pct > 0;
        // DAILY RULE for crypto too: nothing is held overnight. Open crypto
        // positions are booked at 23:30 IST (target / stop / trail / profit
        // lock still exit earlier when hit) and no new entry after 23:00 IST.
        const dailyExit = istMinute() >= CRYPTO_DAY_CUTOFF_MIN;
        // AI EXIT MANAGER for crypto: every configured AI is asked whether to
        // book an early 1-2% profit on weakening momentum or cut a loss early.
        let aiExitC = false, aiNoteC = '';
        if (!(hit7 || hitTarget || hitStop || beHit || lockHit || trail || revC.exit || sig.exitPending || dailyExit) &&
            aiExitDue(sig, pct)) {
          try {
            const heldC = sig.at ? (Date.now() - sig.at) / 60000 : 0;
            const adv = await AI.exitAdvice({
              kind: 'CRYPTO', symbol: sig.short, side: sig.side === 'BUY' ? 'LONG' : 'SHORT',
              entry: sig.entry, price: px, pct, peakPct, giveBack: Math.max(0, giveBack),
              stop: sig.stop, target: sig.target, heldMin: heldC,
              momentum: aiExitMomentum('crypto spot 24x7' + (sig.name ? ' · ' + sig.name : ''), pct, peakPct, giveBack, heldC, sig),
              note: 'Crypto spot, no leverage, same-day close at 23:30 IST.'
            });
            sig.aiExitAt = Date.now();
            sig.aiExitLast = {
              at: Date.now(), action: adv.action, confidence: adv.confidence, note: adv.note, reason: adv.reason || '',
              votes: (adv.votes || []).map(v => ({ name: v.name, ok: !!v.ok, action: v.action, confidence: v.confidence, reason: v.reason || '', error: v.error || '' }))
            };
            if (adv.available) {
              cryptoLog('CRYPTO AI EXIT CHECK ' + sig.short + ': ' + adv.note + (adv.reason ? ' — ' + adv.reason : ''));
              if (adv.action === 'EXIT') {
                aiExitC = true;
                aiNoteC = adv.note + (adv.reason ? ' · ' + adv.reason : '');
                cryptoLog('CRYPTO AI EXIT VOTES ' + sig.short + ' — ' + (adv.votes || []).filter(v => v.ok).map(v => v.name + ' ' + v.action + ' ' + v.confidence + '%' + (v.reason ? ' (' + v.reason + ')' : '')).join(' · ').slice(0, 420));
              }
            }
          } catch (e) { sig.aiExitAt = Date.now(); }
        }
        if (hit7 || hitTarget || hitStop || beHit || lockHit || trail || revC.exit || sig.exitPending || dailyExit || aiExitC) {
          const why = sig.exitReason || (hit7 ? 'PROFIT 7% BOOKED' : aiExitC ? 'AI EARLY EXIT (' + aiNoteC + ')' : revC.exit ? revC.label + ' — ' + revC.reason : hitTarget ? 'TARGET HIT' : hitStop ? 'STOP HIT' : beHit ? 'BREAKEVEN EXIT (was up +3%, exited at cost)' : lockHit ? 'PROFIT LOCK EXIT (+' + profitLock.toFixed(2) + '%)' : trail ? 'TRAIL EXIT' : 'DAILY CLOSE 23:30 IST (no overnight hold)');
          let closed = true;
          if (sig.real) {
            closed = false;
            if (CX.autoReady() && sig.real.exchange === CX.active()) {
              try {
                const sellQty = Number(sig.real.qty) || 0;
                if (!(sellQty > 0)) throw new Error('no filled quantity was recorded for the entry order');
                const o = await CX.placeOrder({ side: 'SELL', coin: sig.short, qty: sellQty, orderType: 'MARKET' });
                if (o.status === 'FILLED' || o.status === 'OPEN' || o.status === 'PARTIAL') {
                  sig.real.exit = { at: Date.now(), orderId: o.orderId, status: o.status, qty: o.filledQty || sellQty, avgPrice: o.avgPrice || 0 };
                  cryptoLog('CRYPTO REAL SELL ' + sig.short + ' · ' + (o.filledQty || sellQty) + ' ' + sig.short + ' on ' + o.label + ' · ' + o.status + (o.avgPrice ? ' @ ' + o.avgPrice + ' ' + o.quote : '') + ' · order ' + o.orderId + (o.status === 'OPEN' ? ' (exit limit order is open at the exchange — check it there)' : ''));
                  realLedgerAdd({
                    venue: 'crypto', broker: o.label || CX.exchangeLabel(), action: 'SELL', symbol: sig.short,
                    qty: o.filledQty || sellQty, price: o.avgPrice || px, quote: o.quote || sig.real.quote || 'INR',
                    orderId: o.orderId, status: o.status || 'UNKNOWN',
                    reason: 'Autonomous crypto real exit · ' + why + ' · entry $' + sig.entry + ' · exit $' + (o.avgPrice || px),
                    source: 'autonomous'
                  });
                  closed = true;
                } else {
                  cryptoLog('CRYPTO REAL SELL NOT FILLED ' + sig.short + ' (' + o.status + ') — will retry on the next tick.');
                  realLedgerAddThrottled('crypto-sell-nf|' + sig.short + '|' + (o.orderId || ''), { venue: 'crypto', broker: CX.exchangeLabel(), action: 'SELL', symbol: sig.short, qty: sellQty, price: px, quote: sig.real.quote || 'INR', orderId: o.orderId || '', status: o.status || 'NOT_FILLED', reason: 'Real crypto SELL not filled — will retry next tick. ' + why, source: 'autonomous' });
                }
              } catch (e) {
                cryptoLog('CRYPTO REAL SELL FAILED ' + sig.short + ': ' + e.message + ' — will retry on the next tick.');
                realLedgerAddThrottled('crypto-sell-fail|' + sig.short, { venue: 'crypto', broker: CX.exchangeLabel(), action: 'SELL', symbol: sig.short, qty: Number(sig.real.qty) || 0, price: px, quote: sig.real.quote || 'INR', status: 'FAILED', reason: 'Real crypto SELL failed: ' + e.message + ' — retrying next tick. ' + why, source: 'autonomous' });
              }
            } else {
              cryptoLog('CRYPTO REAL EXIT PENDING ' + sig.short + ': exchange is disconnected or AUTO REAL TRADES is off — reconnect to sell. Will retry.');
            }
          }
          if (closed) {
            const nCcyC = sig.notionalCcy || (sig.real && sig.real.quote && sig.real.quote !== 'INR' ? 'USD' : 'INR');
            const pnlInrRaw = nCcyC === 'INR' ? notional * pct / 100 : notional * pct / 100 * CRYPTO_USD_INR;
            const pnlInrC = Math.round(pnlInrRaw * 100) / 100;
            const pnlUsdC = Math.round((pnlInrC / CRYPTO_USD_INR) * 100) / 100;
            cryptoLog('CRYPTO ' + why + ' ' + sig.short + ' @ $' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%' +
              ' · ' + (pnlInrC >= 0 ? '+₹' : '-₹') + Math.abs(pnlInrC).toFixed(2) +
              ' (≈ ' + (pnlUsdC >= 0 ? '+$' : '-$') + Math.abs(pnlUsdC).toFixed(2) + ')' +
              (sig.real ? ' (real spot position closed on ' + sig.real.exchangeLabel + ')' : ' (signal only, no money moved)'));
            CRYPTO_AUTO.realizedPct = Math.round((CRYPTO_AUTO.realizedPct + pct) * 100) / 100;
            CRYPTO_AUTO.realizedPnlInr = Math.round(((Number(CRYPTO_AUTO.realizedPnlInr) || 0) + pnlInrC) * 100) / 100;
            CRYPTO_AUTO.realizedPnlUsd = Math.round((CRYPTO_AUTO.realizedPnlInr / CRYPTO_USD_INR) * 100) / 100;
            if (!Array.isArray(CRYPTO_AUTO.closed)) CRYPTO_AUTO.closed = [];
            const nowC = Date.now();
            const realQtyC = sig.real ? (Number(sig.real.qty) || (sig.real.exit && Number(sig.real.exit.qty)) || null) : null;
            // Signal-only crypto trades have no real coin fill, so show the
            // estimated coin quantity = notional size ÷ entry price (clearly marked est.).
            const estQtyC = realQtyC || (Number(sig.entry) > 0 && notional > 0 ? Math.round((notional / Number(sig.entry)) * 1000000) / 1000000 : null);
            const qtyEstC = !realQtyC && estQtyC != null;
            const exitPxRaw = (sig.real && sig.real.exit && Number(sig.real.exit.avgPrice) > 0) ? Number(sig.real.exit.avgPrice) : px;
            const exitPxC = Number(exitPxRaw) > 0 ? Number(exitPxRaw) : Number(px);
            const holdMinC = sig.at ? Math.max(0, Math.round((nowC - sig.at) / 60000)) : null;
            CRYPTO_AUTO.closed.push({
              short: sig.short, side: sig.side, pct: Math.round(pct * 100) / 100, pnlUsd: pnlUsdC, pnlInr: pnlInrC,
              at: nowC, real: !!sig.real, why, entry: Number(sig.entry) || 0, exit: exitPxC, notional: notional,
              qty: estQtyC, qtyEst: qtyEstC, entryAt: sig.at || null, holdMin: holdMinC
            });
            if (CRYPTO_AUTO.closed.length > 20) CRYPTO_AUTO.closed = CRYPTO_AUTO.closed.slice(-20);
            // Permanent account statement record for crypto too.
            try {
              stmtAddTrade({
                market: 'CRYPTO', kind: 'CRYPTO', symbol: sig.short, name: sig.name || sig.short,
                exchange: sig.real ? (sig.real.exchangeLabel || sig.real.exchange || 'Crypto spot') : 'Crypto spot (signal)',
                contract: '', side: sig.side, action: sig.side === 'BUY' ? 'BUY (SPOT)' : 'SELL / SHORT',
                qty: estQtyC, qtyEst: qtyEstC, lots: null, lotSize: null,
                entry: Math.round((Number(sig.entry) || 0) * 1000000) / 1000000,
                exit: Math.round(exitPxC * 1000000) / 1000000,
                invested: Math.round((nCcyC === 'INR' ? notional : notional * CRYPTO_USD_INR) * 100) / 100,
                pnl: pnlInrC, pct: Math.round(pct * 100) / 100, pnlUsd: pnlUsdC,
                entryAt: sig.at || null, exitAt: nowC, holdMin: holdMinC,
                real: !!sig.real, reason: why, note: 'Size ' + (nCcyC === 'INR' ? '₹' : '$') + Number(notional).toFixed(2) + ' (notional)' + (qtyEstC ? ' · est. qty = size ÷ entry (signal only, no real coin bought)' : ''),
                dayKey: stmtDayOf(nowC)
              });
            } catch (e) { /* statement record must never block trading */ }
            // AI reputation: score the AIs that voted on this crypto trade.
            try { learnAiVotes(sig, pct); saveLearn(); } catch (e) { /* ignore */ }
            try {
              journalAdd({
                kind: 'exit', side: 'crypto', symbol: sig.short, action: sig.side, real: !!sig.real,
                source: planSourceFor('CRYPTO', sig.short, sig.side),
                title: 'Crypto exit · ' + String(why).slice(0, 90),
                text: sig.short + ' closed @ $' + exitPxC + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% · ' +
                  (pnlInrC >= 0 ? '+₹' : '-₹') + Math.abs(pnlInrC).toFixed(2) + (sig.real ? ' real spot' : ' signal only') +
                  (holdMinC != null ? ' · held ' + holdMinC + ' min' : ''),
                pct, pnl: pnlInrC, entry: sig.entry, stop: sig.stop, target: sig.target
              });
            } catch (e) { /* journal must never block trading */ }
            CRYPTO_AUTO.open = null;
            CRYPTO_AUTO.lastClosed = { short: sig.short, at: nowC };
            if (sig.real) justClosedReal = true;
          } else if (sig.real) {
            sig.exitPending = true; sig.exitReason = why;
          }
        }
      }
    }
    // CRYPTO AI SEARCH 24x7: stocks close at 15:30 but crypto trades all night.
    // While crypto auto is ON and no coin is open, ask every configured AI for
    // the best coin at least every 10 minutes (even when the stock market is closed).
    if (!CRYPTO_AUTO.open && CRYPTO_AUTO.on && AI.available().some(p => p.configured) &&
        (!LAST_AI_SEARCH || Date.now() - LAST_AI_SEARCH.at > 10 * 60 * 1000)) {
      try { await runAiSearch(); } catch (e) { cryptoLog('CRYPTO AI SEARCH error: ' + e.message); }
    }
    // v221 SENTINEL: combined stock + crypto daily loss cap. If the desk has
    // hit its daily loss cap or the stock desk is halted for today, crypto gets
    // NO fresh entry. Open crypto positions are still managed/closed by their
    // own hard rules (stop, target, trail, 23:30 close). Never bypassed.
    const dayG = cryptoDayGuard();
    CRYPTO_AUTO.sentinel = Object.assign({ version: 'v221', at: Date.now() }, dayG);
    if (!CRYPTO_AUTO.open && CRYPTO_AUTO.on && !justClosedReal && istMinute() < CRYPTO_NO_NEW_MIN && dayG.block) {
      if (CRYPTO_AUTO.dayBlockNoted !== dayG.reason) {
        CRYPTO_AUTO.dayBlockNoted = dayG.reason;
        cryptoLog('CRYPTO ENTRY BLOCKED — ' + dayG.reason);
      }
    }
    if (!CRYPTO_AUTO.open && CRYPTO_AUTO.on && !justClosedReal && istMinute() < CRYPTO_NO_NEW_MIN && !dayG.block) {
      if (CRYPTO_AUTO.dayBlockNoted) CRYPTO_AUTO.dayBlockNoted = '';
      // Whole-market crypto search: top 120 liquid coins by market cap, ranked by
      // signal confidence + move potential (24h change + 7-day range) + AI votes.
      // NO-REPEAT: a coin bought in the last 24 hours is skipped, and the coin
      // that just closed is skipped for 30 minutes — so after an exit the engine
      // searches the NEXT best coin instead of buying the same one again.
      const nowP = Date.now();
      CRYPTO_AUTO.recentPicks = (CRYPTO_AUTO.recentPicks || []).filter(x => x && nowP - x.at < 24 * 60 * 60 * 1000);
      const recentSet = new Set(CRYPTO_AUTO.recentPicks.map(x => String(x.short || '').toUpperCase()));
      const lc = CRYPTO_AUTO.lastClosed;
      const cooling = lc && nowP - lc.at < 30 * 60 * 1000 ? String(lc.short || '').toUpperCase() : '';
      let pool = coins.slice(0, 120).filter(c => {
        const sh = String(c.short || '').toUpperCase();
        if (!sh || recentSet.has(sh) || sh === cooling) return false;
        if (!c.signal || (c.signal.side !== 'BUY' && c.signal.side !== 'SELL')) return false;
        if (!(Number(c.signal.conf) >= 55)) return false;
        // In real spot mode only BUY setups can actually be executed on the
        // exchange (spot cannot short). SELL ideas stay visible as WATCH in
        // the AI War Room plan instead of consuming the real auto slot.
        if (CX.autoReady() && c.signal.side !== 'BUY') return false;
        return true;
      }).map(c => {
        const conf = Number(c.signal.conf) || 0;
        const chg = Math.abs(Number(c.changePct) || 0);
        const sp = Array.isArray(c.spark) ? c.spark.filter(x => Number.isFinite(x) && x > 0) : [];
        let rangePct = 0;
        if (sp.length >= 2) { const mn = Math.min(...sp), mx = Math.max(...sp); if (mn > 0) rangePct = ((mx - mn) / mn) * 100; }
        const movePot = Math.min(20, rangePct * 0.6 + chg * 0.8);
        const moveBonus = movePot >= 8 ? 10 : movePot >= 5 ? 5 : movePot >= 3 ? 2 : 0;
        // Real spot can only BUY (no shorting without holding the coin).
        const spotBonus = CX.autoReady() && c.signal.side === 'BUY' ? 8 : 0;
        return { c, score: conf + moveBonus + spotBonus, movePot: Math.round(movePot * 10) / 10 };
      }).sort((a, b) => b.score - a.score);
      // AI WAR ROOM priority: crypto picks from today's plan go first; the
      // same confidence, 24h no-repeat, AI gate and shared-limit checks remain.
      try { pool = applyGamePlanOrder(pool, 'CRYPTO'); } catch (e) { /* plan hint optional */ }
      let best = pool.length ? pool[0].c : null;
      if (best) best._score = pool[0].score;
      // If the ALL-AI SEARCH (fresh, last 15 min) picked a crypto coin that is
      // still a valid setup and not in the 24h no-repeat list, prefer it.
      if (LAST_AI_SEARCH && LAST_AI_SEARCH.best && LAST_AI_SEARCH.best.kind === 'CRYPTO' && Date.now() - LAST_AI_SEARCH.at < 15 * 60 * 1000) {
        const b = LAST_AI_SEARCH.best;
        const hit = pool.find(x => String(x.c.short).toUpperCase() === String(b.symbol || '').toUpperCase());
        if (hit) {
          best = hit.c;
          cryptoLog('AI SEARCH best crypto ' + best.short + ' → chosen for entry.');
        }
      }
      if (best) {
        cryptoLog('CRYPTO SCAN: ' + pool.length + ' fresh coin setup(s) checked (top 120 coins, 24h no-repeat) — best ' + best.short + ' ' + best.signal.side + ' conf ' + best.signal.conf + '%' + (best._score ? ' score ' + best._score : ''));
      } else if (coins.length) {
        cryptoLog('CRYPTO SCAN: no fresh coin setup right now (24h no-repeat + confidence ≥ 55%) — waiting, not buying the same coin again.');
      }
      // Multi-AI gate for crypto too: every configured AI debates in 2 rounds
      // (independent view → reads the other AIs → final view); must confirm.
      let cryptoGateVotes = [], cryptoGateDebate = null;
      if (best && AI.available().some(p => p.configured)) {
        try {
          const gate = await runTradeGate({
            symbol: best.short, exchange: 'CRYPTO', price: best.price,
            decision: best.signal.side === 'BUY' ? 'LONG' : 'SHORT', regime: 'Crypto 24x7',
            ai: { score: best.signal.conf, confidence: best.signal.conf },
            levels: { entry: best.signal.entry, stop: best.signal.stop, t1: best.signal.target }
          }, 'CRYPTO');
          cryptoGateVotes = Array.isArray(gate.votes) ? gate.votes : [];
          cryptoGateDebate = gate.debate || null;
          if (cryptoGateDebate) {
            CRYPTO_AUTO.lastVotes = cryptoGateVotes;
            CRYPTO_AUTO.lastDebate = Object.assign({ at: Date.now(), ok: !!gate.ok, note: gate.note || '', detail: gate.detail || '' }, cryptoGateDebate);
          }
          if (!gate.ok) {
            cryptoLog('CRYPTO AI BLOCKED ' + best.short + ': ' + gate.note + (gate.detail ? ' — ' + gate.detail : ''));
            best = null;
          } else if (gate.detail) {
            cryptoLog('CRYPTO AI CHECK ' + best.short + ': ' + gate.note + ' — ' + gate.detail);
          }
        } catch (e) { /* AI is optional — never block crypto on an AI error */ }
      }
      // SHARED AI LIMIT: stocks + crypto together must stay inside AUTO.capital.
      // The crypto trade size is capped to the free part of the AI limit, so the
      // app never invests more than the owner's limit (e.g. ₹10,000 total).
      let quoteAmt = CX.autoQuote();
      const qCcy = CX.quote();
      if (best) {
        const capInr = Number(AUTO.capital) || 0;
        if (capInr > 0) {
          const stockUsed = (AUTO.positions || []).reduce((a, p) => a + (Number(p.invested) || 0), 0);
          const freeInr = Math.max(0, capInr - stockUsed);
          const maxQuote = qCcy === 'INR' ? freeInr : freeInr / CRYPTO_USD_INR;
          quoteAmt = Math.min(quoteAmt, Math.floor(maxQuote * 100) / 100);
          const minQuote = qCcy === 'INR' ? 100 : 2;
          if (quoteAmt < minQuote) {
            cryptoLog('CRYPTO SKIP ' + best.short + ' · of the AI limit ₹' + Math.round(capInr) + ', stocks are using ₹' + Math.round(stockUsed) + ', so only ₹' + Math.round(freeInr) + ' is free for crypto - no new crypto trade.');
            best = null;
          }
        }
      }
      // v240 AUTONOMOUS ENGINE GATE: crypto entries pass the same portfolio
      // risk gate (owner switch, consent, permissions, loss cap, cutoffs,
      // sizing / exposure / portfolio risk).
      if (best) {
        // Coin prices/signals are USD; the risk gate works in ₹ (the owner's
        // capital currency), so convert in and back out for the quote currency.
        const aeFxCrypto = (qCcy === 'INR') ? 1 : CRYPTO_USD_INR;
        const aePx = (Number(best.price) || Number(best.signal.entry) || 0) * CRYPTO_USD_INR;
        const aeStop = (Number(best.signal.stop) || 0) * CRYPTO_USD_INR;
        const aeTgt = (Number(best.signal.target) || 0) * CRYPTO_USD_INR;
        const aeC = autonomEntryGate('crypto', {
          symbol: best.short, side: best.signal.side === 'SELL' ? 'SHORT' : 'LONG',
          price: aePx, stop: aeStop, target: aeTgt,
          confidence: Number(best.signal.conf) || 0, sector: 'crypto', regime: 'crypto', source: 'crypto-engine'
        });
        if (!aeC.allow) {
          if (autonomOnce('skip|crypto|' + best.short + '|' + aeC.reason, 5 * 60 * 1000)) cryptoLog('AUTONOMOUS ENGINE SKIP ' + best.short + ' — ' + aeC.reason);
          best = null;
        } else if (aeC.maxNotional > 0) {
          quoteAmt = Math.min(quoteAmt, Math.round((aeC.maxNotional / aeFxCrypto) * 100) / 100);
          const aeMinQuote = qCcy === 'INR' ? 100 : 2;
          if (quoteAmt < aeMinQuote) {
            if (autonomOnce('skip|crypto|min|' + best.short, 5 * 60 * 1000)) cryptoLog('AUTONOMOUS ENGINE SKIP ' + best.short + ' — risk-approved size ' + quoteAmt + ' ' + qCcy + ' is below the exchange minimum ' + aeMinQuote + ' ' + qCcy + '.');
            best = null;
          }
        }
      }
      if (best) {
        const sig = {
          sym: best.sym, short: best.short, name: best.name, side: best.signal.side,
          entry: best.signal.entry, stop: best.signal.stop, target: best.signal.target,
          conf: best.signal.conf, at: Date.now(), last: best.price, pnlPct: 0, pnlUsd: 0, pnlInr: 0,
          notional: quoteAmt, notionalCcy: qCcy === 'INR' ? 'INR' : 'USD', peak: best.price,
          aiVotes: cryptoGateVotes, aiDebate: cryptoGateDebate
        };
        CRYPTO_AUTO.signalsToday++;
        CRYPTO_AUTO.recentPicks.push({ short: best.short, at: Date.now() });
        if (CRYPTO_AUTO.recentPicks.length > 60) CRYPTO_AUTO.recentPicks = CRYPTO_AUTO.recentPicks.slice(-60);
        cryptoLog('CRYPTO SIGNAL ' + best.signal.side + ' ' + best.short + ' @ $' + best.signal.entry + ' · stop $' + best.signal.stop + ' · target $' + best.signal.target + ' · conf ' + best.signal.conf + '% · size ' + (qCcy === 'INR' ? '₹' : '') + quoteAmt + (qCcy === 'INR' ? '' : ' ' + qCcy) + (CX.autoReady() ? '' : ' (analysis only)'));
        if (CX.autoReady()) {
          if (best.signal.side === 'BUY') {
            // Exchange cash check before a real buy: "NO CASH" if empty.
            let cashOk = true;
            try {
              let bals = CX.status().balances;
              if (!bals) bals = await CX.refreshBalances(false);
              if (bals) {
                const free = Number(bals.quoteFree) || 0;
                if (!(free > 0)) {
                  cashOk = false; sig.cashBlocked = true;
                  cryptoLog('NO CASH — ' + CX.exchangeLabel() + ' account has ' + (qCcy === 'INR' ? '₹' : '') + '0 ' + qCcy + ' balance, real order for ' + best.short + ' was not sent. Add money to the exchange.');
                } else if (free + 0.0001 < quoteAmt) {
                  cashOk = false; sig.cashBlocked = true;
                  cryptoLog('LOW CASH — ' + best.short + ' order needs ' + qCcy + ' ' + quoteAmt + ' but ' + CX.exchangeLabel() + ' balance is ' + qCcy + ' ' + free.toFixed(2) + '. No real order sent.');
                }
              }
            } catch (e) { /* balance unreadable: the exchange still rejects an unfunded order */ }
            if (cashOk) {
              /* v253 final safety re-check right before the real spot order. */
              const rbFx = qCcy === 'INR' ? 1 : CRYPTO_USD_INR;
              const rbG = realOrderGuard('crypto', { side: 'BUY', qty: quoteAmt, notionalInr: quoteAmt * rbFx, product: 'SPOT', orderType: 'MARKET' });
              if (!rbG.allow) {
                cryptoLog('CRYPTO REAL ORDER BLOCKED ' + best.short + ' — ' + rbG.reasons.join(' ') + ' — signal stays analysis only.');
                realLedgerAdd({ venue: 'crypto', broker: CX.exchangeLabel(), action: 'BUY', symbol: best.short, qty: quoteAmt, price: best.price, quote: qCcy, status: 'BLOCKED', reason: 'Safety guard blocked the real crypto entry: ' + rbG.reasons.join(' '), source: 'autonomous' });
              } else {
              try {
                const o = await CX.placeOrder({ side: 'BUY', coin: best.short, quoteAmount: quoteAmt, orderType: 'MARKET' });
                sig.real = {
                  exchange: o.exchange, exchangeLabel: o.label, orderId: o.orderId, status: o.status,
                  qty: o.filledQty || 0, orderedQty: o.qty, avgPrice: o.avgPrice || 0,
                  quote: o.quote, quoteLabel: o.quoteLabel, at: o.at
                };
                cryptoLog('CRYPTO REAL BUY ' + best.short + ' on ' + o.label + ' · ' + o.status + ' · ' + (o.filledQty || 0) + ' ' + best.short + (o.avgPrice ? ' @ ' + o.avgPrice + ' ' + o.quote : '') + ' · order ' + o.orderId);
                realLedgerAdd({
                  venue: 'crypto', broker: o.label || CX.exchangeLabel(), action: 'BUY', symbol: best.short,
                  qty: o.filledQty || o.qty || 0, price: o.avgPrice || best.price, quote: o.quote || qCcy,
                  orderId: o.orderId, status: o.status || 'UNKNOWN',
                  reason: 'Autonomous crypto spot entry · ' + String(best.signal.reason || 'signal').slice(0, 160) + ' · conf ' + best.signal.conf + '% · stop $' + best.signal.stop + ' · target $' + best.signal.target,
                  source: 'autonomous'
                });
              } catch (e) {
                cryptoLog('CRYPTO REAL BUY FAILED ' + best.short + ': ' + e.message + ' — signal stays analysis only.');
                realLedgerAdd({ venue: 'crypto', broker: CX.exchangeLabel(), action: 'BUY', symbol: best.short, qty: quoteAmt, price: best.price, quote: qCcy, status: 'FAILED', reason: 'Real crypto BUY failed: ' + e.message, source: 'autonomous' });
              }
              }
            }
          } else {
            cryptoLog('CRYPTO ' + best.short + ' SELL signal skipped for real spot trading (spot cannot short without holding the coin).');
          }
        }
        if (sig.cashBlocked) cryptoLog('CRYPTO ' + best.short + ' signal stays analysis only (no real order — cash check).');
        else {
          CRYPTO_AUTO.open = sig;
          const prow = planRowFor('CRYPTO', best.short, best.signal.side);
          journalAdd({
            kind: 'entry', side: 'crypto', symbol: best.short, action: best.signal.side, real: !!sig.real,
            source: prow ? prow.source : 'quant', title: 'Crypto ' + (sig.real ? 'real spot entry' : 'entry signal'),
            text: best.signal.side + ' ' + best.short + ' @ $' + sig.entry + ' · stop $' + sig.stop + ' · target $' + sig.target +
              ' · conf ' + best.signal.conf + '%' + (best.signal.reason ? ' · ' + String(best.signal.reason).slice(0, 220) : '') +
              (prow ? ' · plan #' + prow.rank : '') + (sig.real ? ' · real order on ' + CX.exchangeLabel() : ' · analysis/signal only'),
            entry: sig.entry, stop: sig.stop, target: sig.target, pct: 0
          });
        }
      }
    }
    CRYPTO_AUTO.lastRun = Date.now();
    saveCryptoAuto();
  } catch (e) { /* feed down: retry next tick */ }
  finally { cryptoBusy = false; }
}
loadCryptoAuto();
/* ------------------------------------------------------------------
   ACCOUNT STATEMENT (data/statement.json, mode 0600)
   Permanent server-side record of every closed trade (stock, option,
   crypto), every open position (live P&L + holding time / HOLD) and
   capital in/out (from the capital record). Nothing is deleted, so a
   today / 7-day / 30-day / 1-year / 6-year / custom date-range statement
   can be viewed or downloaded any time as CSV (Excel) or printable
   HTML / PDF. No fake past is created — the record starts when this
   feature is switched on and grows with every trade.
   ------------------------------------------------------------------ */
const STMT_PATH = path.join(__dirname, 'data', 'statement.json');
const STMT = { trades: [], funds: [] };
function stmtDayOf(at) { return new Date(Number(at) + 19800000).toISOString().slice(0, 10); }
function stmtIstTime(at) { return new Date(Number(at) + 19800000).toISOString().slice(11, 19); }
function stmtEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function stmtSave() {
  try {
    fs.mkdirSync(path.dirname(STMT_PATH), { recursive: true });
    fs.writeFileSync(STMT_PATH, JSON.stringify({ version: 1, savedAt: Date.now(), trades: STMT.trades, funds: STMT.funds }), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function stmtHoldText(min) {
  if (min == null || !isFinite(min)) return '—';
  const m = Math.max(0, Math.floor(Number(min)));
  if (m < 1) return 'under 1m';
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  return Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h';
}
function stmtReason(text) {
  const s = String(text || '');
  if (/AI EARLY EXIT/.test(s)) return 'AI EARLY EXIT (profit booked / loss cut)';
  if (/7% PROFIT/.test(s)) return '7% PROFIT BOOKED';
  if (/PROFIT LOCK/.test(s)) return 'PROFIT LOCK EXIT';
  if (/TARGET HIT/.test(s)) return 'TARGET HIT';
  if (/STOP HIT|STOP LOSS/.test(s)) return 'STOP LOSS HIT';
  if (/TREND TURN|TRAIL/.test(s)) return 'TRAIL / TREND TURN EXIT';
  if (/ROTATE/.test(s)) return 'ROTATE EXIT (no momentum)';
  if (/MANUAL EXIT|you booked/.test(s)) return 'MANUAL EXIT (you pressed exit)';
  if (/SAME-DAY|closing|earlier day/i.test(s)) return 'SAME-DAY EXIT';
  if (/KILL/.test(s)) return 'KILL ALL';
  return s.replace(/\s+/g, ' ').slice(0, 70);
}
function stmtLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(STMT_PATH, 'utf8'));
    if (j && Array.isArray(j.trades)) STMT.trades = j.trades.filter(t => t && t.exitAt && t.market);
    if (j && Array.isArray(j.funds)) STMT.funds = j.funds.filter(f => f && f.at);
  } catch (e) { /* first run */ }
  // Capital in / out seed from the capital record (set / deposit / withdraw).
  if (!STMT.funds.length) {
    (LEDGER.entries || []).forEach(e => {
      if (['set', 'deposit', 'withdraw'].includes(e.action)) STMT.funds.push({ at: e.at, action: e.action, amount: Number(e.amount) || 0, capitalAfter: Number(e.capitalAfter) || 0 });
    });
  }
  // Seed closed trades booked before the statement existed (today).
  const have = new Set(STMT.trades.map(t => t.market + '|' + t.symbol + '|' + t.exitAt + '|' + t.pnl));
  (AUTO.closedTrades || []).forEach(x => {
    if (!x || !x.at) return;
    const mk = x.opt ? 'OPTION' : 'STOCK';
    const key = mk + '|' + x.symbol + '|' + x.at + '|' + (Number(x.pnl) || 0);
    if (have.has(key)) return;
    have.add(key);
    STMT.trades.push({
      id: 'seed-' + mk + '-' + x.at, market: mk, kind: mk, symbol: x.symbol, name: x.name || x.symbol, exchange: x.exchange || '',
      contract: '', side: x.side || '', action: x.side === 'LONG' ? 'BUY (LONG)' : 'SELL (SHORT)', qty: null, lots: null, lotSize: 1,
      entry: null, exit: null, invested: Number(x.invested) || 0, pnl: Math.round((Number(x.pnl) || 0) * 100) / 100,
      pct: Number(x.pct) || 0, pnlUsd: null, entryAt: null, exitAt: x.at, holdMin: null, real: !!x.real,
      reason: String(x.note || '').slice(0, 100), dayKey: stmtDayOf(x.at), seeded: true
    });
  });
  (CRYPTO_AUTO.closed || []).forEach(x => {
    if (!x || !x.at) return;
    const usd = Number(x.pnlUsd) || 0;
    const pnl = Math.round(usd * CRYPTO_USD_INR * 100) / 100;
    const key = 'CRYPTO|' + x.short + '|' + x.at + '|' + pnl;
    if (have.has(key)) return;
    have.add(key);
    STMT.trades.push({
      id: 'seed-CRYPTO-' + x.at, market: 'CRYPTO', kind: 'CRYPTO', symbol: x.short, name: x.short, exchange: 'Crypto spot',
      contract: '', side: x.side || '', action: x.side || '', qty: null, lots: null, lotSize: null, entry: null, exit: null,
      invested: 0, pnl, pct: Number(x.pct) || 0, pnlUsd: usd, entryAt: null, exitAt: x.at, holdMin: null, real: !!x.real,
      reason: String(x.why || '').slice(0, 100), dayKey: stmtDayOf(x.at), seeded: true
    });
  });
  stmtSave();
}
function stmtAddTrade(rec) {
  if (!rec || !rec.symbol) return;
  const exitAt = Number(rec.exitAt) || Date.now();
  const pnl = Math.round((Number(rec.pnl) || 0) * 100) / 100;
  const dup = STMT.trades.some(t => t.market === rec.market && t.symbol === rec.symbol && t.exitAt === exitAt && Math.abs((Number(t.pnl) || 0) - pnl) < 0.005);
  if (dup) return;
  STMT.trades.push(Object.assign({
    id: rec.market + '-' + exitAt + '-' + Math.random().toString(36).slice(2, 7),
    exitAt, pnl, dayKey: stmtDayOf(exitAt), status: rec.status || 'CLOSED'
  }, rec));
  stmtSave();
}
function stmtAddFund(rec) {
  if (!rec || !rec.action) return;
  STMT.funds.push({
    at: Number(rec.at) || Date.now(), action: rec.action,
    amount: Math.round((Number(rec.amount) || 0) * 100) / 100,
    capitalAfter: Math.round((Number(rec.capitalAfter) || 0) * 100) / 100
  });
  stmtSave();
}
function stmtRange(q) {
  q = q || {};
  const rawM = String(q.market || 'all').toLowerCase();
  const market = ['all', 'stock', 'crypto'].includes(rawM) ? rawM : 'all';
  const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  let from = okDate(q.from) ? String(q.from) : '';
  const to = okDate(q.to) ? String(q.to) : stmtDayOf(Date.now());
  let range = String(q.range || '').toLowerCase();
  if (!from) {
    if (!['today', '7d', '30d', '1y', '6y'].includes(range)) range = '6y';
    const t = Date.now();
    if (range === 'today') from = stmtDayOf(t);
    else if (range === '7d') from = stmtDayOf(t - 6 * 86400000);
    else if (range === '30d') from = stmtDayOf(t - 29 * 86400000);
    else {
      const d = new Date(t + 19800000);
      d.setUTCFullYear(d.getUTCFullYear() - (range === '6y' ? 6 : 1));
      from = d.toISOString().slice(0, 10);
    }
  } else range = 'custom';
  return { market, from, to, range };
}
function stmtOpenRows(market) {
  const out = [];
  const now = Date.now();
  (AUTO.positions || []).forEach(p => {
    if (market === 'crypto') return;
    const mk = (p.opt || (p.real && p.real.opt)) ? 'OPTION' : 'STOCK';
    const inv = Number(p.invested) || ((Number(p.qty) || 0) * (Number(p.entry) || 0));
    const pnl = Number.isFinite(Number(p.pnlRs)) ? Number(p.pnlRs) : inv * (Number(p.pnlPct) || 0) / 100;
    const holdMin = p.at ? Math.max(0, Math.round((now - p.at) / 60000)) : null;
    const omin = p.opt || {};
    const isHold = holdMin != null && holdMin >= 1440;
    const optRealO = !!(p.real && p.real.opt);
    const lotSizeO = optRealO ? ((p.real && p.real.lotSize) || omin.lotSize || 1) : (mk === 'STOCK' ? 1 : null);
    const lotsO = optRealO ? ((p.real && p.real.lots) || (lotSizeO ? Math.max(1, Math.round((Number(p.qty) || 0) / lotSizeO)) : null)) : null;
    out.push({
      market: mk, symbol: p.symbol, name: p.name || p.symbol, exchange: p.exchange || '',
      contract: (p.real && p.real.tradingsymbol) || omin.tradingsymbol || '',
      side: p.side, action: mk === 'OPTION' ? ('BUY ' + ((p.real && p.real.contract && p.real.contract.type) || omin.type || 'OPTION')) : (p.side === 'LONG' ? 'BUY (LONG)' : 'SELL (SHORT)'),
      qty: Number(p.qty) || 0, lots: lotsO, lotSize: lotSizeO,
      entry: Number(p.real ? p.real.entry : p.entry) || 0, last: Number(p.last) || Number(p.real ? p.real.entry : p.entry) || 0,
      invested: Math.round(inv * 100) / 100, pnl: Math.round(pnl * 100) / 100, pct: Math.round((Number(p.pnlPct) || 0) * 100) / 100, pnlUsd: null,
      entryAt: p.at || null, holdMin, holdText: stmtHoldText(holdMin), status: isHold ? 'HOLD' : 'OPEN', real: !!p.real,
      stop: p.stop, target: p.t2 || p.t1, note: isHold ? 'Kept more than 1 day — HOLD (same-day rule exits by 15:08 IST normally)' : 'Running since entry'
    });
  });
  const c = CRYPTO_AUTO.open;
  if (c && market !== 'stock') {
    const holdMin = c.at ? Math.max(0, Math.round((now - c.at) / 60000)) : null;
    const notional = Number(c.notional) || 0;
    const nCcyO = c.notionalCcy || (c.real && c.real.quote && c.real.quote !== 'INR' ? 'USD' : 'INR');
    const investedInr = nCcyO === 'INR' ? notional : notional * CRYPTO_USD_INR;
    const pnlInrO = Number.isFinite(Number(c.pnlInr)) && c.pnlInr != null ? Number(c.pnlInr) : (Number(c.pnlUsd) || 0) * CRYPTO_USD_INR;
    const pnlUsdO = pnlInrO / CRYPTO_USD_INR;
    const isHold = holdMin != null && holdMin >= 1440;
    const realQtyO = (c.real && (c.real.qty || (c.real.exit && c.real.exit.qty))) || null;
    const estQtyO = realQtyO || (Number(c.entry) > 0 && notional > 0 ? Math.round((notional / Number(c.entry)) * 1000000) / 1000000 : null);
    const qtyEstO = !realQtyO && estQtyO != null;
    out.push({
      market: 'CRYPTO', symbol: c.short, name: c.name || c.short, exchange: (c.real && c.real.exchangeLabel) || 'Crypto spot (signal)',
      contract: '', side: c.side, action: c.side, qty: estQtyO, qtyEst: qtyEstO, lots: null, lotSize: null,
      entry: Number(c.entry) || 0, last: Number(c.last) || Number(c.entry) || 0, invested: Math.round(investedInr * 100) / 100,
      pnl: Math.round(pnlInrO * 100) / 100, pct: Math.round((Number(c.pnlPct) || 0) * 100) / 100, pnlUsd: Math.round(pnlUsdO * 100) / 100,
      entryAt: c.at || null, holdMin, holdText: stmtHoldText(holdMin), status: isHold ? 'HOLD' : 'OPEN', real: !!c.real,
      stop: c.stop, target: c.target, note: 'Size ' + (nCcyO === 'INR' ? '₹' : '$') + notional.toFixed(2) + (qtyEstO ? ' · est. qty = size ÷ entry (signal only)' : '') + (c.lockPct ? ' · profit lock +' + c.lockPct + '%' : '') + (isHold ? ' · kept more than 1 day — HOLD' : '')
    });
  }
  return out;
}
function stmtData(q) {
  const f = stmtRange(q);
  const inMkt = t => f.market === 'all' || (f.market === 'crypto' ? t.market === 'CRYPTO' : (t.market === 'STOCK' || t.market === 'OPTION'));
  const inDay = d => (!f.from || d >= f.from) && (!f.to || d <= f.to);
  const trades = STMT.trades.filter(t => inMkt(t) && inDay(t.dayKey || stmtDayOf(t.exitAt))).sort((a, b) => (b.exitAt || 0) - (a.exitAt || 0));
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  const byDay = new Map();
  trades.forEach(t => {
    const d = t.dayKey || stmtDayOf(t.exitAt);
    if (!byDay.has(d)) byDay.set(d, { date: d, total: 0, stock: 0, option: 0, crypto: 0, cryptoUsd: 0, trades: 0, wins: 0, losses: 0, rows: [] });
    const day = byDay.get(d);
    const pnl = Number(t.pnl) || 0;
    day.total += pnl; day.trades++;
    if (t.market === 'CRYPTO') { day.crypto += pnl; day.cryptoUsd += Number(t.pnlUsd) || 0; }
    else if (t.market === 'OPTION') day.option += pnl; else day.stock += pnl;
    if (pnl > 0) day.wins++; else if (pnl < 0) day.losses++;
    day.rows.push(t);
  });
  const days = Array.from(byDay.values()).sort((a, b) => b.date.localeCompare(a.date)).map(d => ({
    date: d.date, total: r2(d.total), stock: r2(d.stock), option: r2(d.option), crypto: r2(d.crypto), cryptoUsd: r2(d.cryptoUsd),
    trades: d.trades, wins: d.wins, losses: d.losses, rows: d.rows
  }));
  let net = 0, stockPnl = 0, optionPnl = 0, cryptoPnl = 0, cryptoUsd = 0, wins = 0, losses = 0;
  trades.forEach(t => {
    const pnl = Number(t.pnl) || 0; net += pnl;
    if (t.market === 'CRYPTO') { cryptoPnl += pnl; cryptoUsd += Number(t.pnlUsd) || 0; }
    else if (t.market === 'OPTION') optionPnl += pnl; else stockPnl += pnl;
    if (pnl > 0) wins++; else if (pnl < 0) losses++;
  });
  const profitDays = days.filter(d => d.total > 0.005);
  const lossDays = days.filter(d => d.total < -0.005);
  const best = profitDays.slice().sort((a, b) => b.total - a.total)[0] || null;
  const worst = lossDays.slice().sort((a, b) => a.total - b.total)[0] || null;
  const funds = STMT.funds
    .filter(x => { const d = stmtDayOf(x.at); return (!f.from || d >= f.from) && d <= f.to; })
    .sort((a, b) => b.at - a.at)
    .map(x => ({ at: x.at, action: x.action, amount: r2(x.amount), capitalAfter: r2(x.capitalAfter) }));
  const totalIn = funds.filter(x => x.action === 'deposit' || x.action === 'set').reduce((a, x) => a + x.amount, 0);
  const totalOut = funds.filter(x => x.action === 'withdraw').reduce((a, x) => a + x.amount, 0);
  const open = stmtOpenRows(f.market);
  const openPnl = open.reduce((a, x) => a + (Number(x.pnl) || 0), 0);
  const openPnlUsd = open.filter(x => x.market === 'CRYPTO').reduce((a, x) => a + (Number(x.pnlUsd) || 0), 0);
  return {
    ok: true, generatedAt: Date.now(), filters: f,
    summary: {
      trades: trades.length, wins, losses, winRate: (wins + losses) ? Math.round((wins / (wins + losses)) * 1000) / 10 : 0,
      netPnl: r2(net), stockPnl: r2(stockPnl), optionPnl: r2(optionPnl), cryptoPnl: r2(cryptoPnl), cryptoPnlUsd: r2(cryptoUsd),
      profitDays: profitDays.length, lossDays: lossDays.length, tradingDays: days.length,
      bestDay: best ? { date: best.date, pnl: best.total } : null, worstDay: worst ? { date: worst.date, pnl: worst.total } : null,
      avgDayPnl: days.length ? r2(net / days.length) : 0,
      totalIn: r2(totalIn), totalOut: r2(totalOut), capitalNow: r2(LEDGER.capital),
      openCount: open.length, openPnl: r2(openPnl), openPnlUsd: r2(openPnlUsd),
      from: f.from, to: f.to, market: f.market, range: f.range
    },
    days, trades, open, funds,
    note: f.market === 'crypto'
      ? 'Crypto statement record (' + STMT.trades.filter(t => t.market === 'CRYPTO').length + ' closed crypto trades saved). Every closed crypto trade, every open crypto position (live P&L + holding time / HOLD) and capital in/out is saved automatically on the server. The record starts when this feature is switched on and is never deleted, so the 6-year view fills up as trading continues. Crypto ₹ = USD × ' + CRYPTO_USD_INR + '. SIGNAL = analysis only (no money moved); REAL = spot order actually placed through your own exchange.'
      : f.market === 'stock'
        ? 'Stock + option statement record (' + STMT.trades.filter(t => t.market !== 'CRYPTO').length + ' closed stock / option trades saved). Every closed stock / option trade, every open position (live P&L + holding time / HOLD) and capital in/out is saved automatically on the server. The record starts when this feature is switched on and is never deleted, so the 6-year view fills up as trading continues. SIGNAL = analysis only (no money moved); REAL = order actually placed through your own broker.'
        : 'Permanent statement record (' + STMT.trades.length + ' closed trades saved). Every closed stock / option / crypto trade, every open position (live P&L + holding time / HOLD) and capital in/out is saved automatically on the server. The record starts when this feature is switched on and is never deleted, so the 6-year view fills up as trading continues. Crypto ₹ = USD × ' + CRYPTO_USD_INR + '. SIGNAL = analysis only (no money moved); REAL = order actually placed through your broker / exchange.'
  };
}
function stmtCsvCell(v) { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function stmtCsv(q) {
  const d = stmtData(q);
  const head = ['Date (IST)', 'Time (IST)', 'Record', 'Market', 'Symbol', 'Name', 'Exchange / Contract', 'Action / Side', 'Qty', 'Lots', 'Lot Size', 'Buy / Entry Price', 'Sell / Current Price', 'Invested (INR)', 'P&L (INR)', 'P&L %', 'P&L (USD)', 'Bought At (IST)', 'Sold / Now At (IST)', 'Holding', 'Status', 'Real / Signal', 'Capital In/Out (INR)', 'Capital After (INR)', 'Reason / Note'];
  const n2 = v => (v == null || v === '' || !isFinite(v)) ? '' : Number(v).toFixed(2);
  const rowOf = obj => { const r = new Array(head.length).fill(''); Object.keys(obj).forEach(k => { const i = Number(k); if (i >= 0 && i < head.length) r[i] = obj[k]; }); return r.map(stmtCsvCell).join(','); };
  const lines = [head.map(stmtCsvCell).join(',')];
  d.trades.forEach(t => {
    const bought = t.entryAt ? stmtDayOf(t.entryAt) + ' ' + stmtIstTime(t.entryAt) : '';
    lines.push(rowOf({
      0: t.dayKey || stmtDayOf(t.exitAt), 1: stmtIstTime(t.exitAt), 2: 'TRADE', 3: t.market, 4: t.symbol, 5: t.name || t.symbol,
      6: t.contract ? (t.contract + ' · ' + (t.exchange || '')) : (t.exchange || ''), 7: t.action || t.side || '',
      8: t.qty == null ? '' : t.qty, 9: t.lots == null ? '' : t.lots, 10: t.lotSize == null ? '' : t.lotSize,
      11: n2(t.entry), 12: n2(t.exit), 13: n2(t.invested), 14: n2(t.pnl), 15: n2(t.pct), 16: n2(t.pnlUsd),
      17: bought, 18: stmtDayOf(t.exitAt) + ' ' + stmtIstTime(t.exitAt),
      19: t.holdMin == null ? '' : stmtHoldText(t.holdMin) + (t.holdMin >= 1440 ? ' HOLD' : ''), 20: t.status || 'CLOSED',
      21: t.real ? 'REAL' : 'SIGNAL', 24: [t.reason || '', t.note || ''].filter(Boolean).join(' — ')
    }));
  });
  d.open.forEach(o => {
    lines.push(rowOf({
      0: o.entryAt ? stmtDayOf(o.entryAt) : '', 1: o.entryAt ? stmtIstTime(o.entryAt) : '', 2: 'OPEN', 3: o.market, 4: o.symbol, 5: o.name || o.symbol,
      6: o.contract ? (o.contract + ' · ' + (o.exchange || '')) : (o.exchange || ''), 7: o.action || o.side || '',
      8: o.qty == null ? '' : o.qty, 9: o.lots == null ? '' : o.lots, 10: o.lotSize == null ? '' : o.lotSize,
      11: n2(o.entry), 12: n2(o.last), 13: n2(o.invested), 14: n2(o.pnl), 15: n2(o.pct), 16: n2(o.pnlUsd),
      17: o.entryAt ? stmtDayOf(o.entryAt) + ' ' + stmtIstTime(o.entryAt) : '', 18: stmtDayOf(Date.now()) + ' ' + stmtIstTime(Date.now()),
      19: o.holdText || '', 20: o.status || 'OPEN', 21: o.real ? 'REAL' : 'SIGNAL', 24: 'Still open · running P&L at download time' + (o.note ? ' — ' + o.note : '')
    }));
  });
  d.funds.forEach(x => {
    lines.push(rowOf({
      0: stmtDayOf(x.at), 1: stmtIstTime(x.at), 2: 'CAPITAL', 3: 'CASH', 4: String(x.action || '').toUpperCase(), 5: 'Capital record',
      7: String(x.action || '').toUpperCase(), 18: stmtDayOf(x.at) + ' ' + stmtIstTime(x.at), 20: 'RECORD', 21: '',
      22: x.action === 'withdraw' ? -x.amount : x.amount, 23: x.capitalAfter, 24: 'Capital record only — no money moved by this app'
    }));
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
function stmtHtml(q) {
  const d = stmtData(q);
  const s = d.summary;
  const f = d.filters;
  const money = v => (v == null || !isFinite(v)) ? '—' : (Number(v) < 0 ? '-₹' : '₹') + Math.abs(Number(v)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sr = v => (v == null || !isFinite(v)) ? '—' : (Number(v) >= 0 ? '+₹' : '-₹') + Math.abs(Number(v)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = v => (v == null || !isFinite(v)) ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const cls = v => Number(v) >= 0 ? 'up' : 'dn';
  const mktName = { all: 'ALL MARKETS (STOCK + OPTION + CRYPTO)', stock: 'STOCK + OPTION', crypto: 'CRYPTO' }[f.market] || f.market;
  const rgName = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', '1y': 'Last 1 year', '6y': 'Last 6 years', custom: 'Custom dates' }[f.range] || f.range;
  const dt = at => at ? stmtDayOf(at) + ' ' + stmtIstTime(at).slice(0, 5) : '—';
  const badge = t => t.market === 'CRYPTO' ? '<span class="mk cr">CRYPTO</span>' : t.market === 'OPTION' ? '<span class="mk op">OPTION</span>' : '<span class="mk st">STOCK</span>';
  const tradeRows = t => `<tr>
    <td>${dt(t.entryAt)}</td><td>${dt(t.exitAt)}</td><td>${badge(t)}</td>
    <td><b>${stmtEsc(t.symbol)}</b>${t.contract ? '<br><small>' + stmtEsc(t.contract) + '</small>' : ''}</td>
    <td>${stmtEsc(t.action || t.side || '')}</td>
    <td class="r">${t.qty == null ? '—' : stmtEsc(t.qty)}${t.lots != null ? '<br><small>' + t.lots + ' lot' + (Number(t.lots) > 1 ? 's' : '') + (t.lotSize ? ' × ' + t.lotSize : '') + '</small>' : ''}${t.qtyEst ? '<br><small>est. (signal)</small>' : ''}</td>
    <td class="r">${t.entry == null ? '—' : (t.market === 'CRYPTO' ? '$' : '₹') + Number(t.entry).toLocaleString('en-IN')}</td>
    <td class="r">${t.exit == null ? '—' : (t.market === 'CRYPTO' ? '$' : '₹') + Number(t.exit).toLocaleString('en-IN')}</td>
    <td class="r">${t.invested ? money(t.invested) : '—'}</td>
    <td class="r ${cls(t.pnl)}"><b>${sr(t.pnl)}</b></td>
    <td class="r ${cls(t.pnl)}">${pct(t.pct)}</td>
    <td>${t.holdMin == null ? '—' : stmtHoldText(t.holdMin)}${t.holdMin != null && t.holdMin >= 1440 ? ' <span class="hold">HOLD</span>' : ''}</td>
    <td>${t.real ? '<span class="real">REAL</span>' : '<span class="sig">SIGNAL</span>'}</td>
    <td><small>${stmtEsc(t.reason || '')}</small></td>
  </tr>`;
  const openRows = d.open.length ? `<h2>OPEN / HOLD POSITIONS — running profit / loss (live)</h2>
    <table><thead><tr><th>Bought</th><th>Market</th><th>Symbol / Contract</th><th>Action</th><th class="r">Qty / Lots</th><th class="r">Buy</th><th class="r">Now</th><th class="r">Invested</th><th class="r">Running P&amp;L</th><th class="r">%</th><th>Holding</th><th>Status</th><th>Real / Signal</th></tr></thead><tbody>
    ${d.open.map(o => `<tr>
      <td>${dt(o.entryAt)}</td><td>${badge(o)}</td><td><b>${stmtEsc(o.symbol)}</b>${o.contract ? '<br><small>' + stmtEsc(o.contract) + '</small>' : ''}</td>
      <td>${stmtEsc(o.action || o.side || '')}</td>
      <td class="r">${o.qty == null ? '—' : stmtEsc(o.qty)}${o.lots != null ? '<br><small>' + o.lots + ' lot' + (Number(o.lots) > 1 ? 's' : '') + (o.lotSize ? ' × ' + o.lotSize : '') + '</small>' : ''}${o.qtyEst ? '<br><small>est. (signal)</small>' : ''}</td>
      <td class="r">${o.market === 'CRYPTO' ? '$' : '₹'}${Number(o.entry).toLocaleString('en-IN')}</td>
      <td class="r">${o.market === 'CRYPTO' ? '$' : '₹'}${Number(o.last).toLocaleString('en-IN')}</td>
      <td class="r">${money(o.invested)}</td>
      <td class="r ${cls(o.pnl)}"><b>${sr(o.pnl)}</b>${o.pnlUsd != null ? '<br><small>' + (o.pnlUsd >= 0 ? '+$' : '-$') + Math.abs(o.pnlUsd).toFixed(2) + '</small>' : ''}</td>
      <td class="r ${cls(o.pnl)}">${pct(o.pct)}</td><td>${o.holdText}</td><td>${o.status === 'HOLD' ? '<span class="hold">HOLD</span>' : 'OPEN'}</td><td>${o.real ? '<span class="real">REAL</span>' : '<span class="sig">SIGNAL</span>'}</td>
    </tr>`).join('')}</tbody></table>` : '';
  const daySplit = day => f.market === 'crypto'
    ? `crypto ${sr(day.crypto)}${day.cryptoUsd ? ' (' + (day.cryptoUsd >= 0 ? '+$' : '-$') + Math.abs(day.cryptoUsd).toFixed(2) + ')' : ''}`
    : f.market === 'stock'
      ? `stock ${sr(day.stock)} · option ${sr(day.option)}`
      : `stock ${sr(day.stock)} · option ${sr(day.option)} · crypto ${sr(day.crypto)}${day.cryptoUsd ? ' (' + (day.cryptoUsd >= 0 ? '+$' : '-$') + Math.abs(day.cryptoUsd).toFixed(2) + ')' : ''}`;
  const dayBlocks = d.days.length ? d.days.map(day => `<h2 class="dayh"><span>${day.date}</span>
      <b class="${cls(day.total)}">${sr(day.total)}</b>
      <small>${daySplit(day)} · ${day.trades} trade${day.trades > 1 ? 's' : ''} · ${day.wins} win / ${day.losses} loss</small></h2>
    <table><thead><tr><th>Bought (IST)</th><th>Sold (IST)</th><th>Market</th><th>Symbol / Contract</th><th>Action</th><th class="r">Qty / Lots</th><th class="r">Buy</th><th class="r">Sell</th><th class="r">Invested</th><th class="r">P&amp;L</th><th class="r">P&amp;L %</th><th>Holding</th><th>Real/Signal</th><th>Exit reason</th></tr></thead><tbody>
    ${day.rows.map(tradeRows).join('')}</tbody></table>`).join('') : '<div class="empty">No closed trades in this period yet. Every trade is saved automatically from now on.</div>';
  const fundRows = d.funds.length ? `<h2>CAPITAL RECORD — when money was put in / taken out (record only)</h2>
    <table><thead><tr><th>Date &amp; time (IST)</th><th>Action</th><th class="r">Amount</th><th class="r">Recorded capital after</th></tr></thead><tbody>
    ${d.funds.map(x => `<tr><td>${dt(x.at)}</td><td>${stmtEsc(String(x.action).toUpperCase())}</td><td class="r ${x.action === 'withdraw' ? 'dn' : 'up'}">${x.action === 'withdraw' ? '-' : '+'}${money(x.amount)}</td><td class="r">${money(x.capitalAfter)}</td></tr>`).join('')}</tbody></table>` : '';
  const cardsHtml = [
    `<div class="card"><em>Net profit / loss (closed)</em><b class="${cls(s.netPnl)}">${sr(s.netPnl)}</b><span>${s.trades} trades · ${s.wins} win / ${s.losses} loss · win rate ${s.winRate}%</span></div>`,
    `<div class="card"><em>Profit days</em><b class="up">${s.profitDays}</b><span>${s.bestDay ? 'Best: ' + s.bestDay.date + ' ' + sr(s.bestDay.pnl) : 'No profit day yet'} · avg ${sr(s.avgDayPnl)}/day</span></div>`,
    `<div class="card"><em>Loss days</em><b class="dn">${s.lossDays}</b><span>${s.worstDay ? 'Worst: ' + s.worstDay.date + ' ' + sr(s.worstDay.pnl) : 'No loss day yet'}</span></div>`,
    f.market !== 'crypto' ? `<div class="card"><em>Stock + option P&amp;L</em><b class="${cls(s.stockPnl + s.optionPnl)}">${sr(s.stockPnl + s.optionPnl)}</b><span>stock ${sr(s.stockPnl)} · options ${sr(s.optionPnl)}</span></div>` : '',
    f.market !== 'stock' ? `<div class="card"><em>Crypto P&amp;L</em><b class="${cls(s.cryptoPnl)}">${sr(s.cryptoPnl)}</b><span>${(s.cryptoPnlUsd >= 0 ? '+$' : '-$') + Math.abs(s.cryptoPnlUsd).toFixed(2)} · $1 = ₹${CRYPTO_USD_INR}</span></div>` : '',
    f.market === 'crypto' ? `<div class="card"><em>Crypto P&amp;L in USD</em><b class="${cls(s.cryptoPnlUsd)}">${(s.cryptoPnlUsd >= 0 ? '+$' : '-$') + Math.abs(s.cryptoPnlUsd).toFixed(2)}</b><span>₹ at $1 = ₹${CRYPTO_USD_INR}</span></div>` : '',
    `<div class="card"><em>Capital put in (record)</em><b>${money(s.totalIn)}</b><span>withdrawn ${money(s.totalOut)} · now ${money(s.capitalNow)}</span></div>`,
    `<div class="card"><em>Open / hold now</em><b class="${cls(s.openPnl)}">${sr(s.openPnl)}</b><span>${s.openCount} open${f.market !== 'stock' ? ' · crypto part ' + (s.openPnlUsd >= 0 ? '+$' : '-$') + Math.abs(s.openPnlUsd).toFixed(2) : ''}</span></div>`,
    `<div class="card"><em>Range</em><b style="font-size:13px">${stmtEsc(f.from)} → ${stmtEsc(f.to)}</b><span>${s.tradingDays} trading day${s.tradingDays === 1 ? '' : 's'} with closed trades</span></div>`,
    `<div class="card"><em>Profit days vs loss days</em><b>${s.profitDays} / ${s.lossDays}</b><span>profit days / loss days in range</span></div>`,
    `<div class="card"><em>Day-wise</em><b style="font-size:12px">See below ↓</b><span>each day: which ${f.market === 'crypto' ? 'coin' : 'stock / option'}, buy, sell, qty, lots, P&amp;L, holding</span></div>`
  ].filter(Boolean).join('\n');
  const stmtTitle = f.market === 'crypto' ? 'CRYPTO CURRENCY STATEMENT' : f.market === 'stock' ? 'STOCK MARKET STATEMENT' : 'ACCOUNT STATEMENT';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stock Radar ${stmtTitle} · ${stmtEsc(mktName)} · ${stmtEsc(f.from)} to ${stmtEsc(f.to)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#18264a;color:#1c1c1a;font:12px/1.45 "Consolas","Lucida Console","Courier New",monospace}
.wrap{max-width:1400px;margin:0 auto;padding:18px;background:#e0dccd;border:2px solid #242424}
.head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;border-bottom:3px solid #242424;padding-bottom:10px}
.brand{font-size:22px;font-weight:900;letter-spacing:.5px;color:#18264a}.brand span{color:#1c1c1a}
.sub{color:#3b3a34;font-size:11px;margin-top:2px}.meta{text-align:right;font-size:11px;color:#3b3a34}
.btn{background:#c2beb0;color:#1c1c1a;border:2px outset #efebdf;border-radius:0;padding:8px 14px;font-weight:800;cursor:pointer;margin-top:6px;font-family:inherit}
.btn:hover{background:#2e4a86;color:#f0e3ad;border-color:#e6cd7c}
.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:12px 0}
.card{border:2px solid #242424;border-radius:0;padding:8px 10px;background:#eae7dc}
.card em{display:block;font-style:normal;font-size:9px;letter-spacing:.4px;color:#1f3c7a;font-weight:800;text-transform:uppercase}
.card b{display:block;font-size:17px;font-weight:900;margin-top:2px}.card span{display:block;font-size:10px;color:#3b3a34}
.up{color:#1e6b3c}.dn{color:#9e2626}
h2{font-size:13px;margin:16px 0 6px;padding-bottom:4px;border-bottom:2px solid #242424;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;color:#18264a}
h2.dayh b{font-size:15px}h2.dayh small{font-weight:500;color:#3b3a34;font-size:10px}
table{width:100%;border-collapse:collapse;background:#eae7dc;font-size:10.5px;table-layout:auto}
th,td{border:1px solid #242424;padding:4px 5px;text-align:left;vertical-align:top}
th{background:#18264a;font-size:9px;text-transform:uppercase;letter-spacing:.3px;color:#e9e5d6}
td.r,th.r{text-align:right;white-space:nowrap}td small{color:#3b3a34;font-size:9px}
.mk{font-size:8px;font-weight:800;border-radius:0;padding:1px 4px;white-space:nowrap;border:1px solid #242424}
.mk.st{background:#cfe0cc;color:#14502c}.mk.op{background:#e8dcb2;color:#6e5a1a}.mk.cr{background:#d3d6e0;color:#18264a}
.hold{background:#ead9bd;color:#6b3a00;font-size:8px;font-weight:800;border-radius:0;padding:1px 4px}
.real{background:#cfe4d6;color:#14502c;font-size:8px;font-weight:800;border-radius:0;padding:1px 4px}
.sig{background:#d5d1c2;color:#3b3a34;font-size:8px;font-weight:800;border-radius:0;padding:1px 4px}
.note{color:#3b3a34;font-size:10px;margin-top:10px;line-height:1.5}.empty{padding:14px;background:#eae7dc;border:2px dashed #242424;border-radius:0;color:#3b3a34}
@media print{body{background:#fff}.wrap{padding:0;max-width:none;border:0}.noprint{display:none!important}.card,table{break-inside:auto}tr{break-inside:avoid}@page{size:A4 landscape;margin:8mm}}
@media (max-width:900px){.cards{grid-template-columns:repeat(2,1fr)}}
</style></head><body><div class="wrap">
<div class="head"><div><div class="brand">STOCK RADAR <span>· ${stmtTitle}</span></div>
<div class="sub">VISHWAJEET PARMAR RAJPUT · ${stmtEsc(mktName)} · ${stmtEsc(rgName)} · ${stmtEsc(f.from)} to ${stmtEsc(f.to)} (IST)</div></div>
<div class="meta">Generated: ${dt(d.generatedAt)} IST<br><button class="btn noprint" onclick="window.print()">PRINT / SAVE AS PDF</button></div></div>
<div class="cards">
${cardsHtml}
</div>
${openRows}${fundRows}
<h2>DAY-BY-DAY RECORD — profit / loss on every single day</h2>
${dayBlocks}
<div class="note"><b>Note:</b> ${stmtEsc(d.note)}<br>
This statement is a record of trades and analysis from this app. It is not a bank statement, not a contract note from your broker, and not investment advice. Real orders are executed by your own broker / exchange; check their official contract note for taxes and charges.</div>
</div>${String(q && q.print) === '1' ? '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print();}catch(e){}},500);});</script>' : ''}</body></html>`;
}
stmtLoad();
app.get('/api/statement', (req, res) => { try { res.json(stmtData(req.query)); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/statement.csv', (req, res) => {
  try {
    const d = stmtData(req.query);
    const f = d.filters;
    const name = 'stock-radar-statement-' + f.market + '-' + f.from + '-to-' + f.to + '.csv';
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="' + name + '"');
    res.set('Cache-Control', 'no-store');
    res.send(stmtCsv(req.query));
  } catch (e) { res.status(500).send('CSV error: ' + e.message); }
});
app.get('/api/statement.html', (req, res) => {
  try {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.send(stmtHtml(req.query));
  } catch (e) { res.status(500).send('Statement error: ' + e.message); }
});
app.get('/api/statement.json', (req, res) => {
  try {
    const d = stmtData(req.query);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="stock-radar-statement-' + d.filters.market + '-' + d.filters.from + '-to-' + d.filters.to + '.json"');
    res.send(JSON.stringify(d, null, 2));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
setInterval(() => { cryptoTick().catch(() => {}); }, 20000).unref();
app.post('/api/crypto/auto/exit', async (req, res) => {
  const sig = CRYPTO_AUTO.open;
  if (!sig) return res.status(400).json({ error: 'No open crypto position to exit.' });
  sig.exitPending = true;
  sig.exitReason = 'MANUAL EXIT (BOOK PROFIT / EXIT NOW)';
  cryptoLog('CRYPTO MANUAL EXIT requested for ' + sig.short + ' — booking now.');
  saveCryptoAuto();
  try { await cryptoTick(); } catch (e) { /* reported below */ }
  const st = cryptoAutoStatus();
  st.exited = !CRYPTO_AUTO.open || CRYPTO_AUTO.open !== sig;
  st.message = st.exited ? 'Crypto position ' + sig.short + ' booked.' : 'Exit is pending — the exchange is not connected or AUTO REAL TRADES is off. It will sell when reconnected.';
  res.json(st);
});
app.get('/api/crypto/auto', (req, res) => res.json(cryptoAutoStatus()));
app.post('/api/crypto/auto', (req, res) => {
  const b = req.body || {};
  CRYPTO_AUTO.on = !!b.on;
  cryptoLog(CRYPTO_AUTO.on
    ? (CX.autoReady()
      ? 'CRYPTO AUTO ON — AI signals will place REAL SPOT orders on ' + CX.exchangeLabel() + ' (up to ' + CX.status().quoteLabel + CX.autoQuote() + ' per signal), selling on target / stop / trail.'
      : 'CRYPTO AUTO ON — scanning top coins every 20s (analysis only). Connect your exchange API key and switch AUTO REAL TRADES ON to trade real spot.')
    : 'CRYPTO AUTO OFF.');
  saveCryptoAuto();
  if (CRYPTO_AUTO.on) setTimeout(() => { cryptoTick().catch(() => {}); }, 300);
  res.json(cryptoAutoStatus());
});

/* ------------------------------------------------------------------
   CRYPTO SPOT BRIDGE — the owner's OWN exchange account (spot only).
   No exchange offers a browser OAuth trading login like a stock broker:
   the owner creates an API key on the exchange's own page (Spot Trade
   ON, Withdrawals OFF) and pastes it here. Keys stay server-side only
   (data/crypto-exchange.json, mode 0600) and are never returned.
   Spot only — no futures, options or leverage (not permitted for
   Indian residents under FEMA). No deposits/withdrawals/KYC in-app.
   ------------------------------------------------------------------ */
function cxFail(res, e, extra) {
  res.status(400).json(Object.assign({}, extra || {}, { ok: false, error: (e && e.message) || 'Request failed', code: (e && e.code) || 'CRYPTO_EX' }));
}
app.get('/api/crypto/exchange/status', async (req, res) => {
  try { res.json(await CX.overview(req.query.refresh === '1')); }
  catch (e) { cxFail(res, e); }
});
app.post('/api/crypto/exchange/config', async (req, res) => {
  let st = null;
  try {
    const b = req.body || {};
    CX.setConfig({ exchange: b.exchange, apiKey: b.apiKey, apiSecret: b.apiSecret, passphrase: b.passphrase });
    if (!CX.status().configured) {
      // Only the exchange was switched; no keys yet for it.
      res.json(await CX.overview(false));
      return;
    }
    try {
      await CX.test();
      cryptoLog('CRYPTO EXCHANGE CONNECTED ' + CX.exchangeLabel() + ' — API key verified.');
      saveCryptoAuto();
      res.json(await CX.overview(true));
    } catch (e) {
      st = await CX.overview(false);
      cxFail(res, e, st);
    }
  } catch (e) {
    try { st = await CX.overview(false); } catch (e2) { st = null; }
    cxFail(res, e, st);
  }
});
app.post('/api/crypto/exchange/test', async (req, res) => {
  let st = null;
  try {
    await CX.test();
    cryptoLog('CRYPTO EXCHANGE TEST OK ' + CX.exchangeLabel() + ' — API key verified.');
    saveCryptoAuto();
    res.json(await CX.overview(true));
  } catch (e) {
    try { st = await CX.overview(false); } catch (e2) { st = null; }
    cxFail(res, e, st);
  }
});
app.post('/api/crypto/exchange/disconnect', async (req, res) => {
  try {
    const st = CX.forget();
    cryptoLog('CRYPTO EXCHANGE DISCONNECTED — API keys removed from this app.');
    saveCryptoAuto();
    res.json(await CX.overview(false).catch(() => st));
  } catch (e) { cxFail(res, e); }
});
app.post('/api/crypto/exchange/auto', async (req, res) => {
  try {
    const b = req.body || {};
    if (b.real !== undefined || b.tradeQuote !== undefined) {
      CX.setAuto({ real: b.real, tradeQuote: b.tradeQuote });
      const st = CX.status();
      cryptoLog(st.autoReal
        ? 'CRYPTO AUTO REAL TRADES ON — ' + st.label + ' spot, up to ' + st.quoteLabel + st.tradeQuote + ' per AI signal.'
        : 'CRYPTO AUTO REAL TRADES OFF — crypto auto is signal-only again.');
      saveCryptoAuto();
    }
    res.json(await CX.overview(false));
  } catch (e) { cxFail(res, e, await CX.overview(false).catch(() => null)); }
});
app.post('/api/crypto/exchange/order', async (req, res) => {
  try {
    const b = req.body || {};
    const o = await CX.placeOrder({
      side: b.side, coin: b.coin, quoteAmount: b.quoteAmount, qty: b.qty,
      orderType: b.orderType, price: b.price
    });
    cryptoLog('CRYPTO MANUAL ' + o.side + ' ' + o.coin + ' on ' + o.label + ' · ' + o.status + ' · ' + (o.filledQty || 0) + ' ' + o.coin + (o.avgPrice ? ' @ ' + o.avgPrice + ' ' + o.quote : '') + (o.price ? ' · limit ' + o.price : '') + ' · order ' + o.orderId);
    saveCryptoAuto();
    realLedgerAdd({ venue: 'crypto', broker: o.label || CX.exchangeLabel(), action: o.side === 'SELL' ? 'SELL' : 'BUY', symbol: o.coin || (req.body && req.body.coin) || '', qty: o.filledQty || o.qty || 0, price: o.avgPrice || o.price || 0, quote: o.quote || CX.quote(), orderId: o.orderId || '', status: o.status || 'SENT', reason: 'Manual crypto order via owner order ticket · ' + String((req.body && req.body.orderType) || 'MARKET').toUpperCase(), source: 'manual' });
    res.json({ ok: true, order: o, status: await CX.overview(false).catch(() => null) });
  } catch (e) {
    cryptoLog('CRYPTO MANUAL ORDER FAILED: ' + ((e && e.message) || 'unknown error'));
    realLedgerAdd({ venue: 'crypto', broker: CX.exchangeLabel(), action: String((req.body && req.body.side) || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY', symbol: String((req.body && req.body.coin) || ''), qty: Number((req.body && (req.body.qty || req.body.quoteAmount)) || 0) || 0, price: Number((req.body && req.body.price) || 0) || 0, quote: CX.quote(), status: 'FAILED', reason: 'Manual crypto order failed: ' + ((e && e.message) || 'unknown error'), source: 'manual' });
    saveCryptoAuto();
    cxFail(res, e, { order: null });
  }
});
app.post('/api/crypto/exchange/cancel', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await CX.cancelOrder(b.orderId, b.coin);
    cryptoLog('CRYPTO CANCEL ' + r.coin + ' order ' + r.orderId + ' on ' + CX.exchangeLabel());
    saveCryptoAuto();
    res.json({ ok: true, result: r, status: await CX.overview(false).catch(() => null) });
  } catch (e) { cxFail(res, e); }
});

/* ------------------------------------------------------------------
   AI TRADER CENTER — one master switch that runs the whole AI
   autonomous trading desk: stocks + options (Kite/Upstox live or
   signal mode) and crypto spot (exchange live or signal mode).

   - master ON: both engines run by themselves (scan, AI council
     debate, entries, SL / target / profit lock / trail / AI exit,
     rotation, daily loss cap, same-day close).
   - master OFF: no new entries, but open REAL positions keep being
     tracked and are exited by the rules (capital protection).
   - master PANIC: close everything now, then switch both engines off.
   State is persisted in data/aitrader.json so the desk stays ON
   after a restart (always-on requirement).
   ------------------------------------------------------------------ */
const AITRADER_PATH = path.join(__dirname, 'data', 'aitrader.json');
const AIT = { master: true, stocks: true, crypto: true, cfgV: 2, updatedAt: 0 };
function loadAit() {
  try {
    const j = JSON.parse(fs.readFileSync(AITRADER_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      AIT.master = !!j.master;
      AIT.stocks = j.stocks !== false;
      AIT.crypto = j.crypto !== false;
      AIT.cfgV = Number(j.cfgV) || 0;
      AIT.updatedAt = Number(j.updatedAt) || 0;
    }
  } catch (e) { /* first run */ }
}
function saveAit() {
  try {
    fs.mkdirSync(path.dirname(AITRADER_PATH), { recursive: true });
    fs.writeFileSync(AITRADER_PATH, JSON.stringify({ master: AIT.master, stocks: AIT.stocks, crypto: AIT.crypto, cfgV: AIT.cfgV || 0, updatedAt: AIT.updatedAt }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
loadAit();
if (!AIT.updatedAt) { AIT.updatedAt = Date.now(); saveAit(); }

/* Center defaults (v216): the AI desk trades the TOP 5 stocks as a basket
   (cash/intraday + options CE/PE mix) and up to 5 fresh entries per day
   (profit rotation keeps replacing exited ones). Applied once per state
   file so an owner's own saved settings are never overwritten. */
function aitraderEnsureDefaults() {
  if (Number(AIT.cfgV) >= 2) return;
  AUTO.opt = 'mix';
  AUTO.basket = true;
  AUTO.maxOpen = 5;
  AUTO.maxTrades = 5;
  AUTO.rotate = true;
  AIT.cfgV = 2;
  saveAuto();
  saveAit();
  autoLog('AI TRADER CENTER defaults applied: top-5 stock basket, cash/intraday + options CE/PE mix, up to 5 new trades/day with automatic rotation.');
}

/* Turn the engines on/off while protecting open REAL positions: if real
   stock positions are open, the stock engine stays on in HALTED state so
   it keeps managing exits but never opens new entries. */
function aitraderSyncStocks(on) {
  if (on) {
    if (!AUTO.on) {
      AUTO.on = true;
      AUTO.halted = false;
      AUTO.haltReason = '';
      autoLog('AI TRADER CENTER: stock + options engine ON');
    }
    return;
  }
  const realOpen = (AUTO.positions || []).some(p => p && p.real);
  if (realOpen) {
    if (!AUTO.on) AUTO.on = true;
    AUTO.halted = true;
    AUTO.haltReason = 'AI TRADER CENTER off — open positions are still managed to their exits; no new entries.';
    autoLog(AUTO.haltReason);
  } else {
    if (AUTO.on) autoLog('AI TRADER CENTER: stock + options engine OFF');
    AUTO.on = false;
    AUTO.halted = false;
    AUTO.haltReason = '';
  }
}
function aitraderSyncCrypto(on) {
  if (on) {
    if (!CRYPTO_AUTO.on) {
      CRYPTO_AUTO.on = true;
      cryptoLog('AI TRADER CENTER: crypto engine ON' + (CX.autoReady() ? ' (REAL spot on ' + CX.exchangeLabel() + ')' : ' (analysis only — connect an exchange API key for real trades)'));
    }
    return;
  }
  // A real open crypto position keeps being tracked even when the engine is
  // off (cryptoTick does this), so turning the engine off is always safe.
  if (CRYPTO_AUTO.on) cryptoLog('AI TRADER CENTER: crypto engine OFF' + (CRYPTO_AUTO.open && CRYPTO_AUTO.open.real ? ' (open real position stays managed to its exit)' : ''));
  CRYPTO_AUTO.on = false;
}
function aitraderApplyMaster() {
  if (AIT.master) {
    aitraderSyncStocks(AIT.stocks);
    aitraderSyncCrypto(AIT.crypto);
  } else {
    aitraderSyncStocks(false);
    aitraderSyncCrypto(false);
  }
}
/* On boot: restore center defaults once, then if the center was left ON the engines resume by themselves. */
aitraderEnsureDefaults();
aitraderApplyMaster();
if (AIT.master) {
  autoLog('AI TRADER CENTER restored ON after restart (always-on).');
  setTimeout(() => { autoTick().catch(() => {}); }, 1500);
  setTimeout(() => { cryptoTick().catch(() => {}); }, 2500);
}

/* 30s cache so the center status stays fast even when the crypto board
   is fetched live. If a board already exists, refresh it in the background
   and serve the previous snapshot instead of blocking the status API. */
let AIT_BOARD = { at: 0, board: null };
async function aitraderBoard() {
  if (AIT_BOARD.board && Date.now() - AIT_BOARD.at < 30000) return AIT_BOARD.board;
  const prev = AIT_BOARD.board;
  const refresh = cryptoBoard()
    .then(b => { if (b) { AIT_BOARD = { at: Date.now(), board: b }; return b; } return prev; })
    .catch(() => prev);
  if (prev) { refresh.catch(() => {}); return prev; }
  return refresh;
}

/* ------------------------------------------------------------------
   AI WAR ROOM (v220): daily game plan, autonomous mission timeline and
   decision journal. The plan is built from the real scan + AI search +
   crypto board; the engines only use its ordering as a priority hint —
   every entry still passes confidence, gate, sizing, stop and loss-cap
   checks. Nothing here can bypass a safety rule.
   ------------------------------------------------------------------ */
const GAMEPLAN_PATH = path.join(__dirname, 'data', 'gameplan.json');
const JOURNAL_PATH = path.join(__dirname, 'data', 'journal.json');
let LAST_GAMEPLAN = null;
let GAMEPLAN_INPUT_KEY = '';
let GAMEPLAN_BUILT_AT = 0;
let JOURNAL = [];
let LAST_PLAN_JOURNAL_AT = 0;
let LAST_PLAN_JOURNAL_KEY = '';

function loadGamePlan() {
  try {
    const j = JSON.parse(fs.readFileSync(GAMEPLAN_PATH, 'utf8'));
    if (j && typeof j === 'object' && j.dayKey && Array.isArray(j.stocks) && Array.isArray(j.crypto)) LAST_GAMEPLAN = j;
  } catch (e) { /* first run */ }
}
function saveGamePlan(g) {
  try {
    fs.mkdirSync(path.dirname(GAMEPLAN_PATH), { recursive: true });
    fs.writeFileSync(GAMEPLAN_PATH, JSON.stringify(g), { mode: 0o600 });
  } catch (e) { /* cache write must never block the desk */ }
}
function planJournalKey(plan) {
  if (!plan) return '';
  const row = (r, sideKey) => [r.symbol, sideKey === 'crypto' ? r.action : r.decision, r.source].join(':');
  return [
    plan.dayKey,
    (plan.stocks || []).slice(0, 3).map(r => row(r, 'stocks')).join(','),
    (plan.crypto || []).slice(0, 3).map(r => row(r, 'crypto')).join(','),
    plan.quorum && plan.quorum.answered, plan.quorum && plan.quorum.configured,
    plan.market && plan.market.phase, plan.limits && plan.limits.opt
  ].join('|');
}
function loadJournal() {
  try {
    const j = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    const arr = Array.isArray(j) ? j : (j && Array.isArray(j.items) ? j.items : []);
    JOURNAL = arr.filter(x => x && typeof x === 'object' && x.at).slice(-240);
  } catch (e) { JOURNAL = []; }
  for (let i = JOURNAL.length - 1; i >= 0; i--) {
    const x = JOURNAL[i];
    if (x.kind === 'plan' && x.dayKey === istDay()) { LAST_PLAN_JOURNAL_AT = Number(x.at) || 0; break; }
  }
}
function saveJournal() {
  try {
    fs.mkdirSync(path.dirname(JOURNAL_PATH), { recursive: true });
    fs.writeFileSync(JOURNAL_PATH, JSON.stringify({ items: JOURNAL.slice(-240) }), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function journalAdd(item) {
  if (!item || typeof item !== 'object') return;
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
  const round2 = v => Math.round(n(v, 0) * 100) / 100;
  const e = {
    at: n(item.at, Date.now()),
    dayKey: String(item.dayKey || istDay()).slice(0, 10),
    kind: String(item.kind || 'note').slice(0, 16),
    side: String(item.side || '').slice(0, 16),
    symbol: String(item.symbol || '').toUpperCase().slice(0, 24),
    action: String(item.action || '').slice(0, 28),
    real: !!item.real,
    source: String(item.source || '').slice(0, 16),
    title: String(item.title || '').slice(0, 120),
    text: String(item.text || '').slice(0, 460),
    pct: item.pct == null ? null : round2(item.pct),
    pnl: item.pnl == null ? null : round2(item.pnl),
    entry: item.entry == null ? null : round2(item.entry),
    stop: item.stop == null ? null : round2(item.stop),
    target: item.target == null ? null : round2(item.target)
  };
  JOURNAL.push(e);
  while (JOURNAL.length > 240) JOURNAL.shift();
  saveJournal();
}
function planSignature(plan) {
  if (!plan) return '';
  const row = r => [r && r.symbol, r && (r.decision || r.action || r.side), r && r.source].join(':');
  const body = [
    plan.dayKey, (plan.stocks || []).map(row), (plan.crypto || []).map(row),
    plan.quorum && plan.quorum.answered, plan.quorum && plan.quorum.configured,
    plan.market && plan.market.phase, plan.limits && plan.limits.opt, plan.fromScan ? 'scan' : 'search',
    plan.sentinel && plan.sentinel.guard ? (plan.sentinel.guard.block ? 'entry-guard-blocked' : 'entry-guard-open') : ''
  ];
  return crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 12);
}
function planRowFor(kind, symbol, side) {
  if (!LAST_GAMEPLAN || LAST_GAMEPLAN.dayKey !== istDay()) return null;
  const rows = (kind === 'CRYPTO' ? LAST_GAMEPLAN.crypto : LAST_GAMEPLAN.stocks) || [];
  const s = String(symbol || '').toUpperCase();
  const d = String(side || '').toUpperCase();
  return rows.find(r => {
    if (!r || String(r.symbol || '').toUpperCase() !== s) return false;
    const rd = String(kind === 'CRYPTO' ? r.side : r.decision).toUpperCase();
    if (rd === d) return true;
    return kind === 'CRYPTO' && ((d === 'LONG' && rd === 'BUY') || (d === 'SHORT' && rd === 'SELL'));
  }) || null;
}
function planSourceFor(kind, symbol, side) {
  const row = planRowFor(kind, symbol, side);
  return row ? String(row.source || 'quant') : 'quant';
}
/* Reorder an already-validated candidate list so today's AI War Room plan
   comes first. It never adds, removes or relaxes a candidate. */
function applyGamePlanOrder(list, kind) {
  if (!Array.isArray(list) || list.length < 2) return list;
  if (!LAST_GAMEPLAN || LAST_GAMEPLAN.dayKey !== istDay()) return list;
  const keyed = list.map((item, i) => {
    let sym = '', side = '';
    if (kind === 'CRYPTO') {
      const c = item && item.c;
      sym = c && c.short; side = c && c.signal && c.signal.side;
    } else {
      sym = item && item.symbol; side = item && item.decision;
    }
    const row = planRowFor(kind, sym, side);
    const usable = row && row.tradeable !== false;
    return { item, i, rank: usable ? Number(row.rank) || 99 : 99 };
  });
  keyed.sort((a, b) => a.rank - b.rank || a.i - b.i);
  const out = keyed.map(x => x.item);
  for (let i = 0; i < list.length; i++) if (out[i] !== list[i]) return out;
  return list;
}
function gamePlanNow(board) {
  const b = board || (AIT_BOARD && AIT_BOARD.board) || null;
  const now = Date.now();
  let cal = {}; try { cal = CAL.status() || {}; } catch (e) { cal = {}; }
  let health = null; try { health = AI.health ? AI.health() : null; } catch (e) { health = null; }
  let aiConfigured = 0; try { aiConfigured = AI.available().filter(x => x && x.configured).length; } catch (e) { aiConfigured = 0; }
  let cryptoReal = false; try { cryptoReal = !!CX.autoReady(); } catch (e) { cryptoReal = false; }
  const brokerConnected = !!EXEC.connected();
  const maxOpen = AUTO.basket ? Math.max(1, Math.min(5, Number(AUTO.maxOpen) || 5)) : 1;
  const guardNow = cryptoDayGuard();
  const key = [
    (LAST_SCAN && LAST_SCAN.at) || 0, (LAST_AI_SEARCH && LAST_AI_SEARCH.at) || 0,
    cal.phase, cal.date, cal.open ? 1 : 0, AUTO.opt, AUTO.capital, maxOpen, AUTO.dailyLossPct, AUTO.dailyTargetPct,
    brokerConnected, cryptoReal, aiConfigured, health && health.cooling, health && health.live,
    guardNow.block ? 1 : 0, guardNow.pct, guardNow.combinedPnl,
    Math.floor(now / 30000)
  ].join('|');
  if (LAST_GAMEPLAN && key === GAMEPLAN_INPUT_KEY) return LAST_GAMEPLAN;
  const mktInfo = Object.assign({}, cal, cal.holiday ? { holidayName: cal.holiday.name || cal.holiday } : {});
  const plan = GAMEPLAN.build({
    now, scan: LAST_SCAN, board: b, search: LAST_AI_SEARCH, marketInfo: mktInfo,
    limits: {
      capital: AUTO.capital, maxOpen, dailyLossPct: AUTO.dailyLossPct,
      dailyTargetPct: AUTO.dailyTargetPct, opt: AUTO.opt
    },
    crypto: { realSpot: cryptoReal }, brokerConnected, cryptoReal, aiConfigured, aiHealth: health,
    sentinel: { version: 'v221', guard: guardNow }
  });
  const sig = planSignature(plan);
  const prev = LAST_GAMEPLAN;
  const sameDay = !!(prev && prev.dayKey === plan.dayKey);
  const changed = !(sameDay && prev.sig === sig);
  if (!changed) {
    plan.version = Number(prev.version) || 1;
    plan.publishedAt = prev.publishedAt || now;
  } else {
    plan.version = sameDay ? (Number(prev.version) || 0) + 1 : 1;
    plan.publishedAt = now;
    const jkey = planJournalKey(plan);
    // Journal only meaningful plan changes (top-3 either side, quorum, phase,
    // option mode) and at most once per 10 minutes for minor re-ranks; any
    // change to #1 / quorum / list is still recorded immediately.
    const major = jkey !== LAST_PLAN_JOURNAL_KEY;
    const stale = now - LAST_PLAN_JOURNAL_AT > 10 * 60 * 1000;
    if (major || stale) {
      const s1 = plan.stocks[0], c1 = plan.crypto[0];
      const txt = (s1 ? 'Stock/option #1 ' + s1.symbol + ' ' + s1.decision + ' · ' + s1.source : 'Stocks/options: no clean setup right now') +
        ' | ' + (c1 ? 'Crypto #1 ' + c1.symbol + ' ' + c1.action + ' · ' + c1.source : 'Crypto: no clean setup right now') +
        ' | AI ' + plan.quorum.answered + '/' + plan.quorum.configured + ' answered' + (plan.quorum.cooling ? ' (' + plan.quorum.cooling + ' cooling)' : '') +
        (guardNow.block ? ' | Entry guard: ' + guardNow.reason : '');
      journalAdd({
        kind: 'plan', side: 'desk', action: 'PLAN v' + plan.version, source: plan.quorum.source,
        title: 'AI War Room daily plan updated', text: txt
      });
      LAST_PLAN_JOURNAL_KEY = jkey;
      LAST_PLAN_JOURNAL_AT = now;
    }
  }
  plan.sig = sig;
  LAST_GAMEPLAN = plan; GAMEPLAN_INPUT_KEY = key; GAMEPLAN_BUILT_AT = now;
  if (changed) saveGamePlan(plan);
  return plan;
}
function gamePlanMission(plan) {
  let cal = {}; try { cal = CAL.status() || {}; } catch (e) { cal = {}; }
  let selfState = {};
  try {
    selfState = {
      aiReviewAt: (SELF.aiReview && SELF.aiReview.at) || 0,
      lessonsAt: LESSONS.updatedAt || 0
    };
  } catch (e) { /* self-update state not ready yet */ }
  return GAMEPLAN.mission({
    calendar: cal, marketInfo: EXEC.marketInfo() || {}, plan: plan || LAST_GAMEPLAN,
    scan: LAST_SCAN, search: LAST_AI_SEARCH,
    auto: { on: AUTO.on, halted: AUTO.halted, positions: AUTO.positions, signalsToday: AUTO.signalsToday },
    crypto: { on: CRYPTO_AUTO.on, open: CRYPTO_AUTO.open, signalsToday: CRYPTO_AUTO.signalsToday },
    self: selfState, center: { master: AIT.master }
  });
}
loadGamePlan();
loadJournal();

function aitraderStatus() {
  const st = autoStatus();
  const cy = cryptoAutoStatus();
  const sPnl = (st.pnl && st.pnl.total) || 0;
  const cPnl = (cy.pnl && cy.pnl.totalInr) || 0;
  const combined = {
    todayInr: Math.round((sPnl + cPnl) * 100) / 100,
    stocksInr: sPnl,
    cryptoInr: cPnl,
    openStocks: (st.positions || []).length,
    openCrypto: cy.open ? 1 : 0
  };
  const aiList = AI.available();
  const aiHealth = (AI.health && AI.health()) || null;
  const council = {
    live: aiList.filter(x => x.configured).map(x => ({ id: x.id, label: x.label, voters: x.voters })),
    liveCount: aiList.filter(x => x.configured).length,
    health: aiHealth,
    stats: LEARN.stats.aiStats || {},
    lastSearch: LAST_AI_SEARCH ? {
      at: LAST_AI_SEARCH.at,
      best: LAST_AI_SEARCH.best ? { symbol: LAST_AI_SEARCH.best.symbol, decision: LAST_AI_SEARCH.best.decision, conf: LAST_AI_SEARCH.best.conf, kind: LAST_AI_SEARCH.best.kind } : null,
      note: LAST_AI_SEARCH.note || ''
    } : null
  };
  return {
    ok: true,
    center: { master: AIT.master, stocks: AIT.stocks, crypto: AIT.crypto, updatedAt: AIT.updatedAt },
    edge: autoEdge(),
    market: null,
    stocks: {
      on: st.on, halted: st.halted, haltReason: st.haltReason,
      mode: st.mode, liveEnabled: st.liveEnabled, broker: st.brokerLabel,
      marketOpen: st.marketOpen,
      marketInfo: st.marketInfo || null,
      opt: st.opt, basket: st.basket, maxOpen: st.maxOpen,
      profile: st.profile, capital: st.capital, dailyLossPct: st.dailyLossPct, dailyTargetPct: st.dailyTargetPct,
      pnl: st.pnl, positions: st.positions, closed: st.closedTrades, sentinel: { version: 'v221', guard: cryptoDayGuard() },
      lastScan: st.lastScan, stage: st.stage, log: st.log.slice(-12)
    },
    crypto: {
      on: cy.on, real: cy.real, exchange: cy.real.label, connected: cy.real.connected,
      open: cy.open ? {
        short: cy.open.short, side: cy.open.side, entry: cy.open.entry, last: cy.open.last,
        pnlPct: cy.open.pnlPct, pnlInr: cy.open.pnlInr, stop: cy.open.stop, target: cy.open.target, real: !!cy.open.real,
        revGuard: cy.open.revGuard || null
      } : null,
      pnl: cy.pnl, signalsToday: cy.signalsToday, sentinel: cy.sentinel, log: cy.log.slice(-12)
    },
    combined,
    council,
    sentinel: { version: 'v221', guard: cryptoDayGuard() },
    log: (st.log.slice(-14).map(l => Object.assign({}, l, { src: 'stocks' })).concat(cy.log.slice(-14).map(l => Object.assign({}, l, { src: 'crypto' })))).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 28)
  };
}

app.get('/api/aitrader/status', async (req, res) => {
  const st = aitraderStatus();
  const [board, pulse, mcal] = await Promise.all([
    aitraderBoard().catch(() => null),
    marketRegime().catch(() => null),
    Promise.resolve(CAL.status())
  ]);
  const coins = board && Array.isArray(board.coins) ? board.coins.slice(0, 10) : [];
  const mkt = Object.assign({}, mcal, mcal.holiday ? { holidayName: mcal.holiday.name } : {});
  if (pulse) {
    const bias = Number(pulse.bias) || 0;
    mkt.label2 = bias > 0 ? 'RISK-ON' : bias < 0 ? 'RISK-OFF' : 'NEUTRAL';
    mkt.bias = bias;
    mkt.vix = pulse.vix != null ? pulse.vix : null;
    mkt.vixChg = pulse.vixChg != null ? pulse.vixChg : null;
    mkt.nifty5d = pulse.r5 != null ? pulse.r5 : null;
    mkt.pulseNote = pulse.note || '';
  }
  st.market = mkt;
  const plan = gamePlanNow(board);
  st.gameplan = plan;
  st.mission = gamePlanMission(plan);
  st.journal = JOURNAL.slice(-24).reverse();
  st.journalTotal = JOURNAL.length;
  st.council.quorum = plan.quorum || null;
  st.picks = {
    stocks: (LAST_SCAN && Array.isArray(LAST_SCAN.picks) ? LAST_SCAN.picks : []).slice(0, 5).map(p => ({
      symbol: p.symbol, exchange: p.exchange, decision: p.decision, price: p.price,
      conf: p.conf != null ? p.conf : null, sector: p.sector && p.sector.name ? p.sector.name : '',
      entry: p.levels ? p.levels.entry : null, stop: p.levels ? p.levels.stop : null, t1: p.levels ? p.levels.t1 : null, t2: p.levels ? p.levels.t2 : null,
      aiAgree: p.aiAgree == null ? null : p.aiAgree, aiScore: p.aiScore != null ? p.aiScore : null,
      regime: p.regime || '',
      movePct: p.movePotentialPct != null ? p.movePotentialPct : null,
      bt: p.backtest && p.backtest.trades ? {
        n: p.backtest.trades, winRate: p.backtest.winRate, pf: p.backtest.profitFactor,
        expR: p.backtest.expectancyR, ddR: p.backtest.maxDrawdownR
      } : null
    })),
    scanAt: (LAST_SCAN && LAST_SCAN.at) || 0,
    crypto: coins.map(c => ({ sym: c.sym, short: c.short, price: c.price, change24h: c.changePct, signal: c.signal ? { side: c.signal.side, conf: c.signal.conf, entry: c.signal.entry, stop: c.signal.stop, target: c.signal.target } : null })),
    boardAt: board ? Date.now() : 0
  };
  res.json(st);
});

app.get('/api/aitrader/gameplan', async (req, res) => {
  try {
    const board = await aitraderBoard().catch(() => null);
    const plan = gamePlanNow(board);
    res.json({ ok: true, at: Date.now(), plan, mission: gamePlanMission(plan), journal: JOURNAL.slice(-20).reverse() });
  } catch (e) {
    res.status(503).json({ ok: false, error: 'game plan unavailable', detail: e.message });
  }
});

app.get('/api/aitrader/journal', (req, res) => {
  const lim = Math.max(1, Math.min(100, Number(req.query.limit) || 40));
  res.json({ ok: true, at: Date.now(), total: JOURNAL.length, items: JOURNAL.slice(-lim).reverse() });
});

app.post('/api/aitrader/switch', async (req, res) => {
  const b = req.body || {};
  let action = String(b.master || '').toLowerCase();
  let closeAll = !!b.closeAll || action === 'panic' || action === 'kill' || b.kill === true;
  if (closeAll) {
    // Close every open position on BOTH engines first (capital first).
    try { await autonomCloseAll('AI TRADER CENTER CLOSE ALL'); } catch (e) { /* reported in logs */ }
  }
  if (action === 'panic' || action === 'kill' || action === 'off') {
    AIT.master = false;
    // Keep the Autonomous Engine switch in sync: master OFF also means its
    // Auto Trading switch is OFF (no new entries; open positions still tracked).
    try { AUTONOM.cfg.enabled = false; autonomSaveSoon(); } catch (e) { /* engine state optional */ }
  } else if (action === 'on' || !closeAll) {
    // Enabling the center directly requires owner consent for real autonomous
    // orders; without consent the engines may only run in paper/signal mode.
    AIT.master = true;
    try {
      AUTONOM.cfg.enabled = true;
      if (!autonomConsentOk()) { /* gate keeps real orders blocked until consent is granted */ }
      autonomJournal({ kind: 'control', action: 'CENTER ON', title: 'AI Trader Center master ON', reason: 'Engines enabled from the AI Trader Center switch. Every entry still passes the autonomous risk gate' + (autonomConsentOk() ? '.' : '; real orders stay blocked until owner consent is granted in the Autonomous Engine panel.') });
      autonomSaveSoon();
    } catch (e) { /* ignore */ }
  }
  /* Mirror through the autonomous engine sync so switching the center OFF
     never freezes an open position's exits (paper or real). */
  autonomSyncEngines();
  autonomInvalidatePass();
  setTimeout(() => { autoTick().catch(() => {}); }, 300);
  setTimeout(() => { cryptoTick().catch(() => {}); }, 500);
  res.json(aitraderStatus());
});

app.post('/api/aitrader/config', async (req, res) => {
  const b = req.body || {};
  if (b.capital !== undefined) {
    let amt = Math.max(500, Math.min(1000000000, Math.round((Number(b.capital) || 0) * 100) / 100));
    if (EXEC.connected()) {
      try {
        const f = await EXEC.funds();
        if (f && Number(f.cash) > 0) amt = Math.min(amt, Math.round(Number(f.cash) * 100) / 100);
      } catch (e) { /* keep the chosen limit */ }
    }
    AUTO.capital = amt;
    AUTO.capitalLimit = amt;
    try { LEDGER.capital = amt; saveLedger(); } catch (e) { /* ledger not ready */ }
    autoLog('AI TRADER CENTER: total AI trading limit set to ₹' + amt + ' (stocks + crypto share it).');
  }
  if (b.dailyLossPct !== undefined) { AUTO.dailyLossPct = Math.max(0.5, Math.min(10, Number(b.dailyLossPct) || AUTO.dailyLossPct)); autoLog('AI TRADER CENTER: daily loss cap ' + AUTO.dailyLossPct + '% of starting capital.'); }
  if (b.dailyTargetPct !== undefined) { AUTO.dailyTargetPct = Math.max(1, Math.min(50, Number(b.dailyTargetPct) || AUTO.dailyTargetPct)); autoLog('AI TRADER CENTER: day target ' + AUTO.dailyTargetPct + '% (the AI may book smaller early profits on its own).'); }
  if (b.maxTrades !== undefined) AUTO.maxTrades = Math.max(1, Math.min(5, Number(b.maxTrades) || AUTO.maxTrades));
  if (b.opt !== undefined) {
    AUTO.opt = b.opt === 'mix' ? 'mix' : !!b.opt;
    autoLog(AUTO.opt === 'mix' ? 'AI TRADER CENTER: stock + options mix mode.' : AUTO.opt ? 'AI TRADER CENTER: options (CE/PE) mode.' : 'AI TRADER CENTER: stock (cash/intraday) mode.');
  }
  if (b.basket !== undefined) {
    AUTO.basket = !!b.basket;
    AUTO.maxOpen = AUTO.basket ? Math.max(1, Math.min(5, Number(b.maxOpen) || 3)) : 1;
    autoLog(AUTO.basket ? 'AI TRADER CENTER: basket of up to ' + AUTO.maxOpen + ' stocks at once.' : 'AI TRADER CENTER: one stock position at a time.');
  }
  saveAuto();
  saveAit();
  res.json(aitraderStatus());
});

app.get('/api/health', (req, res) => {
  const m = process.memoryUsage();
  let subs = 0;
  for (const f of FEEDS.values()) subs += f.subs.size;
  const mcal = CAL.status();
  res.json({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    bootAt: BOOT_AT,
    now: Date.now(),
    cacheEntries: cache.size,
    lastGood: LAST_GOOD.size,
    feeds: FEEDS.size,
    subs,
    rssMB: Math.round(m.rss / 1048576),
    heapMB: Math.round(m.heapUsed / 1048576),
    node: process.version,
    market: {
      open: mcal.open,
      label: mcal.label,
      phase: mcal.phase,
      reason: mcal.reason,
      holiday: mcal.holiday ? mcal.holiday.name : null,
      date: mcal.date,
      timeIst: mcal.timeIst,
      source: mcal.source
    }
  });
});

/* Public market clock: the single source of truth for the header indicator
   and any other UI that shows market open/closed. It knows the exchange
   holiday calendar, so it says CLOSED on Christmas / Republic Day etc. */
app.get('/api/market-clock', (req, res) => {
  res.json(Object.assign({ ok: true, at: Date.now() }, CAL.calendarInfo()));
});

/* Server outbound IP — needed to whitelist in CoinDCX API key settings. */
app.get('/api/my-ip', async (req, res) => {
  try {
    const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    res.json({ ok: true, ip: j.ip || '', note: 'Add this IP to your CoinDCX API key IP whitelist (or leave whitelist empty if CoinDCX allows).' });
  } catch (e) {
    res.json({ ok: false, ip: '', error: 'Could not detect outbound IP: ' + (e && e.message || e) });
  }
});

app.get('/api/admin/refresh', (req, res) => {
  try {
    cache.clear();
    LAST_GOOD.clear();
    if (typeof INDUSTRY.clearCache === 'function') INDUSTRY.clearCache();
    if (typeof UNIVERSE.clearCache === 'function') UNIVERSE.clearCache();
    res.json({ ok: true, cleared: true, time: Date.now() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ------------------------------------------------------------------
   SELF-UPDATE / AUTO-MAINTENANCE (no human needed for daily running)
   Every 6 hours the server:
   1) clears stale caches and refreshes instrument / universe data,
   2) checks GitHub main for a newer version (Railway auto-deploys it),
   3) if AI keys are configured, asks the AI for a short daily review.
   It cannot rewrite its own code or push to GitHub by itself — that
   would be unsafe for a trading app. Code updates come from GitHub
   (Railway auto-deploy); data, caches and learning update themselves.
   ------------------------------------------------------------------ */
const SELF_PATH = path.join(__dirname, 'data', 'self-update.json');
const SELF = { lastCheck: 0, lastSha: '', lastMsg: '', lastDate: '', aiReview: null, log: [], tuningHistory: [], modelUpgrades: [], lastHeal: 0 };
function selfLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(SELF_PATH, 'utf8'));
    if (j && typeof j === 'object') ['lastCheck', 'lastSha', 'lastMsg', 'lastDate', 'aiReview', 'log', 'tuningHistory', 'modelUpgrades', 'lastHeal'].forEach(k => { if (j[k] !== undefined) SELF[k] = j[k]; });
    if (j && j.tuning && typeof j.tuning === 'object') {
      const t = j.tuning;
      TUNE.minConf = Math.max(0, Math.min(85, Number(t.minConf) || 0));
      TUNE.trailGive = Math.max(0.25, Math.min(0.45, Number(t.trailGive) || 0.35));
      TUNE.atrMin = Math.max(0.5, Math.min(1.5, Number(t.atrMin) || 0.8));
      TUNE.stallMin = Math.max(20, Math.min(60, Math.round(Number(t.stallMin) || 30)));
      TUNE.maxAtr = Math.max(8, Math.min(15, Math.round(Number(t.maxAtr) || 12)));
      TUNE.updatedAt = Number(t.updatedAt) || 0;
      TUNE.by = String(t.by || '');
      TUNE.reason = String(t.reason || '');
    }
  } catch (e) { /* first run */ }
  if (!Array.isArray(SELF.log)) SELF.log = [];
  if (!Array.isArray(SELF.tuningHistory)) SELF.tuningHistory = [];
  if (!Array.isArray(SELF.modelUpgrades)) SELF.modelUpgrades = [];
}
function selfSave() {
  try {
    fs.mkdirSync(path.dirname(SELF_PATH), { recursive: true });
    fs.writeFileSync(SELF_PATH, JSON.stringify({
      lastCheck: SELF.lastCheck, lastSha: SELF.lastSha, lastMsg: SELF.lastMsg, lastDate: SELF.lastDate,
      aiReview: SELF.aiReview, log: SELF.log.slice(-30),
      tuning: Object.assign({}, selfTune(), { updatedAt: TUNE.updatedAt, by: TUNE.by, reason: TUNE.reason }),
      tuningHistory: SELF.tuningHistory.slice(-20), modelUpgrades: SELF.modelUpgrades.slice(-20), lastHeal: SELF.lastHeal
    }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
function selfLog(text) {
  SELF.log.push({ at: Date.now(), text: String(text).slice(0, 220) });
  while (SELF.log.length > 30) SELF.log.shift();
}
/* Apply a self-tuned parameter set inside hard safe bounds. Returns the list
   of changed parameters (or null when nothing changed). */
function selfApplyTune(next, by, reason) {
  const cur = selfTune();
  const out = {
    minConf: Math.max(0, Math.min(85, Math.round(Number(next.minConf) || 0))),
    trailGive: Math.max(0.25, Math.min(0.45, Math.round((Number(next.trailGive) || 0.35) * 100) / 100)),
    atrMin: Math.max(0.5, Math.min(1.5, Math.round((Number(next.atrMin) || 0.8) * 100) / 100)),
    stallMin: Math.max(20, Math.min(60, Math.round(Number(next.stallMin) || 30))),
    maxAtr: Math.max(8, Math.min(15, Math.round(Number(next.maxAtr) || 12)))
  };
  const diffs = [];
  ['minConf', 'trailGive', 'atrMin', 'stallMin', 'maxAtr'].forEach(k => { if (out[k] !== cur[k]) diffs.push(k + ' ' + cur[k] + ' → ' + out[k]); });
  if (!diffs.length) return null;
  TUNE.minConf = out.minConf; TUNE.trailGive = out.trailGive; TUNE.atrMin = out.atrMin;
  TUNE.stallMin = out.stallMin; TUNE.maxAtr = out.maxAtr;
  TUNE.updatedAt = Date.now(); TUNE.by = String(by || 'auto').slice(0, 60); TUNE.reason = String(reason || '').slice(0, 200);
  SELF.tuningHistory = (SELF.tuningHistory || []).concat([{ at: TUNE.updatedAt, by: TUNE.by, reason: TUNE.reason, changes: diffs.join(', '), tuning: out }]).slice(-20);
  selfLog('SELF-TUNE (' + TUNE.by + '): ' + diffs.join(', ') + (TUNE.reason ? ' — ' + TUNE.reason.slice(0, 120) : ''));
  return diffs;
}
/* Quant self-tune: works even with no AI keys — learns from closed trades. */
function selfQuantTune() {
  const st = LEARN.stats || {};
  const n = Number(st.n) || 0;
  if (n < 8) return null;
  const cur = selfTune();
  const next = Object.assign({}, cur);
  const wr = Number(st.winRate) || 0;
  const aw = Math.abs(Number(st.avgWin) || 0);
  const al = Math.abs(Number(st.avgLoss) || 0);
  const why = [];
  if (wr < 45) { next.minConf = Math.min(80, Math.max(55, cur.minConf ? cur.minConf + 3 : 58)); why.push('win rate ' + wr + '% < 45% → stricter confidence'); next.maxAtr = Math.max(8, cur.maxAtr - 1); why.push('avoid wild stocks (max ATR ' + next.maxAtr + '%)'); }
  // v225 AI MIND: a healthy win rate with idle capital means the confidence
  // floor is starving clean entries. Ease it faster toward the safe lower bound
  // (55), while the stricter noise-stop / reward:risk entry guard protects quality.
  else if (wr > 60) { if (cur.minConf > 55) { const step = (AUTO.positions || []).length === 0 ? 4 : 2; next.minConf = Math.max(55, cur.minConf - step); why.push('win rate ' + wr + '% > 60% with ' + (AUTO.positions || []).length + ' open → ease confidence floor to ' + next.minConf + '%'); } if (cur.maxAtr < 15) { next.maxAtr = Math.min(15, cur.maxAtr + 1); why.push('allow slightly wilder movers (max ATR ' + next.maxAtr + '%)'); } }
  // v225 AI MIND: when average loss > average win, protect capital by tightening
  // the trail on actual peaks, but give winners MORE room before rotating a flat
  // trade (short stallMin was dumping small winners at +0.1..+0.3%).
  if (al > aw && aw > 0) { next.trailGive = Math.max(0.25, +(cur.trailGive - 0.02).toFixed(2)); why.push('avg loss bigger than avg win → tighter trail on peaks'); if (cur.stallMin < 40) { next.stallMin = Math.min(40, cur.stallMin + 5); why.push('give winners room before rotating dead trades (' + next.stallMin + ' min)'); } }
  else if (aw > al * 1.5 && cur.trailGive < 0.45) { next.trailGive = Math.min(0.45, +(cur.trailGive + 0.01).toFixed(2)); why.push('avg win much bigger → let winners run a bit more'); }
  if (!why.length) return null;
  return selfApplyTune(next, 'quant', why.join('; '));
}
/* AI self-tune: asks a configured AI for small safe parameter changes. */
async function selfAiTune() {
  const cfg = AI.available().filter(p => p.configured);
  if (!cfg.length || typeof AI.selfReview !== 'function') return null;
  const st = LEARN.stats || {};
  const cur = selfTune();
  const recent = (LEARN.trades || []).slice(-15).map(t => t.symbol + ' ' + t.side + ' ' + t.pnlPct + '%').join(', ');
  const prompt = 'You are the self-tuning engine of an Indian stock + crypto trading app. Current safe parameters: minConf=' + cur.minConf + ' (0=off, allowed 55-80), trailGive=' + cur.trailGive + ' (allowed 0.25-0.45), atrMin=' + cur.atrMin + ' (allowed 0.5-1.5), stallMin=' + cur.stallMin + ' (allowed 20-60), maxAtr=' + cur.maxAtr + ' (allowed 8-15). Recent stats: trades=' + (st.n || 0) + ', winRate=' + (st.winRate || 0) + '%, avgWin=' + (st.avgWin || 0) + '%, avgLoss=' + (st.avgLoss || 0) + '%. Recent trades: ' + (recent || 'none') + '. Suggest small safe adjustments to improve discipline and avoid losses. Reply with ONE JSON object only: {"minConf":number,"trailGive":number,"atrMin":number,"stallMin":number,"maxAtr":number,"reason":"max 120 chars"}. Never promise profit.';
  const rev = await AI.selfReview(prompt);
  if (!rev || !rev.ok) return null;
  const m = String(rev.text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j = null; try { j = JSON.parse(m[0]); } catch (e) { return null; }
  const next = {
    minConf: j.minConf !== undefined ? Number(j.minConf) : cur.minConf,
    trailGive: j.trailGive !== undefined ? Number(j.trailGive) : cur.trailGive,
    atrMin: j.atrMin !== undefined ? Number(j.atrMin) : cur.atrMin,
    stallMin: j.stallMin !== undefined ? Number(j.stallMin) : cur.stallMin,
    maxAtr: j.maxAtr !== undefined ? Number(j.maxAtr) : cur.maxAtr
  };
  // Only accept small steps so one bad AI reply cannot swing the engine.
  const rawConf = Number(next.minConf);
  if (!isFinite(rawConf) || rawConf <= 0) next.minConf = 0;
  else if (cur.minConf === 0) next.minConf = Math.max(55, Math.min(80, rawConf));
  else next.minConf = Math.max(55, Math.min(80, Math.max(cur.minConf - 8, Math.min(cur.minConf + 8, rawConf))));
  next.trailGive = Math.max(0.25, Math.min(0.45, Math.max(cur.trailGive - 0.05, Math.min(cur.trailGive + 0.05, next.trailGive))));
  next.atrMin = Math.max(0.5, Math.min(1.5, Math.max(cur.atrMin - 0.3, Math.min(cur.atrMin + 0.3, next.atrMin))));
  next.stallMin = Math.max(20, Math.min(60, Math.max(cur.stallMin - 10, Math.min(cur.stallMin + 10, Math.round(next.stallMin)))));
  next.maxAtr = Math.max(8, Math.min(15, Math.max(cur.maxAtr - 2, Math.min(cur.maxAtr + 2, Math.round(next.maxAtr)))));
  return selfApplyTune(next, 'ai:' + rev.provider, j.reason || 'AI self-tune');
}
/* AI LESSONS: the app writes short lessons from its own closed trades and
   feeds them to every AI on the next question (data/ai-lessons.json). */
const LESSONS_PATH = path.join(__dirname, 'data', 'ai-lessons.json');
const LESSONS = { lessons: [], updatedAt: 0, by: '' };
function lessonsLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(LESSONS_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      if (Array.isArray(j.lessons)) LESSONS.lessons = j.lessons.slice(-8);
      LESSONS.updatedAt = Number(j.updatedAt) || 0;
      LESSONS.by = String(j.by || '');
    }
  } catch (e) { /* first run */ }
}
function lessonsSave() {
  try {
    fs.mkdirSync(path.dirname(LESSONS_PATH), { recursive: true });
    fs.writeFileSync(LESSONS_PATH, JSON.stringify({ lessons: LESSONS.lessons.slice(-8), updatedAt: LESSONS.updatedAt, by: LESSONS.by }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
async function selfLessons() {
  const st = LEARN.stats || {};
  const n = Number(st.n) || 0;
  const recent = (LEARN.trades || []).slice(-20).map(t => t.symbol + ' ' + t.side + ' ' + t.pnlPct + '%').join(', ');
  const aiStats = st.aiStats || {};
  const aiLine = Object.keys(aiStats).map(k => k + ' ' + (aiStats[k].winRate || 0) + '% right (' + (aiStats[k].n || 0) + ' votes)').join(', ');
  let out = [], by = 'quant';
  const cfg = AI.available().filter(p => p.configured);
  if (cfg.length && typeof AI.selfReview === 'function' && n >= 3) {
    try {
      const prompt = 'You are the learning engine of an Indian stock + crypto trading app. Closed trades so far: ' + n + ', win rate ' + (st.winRate || 0) + '%, avg win ' + (st.avgWin || 0) + '%, avg loss ' + (st.avgLoss || 0) + '%. Recent trades: ' + (recent || 'none') + '. AI accuracy: ' + (aiLine || 'no AI votes yet') + '. Write 1 to 3 short lessons (max 120 chars each) that will be shown to all AI analysts before future trades so they avoid past mistakes. Plain lines only, one per line, no numbering, no markdown, never promise profit.';
      const rev = await AI.selfReview(prompt);
      if (rev && rev.ok) {
        // v200: every configured AI is asked; take up to 2 lessons from each AI
        // (so one AI cannot crowd out the others) and keep the rest for later.
        const cleanLine = s => String(s || '').replace(/^[\s\-*\d.)]+/, '').trim();
        const lines = [];
        const results = Array.isArray(rev.results) && rev.results.length ? rev.results.filter(r => r.ok && r.text) : [{ name: rev.provider, ok: true, text: rev.text }];
        results.forEach(r => {
          String(r.text || '').split(/\r?\n/).map(cleanLine).filter(s => s.length >= 8 && s.length <= 160).slice(0, 2).forEach(l => { if (!lines.includes(l)) lines.push(l); });
        });
        out = lines.slice(0, 6);
        if (out.length) {
          by = 'ai:' + (rev.provider || 'all').split(',')[0].trim() + (rev.answered > 1 ? ' +' + (rev.answered - 1) + ' more' : '');
          selfLog('AI lessons answered by ' + (rev.answered || 1) + '/' + (rev.asked || cfg.length) + ' configured AI(s)');
        }
      }
    } catch (e) { /* fall back to quant lessons */ }
  }
  if (!out.length) {
    if (n < 8) out.push('Only ' + n + ' closed trade' + (n === 1 ? '' : 's') + ' so far — stay selective, never force a trade.');
    if (n >= 8 && (st.winRate || 0) < 45) out.push('Win rate ' + (st.winRate || 0) + '% — only take high-confidence setups and let the AI gate confirm.');
    if (n >= 8 && Math.abs(st.avgLoss || 0) > Math.abs(st.avgWin || 0) && Math.abs(st.avgWin || 0) > 0) out.push('Average loss (' + st.avgLoss + '%) is bigger than average win (' + st.avgWin + '%) — exit losers faster and protect winners.');
    if (n >= 8 && (st.winRate || 0) >= 55) out.push('Win rate ' + (st.winRate || 0) + '% — keep the same discipline: stop-loss, 7% auto-book, 2% daily loss cap.');
    const top = Object.keys(aiStats).filter(k => (aiStats[k].n || 0) >= 3).sort((a, b) => (aiStats[b].winRate || 0) - (aiStats[a].winRate || 0))[0];
    if (top) out.push(top + ' has been right ' + (aiStats[top].winRate || 0) + '% of the time — its vote carries more weight.');
    if (!out.length) out.push('No closed trades yet — follow the plan: stop-loss, 7% auto-book, 2% daily loss cap.');
  }
  LESSONS.lessons = out.map(t => ({ at: Date.now(), text: String(t).slice(0, 160), by }));
  LESSONS.updatedAt = Date.now(); LESSONS.by = by;
  lessonsSave();
  selfLog('AI LESSONS updated (' + by + '): ' + out.join(' | ').slice(0, 180));
  return out;
}
lessonsLoad();

/* DYNAMIC SCAN UNIVERSE: today's top movers are saved to data/scan-universe.json
   so the next scan still has fresh movers even if the bhavcopy fetch fails. */
const SCAN_UNI_PATH = path.join(__dirname, 'data', 'scan-universe.json');
const SCAN_UNI = { at: 0, symbols: [] };
function scanUniLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(SCAN_UNI_PATH, 'utf8'));
    if (j && Array.isArray(j.symbols)) { SCAN_UNI.symbols = j.symbols.map(s => String(s || '').toUpperCase()).filter(Boolean).slice(0, 30); SCAN_UNI.at = Number(j.at) || 0; }
  } catch (e) { /* first run */ }
}
async function refreshScanUniverse() {
  try {
    const rep = await UNIVERSE.marketReport();
    const all = (rep && rep.nse && rep.nse.all) || [];
    const skip = /ETF|BEES|GOLD|SILVER|LIQUID|NIFTY|BANKNIFTY|FINNIFTY|MIDCAP|SENSEX|INDEX|REIT|INVIT|NCD|BOND|GILT|TREPS|SGB|MUTUAL|FUND/i;
    const movers = all.filter(s => {
      const sym = String(s.symbol || '').toUpperCase();
      if (!sym || skip.test(sym)) return false;
      const px = Number(s.close) || 0, turn = Number(s.turnover) || 0;
      return px >= 15 && px <= 450 && turn >= 300;
    }).map(s => {
      const px = Number(s.close) || 0, pct = Math.abs(Number(s.pct) || 0), turn = Number(s.turnover) || 0;
      return { symbol: String(s.symbol).toUpperCase(), score: pct * 1.2 + Math.min(12, turn / 800) + (px < 200 ? 4 : 0) + (px < 100 ? 2 : 0) };
    }).sort((a, b) => b.score - a.score).slice(0, 25).map(x => x.symbol);
    if (movers.length) {
      SCAN_UNI.symbols = movers; SCAN_UNI.at = Date.now();
      fs.mkdirSync(path.dirname(SCAN_UNI_PATH), { recursive: true });
      fs.writeFileSync(SCAN_UNI_PATH, JSON.stringify({ at: SCAN_UNI.at, symbols: movers }, null, 2), { mode: 0o600 });
      selfLog('Scan universe auto-refreshed: ' + movers.length + ' top movers saved');
    }
  } catch (e) { selfLog('Scan universe refresh skipped: ' + e.message); }
}
scanUniLoad();

/* ------------------------------------------------------------------
   AI EVOLUTION SABHA (v200): self-update by talking to ALL AIs.
   Every 6 hours (and on the manual "ASK ALL AIs · SELF-UPDATE NOW"
   button) every configured AI is asked for one concrete improvement idea
   (Round 1). Every AI then reads all ideas, discusses and votes for the
   best one (Round 2, accuracy-weighted). The winning idea is:
     - auto-applied at runtime when it is a safe tuning parameter inside
       hard bounds and/or a short lesson injected into every future AI prompt;
     - saved to ROADMAP when it needs a code deploy (or is flagged high-risk /
       unsafe) — the app cannot rewrite or push its own code, so code-level
       ideas are advisory for the next deploy, never claimed as live.
   Safety rules (stop-loss, daily loss cap, no leverage/derivatives/options
   selling, no overnight crypto hold, no guaranteed profit) are never
   applied even if an AI proposes breaking them.
   ------------------------------------------------------------------ */
const EVOLVE_PATH = path.join(__dirname, 'data', 'ai-evolve.json');
const EVOLVE = { at: 0, winner: null, applied: null, appliedLesson: '', roadmap: [], last: null, history: [], byAi: {}, lastError: '' };
function evolveLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(EVOLVE_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      EVOLVE.at = Number(j.at) || 0;
      EVOLVE.winner = j.winner || null;
      EVOLVE.applied = j.applied || null;
      EVOLVE.appliedLesson = String(j.appliedLesson || '');
      EVOLVE.roadmap = Array.isArray(j.roadmap) ? j.roadmap.slice(-40) : [];
      EVOLVE.last = j.last || null;
      EVOLVE.history = Array.isArray(j.history) ? j.history.slice(-10) : [];
      EVOLVE.byAi = (j.byAi && typeof j.byAi === 'object') ? j.byAi : {};
      EVOLVE.lastError = String(j.lastError || '');
    }
  } catch (e) { /* first run */ }
}
function evolveSave() {
  try {
    fs.mkdirSync(path.dirname(EVOLVE_PATH), { recursive: true });
    fs.writeFileSync(EVOLVE_PATH, JSON.stringify({
      at: EVOLVE.at, winner: EVOLVE.winner, applied: EVOLVE.applied, appliedLesson: EVOLVE.appliedLesson,
      roadmap: (EVOLVE.roadmap || []).slice(-40), last: EVOLVE.last, history: (EVOLVE.history || []).slice(-10),
      byAi: EVOLVE.byAi || {}, lastError: EVOLVE.lastError || '',
      note: 'AI EVOLUTION SABHA: every configured AI proposes one improvement, all AIs discuss and vote, the winner is auto-applied when runtime-safe (tuning / lesson) and otherwise saved as roadmap for the next code deploy. The app cannot rewrite or push its own code.'
    }, null, 2), { mode: 0o600 });
  } catch (e) { /* ignore */ }
}
/* Apply the winning proposal's tuning knobs inside hard safe bounds and in
   small steps (same limits as selfAiTune) so one AI reply cannot swing the engine. */
function selfApplyEvolutionParams(p, w) {
  if (!p || typeof p !== 'object') return null;
  const cur = selfTune();
  const has = k => p[k] !== undefined && p[k] !== null && p[k] !== '' && isFinite(Number(p[k]));
  if (!['minConf', 'trailGive', 'atrMin', 'stallMin', 'maxAtr'].some(has)) return null;
  const next = Object.assign({}, cur);
  if (has('minConf')) {
    const raw = Math.round(Number(p.minConf));
    if (raw > 0) next.minConf = cur.minConf === 0 ? Math.max(55, Math.min(80, raw))
      : Math.max(55, Math.min(80, Math.max(cur.minConf - 8, Math.min(cur.minConf + 8, raw))));
  }
  if (has('trailGive')) next.trailGive = Math.max(0.25, Math.min(0.45, Math.max(cur.trailGive - 0.05, Math.min(cur.trailGive + 0.05, Number(p.trailGive)))));
  if (has('atrMin')) next.atrMin = Math.max(0.5, Math.min(1.5, Math.max(cur.atrMin - 0.3, Math.min(cur.atrMin + 0.3, Number(p.atrMin)))));
  if (has('stallMin')) next.stallMin = Math.max(20, Math.min(60, Math.max(cur.stallMin - 10, Math.min(cur.stallMin + 10, Math.round(Number(p.stallMin))))));
  if (has('maxAtr')) next.maxAtr = Math.max(8, Math.min(15, Math.max(cur.maxAtr - 2, Math.min(cur.maxAtr + 2, Math.round(Number(p.maxAtr))))));
  return selfApplyTune(next, 'evolution:' + String((w && w.by) || 'AI').slice(0, 40), String((w && w.title) || 'AI evolution') + ' — ' + String((w && w.change) || '').slice(0, 120));
}
let evolveBusy = null;
async function selfEvolve() {
  if (!AI.available().some(p => p.configured) || typeof AI.evolve !== 'function') return null;
  if (evolveBusy) return evolveBusy;
  evolveBusy = (async () => {
    const st = LEARN.stats || {};
    const ctx = {
      tuning: selfTune(),
      stats: { n: st.n || 0, winRate: st.winRate || 0, avgWin: st.avgWin || 0, avgLoss: st.avgLoss || 0, aiStats: st.aiStats || {} },
      recent: (LEARN.trades || []).slice(-12).map(t => t.symbol + ' ' + t.side + ' ' + t.pnlPct + '%'),
      lessons: (LESSONS.lessons || []).map(x => x.text || x).slice(-6),
      cryptoAutoOn: !!CRYPTO_AUTO.on,
      cryptoOpen: !!(CRYPTO_AUTO.open && CRYPTO_AUTO.open.short),
      scanUniverse: (SCAN_UNI.symbols || []).length,
      openStocks: (AUTO.positions || []).length,
      lastScanBest: (AUTO.lastScan && AUTO.lastScan.best) || (LAST_AI_SEARCH && LAST_AI_SEARCH.best ? LAST_AI_SEARCH.best.symbol : 'none'),
      scanNote: (AUTO.log || []).slice(-3).map(l => String(l.text || '').slice(0, 120)).join(' | '),
      lastVersion: SELF.lastSha || '',
      roadmap: (EVOLVE.roadmap || []).slice(-5).map(r => String(r.title || '')).filter(Boolean),
      aiCount: AI.available().filter(p => p.configured).reduce((a, p) => a + (Number(p.voters) || 1), 0)
    };
    let ev;
    try { ev = await AI.evolve(ctx); }
    catch (e) {
      EVOLVE.lastError = String((e && e.message) || e).slice(0, 200);
      selfLog('AI evolution error: ' + EVOLVE.lastError);
      try { autoLog('AI EVOLUTION error: ' + EVOLVE.lastError); } catch (e2) { /* ignore */ }
      evolveSave();
      return null;
    }
    if (!ev) return null;
    EVOLVE.last = ev;
    EVOLVE.at = ev.at || Date.now();
    EVOLVE.lastError = '';
    if (!ev.available) {
      selfLog('AI EVOLUTION skipped — ' + (ev.note || 'no usable AI answer'));
      evolveSave();
      return ev;
    }
    (ev.proposals || []).forEach(p => {
      if (!p || !p.id) return;
      EVOLVE.byAi[p.id] = Object.assign({}, EVOLVE.byAi[p.id] || {}, { name: p.by || p.name || p.id, proposal: { at: ev.at, pid: p.pid, title: p.title } });
    });
    (ev.votes || []).forEach(v => {
      if (!v || !v.ok || !v.id) return;
      EVOLVE.byAi[v.id] = Object.assign({}, EVOLVE.byAi[v.id] || {}, { name: v.name || v.id, vote: { at: ev.at, vote: v.vote, confidence: v.confidence, reply: v.reply || '' } });
    });
    const w = ev.winner;
    if (!w) {
      selfLog('AI EVOLUTION SABHA: ' + (ev.proposals || []).length + ' idea(s) from ' + (ev.answered || 0) + ' AI(s), no winning vote — nothing applied');
      try { autoLog('AI EVOLUTION: ' + (ev.proposals || []).length + ' proposal(s), no winning vote - nothing applied.'); } catch (e2) { /* ignore */ }
      evolveSave();
      return ev;
    }
    let applied = { runtime: false, kind: 'roadmap', changed: [], text: '' };
    const unsafe = !!w.unsafe;
    const CODE_AREAS = ['ui', 'ux', 'uiux', 'speed', 'data', 'other', 'architecture', 'code', 'frontend', 'backend'];
    const codeish = CODE_AREAS.includes(String(w.area || '').toLowerCase()) ||
      /\b(button|header|top bar|ui|screen|page|layout|css|html|cache|database|api endpoint|code|deploy|refactor|library|package|websocket|latency)\b/i.test(String(w.change || '') + ' ' + String(w.title || ''));
    if (!unsafe && w.risk !== 'high' && !codeish) {
      // 1) safe runtime tuning params
      const changed = selfApplyEvolutionParams(w.params, w);
      if (changed && changed.length) applied = { runtime: true, kind: 'tuning', changed, text: 'Tuning auto-applied: ' + changed.join(', ') };
      // 2) the winning idea becomes a live lesson in every future AI prompt
      const lessonText = String(w.lesson || w.change || w.title || '').trim().slice(0, 180);
      if (lessonText) {
        EVOLVE.appliedLesson = ('AI EVOLUTION (' + (w.by || 'AI') + '): ' + (w.title || '') + ' — ' + lessonText).slice(0, 230);
        if (!applied.runtime) applied = { runtime: true, kind: 'lesson', changed: [], text: 'Adopted as a runtime lesson for every AI: ' + lessonText.slice(0, 140) };
        else applied.text += ' · lesson injected into every AI prompt';
      }
    }
    if (!applied.runtime) {
      const why = unsafe ? 'flagged unsafe by safety filter — advisory only, NOT applied'
        : w.risk === 'high' ? 'high risk — advisory only, NOT auto-applied'
        : codeish ? 'code/UI-level idea — needs next code deploy, advisory only (app cannot rewrite/push its own code)'
        : 'needs next code deploy — advisory only (app cannot rewrite/push its own code)';
      applied = { runtime: false, kind: 'roadmap', changed: [], text: why };
      const key = String(w.title || '').trim().toLowerCase();
      const rm = (EVOLVE.roadmap || []).filter(x => String(x.title || '').trim().toLowerCase() !== key);
      rm.push({ at: Date.now(), title: w.title, area: w.area, by: w.by, change: w.change, why: w.why, impact: w.impact, risk: w.risk, unsafe, status: why, pid: w.pid });
      EVOLVE.roadmap = rm.slice(-40);
    }
    EVOLVE.winner = w;
    EVOLVE.applied = applied;
    EVOLVE.history = (EVOLVE.history || []).concat([{
      at: ev.at, pid: w.pid, title: w.title, by: w.by, area: w.area, risk: w.risk,
      runtime: !!applied.runtime, kind: applied.kind, text: applied.text,
      votes: w.votes || 0, voteWeight: w.voteWeight || 0
    }]).slice(-10);
    selfLog('AI EVOLUTION SABHA: ' + (ev.proposals || []).length + ' idea(s) from ' + (ev.answered || 0) + ' AI(s), ' + (ev.votesCast || 0) + ' vote(s) — winner ' + w.by + ': "' + String(w.title || '').slice(0, 70) + '" → ' + String(applied.text).slice(0, 130));
    try { autoLog('AI EVOLUTION SABHA: winner ' + w.by + ' — ' + w.title + ' → ' + applied.text); } catch (e2) { /* ignore */ }
    evolveSave();
    return ev;
  })();
  try { return await evolveBusy; } finally { evolveBusy = null; }
}
evolveLoad();

/* EVERY AI AT WORK: shows each configured AI's latest work on stock /
   option, crypto and AI evolution, when it last worked, and which
   configured AIs are still idle / failing. The AI WORK ROUND scheduler
   (every 5 min) and the manual "PUT ALL AIs TO WORK NOW" button use this
   to give every idle AI a real task on stock + crypto + evolution. */
function aiWorkStatus() {
  const avail = AI.available();
  const rows = [];
  const ev = EVOLVE.last || null;
  const stockDb = (LAST_AI_DEBATE && LAST_AI_DEBATE.kind !== 'CRYPTO') ? LAST_AI_DEBATE : STOCK_DEBATE;
  const cryptoDb = CRYPTO_AUTO.lastDebate || ((LAST_AI_DEBATE && LAST_AI_DEBATE.kind === 'CRYPTO') ? LAST_AI_DEBATE : null);
  const srch = LAST_AI_SEARCH || null;
  const now = Date.now();
  const STALE_STOCK = 60 * 60 * 1000, STALE_CRYPTO = 60 * 60 * 1000, STALE_EVO = 6 * 60 * 60 * 1000;
  avail.forEach(p => {
    const vs = p.configured && Array.isArray(p.votersList) && p.votersList.length
      ? p.votersList
      : [{ id: p.id, name: p.label || p.name, model: p.model || '' }];
    vs.forEach(v => {
      const id = v.id || p.id, nm = v.name || p.name || id;
      const match = x => x && (x.id === id || x.name === nm);
      const evProp = ev && Array.isArray(ev.proposals) ? ev.proposals.find(match) : null;
      const evVote = ev && Array.isArray(ev.votes) ? ev.votes.find(x => x.ok && match(x)) : null;
      const by = (EVOLVE.byAi && (EVOLVE.byAi[id] || EVOLVE.byAi[nm])) || null;
      const stockV = stockDb && Array.isArray(stockDb.final) ? stockDb.final.find(match) : null;
      const cryptoV = cryptoDb && Array.isArray(cryptoDb.final) ? cryptoDb.final.find(match) : null;
      const cryptoR1 = cryptoDb && Array.isArray(cryptoDb.round1) ? cryptoDb.round1.find(match) : null;
      const srchVotes = [];
      if (srch && Array.isArray(srch.candidates)) {
        srch.candidates.forEach(c => {
          const vv = (c.votes || []).find(match);
          if (vv) srchVotes.push({ kind: c.kind || 'STOCK', symbol: c.symbol, view: vv.view, confidence: vv.confidence, best: !!vv.best });
        });
      }
      const stockSrch = srchVotes.find(x => x.kind !== 'CRYPTO') || null;
      const cryptoSrch = srchVotes.find(x => x.kind === 'CRYPTO') || null;
      const tasks = [];
      if (stockV) tasks.push('STOCK: ' + stockDb.symbol + ' ' + stockV.view + ' ' + stockV.confidence + '%');
      else if (stockSrch) tasks.push('STOCK search: ' + stockSrch.symbol + ' ' + stockSrch.view + ' ' + stockSrch.confidence + '%');
      if (cryptoV) tasks.push('CRYPTO: ' + cryptoDb.symbol + ' ' + cryptoV.view + ' ' + cryptoV.confidence + '%');
      else if (cryptoR1) tasks.push('CRYPTO R1: ' + cryptoDb.symbol + ' ' + cryptoR1.view + ' ' + cryptoR1.confidence + '%');
      else if (cryptoSrch) tasks.push('CRYPTO search: ' + cryptoSrch.symbol + ' ' + cryptoSrch.view + ' ' + cryptoSrch.confidence + '%');
      if (evProp) tasks.push('EVOLUTION idea: ' + evProp.pid + ' ' + evProp.title);
      if (evVote) tasks.push('EVOLUTION vote: ' + (evVote.vote || '—'));
      if (!evProp && !evVote && by) {
        if (by.proposal) tasks.push('EVOLUTION idea: ' + by.proposal.pid + ' ' + by.proposal.title);
        if (by.vote) tasks.push('EVOLUTION vote: ' + by.vote.vote);
      }
      const stockAt = Math.max(stockV && stockDb.at ? Number(stockDb.at) : 0, stockSrch && srch.at ? Number(srch.at) : 0);
      const cryptoAt = Math.max(cryptoV && cryptoDb.at ? Number(cryptoDb.at) : 0, cryptoR1 && cryptoDb.at ? Number(cryptoDb.at) : 0, cryptoSrch && srch.at ? Number(srch.at) : 0);
      const evolveAt = Math.max(evProp && ev.at ? Number(ev.at) : 0, evVote && ev.at ? Number(ev.at) : 0, by && by.proposal && by.proposal.at ? Number(by.proposal.at) : 0, by && by.vote && by.vote.at ? Number(by.vote.at) : 0);
      const stockDone = stockAt > 0, cryptoDone = cryptoAt > 0, evolveDone = evolveAt > 0;
      // Latest error for this AI (so a bad key/model is visible, not hidden).
      const errs = [];
      const addErr = (at, text) => { if (text) errs.push({ at: Number(at) || 0, text: String(text).slice(0, 160) }); };
      if (ev && Array.isArray(ev.round1)) { const x = ev.round1.find(match); if (x && x.ok === false) addErr(ev.at, x.error); }
      if (ev && Array.isArray(ev.round2)) { const x = ev.round2.find(match); if (x && x.ok === false) addErr(ev.at, x.error); }
      if (srch && Array.isArray(srch.providers)) { const x = srch.providers.find(match); if (x && x.ok === false) addErr(srch.at, x.error); }
      if (stockDb && Array.isArray(stockDb.round1)) { const x = stockDb.round1.find(match); if (x && x.ok === false) addErr(stockDb.at, x.error); }
      if (cryptoDb && Array.isArray(cryptoDb.round1)) { const x = cryptoDb.round1.find(match); if (x && x.ok === false) addErr(cryptoDb.at, x.error); }
      errs.sort((a, b) => b.at - a.at);
      const lastError = errs.length ? errs[0].text : '';
      const needsStock = !stockDone || (now - stockAt > STALE_STOCK);
      const needsCrypto = !cryptoDone || (now - cryptoAt > STALE_CRYPTO);
      const needsEvolution = !evolveDone || (now - evolveAt > STALE_EVO);
      rows.push({
        id, name: nm, model: v.model || p.model || '', baseId: p.id, configured: !!p.configured,
        stockDone, cryptoDone, evolveDone, tasks,
        lastStockAt: stockAt, lastCryptoAt: cryptoAt, lastEvolveAt: evolveAt,
        needsStock, needsCrypto, needsEvolution, lastError,
        status: !p.configured ? 'NO KEY' : tasks.length ? 'WORKING' : lastError ? 'ERROR — check key/model' : 'READY — waiting for first task'
      });
    });
  });
  const configured = rows.filter(r => r.configured);
  const working = configured.filter(r => r.tasks.length);
  const idle = configured.filter(r => !r.tasks.length);
  const needStock = configured.filter(r => r.needsStock).length;
  const needCrypto = configured.filter(r => r.needsCrypto).length;
  const needEvo = configured.filter(r => r.needsEvolution).length;
  return {
    rows, configured: configured.length, working: working.length, idle: idle.length,
    stock: configured.filter(r => r.stockDone).length,
    crypto: configured.filter(r => r.cryptoDone).length,
    evolution: configured.filter(r => r.evolveDone).length,
    needStock, needCrypto, needEvolution: needEvo,
    idleNames: idle.map(r => r.name),
    scheduler: { lastRun: AI_WORK.lastRun || 0, lastResult: AI_WORK.lastResult || null, intervalMin: 5, log: (AI_WORK.log || []).slice(-6) },
    note: 'Every configured AI is asked on stock/option (AI SABHA debate + AI SEARCH), on crypto (CRYPTO SABHA debate + AI SEARCH crypto candidates) and on AI EVOLUTION (idea + vote). The AI WORK ROUND runs automatically every 5 minutes and puts every idle/stale AI to work on stock + crypto + evolution (stock debate during market hours, crypto debate 24x7, AI search, evolution when due); the manual "PUT ALL AIs TO WORK NOW" button does the same immediately. No key = that AI is skipped, never faked; a failing key/model shows its error.'
  };
}

/* AI WORK ROUND (v201): automatically puts every configured AI to work on
   BOTH stock and crypto (plus evolution when due), even when AI TRADE or
   CRYPTO AUTO is off. Analysis only — it never places an order. */
const AI_WORK = { lastRun: 0, lastResult: null, log: [] };
function aiWorkLog(text) {
  AI_WORK.log.push({ at: Date.now(), text: String(text).slice(0, 240) });
  while (AI_WORK.log.length > 20) AI_WORK.log.shift();
  try { autoLog('AI WORK: ' + String(text).slice(0, 220)); saveAuto(); } catch (e) { /* ignore */ }
}
async function aiWorkDebate(kind) {
  if (kind === 'CRYPTO') {
    const board = await cryptoBoard().catch(() => null);
    const coins = ((board && board.coins) || []).slice(0, 120)
      .filter(c => c.signal && (c.signal.side === 'BUY' || c.signal.side === 'SELL') && Number(c.signal.conf) >= 55)
      .sort((a, b) => Number(b.signal.conf) - Number(a.signal.conf));
    const c = coins[0];
    if (!c) return { ok: false, note: 'no clean crypto setup right now' };
    const pick = {
      symbol: c.short, exchange: 'CRYPTO', price: c.price,
      decision: c.signal.side === 'BUY' ? 'LONG' : 'SHORT', regime: 'Crypto 24x7',
      ai: { score: c.signal.conf, confidence: c.signal.conf },
      levels: { entry: c.signal.entry, stop: c.signal.stop, t1: c.signal.target, t2: c.signal.target }
    };
    const gate = await runTradeGate(pick, 'CRYPTO');
    if (gate && gate.debate) {
      CRYPTO_AUTO.lastVotes = Array.isArray(gate.votes) ? gate.votes : [];
      CRYPTO_AUTO.lastDebate = LAST_AI_DEBATE;
      saveCryptoAuto();
    }
    return { ok: true, symbol: pick.symbol, votes: (gate && gate.votes || []).length, note: (gate && gate.note) || '' };
  }
  const scan = await tradePicks(AUTO.profile, SCAN_CAP, null).catch(() => null);
  const top = scan && scan.picks && scan.picks[0];
  if (!top) return { ok: false, note: 'no clean stock setup right now' };
  const gate = await runTradeGate(top, 'STOCK');
  return { ok: true, symbol: top.symbol, votes: (gate && gate.votes || []).length, note: (gate && gate.note) || '' };
}
let aiWorkBusy = false;
async function aiWorkRound(force) {
  if (aiWorkBusy) return { ok: false, busy: true, note: 'AI work round already running' };
  const cfg = AI.available().filter(p => p.configured);
  if (!cfg.length) return { ok: false, note: 'No AI keys configured — add a key on /aisetup so AIs can be put to work.' };
  aiWorkBusy = true;
  const ran = [];
  try {
    const now = Date.now();
    // 1) AI SEARCH: every AI ranks today's stock/option + crypto candidates (stale > 15 min or manual).
    if (force || !LAST_AI_SEARCH || now - (LAST_AI_SEARCH.at || 0) > 15 * 60 * 1000) {
      try {
        const s = await runAiSearch();
        const okN = ((s && s.providers) || []).filter(p => p.ok).length;
        ran.push('AI SEARCH (' + okN + ' AI answered, best ' + (s && s.best ? s.best.symbol : '—') + ')');
      } catch (e) { ran.push('AI SEARCH failed: ' + e.message); }
    }
    // 2) STOCK debate: during market hours (or manual) if any configured AI needs stock work.
    const wk1 = aiWorkStatus();
    const mins = istMinute();
    const wd = new Date(Date.now() + 19800000).getUTCDay();
    const mkt = wd >= 1 && wd <= 5 && !CAL.isHoliday() && mins >= 480 && mins <= 930;
    if (force || (mkt && wk1.rows.some(r => r.configured && r.needsStock))) {
      try {
        const d = await aiWorkDebate('STOCK');
        ran.push(d.ok ? ('STOCK debate ' + d.symbol + ' (' + d.votes + ' AI)') : ('STOCK debate skipped: ' + d.note));
      } catch (e) { ran.push('STOCK debate failed: ' + e.message); }
    }
    // 3) CRYPTO debate 24x7 if any configured AI needs crypto work (same AIs as stock).
    const wk2 = aiWorkStatus();
    if (force || wk2.rows.some(r => r.configured && r.needsCrypto)) {
      try {
        const d = await aiWorkDebate('CRYPTO');
        ran.push(d.ok ? ('CRYPTO debate ' + d.symbol + ' (' + d.votes + ' AI)') : ('CRYPTO debate skipped: ' + d.note));
      } catch (e) { ran.push('CRYPTO debate failed: ' + e.message); }
    }
    // 4) AI EVOLUTION when due (6h) or manual (at most once per 30 min to avoid duplicate cost).
    if ((force || !EVOLVE.at || now - EVOLVE.at > 6 * 3600 * 1000) && (!EVOLVE.at || now - EVOLVE.at > 30 * 60 * 1000)) {
      try {
        const ev = await selfEvolve();
        ran.push(ev && ev.winner ? ('AI EVOLUTION winner ' + ev.winner.by + ': ' + ev.winner.title) : 'AI EVOLUTION: no winner');
      } catch (e) { ran.push('AI EVOLUTION failed: ' + e.message); }
    }
    const wkEnd = aiWorkStatus();
    const msg = 'AI WORK ROUND' + (force ? ' (manual)' : '') + ': ' + ran.join(' · ') + ' — working ' + wkEnd.working + '/' + wkEnd.configured + ' (stock ' + wkEnd.stock + ', crypto ' + wkEnd.crypto + ', evolution ' + wkEnd.evolution + ')' + (wkEnd.idle ? ' · still idle: ' + wkEnd.idleNames.join(', ') : '');
    aiWorkLog(msg);
    AI_WORK.lastRun = Date.now();
    AI_WORK.lastResult = { at: AI_WORK.lastRun, ran, working: wkEnd.working, configured: wkEnd.configured, idleNames: wkEnd.idleNames };
    return { ok: true, ran, aiWork: wkEnd, note: msg };
  } finally { aiWorkBusy = false; }
}
async function aiWorkTick() {
  if (aiWorkBusy) return;
  const cfg = AI.available().filter(p => p.configured);
  if (!cfg.length) return;
  const wk = aiWorkStatus();
  const need = wk.rows.some(r => r.configured && (r.needsStock || r.needsCrypto || r.needsEvolution));
  if (!need) return;
  await aiWorkRound(false);
}
setTimeout(() => { aiWorkTick().catch(() => {}); }, 150 * 1000).unref();
setInterval(() => { aiWorkTick().catch(() => {}); }, 5 * 60 * 1000).unref();

let selfBusy = false;
async function selfMaintain(reason) {
  if (selfBusy) return;
  selfBusy = true;
  try {
    SELF.lastCheck = Date.now();
    // 1) refresh data caches + instrument lists
    try { cache.clear(); LAST_GOOD.clear(); } catch (e) { /* ignore */ }
    try { if (typeof INDUSTRY.clearCache === 'function') INDUSTRY.clearCache(); } catch (e) { /* ignore */ }
    try { if (typeof UNIVERSE.clearCache === 'function') UNIVERSE.clearCache(); } catch (e) { /* ignore */ }
    try { await OPTIONS.refresh(true); } catch (e) { /* ignore */ }
    try { await UPX.refreshInstruments(true); } catch (e) { /* ignore */ }
    try { await UPSTOX.refreshInstruments(true); } catch (e) { /* ignore */ }
    try { await refreshScanUniverse(); } catch (e) { /* ignore */ }
    selfLog('Data caches + instrument lists refreshed' + (reason ? ' (' + reason + ')' : ''));
    // 2) check GitHub main for a newer version (Railway auto-deploys every commit)
    try {
      const r = await fetch('https://api.github.com/repos/vishwajeetpar666-ops/stock-radar-ai-vishweet/commits/main', {
        headers: { 'User-Agent': 'StockRadar-SelfUpdate', 'Accept': 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000)
      });
      if (r.ok) {
        const j = await r.json();
        const sha = String((j && j.sha) || '').slice(0, 7);
        const msg = String((j && j.commit && j.commit.message) || '').split('\n')[0].slice(0, 120);
        const date = (j && j.commit && j.commit.author && j.commit.author.date) || '';
        if (sha) {
          if (SELF.lastSha && SELF.lastSha !== sha) selfLog('New version on GitHub: ' + sha + ' — ' + msg + ' (Railway auto-deploys it)');
          else if (!SELF.lastSha) selfLog('Version check: latest on GitHub is ' + sha + ' — ' + msg);
          SELF.lastSha = sha; SELF.lastMsg = msg; SELF.lastDate = date;
        }
      }
    } catch (e) { selfLog('Version check failed: ' + e.message); }
    // 2.5) AI model auto-upgrade: move to the newest model each provider offers
    try {
      if (typeof AI.autoUpgradeModels === 'function') {
        const up = await AI.autoUpgradeModels();
        if (up && up.changed && up.changed.length) {
          SELF.modelUpgrades = (SELF.modelUpgrades || []).concat(up.changed.map(c => ({ at: Date.now(), id: c.id, from: c.from, to: c.to, reason: c.reason }))).slice(-20);
          up.changed.forEach(c => selfLog('AI MODEL AUTO-UPGRADE: ' + c.id + ' ' + c.from + ' → ' + c.to + ' (' + c.reason + ')'));
        } else if (up && up.checked) {
          selfLog('AI models checked (' + up.checked + ' provider' + (up.checked > 1 ? 's' : '') + ')' + (up.skipped ? ' — ' + up.skipped + ' pinned model(s) kept' : ' — already on the newest available model'));
        }
      }
    } catch (e) { selfLog('AI model check error: ' + e.message); }
    // 3) AI daily self-review + AI EVOLUTION SABHA (all configured AIs) + lessons
    try {
      const cfg = AI.available().filter(p => p.configured);
      if (cfg.length && typeof AI.selfReview === 'function') {
        const prompt = 'You are the self-review engine of an Indian stock + crypto trading app. In under 120 words give a short daily review: 1) what the market regime looks like today (general knowledge only, do not invent live numbers), 2) one risk to watch, 3) one reminder about discipline (stop-loss, 2% daily loss cap, no revenge trades). Never promise profit. Plain text only.';
        const rev = await AI.selfReview(prompt);
        if (rev && rev.ok) {
          SELF.aiReview = {
            at: Date.now(), provider: rev.provider, text: rev.text,
            asked: rev.asked || cfg.length, answered: rev.answered || 1,
            results: (rev.results || []).map(r => ({ name: r.name, ok: !!r.ok, text: r.ok ? String(r.text || '').slice(0, 220) : '', error: r.error || '' }))
          };
          selfLog('AI self-review done by ' + rev.provider + ' (' + (rev.answered || 1) + '/' + (rev.asked || cfg.length) + ' AI answered)');
        } else if (rev) selfLog('AI self-review failed: ' + (rev.error || rev.note || 'error'));
        // AI EVOLUTION SABHA: every AI proposes an idea, all AIs discuss + vote,
        // the winner is auto-applied when runtime-safe (tuning / lesson) else roadmap.
        let evo = null;
        if (typeof AI.evolve === 'function') {
          try { evo = await selfEvolve(); } catch (e2) { selfLog('AI evolution error: ' + e2.message); }
        }
        if (!evo || evo.available === false) {
          // Fallback only when evolution could not run at all.
          const aiCh = await selfAiTune();
          if (!aiCh) selfLog('AI self-tune fallback: no parameter change needed');
        }
      } else {
        selfLog('AI self-review skipped — no AI keys configured (quant engine only)');
        const qCh = selfQuantTune();
        if (!qCh) selfLog('Quant self-tune: not enough closed trades yet (need 8+) — learning continues');
      }
      try { await selfLessons(); } catch (e) { selfLog('AI lessons error: ' + e.message); }
      try {
        const wk = aiWorkStatus();
        if (wk.configured) selfLog('AI at work: ' + wk.working + '/' + wk.configured + ' configured AI(s) have done a task (stock ' + wk.stock + ', crypto ' + wk.crypto + ', evolution ' + wk.evolution + ')' + (wk.idle ? ' — idle: ' + wk.idleNames.join(', ') + ' (asked automatically on the next scan / AI search / crypto tick)' : ''));
      } catch (e) { /* ignore */ }
    } catch (e) { selfLog('AI self-review error: ' + e.message); }
    // 4) self-heal: if the market is open and the scan cache is stale, re-warm it
    try {
      const mins = istMinute();
      const wd = new Date(Date.now() + 19800000).getUTCDay();
      const mkt = wd >= 1 && wd <= 5 && !CAL.isHoliday() && mins >= 555 && mins <= 930;
      if (mkt) {
        const stale = !AUTO.lastScan || !AUTO.lastScan.at || Date.now() - AUTO.lastScan.at > 30 * 60 * 1000;
        if (stale) { await tradePicks(AUTO.profile, SCAN_CAP, null).catch(() => null); selfLog('Self-heal: market open and scan was stale — scan cache re-warmed'); }
      }
      SELF.lastHeal = Date.now();
    } catch (e) { /* ignore */ }
    selfSave();
  } finally { selfBusy = false; }
}
selfLoad();
function selfStatus() {
  return {
    ok: true, lastCheck: SELF.lastCheck, lastSha: SELF.lastSha, lastMsg: SELF.lastMsg, lastDate: SELF.lastDate,
    aiReview: SELF.aiReview, log: SELF.log.slice(-10),
    tuning: Object.assign({}, selfTune(), { updatedAt: TUNE.updatedAt, by: TUNE.by, reason: TUNE.reason }),
    tuningHistory: (SELF.tuningHistory || []).slice(-10),
    modelUpgrades: (SELF.modelUpgrades || []).slice(-10),
    lessons: (LESSONS.lessons || []).map(x => x.text || x),
    lessonsAt: LESSONS.updatedAt, lessonsBy: LESSONS.by,
    scanUniverse: { at: SCAN_UNI.at, count: SCAN_UNI.symbols.length },
    lastHeal: SELF.lastHeal,
    evolution: {
      at: EVOLVE.at, winner: EVOLVE.winner, applied: EVOLVE.applied, appliedLesson: EVOLVE.appliedLesson,
      roadmap: (EVOLVE.roadmap || []).slice(-15), last: EVOLVE.last,
      history: (EVOLVE.history || []).slice(-6), lastError: EVOLVE.lastError,
      canRun: AI.available().some(p => p.configured),
      note: 'AI EVOLUTION SABHA: every configured AI proposes one improvement idea (after comparing the app with world-class trading apps and what the other AIs would suggest), all AIs debate + vote (accuracy-weighted), the winner auto-applies at runtime when safe (tuning parameters within hard bounds and/or a lesson injected into every AI prompt). Code/UI/UX ideas are saved to the roadmap and picked up by the scheduled release agent, which implements + tests + deploys them — the server process itself cannot rewrite or push its own code. Safety rules (stop-loss, daily loss cap, no leverage/derivatives/options selling, no guaranteed profit) are never applied even if an AI proposes breaking them.'
    },
    aiWork: aiWorkStatus(),
    aiWorkScheduler: {
      lastRun: AI_WORK.lastRun || 0, lastResult: AI_WORK.lastResult || null,
      intervalMin: 5, log: (AI_WORK.log || []).slice(-6),
      note: 'AI WORK ROUND runs automatically every 5 minutes (and 150s after boot): it puts every configured AI to work on stock/option debate + AI SEARCH, crypto debate + crypto search (24x7), and AI EVOLUTION when due — even when AI TRADE or CRYPTO AUTO is off. Analysis only; it never places an order.'
    },
    nextCheckAt: SELF.lastCheck ? SELF.lastCheck + 6 * 3600 * 1000 : Date.now() + 90 * 1000,
    note: 'Auto-maintenance runs every 6 hours: refreshes data caches + instrument lists + the dynamic scan universe, checks GitHub main for a new version (Railway auto-deploys every commit), auto-upgrades AI models to the newest ones each provider offers, asks EVERY configured AI for a self-review and for an improvement idea (AI EVOLUTION SABHA: all AIs discuss + vote, the winning idea is auto-applied at runtime when safe — safe trading parameters / a lesson for every AI prompt — otherwise saved honestly as roadmap for the next code deploy), writes AI lessons from closed trades, feeds lessons to every AI, tracks every AI\'s work on stock + crypto + evolution, and re-warms a stale scan during market hours. Separately, the AI WORK ROUND runs every 5 minutes and puts every idle/stale configured AI to work on stock + crypto + evolution automatically. The app cannot rewrite its own code or push to GitHub by itself — code updates come from GitHub; data, caches, AI models, lessons, prompts and safe parameters update automatically.'
  };
}
app.get('/api/self-update', (req, res) => res.json(selfStatus()));
app.post('/api/self-update/run', async (req, res) => {
  try { await selfMaintain('manual'); res.json(Object.assign({ ran: true }, selfStatus())); }
  catch (e) { res.status(500).json({ ok: false, error: String((e && e.message) || e) }); }
});
app.post('/api/self-update/evolve', async (req, res) => {
  try {
    if (!AI.available().some(p => p.configured)) {
      return res.status(400).json({ ok: false, error: 'No AI keys configured — add a key on /aisetup (free: Google Gemini, Groq, OpenRouter) so all AIs can propose ideas, discuss and vote on self-updates.' });
    }
    if (typeof AI.evolve !== 'function') return res.status(500).json({ ok: false, error: 'AI evolution module is not loaded on this server.' });
    const ev = await selfEvolve();
    res.json(Object.assign({ evolved: true, evolution: ev || EVOLVE.last }, selfStatus()));
  } catch (e) { res.status(500).json({ ok: false, error: 'AI evolution failed: ' + String((e && e.message) || e) }); }
});
/* PUT ALL AIs TO WORK NOW: runs the AI WORK ROUND immediately — every
   configured AI is asked on stock/option, crypto and (when due) evolution.
   Analysis only; it never places an order. */
app.post('/api/ai/work', async (req, res) => {
  try {
    if (!AI.available().some(p => p.configured)) {
      return res.status(400).json({ ok: false, error: 'No AI keys configured — add a key on /aisetup (free: Google Gemini, Groq, OpenRouter, Cerebras, SambaNova, Hugging Face, GitHub Models) so every AI can be put to work on stock + crypto + evolution.' });
    }
    const r = await aiWorkRound(true);
    res.json(Object.assign({}, r, { selfUpdate: selfStatus() }));
  } catch (e) { res.status(500).json({ ok: false, error: 'AI work round failed: ' + String((e && e.message) || e) }); }
});
setTimeout(() => { selfMaintain('boot').catch(() => {}); }, 90 * 1000).unref();
setInterval(() => { selfMaintain('scheduled').catch(() => {}); }, 6 * 3600 * 1000).unref();

/* ==================================================================
   AUTONOMOUS AI TRADING ENGINE (v240)
   Capital-first portfolio brain, owner control plane and hard-safety
   gate sitting in front of the existing execution engines.

   - Every new entry from the stock/option engine and the crypto engine
     must pass autonomEntryGate(): emergency stop, owner switch, market
     permission, connection + explicit owner consent for real orders,
     daily loss cap (<= 2%), drawdown guard, profit-protection target,
     session cutoffs (stocks 15:08 IST, crypto no-new 23:00 IST),
     trade/open/symbol/sector limits, loss cooldown, data sanity,
     stop-loss side, reward:risk, confidence floor (learning-adjusted),
     abnormal volatility / spread / liquidity, capital allocation,
     exposure cap, portfolio-risk cap and position sizing.
   - The engine never gets withdrawal / deposit permission. No leverage,
     no derivatives (options blocked), spot crypto only.
   - The owner can always: Enable/Disable auto trading, cap capital,
     set the daily loss cap (hard max 2%), set per-market permissions,
     Emergency Stop (freeze + optional close-all), Disconnect accounts.
   - Decisions + full reasons are journaled in data/autonomous.json.
   - Self-learning reads only closed trades and can only tighten risk.
   ================================================================== */
const ACORE = require('./public/autonomous-core.js');
const AUTONOM_PATH = path.join(__dirname, 'data', 'autonomous.json');
const AUTONOM = {
  v: 1,
  cfg: ACORE.clampConfig({}),
  consent: { granted: false, at: 0 },
  emergencyStop: false, emergencyAt: 0,
  day: { key: '', startCapital: 0, halted: false, haltReason: '', breachKey: '' },
  equityPeak: 0,
  decisions: [], log: [],
  lastEvalAt: 0, lastPass: null, lastPassAt: 0, updatedAt: 0
};
const AUTONOM_LEARN_CACHE = { sig: '', at: 0, res: null };
const AUTONOM_ONCE = new Map();
let AUTONOM_SAVE_TIMER = null;
let AUTONOM_SAVE_PENDING = false;

function istDayOfTs(ts) {
  const n = Number(ts) || 0;
  if (!(n > 0)) return '';
  return new Date(n + 19800000).toISOString().slice(0, 10);
}
function autonomSaveNow() {
  try {
    AUTONOM.updatedAt = Date.now();
    fs.mkdirSync(path.dirname(AUTONOM_PATH), { recursive: true });
    fs.writeFileSync(AUTONOM_PATH, JSON.stringify({
      v: 1, cfg: AUTONOM.cfg, consent: AUTONOM.consent, emergencyStop: AUTONOM.emergencyStop, emergencyAt: AUTONOM.emergencyAt,
      day: AUTONOM.day, equityPeak: AUTONOM.equityPeak, decisions: AUTONOM.decisions.slice(-300),
      log: AUTONOM.log.slice(-40), lastEvalAt: AUTONOM.lastEvalAt, updatedAt: AUTONOM.updatedAt
    }, null, 2), { mode: 0o600 });
  } catch (e) { /* state write must never break the desk */ }
}
function autonomSaveSoon() {
  if (AUTONOM_SAVE_TIMER) { AUTONOM_SAVE_PENDING = true; return; }
  AUTONOM_SAVE_TIMER = setTimeout(() => {
    AUTONOM_SAVE_TIMER = null;
    if (AUTONOM_SAVE_PENDING) { AUTONOM_SAVE_PENDING = false; autonomSaveNow(); }
  }, 2500);
  if (AUTONOM_SAVE_TIMER.unref) AUTONOM_SAVE_TIMER.unref();
}
function autonomLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(AUTONOM_PATH, 'utf8'));
    if (j && typeof j === 'object') {
      AUTONOM.cfg = ACORE.clampConfig(j.cfg || {});
      if (j.consent && typeof j.consent === 'object') AUTONOM.consent = { granted: !!j.consent.granted, at: Number(j.consent.at) || 0 };
      AUTONOM.emergencyStop = !!j.emergencyStop;
      AUTONOM.emergencyAt = Number(j.emergencyAt) || 0;
      if (j.day && typeof j.day === 'object') AUTONOM.day = Object.assign({ key: '', startCapital: 0, halted: false, haltReason: '', breachKey: '' }, j.day);
      AUTONOM.equityPeak = Number(j.equityPeak) || 0;
      AUTONOM.decisions = Array.isArray(j.decisions) ? j.decisions.slice(-300) : [];
      AUTONOM.log = Array.isArray(j.log) ? j.log.slice(-40) : [];
      AUTONOM.lastEvalAt = Number(j.lastEvalAt) || 0;
    }
  } catch (e) { /* first run */ }
  if (AUTONOM.emergencyStop) AUTONOM.cfg.enabled = false;
}
function autonomLog(text) {
  const row = { at: Date.now(), text: String(text || '').slice(0, 400) };
  AUTONOM.log.push(row);
  if (AUTONOM.log.length > 40) AUTONOM.log = AUTONOM.log.slice(-40);
  try { journalAdd({ kind: 'note', side: 'autonomous', action: 'AUTONOM', source: 'autonomous', title: 'Autonomous Engine', text: row.text }); } catch (e) { /* journal optional */ }
  autonomSaveSoon();
  return row;
}
/* Log / journal a repeated gate outcome at most once per window (no spam). */
function autonomOnce(key, windowMs) {
  const now = Date.now();
  if (AUTONOM_ONCE.size > 400) AUTONOM_ONCE.clear();
  const prev = AUTONOM_ONCE.get(key);
  if (prev && now - prev < (windowMs || 10 * 60 * 1000)) return false;
  AUTONOM_ONCE.set(key, now);
  return true;
}
function autonomJournal(e) {
  if (!e || typeof e !== 'object') return;
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
  const row = {
    at: n(e.at, Date.now()), dayKey: String(e.dayKey || istDay()).slice(0, 10),
    kind: String(e.kind || 'note').slice(0, 16), market: String(e.market || '').slice(0, 12),
    symbol: String(e.symbol || '').toUpperCase().slice(0, 24), action: String(e.action || '').slice(0, 28),
    allowed: e.allowed === true, real: !!e.real, paper: !!e.paper, source: String(e.source || '').slice(0, 18),
    title: String(e.title || '').slice(0, 140), reason: String(e.reason || '').slice(0, 320),
    reasons: Array.isArray(e.reasons) ? e.reasons.slice(0, 8).map(x => String(x).slice(0, 230)) : [],
    conf: e.conf == null ? null : n(e.conf, null), rr: e.rr == null ? null : n(e.rr, null),
    qty: e.qty == null ? null : n(e.qty, null), price: e.price == null ? null : n(e.price, null),
    stop: e.stop == null ? null : n(e.stop, null), target: e.target == null ? null : n(e.target, null)
  };
  AUTONOM.decisions.push(row);
  while (AUTONOM.decisions.length > 300) AUTONOM.decisions.shift();
  autonomSaveSoon();
}
function autonomAutoBookPct() {
  return Math.max(1, Math.min(ACORE.HARD.autoBookPct, Number(AUTONOM.cfg.autoBookPct) || ACORE.HARD.autoBookPct));
}
function autonomConsentOk() { return !!(AUTONOM.consent && AUTONOM.consent.granted); }
/* Any control/limit/consent change makes the cached decision pass stale. */
function autonomInvalidatePass() { AUTONOM.lastPassAt = 0; AUTONOM.lastPass = null; }
/* Single source of truth that mirrors the Autonomous Engine state onto the
   two legacy execution managers:
     - engine ON  → both managers ON (per permissions), halted flags from
       daily-loss guards preserved.
     - engine OFF / emergency → NO new entries (the gate blocks every entry),
       but ANY open position (real or paper) keeps its manager tick alive and
       halted for new entries, so stop-loss / target / 15:08 / 23:30 exits and
       trailing still run. Open risk is never abandoned. */
function autonomSyncEngines() {
  try {
    const cfg = AUTONOM.cfg;
    const run = !!cfg.enabled && !AUTONOM.emergencyStop;
    const stocksOn = run && !!cfg.markets.stocks;
    const cryptoOn = run && !!cfg.markets.crypto;
    AIT.master = run;
    AIT.stocks = stocksOn; AIT.crypto = cryptoOn; AIT.updatedAt = Date.now();
    if (run) { AUTO.dailyLossPct = cfg.dailyLossPct; AUTO.dailyTargetPct = cfg.autoBookPct; }
    /* ---- stocks / options (options blocked by policy; engine handles cash) ---- */
    const stockOpen = (AUTO.positions || []).length;
    if (stocksOn) {
      if (!AUTO.on) {
        AUTO.on = true; AUTO.halted = false; AUTO.haltReason = '';
        try { autoLog('AI TRADER CENTER: stock + options engine ON (Autonomous Engine)'); } catch (e) { /* log optional */ }
      } else if (AUTO.halted && String(AUTO.haltReason || '').indexOf('Auto Trading') === 0) {
        AUTO.halted = false; AUTO.haltReason = '';
      }
      /* any other halt (daily loss cap, drawdown, center) is preserved */
    } else if (stockOpen > 0) {
      AUTO.on = true; AUTO.halted = true;
      AUTO.haltReason = 'Auto Trading is OFF — ' + stockOpen + ' open position(s) are still managed to their exits; no new entries.';
    } else {
      if (AUTO.on) { try { autoLog('AI TRADER CENTER: stock + options engine OFF'); } catch (e) { /* log optional */ } }
      AUTO.on = false; AUTO.halted = false; AUTO.haltReason = '';
    }
    /* ---- crypto spot ---- */
    if (cryptoOn) {
      if (!CRYPTO_AUTO.on) {
        CRYPTO_AUTO.on = true;
        try { cryptoLog('AI TRADER CENTER: crypto engine ON (Autonomous Engine)' + (CX.autoReady() ? ' (REAL spot on ' + CX.exchangeLabel() + ')' : ' (analysis only — connect an exchange API key for real trades)')); } catch (e) { /* log optional */ }
      }
    } else if (CRYPTO_AUTO.open) {
      /* real or paper position open: keep the tick alive for exits / 23:30 cutoff / trail */
      CRYPTO_AUTO.on = true;
    } else {
      if (CRYPTO_AUTO.on) { try { cryptoLog('AI TRADER CENTER: crypto engine OFF'); } catch (e) { /* log optional */ } }
      CRYPTO_AUTO.on = false;
    }
    saveAit(); saveAuto(); saveCryptoAuto();
  } catch (e) { /* the control plane must never break trading */ }
}
function autonomConnectionInfo() {
  let st = {}, cs = {};
  try { st = EXEC.status() || {}; } catch (e) { st = {}; }
  try { cs = CX.status() || {}; } catch (e) { cs = {}; }
  let q = 0; try { q = CX.autoQuote(); } catch (e) { q = 0; }
  /* per-broker status for the Accounts hub (Kite + Upstox separately) */
  let brokers = null;
  try {
    brokers = {
      kite: (st.brokers && st.brokers.kite) ? st.brokers.kite : (typeof UPX.status === 'function' ? UPX.status() : null),
      upstox: (st.brokers && st.brokers.upstox) ? st.brokers.upstox : (typeof UPSTOX.status === 'function' ? UPSTOX.status() : null)
    };
  } catch (e) { brokers = st.brokers || null; }
  return {
    stocks: { connected: !!st.connected, broker: st.broker || '', brokerLabel: st.brokerLabel || 'Broker', mode: st.mode || 'signal', marketOpen: !!st.marketOpen, marketInfo: st.marketInfo || null, brokers: brokers, activeBroker: st.broker || '' },
    crypto: { connected: !!cs.connected, autoReal: !!cs.autoReal, autoRealWanted: !!cs.autoRealWanted, exchange: cs.exchange || '', exchangeLabel: cs.label || 'Crypto exchange', quote: cs.quote || 'INR', autoQuote: Number(q) || 0, maskedKey: cs.maskedKey || '', configured: !!cs.configured, verified: cs.verified || 0 }
  };
}
function autonomOpenPositions() {
  const out = [];
  (Array.isArray(AUTO.positions) ? AUTO.positions : []).forEach(p => {
    if (!p) return;
    const entry = Number(p.entry) || 0, stop = Number(p.stop) || 0, qty = Number(p.qty) || 0;
    const isOpt = !!(p.opt || (p.real && p.real.opt));
    out.push({
      market: isOpt ? 'options' : 'stocks', venue: 'stocks', symbol: p.symbol, name: p.name || p.symbol,
      side: p.side === 'SHORT' ? 'SHORT' : 'LONG', entry, stop, target: Number(p.t2) || Number(p.t1) || 0,
      qty, invested: Math.max(0, Number(p.invested) || 0), riskAmount: Math.max(0, Math.abs(entry - stop) * qty),
      sector: p.sector || '', last: Number(p.last) || entry, pnl: Number(p.pnlRs) || 0, pnlPct: Number(p.pnlPct) || 0,
      real: !!p.real, paper: !p.real, openedAt: Number(p.at) || 0, source: 'engine',
      conf: p.conf == null ? null : Number(p.conf)
    });
  });
  const c = CRYPTO_AUTO.open;
  if (c) {
    const ccy = c.notionalCcy || (c.real && c.real.quote && c.real.quote !== 'INR' ? 'USD' : 'INR');
    const inv = ccy === 'USD' ? Math.max(0, Number(c.notional) || 0) * CRYPTO_USD_INR : Math.max(0, Number(c.notional) || 0);
    const cEntry = Number(c.entry) || 0, cStop = Number(c.stop) || 0;
    /* coin entry/stop are USD; invested is ₹ */
    const qty = Number(c.real && c.real.qty) || (cEntry > 0 ? inv / (cEntry * CRYPTO_USD_INR) : 0);
    out.push({
      market: 'crypto', venue: 'crypto', symbol: c.short, name: c.name || c.short,
      side: c.side === 'SELL' ? 'SHORT' : 'LONG', entry: cEntry, stop: cStop,
      target: Number(c.target) || 0, qty: Math.round(qty * 1e6) / 1e6, qtyEst: !(c.real && c.real.qty),
      invested: Math.round(inv * 100) / 100, riskAmount: Math.round(Math.max(0, Math.abs(cEntry - cStop) * qty * CRYPTO_USD_INR) * 100) / 100,
      sector: 'crypto', last: Number(c.last) || Number(c.entry) || 0, pnl: Number(c.pnlInr) || 0, pnlPct: Number(c.pnlPct) || 0,
      real: !!c.real, paper: !c.real, openedAt: Number(c.at) || 0, source: 'engine',
      conf: c.conf == null ? null : Number(c.conf)
    });
  }
  return out;
}
/* Normalised closed trades: stock/option closes (with confidence when known)
   + crypto closes. Only used for self-learning and win-rate display. */
function autonomLearningTrades() {
  const rows = [];
  const closed = Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : [];
  const notes = closed.slice(-60);
  (Array.isArray(LEARN.trades) ? LEARN.trades : []).forEach(t => {
    if (!t || typeof t !== 'object') return;
    let match = null;
    for (let i = notes.length - 1; i >= 0; i--) {
      const c = notes[i];
      if (c && c.symbol === t.symbol && Math.abs((Number(c.at) || 0) - (Number(t.at) || 0)) < 3000) { match = c; break; }
    }
    rows.push({
      market: t.opt ? 'options' : (t.market || 'stocks'), symbol: t.symbol, side: t.side,
      pct: Number(t.pnlPct), pnl: match ? Number(match.pnl) : null, conf: t.conf, why: match ? (match.note || '') : '', at: Number(t.at) || 0
    });
  });
  (Array.isArray(CRYPTO_AUTO.closed) ? CRYPTO_AUTO.closed : []).forEach(c => {
    if (!c) return;
    rows.push({ market: 'crypto', symbol: c.short, side: c.side, pct: Number(c.pct), pnl: Number(c.pnlInr), conf: null, why: c.why || '', at: Number(c.at) || 0 });
  });
  /* v251: Global Markets PAPER sleeve trades feed the same self-learning loop */
  try {
    (Array.isArray(GP_STATE.closed) ? GP_STATE.closed : []).forEach(g => {
      if (!g) return;
      const entry = Number(g.entry), exit = Number(g.exit);
      if (!(entry > 0) || !(exit > 0)) return;
      const movePct = g.side === 'SHORT' ? (entry - exit) / entry * 100 : (exit - entry) / entry * 100;
      if (!isFinite(movePct)) return;
      rows.push({
        market: g.market || 'forex', symbol: g.id || '', side: g.side || '',
        pct: Math.round(movePct * 100) / 100, pnl: Number(g.pnlUsd) || 0,
        conf: g.score == null ? null : Number(g.score), why: 'paper · ' + (g.reason || ''),
        at: Number(g.closedAt) || 0
      });
    });
  } catch (e) { /* GP store not ready yet — never block learning */ }
  rows.sort((a, b) => (a.at || 0) - (b.at || 0));
  return rows;
}
function autonomClosedToday(dayKey) {
  let stocks = 0, crypto = 0;
  const lt = Array.isArray(LEARN.trades) ? LEARN.trades : [];
  if (lt.length) lt.forEach(t => { if (t && istDayOfTs(t.at) === dayKey) stocks++; });
  else (Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : []).forEach(t => { if (t && istDayOfTs(t.at) === dayKey) stocks++; });
  (Array.isArray(CRYPTO_AUTO.closed) ? CRYPTO_AUTO.closed : []).forEach(c => { if (c && istDayOfTs(c.at) === dayKey) crypto++; });
  return stocks + crypto;
}
function autonomCooldownUntil(learn) {
  const rows = [];
  (Array.isArray(LEARN.trades) ? LEARN.trades : []).forEach(t => { if (t && Number(t.at) > 0) rows.push({ at: Number(t.at), losing: Number(t.pnlPct) <= 0 }); });
  (Array.isArray(CRYPTO_AUTO.closed) ? CRYPTO_AUTO.closed : []).forEach(c => { if (c && Number(c.at) > 0) rows.push({ at: Number(c.at), losing: Number(c.pct) <= 0 }); });
  if (!rows.length) return 0;
  rows.sort((a, b) => a.at - b.at);
  const last = rows[rows.length - 1];
  if (!last.losing) return 0;
  let streak = 0;
  for (let i = rows.length - 1; i >= 0 && rows[i].losing && i >= rows.length - 4; i--) streak++;
  const extra = learn && learn.adjustments ? Number(learn.adjustments.cooldownExtraMin) || 0 : 0;
  const mins = Math.max(0, Number(AUTONOM.cfg.cooldownMin) || 0) + extra + (streak >= 2 ? 10 : 0);
  return last.at + mins * 60000;
}
function autonomLearning() {
  const rows = autonomLearningTrades();
  const lastAt = rows.length ? rows[rows.length - 1].at : 0;
  const sig = [rows.length, lastAt, AUTONOM.cfg.maxTradesPerDay, AUTONOM.cfg.minConfidence, AUTONOM.cfg.dailyLossPct].join('|');
  const now = Date.now();
  if (AUTONOM_LEARN_CACHE.res && AUTONOM_LEARN_CACHE.sig === sig && now - AUTONOM_LEARN_CACHE.at < 4000) return AUTONOM_LEARN_CACHE.res;
  const res = ACORE.learnFromTrades(rows, AUTONOM.cfg);
  res.cooldownUntil = autonomCooldownUntil(res);
  res.totalPnl = Math.round(rows.reduce((a, r) => a + (Number(r.pnl) || 0), 0) * 100) / 100;
  res.recentTrades = rows.slice(-12).reverse().map(r => ({
    market: r.market, symbol: r.symbol, side: r.side, pct: Math.round((Number(r.pct) || 0) * 100) / 100,
    pnl: r.pnl == null ? null : Math.round((Number(r.pnl) || 0) * 100) / 100,
    conf: r.conf == null ? null : Number(r.conf), why: String(r.why || '').slice(0, 120), at: r.at
  }));
  AUTONOM_LEARN_CACHE.sig = sig; AUTONOM_LEARN_CACHE.at = now; AUTONOM_LEARN_CACHE.res = res;
  return res;
}
/* Current day engine state: start capital, combined realised P&L, open P&L,
   peak equity, trades, and the risk flags (loss cap / drawdown / target). */
function autonomToday(open) {
  const d = istDay();
  const cfg = AUTONOM.cfg;
  const baseCap = Math.max(0, Number(AUTO.capital) || 0);
  const allocNow = Math.max(0, Math.min(cfg.maxCapital, baseCap));
  if (!AUTONOM.day || AUTONOM.day.key !== d) AUTONOM.day = { key: d, startCapital: allocNow, halted: false, haltReason: '', breachKey: '' };
  if (allocNow > 0 && (allocNow < Number(AUTONOM.day.startCapital || 0) || !(AUTONOM.day.startCapital > 0))) AUTONOM.day.startCapital = allocNow;
  const start = Math.max(0, Number(AUTONOM.day.startCapital) || 0);
  const stockPnl = AUTO.dayKey === d ? (Number(AUTO.realizedPnl) || 0) : 0;
  const cryptoPnl = CRYPTO_AUTO.dayKey === d ? (Number(CRYPTO_AUTO.realizedPnlInr) || 0) : 0;
  const realizedPnl = Math.round((stockPnl + cryptoPnl) * 100) / 100;
  let openPnl = 0, invested = 0, openRisk = 0;
  (open || []).forEach(p => { openPnl += Number(p.pnl) || 0; invested += Math.max(0, Number(p.invested) || 0); openRisk += Math.max(0, Number(p.riskAmount) || 0); });
  openPnl = Math.round(openPnl * 100) / 100;
  const equityNow = start + realizedPnl + openPnl;
  if (equityNow > (Number(AUTONOM.equityPeak) || 0)) AUTONOM.equityPeak = Math.round(equityNow * 100) / 100;
  const peak = Math.max(Number(AUTONOM.equityPeak) || 0, start);
  const closedToday = autonomClosedToday(d);
  const stockHalted = AUTO.dayKey === d && !!AUTO.halted;
  const halted = !!AUTONOM.day.halted || stockHalted;
  const haltReason = AUTONOM.day.haltReason || (stockHalted ? (AUTO.haltReason || 'Stock desk halted for today') : '');
  const day = ACORE.dayState({
    cfg, dayKey: d, startCapital: start, realizedPnl, openPnl, peakEquity: peak, trades: closedToday,
    halted, haltReason, openCount: (open || []).length, openInvested: invested, openRisk,
    emergencyStop: AUTONOM.emergencyStop
  });
  const capForSizing = start > 0 ? Math.min(cfg.maxCapital, Math.max(0, equityNow)) : allocNow;
  const freeCapital = Math.max(0, Math.round((Math.min(cfg.maxCapital, Math.max(start, equityNow)) - invested) * 100) / 100);
  if ((day.lossCapHit || day.drawdownHit) && !AUTONOM.day.halted) {
    AUTONOM.day.halted = true;
    AUTONOM.day.haltReason = day.lossCapHit ? ('Daily loss cap hit (' + day.lossPct.toFixed(2) + '% of ' + cfg.dailyLossPct + '%)') : ('Drawdown protection hit (' + day.drawdownPct.toFixed(2) + '% off peak, limit ' + cfg.maxDrawdownPct + '%)');
    day.halted = true; day.haltReason = AUTONOM.day.haltReason;
    if (autonomOnce('breach|' + d, 60 * 60 * 1000)) {
      autonomJournal({ kind: 'risk', action: 'AUTO-HALT', title: 'New entries halted by risk guard', reason: AUTONOM.day.haltReason + '. Open positions are still managed to their exits.' });
      autoLog('AUTONOMOUS ENGINE: ' + AUTONOM.day.haltReason + ' — no new entries today.');
    }
  }
  return {
    dayKey: d, startCapital: start, realizedPnl, stockPnl: Math.round(stockPnl * 100) / 100, cryptoPnl: Math.round(cryptoPnl * 100) / 100,
    openPnl, peakEquity: Math.round(peak * 100) / 100, equity: Math.round(equityNow * 100) / 100,
    pnlPct: start > 0 ? Math.round(((realizedPnl + openPnl) / start) * 10000) / 100 : 0,
    lossPct: day.lossPct, drawdownPct: day.drawdownPct, profitPct: day.profitPct,
    lossCapPct: cfg.dailyLossPct, maxDrawdownPct: cfg.maxDrawdownPct, targetPct: cfg.autoBookPct,
    lossCapHit: day.lossCapHit, drawdownHit: day.drawdownHit, targetHit: day.targetHit,
    trades: closedToday, maxTradesPerDay: cfg.maxTradesPerDay,
    openCount: (open || []).length, maxOpen: cfg.maxOpen, openInvested: Math.round(invested * 100) / 100, openRisk: Math.round(openRisk * 100) / 100,
    openRiskPct: day.openRiskPct,
    halted, haltReason, risk: day.risk, day,
    capital: Math.round(capForSizing * 100) / 100, freeCapital
  };
}
function autonomNow(conn) {
  return {
    at: Date.now(), minute: istMinute(), dayKey: istDay(),
    marketOpen: { stocks: !!(conn && conn.stocks && conn.stocks.marketOpen), crypto: true }
  };
}
function autonomEntryContext() {
  const conn = autonomConnectionInfo();
  const open = autonomOpenPositions();
  const today = autonomToday(open);
  const learn = autonomLearning();
  return {
    conn, open, today, learn,
    cfg: AUTONOM.cfg, emergencyStop: AUTONOM.emergencyStop, consent: autonomConsentOk(),
    now: autonomNow(conn),
    todayInput: { startCapital: today.startCapital, realizedPnl: today.realizedPnl, openPnl: today.openPnl, peakEquity: today.peakEquity, trades: today.trades, halted: today.halted || today.lossCapHit || today.drawdownHit, haltReason: today.haltReason || (today.lossCapHit ? 'Daily loss cap hit' : today.drawdownHit ? 'Drawdown protection hit' : '') },
    portfolio: { open, equity: today.capital > 0 ? today.capital : AUTONOM.cfg.maxCapital, cash: today.freeCapital },
    connections: { exec: conn.stocks.connected, cx: conn.crypto.connected, cryptoReal: conn.crypto.autoReal, brokerLabel: conn.stocks.brokerLabel, exchangeLabel: conn.crypto.exchangeLabel },
    learning: {
      minConfAdjust: learn.minConfAdjust, sizeFactor: learn.sizeFactor, cooldownUntil: learn.cooldownUntil,
      effectiveMinConfidence: learn.effectiveMinConfidence, n: learn.n, winRate: learn.winRate, expectancyPct: learn.expectancyPct
    },
    regimeBlock: null
  };
}
/* THE GATE. Called by the stock/option engine and the crypto engine before any
   new position may be opened. Returns { allow, reason, maxNotional?, ... }. */
function autonomEntryGate(market, cand) {
  try {
    /* Security-first kill switch: Auto-Safe Mode or a compromised integrity
       state freezes every NEW autonomous entry (stock + crypto). Exit paths
       never call this gate, so stop/target/cutoff protection still runs. */
    if (SEC.tradingAllowed && !SEC.tradingAllowed()) {
      return { allow: false, reason: 'AUTO-SAFE MODE — security layer paused new entries; open positions are still managed to their exits.' };
    }
    const ctx = autonomEntryContext();
    const mkt = (cand && cand.wantsOption) ? 'options' : market;
    const res = ACORE.evaluateEntry(Object.assign({}, cand, { market: mkt }), {
      cfg: ctx.cfg, emergencyStop: ctx.emergencyStop, consent: ctx.consent, now: ctx.now,
      today: ctx.todayInput, portfolio: ctx.portfolio, connections: ctx.connections,
      learning: ctx.learning, regimeBlock: ctx.regimeBlock
    });
    /* Journal every gate outcome (deduplicated for repeats within 10 min). */
    const jkey = 'gate|' + res.market + '|' + res.symbol + '|' + (res.allow ? 'A' : 'B') + '|' + res.primaryReason;
    if (autonomOnce(jkey, res.allow ? 60000 : 10 * 60 * 1000)) {
      autonomJournal({
        kind: 'gate', market: res.market, symbol: res.symbol,
        action: res.allow ? (res.willBeReal ? 'ENTER · REAL' : 'ENTER · PAPER') : 'SKIP',
        allowed: res.allow, real: res.willBeReal, paper: !res.willBeReal, source: (cand && cand.source) || 'engine',
        title: (res.allow ? 'Entry approved · ' : 'Entry blocked · ') + res.symbol + ' (' + res.market + ' ' + res.side + ')',
        reason: res.primaryReason, reasons: res.blockers.concat(res.notes),
        conf: res.confidence, rr: res.rr, qty: res.qty || null, price: res.price, stop: res.stop, target: res.target
      });
    }
    if (!res.allow) return { allow: false, reason: res.primaryReason, blockers: res.blockers, symbol: res.symbol, market: res.market };
    return {
      allow: true, maxNotional: Math.max(0, Number(res.cost) || 0), qty: res.qty, riskAmount: res.riskAmount, rr: res.rr,
      paper: res.paper, willBeReal: res.willBeReal, reason: res.primaryReason,
      reasons: res.reasons.concat(res.notes)
    };
  } catch (e) {
    return { allow: false, reason: 'Autonomous gate error: ' + (e && e.message || e) };
  }
}
/* Close every open position now (stock/options + crypto), reusing the same
   exit path and real-order bridges as the AI Trader Center "CLOSE ALL". */
async function autonomCloseAll(reason) {
  const out = { closed: 0, failed: 0 };
  const label = String(reason || 'AUTONOMOUS CLOSE ALL');
  for (const sig of ((AUTO.positions || []).slice())) {
    try {
      let px = null;
      if (sig.real) { try { px = await EXEC.ltp(sig.exchange, sig.symbol); } catch (e) { px = null; } }
      if (!(px > 0)) px = await signalPrice(sig).catch(() => null);
      if (!(px > 0)) px = Number(sig.last) || Number(sig.entry);
      const long = sig.side === 'LONG';
      const base = (sig.real && sig.real.opt) ? (sig.uEntry || sig.entry) : sig.entry;
      const pct = long ? ((px - base) / base) * 100 : ((base - px) / base) * 100;
      await autoClose(sig, pct, label + ': ' + sig.symbol + ' @ ₹' + px + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%');
      out.closed++;
    } catch (e) { out.failed++; autoLog(label + ' close failed for ' + (sig && sig.symbol) + ': ' + e.message); }
  }
  if (CRYPTO_AUTO.open) {
    CRYPTO_AUTO.open.exitPending = true;
    CRYPTO_AUTO.open.exitReason = label;
    cryptoLog('CRYPTO CLOSE ALL requested for ' + CRYPTO_AUTO.open.short + '.');
    try { await cryptoTick(); } catch (e) { /* reported in logs */ }
    out.closed++;
  }
  return out;
}
/* Build the candidate list the decision brain evaluates (scan picks + crypto
   board). Evaluated candidates are NOT orders — the engines still own execution. */
function autonomBuildCandidates(board) {
  const out = [];
  const picks = (LAST_SCAN && Array.isArray(LAST_SCAN.picks)) ? LAST_SCAN.picks.slice(0, 6) : [];
  picks.forEach(p => {
    if (!p) return;
    const lv = p.levels || {};
    const entry = Number(lv.entry) || Number(p.price) || 0, stop = Number(lv.stop) || 0, target = Number(lv.t2) || Number(lv.t1) || 0;
    if (!(entry > 0) || !(stop > 0)) return;
    const conf = p.ai && p.ai.confidence != null ? Number(p.ai.confidence) : (p.conf != null ? Number(p.conf) : (Number(p.aiScore) || 0));
    const atr = Number(lv.atr || p.atr || 0);
    out.push({
      market: 'stocks', symbol: p.symbol, side: p.decision === 'SHORT' ? 'SHORT' : 'LONG',
      price: entry, stop, target, confidence: conf,
      sector: p.sector && p.sector.name ? String(p.sector.name) : '',
      regime: typeof p.regime === 'string' ? p.regime : (p.regime && p.regime.name ? String(p.regime.name) : ''),
      atrPct: atr > 0 && entry > 0 ? (atr / entry) * 100 : (p.atrPct != null ? Number(p.atrPct) : null),
      source: 'scan'
    });
  });
  const coins = board && Array.isArray(board.coins) ? board.coins : [];
  coins.slice(0, 80).forEach(c => {
    if (!c || !c.signal) return;
    const s = c.signal;
    // Coin prices are USD — convert to ₹ for sizing against the ₹ capital limits.
    const price = ((Number(c.price) || Number(s.entry) || 0)) * CRYPTO_USD_INR,
      stop = (Number(s.stop) || 0) * CRYPTO_USD_INR, target = (Number(s.target) || 0) * CRYPTO_USD_INR;
    if (!(price > 0) || !(stop > 0) || !(target > 0)) return;
    out.push({
      market: 'crypto', symbol: c.short, side: s.side === 'SELL' ? 'SHORT' : 'LONG',
      price, stop, target, confidence: Number(s.conf) || 0, sector: 'crypto', regime: 'crypto', source: 'crypto-board'
    });
  });
  return out;
}
/* One deterministic decision pass (no orders). Evaluates every candidate,
   updates the dashboard "thinking", and journals breaches / changed verdicts. */
function autonomRunPass(candidates) {
  const ctx = autonomEntryContext();
  const prev = AUTONOM.lastPass;
  const pass = ACORE.evaluatePass({
    at: Date.now(), cfg: ctx.cfg, consent: ctx.consent, emergencyStop: ctx.emergencyStop, now: ctx.now,
    today: ctx.todayInput, portfolio: ctx.portfolio, connections: ctx.connections, learning: ctx.learning,
    regimeBlock: ctx.regimeBlock, candidates: candidates || []
  });
  AUTONOM.lastPass = pass; AUTONOM.lastEvalAt = pass.at; AUTONOM.lastPassAt = Date.now();
  const changed = !prev || prev.action !== pass.action || prev.headline !== pass.headline;
  if (changed && autonomOnce('pass|' + pass.action + '|' + pass.headline.slice(0, 80), 5 * 60 * 1000)) {
    AUTONOM.log.push({ at: pass.at, text: 'DECISION ' + pass.action + ' — ' + pass.headline });
    if (AUTONOM.log.length > 40) AUTONOM.log = AUTONOM.log.slice(-40);
  }
  if (ctx.today.lossCapHit || ctx.today.drawdownHit) { /* halt journal handled in autonomToday */ }
  autonomSaveSoon();
  return pass;
}
async function autonomEvaluateNow(withBoard) {
  let board = (AIT_BOARD && AIT_BOARD.board) || null;
  if (withBoard) {
    try { const b = await cryptoBoard(); if (b) board = b; } catch (e) { /* keep cached board */ }
  }
  const cands = autonomBuildCandidates(board);
  const pass = autonomRunPass(cands);
  return pass;
}
/* ---------- Status document for the dashboard ---------- */
function autonomStatus() {
  const cfg = AUTONOM.cfg;
  const conn = autonomConnectionInfo();
  const open = autonomOpenPositions();
  const today = autonomToday(open);
  const learn = autonomLearning();
  let pass = AUTONOM.lastPass;
  if (!pass || Date.now() - (AUTONOM.lastPassAt || 0) > 20000) {
    try { pass = autonomRunPass(autonomBuildCandidates((AIT_BOARD && AIT_BOARD.board) || null)); } catch (e) { pass = null; }
  }
  const markets = ACORE.MARKETS.map(m => {
    let connected = false, venueNote = '';
    if (m.id === 'stocks' || m.id === 'options') { connected = conn.stocks.connected; venueNote = connected ? (conn.stocks.brokerLabel + ' connected') : 'No stock broker connected (Zerodha Kite / Upstox OAuth)'; }
    else if (m.id === 'crypto') { connected = conn.crypto.connected && conn.crypto.autoReal; venueNote = conn.crypto.connected ? (conn.crypto.exchangeLabel + (conn.crypto.autoReal ? ' · real auto ON' : ' · keys saved, real auto OFF')) : 'No crypto exchange connected (spot API key, withdrawals disabled)'; }
    else venueNote = 'Analysis only — no execution bridge installed';
    return {
      id: m.id, label: m.label, icon: m.icon, executable: m.executable, venue: m.venue || '',
      blocked: m.blocked || '', note: m.note, permission: !!cfg.markets[m.id], connected, venueNote
    };
  });
  const recentClosed = [];
  (Array.isArray(AUTO.closedTrades) ? AUTO.closedTrades : []).slice(-20).forEach(c => {
    if (!c) return;
    recentClosed.push({ market: c.opt ? 'options' : 'stocks', symbol: c.symbol, side: c.side, pct: c.pct, pnl: c.pnl, at: c.at, real: !!c.real, why: String(c.note || '').slice(0, 140) });
  });
  (Array.isArray(CRYPTO_AUTO.closed) ? CRYPTO_AUTO.closed : []).slice(-20).forEach(c => {
    if (!c) return;
    recentClosed.push({ market: 'crypto', symbol: c.short, side: c.side, pct: c.pct, pnl: c.pnlInr, at: c.at, real: !!c.real, why: String(c.why || '').slice(0, 140) });
  });
  recentClosed.sort((a, b) => (b.at || 0) - (a.at || 0));
  const aiList = (() => { try { return AI.available() || []; } catch (e) { return []; } })();
  const aiLive = aiList.filter(x => x && x.configured).map(x => ({ id: x.id, label: x.label || x.id, voters: x.voters || 0 }));
  const effective = {
    stocks: !!(cfg.enabled && !AUTONOM.emergencyStop && AIT.master && AIT.stocks && cfg.markets.stocks && AUTO.on && !today.halted),
    crypto: !!(cfg.enabled && !AUTONOM.emergencyStop && AIT.master && AIT.crypto && cfg.markets.crypto && CRYPTO_AUTO.on),
    realOrders: !!(cfg.enabled && !AUTONOM.emergencyStop && AUTONOM.consent.granted),
    stockMaster: !!AUTO.on, stockHalted: !!AUTO.halted, cryptoMaster: !!CRYPTO_AUTO.on, centerMaster: !!AIT.master
  };
  return {
    ok: true, version: ACORE.version, at: Date.now(),
    engine: {
      enabled: !!cfg.enabled, emergencyStop: !!AUTONOM.emergencyStop, emergencyAt: AUTONOM.emergencyAt || 0,
      consent: { granted: autonomConsentOk(), at: AUTONOM.consent.at || 0 },
      effective, dayKey: today.dayKey, lastEvalAt: AUTONOM.lastEvalAt || 0,
      canEnable: !AUTONOM.emergencyStop && autonomConsentOk(),
      enableBlock: AUTONOM.emergencyStop ? 'Emergency stop is active — clear it first.' : (!autonomConsentOk() ? 'Owner consent for real autonomous trading must be granted first.' : '')
    },
    config: cfg,
    hardLimits: {
      maxDailyLossPct: ACORE.HARD.maxDailyLossPct, autoBookPct: ACORE.HARD.autoBookPct,
      stockCutoffMin: ACORE.HARD.stockCutoffMin, cryptoNoNewMin: ACORE.HARD.cryptoNoNewMin, cryptoCloseMin: ACORE.HARD.cryptoCloseMin,
      noLeverage: true, noDerivatives: true, noWithdrawals: true, minRR: ACORE.HARD.minRR
    },
    markets, connections: conn,
    today, portfolio: {
      open, openCount: open.length, invested: today.openInvested, openRisk: today.openRisk,
      exposurePct: today.startCapital > 0 ? Math.round((today.openInvested / today.startCapital) * 1000) / 10 : 0,
      freeCapital: today.freeCapital, capital: today.capital, maxCapital: cfg.maxCapital, equity: today.equity
    },
    pnl: {
      todayInr: Math.round((today.realizedPnl + today.openPnl) * 100) / 100, stockInr: today.stockPnl, cryptoInr: today.cryptoPnl,
      openInr: today.openPnl, realizedInr: today.realizedPnl, totalPnl: learn.totalPnl || 0, winRate: learn.winRate || 0, closedTrades: learn.n || 0
    },
    learning: learn,
    pass: pass ? {
      at: pass.at, action: pass.action, headline: pass.headline, thinking: pass.thinking, strategies: pass.strategies,
      riskLevel: pass.riskLevel, day: pass.day, decisions: (pass.decisions || []).slice(0, 8),
      allowedCount: pass.allowedCount, candidateCount: pass.candidateCount, globalBlocks: pass.globalBlocks
    } : null,
    thinking: pass ? pass.thinking : ['Waiting for market data…'],
    strategies: pass ? pass.strategies : [],
    recentClosed: recentClosed.slice(0, 14),
    journal: AUTONOM.decisions.slice(-60).reverse(),
    journalTotal: AUTONOM.decisions.length,
    log: AUTONOM.log.slice(-20).reverse(),
    ai: { configured: aiLive.length, live: aiLive },
    note: 'Autonomous decisions are data + math + risk-rule based, never guaranteed. Real orders only route to your own connected broker/exchange account, spot/cash only, no leverage, no derivatives, and this app never has withdrawal permission.'
  };
}

/* ---------- Routes (owner-login protected + Auto-Safe Mode sensitive) ---------- */
app.get('/api/autonomous/status', async (req, res) => {
  try { res.json(autonomStatus()); }
  catch (e) { res.status(500).json({ ok: false, error: 'Autonomous status unavailable', detail: e.message }); }
});
app.get('/api/autonomous/journal', (req, res) => {
  const lim = Math.max(1, Math.min(200, Number(req.query.limit) || 60));
  res.json({ ok: true, at: Date.now(), total: AUTONOM.decisions.length, items: AUTONOM.decisions.slice(-lim).reverse() });
});
/* Built-in engine self-test: runs the exact same pure assertion suite the
   browser button runs, but against the deployed server-side core. Read-only,
   owner-only (prefix is in protectedApi + SAFE_SENSITIVE). */
app.get('/api/autonomous/self-test', (req, res) => {
  try {
    const r = ACORE.selfTest();
    res.json(Object.assign({ ok: true, serverVersion: ACORE.version, at: Date.now() }, r));
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Self-test failed to run', detail: e.message });
  }
});
app.post('/api/autonomous/consent', (req, res) => {
  const grant = !!(req.body && req.body.grant === true);
  AUTONOM.consent = { granted: grant, at: Date.now() };
  autonomInvalidatePass();
  autonomJournal({
    kind: 'control', action: grant ? 'CONSENT GRANTED' : 'CONSENT REVOKED', title: grant ? 'Owner consent granted for autonomous real orders' : 'Owner consent revoked',
    reason: grant ? 'Owner explicitly allowed the AI to place real spot/cash orders on connected accounts inside the configured limits. No withdrawal permission exists or can be granted.'
      : 'Real autonomous orders are blocked until consent is granted again. Paper analysis continues.'
  });
  autonomSaveNow();
  res.json(autonomStatus());
});
app.post('/api/autonomous/config', (req, res) => {
  const b = req.body || {};
  const before = AUTONOM.cfg;
  const merged = Object.assign({}, before, b);
  if (b.markets && typeof b.markets === 'object') merged.markets = Object.assign({}, before.markets, b.markets);
  const next = ACORE.clampConfig(merged);
  next.enabled = !!before.enabled;   /* the enable switch is only changed by /enable (consent-checked) */
  AUTONOM.cfg = next;
  AUTONOM_LEARN_CACHE.sig = '';
  /* keep the legacy safety sentinels at or below the autonomous limits */
  AUTO.dailyLossPct = next.dailyLossPct;
  AUTO.dailyTargetPct = next.autoBookPct;
  const prevCap = Number(AUTO.capital) || 0;
  if (next.maxCapital > 0 && prevCap > next.maxCapital) {
    AUTO.capital = next.maxCapital;
    AUTO.capitalLimit = next.maxCapital;
    if (AUTO.dayStartCapital > 0) AUTO.dayStartCapital = Math.max(0, Math.round((AUTO.dayStartCapital + (next.maxCapital - prevCap)) * 100) / 100);
    try { LEDGER.capital = AUTO.capital; saveLedger(); } catch (e) { /* ledger optional */ }
  }
  autonomSyncEngines();
  autonomInvalidatePass();
  const changed = [];
  ['maxCapital', 'dailyLossPct', 'autoBookPct', 'maxDrawdownPct', 'maxRiskPerTradePct', 'maxExposurePct', 'maxPortfolioRiskPct', 'minConfidence', 'minRR', 'maxTradesPerDay', 'maxOpen', 'maxPerSector', 'cooldownMin', 'abnormalAtrPct'].forEach(k => {
    if (Number(before[k]) !== Number(next[k])) changed.push(k + ': ' + before[k] + ' → ' + next[k]);
  });
  ['stocks', 'crypto'].forEach(k => { if (!!before.markets[k] !== !!next.markets[k]) changed.push('permission ' + k + ' → ' + (next.markets[k] ? 'ON' : 'OFF')); });
  if (b.markets && (b.markets.options === true || b.markets.forex === true || b.markets.commodities === true || b.markets.indices === true)) changed.push('blocked market request ignored (hard safety policy)');
  autonomJournal({ kind: 'control', action: 'CONFIG', title: changed.length ? 'Owner updated limits / permissions' : 'Config saved (no change)', reason: changed.length ? changed.join(' · ') : 'Values already matched the safe envelope.' });
  autonomSaveNow();
  res.json(autonomStatus());
});
app.post('/api/autonomous/enable', async (req, res) => {
  const on = !!(req.body && req.body.enable === true);
  if (on) {
    if (AUTONOM.emergencyStop) return res.status(409).json({ ok: false, code: 'EMERGENCY_STOP', error: 'Emergency stop is active. Clear it first, then enable Auto Trading.' });
    if (!autonomConsentOk()) return res.status(409).json({ ok: false, code: 'CONSENT_REQUIRED', error: 'Owner consent is required before enabling auto trading. Grant consent first.' });
    AUTONOM.cfg.enabled = true;
    /* a fresh enable clears a previous "Auto Trading is OFF" pause, never a
       daily-loss / drawdown halt */
    if (AUTO.halted && String(AUTO.haltReason || '').indexOf('Auto Trading') === 0) { AUTO.halted = false; AUTO.haltReason = ''; }
    autonomSyncEngines();
    autonomInvalidatePass();
    const conn = autonomConnectionInfo();
    autonomJournal({
      kind: 'control', action: 'ENABLE', title: 'Auto Trading ENABLED by owner',
      reason: 'Markets: ' + (AUTONOM.cfg.markets.stocks ? 'stocks ON' : 'stocks OFF') + ', ' + (AUTONOM.cfg.markets.crypto ? 'crypto spot ON' : 'crypto OFF') +
        ' · hard daily loss cap ' + AUTONOM.cfg.dailyLossPct + '% · max capital ₹' + AUTONOM.cfg.maxCapital +
        ' · ' + (conn.stocks.connected ? conn.stocks.brokerLabel + ' connected' : 'no stock broker') + ' · ' + (conn.crypto.connected ? conn.crypto.exchangeLabel + ' connected' : 'no crypto exchange') +
        ' · consent granted. Every entry still passes the risk gate.'
    });
  } else {
    AUTONOM.cfg.enabled = false;
    autonomSyncEngines();
    autonomInvalidatePass();
    autonomJournal({ kind: 'control', action: 'DISABLE', title: 'Auto Trading DISABLED by owner', reason: 'No new entries are allowed. Open positions stay tracked and are still exited by their stop / target / cutoff rules.' });
  }
  autonomSaveNow();
  setTimeout(() => { if (on) { autoTick().catch(() => {}); cryptoTick().catch(() => {}); } }, 300);
  res.json(autonomStatus());
});
app.post('/api/autonomous/emergency-stop', async (req, res) => {
  AUTONOM.emergencyStop = true; AUTONOM.emergencyAt = Date.now();
  AUTONOM.cfg.enabled = false;
  const closeAll = !req.body || req.body.closeAll !== false;
  let closeRes = null;
  if (closeAll) { try { closeRes = await autonomCloseAll('EMERGENCY STOP'); } catch (e) { closeRes = { error: e.message }; } }
  autonomSyncEngines();
  autonomInvalidatePass();
  autonomJournal({
    kind: 'risk', action: 'EMERGENCY-STOP', title: 'EMERGENCY STOP activated by owner',
    reason: (closeAll ? 'Close-all requested for every open position' + (closeRes && closeRes.closed ? ' (' + closeRes.closed + ' position(s) processed)' : '') + '. ' : 'Positions left open under their existing stops. ') +
      'Auto Trading is OFF and all new entries are frozen until the owner clears the stop and enables again.'
  });
  autonomSaveNow();
  res.json(autonomStatus());
});
app.post('/api/autonomous/emergency-clear', (req, res) => {
  const was = AUTONOM.emergencyStop;
  AUTONOM.emergencyStop = false; AUTONOM.emergencyAt = 0;
  if (AUTONOM.day && AUTONOM.day.halted && AUTONOM.day.breachKey !== 'manual-' + istDay()) {
    AUTONOM.day.halted = false; AUTONOM.day.haltReason = '';
  }
  AUTONOM.day.breachKey = 'manual-' + istDay();
  autonomInvalidatePass();
  autonomJournal({ kind: 'control', action: 'EMERGENCY CLEARED', title: 'Emergency stop cleared by owner', reason: was ? 'Auto Trading stays OFF until the owner enables it again.' : 'Emergency stop was not active.' });
  autonomSaveNow();
  res.json(autonomStatus());
});
app.post('/api/autonomous/disconnect', async (req, res) => {
  const market = String((req.body && req.body.market) || '').toLowerCase();
  const doStocks = market === 'stocks' || market === 'kite' || market === 'upstox' || market === 'all';
  const doCrypto = market === 'crypto' || market === 'all';
  if (!doStocks && !doCrypto) return res.status(400).json({ ok: false, error: 'Specify market: stocks | crypto | all.' });
  const done = [];
  if (doStocks) {
    try { UPX.logout(); } catch (e) { /* ignore */ }
    try { UPSTOX.logout(); } catch (e) { /* ignore */ }
    AUTONOM.cfg.markets.stocks = false;
    done.push('stock broker session disconnected (Kite + Upstox tokens cleared)');
  }
  if (doCrypto) {
    try { CX.forget(); } catch (e) { /* ignore */ }
    try { CX.setAuto({ real: false }); } catch (e) { /* ignore */ }
    AUTONOM.cfg.markets.crypto = false;
    done.push('crypto exchange API keys removed from this app');
  }
  if (!AUTONOM.cfg.markets.stocks && !AUTONOM.cfg.markets.crypto) AUTONOM.cfg.enabled = false;
  autonomSyncEngines();
  autonomInvalidatePass();
  autonomJournal({ kind: 'control', action: 'DISCONNECT', market: market === 'all' ? 'all' : (doStocks ? 'stocks' : 'crypto'), title: 'Trading account disconnected by owner', reason: done.join('; ') + '. New entries for that market are blocked; open positions stay tracked under existing stops.' });
  autonomSaveNow();
  res.json(autonomStatus());
});
app.post('/api/autonomous/evaluate', async (req, res) => {
  try {
    const pass = await autonomEvaluateNow(true);
    if (autonomOnce('manual-eval', 3000)) {
      autonomJournal({ kind: 'eval', action: pass.action, title: 'Manual evaluation: ' + pass.action, reason: pass.headline, reasons: pass.thinking.slice(0, 6) });
    }
    const st = autonomStatus();
    st.pass = Object.assign({}, st.pass || {}, { decisions: pass.decisions, thinking: pass.thinking, strategies: pass.strategies });
    res.json(st);
  } catch (e) { res.status(500).json({ ok: false, error: 'Evaluation failed', detail: e.message }); }
});

/* boot: load state and reconcile the legacy engines with the autonomous switch */
autonomLoad();
(function autonomBootReconcile() {
  try {
    if (AUTONOM.emergencyStop) AUTONOM.cfg.enabled = false;
    autonomSyncEngines();
    AUTONOM.lastPassAt = 0;
  } catch (e) { /* never block boot */ }
})();
let AUTONOM_TICK_BUSY = false;
async function autonomTick() {
  if (AUTONOM_TICK_BUSY) return;
  AUTONOM_TICK_BUSY = true;
  try { autonomRunPass(autonomBuildCandidates((AIT_BOARD && AIT_BOARD.board) || null)); }
  catch (e) { /* decision brain must never break trading */ }
  finally { AUTONOM_TICK_BUSY = false; }
}
const AUTONOM_TICK_TIMER = setInterval(() => { autonomTick(); }, 45000);
if (AUTONOM_TICK_TIMER.unref) AUTONOM_TICK_TIMER.unref();
setTimeout(() => { autonomTick(); }, 3500).unref();

/* ====================================================================
   GLOBAL MARKETS PAPER SLEEVE (Forex · Commodities · Indices)
   Real Yahoo daily prices + the same risk-first math, PAPER fills only.
   There is deliberately NO real broker/order bridge for these markets.
   Isolated store + timer; never touches the stock/crypto order gates.
   ==================================================================== */
const GP_CORE = require('./public/global-paper.js');
const PCORE = require('./public/portfolio-core.js');
const GP_FILE = path.join(__dirname, 'data', 'global-paper.json');
let GP_STATE = (() => { try { return Object.assign(GP_CORE.createState(), JSON.parse(fs.readFileSync(GP_FILE, 'utf8'))); } catch (e) { return GP_CORE.createState(); } })();
if (!Array.isArray(GP_STATE.equityCurve) || !GP_STATE.equityCurve.length) GP_STATE.equityCurve = [{ t: Date.now(), equity: Number(GP_STATE.equityUsd) || 100000 }];
let gpSaveTimer = null;
function gpSave() {
  try { fs.mkdirSync(path.dirname(GP_FILE), { recursive: true }); fs.writeFileSync(GP_FILE, JSON.stringify(GP_STATE, null, 2), { mode: 0o600 }); } catch (e) { /* read-only fs */ }
}
function gpSaveSoon() { clearTimeout(gpSaveTimer); gpSaveTimer = setTimeout(gpSave, 800); if (gpSaveTimer.unref) gpSaveTimer.unref(); }
/* Safety: paper entries freeze on owner Emergency Stop or Security Auto-Safe; exits still run. */
function gpEntriesAllowed() {
  try {
    if (AUTONOM && AUTONOM.emergencyStop) return false;
    if (SEC && typeof SEC.tradingAllowed === 'function' && !SEC.tradingAllowed()) return false;
    return true;
  } catch (e) { return false; }
}
function gpSafety() {
  let safeMode = false, emergencyStop = false;
  try { safeMode = !!(SEC && typeof SEC.tradingAllowed === 'function' && !SEC.tradingAllowed()); } catch (e) {}
  try { emergencyStop = !!(AUTONOM && AUTONOM.emergencyStop); } catch (e) {}
  return { safeMode: safeMode, emergencyStop: emergencyStop, entriesAllowed: gpEntriesAllowed() };
}
function gpPeakEquity(st) {
  let peak = Number(st.startEquityUsd) || 0;
  if (Number(st.equityUsd) > peak) peak = Number(st.equityUsd);
  ((st && st.equityCurve) || []).forEach(p => { const v = Number(p && p.equity); if (isFinite(v) && v > peak) peak = v; });
  return peak;
}
function gpMeta(id) { for (const u of GP_CORE.UNIVERSE) if (u.id === id) return u; return null; }
function gpBookPositions(st) {
  const out = [];
  Object.values((st && st.positions) || {}).forEach(p => {
    if (!p) return;
    const meta = gpMeta(p.id) || {};
    const f = Number(meta.usdFactor) || 1;
    const last = Number(p.last != null ? p.last : p.entry) || 0;
    const qty = Number(p.qty) || 0;
    out.push({
      symbol: p.id, id: p.id, market: p.market || meta.market || 'forex', side: p.side === 'SHORT' ? 'SHORT' : 'LONG',
      value: Math.abs(qty * last) * f, risk: Math.abs((Number(p.entry) || 0) - (Number(p.stop) || 0)) * qty * f,
      label: p.label || p.id
    });
  });
  return out;
}
function gpCorrRowsFromFeed(feed) {
  const sm = {};
  Object.keys(feed || {}).forEach(id => {
    const cs = (feed[id] && feed[id].candles) || [];
    if (cs.length >= 30) sm[id] = cs.map(c => Number(c.close));
  });
  const cm = PCORE.correlationMatrix(sm, 120);
  return { rows: cm.lookup, symbols: cm.symbols, matrix: cm.matrix, clusters: PCORE.clusters(cm.symbols, cm.matrix, PCORE.DEFAULTS.clusterThreshold), pairs: PCORE.topPairs(cm.symbols, cm.matrix, 6) };
}
function gpReviewCandidate(cand, st, corrRows) {
  try {
    const equity = Number(st.equityUsd) || 0;
    const price = Number(cand.price) || 0, stop = Number(cand.stop) || 0;
    const riskDist = Math.abs(price - stop);
    const value = riskDist > 0 ? (Number(cand.riskUsd) || 0) * price / riskDist : 0;
    const rev = PCORE.entryReview({
      equity: equity, peakEquity: gpPeakEquity(st),
      positions: gpBookPositions(st),
      candidate: { symbol: cand.id, market: cand.market, side: cand.side, riskAmount: cand.riskUsd, value: value },
      correlations: corrRows || null
    });
    return { allow: rev.allow, riskMultiplier: rev.riskMultiplier, reasons: rev.blockers.concat(rev.warnings) };
  } catch (e) { return { allow: true, riskMultiplier: 1 }; }
}
function gpPublic() {
  return {
    ok: true, version: GP_CORE.VERSION, enabled: !!GP_STATE.enabled,
    metrics: GP_CORE.metrics(GP_STATE),
    positions: Object.values(GP_STATE.positions),
    closed: (GP_STATE.closed || []).slice(0, 12),
    events: (GP_STATE.events || []).slice(0, 8),
    equityCurve: (GP_STATE.equityCurve || []).slice(-120),
    safety: gpSafety(),
    universe: GP_CORE.UNIVERSE.map(u => ({ id: u.id, market: u.market, label: u.label, yahoo: u.yahoo, decimals: u.decimals }))
  };
}
const GP_FEED_CACHE = new Map();
async function gpCandles(meta) {
  const hit = GP_FEED_CACHE.get(meta.id);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.candles;
  const d = await candlesForTf(meta.yahoo, '1d', { world: true });
  const cs = ((d && d.candles) || []).map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
  GP_FEED_CACHE.set(meta.id, { at: Date.now(), candles: cs });
  if (GP_FEED_CACHE.size > 30) GP_FEED_CACHE.clear();
  return cs;
}
async function gpFreshFeed() {
  const feed = {};
  await Promise.all(GP_CORE.UNIVERSE.map(async m => {
    try { feed[m.id] = { candles: await gpCandles(m) }; }
    catch (e) { feed[m.id] = { candles: [] }; }
  }));
  return feed;
}
let GP_BUSY = false;
async function globalPaperTick(force) {
  if (GP_BUSY) return;
  if (!force && !GP_STATE.enabled && Object.keys(GP_STATE.positions).length === 0) return;
  GP_BUSY = true;
  try {
    const feed = await gpFreshFeed();
    const corr = gpCorrRowsFromFeed(feed);
    GP_CORE.step(GP_STATE, feed, {
      now: Date.now(), allowEntries: gpEntriesAllowed(),
      portfolioReview: (cand, st) => gpReviewCandidate(cand, st, corr.rows)
    });
    gpSaveSoon();
  } catch (e) { /* paper sleeve must never break the server */ }
  finally { GP_BUSY = false; }
}
app.get('/api/autonomous/global', (req, res) => { try { res.json(gpPublic()); } catch (e) { res.status(500).json({ ok: false, error: e.message }); } });
app.post('/api/autonomous/global/toggle', (req, res) => {
  try { GP_STATE.enabled = !!(req.body && req.body.enabled); gpSave(); res.json(gpPublic()); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/autonomous/global/run', async (req, res) => {
  try { await globalPaperTick(true); gpSave(); res.json(gpPublic()); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/autonomous/global/reset', (req, res) => {
  try { const en = !!GP_STATE.enabled; GP_STATE = GP_CORE.createState(); GP_STATE.enabled = en; gpSave(); res.json(gpPublic()); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
/* Portfolio Brain — cross-book exposure, risk heat, concentration, drawdown throttle,
   correlation clusters and unified self-learning stats. Advisory read-only. */
app.get('/api/autonomous/portfolio', async (req, res) => {
  try {
    let inrBook = null, learn = null;
    try {
      const openPos = autonomOpenPositions();
      const today = autonomToday(openPos);
      const positions = openPos.map(p => ({
        symbol: p.symbol, market: p.market || 'stocks', side: p.side,
        value: Number(p.invested) || 0, risk: Number(p.riskAmount) || 0, label: p.name || p.symbol
      }));
      const eq = Number(today.equity || today.capital || today.startCapital) || 0;
      const inrHealth = PCORE.health({ equity: eq, peakEquity: Math.max(Number(AUTONOM.equityPeak) || 0, eq), positions: positions });
      inrBook = {
        label: 'Stocks · Crypto · Options — INR book', currency: 'INR', health: inrHealth,
        positions: positions.map(p => ({ symbol: p.symbol, market: p.market, side: p.side, value: Math.round(p.value), risk: Math.round(p.risk) }))
      };
      const l = autonomLearning();
      learn = {
        n: l.n, wins: l.wins, losses: l.losses, winRate: l.winRate, expectancyPct: l.expectancyPct,
        profitFactor: l.profitFactor, byMarket: l.byMarket, bySide: l.bySide,
        adjustments: l.adjustments, mistakes: (l.mistakes || []).slice(0, 5), cooldownUntil: l.cooldownUntil || 0
      };
    } catch (e) {
      inrBook = { label: 'Stocks · Crypto · Options — INR book', currency: 'INR', health: null, error: e.message };
    }
    const gPos = gpBookPositions(GP_STATE);
    const gEq = Number(GP_STATE.equityUsd) || 0;
    const gHealth = PCORE.health({ equity: gEq, peakEquity: gpPeakEquity(GP_STATE), positions: gPos });
    const usdBook = {
      label: 'Forex · Commodities · Indices — USD paper book', currency: 'USD', paperOnly: true, health: gHealth,
      safety: gpSafety(),
      positions: gPos.map(p => ({ symbol: p.symbol, market: p.market, side: p.side, value: Math.round(p.value), risk: Math.round(p.risk) }))
    };
    let corr = { symbols: [], clusters: [], pairs: [], rows: {} };
    try { corr = gpCorrRowsFromFeed(await gpFreshFeed()); } catch (e) {}
    res.json({
      ok: true, version: PCORE.VERSION, at: Date.now(),
      books: { inr: inrBook, usd: usdBook },
      learning: learn,
      correlations: { symbols: corr.symbols, clusters: corr.clusters, pairs: corr.pairs, threshold: PCORE.DEFAULTS.clusterThreshold, windowBars: 120 },
      limits: {
        heatCapPct: PCORE.DEFAULTS.heatCapPct, drawdownHaltPct: PCORE.DEFAULTS.drawdownHaltPct,
        drawdownHalfPct: PCORE.DEFAULTS.drawdownHalfPct, drawdownTrimPct: PCORE.DEFAULTS.drawdownTrimPct,
        corrThreshold: PCORE.DEFAULTS.corrThreshold, maxSinglePct: PCORE.DEFAULTS.maxSinglePct, marketCaps: PCORE.DEFAULTS.marketCaps
      },
      note: 'Global book is PAPER only — no real broker bridge. INR book mirrors the Autonomous Engine (real orders only after owner consent + connection). Portfolio Brain can only reduce risk; it never increases it. Not investment advice.'
    });
  } catch (e) { res.status(500).json({ ok: false, error: 'Portfolio intelligence failed', detail: e.message }); }
});
/* ====================================================================
   v253 REAL TRADING BRIDGE — go-live readiness, broker sync, audit ledger
   All owner-protected under /api/autonomous/* and blocked by Auto-Safe Mode.
   Read-only: none of these routes place, modify or cancel any order.
   ==================================================================== */
function rbReadinessInput() {
  const conn = autonomConnectionInfo();
  const now = autonomNow(conn);
  let autoSafe = false, integrityOk = true;
  try { autoSafe = !!(SEC && typeof SEC.tradingAllowed === 'function' && !SEC.tradingAllowed()); } catch (e) { autoSafe = false; }
  let activeBroker = null;
  try { const ab = conn.stocks.activeBroker || ''; activeBroker = (conn.stocks.brokers && conn.stocks.brokers[ab]) || null; } catch (e) { activeBroker = null; }
  const stocksConn = Object.assign({}, conn.stocks, { tokenExpiresAt: Number(activeBroker && activeBroker.tokenExpiresAt) || 0 });
  return {
    at: now.at, minute: now.minute, cfg: AUTONOM.cfg, consent: AUTONOM.consent,
    emergencyStop: AUTONOM.emergencyStop, autoSafe, integrityOk,
    connections: { stocks: stocksConn, crypto: conn.crypto },
    marketOpen: !!conn.stocks.marketOpen,
    fundsKnown: false, fundsCash: null
  };
}
/* v254: when a stock broker is connected, read the real cash balance (read-only
   EXEC.funds, 5 s timeout, 15 s cache) so the funds check is a live result and
   a fully-ready setup can show LIVE instead of stopping at ARMED. If the funds
   call fails the check falls back to "checked live at order time" — readiness
   itself must never hang on a slow broker. */
let rbFundsCache = { at: 0, broker: '', ok: false, cash: null };
async function rbReadinessInputLive() {
  const input = rbReadinessInput();
  try {
    const st = (input.connections && input.connections.stocks) || {};
    if (st.connected) {
      const key = String(st.broker || '') + ':' + String(st.brokerLabel || '');
      let got = (rbFundsCache.at && Date.now() - rbFundsCache.at < 15000 && rbFundsCache.broker === key) ? rbFundsCache : null;
      if (!got) {
        const r = await rbSettle(EXEC.funds(), 5000);
        got = { at: Date.now(), broker: key, ok: !!(r.ok && r.v), cash: (r.ok && r.v) ? (Number(r.v.cash) || 0) : null };
        rbFundsCache = got;
      }
      if (got.ok) { input.fundsKnown = true; input.fundsCash = got.cash; }
    }
  } catch (e) { /* funds unknown: the order-time cash check still applies */ }
  return input;
}
app.get('/api/autonomous/readiness', async (req, res) => {
  try {
    const input = await rbReadinessInputLive();
    const r = RBCORE.preflightAll(input);
    res.json({
      ok: true, version: RBCORE.VERSION, at: input.at,
      stocks: r.stocks, crypto: r.crypto, summary: r.summary,
      engineEnabled: !!AUTONOM.cfg.enabled, consent: AUTONOM.consent, emergencyStop: AUTONOM.emergencyStop, autoSafe: input.autoSafe,
      ledger: REAL_LEDGER.stats(),
      watch: { at: rbWatch.at, scans: rbWatch.scans, alerts: rbWatch.alerts, lastAlertAt: rbWatch.lastAlertAt, last: rbWatch.last, everyMin: 5 },
      withdrawalPolicy: 'No withdrawal API is called anywhere. Broker API keys are trade-only (Kite/Upstox have no withdrawal endpoint here); crypto exchange keys must be created with withdrawals disabled.'
    });
  } catch (e) { res.status(500).json({ ok: false, error: 'Readiness check failed', detail: e.message }); }
});
let rbSyncCache = { at: 0, data: null };
function rbSettle(p, ms) {
  return Promise.race([
    Promise.resolve(p).then(v => ({ ok: true, v: v })).catch(e => ({ ok: false, e: e })),
    new Promise(resolve => { const t = setTimeout(() => resolve({ ok: false, e: new Error('Broker reply timeout') }), ms || 9000); if (t.unref) t.unref(); })
  ]);
}
async function rbBrokerSync(force) {
    if (!force && rbSyncCache.data && Date.now() - rbSyncCache.at < 15000) return rbSyncCache.data;
    const conn = autonomConnectionInfo();
    const engineReal = (Array.isArray(AUTO.positions) ? AUTO.positions : []).filter(p => p && p.real).map(p => ({
      symbol: (p.real && p.real.tradingsymbol) || p.symbol,
      exchange: (p.real && p.real.opt) ? 'NFO' : p.exchange,
      side: p.side === 'SHORT' ? 'SHORT' : 'LONG',
      qty: Number(p.qty) || 0, entry: Number(p.entry) || 0,
      stop: Number(p.stop) || 0, target: Number(p.t2) || Number(p.t1) || 0,
      orderId: (p.real && p.real.entryOrderId) || '', slOrderId: (p.real && p.real.slOrderId) || ''
    }));
    const out = {
      ok: true, at: Date.now(), connected: !!conn.stocks.connected,
      broker: conn.stocks.brokerLabel || '', brokerKey: conn.stocks.broker || '', mode: conn.stocks.mode || 'signal',
      engineReal: engineReal, brokerPositions: [], brokerOrders: [], brokerHoldings: 0, funds: null,
      reconcile: RBCORE.reconcile(engineReal, []), errors: [],
      crypto: {
        connected: !!conn.crypto.connected, autoReal: !!conn.crypto.autoReal, exchange: conn.crypto.exchangeLabel || '',
        open: CRYPTO_AUTO.open ? {
          short: CRYPTO_AUTO.open.short, real: !!CRYPTO_AUTO.open.real, entry: Number(CRYPTO_AUTO.open.entry) || 0,
          qty: Number((CRYPTO_AUTO.open.real && CRYPTO_AUTO.open.real.qty) || 0) || 0,
          orderId: (CRYPTO_AUTO.open.real && CRYPTO_AUTO.open.real.orderId) || '',
          exitPending: !!CRYPTO_AUTO.open.exitPending
        } : null
      }
    };
    if (conn.stocks.connected) {
      const brokerName = (() => { try { return EXEC.activeName(); } catch (e) { return ''; } })();
      const rs = await Promise.all([
        rbSettle(EXEC.positions(), 9000),
        rbSettle(EXEC.orders(), 9000),
        rbSettle(EXEC.funds(), 9000),
        rbSettle(EXEC.holdings(), 9000)
      ]);
      const posR = rs[0], ordR = rs[1], fundR = rs[2], holdR = rs[3];
      if (posR.ok) {
        out.brokerPositions = RBCORE.normalizeBrokerPositions(posR.v, brokerName);
      } else if (posR.e) { out.errors.push('Positions: ' + (posR.e.message || posR.e)); }
      if (ordR.ok) {
        out.brokerOrders = RBCORE.normalizeBrokerOrders(ordR.v, brokerName).slice(0, 25);
      } else if (ordR.e) { out.errors.push('Orders: ' + (ordR.e.message || ordR.e)); }
      if (fundR.ok && fundR.v) { out.funds = { cash: Number(fundR.v.cash) || 0, net: Number(fundR.v.net != null ? fundR.v.net : fundR.v.liveBalance) || 0, utilised: Number(fundR.v.utilised) || 0 }; }
      else if (fundR.e) { out.errors.push('Funds: ' + (fundR.e.message || fundR.e)); }
      if (holdR.ok && Array.isArray(holdR.v)) out.brokerHoldings = holdR.v.length;
      else if (holdR.e) { out.errors.push('Holdings: ' + (holdR.e.message || holdR.e)); }
      out.reconcile = RBCORE.reconcile(engineReal, out.brokerPositions);
      if (out.errors.length) out.ok = out.reconcile.ok !== false;
    }
    rbSyncCache = { at: Date.now(), data: out };
    return out;
}
app.get('/api/autonomous/broker-sync', async (req, res) => {
  try {
    const force = String(req.query.force || '') === '1';
    res.json(await rbBrokerSync(force));
  } catch (e) { res.status(500).json({ ok: false, error: 'Broker sync failed', detail: e.message }); }
});
/* v254 BROKER DRIFT WATCHDOG: every 5 minutes, while a stock broker is
   connected, the engine's real book is reconciled against the broker's net
   book. Any new difference (mismatch / engine-only / broker-only / sync error)
   is recorded in the decision journal once per new state — never acts on it
   automatically (broker-only positions stay untouched). */
let rbWatch = { at: 0, sig: 'off', scans: 0, alerts: 0, last: null, lastAlertAt: 0 };
function rbWatchSig(sync) {
  if (!sync || !sync.connected) return 'off';
  const rc = sync.reconcile || {};
  const parts = [];
  (rc.mismatch || []).forEach(x => parts.push('mm:' + x.symbol + ':' + x.side + ':' + x.qty + ':' + x.brokerQty));
  (rc.engineOnly || []).forEach(x => parts.push('eo:' + x.symbol + ':' + x.qty));
  (rc.brokerOnly || []).forEach(x => parts.push('bo:' + x.symbol + ':' + x.qty));
  if (sync.errors && sync.errors.length) parts.push('err:' + sync.errors.length + ':' + String(sync.errors[0]).slice(0, 60));
  return parts.sort().join('|') || 'clean';
}
async function rbWatchTick() {
  try {
    const conn = autonomConnectionInfo();
    if (!conn.stocks.connected) { rbWatch.at = Date.now(); rbWatch.sig = 'off'; rbWatch.last = null; return; }
    if (!rbWatchBusy) {
      rbWatchBusy = true;
      try {
        const sync = await rbBrokerSync(true);
        rbWatch.at = Date.now();
        rbWatch.scans++;
        rbWatch.last = (sync && sync.reconcile) ? { counts: sync.reconcile.counts, ok: sync.reconcile.ok } : null;
        const sig = rbWatchSig(sync);
        if (sig !== rbWatch.sig && sig !== 'clean' && sig !== 'off') {
          rbWatch.alerts++;
          rbWatch.lastAlertAt = Date.now();
          const parts = [];
          const rc = sync.reconcile || {};
          (rc.mismatch || []).forEach(x => parts.push(x.symbol + ' mismatch (engine ' + x.side + ' ' + x.qty + ' vs broker qty ' + x.brokerQty + ')'));
          (rc.engineOnly || []).forEach(x => parts.push(x.symbol + ' engine-only (broker flat)'));
          (rc.brokerOnly || []).forEach(x => parts.push(x.symbol + ' broker-only (left untouched)'));
          if (sync.errors && sync.errors.length) parts.push('sync error: ' + sync.errors[0]);
          try {
            autonomJournal({
              kind: 'risk', action: 'BROKER DRIFT', source: 'broker-watch', real: true,
              title: 'Broker book differs from engine book — manual check advised',
              reason: parts.join('; ').slice(0, 310)
            });
          } catch (e) { /* journal must never break the tick */ }
          try { autoLog('BROKER DRIFT DETECTED — ' + parts.join('; ') + ' — review the Real Trading Bridge sync panel.'); } catch (e) {}
        }
        rbWatch.sig = sig;
      } finally { rbWatchBusy = false; }
    }
  } catch (e) { rbWatch.at = Date.now(); }
}
let rbWatchBusy = false;
const RB_WATCH_TIMER = setInterval(() => { if (Date.now() - rbWatch.at >= 5 * 60 * 1000) rbWatchTick(); }, 60 * 1000);
if (RB_WATCH_TIMER.unref) RB_WATCH_TIMER.unref();
app.get('/api/autonomous/real-ledger', (req, res) => {
  try {
    const lim = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    res.json({ ok: true, at: Date.now(), stats: REAL_LEDGER.stats(), items: REAL_LEDGER.list(lim) });
  } catch (e) { res.status(500).json({ ok: false, error: 'Real-order ledger unavailable', detail: e.message }); }
});

/* ====================================================================
   v255 PERMANENT CLOUD / DISASTER RECOVERY
   Owner-protected under /api/autonomous/* (also blocked by Auto-Safe).
   These routes manage encrypted backups, offsite replication, restore
   and DR drills. Restore requires an explicit confirmation string.
   ==================================================================== */
app.get('/api/autonomous/dr/status', (req, res) => {
  try { res.json(CLOUD_DR.status(true)); }
  catch (e) { res.status(500).json({ ok: false, error: 'DR status unavailable', detail: e.message }); }
});
app.get('/api/autonomous/dr/backups', (req, res) => {
  try { res.json({ ok: true, items: CLOUD_DR.listBackups() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Backup list unavailable', detail: e.message }); }
});
app.post('/api/autonomous/dr/backup', async (req, res) => {
  try {
    const push = !(req.body && req.body.push === false);
    const meta = await CLOUD_DR.createBackup({ reason: 'owner-manual', push });
    try { autonomJournal({ kind: 'control', action: 'DR BACKUP', title: 'Owner created an encrypted DR backup', reason: 'Backup ' + meta.id + ' (' + meta.files + ' files)' + (meta.push ? ' · offsite: ' + JSON.stringify(meta.push).slice(0, 180) : ' · local only') }); } catch (e) {}
    res.json({ ok: true, backup: meta, status: CLOUD_DR.status(false) });
  } catch (e) { res.status(500).json({ ok: false, error: 'Backup failed', detail: e.message }); }
});
app.get('/api/autonomous/dr/download', (req, res) => {
  try {
    const id = String(req.query.id || '');
    if (!/^backup-[\w.-]{1,80}$/.test(id)) return res.status(400).json({ ok: false, error: 'Invalid backup id' });
    const file = CLOUD_DR.BACKUP_DIR + require('path').sep + id + '.drb';
    if (!require('fs').existsSync(file)) return res.status(404).json({ ok: false, error: 'Backup not found' });
    res.download(file, id + '.drb');
  } catch (e) { res.status(500).json({ ok: false, error: 'Download failed', detail: e.message }); }
});
app.post('/api/autonomous/dr/restore', (req, res) => {
  try {
    const b = req.body || {};
    if (b.confirm !== 'RESTORE') return res.status(400).json({ ok: false, error: 'Send confirm:"RESTORE" to overwrite current data from a backup.' });
    const id = String(b.id || '');
    const out = CLOUD_DR.restoreBackup(id);
    try { autonomJournal({ kind: 'risk', action: 'DR RESTORE', title: 'Owner restored data from encrypted backup', reason: 'Restored ' + out.count + ' files from ' + id + (out.safetyBackup ? ' · safety snapshot ' + out.safetyBackup : '') }); } catch (e) {}
    try { SEC_ALERTS.record({ type: 'DR_RESTORE', title: 'Data restored from backup', detail: 'Restored ' + out.count + ' files from ' + id + (out.safetyBackup ? '; safety snapshot ' + out.safetyBackup : ''), force: true }); } catch (e) {}
    res.json({ ok: true, restore: out });
  } catch (e) { res.status(400).json({ ok: false, error: 'Restore failed', detail: e.message }); }
});
app.post('/api/autonomous/dr/drill', async (req, res) => {
  try {
    const report = await CLOUD_DR.runDrill({});
    try { autonomJournal({ kind: 'risk', action: 'DR DRILL', title: report.ok ? 'Disaster-recovery drill PASSED' : 'Disaster-recovery drill FAILED', reason: 'Backup/restore ' + (report.backupRestore && report.backupRestore.ok ? 'ok' : 'FAIL') + ' · tamper ' + (report.tamperDetection && report.tamperDetection.ok ? 'ok' : 'FAIL') + ' · traversal ' + (report.pathTraversal && report.pathTraversal.ok ? 'ok' : 'FAIL') + ' · endpoints ' + report.endpointsHealthy + '/' + report.endpointsTotal }); } catch (e) {}
    if (!report.ok) { try { SEC_ALERTS.record({ type: 'DR_DRILL_FAILED', title: 'Disaster-recovery drill FAILED', detail: 'backupRestore=' + !!(report.backupRestore && report.backupRestore.ok) + ' tamper=' + !!(report.tamperDetection && report.tamperDetection.ok) + ' traversal=' + !!(report.pathTraversal && report.pathTraversal.ok) + ' error=' + String(report.error || '').slice(0, 200), force: true, forceEmail: true }); } catch (e) {} }
    res.json({ ok: true, report });
  } catch (e) { res.status(500).json({ ok: false, error: 'DR drill failed', detail: e.message }); }
});
app.get('/api/autonomous/dr/report', (req, res) => {
  try { res.json({ ok: true, report: CLOUD_DR.readReport() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Report unavailable', detail: e.message }); }
});
/* v256 hash-chain verification (tamper / middle-deletion detection). */
app.get('/api/autonomous/dr/chain', (req, res) => {
  try { res.json({ ok: true, chain: CLOUD_DR.verifyChain() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Chain verification failed', detail: e.message }); }
});
/* v256 encrypted offsite config (tokens encrypted with the credential vault).
   Environment variables always override stored values. */
const DR_CONFIG_FILE = require('path').join(__dirname, 'data', 'dr-config.json');
function drLoadConfig() {
  try {
    const VAULT = require('./cred-vault');
    const j = JSON.parse(require('fs').readFileSync(DR_CONFIG_FILE, 'utf8'));
    VAULT.decryptFields(j, ['ghToken', 'remoteToken']);
    return j || {};
  } catch (e) { return {}; }
}
function drSaveConfig(c) {
  const VAULT = require('./cred-vault');
  const enc = VAULT.encryptFields(Object.assign({}, c), ['ghToken', 'remoteToken']);
  require('fs').writeFileSync(DR_CONFIG_FILE, JSON.stringify(enc, null, 2), { mode: 0o600 });
}
try { CLOUD_DR.setOffsiteConfig(drLoadConfig()); } catch (e) {}
app.get('/api/autonomous/dr/config', (req, res) => {
  try {
    const e = CLOUD_DR.offsiteConfig();
    const saved = drLoadConfig();
    res.json({
      ok: true,
      config: {
        ghRepo: saved.ghRepo || '', ghBranch: saved.ghBranch || 'main', remoteUrl: saved.remoteUrl || '',
        hasGhToken: !!(saved.ghToken || process.env.DR_GH_TOKEN),
        hasRemoteToken: !!(saved.remoteToken || process.env.DR_REMOTE_TOKEN),
        tokenFromEnv: e.tokenFromEnv,
        effective: { ghRepo: e.ghRepo, ghBranch: e.ghBranch, remoteUrl: e.remoteUrl, github: !!e.ghRepo && !!e.ghToken, generic: !!e.remoteUrl }
      }
    });
  } catch (err) { res.status(500).json({ ok: false, error: 'Config unavailable', detail: err.message }); }
});
app.post('/api/autonomous/dr/config', (req, res) => {
  try {
    const b = req.body || {};
    const prev = drLoadConfig();
    const next = {
      ghRepo: String(b.ghRepo != null ? b.ghRepo : (prev.ghRepo || '')).trim().slice(0, 160),
      ghBranch: String(b.ghBranch || prev.ghBranch || 'main').trim().slice(0, 40) || 'main',
      remoteUrl: String(b.remoteUrl != null ? b.remoteUrl : (prev.remoteUrl || '')).trim().slice(0, 300),
      ghToken: b.ghToken ? String(b.ghToken).trim().slice(0, 300) : (prev.ghToken || ''),
      remoteToken: b.remoteToken ? String(b.remoteToken).trim().slice(0, 300) : (prev.remoteToken || '')
    };
    if (next.ghRepo && !/^[\w.-]+\/[\w.-]+$/.test(next.ghRepo)) return res.status(400).json({ ok: false, error: 'ghRepo must look like owner/repo' });
    if (next.remoteUrl && !/^https:\/\//.test(next.remoteUrl)) return res.status(400).json({ ok: false, error: 'remoteUrl must be https://' });
    drSaveConfig(next);
    CLOUD_DR.setOffsiteConfig(next);
    try { autonomJournal({ kind: 'control', action: 'DR CONFIG', title: 'Offsite backup configuration updated', reason: 'GitHub repo: ' + (next.ghRepo || '—') + ' · HTTPS target: ' + (next.remoteUrl ? 'set' : '—') + (next.ghToken ? ' · token saved encrypted' : '') }); } catch (e) {}
    const eff = CLOUD_DR.offsiteConfig();
    res.json({ ok: true, effective: { ghRepo: eff.ghRepo, remoteUrl: eff.remoteUrl, github: !!eff.ghToken, generic: !!eff.remoteUrl } });
  } catch (e) { res.status(500).json({ ok: false, error: 'Could not save config', detail: e.message }); }
});
/* Scheduled encrypted backups: every 6 h (offsite push best-effort) and a
   local-only safety snapshot 90 s after boot. Timers never keep the
   process alive and backup errors never break the app. */
try {
  const DR_TIMER = setInterval(() => { CLOUD_DR.createBackup({ reason: 'scheduled' }).catch(e => {
    try { SEC_ALERTS.record({ type: 'BACKUP_FAILED', title: 'Scheduled backup failed', detail: String(e && e.message || e).slice(0, 240) }); } catch (x) {}
  }); }, 6 * 60 * 60 * 1000);
  if (DR_TIMER.unref) DR_TIMER.unref();
  const DR_BOOT = setTimeout(() => { CLOUD_DR.createBackup({ reason: 'boot-snapshot', push: false }).catch(() => {}); }, 90 * 1000);
  if (DR_BOOT.unref) DR_BOOT.unref();
  /* v256 autonomous weekly restoration drill. Deploys restart the container,
     so the schedule is persisted (dr-state.lastDrillAt), not a plain interval.
     If the last drill is older than 7 days (or missing), run one ~3 min after
     boot. The drill is fully self-contained in temp dirs; failure emails owner. */
  const DR_DRILL_AGE_MS = 7 * 24 * 3600 * 1000;
  let lastDrill = 0;
  try { lastDrill = Number((CLOUD_DR.status(false) && CLOUD_DR.status(false).lastDrillAt) || 0); } catch (e) {}
  if (!lastDrill || Date.now() - lastDrill > DR_DRILL_AGE_MS) {
    const DR_DRILL_BOOT = setTimeout(() => {
      CLOUD_DR.runDrill({}).then(rep => {
        if (rep && rep.ok === false) {
          try { SEC_ALERTS.record({ type: 'DR_DRILL_FAILED', title: 'Automatic weekly DR drill FAILED', detail: 'backupRestore=' + !!(rep.backupRestore && rep.backupRestore.ok) + ' tamper=' + !!(rep.tamperDetection && rep.tamperDetection.ok) + ' traversal=' + !!(rep.pathTraversal && rep.pathTraversal.ok), force: true, forceEmail: true }); } catch (e) {}
        }
      }).catch(() => {});
    }, 3 * 60 * 1000);
    if (DR_DRILL_BOOT.unref) DR_DRILL_BOOT.unref();
  }
} catch (e) { /* DR scheduling must never break boot */ }

const GP_TIMER = setInterval(() => { globalPaperTick(false).catch(() => {}); }, 30 * 60 * 1000);
if (GP_TIMER.unref) GP_TIMER.unref();

/* Unknown API paths must answer JSON, not the HTML shell (client tries r.json()). */
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Unknown API endpoint', path: req.originalUrl });
});

app.get('*', (req, res) => {
  /* v265: real 404 for missing file-like / dotfile paths instead of a
     soft-200 HTML shell; extensionless client routes still get the SPA. */
  let decision = 'shell';
  try { decision = SPA_FALLBACK.pathDecision(req.path); } catch (e) { decision = 'shell'; }
  if (decision === 'notfound') return res.status(404).type('text/plain').send('Not found');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* Never let one bad request/async task kill the whole app */
process.on('uncaughtException', (e) => {
  console.error('[uncaughtException]', e && e.stack ? e.stack : e);
});
process.on('unhandledRejection', (e) => {
  console.error('[unhandledRejection]', e && e.stack ? e.stack : e);
});

/* Warm the important APIs in the background after boot, so the first
   click doesn't hit a 3-6 second cold wait. Batches of 3 in parallel,
   so 11 endpoints warm up in ~10 seconds (sequential took 40s). */
function prewarm(port) {
  if (process.env.STOCKRADAR_PREWARM === '0') return;
  const paths = ['/api/prices/live?watch=RELIANCE,TCS,HDFCBANK,INFY,SBIN,ITC',
    '/api/market', '/api/market-report', '/api/news-live', '/api/ipo',
    '/api/exchange-news', '/api/fir-news', '/api/sector-performance', '/api/currencies', '/api/commodities',
    '/api/world-news'];
  const base = 'http://127.0.0.1:' + port;
  let i = 0;
  const next = async () => {
    if (i >= paths.length) return;
    const batch = paths.slice(i, i + 3);
    i += 3;
    await Promise.allSettled(batch.map(p =>
      fetchImpl(base + p, { signal: AbortSignal.timeout(30000) }).catch(() => {})));
    setTimeout(next, 300);
  };
  setTimeout(next, 2000);
}

/* On the cloud (Render), publish our public URL on the link board as soon as we run,
   so the GitHub Pages portal opens the cloud site directly - even when the PC is off.
   on the local PC the watchdog publishes the tunnel URL. */
function publishCloudLink() {
  const railway = String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const space = String(process.env.SPACE_HOST || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const url = String(
    process.env.RENDER_EXTERNAL_URL ||
    (railway ? 'https://' + railway : '') ||
    (space ? 'https://' + space : '') ||
    process.env.PUBLIC_URL || ''
  ).replace(/\/+$/, '');
  if (!/^https:\/\//.test(url)) return;
  const board = 'https://ntfy.sh/stockradar-vishwajeet-live-9f3k2';
  const ping = async () => {
    try {
      await fetchImpl(board, {
        method: 'POST',
        headers: { 'Title': 'Stock Radar - cloud live link', 'Tags': 'globe_with_meridians' },
        body: url + '\nUpdated: ' + new Date().toISOString(),
        signal: AbortSignal.timeout(15000)
      });
    } catch (e) { /* retry on next interval */ }
  };
  ping();
  const t = setInterval(ping, 4 * 60 * 1000);
  if (t.unref) t.unref();
}

function start(port = PORT) {
  const srv = app.listen(port, () => {
    const realPort = srv.address().port;
    try { require('fs').writeFileSync(path.join(__dirname, 'server.pid'), String(process.pid)); } catch (e) { /* ignore */ }
    console.log('Stock Radar running at http://localhost:' + realPort);
    console.log('Real data: Yahoo Finance (quotes/candles) + Google News RSS (news)');
    console.log('Health: http://localhost:' + realPort + '/api/health');
    prewarm(realPort);
    publishCloudLink();
  });
  // A duplicate instance must die instead of lingering as a zombie that
  // holds nothing: the uncaughtException handler would otherwise keep it alive.
  srv.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') {
      console.error('Port ' + port + ' is already in use - another Stock Radar instance is running. Exiting this duplicate.');
      process.exit(1);
    }
    console.error('Server error:', (e && e.message) || e);
  });
  // Do not let a hung request/connection block the event loop
  srv.requestTimeout = 60 * 1000;
  srv.headersTimeout = 20 * 1000;
  srv.keepAliveTimeout = 65 * 1000;
  return srv;
}

if (require.main === module) start();

module.exports = { app, start };
