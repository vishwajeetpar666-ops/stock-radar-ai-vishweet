'use strict';
/* ====================================================================
   STOCK RADAR — SECURITY LAYER (v1.0)
   Multi-layered defence with AI Auto-Safe Mode.
   Honest scope: this hardens the app and auto-contains suspicious
   activity. It does not claim to be unhackable.
   ==================================================================== */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const CORE = require('./security-core');
const DEF = require('./defense-core');

const CFG = {
  windowMs: 60 * 1000,
  scoreThreshold: 12,
  decayPerSec: 0.02,          // suspicion naturally cools down
  banMs: 10 * 60 * 1000,
  safeModeTtlMs: 10 * 60 * 1000,
  maxAudit: 600,
  authFailWindowMs: 5 * 60 * 1000,
  authFailLimit: 10,
  reqPerMinLimit: 150,        // only counts mutating (non-GET) calls per minute
  integrityEveryMs: 5 * 60 * 1000,
  auditChainFile: process.env.SECURITY_AUDIT_FILE || path.join(__dirname, 'data', 'security-audit.jsonl'),
};

const S = {
  score: 0,
  scoreAt: Date.now(),
  safe: { active: false, since: 0, reason: '', auto: false, level: 0 },
  bans: new Map(),            // ip -> { until, reason }
  fails: new Map(),           // ip -> [timestamps]
  reqs: new Map(),            // ip -> { t, n }
  audit: [],                  // ring buffer, newest last
  integrity: { at: 0, ok: true, changed: [], files: 0, compromised: false },
  blocked: 0,
  lastThreatAt: 0,
  chain: { ok: true, count: 0, brokenAt: -1, tailHash: null, loaded: false },
};

/* -------- tamper-evident persistent audit chain --------
   Security events are appended to data/security-audit.jsonl as a SHA-256
   hash chain. The in-memory ring stays fast; the file survives restarts and
   any edit/delete/reorder of an old line is detectable via verifyAuditChain. */
let chainTail = null;
function loadAuditChain() {
  try {
    if (!fs.existsSync(CFG.auditChainFile)) { S.chain.loaded = true; return; }
    const lines = fs.readFileSync(CFG.auditChainFile, 'utf8').split(/\r?\n/).filter(Boolean);
    const entries = [];
    for (const ln of lines) { try { entries.push(JSON.parse(ln)); } catch (e) { /* skip corrupt line */ } }
    const v = CORE.verifyChain(entries);
    S.chain.ok = v.ok; S.chain.count = entries.length; S.chain.brokenAt = v.brokenAt; S.chain.tailHash = v.tailHash || null;
    chainTail = entries.length ? entries[entries.length - 1].hash : null;
    S.chain.loaded = true;
    if (!v.ok) console.log('[SEC] AUDIT CHAIN TAMPER at line', v.brokenAt, '-', v.reason);
  } catch (e) { S.chain.loaded = true; /* data dir may be read-only */ }
}
function appendAuditChain(e) {
  try {
    fs.mkdirSync(path.dirname(CFG.auditChainFile), { recursive: true });
    const seq = S.chain.count + 1;
    const sealed = CORE.sealEntry(chainTail, {
      seq: seq, ts: e.ts, time: e.time, type: e.type, detail: e.detail, ip: e.ip || ''
    });
    fs.appendFileSync(CFG.auditChainFile, JSON.stringify(sealed) + '\n', { mode: 0o600 });
    try { fs.chmodSync(CFG.auditChainFile, 0o600); } catch (er) { /* windows */ }
    chainTail = sealed.hash;
    S.chain.count = seq; S.chain.tailHash = sealed.hash; S.chain.ok = true; S.chain.brokenAt = -1;
  } catch (er) { /* never break the security path over audit persistence */ }
}
function verifyAuditChain() {
  try {
    if (!fs.existsSync(CFG.auditChainFile)) return { ok: true, count: 0, brokenAt: -1, reason: 'no audit file yet' };
    const entries = fs.readFileSync(CFG.auditChainFile, 'utf8').split(/\r?\n/).filter(Boolean).map(ln => { try { return JSON.parse(ln); } catch (e) { return null; } }).filter(Boolean);
    const v = CORE.verifyChain(entries);
    S.chain.ok = v.ok; S.chain.count = entries.length; S.chain.brokenAt = v.brokenAt; S.chain.tailHash = v.tailHash || null;
    return v;
  } catch (e) { return { ok: false, count: S.chain.count, brokenAt: -1, reason: e.message }; }
}
loadAuditChain();

/* -------- adaptive defense state (persistent attacker memory) -------- */
const DEF_FILE = process.env.DEFENSE_STATE_FILE || path.join(__dirname, 'data', 'defense.json');
let defense = DEF.createState();
let defenseSaveTimer = null;
function loadDefense() {
  try {
    const j = JSON.parse(fs.readFileSync(DEF_FILE, 'utf8'));
    if (j && j.attackers) {
      defense = Object.assign(DEF.createState(), j);
      defense.events = [];              // sliding window starts fresh
      defense.level = 'normal';         // active level/bans are runtime decisions
      defense.lockdown = false;
      Object.keys(defense.attackers).forEach(ip => { const a = defense.attackers[ip]; if (a) a.banUntil = 0; });
    }
  } catch (e) { /* first run */ }
}
function saveDefenseSoon() {
  try {
    if (defenseSaveTimer) return;
    defenseSaveTimer = setTimeout(() => {
      defenseSaveTimer = null;
      try {
        const persist = {
          version: defense.version, totals: defense.totals,
          attackers: defense.attackers, updatedAt: Date.now()
        };
        fs.mkdirSync(path.dirname(DEF_FILE), { recursive: true });
        fs.writeFileSync(DEF_FILE, JSON.stringify(persist, null, 2), { mode: 0o600 });
      } catch (e) { /* read-only fs */ }
    }, 1500);
    if (defenseSaveTimer.unref) defenseSaveTimer.unref();
  } catch (e) { /* timer optional */ }
}
loadDefense();

/* Feed a threat event into the adaptive brain and enforce its decision. */
function defenseObserve(meta, weight) {
  try {
    const ip = meta && meta.ip ? String(meta.ip) : '';
    if (!ip) return null;
    const decision = DEF.observe(defense, {
      ip: ip, sig: (meta && (meta.type || meta.sig)) || 'THREAT',
      weight: weight || 1, blocked: true, now: Date.now()
    });
    if (decision.banMs > 0) banIp(ip, 'Adaptive defense: ' + decision.reasons.join('; ').slice(0, 180), decision.banMs);
    saveDefenseSoon();
    return decision;
  } catch (e) { return null; }
}
function defensePressure() {
  try {
    const level = DEF.setPressure(defense, S.score, Date.now());
    if (level === 'lockdown' && !S.safe.active) {
      activateSafe({ auto: true, type: 'LOCKDOWN', detail: 'Coordinated / high-pressure attack — AUTO DEFENSE LOCKDOWN' });
    }
    saveDefenseSoon();
    return level;
  } catch (e) { return 'normal'; }
}
/* Self-recovery tick: step the defense down only when quiet AND the audit
   chain + file integrity are healthy. An integrity breach waits for owner. */
function defenseRecoveryTick() {
  try {
    if (defense.level === 'normal' && !S.safe.active) return;
    const chain = verifyAuditChain();
    const integ = S.integrity;
    const decision = DEF.recoveryDecision(defense, {
      now: Date.now(), quietMs: DEF.QUIET_MS,
      integrityOk: integ && integ.ok && !integ.compromised,
      chainOk: chain.ok
    });
    if (!decision.recover) return;
    defense.level = decision.to;
    if (decision.to === 'normal') {
      defense.lockdown = false; defense.since = 0;
      if (S.safe.active && S.safe.auto) deactivateSafe({ detail: 'AUTO SELF-RECOVERY: quiet window + integrity/audit healthy' });
      defense.totals.recoveries++;
      log('AUTO_RECOVERY', 'Defense returned to NORMAL after verified quiet period');
    } else {
      log('DEFENSE_STEPDOWN', 'Defense level → ' + decision.to + ' (' + decision.reasons.join('; ') + ')');
    }
    saveDefenseSoon();
  } catch (e) { /* never break the timer */ }
}
function defenseSummary() { return DEF.summarize(defense); }
function defenseForceRecover() {
  defense.level = 'normal'; defense.lockdown = false; defense.since = 0;
  defense.recovery = { state: 'recovered', at: Date.now(), reason: 'owner forced' };
  deactivateSafe({ detail: 'Owner forced defense recovery' });
  saveDefenseSoon();
  return defenseSummary();
}
function defenseUnban(ip) {
  const key = String(ip || '').trim();
  S.bans.delete(key);
  if (defense.attackers[key]) { defense.attackers[key].banUntil = 0; defense.attackers[key].bans = 0; }
  saveDefenseSoon();
  return defenseSummary();
}

/* -------- small helpers -------- */
function istNow() { return new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST'; }
function log(type, detail, ip) {
  const e = { ts: Date.now(), time: istNow(), type: String(type || 'INFO'), detail: String(detail || '').slice(0, 240), ip: ip ? String(ip).slice(0, 64) : '' };
  S.audit.push(e);
  if (S.audit.length > CFG.maxAudit) S.audit.splice(0, S.audit.length - CFG.maxAudit);
  if (type !== 'REQUEST') {
    appendAuditChain(e);
    console.log('[SEC]', e.time, e.type, e.detail, e.ip ? 'ip=' + e.ip : '');
  }
}

function decay() {
  const now = Date.now();
  if (S.score > 0) {
    S.score = Math.max(0, S.score - (now - S.scoreAt) / 1000 * CFG.decayPerSec);
  }
  S.scoreAt = now;
}
function addSuspicion(n, meta) {
  decay();
  S.score = Math.min(60, S.score + Number(n || 0));
  S.lastThreatAt = Date.now();
  if (meta) log(meta.type || 'THREAT', meta.detail || '', meta.ip);
  if (S.score >= CFG.scoreThreshold) activateSafe(meta || {});
  /* Adaptive brain: remember the attacker, escalate bans, detect coordinated
     campaigns and drive watch/defense/lockdown levels. */
  try { defenseObserve(meta || {}, Number(n) || 1); defensePressure(); } catch (e) { /* defense never breaks request path */ }
  return S.score;
}

function activateSafe(meta) {
  // Auto-triggers (from threat scoring) also block the offending IP; a manual
  // owner activation must NOT ban the owner's own IP, otherwise they could
  // not reach the very UI needed to clear safe mode.
  const auto = meta ? meta.auto !== false : true;
  const banIfAuto = () => { if (auto && meta && meta.ip) banIp(meta.ip, 'Safe mode trigger'); };
  if (S.safe.active) {
    S.safe.level = Math.max(S.safe.level, 1);
    banIfAuto();
    return;
  }
  S.safe = { active: true, since: Date.now(), reason: (meta && meta.detail) || (meta && meta.type) || 'Anomaly threshold crossed', auto: auto, level: 1 };
  log('SAFE_MODE_ON', 'AUTO-SAFE MODE activated: ' + S.safe.reason, meta && meta.ip);
  banIfAuto();
}
function deactivateSafe(meta) {
  if (!S.safe.active) {
    /* owner can still reset the adaptive level even if safe flag was off */
    if (meta && meta.ownerReset && defense.level !== 'normal') { defense.level = 'normal'; defense.lockdown = false; defense.since = 0; saveDefenseSoon(); }
    return;
  }
  S.safe = { active: false, since: 0, reason: '', auto: false, level: 0 };
  S.score = 0; S.scoreAt = Date.now();
  try { defense.level = 'normal'; defense.lockdown = false; defense.since = 0; saveDefenseSoon(); } catch (e) { /* noop */ }
  log('SAFE_MODE_OFF', (meta && meta.detail) || 'Safe mode cleared', meta && meta.ip);
}
function checkExpiry() {
  if (S.safe.active && S.safe.auto && Date.now() - S.safe.since > CFG.safeModeTtlMs) {
    deactivateSafe({ detail: 'Auto-expired after ' + Math.round(CFG.safeModeTtlMs / 60000) + ' min without new threats' });
  }
  const now = Date.now();
  for (const [ip, b] of S.bans) { if (b.until <= now) S.bans.delete(ip); }
}

function banIp(ip, reason, durationMs) {
  if (!ip) return;
  const ms = Math.max(1000, Number(durationMs) || CFG.banMs);
  S.bans.set(String(ip), { until: Date.now() + ms, reason: String(reason || 'Suspicious activity') });
}

function clientIp(req) {
  const cf = String((req.headers && req.headers['cf-connecting-ip']) || '').trim();
  if (cf) return cf;
  const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',').map(s => s.trim()).filter(Boolean);
  if (xff.length) return xff[xff.length - 1];
  return String((req && req.ip) || 'unknown');
}

/* -------- 1. Threat signatures (OWASP-style) -------- */
const SIGNATURES = [
  { name: 'SQL_INJECTION', re: /\b(union\s+(all\s+)?select|select\s+[\w*,\s]+\s+from\s+\w|insert\s+into\s+\w|drop\s+table|alter\s+table|information_schema|sleep\s*\(\s*\d|benchmark\s*\(|waitfor\s+delay|'\s*or\s*'?1'?\s*=\s*'?1|"\s*or\s*"?1"?\s*=\s*"?1|;\s*--)/i, weight: 8 },
  { name: 'XSS', re: /(<\s*script\b|javascript\s*:|vbscript\s*:|on(?:error|load|click|mouseover|focus|submit)\s*=|document\.cookie|window\.location\s*=|<\s*iframe\b|<\s*svg[^>]*onload|srcdoc\s*=)/i, weight: 8 },
  { name: 'COMMAND_INJECTION', re: /(;\s*(cat|ls|rm|curl|wget|bash|sh|powershell|cmd|whoami|id)\b|\|\s*(nc|bash|sh|curl)\b|\$\([^)]+\)|`[^`]+`)/i, weight: 8 },
  { name: 'PATH_TRAVERSAL', re: /(\.\.[\/\\]|%2e%2e(?:%2f|%5c|\/|\\)|\/etc\/passwd|\/proc\/self|win\.ini|boot\.ini|system32[\/\\]drivers)/i, weight: 6 },
  { name: 'NOSQL_INJECTION', re: /(\$where\b|\$ne\b|\$gt\b|\$regex\b|\$unionWith\b)/i, weight: 6 },
  { name: 'SSTI', re: /(\{\{\s*[\w.]+\s*\}\}|\$\{\s*[\w.]+\s*\}|<%=?\s*[\w.]+\s*%>)/, weight: 5 },
];

function bodyText(req) {
  try {
    if (!req.body) return '';
    const s = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    return s.length > 8000 ? s.slice(0, 8000) : s;
  } catch (e) { return ''; }
}

/* -------- 2. Request threat scanner + anomaly monitor -------- */
function threatScan(req, res, next) {
  checkExpiry();
  const ip = clientIp(req);

  const banned = S.bans.get(ip);
  if (banned) {
    S.blocked++;
    return res.status(403).json({ error: 'Access temporarily blocked', code: 'SECURITY_BLOCK', until: banned.until });
  }

  // request-rate anomaly per IP — only mutating (non-GET) calls are counted,
  // so a busy read-only dashboard never trips auto-safe mode by polling.
  const isWrite = !(req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS');
  if (isWrite) {
    const now = Date.now();
    let r = S.reqs.get(ip);
    if (!r || now - r.t > 60000) { r = { t: now, n: 0 }; S.reqs.set(ip, r); }
    r.n++;
    if (S.reqs.size > 5000) S.reqs.clear();
    if (r.n === CFG.reqPerMinLimit + 1) {
      addSuspicion(5, { type: 'RATE_ANOMALY', detail: 'Write-rate anomaly from ' + ip + ' (' + r.n + ' writes/min)', ip });
    }
  }

  // payload scan (decode percent-encoding once so %3Cscript%3E style
  // evasion is still caught; fall back to a byte-wise decode on bad input)
  const rawUrl = String(req.originalUrl || req.url || '');
  let decodedUrl = rawUrl;
  try { decodedUrl = decodeURIComponent(rawUrl); }
  catch (e) { decodedUrl = rawUrl.replace(/%([0-9a-f]{2})/gi, function (m, h) { return String.fromCharCode(parseInt(h, 16)); }); }
  // AI research routes accept free-form prose (markdown backticks, code
  // snippets) that would false-positive command-injection rules; scan their
  // URL but not the body. Every other route is scanned in full.
  const freeText = /^\/api\/(ai(\/|$)|ai-work(\/|$))/.test(String(req.path || ''));
  const target = decodedUrl + ' ' + (freeText ? '' : bodyText(req));
  for (const sig of SIGNATURES) {
    if (sig.re.test(target)) {
      S.blocked++;
      addSuspicion(sig.weight, { type: sig.name, detail: sig.name + ' attempt blocked on ' + String(req.method || 'GET') + ' ' + String((req.originalUrl || req.url || '')).slice(0, 120), ip });
      return res.status(400).json({ error: 'Request blocked by security filter', code: sig.name });
    }
  }
  // scan also custom headers for suspicious injection payloads
  for (const h of ['referer', 'user-agent', 'x-forwarded-for']) {
    const v = String(req.headers[h] || '');
    if (v && /(<\s*script|union\s+select|\.\.[\/\\]|;\s*(cat|rm|bash)\b)/i.test(v)) {
      addSuspicion(5, { type: 'HEADER_INJECTION', detail: 'Suspicious header ' + h, ip });
      break;
    }
  }

  // watch the response for brute-force / auth-failure patterns
  res.on('finish', () => {
    try {
      const sc = res.statusCode;
      const rp = String(req.path || req.originalUrl || '');
      const authPath = /^\/api\/(auth|security)(\/|$|\?)/.test(rp);
      // Only auth/security failures (and global 429 throttling) count toward
      // brute-force scoring, so an ordinary 403/404 elsewhere never bans a user.
      if ((authPath && (sc === 401 || sc === 403 || sc === 429)) || sc === 429) {
        const arr = S.fails.get(ip) || [];
        const t = Date.now();
        while (arr.length && t - arr[0] > CFG.authFailWindowMs) arr.shift();
        arr.push(t);
        S.fails.set(ip, arr);
        if (S.fails.size > 5000) S.fails.clear();
        if (arr.length >= CFG.authFailLimit) {
          banIp(ip, 'Repeated auth failures / throttling');
          addSuspicion(6, { type: 'BRUTE_FORCE', detail: 'Repeated failed/throttled requests (' + arr.length + ') from ' + ip, ip });
          log('BAN', 'IP temporarily blocked for ' + Math.round(CFG.banMs / 60000) + ' min', ip);
        }
      }
    } catch (e) { /* never break the response */ }
  });

  next();
}

/* -------- 3. Auto-Safe Mode guard for API operations -------- */
const SAFE_ALLOW = [
  '/api/auth', '/api/security', '/api/health', '/api/market-clock',
  /* risk-reducing owner actions stay reachable even while Auto-Safe Mode is
     active (both routes remain behind the owner-login gate) */
  '/api/autonomous/emergency-stop', '/api/autonomous/disconnect',
];
const SAFE_SENSITIVE = [
  '/api/trade', '/api/autopilot', '/api/ledger', '/api/broker', '/api/kite', '/api/upstox',
  '/api/crypto', '/api/ai', '/api/report', '/api/statement', '/api/self-update', '/api/ai-work',
  '/api/autonomous',
];
function safeModeGuard(req, res, next) {
  checkExpiry();
  const p = String(req.path || '');
  if (!p.startsWith('/api')) return next();
  if (!S.safe.active) return next();
  if (SAFE_ALLOW.some(x => p === x || p.startsWith(x + '/'))) return next();
  const sensitive = SAFE_SENSITIVE.some(x => p === x || p.startsWith(x + '/'));
  const mutating = !(req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS');
  if (sensitive || mutating) {
    return res.status(423).json({
      error: 'Auto-Safe Mode is active — sensitive operation paused until the owner clears it',
      code: 'SAFE_MODE',
      since: S.safe.since,
      reason: S.safe.reason,
    });
  }
  next();
}

/* -------- 4. Extra security headers -------- */
function isHttpsReq(req) {
  try {
    return !!(req && req.headers && (String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || req.secure));
  } catch (e) { return false; }
}
function headers(req, res, next) {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
  res.setHeader('Origin-Agent-Cluster', '?1');
  /* Clickjacking + MIME + powerful-feature lockdown */
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  /* Defence-in-depth against injected third-party script/object domains.
     'unsafe-inline' stays because the app ships a few inline bootstrap
     snippets and many inline style attributes; external script hosts are
     still blocked. */
  res.setHeader('Content-Security-Policy', CORE.buildCsp());
  if (isHttpsReq(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
}

/* The single question the trading engines ask before opening a NEW position.
   Exits/stops never call this, so protection always remains active. */
function tradingAllowed() {
  return !S.safe.active && !S.integrity.compromised;
}

/* -------- 5. File-integrity monitor -------- */
function criticalFiles() {
  const root = __dirname;
  const list = ['server.js', 'security.js', 'auth.js', 'execution.js', 'ai.js', 'kite.js', 'upstox.js', 'live.js'];
  const pub = ['public/index.html', 'public/app.js', 'public/trade.js', 'public/ai-engine.js', 'public/alpha-lab.js', 'public/chart-intel.js', 'public/risk-engine.js', 'public/autonomous-core.js', 'public/autonomous-engine.js'];
  return list.concat(pub).map(f => path.join(root, f));
}
function hashFile(f) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); }
  catch (e) { return null; }
}
let integrityBaseline = null;
function initIntegrity() {
  integrityBaseline = new Map();
  for (const f of criticalFiles()) {
    const h = hashFile(f);
    if (h) integrityBaseline.set(f, h);
  }
  S.integrity.files = integrityBaseline.size;
  S.integrity.at = Date.now();
  S.integrity.ok = true;
}
function checkIntegrity() {
  if (!integrityBaseline) initIntegrity();
  const changed = [];
  for (const [f, h] of integrityBaseline) {
    const nh = hashFile(f);
    if (nh && nh !== h) changed.push(path.basename(f));
  }
  S.integrity.at = Date.now();
  S.integrity.ok = changed.length === 0;
  S.integrity.changed = changed;
  if (changed.length) {
    /* A runtime code change is treated as a possible breach: record it,
       mark integrity compromised and immediately isolate sensitive trading
       via AUTO-SAFE. We deliberately do NOT auto-trust the new file — the
       owner must acknowledge after verifying the change (e.g. a deploy). */
    S.integrity.compromised = true;
    log('INTEGRITY_BREACH', 'Unauthorized/modified critical file(s): ' + changed.join(', '));
    try { activateSafe({ auto: true, type: 'INTEGRITY_BREACH', detail: 'Code integrity check failed: ' + changed.join(', ') }); } catch (e) { /* never throw from monitor */ }
  }
  return S.integrity;
}
/* Owner-verified recovery: re-hash the current files as the trusted baseline
   and clear the compromised flag. Trading stays off until the owner also
   clears Auto-Safe via the normal control. */
function acknowledgeIntegrity(meta) {
  initIntegrity();
  S.integrity.compromised = false;
  S.integrity.changed = [];
  log('INTEGRITY_ACK', 'Owner acknowledged current file set as trusted baseline', meta && meta.ip);
  return S.integrity;
}

/* -------- 6. Public API -------- */
function status(full) {
  checkExpiry();
  const base = {
    ok: true,
    version: '2.0',
    safeMode: { active: S.safe.active, since: S.safe.since, reason: S.safe.reason, auto: S.safe.auto },
    threatScore: Math.round(S.score * 10) / 10,
    threshold: CFG.scoreThreshold,
    blockedRequests: S.blocked,
    bannedIps: S.bans.size,
    incidents: S.audit.filter(e => e.type !== 'REQUEST').length,
    integrity: { ok: S.integrity.ok, at: S.integrity.at, files: S.integrity.files, changed: S.integrity.changed, compromised: !!S.integrity.compromised },
    auditChain: { ok: S.chain.ok, count: S.chain.count, brokenAt: S.chain.brokenAt, loaded: S.chain.loaded },
    defense: (function () {
      const ds = defenseSummary();
      if (!full) { ds.attackers = (ds.attackers || []).map(a => Object.assign({}, a, { ip: DEF.maskIp(a.ip) })); }
      return ds;
    })(),
    sessionPolicy: { idleHours: CORE.SESSION_IDLE_MS / 3600000, absoluteDays: CORE.SESSION_ABSOLUTE_DAYS, binding: 'UA + /24 IP fingerprint' },
    csp: true,
    tradingAllowed: tradingAllowed(),
    layers: ['CSP + HSTS + security headers', 'CSRF same-origin guard', 'per-IP rate limiting', 'threat signature filter (SQLi/XSS/traversal/cmd/nosql/ssti)', 'auth-failure brute-force + escalating lockout', 'scrypt password hashing + email/mobile OTP + TOTP MFA', 'session fingerprint binding + idle timeout + revocation', 'AES-256-GCM broker credential vault', 'auto-safe-mode isolation (HTTP + background trading)', 'file-integrity monitor with breach auto-safe', 'tamper-evident hash-chained audit log'],
    note: 'Layered defence with automatic containment and tamper-evident audit. Not claimed 100% unhackable.',
  };
  if (full) base.audit = S.audit.slice(-80).reverse();
  return base;
}
function auditLog(limit) {
  const n = Math.max(1, Math.min(500, Number(limit) || 80));
  return { ok: true, count: S.audit.length, entries: S.audit.slice(-n).reverse() };
}
function setSafeMode(enable, meta) {
  if (enable) activateSafe({ detail: (meta && meta.detail) || 'Enabled by owner', ip: meta && meta.ip, auto: false });
  else deactivateSafe({ detail: (meta && meta.detail) || 'Cleared by owner', ip: meta && meta.ip });
  return status(true);
}
function initIntegrityLoop() {
  initIntegrity();
  const t = setInterval(checkIntegrity, CFG.integrityEveryMs);
  if (t.unref) t.unref();
  /* Self-recovery brain checks every 60s: quiet period + healthy integrity
     and audit chain => step defense down automatically. */
  const r = setInterval(defenseRecoveryTick, 60 * 1000);
  if (r.unref) r.unref();
}

/* auto-start integrity monitor when required by server */
try { initIntegrity(); } catch (e) { /* ignore */ }

module.exports = {
  headers, threatScan, safeModeGuard, status, auditLog, setSafeMode,
  initIntegrity, checkIntegrity, acknowledgeIntegrity, initIntegrityLoop,
  activateSafe, deactivateSafe, tradingAllowed,
  verifyAuditChain, log, clientIp, CFG, CORE, DEF,
  defenseSummary, defenseForceRecover, defenseUnban, defenseRecoveryTick,
  _state: S,
};
