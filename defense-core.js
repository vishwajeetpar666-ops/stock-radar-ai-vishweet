/* ====================================================================
   STOCK RADAR — ADAPTIVE CYBER DEFENSE CORE (v3.0)
   Pure, deterministic, fully unit-tested defense state machine.

   The HTTP layer (security.js) feeds it normalized attack events and
   enforces the returned decisions (IP bans / safe mode / lockdown).
   This module contains NO Express, NO fs, NO network — so every rule is
   testable and the brain can be reused by the UI / reports.

   Concepts:
   - Per-IP attacker reputation with STRIKES and learned signatures.
   - Escalating bans: repeat / evading attackers get longer blocks.
   - Distributed-attack detection across many IPs.
   - Defense levels: normal → watch → defense → lockdown.
   - Self-recovery decision (only after quiet period + integrity + audit
     chain are healthy; an integrity breach still needs owner ack).

   Not a claim of being unhackable — it raises cost, reacts fast, contains
   damage and recovers safely.
   ==================================================================== */
'use strict';

const LEVELS = ['normal', 'watch', 'defense', 'lockdown'];

/* Ban ladder by number of prior bans (0 = first offence). */
const BAN_LADDER_MS = [
  10 * 60 * 1000,      // 1st: 10 minutes
  60 * 60 * 1000,      // 2nd: 1 hour
  24 * 60 * 60 * 1000  // 3rd+: 24 hours
];
const WINDOW_MS = 5 * 60 * 1000;      // attack event window
const DISTRIBUTED_IPS = 4;            // distinct attacking IPs in window => coordinated
const EVASION_SIGS = 3;               // distinct signatures => evasion behaviour
const QUIET_MS = 3 * 60 * 1000;       // no threats for 3 min before auto recovery
const WATCH_SCORE = 6;
const DEFENSE_SCORE = 12;
const LOCKDOWN_SCORE = 30;

function createState() {
  return {
    version: 3,
    level: 'normal',
    since: 0,
    lastThreatAt: 0,
    attackers: {},   // ip -> attacker record
    events: [],      // sliding window of {ts, ip, sig, weight}
    totals: { events: 0, blocked: 0, bans: 0, evasions: 0, recoveries: 0, lockdowns: 0 },
    recovery: { state: 'idle', at: 0, reason: '' }
  };
}

function banDurationFor(priorBans) {
  const i = Math.max(0, Math.min(BAN_LADDER_MS.length - 1, Number(priorBans) || 0));
  return BAN_LADDER_MS[i];
}

function getAttacker(state, ip) {
  if (!state.attackers[ip]) {
    state.attackers[ip] = {
      ip: ip, strikes: 0, weight: 0, firstAt: 0, lastAt: 0,
      sigs: {}, distinctSigs: 0, bans: 0, banUntil: 0, lastBanMs: 0, evasions: 0
    };
  }
  return state.attackers[ip];
}

function isBanned(a, now) { return !!(a && a.banUntil && a.banUntil > now); }

/* Remove events/attackers older than the reputation horizon (24h). */
function prune(state, now) {
  const horizon = 24 * 3600 * 1000;
  state.events = (state.events || []).filter(e => now - e.ts <= WINDOW_MS);
  Object.keys(state.attackers).forEach(ip => {
    const a = state.attackers[ip];
    if (a.banUntil && a.banUntil < now) a.banUntil = 0;
    if (!a.banUntil && (!a.lastAt || now - a.lastAt > horizon)) delete state.attackers[ip];
  });
}

function distinctAttackIpsInWindow(state, now) {
  const set = new Set();
  (state.events || []).forEach(e => { if (now - e.ts <= WINDOW_MS) set.add(e.ip); });
  return set.size;
}

/* Feed one normalized security event.
   ev = { ip, sig (signature name), weight, blocked, now }
   Returns a decision the HTTP layer enforces. */
function observe(state, ev) {
  const now = ev.now || Date.now();
  prune(state, now);
  const ip = String(ev.ip || 'unknown').slice(0, 64);
  const sig = String(ev.sig || 'GENERIC').slice(0, 48);
  const weight = Math.max(1, Number(ev.weight) || 1);

  state.totals.events++;
  if (ev.blocked !== false) state.totals.blocked++;
  state.lastThreatAt = now;

  state.events.push({ ts: now, ip: ip, sig: sig, weight: weight });
  if (state.events.length > 500) state.events.splice(0, state.events.length - 500);

  const a = getAttacker(state, ip);
  if (!a.firstAt) a.firstAt = now;
  a.lastAt = now;
  a.strikes += 1;
  a.weight += weight;
  if (!a.sigs[sig]) { a.sigs[sig] = 0; a.distinctSigs++; }
  a.sigs[sig]++;

  const reasons = [];
  let banMs = 0;

  /* Adaptive evasion: rotating attack signatures or returning after a ban
     marks a smarter attacker and escalates the response. */
  const evading = a.distinctSigs >= EVASION_SIGS;
  if (evading && a.evasions === 0) {
    a.evasions++;
    state.totals.evasions++;
    reasons.push('signature rotation / evasion pattern (' + a.distinctSigs + ' distinct)');
  }
  /* Ban thresholds: 3 blocked strikes from one IP in the window, OR an
     evading attacker with 2 strikes, OR a repeat offender already banned
     once (escalate immediately on a fresh strike after expiry). */
  const recentStrikes = state.events.filter(e => e.ip === ip && now - e.ts <= WINDOW_MS).length;
  const shouldBan = recentStrikes >= 3 || (evading && recentStrikes >= 2) ||
    (a.bans > 0 && !isBanned(a, now) && recentStrikes >= 1 && now - a.lastAt < WINDOW_MS && a.strikes > a.bans * 3);

  if (shouldBan && !isBanned(a, now)) {
    banMs = banDurationFor(a.bans);
    a.bans++;
    a.lastBanMs = banMs;
    a.banUntil = now + banMs;
    state.totals.bans++;
    reasons.push('escalating ban #' + a.bans + ' for ' + Math.round(banMs / 60000) + ' min (' + recentStrikes + ' strikes)');
  } else if (isBanned(a, now)) {
    reasons.push('IP already banned');
  }

  /* Global defense level from threat pressure + coordinated attacks. */
  const distributed = distinctAttackIpsInWindow(state, now) >= DISTRIBUTED_IPS;
  if (distributed) reasons.push('coordinated/distributed attack (' + distinctAttackIpsInWindow(state, now) + ' IPs)');

  const pressure = Math.min(60, (state._pressure || 0)); // security.js owns live score; passed via setPressure
  const level = computeLevel(pressure, distributed, state);
  const prevLevel = state.level;
  if (level !== prevLevel) {
    state.level = level;
    if (level === 'lockdown') { state.lockdown = true; state.totals.lockdowns++; }
    if (level === 'normal') { state.lockdown = false; }
    if (level !== 'normal' && !state.since) state.since = now;
    if (level === 'normal') state.since = 0;
  }
  if (level !== 'normal' && !state.since) state.since = now;

  return {
    level: level,
    lockdown: level === 'lockdown',
    ban: banMs > 0,
    banMs: banMs,
    banUntil: a.banUntil || 0,
    attacker: summarizeAttacker(a),
    distributed: distributed,
    reasons: reasons
  };
}

/* security.js feeds its decayed global threat score here. */
function setPressure(state, score, now) {
  state._pressure = Math.max(0, Number(score) || 0);
  const distributed = distinctAttackIpsInWindow(state, now || Date.now()) >= DISTRIBUTED_IPS;
  const level = computeLevel(state._pressure, distributed, state);
  if (level !== state.level) {
    state.level = level;
    if (level === 'lockdown') { state.lockdown = true; state.totals.lockdowns++; }
    if (level === 'normal') { state.lockdown = false; state.since = 0; }
    else if (!state.since) state.since = now || Date.now();
  }
  return level;
}

function computeLevel(pressure, distributed, state) {
  if (distributed || pressure >= LOCKDOWN_SCORE) return 'lockdown';
  if (pressure >= DEFENSE_SCORE) return 'defense';
  if (pressure >= WATCH_SCORE) return 'watch';
  // keep an elevated level while an active ban exists
  const now = Date.now();
  const anyBan = Object.keys(state.attackers || {}).some(ip => isBanned(state.attackers[ip], now));
  if (anyBan && pressure >= WATCH_SCORE) return 'watch';
  return 'normal';
}

/* Self-recovery decision.
   cond = { quietMs, integrityOk, chainOk, ownerAck, now } */
function recoveryDecision(state, cond) {
  const now = cond.now || Date.now();
  const quiet = Number(cond.quietMs) || QUIET_MS;
  const sinceThreat = state.lastThreatAt ? now - state.lastThreatAt : Infinity;
  const quietEnough = sinceThreat >= quiet;
  if (state.level === 'normal') return { recover: false, to: 'normal', reasons: ['already normal'] };
  if (cond.integrityOk === false) return { recover: false, to: state.level, reasons: ['code integrity breach — owner acknowledgement required'] };
  if (cond.chainOk === false) return { recover: false, to: state.level, reasons: ['audit chain verification failed'] };
  if (!quietEnough) return { recover: false, to: state.level, reasons: ['threat activity within quiet window (' + Math.round((quiet - sinceThreat) / 1000) + 's left)'] };
  if (cond.ownerAck) return { recover: true, to: 'normal', reasons: ['owner-forced recovery after checks'] };
  /* automatic: defense/lockdown step down to watch first, then normal on next clean tick */
  if (state.level === 'lockdown') return { recover: true, to: 'defense', reasons: ['quiet + healthy: lockdown → defense'] };
  if (state.level === 'defense') return { recover: true, to: 'watch', reasons: ['quiet + integrity/chain healthy: defense → watch'] };
  return { recover: true, to: 'normal', reasons: ['watch period clean: → normal'] };
}

function summarizeAttacker(a) {
  return {
    ip: a.ip, strikes: a.strikes, distinctSigs: a.distinctSigs,
    bans: a.bans, banUntil: a.banUntil || 0, evasions: a.evasions || 0,
    lastAt: a.lastAt
  };
}

function summarize(state) {
  const now = Date.now();
  const attackers = Object.keys(state.attackers || {}).map(ip => summarizeAttacker(state.attackers[ip]))
    .sort((x, y) => (y.lastAt || 0) - (x.lastAt || 0));
  const banned = attackers.filter(a => a.banUntil > now).length;
  return {
    level: state.level,
    lockdown: !!state.lockdown,
    since: state.since || 0,
    lastThreatAt: state.lastThreatAt || 0,
    activeBans: banned,
    knownAttackers: attackers.length,
    totals: state.totals,
    attackers: attackers.slice(0, 12),
    recovery: state.recovery || { state: 'idle' }
  };
}

function maskIp(ip) {
  const s = String(ip || '');
  if (s.indexOf('.') >= 0) { const p = s.split('.'); return p.length === 4 ? p[0] + '.' + p[1] + '.*.*' : s; }
  if (s.indexOf(':') >= 0) return s.split(':').slice(0, 3).join(':') + '::****';
  return s ? s.slice(0, 4) + '***' : 'unknown';
}

module.exports = {
  LEVELS, BAN_LADDER_MS, WINDOW_MS, DISTRIBUTED_IPS, QUIET_MS,
  WATCH_SCORE, DEFENSE_SCORE, LOCKDOWN_SCORE,
  createState, banDurationFor, observe, setPressure, recoveryDecision,
  summarize, summarizeAttacker, isBanned, prune, maskIp, distinctAttackIpsInWindow
};
