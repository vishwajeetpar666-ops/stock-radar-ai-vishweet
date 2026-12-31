/* ====================================================================
   SINGLE-USER ACCOUNT + OTP LOGIN (hardened)
   --------------------------------------------------------------------
   - Only ONE account can exist: the owner's email + mobile number.
     Every other email/number is refused. No public registration.
   - Password is stored only as a scrypt hash (N=2^17), never plain
     text. Old hashes are upgraded automatically on the next login.
   - Login: email + mobile + password -> OTP -> session.
   - Email OTP goes through mailer.js. Mobile OTP goes by SIM SMS when
     the phone is connected (see sms.js).
   - OTPs are 7 digits, stored only as SHA-256 hashes, expire after
     10 minutes, and die after 5 wrong tries.
   - Sessions are 32 random bytes in an HttpOnly cookie; a password
     change kills every session.
   - Repeated failures escalate the lockout: 5 min, 30 min, 4 hours.
   ==================================================================== */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const MAILER = require('./mailer');
const SECCORE = require('./security-core');

const DATA_DIR = path.join(__dirname, 'data');
const AUTH_PATH = path.join(DATA_DIR, 'auth.json');
const SESS_PATH = path.join(DATA_DIR, 'sessions.json');
/* Owner identity: env vars (cloud) or data/owner.json (local, not in the repo).
   Personal email/mobile is not hardcoded in the code. */
const OWNER = (() => {
  let f = {};
  try { f = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'owner.json'), 'utf8')) || {}; } catch (e) { /* none */ }
  return {
    email: String(process.env.OWNER_EMAIL || f.email || '').trim().toLowerCase(),
    mobile: String(process.env.OWNER_MOBILE || f.mobile || '').trim(),
    cc: '+91',
    country: 'IN'
  };
})();
const SESSION_DAYS = 30;

const acct = { email: '', mobile: '', salt: '', hash: '', kdf: null, createdAt: 0 };
const sessions = new Map();
const challenges = new Map();
const fails = new Map();

/* scrypt parameters. N=2^17 is ~8x harder than Node's default, which
   makes a stolen auth.json much more expensive to attack offline.
   Old hashes (no kdf field) are still accepted and silently upgraded
   to the new parameters on the next successful login. */
const KDF = { N: 131072, r: 8, p: 1 };
const KDF_LEGACY = { N: 16384, r: 8, p: 1 };

function loadJson(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) || dflt; } catch (e) { return dflt; }
}
function saveJson(p, obj) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(p, JSON.stringify(obj, null, 2), { mode: 0o600 });
    try { fs.chmodSync(p, 0o600); } catch (e) { /* windows */ }
  } catch (e) { /* read-only disk */ }
}

(function load() {
  const a = loadJson(AUTH_PATH, null);
  if (a && a.hash && a.salt) Object.assign(acct, a);
  const s = loadJson(SESS_PATH, {});
  const now = Date.now();
  Object.keys(s).forEach(t => {
    if (s[t] && s[t].exp > now) sessions.set(t, s[t]);
  });
})();

function configured() { return !!acct.hash; }
function hashPass(pw, salt, kdf) {
  const k = kdf || KDF;
  return crypto.scryptSync(String(pw), salt, 64, { N: k.N, r: k.r, p: k.p, maxmem: 512 * 1024 * 1024 }).toString('hex');
}
function safeEq(a, b) {
  const ab = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
function maskEmail(e) {
  const s = String(e || '');
  const i = s.indexOf('@');
  if (i < 1) return s ? s.slice(0, 1) + '***' : '';
  return s.slice(0, Math.min(3, i)) + '***' + s.slice(i);
}
function maskMobile(m) {
  const s = String(m || '').replace(/\D/g, '');
  return s.length >= 10 ? '******' + s.slice(-4) : s;
}
function normMobile(m) { return String(m || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10); }
function identEmail(e) { return String(e || '').trim().toLowerCase(); }

function status(req) {
  return {
    ok: true,
    configured: configured(),
    authenticated: req ? !!checkReq(req) : false,
    email: configured() ? maskEmail(acct.email) : maskEmail(OWNER.email),
    mobile: configured() ? maskMobile(acct.mobile) : maskMobile(OWNER.mobile),
    otpEmailConfigured: MAILER.configured(),
    otpEmailProvider: MAILER.provider(),
    otpEmailRelay: MAILER.heartbeatInfo ? MAILER.heartbeatInfo() : null,
    otpEmailQueued: MAILER.queueLen ? MAILER.queueLen() : 0,
    otpSmsConfigured: !!(process.env.SMS_URL || MAILER.cfg().smsUrl || MAILER.smsConfigured()),
    totpEnabled: totpEnabled(),
    mailSetupUrl: '/mailsetup',
    registrationOpen: !configured(),
    note: 'Only the owner account can exist. Registration of any other email or mobile is refused.'
  };
}

/* first-run account creation: owner identity only */
function createAccount(email, mobile, password) {
  if (configured()) throw new Error('Account already exists');
  if (identEmail(email) !== OWNER.email) throw new Error('This email is not allowed');
  if (normMobile(mobile) !== OWNER.mobile) throw new Error('This mobile number is not allowed');
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  acct.email = OWNER.email;
  acct.mobile = OWNER.mobile;
  acct.salt = crypto.randomBytes(16).toString('hex');
  acct.kdf = KDF;
  acct.hash = hashPass(password, acct.salt, KDF);
  acct.createdAt = Date.now();
  saveJson(AUTH_PATH, acct);
  return { ok: true };
}

function verifyPassword(password) {
  if (!configured()) return false;
  const kdf = acct.kdf || KDF_LEGACY;
  const ok = safeEq(hashPass(password || '', acct.salt, kdf), acct.hash);
  if (ok && !acct.kdf) {
    // upgrade an old weak hash to the strong parameters
    acct.kdf = KDF;
    acct.hash = hashPass(password, acct.salt, KDF);
    saveJson(AUTH_PATH, acct);
  }
  return ok;
}

function changePassword(password) {
  if (!configured()) throw new Error('No account yet');
  if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters');
  acct.salt = crypto.randomBytes(16).toString('hex');
  acct.kdf = KDF;
  acct.hash = hashPass(password, acct.salt, KDF);
  saveJson(AUTH_PATH, acct);
  // a password change kicks out every existing session
  sessions.clear();
  saveJson(SESS_PATH, {});
  return { ok: true };
}

/* v206: current account email (owner may have changed it after setup). */
function accountEmail() { return configured() ? identEmail(acct.email) : identEmail(OWNER.email); }

/* v206: change the owner's email. Only reachable after a verified mobile
   OTP (purpose 'emailchange'), so the route above controls who can call it. */
function changeEmail(newEmail) {
  if (!configured()) throw new Error('No account yet');
  const e = identEmail(newEmail);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('Enter a valid email address');
  acct.email = e;
  saveJson(AUTH_PATH, acct);
  return { ok: true, email: maskEmail(e) };
}

function newOtp() {
  return String(crypto.randomInt(0, 10000000)).padStart(7, '0');
}

/* Two OTPs per login: one for email, one for mobile (mobile only when
   an SMS gateway is configured). Both are stored hashed. */
function startChallenge(purpose, extra, needMobile) {
  const id = crypto.randomBytes(12).toString('hex');
  const emailOtp = newOtp();
  const mobileOtp = needMobile ? newOtp() : null;
  const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
  challenges.set(id, {
    emailHash: sha(emailOtp),
    mobileHash: mobileOtp ? sha(mobileOtp) : null,
    needMobile: !!mobileOtp,
    purpose: purpose || 'login', extra: extra || null,
    exp: Date.now() + 10 * 60 * 1000, tries: 0
  });
  // keep the map small
  if (challenges.size > 20) {
    const first = challenges.keys().next();
    if (!first.done) challenges.delete(first.value);
  }
  return { id, emailOtp, mobileOtp };
}

function checkChallenge(id, otp, mobileOtp) {
  const c = challenges.get(String(id || ''));
  if (!c) throw new Error('OTP request expired — start again');
  if (c.exp < Date.now()) { challenges.delete(id); throw new Error('OTP expired — start again'); }
  c.tries++;
  if (c.tries > 5) { challenges.delete(id); throw new Error('Too many wrong OTPs — start again'); }
  const sha = v => crypto.createHash('sha256').update(String(v || '').trim()).digest('hex');
  if (totpEnabled()) {
    if (!verifyTotp(acct.totpSecret, otp)) throw new Error('Wrong authenticator code');
  } else {
    if (!safeEq(sha(otp), c.emailHash)) throw new Error('Wrong email OTP');
    if (c.needMobile && !safeEq(sha(mobileOtp), c.mobileHash)) throw new Error('Wrong mobile OTP');
  }
  challenges.delete(id);
  return c;
}

/* ---------------- authenticator app (TOTP, RFC 6238) ----------------
   This gives a real OTP without email/SMS. The secret stays only in auth.json
   (0600); the code is generated in Google Authenticator / Authy. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32dec(str) {
  const s = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const key = b32dec(secret);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter % 0x100000000, 4);
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const code = ((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
function verifyTotp(secret, code) {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let w = -1; w <= 1; w++) if (hotp(secret, step + w) === c) return true;
  return false;
}
function totpEnabled() { return !!acct.totpSecret; }
function newTotpSecret() { return b32enc(crypto.randomBytes(20)); }
function enableTotp(secret, code) {
  const s = String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (s.length < 16) throw new Error('Bad authenticator secret');
  if (!verifyTotp(s, code)) throw new Error('Wrong authenticator code — check the app and try again');
  acct.totpSecret = s; acct.totpAt = Date.now();
  saveJson(AUTH_PATH, acct);
  return true;
}
function disableTotp() {
  delete acct.totpSecret; delete acct.totpAt;
  saveJson(AUTH_PATH, acct);
  return true;
}

function dropChallenge(id) { challenges.delete(String(id || '')); }

function saveAllSessions() {
  const all = {};
  sessions.forEach((v, k) => { all[k] = v; });
  saveJson(SESS_PATH, all);
}
/* Best-effort client IP for session binding (mirrors server.clientIp). */
function reqClientIp(req) {
  try {
    const cf = String((req.headers && req.headers['cf-connecting-ip']) || '').trim();
    if (cf) return cf;
    const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',').map(s => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
    return String((req && req.ip) || 'unknown');
  } catch (e) { return 'unknown'; }
}
function issueSession(req) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const ua = req && req.headers ? req.headers['user-agent'] : '';
  const rec = {
    exp: now + SESSION_DAYS * 24 * 3600 * 1000,
    at: now, last: now, lastSave: now,
    fp: SECCORE.sessionFingerprint(ua, reqClientIp(req)),
    ua: String(ua || '').slice(0, 120)
  };
  sessions.set(token, rec);
  saveAllSessions();
  return token;
}

function dropSession(token) {
  if (!token) return;
  sessions.delete(token);
  saveAllSessions();
}

/* Owner-facing session inventory. Tokens are never returned in full — only a
   short id prefix used for targeted revocation. */
function listSessions(currentToken) {
  const now = Date.now();
  const out = [];
  sessions.forEach((s, k) => {
    if (!s || s.exp < now) return;
    out.push({
      id: k.slice(0, 10),
      current: k === currentToken,
      at: s.at || 0, last: s.last || s.at || 0, exp: s.exp || 0,
      ua: s.ua || '', bound: !!s.fp
    });
  });
  return out.sort((a, b) => (b.last || 0) - (a.last || 0));
}
function revokeSession(prefix, currentToken) {
  const p = String(prefix || '').trim().toLowerCase();
  if (p.length < 6) throw new Error('Bad session id');
  let removed = 0;
  Array.from(sessions.keys()).forEach(k => {
    if (k.startsWith(p) && k !== currentToken) { sessions.delete(k); removed++; }
  });
  if (removed) saveAllSessions();
  return { removed };
}
function revokeOtherSessions(currentToken) {
  let removed = 0;
  Array.from(sessions.keys()).forEach(k => { if (k !== currentToken) { sessions.delete(k); removed++; } });
  if (removed) saveAllSessions();
  return { removed };
}

function cookieToken(req) {
  const raw = (req && req.headers && req.headers.cookie) || '';
  const m = raw.match(/(?:^|;\s*)sr_sess=([a-f0-9]{64})/);
  return m ? m[1] : '';
}
function checkReq(req) {
  const t = cookieToken(req);
  if (!t) return '';
  const s = sessions.get(t);
  if (!s || s.exp < Date.now()) { if (s) dropSession(t); return ''; }
  /* Session hijack defence: a bound session presented from a different
     browser/network fingerprint is rejected and removed. */
  if (s.fp) {
    const fp = SECCORE.sessionFingerprint(req.headers && req.headers['user-agent'], reqClientIp(req));
    if (fp !== s.fp) { dropSession(t); return ''; }
  }
  /* Idle timeout (absolute 30-day expiry still applies). */
  const now = Date.now();
  if (SECCORE.sessionIdle(s, now)) { dropSession(t); return ''; }
  s.last = now;
  /* Persist the activity timestamp at most once per 10 min per session. */
  if (now - (s.lastSave || s.at || 0) > 10 * 60 * 1000) { s.lastSave = now; try { saveAllSessions(); } catch (e) { /* read-only fs */ } }
  return t;
}
function cookieHeader(token, secure) {
  const maxAge = SESSION_DAYS * 24 * 3600;
  return 'sr_sess=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}
function clearCookieHeader(secure) { return 'sr_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (secure ? '; Secure' : ''); }

/* Lockout with escalation, so guessing gets very expensive:
   5 fails -> 5 min, 10 fails -> 30 min, 15 fails -> 4 hours. */
function throttle(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) {
    const mins = Math.max(1, Math.ceil((f.until - Date.now()) / 60000));
    throw new Error('Too many attempts. Try again in ' + mins + ' minute' + (mins > 1 ? 's' : '') + '.');
  }
}
function noteFail(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n++;
  if (f.n >= 15) f.until = Date.now() + 4 * 3600 * 1000;
  else if (f.n >= 10) f.until = Date.now() + 30 * 60 * 1000;
  else if (f.n >= 5) f.until = Date.now() + 5 * 60 * 1000;
  fails.set(ip, f);
  if (fails.size > 500) fails.clear();
}
function noteOk(ip) { fails.delete(ip); }

module.exports = {
  OWNER, configured, status, createAccount, verifyPassword, changePassword,
  accountEmail, changeEmail,
  startChallenge, checkChallenge, dropChallenge, issueSession, dropSession, checkReq,
  listSessions, revokeSession, revokeOtherSessions,
  cookieToken, cookieHeader, clearCookieHeader, throttle, noteFail, noteOk,
  totpEnabled, newTotpSecret, enableTotp, disableTotp, verifyTotp,
  maskEmail, maskMobile, normMobile, identEmail
};
