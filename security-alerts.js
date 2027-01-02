/* ====================================================================
   STOCK RADAR — SECURITY INCIDENT ALERTS (v256)

   The Security/Defense layers detect attacks and activate Auto-Safe.
   This module makes sure the OWNER is actually NOTIFIED for serious
   incidents, without flooding the inbox:
     - severity map (critical/high/medium)
     - per type+IP throttling (default 15 min)
     - append-only-ish capped JSON store (data/security-alerts.json, 0600)
     - pluggable sender: server wires it to MAILER.sendMail (which itself
       uses cloud email APIs or the owner's PC relay queue)
     - never throws into the request path

   It does NOT delete data or change trading state — notification only.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = process.env.SECURITY_ALERTS_FILE || path.join(__dirname, 'data', 'security-alerts.json');
const MAX_ALERTS = 200;
const DEFAULT_THROTTLE_MS = 15 * 60 * 1000;

/* Audit/security event type -> alert severity. Only these create alerts. */
const SEVERITY = {
  SAFE_MODE_ON: 'critical',
  LOCKDOWN: 'critical',
  DEFENSE_LOCKDOWN: 'critical',
  DEFENSE_RECOVERY: 'medium',
  BRUTE_FORCE: 'high',
  RATE_ANOMALY: 'high',
  HEADER_INJECTION: 'high',
  XSS: 'high',
  SQLI: 'high',
  PATH_TRAVERSAL: 'high',
  MALWARE: 'critical',
  RANSOM: 'critical',
  DATA_THEFT: 'critical',
  INTEGRITY_FAIL: 'critical',
  AUDIT_CHAIN_FAIL: 'critical',
  SESSION_REVOKE: 'medium',
  LOGIN_FAILED: 'medium',
  UNAUTHORIZED_API: 'medium',
  /* DR / ops */
  DR_RESTORE: 'high',
  DR_DRILL_FAILED: 'medium',
  BACKUP_FAILED: 'medium',
  DEPLOY_ROLLBACK: 'high',
  OFFSITE_BACKUP_FAILED: 'low'
};
const EMAIL_LEVELS = { critical: true, high: true, medium: false, low: false };

let state = { alerts: [], throttle: {} };
let sender = null;
let ownerEmail = '';

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (j && Array.isArray(j.alerts)) state = { alerts: j.alerts.slice(-MAX_ALERTS), throttle: (j.throttle && typeof j.throttle === 'object') ? j.throttle : {} };
  } catch (e) { state = { alerts: [], throttle: {} }; }
}
load();

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    try { fs.renameSync(tmp, FILE); } catch (e) { fs.writeFileSync(FILE, JSON.stringify(state, null, 2), { mode: 0o600 }); }
  } catch (e) { /* read-only disk: alerts stay in memory */ }
}

function setSender(fn, email) {
  if (typeof fn === 'function') sender = fn;
  if (email) ownerEmail = String(email);
}

function istStamp(ts) {
  try { return new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST'; }
  catch (e) { return new Date(ts).toISOString(); }
}

function shouldEmail(severity) { return !!EMAIL_LEVELS[severity]; }

/* record({type,title,detail,ip,severity,forceEmail}) -> alert row (or null when throttled) */
function record(ev) {
  ev = ev || {};
  const type = String(ev.type || 'SECURITY').slice(0, 40);
  const severity = String(ev.severity || SEVERITY[type] || 'medium').toLowerCase();
  const key = type + '|' + String(ev.ip || '').slice(0, 64);
  const now = Date.now();
  const win = Number(ev.throttleMs) || DEFAULT_THROTTLE_MS;
  const last = Number(state.throttle[key]) || 0;
  if (!ev.force && last && now - last < win) {
    /* still update the latest matching alert's count */
    for (let i = state.alerts.length - 1; i >= 0; i--) {
      if (state.alerts[i].type === type && state.alerts[i].ip === (ev.ip || '')) {
        state.alerts[i].count = (state.alerts[i].count || 1) + 1;
        state.alerts[i].lastAt = now;
        save();
        return null;
      }
    }
    return null;
  }
  state.throttle[key] = now;
  /* prune old throttle keys */
  try {
    Object.keys(state.throttle).forEach(k => { if (now - Number(state.throttle[k]) > 24 * 3600 * 1000) delete state.throttle[k]; });
  } catch (e) {}
  const alert = {
    id: 'AL' + now.toString(36) + crypto.randomBytes(2).toString('hex'),
    at: now, time: istStamp(now), type, severity,
    title: String(ev.title || type).slice(0, 160),
    detail: String(ev.detail || '').slice(0, 500),
    ip: String(ev.ip || '').slice(0, 64),
    count: 1, emailed: false, mailError: ''
  };
  state.alerts.push(alert);
  if (state.alerts.length > MAX_ALERTS) state.alerts.splice(0, state.alerts.length - MAX_ALERTS);
  save();

  if ((ev.forceEmail || shouldEmail(severity)) && sender && ownerEmail) {
    const subject = '🚨 Stock Radar Security Alert: ' + alert.title.slice(0, 90);
    const text =
      'STOCK RADAR AI — SECURITY INCIDENT ALERT\n' +
      '======================================\n' +
      'Severity : ' + severity.toUpperCase() + '\n' +
      'Type     : ' + type + '\n' +
      'When     : ' + alert.time + '\n' +
      (alert.ip ? 'Source IP: ' + alert.ip + '\n' : '') +
      'Event    : ' + alert.title + '\n\n' +
      alert.detail + '\n\n' +
      'The platform\'s Auto-Safe / Defense AI handles blocking automatically.\n' +
      'Open the app → Settings → 🛡 Security Center to review sessions, audit log and containment.\n' +
      'If this was NOT you, revoke sessions immediately and change the owner password/keys.\n\n' +
      '— Stock Radar Security Monitor';
    Promise.resolve()
      .then(() => sender({ to: ownerEmail, subject, text }))
      .then(() => { alert.emailed = true; save(); })
      .catch(e => { alert.mailError = String((e && e.message) || e).slice(0, 180); save(); });
  }
  return alert;
}

function list(limit) {
  const n = Math.max(1, Math.min(MAX_ALERTS, Number(limit) || 50));
  return state.alerts.slice(-n).reverse();
}
function stats() {
  const now = Date.now();
  const day = now - 24 * 3600 * 1000;
  const a = state.alerts;
  return {
    total: a.length,
    last24h: a.filter(x => x.at >= day).length,
    critical: a.filter(x => x.severity === 'critical').length,
    high: a.filter(x => x.severity === 'high').length,
    emailed: a.filter(x => x.emailed).length,
    lastAt: a.length ? a[a.length - 1].at : 0
  };
}
function _reset() { state = { alerts: [], throttle: {} }; try { fs.rmSync(FILE, { force: true }); } catch (e) {} }

module.exports = { record, list, stats, setSender, SEVERITY, FILE, _reset, istStamp };
