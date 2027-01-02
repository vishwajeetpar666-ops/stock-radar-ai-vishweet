/* ====================================================================
   STOCK RADAR — PERMANENT CLOUD / DISASTER RECOVERY CORE (v1.0)

   Goal (owner requirement): if this server / PC / disk is destroyed,
   the application's DATA must survive independently and be restorable,
   and a healthy endpoint can take over.

   What this module does (all local-first, no vendor lock-in):
   - Encrypted, versioned backup bundles of every critical data file
     (AES-256-GCM with a SEPARATE backup key data/.dr-key, 0600).
   - Integrity manifest: SHA-256 of every file inside the bundle.
   - Safe restore: verifies hashes, blocks path traversal, takes a
     safety snapshot of current data before overwriting anything.
   - Offsite replication (best-effort, never throws into the app):
       * generic HTTPS endpoint  (DR_REMOTE_URL + DR_REMOTE_TOKEN)
       * GitHub Contents API     (DR_GH_REPO + DR_GH_TOKEN)
     So a second, independent provider can hold the encrypted copy.
   - DR drill: backup -> total data loss simulation -> restore ->
     hash verification, plus live failover probes of all endpoints.
   - Status / risk report for the Cloud DR dashboard.

   Honest boundary: this module makes DATA recoverable and endpoints
   probeable. Actual second-region compute / DNS failover still needs
   a second hosting account (or the static failover portal on GitHub
   Pages / Netlify). Nothing here claims 100% uptime.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const VERSION = '1.0';
const PRIMARY_URL = process.env.DR_PRIMARY_URL ||
  'https://stock-radar-ai-vishweet-production.up.railway.app';

function envPath(name, fallback) {
  return process.env[name] ? path.resolve(process.env[name]) : fallback;
}

const DATA_DIR = envPath('DR_DATA_DIR', path.join(__dirname, 'data'));
const BACKUP_DIR = envPath('DR_BACKUP_DIR', path.join(DATA_DIR, 'backups'));
const KEY_FILE = envPath('DR_KEY_FILE', path.join(DATA_DIR, '.dr-key'));
const REPORT_FILE = envPath('DR_REPORT_FILE', path.join(DATA_DIR, 'dr-report.json'));
const STATE_FILE = envPath('DR_STATE_FILE', path.join(DATA_DIR, 'dr-state.json'));
const KEEP = Math.max(3, Number(process.env.DR_KEEP) || 24);
const PROBE_TIMEOUT_MS = 6000;

/* Files that must never be packed into a backup bundle. The backup key
   itself is excluded: the bundle key is a separate credential. */
const NEVER_PACK = new Set(['.dr-key']);
const BUNDLE_FORMAT = 'stockradar-dr-bundle';
const ENVELOPE_FORMAT = 'stockradar-dr-envelope';

function nowId(d) {
  const x = d || new Date();
  const p = n => String(n).padStart(2, '0');
  return x.getUTCFullYear() + p(x.getUTCMonth() + 1) + p(x.getUTCDate()) +
    '-' + p(x.getUTCHours()) + p(x.getUTCMinutes()) + p(x.getUTCSeconds());
}

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function ensureDir(d) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* ro */ } }

/* ---------------- backup encryption key (separate credential) -------- */
let _key = null;
function loadOrCreateKey() {
  if (_key) return _key;
  /* Owner can inject the key from the hosting provider's secret store so
     a brand-new container after total loss can decrypt offsite bundles.
     Accepts 64 hex chars or 44-ish base64 of 32 bytes. */
  const envKey = String(process.env.DR_KEY || '').trim();
  if (envKey) {
    let k = null;
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) k = Buffer.from(envKey, 'hex');
    else { try { k = Buffer.from(envKey, 'base64'); } catch (e) { k = null; } }
    if (k && k.length === 32) { _key = k; return _key; }
  }
  try {
    if (fs.existsSync(KEY_FILE)) {
      const k = fs.readFileSync(KEY_FILE);
      if (Buffer.isBuffer(k) && k.length === 32) { _key = k; return _key; }
      throw new Error('DR key file has an invalid length');
    }
  } catch (e) { if (/invalid length/.test(e.message)) throw e; }
  _key = crypto.randomBytes(32);
  try {
    ensureDir(path.dirname(KEY_FILE));
    fs.writeFileSync(KEY_FILE, _key, { mode: 0o600 });
    try { fs.chmodSync(KEY_FILE, 0o600); } catch (e) { /* windows */ }
  } catch (e) { /* read-only disk: in-memory key for this process only */ }
  return _key;
}

function keyFingerprint() {
  try { return sha256(loadOrCreateKey()).slice(0, 12); } catch (e) { return ''; }
}

/* ---------------- file selection ------------------------------------- */
function listDataFiles(dataDir) {
  const dir = dataDir || DATA_DIR;
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
  const out = [];
  for (const ent of names) {
    if (!ent.isFile()) continue;                 /* never recurse into backups/ */
    const name = ent.name;
    if (NEVER_PACK.has(name)) continue;
    if (name.endsWith('.drb') || name.endsWith('.meta.json')) continue;
    out.push(name);
  }
  return out.sort();
}

function readBundle(dataDir) {
  const dir = dataDir || DATA_DIR;
  const files = [];
  for (const name of listDataFiles(dir)) {
    const full = path.join(dir, name);
    let buf;
    try { buf = fs.readFileSync(full); } catch (e) { continue; }
    files.push({ path: name, sha256: sha256(buf), b64: buf.toString('base64'), bytes: buf.length });
  }
  let appVersion = '';
  try { appVersion = require('./package.json').version || ''; } catch (e) {}
  return {
    format: BUNDLE_FORMAT, v: 1, at: Date.now(),
    appVersion,
    host: String(process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RENDER_EXTERNAL_URL || process.env.HOSTNAME || 'local').slice(0, 120),
    files
  };
}

/* ---------------- encrypt / decrypt envelope ------------------------- */
function seal(bundle) {
  const key = loadOrCreateKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(bundle), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: ENVELOPE_FORMAT, enc: 'drv1',
    id: bundle.id, at: bundle.at, files: bundle.files.length,
    plainBytes: bundle.files.reduce((s, f) => s + (f.bytes || 0), 0),
    iv: iv.toString('hex'), tag: tag.toString('hex'), ct: ct.toString('base64')
  };
}

function openEnvelope(env) {
  if (!env || env.format !== ENVELOPE_FORMAT || env.enc !== 'drv1') throw new Error('Not a Stock Radar DR backup envelope.');
  const key = loadOrCreateKey();
  const iv = Buffer.from(env.iv, 'hex'), tag = Buffer.from(env.tag, 'hex'), ct = Buffer.from(env.ct, 'base64');
  const dec = crypto.createDecipheriv('aes-256-gcm', key, iv);
  dec.setAuthTag(tag);
  const json = Buffer.concat([dec.update(ct), dec.final()]).toString('utf8');
  const bundle = JSON.parse(json);
  if (!bundle || bundle.format !== BUNDLE_FORMAT || !Array.isArray(bundle.files)) throw new Error('Corrupt DR bundle.');
  return bundle;
}

/* ---------------- backup create / list / restore --------------------- */
function backupPath(id, backupDir) { return path.join(backupDir || BACKUP_DIR, id + '.drb'); }
function metaPath(id, backupDir) { return path.join(backupDir || BACKUP_DIR, id + '.meta.json'); }

/* ---------------- v256 hash chain + WORM-lite hardening ----------------
   Every backup bundle stores (inside the AES-GCM ciphertext) a link to the
   previous backup id + the SHA-256 of the previous envelope file. Deleting or
   modifying any link in the remaining chain is detected by verifyChain().
   This is tamper EVIDENCE, not true WORM: an attacker who rewrites the whole
   chain + index could hide it — the independent offsite copy is the real
   immutable-ish anchor (private GitHub repo / object lock storage). */
function isWin() { return process.platform === 'win32'; }
function hardenReadOnly(file) {
  if (isWin()) return; /* Windows chmod read-only breaks our own prune/rm */
  try { fs.chmodSync(file, 0o400); } catch (e) {}
}
function makeWritable(file) {
  try { fs.chmodSync(file, 0o600); } catch (e) {}
}
function latestEnvelopeFile(backupDir) {
  const dir = backupDir || BACKUP_DIR;
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.drb')); } catch (e) { return null; }
  let best = null;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const raw = fs.readFileSync(file);
      const env = JSON.parse(raw.toString('utf8'));
      let mt = 0; try { mt = fs.statSync(file).mtimeMs || 0; } catch (e) {}
      const cand = { id: name.replace(/\.drb$/, ''), file, sha: sha256(raw), env, at: Number(env.at) || 0, mt };
      if (!best || cand.at > best.at || (cand.at === best.at && cand.mt > best.mt) ||
          (cand.at === best.at && cand.mt === best.mt && cand.id > best.id)) best = cand;
    } catch (e) { /* skip unreadable */ }
  }
  return best;
}
function attachChain(bundle, backupDir) {
  const prev = latestEnvelopeFile(backupDir);
  if (prev) {
    const prevBundle = (() => { try { return openEnvelope(prev.env); } catch (e) { return null; } })();
    bundle.chain = {
      seq: ((prevBundle && prevBundle.chain && prevBundle.chain.seq) || 0) + 1,
      prevId: prev.id,
      prevFileSha: prev.sha
    };
  } else {
    bundle.chain = { seq: 1, prevId: null, prevFileSha: null };
  }
  return bundle.chain;
}
const CHAIN_INDEX_FILE = 'chain-index.json';
function writeChainIndex(backupDir, chain, id, fileSha) {
  try {
    const dir = backupDir || BACKUP_DIR;
    const p = path.join(dir, CHAIN_INDEX_FILE);
    let idx = { format: 'stockradar-dr-chain', v: 1, ids: [], updatedAt: 0 };
    try { idx = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {}
    if (!Array.isArray(idx.ids)) idx.ids = [];
    if (idx.ids.indexOf(id) < 0) idx.ids.push(id);
    idx.updatedAt = Date.now();
    idx.latestId = id;
    idx.latestFileSha = fileSha;
    idx.seq = chain && chain.seq;
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(idx, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, p);
  } catch (e) { /* index is best-effort */ }
}
function verifyChain(opts) {
  opts = opts || {};
  const dir = opts.backupDir || BACKUP_DIR;
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.drb')); } catch (e) { names = []; }
  /* Order by creation time (envelope at, then file mtime) — NOT filename:
     same-second backups carry a random suffix that can reorder lexically. */
  const entries = names.map(name => {
    const file = path.join(dir, name);
    let raw = null, env = null, mt = 0;
    try { raw = fs.readFileSync(file); env = JSON.parse(raw.toString('utf8')); } catch (e) {}
    try { mt = fs.statSync(file).mtimeMs || 0; } catch (e) {}
    return { name, id: name.replace(/\.drb$/, ''), file, raw, env, mt, at: (env && Number(env.at)) || 0 };
  }).sort((a, b) => a.at - b.at || a.mt - b.mt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const broken = [];
  let prev = null;
  let seqSeen = 0;
  let latestId = null;
  for (const ent of entries) {
    const name = ent.name, file = ent.file, id = ent.id;
    let raw = ent.raw, env = ent.env, bundle;
    if (!raw) { broken.push({ id, reason: 'unreadable file' }); continue; }
    const fileSha = sha256(raw);
    if (!env) { broken.push({ id, reason: 'invalid JSON envelope' }); continue; }
    try { bundle = openEnvelope(env); } catch (e) { broken.push({ id, reason: 'decrypt/auth failed: ' + e.message }); continue; }
    const ch = bundle.chain || {};
    if (prev) {
      if (ch.prevId !== prev.id) broken.push({ id, reason: 'chain prevId mismatch: expected ' + prev.id + ' got ' + ch.prevId });
      if (ch.prevFileSha !== prev.sha) broken.push({ id, reason: 'previous backup hash mismatch (file modified or replaced)' });
    } else if (ch.prevId) {
      /* oldest remaining file points at a pruned backup */
      seqSeen = Math.max(seqSeen, Number(ch.seq) || 0);
    }
    if (ch.seq) {
      if (prev && Number(ch.seq) !== seqSeen + 1) broken.push({ id, reason: 'sequence gap: expected ' + (seqSeen + 1) + ' got ' + ch.seq });
      seqSeen = Number(ch.seq) || seqSeen;
    }
    prev = { id, sha: fileSha };
    latestId = id;
  }
  /* index cross-check */
  let indexOk = true, indexNote = '';
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(dir, CHAIN_INDEX_FILE), 'utf8'));
    if (idx.latestId && idx.latestId !== latestId) { indexOk = false; indexNote = 'index latestId ' + idx.latestId + ' != chain latest ' + latestId; }
    if (Array.isArray(idx.ids) && names.length && idx.ids.indexOf(latestId) < 0) { indexOk = false; indexNote = 'latest id missing from chain index'; }
  } catch (e) { indexNote = 'no chain index'; }
  return {
    ok: broken.length === 0, count: names.length, latestId, seq: seqSeen,
    broken, indexOk, indexNote,
    note: broken.length ? 'Chain verification FAILED — a backup was modified, deleted from the middle, or is corrupt.' : 'All backup envelopes decrypt and the hash chain is intact.'
  };
}

/* ---------------- runtime offsite config (owner UI, encrypted at rest) --- */
let _offsiteCfg = {};
function setOffsiteConfig(c) { _offsiteCfg = (c && typeof c === 'object') ? c : {}; return offsiteConfig(); }
function offsiteConfig() {
  return {
    ghRepo: String(process.env.DR_GH_REPO || _offsiteCfg.ghRepo || '').trim(),
    ghToken: String(process.env.DR_GH_TOKEN || _offsiteCfg.ghToken || '').trim(),
    ghBranch: String(process.env.DR_GH_BRANCH || _offsiteCfg.ghBranch || 'main').trim() || 'main',
    ghApiBase: String(process.env.DR_GH_API_BASE || _offsiteCfg.ghApiBase || 'https://api.github.com').replace(/\/+$/, ''),
    remoteUrl: String(process.env.DR_REMOTE_URL || _offsiteCfg.remoteUrl || '').trim(),
    remoteToken: String(process.env.DR_REMOTE_TOKEN || _offsiteCfg.remoteToken || '').trim(),
    tokenFromEnv: !!(process.env.DR_GH_TOKEN || process.env.DR_REMOTE_TOKEN)
  };
}

function createBackup(opts) {
  opts = opts || {};
  const dataDir = opts.dataDir || DATA_DIR;
  const backupDir = opts.backupDir || BACKUP_DIR;
  ensureDir(backupDir);
  const bundle = readBundle(dataDir);
  const id = 'backup-' + nowId(new Date(bundle.at)) + '-' + crypto.randomBytes(2).toString('hex');
  bundle.id = id;
  attachChain(bundle, backupDir);
  const env = seal(bundle);
  env.reason = String(opts.reason || 'manual').slice(0, 40);
  const file = backupPath(id, backupDir);
  fs.writeFileSync(file, JSON.stringify(env, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) {}
  hardenReadOnly(file);
  writeChainIndex(backupDir, bundle.chain, id, sha256(fs.readFileSync(file)));
  const meta = {
    id, at: env.at, files: env.files, plainBytes: env.plainBytes,
    bytes: fs.statSync(file).size, reason: env.reason, file: path.basename(file),
    seq: bundle.chain.seq, push: null
  };
  prune(backupDir);
  if (opts.push !== false) {
    return pushOffsite(env, id).then(p => {
      meta.push = p;
      try { fs.writeFileSync(metaPath(id, backupDir), JSON.stringify(meta, null, 2), { mode: 0o600 }); } catch (e) {}
      writeState({ lastBackupAt: meta.at, lastBackupId: id, lastPush: p });
      return meta;
    }).catch(() => meta);
  }
  try { fs.writeFileSync(metaPath(id, backupDir), JSON.stringify(meta, null, 2), { mode: 0o600 }); } catch (e) {}
  writeState({ lastBackupAt: meta.at, lastBackupId: id });
  return Promise.resolve(meta);
}

function prune(backupDir) {
  const dir = backupDir || BACKUP_DIR;
  let ids = [];
  try {
    ids = fs.readdirSync(dir).filter(f => f.endsWith('.drb')).map(f => f.replace(/\.drb$/, '')).sort();
  } catch (e) { return; }
  while (ids.length > KEEP) {
    const old = ids.shift();
    try { makeWritable(backupPath(old, dir)); fs.unlinkSync(backupPath(old, dir)); } catch (e) {}
    try { fs.unlinkSync(metaPath(old, dir)); } catch (e) {}
  }
}

function listBackups(backupDir) {
  const dir = backupDir || BACKUP_DIR;
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.drb')); } catch (e) { return []; }
  const out = [];
  for (const f of names) {
    const id = f.replace(/\.drb$/, '');
    let env = null;
    try { env = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(metaPath(id, dir), 'utf8')); } catch (e) {}
    out.push({
      id, at: env.at || 0, files: env.files || 0, plainBytes: env.plainBytes || 0,
      bytes: (() => { try { return fs.statSync(path.join(dir, f)).size; } catch (e) { return 0; } })(),
      reason: (meta && meta.reason) || env.reason || '',
      push: (meta && meta.push) || null
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

function readEnvelopeById(id, backupDir) {
  if (!/^backup-[\w.-]{1,80}$/.test(String(id || ''))) throw new Error('Invalid backup id.');
  const file = backupPath(id, backupDir);
  if (!fs.existsSync(file)) throw new Error('Backup not found: ' + id);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function restoreBackup(id, opts) {
  opts = opts || {};
  const dataDir = opts.dataDir || DATA_DIR;
  const backupDir = opts.backupDir || BACKUP_DIR;
  const env = readEnvelopeById(id, backupDir);
  const bundle = openEnvelope(env);
  /* Safety first: snapshot the current data before overwriting. */
  let safety = null;
  if (opts.safetySnapshot !== false) {
    safety = createBackupSyncSafe('pre-restore-' + id, dataDir, backupDir);
  }
  ensureDir(dataDir);
  const restored = [];
  for (const f of bundle.files) {
    const rel = String(f.path || '');
    if (!rel || rel.includes('..') || rel.includes('/') || rel.includes('\\') || path.basename(rel) !== rel) {
      throw new Error('Unsafe path in backup: ' + rel);
    }
    const buf = Buffer.from(f.b64, 'base64');
    if (sha256(buf) !== f.sha256) throw new Error('Checksum mismatch for ' + rel + ' — backup is corrupt/tampered.');
    fs.writeFileSync(path.join(dataDir, rel), buf, { mode: rel === '.vault-key' ? 0o600 : 0o666 });
    restored.push(rel);
  }
  writeState({ lastRestoreAt: Date.now(), lastRestoreId: id, lastRestoreFiles: restored.length });
  return { ok: true, id, restored, count: restored.length, safetyBackup: safety };
}

/* Synchronous safety snapshot used inside restore (avoids async ordering). */
function createBackupSyncSafe(reason, dataDir, backupDir) {
  try {
    const bundle = readBundle(dataDir);
    const id = 'backup-' + nowId() + '-' + crypto.randomBytes(2).toString('hex');
    bundle.id = id;
    attachChain(bundle, backupDir);
    const env = seal(bundle);
    env.reason = reason;
    ensureDir(backupDir);
    const file = backupPath(id, backupDir);
    fs.writeFileSync(file, JSON.stringify(env, null, 2), { mode: 0o600 });
    hardenReadOnly(file);
    writeChainIndex(backupDir, bundle.chain, id, sha256(fs.readFileSync(file)));
    return id;
  } catch (e) { return null; }
}

/* ---------------- offsite replication -------------------------------- */
async function pushOffsite(env, id) {
  const cfg = offsiteConfig();
  const result = { at: Date.now(), generic: null, github: null };
  const body = JSON.stringify(env);
  /* 1) Generic HTTPS endpoint (S3 presigned URL, VPS relay, any store). */
  const url = cfg.remoteUrl;
  if (url) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 12000);
      const r = await fetch(url.replace(/\/+$/, '') + '/' + encodeURIComponent(id) + '.drb', {
        method: 'PUT',
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          cfg.remoteToken ? { Authorization: 'Bearer ' + cfg.remoteToken } : {}
        ),
        body, signal: ctrl.signal
      });
      clearTimeout(t);
      result.generic = { ok: r.ok, status: r.status };
    } catch (e) { result.generic = { ok: false, error: String(e.message || e).slice(0, 160) }; }
  }
  /* 2) GitHub Contents API — independent cloud provider from the host. */
  const repo = cfg.ghRepo;
  const token = cfg.ghToken;
  if (repo && token) {
    try {
      const branch = cfg.ghBranch;
      const api = cfg.ghApiBase + '/repos/' + repo + '/contents/dr-backups/' + encodeURIComponent(id) + '.drb';
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 12000);
      const r = await fetch(api, {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + token,
          'User-Agent': 'stock-radar-dr',
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          message: 'dr: encrypted backup ' + id,
          content: Buffer.from(body).toString('base64'),
          branch
        }),
        signal: ctrl.signal
      });
      clearTimeout(t);
      result.github = { ok: r.status === 200 || r.status === 201, status: r.status };
    } catch (e) { result.github = { ok: false, error: String(e.message || e).slice(0, 160) }; }
  }
  return result;
}

/* ---------------- endpoint failover probes --------------------------- */
function configuredEndpoints() {
  const list = [PRIMARY_URL + '/api/health'];
  const extra = String(process.env.DR_ENDPOINTS || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const e of extra) {
    if (/^https?:\/\//.test(e)) list.push(e.replace(/\/+$/, '') + (/\/api\/health$/.test(e) ? '' : '/api/health'));
  }
  return Array.from(new Set(list));
}

async function probeEndpoint(url) {
  const started = Date.now();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    const r = await fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 'z=' + Date.now(), {
      cache: 'no-store', signal: ctrl.signal
    });
    clearTimeout(t);
    let j = null;
    try { j = await r.json(); } catch (e) {}
    return { url, ok: r.ok, status: r.status, ms: Date.now() - started, healthy: !!(r.ok && j && j.ok) };
  } catch (e) {
    return { url, ok: false, status: 0, ms: Date.now() - started, healthy: false, error: String(e.message || e).slice(0, 140) };
  }
}

async function probeAll(endpoints) {
  const urls = endpoints && endpoints.length ? endpoints : configuredEndpoints();
  return Promise.all(urls.map(probeEndpoint));
}

/* ---------------- DR drill (real backup/wipe/restore in temp) -------- */
async function runDrill(opts) {
  opts = opts || {};
  const tmpRoot = path.join(os.tmpdir(), 'sr-dr-drill-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex'));
  const dataDir = path.join(tmpRoot, 'data');
  const backupDir = path.join(tmpRoot, 'backups');
  const keyFile = path.join(tmpRoot, '.dr-key');
  ensureDir(dataDir);
  /* seed representative critical files */
  const seed = {
    'autonomous.json': JSON.stringify({ cfg: { enabled: false, maxCapital: 12345 }, consent: { granted: false } }, null, 2),
    'kite.json': JSON.stringify({ apiKey: 'k', apiSecret: 's', accessToken: 'tok' }),
    'real-ledger.json': JSON.stringify({ entries: [{ id: 'RL1', status: 'COMPLETE' }] }),
    '.vault-key': crypto.randomBytes(32).toString('binary')
  };
  const before = {};
  for (const [name, content] of Object.entries(seed)) {
    fs.writeFileSync(path.join(dataDir, name), content);
    before[name] = sha256(Buffer.from(content));
  }
  const drill = { at: Date.now(), backupRestore: { ok: false }, tamperDetection: { ok: false }, pathTraversal: { ok: false } };
  try {
    const meta = await createBackup({ dataDir, backupDir, keyFile, push: false, reason: 'drill' });
    drill.backupId = meta.id;
    /* simulate total data loss */
    fs.rmSync(dataDir, { recursive: true, force: true });
    ensureDir(dataDir);
    const res = restoreBackup(meta.id, { dataDir, backupDir, keyFile, safetySnapshot: false });
    let allMatch = true;
    for (const name of Object.keys(before)) {
      let buf = null;
      try { buf = fs.readFileSync(path.join(dataDir, name)); } catch (e) { allMatch = false; continue; }
      if (sha256(buf) !== before[name]) allMatch = false;
    }
    drill.backupRestore = { ok: !!(res.ok && allMatch && res.count === Object.keys(before).length), restored: res.restored };

    /* tamper detection: flip a byte in the ciphertext -> open must fail */
    const env = readEnvelopeById(meta.id, backupDir);
    env.ct = env.ct.slice(0, -4) + (env.ct.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
    const tamperedFile = path.join(backupDir, 'backup-tampered.drb');
    fs.writeFileSync(tamperedFile, JSON.stringify(env));
    let tamperCaught = false;
    try { openEnvelope(JSON.parse(fs.readFileSync(tamperedFile, 'utf8'))); } catch (e) { tamperCaught = true; }
    drill.tamperDetection = { ok: tamperCaught };

    /* path traversal: a bundle containing ../evil must be rejected */
    const evil = {
      format: BUNDLE_FORMAT, v: 1, at: Date.now(), files: [
        { path: '../evil.txt', sha256: sha256(Buffer.from('x')), b64: Buffer.from('x').toString('base64'), bytes: 1 }
      ]
    };
    const evilEnv = seal(evil);
    const evilId = 'backup-evil';
    fs.writeFileSync(backupPath(evilId, backupDir), JSON.stringify(evilEnv));
    let traversalCaught = false;
    try { restoreBackup(evilId, { dataDir, backupDir, keyFile, safetySnapshot: false }); }
    catch (e) { traversalCaught = /Unsafe path/.test(e.message); }
    drill.pathTraversal = { ok: traversalCaught };
  } catch (e) {
    drill.error = String(e && e.stack || e).slice(0, 400);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
  }

  /* live endpoint probes */
  drill.endpoints = await probeAll(opts.endpoints);
  drill.endpointsHealthy = drill.endpoints.filter(e => e.healthy).length;
  drill.endpointsTotal = drill.endpoints.length;

  drill.ok = !!(drill.backupRestore.ok && drill.tamperDetection.ok && drill.pathTraversal.ok);
  drill.risks = buildRisks({ lastDrillOk: drill.ok, endpoints: drill.endpoints });
  try {
    ensureDir(path.dirname(REPORT_FILE));
    fs.writeFileSync(REPORT_FILE, JSON.stringify(drill, null, 2), { mode: 0o600 });
  } catch (e) {}
  writeState({ lastDrillAt: drill.at, lastDrillOk: drill.ok });
  return drill;
}

/* ---------------- status / risks ------------------------------------- */
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { return {}; }
}
function writeState(patch) {
  try {
    ensureDir(path.dirname(STATE_FILE));
    const s = Object.assign(readState(), patch || {});
    fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
  } catch (e) {}
}
function readReport() {
  try { return JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8')); } catch (e) { return null; }
}

function buildRisks(ctx) {
  const risks = [];
  const st = status(false);
  if (!process.env.DR_GH_TOKEN && !process.env.DR_REMOTE_URL) {
    risks.push({ level: 'high', text: 'No offsite backup target configured (DR_GH_TOKEN/DR_GH_REPO or DR_REMOTE_URL). Backups currently survive accidental deletion on this disk, but not total host/disk loss.' });
  }
  if (!process.env.DR_KEY) {
    risks.push({ level: 'medium', text: 'Backup key is stored on the server volume (data/.dr-key). For total-loss recovery on a fresh host, set the same DR_KEY secret in the hosting provider and save the recovery key offline.' });
  }
  if (!st.volumeHint) {
    risks.push({ level: 'medium', text: 'Railway containers are ephemeral unless a Volume is mounted at /app/data. Attach a volume OR rely on offsite encrypted backups + DR_KEY.' });
  }
  if (ctx && ctx.lastDrillOk === false) risks.push({ level: 'high', text: 'The latest disaster-recovery drill FAILED. Review the drill report.' });
  if (ctx && Array.isArray(ctx.endpoints) && ctx.endpoints.some(e => !e.healthy)) {
    risks.push({ level: 'medium', text: 'One or more failover endpoints did not answer the health probe.' });
  }
  risks.push({ level: 'low', text: 'Single compute provider (Railway). True multi-region active-active failover needs a second host/region account; the static failover portal (dr-portal) can redirect owners to a healthy mirror.' });
  return risks;
}

function status(includeRisks) {
  const backups = listBackups();
  const state = readState();
  const report = readReport();
  const endpoints = configuredEndpoints();
  const volumeHint = !!(process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.RAILWAY_VOLUME_NAME || process.env.RAILWAY_VOLUME_ID);
  return {
    ok: true, version: VERSION, at: Date.now(),
    dataDir: DATA_DIR, backupDir: BACKUP_DIR,
    keyFingerprint: keyFingerprint(),
    keyFromEnv: !!process.env.DR_KEY,
    backups: backups.length,
    latest: backups[0] || null,
    lastBackupAt: state.lastBackupAt || (backups[0] && backups[0].at) || 0,
    lastDrillAt: state.lastDrillAt || (report && report.at) || 0,
    lastDrillOk: state.lastDrillOk != null ? state.lastDrillOk : (report ? report.ok : null),
    offsite: {
      generic: !!String(process.env.DR_REMOTE_URL || '').trim(),
      github: !!(String(process.env.DR_GH_REPO || '').trim() && String(process.env.DR_GH_TOKEN || '').trim()),
      ghRepo: String(process.env.DR_GH_REPO || '').trim() || null
    },
    endpoints,
    volumeHint,
    report: report ? { at: report.at, ok: report.ok, endpointsHealthy: report.endpointsHealthy, endpointsTotal: report.endpointsTotal } : null,
    risks: includeRisks === false ? [] : buildRisks({ lastDrillOk: report ? report.ok : null, endpoints: null })
  };
}

module.exports = {
  VERSION, DATA_DIR, BACKUP_DIR, KEY_FILE,
  listDataFiles, readBundle, seal, openEnvelope,
  createBackup, listBackups, readEnvelopeById, restoreBackup,
  pushOffsite, probeEndpoint, probeAll, configuredEndpoints,
  runDrill, status, readReport, keyFingerprint,
  verifyChain, setOffsiteConfig, offsiteConfig,
  /* test hooks */
  _internals: { sha256, nowId, ensureDir, buildRisks, attachChain, hardenReadOnly, makeWritable }
};
