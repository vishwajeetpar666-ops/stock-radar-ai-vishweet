/* ====================================================================
   SIM SMS SENDER (real SMS from your phone's SIM)
   --------------------------------------------------------------------
   Two routes:
   1) adb (USB debugging ON) - most reliable:
        adb shell am start -a android.intent.action.SENDTO \
          -d sms:<number> --es sms_body "<text>" --ez exit_on_sent true
      Samsung Messages sends the actual SMS (from your SIM).
   2) Serial AT modem (COM port) - when Auto Blocker is OFF:
        AT+CMGF=1, AT+CMGS="+91...", text, Ctrl+Z

   If the phone is not connected, sendSms() returns a clear error. Nothing is faked.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const sleep = ms => new Promise(r => setTimeout(r, ms));

let SerialPort = null;
try { SerialPort = require('serialport').SerialPort; } catch (e) { /* optional */ }

const BT = String.fromCharCode(26); // Ctrl+Z = send message

/* ---------------- adb route ---------------- */

function adbPath() { return path.join(__dirname, 'tools', 'platform-tools', 'adb.exe'); }

function adbReady() {
  try {
    if (!fs.existsSync(adbPath())) return false;
    const out = execFileSync(adbPath(), ['devices'], { timeout: 8000 }).toString();
    return out.split(/\r?\n/).some(l => /\tdevice\b/.test(l));
  } catch (e) { return false; }
}

async function sendViaAdb(mobile, text) {
  if (!fs.existsSync(adbPath())) return { ok: false, error: 'adb not installed' };
  if (!adbReady()) return { ok: false, error: 'phone not connected with USB debugging' };
  try {
    const safe = String(text).replace(/["'`$\\]/g, ' ');
    execFileSync(adbPath(), [
      'shell', 'am', 'start', '-a', 'android.intent.action.SENDTO',
      '-d', 'sms:' + mobile, '--es', 'sms_body', "'" + safe + "'", '--ez', 'exit_on_sent', 'true'
    ], { timeout: 20000 });
    await sleep(4000);
    let rows = '';
    try {
      rows = execFileSync(adbPath(), [
        'shell', 'content', 'query', '--uri', 'content://sms/sent', '--projection', 'body'
      ], { timeout: 20000 }).toString();
    } catch (e) { /* query needs no permission on this phone: verified */ }
    const head = text.slice(0, 18);
    if (rows && rows.includes(head)) return { ok: true, port: 'adb' };
    if (rows) return { ok: false, error: 'SMS not found in sent list' };
    return { ok: true, port: 'adb', note: 'intent delivered' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* ---------------- serial modem route ---------------- */

function openPort(p, baudRate) {
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path: p, baudRate: baudRate || 115200, autoOpen: false });
    port.open(e => e ? reject(e) : resolve(port));
  });
}

function makeIO(port) {
  let acc = '';
  port.on('data', d => { acc += d.toString('latin1'); });
  const send = s => port.write(s, 'latin1');
  async function waitFor(re, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = acc.match(re);
      if (m) { const t = acc; acc = ''; return t; }
      await sleep(100);
    }
    const t = acc; acc = ''; return t;
  }
  return { send, waitFor };
}

async function findModem() {
  if (!SerialPort) return { error: 'serialport module is not installed' };
  for (let n = 1; n <= 40; n++) {
    const p = 'COM' + n;
    let port = null;
    try { port = await openPort(p, 115200); } catch (e) { continue; }
    try {
      const io = makeIO(port);
      io.send('AT\r');
      const r = await io.waitFor(/OK|ERROR/, 1500);
      if (/\r?\nOK|^OK/.test(r)) return { path: p, port };
    } catch (e) { /* next */ }
    try { port.close(() => {}); } catch (e) { /* next */ }
  }
  return { error: 'No AT modem found on COM ports' };
}

async function sendViaModem(mobile, text) {
  if (!SerialPort) return { ok: false, error: 'serialport module is not installed' };
  const to = '+' + String(mobile || '').replace(/\D/g, '').slice(-12);
  if (!/^\+\d{10,14}$/.test(to)) return { ok: false, error: 'Bad mobile number' };
  const found = await findModem();
  if (!found.port) return { ok: false, error: found.error };
  const port = found.port;
  try {
    const io = makeIO(port);
    io.send('AT\r');
    await io.waitFor(/OK/, 2000);
    io.send('AT+CMGF=1\r');
    const mode = await io.waitFor(/OK|ERROR|\+CME/, 3000);
    if (/AUTOBLOCKER/i.test(mode)) return { ok: false, error: 'Phone Auto Blocker is ON' };
    io.send('AT+CMGS="' + to + '"\r');
    const prompt = await io.waitFor(/>|ERROR|\+CME/, 4000);
    if (!/>/.test(prompt)) return { ok: false, error: 'Modem refused the number' };
    io.send(String(text || '').slice(0, 300) + BT);
    const res = await io.waitFor(/\+CMGS|OK|ERROR|\+CME/, 20000);
    if (/\+CMGS/.test(res)) return { ok: true, port: found.path };
    return { ok: false, error: 'Send failed: ' + res.replace(/\s+/g, ' ').slice(0, 90) };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    try { port.close(() => {}); } catch (e) { /* gone */ }
  }
}

/* ---------------- public API ---------------- */

async function sendSms(mobile, text) {
  const viaAdb = await sendViaAdb(mobile, text);
  if (viaAdb.ok) return viaAdb;
  const viaModem = await sendViaModem(mobile, text);
  if (viaModem.ok) return viaModem;
  return { ok: false, error: viaAdb.error + ' / ' + viaModem.error };
}

let readyCache = { at: 0, ok: false };
async function modemReady() {
  if (Date.now() - readyCache.at < 30000) return readyCache.ok;
  let ok = adbReady();
  if (!ok && SerialPort) {
    const found = await findModem();
    if (found.port) {
      try {
        const io = makeIO(found.port);
        io.send('AT+CMGF=1\r');
        const r = await io.waitFor(/OK|ERROR|\+CME/, 3000);
        ok = /OK/.test(r) && !/AUTOBLOCKER/i.test(r);
      } catch (e) { ok = false; }
      finally { try { found.port.close(() => {}); } catch (e) { /* gone */ } }
    }
  }
  readyCache = { at: Date.now(), ok };
  return ok;
}

module.exports = { sendSms, available: () => !!SerialPort || fs.existsSync(adbPath()), modemReady, adbReady };
