/* ====================================================================
   STOCK RADAR — SECURITY CORE (v2.0)
   Pure, dependency-light security primitives shared by security.js,
   auth.js, server.js and the test suite.

   Contents:
   - Tamper-evident append-only audit hash-chain (SHA-256)
   - Session binding fingerprint (UA + coarse IP)
   - Password strength policy
   - Content-Security-Policy builder
   - Session idle/absolute lifetime policy

   This module never touches the network and never stores secrets itself.
   It does NOT claim the system is unhackable — it makes tampering visible,
   session theft harder and weak passwords rejectable.
   ==================================================================== */
'use strict';
const crypto = require('crypto');

const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;   // 12h without a request
const SESSION_ABSOLUTE_DAYS = 30;

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }

/* Deterministic JSON for hashing (sorted object keys, recursively). */
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

/* ---------------- tamper-evident audit chain ----------------
   Entry fields are fixed so the hash covers exactly the security facts.
   hash_n = SHA256( canonical(entry_without_hash) + '|' + prevHash )        */
const CHAIN_FIELDS = ['seq', 'ts', 'time', 'type', 'detail', 'ip', 'prev'];

function chainPayload(e) {
  const o = {};
  CHAIN_FIELDS.forEach(k => { if (e[k] !== undefined) o[k] = e[k]; });
  return o;
}
function sealEntry(prevHash, entry) {
  const base = chainPayload(entry);
  base.prev = prevHash || null;
  const hash = sha256(stableStringify(base) + '|' + (prevHash || 'GENESIS'));
  return Object.assign({}, entry, { prev: base.prev, hash: hash });
}
function verifyChain(entries) {
  if (!Array.isArray(entries)) return { ok: false, count: 0, brokenAt: -1, reason: 'chain is not an array' };
  let prev = null;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object') return { ok: false, count: entries.length, brokenAt: i, reason: 'bad entry' };
    if (e.prev !== prev) return { ok: false, count: entries.length, brokenAt: i, reason: 'previous-hash link broken (entry deleted or reordered)' };
    const expected = sha256(stableStringify(chainPayload(e)) + '|' + (prev || 'GENESIS'));
    if (e.hash !== expected) return { ok: false, count: entries.length, brokenAt: i, reason: 'entry content/hash mismatch (log tampered)' };
    if (typeof e.seq === 'number' && i > 0 && e.seq !== entries[i - 1].seq + 1) {
      return { ok: false, count: entries.length, brokenAt: i, reason: 'sequence gap' };
    }
    prev = e.hash;
  }
  return { ok: true, count: entries.length, brokenAt: -1, reason: entries.length ? 'chain intact' : 'empty chain', tailHash: prev };
}

/* ---------------- session binding ---------------- */
function coarseIp(ip) {
  const s = String(ip || '').trim();
  if (!s || s === 'unknown') return 'unknown';
  if (s.indexOf('.') >= 0) {
    const p = s.split('.');
    if (p.length === 4) return p.slice(0, 3).join('.') + '.0'; // /24
    return s;
  }
  if (s.indexOf(':') >= 0) {
    const g = s.split(':');
    return g.slice(0, 4).join(':') + '::'; // /48-ish for IPv6
  }
  return s;
}
function sessionFingerprint(userAgent, ip) {
  return sha256('sr-sess-v2|' + String(userAgent || 'unknown-ua').slice(0, 300) + '|' + coarseIp(ip));
}
function sessionIdle(session, now) {
  const t = now || Date.now();
  const last = Number(session && (session.last || session.at)) || 0;
  return last > 0 && t - last > SESSION_IDLE_MS;
}

/* ---------------- password strength policy ----------------
   Returns 0..4 and concrete feedback. Used by account creation/change so a
   stolen data file is not the only line of defence. */
const COMMON = ['password', '123456', '12345678', 'qwerty', 'abc123', '111111', 'iloveyou', 'admin', 'stockradar', 'india', '123456789'];
function passwordStrength(pw) {
  const s = String(pw || '');
  const fb = [];
  let score = 0;
  if (s.length >= 8) score++; else fb.push('Use at least 8 characters');
  if (s.length >= 12) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score++; else fb.push('Mix upper and lower case');
  if (/\d/.test(s)) score++; else fb.push('Add a number');
  if (/[^A-Za-z0-9]/.test(s)) score++; else fb.push('Add a symbol (!@#$…)');
  const low = s.toLowerCase();
  if (COMMON.some(c => low.indexOf(c) >= 0)) { score = Math.min(score, 1); fb.push('Avoid common words/sequences'); }
  if (/(.)\1{3,}/.test(s)) { score = Math.min(score, 2); fb.push('Avoid repeated characters'); }
  score = Math.max(0, Math.min(4, score - (s.length < 8 ? 1 : 0)));
  const label = score <= 1 ? 'weak' : score === 2 ? 'fair' : score === 3 ? 'strong' : 'very strong';
  return { score: Math.max(0, score), label, feedback: Array.from(new Set(fb)).slice(0, 4) };
}

/* ---------------- Content Security Policy ----------------
   The app is same-origin hosted with a few unavoidable inline styles/scripts
   and external news images, so the policy is strict on script/object/frame
   origins while staying compatible. It blocks injected third-party script
   domains, plugins, clickjacking and base-tag hijacks. */
function buildCsp() {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data:",
    "connect-src 'self' https: wss: ws: data:",
    "media-src 'self' data: https: http:",
    "worker-src 'self' blob:",
    "frame-src 'self' https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "manifest-src 'self'"
  ].join('; ');
}

module.exports = {
  SESSION_IDLE_MS, SESSION_ABSOLUTE_DAYS,
  sha256, stableStringify,
  sealEntry, verifyChain, CHAIN_FIELDS,
  coarseIp, sessionFingerprint, sessionIdle,
  passwordStrength, buildCsp
};
