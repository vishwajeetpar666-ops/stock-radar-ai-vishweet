/* ====================================================================
   STOCK RADAR — SECURITY DASHBOARD CORE (v260)

   Pure aggregation/scoring for the full-screen Security Dashboard.
   It turns the existing owner-only endpoint payloads (security status,
   audit chain verification, alert stats, DR status, sessions) into one
   deterministic posture score + checklist. No DOM, no fetch, no secrets.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SecurityDashCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d == null ? 0 : d); }

  /* input:
     {
       status:  SEC.status(full) payload or null,
       chain:   /api/security/audit-chain payload or null,
       alerts:  /api/security/alerts payload {stats} or null,
       dr:      /api/autonomous/dr/status payload or null,
       sessions:/api/security/sessions payload or null
     }
     Returns { score, grade, headline, worst, checks:[{id,label,state,detail,weight}] }. */
  function scoreDashboard(input) {
    var i = input || {};
    var st = i.status && i.status.ok ? i.status : null;
    var chain = i.chain && i.chain.ok ? i.chain : (i.chain || null);
    var alertsStats = (i.alerts && i.alerts.stats) || null;
    var dr = i.dr && i.dr.ok !== false ? i.dr : null;
    var sessions = i.sessions && Array.isArray(i.sessions.sessions) ? i.sessions.sessions : null;

    var checks = [];
    function add(id, label, state, detail, weight) {
      checks.push({ id: id, label: label, state: state || 'unknown', detail: String(detail || ''), weight: weight || 0 });
    }

    /* 1. Auto-Safe / trading isolation */
    if (st) {
      if (st.safeMode && st.safeMode.active) {
        add('safemode', 'Auto-Safe Mode', 'warn',
          'ACTIVE — sensitive trading is paused' + (st.safeMode.reason ? ' · ' + st.safeMode.reason : '') + '. Clear it after reviewing.', 16);
      } else add('safemode', 'Auto-Safe Mode', 'good', 'Off — normal operation; it arms automatically on attacks.', 6);
    } else add('safemode', 'Auto-Safe Mode', 'unknown', 'Security status unavailable (owner login required).', 2);

    /* 2. File integrity */
    if (st && st.integrity) {
      if (st.integrity.compromised || st.integrity.ok === false)
        add('integrity', 'File integrity monitor', 'bad', 'Unauthorized change detected: ' + ((st.integrity.changed || []).join(', ') || 'critical file') + '. Verify the deploy, then acknowledge.', 18);
      else add('integrity', 'File integrity monitor', 'good', 'Baseline matches · ' + num(st.integrity.files) + ' critical files watched.', 8);
    } else add('integrity', 'File integrity monitor', 'unknown', 'No integrity report.', 2);

    /* 3. Tamper-evident audit chain */
    var chainOk = chain && chain.ok;
    if (chain) {
      add('auditChain', 'Tamper-evident audit chain', chainOk ? 'good' : 'bad',
        chainOk ? 'Intact · ' + num(chain.count) + ' chained entries.' : 'BROKEN at #' + num(chain.brokenAt, -1) + ' — audit log may be tampered.', chainOk ? 7 : 16);
    } else if (st && st.auditChain) {
      add('auditChain', 'Tamper-evident audit chain', st.auditChain.ok ? 'good' : 'bad',
        st.auditChain.ok ? 'Intact · ' + num(st.auditChain.count) + ' entries.' : 'Chain verification failed.', st.auditChain.ok ? 7 : 16);
    } else add('auditChain', 'Tamper-evident audit chain', 'unknown', 'Chain not verified.', 2);

    /* 4. Adaptive Defense AI */
    if (st && st.defense) {
      var d = st.defense;
      var lvl = String(d.level || 'normal');
      if (lvl === 'lockdown' || d.lockdown) add('defense', 'Adaptive Defense AI', 'bad', 'LOCKDOWN — coordinated attack pattern; automatic bans active.', 14);
      else if (lvl === 'defense') add('defense', 'Adaptive Defense AI', 'warn', 'DEFENSE level — repeat attacker escalation active.', 8);
      else if (lvl === 'watch') add('defense', 'Adaptive Defense AI', 'warn', 'WATCH — suspicious activity being tracked.', 5);
      else add('defense', 'Adaptive Defense AI', 'good', 'Normal · blocked ' + num(d.totals && d.totals.blocked) + ' · bans ' + num(d.activeBans) + ' · evasions learned ' + num(d.totals && d.totals.evasions) + '.', 7);
    } else add('defense', 'Adaptive Defense AI', 'unknown', 'Defense state unavailable.', 2);

    /* 5. Threat score */
    if (st) {
      var ts = num(st.threatScore), th = num(st.threshold, 60);
      if (ts >= th) add('threat', 'Threat score', 'bad', ts + ' / threshold ' + th + ' — Auto-Safe should be armed.', 10);
      else if (ts >= th * 0.55) add('threat', 'Threat score', 'warn', ts + ' / ' + th + ' elevated.', 5);
      else add('threat', 'Threat score', 'good', ts + ' / ' + th + ' low.', 4);
    }

    /* 6. Security incidents / alerts in last 24h */
    if (alertsStats) {
      var crit = num(alertsStats.critical), last24 = num(alertsStats.last24h), emailed = num(alertsStats.emailed);
      if (crit > 0) add('alerts24', 'Critical alerts (stored)', 'warn', crit + ' critical · ' + last24 + ' total in 24h · ' + emailed + ' emailed. Review the Alerts list.', 8);
      else if (last24 > 0) add('alerts24', 'Security alerts (24h)', 'good', last24 + ' incident(s), none critical · ' + emailed + ' email(s) sent.', 3);
      else add('alerts24', 'Security alerts (24h)', 'good', 'No security incidents in the last 24h.', 3);
    } else add('alerts24', 'Security alerts (24h)', 'unknown', 'Alerts unavailable.', 1);

    /* 7. Active sessions */
    if (sessions) {
      add('sessions', 'Active owner sessions', sessions.length <= 4 ? 'good' : 'warn',
        sessions.length + ' active session(s) · idle/absolute expiry + UA/IP fingerprint binding.', sessions.length <= 4 ? 3 : 5);
    } else add('sessions', 'Active owner sessions', 'unknown', 'Session list unavailable.', 1);

    /* 8. DR drill */
    if (dr) {
      if (dr.lastDrillOk === true) add('drDrill', 'Disaster-recovery drill', 'good', 'Last backup→wipe→restore drill PASSED' + (dr.lastDrillAt ? ' · ' + new Date(dr.lastDrillAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : '') + '.', 8);
      else if (dr.lastDrillOk === false) add('drDrill', 'Disaster-recovery drill', 'bad', 'Last DR drill FAILED — run a new drill and review.', 12);
      else add('drDrill', 'Disaster-recovery drill', 'warn', 'Drill not run yet — run one from the Cloud & DR card.', 4);

      add('drBackup', 'Encrypted backups', num(dr.backups) > 0 ? 'good' : 'warn',
        num(dr.backups) + ' encrypted archive(s) · offsite ' + ((dr.offsite && (dr.offsite.github || dr.offsite.generic)) ? 'configured' : 'local-only (set an offsite target for total-loss protection)') + '.',
        num(dr.backups) > 0 ? 4 : 6);
    } else {
      add('drDrill', 'Disaster recovery', 'unknown', 'Cloud & DR status unavailable.', 1);
    }

    /* 9. Static protection layers */
    add('layers', 'Protection layers', 'good', st && Array.isArray(st.layers) ? st.layers.length + ' active layers (headers, CSRF, rate-limit, signatures, MFA, vault, audit…).' : 'CSP/HSTS, CSRF, rate limiting, signatures, MFA, vault, audit.', 4);

    /* score: weighted penalty model */
    var penalty = 0, maxPenalty = 0, worst = 'good';
    var rank = { good: 0, unknown: 1, warn: 2, bad: 3 };
    checks.forEach(function (c) {
      maxPenalty += c.weight;
      if (c.state === 'bad') penalty += c.weight;
      else if (c.state === 'warn') penalty += c.weight * 0.45;
      else if (c.state === 'unknown') penalty += c.weight * 0.6;
      if (rank[c.state] > rank[worst]) worst = c.state;
    });
    var score = Math.max(0, Math.min(100, Math.round(100 - (maxPenalty ? (penalty / maxPenalty) * 100 : 0))));
    var grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';
    var headline = worst === 'bad' ? 'Action required — a critical protection check is failing.'
      : worst === 'warn' ? 'Protected, but some items need review.'
      : 'All security systems normal.';

    var counts = { good: 0, warn: 0, bad: 0, unknown: 0 };
    checks.forEach(function (c) { counts[c.state] = (counts[c.state] || 0) + 1; });

    return { ok: true, version: VERSION, score: score, grade: grade, headline: headline, worst: worst, counts: counts, checks: checks, at: Date.now() };
  }

  return { VERSION: VERSION, scoreDashboard: scoreDashboard };
});
