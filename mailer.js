/* ====================================================================
   EMAIL SENDER (no extra packages)
   --------------------------------------------------------------------
   Used for login OTP emails and login notices.

   No server in the world can deliver mail to Gmail without any email
   account. So 4 free routes are kept here side by side:

     1) Gmail app password  (free, 2 minutes, easiest)
     2) Resend API key      (free 100 mail/day, signup free)
     3) Brevo API key       (free 300 mail/day, signup free)
     4) Mailjet key+secret  (free 200 mail/day, signup free)

   Settings come from environment variables OR data/mail.json.
   The file is read on every call, so no restart is needed.

   data/mail.json format (fill only what you have):
     { "host": "smtp.gmail.com", "port": 465, "secure": 1,
       "user": "vishwajeet8968@gmail.com", "pass": "16-char app password",
       "from": "vishwajeet8968@gmail.com" }
     { "resendKey": "re_..." }
     { "brevoKey": "xkeysib-..." }
     { "mailjetKey": "...", "mailjetSecret": "..." }

   If nothing is set, configured() returns false and the OTP goes only to
   the private phone inbox / server console. Nothing is faked.
   ==================================================================== */
'use strict';

const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_FILE = path.join(__dirname, 'data', 'mail.json');
const QUEUE_FILE = path.join(__dirname, 'data', 'mail-queue.json');
const HB_FILE = path.join(__dirname, 'data', 'mail-heartbeat.json');
let lastFile = '';
let lastParsed = {};
let lastMtime = 0;

function fileCfg() {
  try {
    const st = fs.statSync(CACHE_FILE);
    if (st.mtimeMs === lastMtime) return lastParsed;
    const txt = fs.readFileSync(CACHE_FILE, 'utf8');
    lastFile = txt;
    lastParsed = JSON.parse(txt) || {};
    lastMtime = st.mtimeMs;
  } catch (e) { lastParsed = {}; lastMtime = 0; }
  return lastParsed;
}

function cfg() {
  const f = fileCfg();
  const env = process.env;
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  const port = num(env.SMTP_PORT || f.port, 587);
  return {
    host: env.SMTP_HOST || f.host || '',
    port,
    secure: String(env.SMTP_SECURE || f.secure || '') === '1' || port === 465,
    user: env.SMTP_USER || f.user || '',
    pass: env.SMTP_PASS || f.pass || '',
    from: env.SMTP_FROM || f.from || env.SMTP_USER || f.user || '',
    resendKey: env.RESEND_API_KEY || f.resendKey || '',
    resendFrom: env.RESEND_FROM || f.resendFrom || '',
    brevoKey: env.BREVO_API_KEY || f.brevoKey || '',
    mailjetKey: env.MAILJET_KEY || f.mailjetKey || '',
    mailjetSecret: env.MAILJET_SECRET || f.mailjetSecret || '',
    relayUrl: env.MAIL_RELAY_URL || f.relayUrl || '',
    relaySecret: env.MAIL_RELAY_SECRET || f.relaySecret || '',
    web3formsKey: env.WEB3FORMS_ACCESS_KEY || env.WEB3FORMS_KEY || f.web3formsKey || '',
    formsubmitTo: env.FORMSUBMIT_TO || f.formsubmitTo || '',
    smsUrl: env.SMS_URL || f.smsUrl || '',
    smsKey: env.SMS_KEY || f.smsKey || '',
    fast2smsKey: env.FAST2SMS_API_KEY || f.fast2smsKey || '',
    fast2smsOtpId: env.FAST2SMS_OTP_ID || f.fast2smsOtpId || '',
    twilioSid: env.TWILIO_ACCOUNT_SID || f.twilioSid || '',
    twilioToken: env.TWILIO_AUTH_TOKEN || f.twilioToken || '',
    twilioFrom: env.TWILIO_FROM || f.twilioFrom || ''
  };
}

function smsConfigured() {
  const c = cfg();
  return !!(c.smsUrl || c.fast2smsKey || (c.twilioSid && c.twilioToken && c.twilioFrom));
}

/* Detailed, never-empty error text (Node often throws an empty AggregateError
   when several connection attempts fail, e.g. blocked cloud SMTP ports). */
function errText(e) {
  if (!e) return 'unknown error';
  if (typeof e === 'string') return e;
  const one = x => {
    if (!x) return '';
    const bits = [];
    if (x.message) bits.push(String(x.message));
    if (x.code) bits.push('[' + x.code + ']');
    if (x.address || x.port) bits.push('@' + (x.address || '?') + (x.port ? ':' + x.port : ''));
    const s = bits.join(' ').trim();
    return s || (x.name && x.name !== 'Error' ? x.name : '');
  };
  const main = one(e);
  const extra = [];
  if (Array.isArray(e.errors)) {
    for (const x of e.errors) {
      const s = one(x);
      if (s && s !== main && !extra.includes(s)) extra.push(s);
    }
  }
  if (e.cause) {
    const s = one(e.cause);
    if (s && s !== main && !extra.includes(s)) extra.push(s);
  }
  const out = main || (e.name && e.name !== 'Error' ? e.name : '');
  return (out || 'unknown error') + (extra.length ? ' (' + extra.join('; ') + ')' : '');
}

/* The public host's own /api/mail/relay URL (when env MAIL_RELAY_URL points at
   this same server) must never be called from inside itself - that would just
   loop back into the same process. */
function isSelfRelay(c) {
  const url = String((c || cfg()).relayUrl || '').trim().replace(/\/+$/, '');
  if (!url) return false;
  const pub = String(process.env.SR_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (pub && url === pub + '/api/mail/relay') return true;
  try {
    const p = String(fs.readFileSync(path.join(__dirname, 'public-url.txt'), 'utf8')).trim().replace(/\/+$/, '');
    if (/^https?:\/\//.test(p) && url === p + '/api/mail/relay') return true;
  } catch (e) { /* no file */ }
  return false;
}

/* Cloud hosts (Railway, Render, Fly, Heroku) block outbound SMTP ports
   465/587, so plain SMTP is only offered as a direct channel on machines
   where it actually has a chance to work. */
function onCloudHost() {
  const e = process.env;
  return !!(e.RAILWAY_ENVIRONMENT || e.RAILWAY_SERVICE_ID || e.RAILWAY_PROJECT_ID ||
    e.RENDER || e.RENDER_SERVICE_ID || e.FLY_APP_NAME || e.DYNO);
}

/* Direct channels in the order we try them. HTTPS APIs come first because
   cloud hosts (Railway, Render, Fly) block outbound SMTP ports 465/587. */
function directProviders() {
  const c = cfg();
  const list = [];
  if (c.resendKey) list.push('resend');
  if (c.brevoKey) list.push('brevo');
  if (c.mailjetKey && c.mailjetSecret) list.push('mailjet');
  if (c.web3formsKey) list.push('web3forms');
  if (c.formsubmitTo) list.push('formsubmit');
  if (c.host && c.user && c.pass && !onCloudHost()) list.push('smtp');
  return list;
}

function directConfigured() {
  return directProviders().length > 0;
}

/* ---------------- local PC relay queue + heartbeat ----------------
   A cloud host whose SMTP ports are blocked parks outgoing mail in a small
   queue; the owner's PC (where Gmail SMTP works) polls the server over HTTPS
   every few seconds with the shared relay secret, sends the mail and acks it.
   No inbound port, no tunnel, nothing faked: if the PC relay is not online
   (heartbeat older than 90s) nothing is queued and sendMail() fails honestly. */
function readJsonSafe(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return def; }
}
function writeJsonSafe(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, file);
  } catch (e) { /* best effort */ }
}
const QUEUE_TTL = 15 * 60 * 1000;
const HB_TTL = 90 * 1000;
function queueLoad() {
  const q = readJsonSafe(QUEUE_FILE, []);
  const now = Date.now();
  return Array.isArray(q) ? q.filter(it => it && it.id && (now - (it.createdAt || 0) < QUEUE_TTL)) : [];
}
function queueSave(q) { writeJsonSafe(QUEUE_FILE, q); }
function queueAdd(opts) {
  const q = queueLoad();
  const item = {
    id: crypto.randomBytes(6).toString('hex'),
    to: String(opts.to || ''),
    subject: String(opts.subject || 'Stock Radar OTP').slice(0, 160),
    text: String(opts.text || '').slice(0, 6000),
    createdAt: Date.now(), claimedAt: 0, tries: 0
  };
  q.push(item);
  while (q.length > 20) q.shift();
  queueSave(q);
  return item;
}
function queuePickup() {
  const now = Date.now();
  const q = queueLoad().filter(it => (it.tries || 0) < 4);
  const out = [];
  for (const it of q) {
    if (!it.claimedAt || now - it.claimedAt > 90 * 1000) {
      it.claimedAt = now;
      it.tries = (it.tries || 0) + 1;
      out.push(it);
    }
  }
  queueSave(q);
  return out.map(it => ({ id: it.id, to: it.to, subject: it.subject, text: it.text, createdAt: it.createdAt, tries: it.tries }));
}
function queueAck(ids, failed) {
  const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  let q = queueLoad();
  if (failed) {
    for (const it of q) {
      if (set.has(String(it.id))) {
        if ((it.tries || 0) >= 4) it.dead = true; else it.claimedAt = 0;
      }
    }
    q = q.filter(it => !it.dead);
  } else {
    q = q.filter(it => !set.has(String(it.id)));
  }
  queueSave(q);
  return q.length;
}
function heartbeat(info) {
  const prev = readJsonSafe(HB_FILE, {}) || {};
  const b = info || {};
  const rec = {
    at: Date.now(),
    name: String(b.name || prev.name || 'pc-relay').slice(0, 60),
    host: String(b.host || prev.host || '').slice(0, 60),
    sentTotal: (Number(prev.sentTotal) || 0) + (Number(b.sent) || 0),
    lastError: String(b.error || '').slice(0, 200),
    lastSentAt: Number(b.sent) ? Date.now() : (prev.lastSentAt || 0)
  };
  writeJsonSafe(HB_FILE, rec);
  return rec;
}
function heartbeatInfo() {
  const h = readJsonSafe(HB_FILE, null);
  if (!h || !h.at) return { online: false, ageSec: null, name: '', host: '', sentTotal: 0, lastError: '', lastSentAt: 0 };
  const age = Math.max(0, Date.now() - h.at);
  return {
    online: age < HB_TTL,
    ageSec: Math.round(age / 1000),
    name: h.name || '', host: h.host || '',
    sentTotal: h.sentTotal || 0, lastError: h.lastError || '', lastSentAt: h.lastSentAt || 0
  };
}
function relayOnline() { return heartbeatInfo().online; }
function queueLen() { return queueLoad().length; }

function provider() {
  const d = directProviders();
  if (d.length) return d[0];
  const c = cfg();
  if (c.relayUrl && c.relaySecret && !isSelfRelay(c)) return 'relay';
  if (heartbeatInfo().online) return 'pc-relay';
  if (c.relayUrl && c.relaySecret) return 'relay';
  return '';
}

function configured() {
  return !!provider();
}

/* ---------------- API providers ---------------- */

function jsonPost(url, headers, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  return fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', 'Accept': 'application/json' }, headers),
    body: JSON.stringify(body),
    signal: ctrl.signal
  }).then(async r => {
    const text = await r.text();
    if (!r.ok) throw new Error('Email API ' + r.status + ': ' + text.slice(0, 180));
    return { ok: true, provider: url };
  }).finally(() => clearTimeout(timer));
}

async function sendResend(opts) {
  const c = cfg();
  // Resend's own test sender: works for the owner email without a verified domain.
  const from = c.resendFrom || 'Stock Radar <onboarding@resend.dev>';
  await jsonPost('https://api.resend.com/emails', { Authorization: 'Bearer ' + c.resendKey }, {
    from,
    to: [opts.to],
    subject: opts.subject || 'Stock Radar OTP',
    text: opts.text || ''
  });
  return { ok: true, provider: 'resend' };
}

async function sendBrevo(opts) {
  const c = cfg();
  const sender = c.from || c.user || 'stockradar@example.com';
  await jsonPost('https://api.brevo.com/v3/smtp/email', { 'api-key': c.brevoKey }, {
    sender: { email: sender, name: 'Stock Radar' },
    to: [{ email: opts.to }],
    subject: opts.subject || 'Stock Radar OTP',
    textContent: opts.text || ''
  });
  return { ok: true, provider: 'brevo' };
}

async function sendMailjet(opts) {
  const c = cfg();
  const auth = Buffer.from(c.mailjetKey + ':' + c.mailjetSecret).toString('base64');
  await jsonPost('https://api.mailjet.com/v3.1/send', { Authorization: 'Basic ' + auth }, {
    Messages: [{
      From: { Email: c.from || c.user, Name: 'Stock Radar' },
      To: [{ Email: opts.to }],
      Subject: opts.subject || 'Stock Radar OTP',
      TextPart: opts.text || ''
    }]
  });
  return { ok: true, provider: 'mailjet' };
}

/* Web3Forms (free HTTPS form-to-email API, 250 mails/month). Sends to the
   email address the access key was issued for - the owner's own inbox. */
async function sendWeb3Forms(opts) {
  const c = cfg();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch('https://api.web3forms.com/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        access_key: c.web3formsKey,
        subject: opts.subject || 'Stock Radar OTP',
        from_name: 'Stock Radar',
        email: opts.from || opts.to || '',
        message: opts.text || '',
        botcheck: ''
      }),
      signal: ctrl.signal
    });
    const t = await r.text();
    let j = {};
    try { j = JSON.parse(t); } catch (e) { /* not json */ }
    if (!r.ok || j.success === false || !(j.success === true || r.ok)) {
      throw new Error('Web3Forms ' + r.status + ': ' + String(j.message || t.slice(0, 160) || 'no response'));
    }
    return { ok: true, provider: 'web3forms' };
  } finally { clearTimeout(timer); }
}

/* FormSubmit (free HTTPS form-to-email relay). The recipient has to click the
   one-time activation link FormSubmit emails on its first submission. The
   recipient is always the owner email (or FORMSUBMIT_TO). */
async function sendFormSubmit(opts) {
  const c = cfg();
  const to = c.formsubmitTo || opts.to || '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('FormSubmit: no recipient email configured');
  const origin = (String(process.env.SR_PUBLIC_URL || '').trim().replace(/\/+$/, '') ||
    'https://stock-radar-ai-vishweet-production.up.railway.app');
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
  const fields = {
    _subject: opts.subject || 'Stock Radar OTP',
    _template: 'basic',
    _captcha: 'false',
    name: 'Stock Radar',
    email: to,
    message: opts.text || ''
  };
  let lastErr = '';
  // 1) AJAX JSON endpoint. FormSubmit rejects server calls without an Origin /
  // Referer (it assumes file:// pages), so present the public site headers.
  try {
    const r = await fetch('https://formsubmit.co/ajax/' + encodeURIComponent(to), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json',
        Origin: origin, Referer: origin + '/', 'User-Agent': ua
      },
      body: JSON.stringify(fields),
      signal: AbortSignal.timeout(20000)
    });
    const t = await r.text();
    let j = {};
    try { j = JSON.parse(t); } catch (e) { /* not json */ }
    if (r.ok && (String(j.success) === 'true' || j.success === true)) return { ok: true, provider: 'formsubmit' };
    lastErr = 'FormSubmit ' + r.status + ': ' + String(j.message || t.slice(0, 200) || 'no response');
  } catch (e) { lastErr = 'FormSubmit ajax: ' + errText(e); }
  // 2) Classic form POST (urlencoded) - the same endpoint the HTML form uses.
  try {
    const body = new URLSearchParams(fields).toString();
    const r = await fetch('https://formsubmit.co/' + encodeURIComponent(to), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/xhtml+xml',
        Origin: origin, Referer: origin + '/', 'User-Agent': ua
      },
      body,
      signal: AbortSignal.timeout(20000)
    });
    const t = await r.text();
    if (r.ok && /thank|success|sent|received|activation|confirm/i.test(t) && !/error|not work|invalid/i.test(t.slice(0, 400))) {
      return { ok: true, provider: 'formsubmit' };
    }
    lastErr += ' | form ' + r.status + ': ' + t.slice(0, 140).replace(/\s+/g, ' ');
  } catch (e) { lastErr += ' | form: ' + errText(e); }
  throw new Error(lastErr || 'FormSubmit failed');
}

/* ---------------- SMTP (Gmail app password etc.) ---------------- */

function sendSmtp(opts) {
  return new Promise((resolve, reject) => {
    const c = cfg();
    const host = c.host;
    const port = opts.__port || c.port;
    const secure = opts.__port ? opts.__port === 465 : c.secure;
    const user = c.user;
    const pass = c.pass;
    const from = c.from;
    const to = opts.to;
    if (!host || !user || !pass) return reject(new Error('SMTP is not configured'));

    let sock = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    let buf = '';
    let done = false;
    const timer = setTimeout(() => fail(Object.assign(new Error('SMTP timeout'), { connect: true })), 12000);
    let waiting = null;
    let authed = false;

    function fail(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch (e) { /* gone */ }
      const text = errText(err);
      const out = new Error(text);
      if (err && (err.code || err.connect || err.syscall)) out.code = err.code || (err.connect ? 'SMTP_CONNECT' : undefined);
      if ((err && err.connect) || (!err || !err.code) || /ECONN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ECONNRESET|EPIPE|socket|closed/i.test(String(err && (err.code || err.message)) || '')) {
        if (!/^SMTP (error|login|rejected|greeting)|STARTTLS/i.test(text)) out.connect = true;
      }
      reject(out);
    }
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.end(); } catch (e) { /* gone */ }
      resolve({ ok: true, provider: 'smtp' });
    }
    function lines() {
      const out = [];
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        out.push(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
      }
      return out;
    }
    function expect() {
      return new Promise((res, rej) => { waiting = { res, rej }; if (buf.indexOf('\r\n') >= 0) feed(); });
    }
    function feed() {
      if (!waiting) return;
      const ls = lines();
      if (!ls.length) return;
      const last = ls[ls.length - 1];
      if (/^\d{3}-/.test(last)) return;
      const code = Number((last || '').slice(0, 3));
      const w = waiting;
      waiting = null;
      if (code >= 400) w.rej(new Error('SMTP error: ' + last)); else w.res(ls);
    }

    sock.setEncoding('utf8');
    sock.on('data', d => { buf += d; feed(); });
    sock.on('error', e => fail(e));
    sock.on('close', () => { if (!done) fail(new Error('SMTP connection closed')); });

    async function cmd(line) {
      const p = expect();
      sock.write(line + '\r\n');
      return p;
    }
    async function upgrade() {
      const p = expect();
      sock.write('STARTTLS\r\n');
      const r = await p;
      if (Number((r[r.length - 1] || '').slice(0, 3)) !== 220) throw new Error('STARTTLS refused');
      sock.removeAllListeners('data');
      buf = '';
      sock = tls.connect({ socket: sock, servername: host });
      sock.setEncoding('utf8');
      sock.on('data', d => { buf += d; feed(); });
      sock.on('error', e => fail(e));
    }

    (async () => {
      try {
        const greet = await expect(); // 220 greeting
        if (Number((greet[greet.length - 1] || '').slice(0, 3)) !== 220) throw new Error('SMTP greeting failed');
        await cmd('EHLO localhost');
        if (!secure) await upgrade();
        if (!secure) await cmd('EHLO localhost');
        await cmd('AUTH LOGIN');
        await cmd(Buffer.from(user).toString('base64'));
        const auth = await cmd(Buffer.from(pass).toString('base64'));
        if (Number((auth[auth.length - 1] || '').slice(0, 3)) !== 235) throw new Error('SMTP login failed (use an app password)');
        authed = true;
        await cmd('MAIL FROM:<' + from + '>');
        await cmd('RCPT TO:<' + to + '>');
        await cmd('DATA');
        const body = Buffer.from(opts.text || '', 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
        const msg = [
          'From: ' + from,
          'To: ' + to,
          'Subject: ' + (opts.subject || 'Stock Radar OTP'),
          'Date: ' + new Date().toUTCString(),
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: base64',
          '',
          body
        ].join('\r\n');
        const pd = expect();
        sock.write(msg + '\r\n.\r\n');
        const d = await pd;
        if (Number((d[d.length - 1] || '').slice(0, 3)) !== 250) throw new Error('SMTP rejected message: ' + d[d.length - 1]);
        const pq = expect();
        sock.write('QUIT\r\n');
        await pq.catch(() => {});
        finish();
      } catch (e) { fail(e); }
    })();
  });
}

/* HTTPS email relay: for hosts whose outbound SMTP ports are blocked (for
   example Railway), mail is handed to another Stock Radar server that has
   working SMTP and is reachable over HTTPS with a shared secret. */
async function sendRelay(opts) {
  const c = cfg();
  let r;
  try {
    r = await fetch(c.relayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-relay-secret': c.relaySecret },
      body: JSON.stringify({ to: opts.to || '', subject: opts.subject || 'Stock Radar OTP', text: opts.text || '' }),
      signal: AbortSignal.timeout(25000)
    });
  } catch (e) {
    throw new Error('Email relay unreachable: ' + errText(e));
  }
  const t = await r.text();
  let j = {};
  try { j = JSON.parse(t); } catch (e) { /* not json */ }
  if (!r.ok || !j.ok) throw new Error('Email relay ' + r.status + ': ' + String(j.error || t.slice(0, 160) || 'no response'));
  return { ok: true, provider: 'relay' };
}

async function sendViaSmtp(opts) {
  const c = cfg();
  try { return await sendSmtp(opts); }
  catch (e) {
    // Some cloud hosts block port 465 (or 587). Retry once on the other
    // Gmail SMTP port before giving up - but never retry a wrong password.
    if (!e || !e.connect) throw e;
    const alt = c.port === 465 ? 587 : c.port === 587 ? 465 : 0;
    if (!alt) throw e;
    try {
      const r = await sendSmtp(Object.assign({}, opts, { __port: alt }));
      r.port = alt;
      return r;
    } catch (e2) {
      const err = new Error('port ' + c.port + ': ' + errText(e) + ' | fallback port ' + alt + ': ' + errText(e2));
      err.code = e2 && e2.code;
      throw err;
    }
  }
}

/* Try every direct channel in order (no relay recursion). Used by sendMail
   and by the /api/mail/relay endpoint on this server. */
async function sendDirect(opts) {
  const c = cfg();
  const list = directProviders();
  if (!list.length) throw new Error('No direct email channel configured');
  const errs = [];
  for (const name of list) {
    try {
      if (name === 'resend') return await sendResend(opts);
      if (name === 'brevo') return await sendBrevo(opts);
      if (name === 'mailjet') return await sendMailjet(opts);
      if (name === 'web3forms') return await sendWeb3Forms(opts);
      if (name === 'formsubmit') return await sendFormSubmit(opts);
      if (name === 'smtp') return await sendViaSmtp(opts);
    } catch (e) {
      errs.push(name + ': ' + errText(e));
    }
  }
  const err = new Error(errs.join(' | '));
  throw err;
}

async function sendMail(opts) {
  const c = cfg();
  const relayReady = !!(c.relayUrl && c.relaySecret) && !isSelfRelay(c);
  const directReady = directConfigured();
  const errs = [];
  if (directReady) {
    try { return await sendDirect(opts); }
    catch (e1) { errs.push(errText(e1)); }
  }
  if (relayReady) {
    try { return await sendRelay(opts); }
    catch (e2) { errs.push('relay: ' + errText(e2)); }
  }
  const hb = heartbeatInfo();
  if (hb.online) {
    const item = queueAdd(opts);
    return { ok: true, provider: 'pc-relay', queued: true, queueId: item.id, directError: errs.join(' | ') };
  }
  if (errs.length) {
    throw new Error(errs.join(' | ') + ' | local PC mail relay offline' + (hb.ageSec !== null ? ' (last seen ' + hb.ageSec + 's ago)' : ''));
  }
  throw new Error('Email is not configured (no direct mail channel, local PC relay offline)');
}

module.exports = {
  configured, provider, sendMail, sendDirect, directConfigured, directProviders, isSelfRelay,
  cfg, errText, smsConfigured, onCloudHost,
  queueAdd, queuePickup, queueAck, queueLen, heartbeat, heartbeatInfo, relayOnline
};
