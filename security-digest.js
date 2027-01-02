/* ====================================================================
   STOCK RADAR — SECURITY DAILY DIGEST BUILDER (v263)

   Pure formatting + schedule-decision logic for the owner's daily
   security email. The server gathers live data and calls buildDigest;
   this module never performs I/O or sends mail.

   The digest is an honest summary: posture score, blocks/bans/incidents,
   correlated campaigns, canary state, disaster-recovery readiness and
   the top actionable checks. It does NOT claim the system is unhackable.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SecurityDigest = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';
  var DAY_MS = 86400000;

  function pad(n) { return String(n).padStart(2, '0'); }

  /* Asia/Kolkata calendar day key (IST = UTC+5:30, no DST). */
  function istParts(ts) {
    var d = new Date((ts || Date.now()) + 5.5 * 3600000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes() };
  }
  function dayKey(ts) {
    var p = istParts(ts);
    return p.y + '-' + pad(p.m) + '-' + pad(p.day);
  }
  function istDateLabel(ts) {
    var p = istParts(ts);
    return pad(p.day) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.m - 1] + ' ' + p.y + ' · ' + pad(p.h) + ':' + pad(p.min) + ' IST';
  }

  /* Once per IST day at/after `hour` (default 09:00). */
  function due(lastDayKey, now, hour) {
    var h = Number(hour); if (!isFinite(h) || h < 0 || h > 23) h = 9;
    var p = istParts(now);
    if (p.h < h) return false;
    return lastDayKey !== dayKey(now);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function sevColor(s) {
    return s === 'critical' ? '#b91c1c' : s === 'high' ? '#dc2626' : s === 'medium' ? '#b45309' : '#15803d';
  }

  /* model:
     { now, score:{score,grade,headline,checks,counts}, status:{...},
       alerts:[...24h], campaigns:[...], canary:{...}, dr:{...} } */
  function buildDigest(model) {
    model = model || {};
    var now = model.now || Date.now();
    var sc = model.score || { score: 0, grade: '?', headline: 'Posture unavailable', checks: [], counts: {} };
    var st = model.status || {};
    var alerts = Array.isArray(model.alerts) ? model.alerts : [];
    var campaigns = Array.isArray(model.campaigns) ? model.campaigns : [];
    var canary = model.canary || null;
    var dr = model.dr || null;

    var critAlerts = alerts.filter(function (a) { return a.severity === 'critical' || a.severity === 'high'; });
    var topAlerts = alerts.slice(0, 5);
    var topCampaigns = campaigns.slice(0, 3);
    var actionChecks = (sc.checks || []).filter(function (c) { return c.state === 'bad' || c.state === 'warn'; }).slice(0, 4);
    var scoreColor = sc.score >= 85 ? '#15803d' : sc.score >= 70 ? '#b45309' : '#b91c1c';

    var subject = '🛡 Stock Radar Security Digest · ' + dayKey(now) + ' · Score ' + sc.score + '/100 (' + sc.grade + ')';

    /* ---------- plain text ---------- */
    var t = [];
    t.push('STOCK RADAR AI — SECURITY DAILY DIGEST');
    t.push(istDateLabel(now));
    t.push('='.repeat(52));
    t.push('POSTURE: ' + sc.score + '/100  GRADE ' + sc.grade + ' — ' + sc.headline);
    t.push('');
    t.push('LAST 24 HOURS');
    t.push('  Blocked requests : ' + (st.blockedRequests || 0));
    t.push('  Banned IPs       : ' + (st.bannedIps || 0));
    t.push('  Incidents logged : ' + (st.incidents || 0));
    t.push('  Alerts (crit/high): ' + critAlerts.length + ' / total ' + alerts.length);
    t.push('  Attack campaigns : ' + campaigns.length);
    t.push('  Auto-Safe        : ' + ((st.safeMode && st.safeMode.active) ? 'ACTIVE — ' + (st.safeMode.reason || '') : 'off'));
    if (canary) {
      t.push('  Ransomware canary: ' + (canary.tripped ? 'TRIPPED 🚨 ' + (canary.signals || []).join('; ') : 'armed · ' + (canary.canaryFiles || 0) + ' decoys · ' + (canary.scans || 0) + ' scans'));
    }
    if (dr) {
      t.push('  DR drill         : ' + (dr.lastDrillOk === true ? 'PASSED' : dr.lastDrillOk === false ? 'FAILED' : 'not run'));
      t.push('  Encrypted backups: ' + (dr.backups || 0) + (dr.offsite && (dr.offsite.github || dr.offsite.generic) ? ' · offsite ON' : ' · local-only'));
    }
    t.push('');
    if (topCampaigns.length) {
      t.push('TOP THREAT CAMPAIGNS');
      topCampaigns.forEach(function (c) {
        t.push('  [' + String(c.severity).toUpperCase() + '] ' + c.kind + ' — score ' + c.score + ', ' + c.count + ' events, ' + c.ipCount + ' IP(s)');
        (c.evidence || []).slice(0, 2).forEach(function (e) { t.push('      · ' + String(e).slice(0, 160)); });
      });
      t.push('');
    }
    if (topAlerts.length) {
      t.push('LATEST SECURITY ALERTS');
      topAlerts.forEach(function (a) {
        t.push('  - [' + String(a.severity || '').toUpperCase() + '] ' + (a.title || a.type) + (a.ip ? ' (' + a.ip + ')' : '') + ' — ' + String(a.detail || '').slice(0, 140));
      });
      t.push('');
    }
    if (actionChecks.length) {
      t.push('RECOMMENDED ACTIONS');
      actionChecks.forEach(function (c) { t.push('  ! ' + c.label + ': ' + String(c.detail || '').slice(0, 180)); });
      t.push('');
    }
    t.push('Open the app → left rail 🛡 Security for the live dashboard, sessions,');
    t.push('audit chain, defense controls and disaster recovery.');
    t.push('');
    t.push('Layered security reduces risk; no system is 100% unhackable. This is an');
    t.push('automated status email from your own Stock Radar deployment.');
    var text = t.join('\n');

    /* ---------- simple inline-CSS HTML ---------- */
    function row(label, val, color) {
      return '<tr><td style="padding:6px 10px;color:#9fb2d8;font-size:13px;">' + label + '</td><td style="padding:6px 10px;font-weight:700;color:' + (color || '#e8eefc') + ';font-size:13px;text-align:right;">' + esc(val) + '</td></tr>';
    }
    var h = '';
    h += '<div style="background:#070c18;padding:22px;font-family:Segoe UI,Arial,sans-serif;color:#e8eefc;">';
    h += '<div style="max-width:680px;margin:0 auto;background:#0d1628;border:1px solid #22324f;border-radius:16px;overflow:hidden;">';
    h += '<div style="padding:20px 24px;background:linear-gradient(135deg,#0b2a4a,#101d38);"><div style="font-size:12px;letter-spacing:2px;color:#7dd3fc;font-weight:800;">STOCK RADAR AI</div><div style="font-size:21px;font-weight:800;margin-top:4px;">🛡 Security Daily Digest</div><div style="color:#9fb2d8;font-size:12px;margin-top:4px;">' + esc(istDateLabel(now)) + '</div></div>';
    h += '<div style="padding:20px 24px;">';
    h += '<div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;margin-bottom:16px;"><div style="font-size:40px;font-weight:900;color:' + scoreColor + ';line-height:1;">' + sc.score + '<span style="font-size:16px;color:#8ea2c8;">/100</span></div><div><div style="font-weight:800;font-size:15px;">Grade ' + esc(sc.grade) + '</div><div style="color:#c6d4f2;font-size:13px;">' + esc(sc.headline) + '</div></div></div>';
    h += '<table style="width:100%;border-collapse:collapse;background:#0c1629;border-radius:10px;overflow:hidden;">';
    h += row('Blocked requests', st.blockedRequests || 0);
    h += row('Banned IPs', st.bannedIps || 0);
    h += row('Incidents logged', st.incidents || 0);
    h += row('Alerts (crit/high / total)', critAlerts.length + ' / ' + alerts.length, critAlerts.length ? '#fca5a5' : '#86efac');
    h += row('Attack campaigns', campaigns.length, campaigns.length ? '#fcd34d' : '#86efac');
    h += row('Auto-Safe', (st.safeMode && st.safeMode.active) ? 'ACTIVE' : 'Off', (st.safeMode && st.safeMode.active) ? '#fca5a5' : '#86efac');
    if (canary) h += row('Ransomware canary', canary.tripped ? 'TRIPPED' : 'armed · ' + (canary.canaryFiles || 0) + ' decoys', canary.tripped ? '#fca5a5' : '#86efac');
    if (dr) h += row('DR drill / backups', (dr.lastDrillOk === true ? 'PASSED' : dr.lastDrillOk === false ? 'FAILED' : 'not run') + ' · ' + (dr.backups || 0) + ' backups' + (dr.offsite && (dr.offsite.github || dr.offsite.generic) ? ' · offsite' : ''), dr.lastDrillOk === false ? '#fca5a5' : '#c6d4f2');
    h += '</table>';

    if (topCampaigns.length) {
      h += '<h3 style="font-size:14px;margin:18px 0 8px;">🧨 Top threat campaigns</h3>';
      topCampaigns.forEach(function (c) {
        h += '<div style="border-left:3px solid ' + sevColor(c.severity) + ';background:#0c1629;border-radius:8px;padding:9px 12px;margin-bottom:7px;"><b style="font-size:13px;">' + esc(String(c.severity).toUpperCase()) + ' · ' + esc(c.kind) + '</b> <span style="color:#8ea2c8;font-size:11px;">score ' + esc(c.score) + ' · ' + esc(c.count) + ' events · ' + esc(c.ipCount) + ' IPs</span><div style="color:#aebfdf;font-size:12px;margin-top:3px;">' + esc((c.evidence || []).slice(0, 2).join(' — ')) + '</div></div>';
      });
    }
    if (topAlerts.length) {
      h += '<h3 style="font-size:14px;margin:18px 0 8px;">🚨 Latest alerts</h3>';
      topAlerts.forEach(function (a) {
        h += '<div style="font-size:12.5px;padding:7px 0;border-bottom:1px solid #16223b;"><span style="display:inline-block;background:' + sevColor(a.severity) + ';color:#fff;border-radius:5px;padding:1px 7px;font-size:10px;font-weight:800;margin-right:7px;">' + esc(String(a.severity || '').toUpperCase()) + '</span><b>' + esc(a.title || a.type) + '</b>' + (a.ip ? ' <span style="color:#8ea2c8;">' + esc(a.ip) + '</span>' : '') + '<div style="color:#9fb2d8;font-size:11.5px;margin-top:2px;">' + esc(String(a.detail || '').slice(0, 220)) + '</div></div>';
      });
    }
    if (actionChecks.length) {
      h += '<h3 style="font-size:14px;margin:18px 0 8px;">✅ Recommended actions</h3><ul style="margin:0;padding-left:18px;color:#c6d4f2;font-size:12.5px;line-height:1.6;">';
      actionChecks.forEach(function (c) { h += '<li><b>' + esc(c.label) + ':</b> ' + esc(String(c.detail || '').slice(0, 220)) + '</li>'; });
      h += '</ul>';
    }
    h += '<div style="margin-top:22px;padding-top:14px;border-top:1px solid #1c2a45;color:#7186ad;font-size:11px;line-height:1.6;">Open Stock Radar → left rail 🛡 <b>Security</b> for the live dashboard, sessions, audit chain, defense and disaster recovery.<br>Layered security reduces risk; no system is 100% unhackable. Automated email from your own Stock Radar deployment.</div>';
    h += '</div></div></div>';

    return { ok: true, subject: subject, text: text, html: h };
  }

  return { VERSION: VERSION, dayKey: dayKey, istDateLabel: istDateLabel, due: due, buildDigest: buildDigest, esc: esc };
});
