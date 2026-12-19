/* ====================================================================
   EMAIL SENDER (no extra packages)
   --------------------------------------------------------------------
   Used for login OTP emails and login notices.

   Duniya ka koi bhi server bina kisi email account ke Gmail tak mail
   nahi bhej sakta. Isliye yahan 4 free raste ek saath rakhe gaye hain:

     1) Gmail app password  (free, 2 minute, sabse aasan)
     2) Resend API key      (free 100 mail/day, signup free)
     3) Brevo API key       (free 300 mail/day, signup free)
     4) Mailjet key+secret  (free 200 mail/day, signup free)

   Settings environment variables se YA data/mail.json se aati hain.
   File har call par padhi jati hai, isliye restart ki zaroorat nahi.

   data/mail.json ka format (jo bhi mile, sirf wahi bharo):
     { "host": "smtp.gmail.com", "port": 465, "secure": 1,
       "user": "vishwajeet8968@gmail.com", "pass": "16-char app password",
       "from": "vishwajeet8968@gmail.com" }
     { "resendKey": "re_..." }
     { "brevoKey": "xkeysib-..." }
     { "mailjetKey": "...", "mailjetSecret": "..." }

   Kuch bhi set na ho to configured() false deta hai aur OTP sirf
   private phone inbox / server console me jata hai. Kuch fake nahi.
   ==================================================================== */
'use strict';

const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, 'data', 'mail.json');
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
    smsUrl: env.SMS_URL || f.smsUrl || '',
    smsKey: env.SMS_KEY || f.smsKey || ''
  };
}

function provider() {
  const c = cfg();
  if (c.resendKey) return 'resend';
  if (c.brevoKey) return 'brevo';
  if (c.mailjetKey && c.mailjetSecret) return 'mailjet';
  if (c.host && c.user && c.pass) return 'smtp';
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

/* ---------------- SMTP (Gmail app password etc.) ---------------- */

function sendSmtp(opts) {
  return new Promise((resolve, reject) => {
    const c = cfg();
    const host = c.host;
    const port = c.port;
    const secure = c.secure;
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
    const timer = setTimeout(() => fail(new Error('SMTP timeout')), 25000);
    let waiting = null;

    function fail(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch (e) { /* gone */ }
      reject(err);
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

function sendMail(opts) {
  const p = provider();
  if (p === 'resend') return sendResend(opts);
  if (p === 'brevo') return sendBrevo(opts);
  if (p === 'mailjet') return sendMailjet(opts);
  if (p === 'smtp') return sendSmtp(opts);
  return Promise.reject(new Error('Email is not configured'));
}

module.exports = { configured, provider, sendMail, cfg };
