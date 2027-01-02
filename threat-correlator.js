/* ====================================================================
   STOCK RADAR — THREAT CAMPAIGN CORRELATOR (v261)

   The signature filter blocks single malicious requests. This module
   correlates the SECURITY EVENT STREAM into multi-signal campaigns:
     - ransomware / exploit-burst tooling pattern (traversal/cmd/injection
       burst + backup/secret file targeting)
     - data-theft / sensitive-file enumeration (.env, vault keys, backups,
       SQL dumps, archives, /data/)
     - credential stuffing / brute force (single or distributed IPs)
     - coordinated distributed scanning
     - high-volume single-source scanning

   IMPORTANT HONESTY: this correlates APPLICATION-LAYER events the server
   can see. It is not host-based ransomware detection (it cannot watch disk
   encryption on a PC/container). Findings are probabilistic campaign
   labels meant to prioritise the owner, not legal proof.

   Pure + deterministic (inject `now`). No I/O.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ThreatCorrelator = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';
  var WINDOW_MS = 30 * 60 * 1000;

  var RE_SENSITIVE_FILE = /(?:\.env\b|\.vault-key|\.drb\b|\.sql\b|\.zip\b|\.tar(?:\.gz)?\b|\.bak\b|backup|cred-?vault|secret|id_rsa|\.pem\b|wp-config|\.git\b|\/data\/|sessions\.json|kite\.json|upstox\.json|dr-config)/i;
  var RE_TRAVERSAL = /traversal|\.\.[\\/]|\.\.%2f|%2e%2e/i;
  var RE_CMD = /command[ _-]?injection|\bcmd\b|;?\s*(?:cat|wget|curl|nc|powershell|\/bin\/sh)\b|\$\([^)]*\)|`[^`]*`/i;
  var RE_SQLI = /sql\s*inject|union\s+select|sleep\s*\(|or\s+1=1|information_schema/i;
  var RE_XSS = /\bxss\b|<\s*script|onerror\s*=|javascript:/i;
  var RE_NOSQL_SSTI = /nosql|\$where|\$ne\b|ssti|template injection|\{\{/i;
  var RE_AUTH = /brute[_ -]?force|auth(?:entication)?\s*(?:fail|failure)|login\s*fail|otp.*(?:fail|invalid)|throttl/i;

  function num(v) { var x = Number(v); return isFinite(x) ? x : 0; }

  function normEvent(e) {
    e = e || {};
    return {
      ts: num(e.ts || e.at || e.time || Date.now()),
      type: String(e.type || 'INFO').toUpperCase().slice(0, 40),
      detail: String(e.detail || e.action || '').slice(0, 400),
      ip: String(e.ip || '').slice(0, 64)
    };
  }

  function categories(ev) {
    var t = ev.type + ' ' + ev.detail;
    var c = {
      traversal: RE_TRAVERSAL.test(t),
      cmd: RE_CMD.test(t),
      sqli: RE_SQLI.test(t),
      xss: RE_XSS.test(t),
      nosql: RE_NOSQL_SSTI.test(t),
      sensitiveFile: RE_SENSITIVE_FILE.test(t),
      auth: RE_AUTH.test(t) || ev.type === 'BRUTE_FORCE' || ev.type === 'BAN',
      brute: ev.type === 'BRUTE_FORCE' || ev.type === 'BAN'
    };
    c.exploit = c.traversal || c.cmd || c.sqli || c.xss || c.nosql;
    return c;
  }

  function pathsIn(detail) {
    var out = [];
    var m = String(detail || '').match(/\/[A-Za-z0-9_.\-/]{2,90}/g);
    if (m) m.forEach(function (p) { if (RE_SENSITIVE_FILE.test(p) && out.indexOf(p) < 0) out.push(p); });
    return out.slice(0, 8);
  }

  function campaign(id, kind, severity, ips, count, evidence, score) {
    return {
      id: id, kind: kind, severity: severity,
      ips: ips.slice(0, 12), ipCount: ips.length,
      count: count, evidence: evidence.slice(0, 8),
      score: score, at: Date.now()
    };
  }

  function correlate(rawEvents, opts) {
    opts = opts || {};
    var now = num(opts.now) || Date.now();
    var windowMs = num(opts.windowMs) || WINDOW_MS;
    var events = (Array.isArray(rawEvents) ? rawEvents : []).map(normEvent)
      /* ignore our own derived events so correlation cannot feed itself */
      .filter(function (e) { return e.type !== 'THREAT_CAMPAIGN'; })
      .filter(function (e) { return e.ts >= now - windowMs && e.ts <= now + 5000; });

    var byIp = new Map();
    var threatEvents = 0, distinctIps = new Set();
    var authIps = new Set(), bruteCount = 0;
    var sensitiveTargets = new Set();
    var integrityBreach = false;
    var safeOn = false;

    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      var cat = categories(ev);
      if (ev.type === 'INTEGRITY_BREACH') integrityBreach = true;
      if (ev.type === 'SAFE_MODE_ON') safeOn = true;
      if (/THREAT|BRUTE_FORCE|RATE_ANOMALY|HEADER_INJECTION|BAN|INTEGRITY_BREACH/.test(ev.type) || cat.exploit || cat.sensitiveFile) threatEvents++;
      if (ev.ip) { distinctIps.add(ev.ip); if (cat.auth) authIps.add(ev.ip); }
      if (cat.brute) bruteCount++;
      var pp = pathsIn(ev.detail);
      pp.forEach(function (p) { sensitiveTargets.add(p); });

      if (!ev.ip) continue;
      var b = byIp.get(ev.ip) || {
        ip: ev.ip, total: 0, threat: 0, exploit: 0, categories: new Set(),
        sensitive: 0, sensitivePaths: new Set(), brute: 0, ban: 0,
        first: ev.ts, last: ev.ts, examples: []
      };
      b.total++; b.last = ev.ts; b.first = Math.min(b.first, ev.ts);
      if (/THREAT|BRUTE_FORCE|RATE_ANOMALY|HEADER_INJECTION|BAN/.test(ev.type) || cat.exploit || cat.sensitiveFile) b.threat++;
      if (cat.exploit) { b.exploit++; ['traversal', 'cmd', 'sqli', 'xss', 'nosql'].forEach(function (k) { if (cat[k]) b.categories.add(k); }); }
      if (cat.sensitiveFile) {
        b.sensitive++;
        pathsIn(ev.detail).forEach(function (p) { b.sensitivePaths.add(p); });
        if (b.sensitivePaths.size === 0) b.sensitivePaths.add(ev.detail.slice(0, 60));
      }
      if (cat.brute) b.brute++;
      if (ev.type === 'BAN') b.ban++;
      if (b.examples.length < 3 && ev.detail) b.examples.push(ev.detail.slice(0, 120));
      byIp.set(ev.ip, b);
    }

    var campaigns = [];

    /* 0. Integrity breach — highest priority regardless of source */
    if (integrityBreach) {
      campaigns.push(campaign('integrity-breach', 'integrity-attack', 'critical', [], 1,
        ['A critical file hash changed at runtime — possible tamper/deploy or host compromise.', 'Auto-Safe was armed by the integrity monitor. Verify the latest deploy, then acknowledge in Security Center.'],
        95));
    }

    byIp.forEach(function (b) {
      var ips = [b.ip];
      /* 1. Ransomware / exploit-burst + targeting backups/secrets.
         Require MULTIPLE exploit techniques in a burst, or a very large
         exploitation burst that also probes backup/secret files — a
         single-category flood is left to the scanner rule. */
      var exploitKinds = b.categories.size;
      var multiTechniqueBurst = b.exploit >= 5 && exploitKinds >= 3;
      var burstWithTargets = b.exploit >= 8 && b.sensitive >= 1;
      if (multiTechniqueBurst || burstWithTargets) {
        campaigns.push(campaign('ransomware-tool:' + b.ip, 'ransomware', 'critical', ips, b.threat,
          [b.exploit + ' exploit-signature block(s) across ' + exploitKinds + ' technique(s): ' + Array.from(b.categories).join(', '),
           b.sensitive ? 'Backup/secret/data file targeting observed (' + b.sensitive + ' event(s)).' : 'Sustained exploitation burst.',
           'Pattern matches automated exploit/ransomware tooling probing for backup and credential files.',
           'Examples: ' + b.examples[0]],
          Math.min(98, 70 + b.exploit * 2 + b.sensitive * 3)));
      }
      /* 2. Data-theft / sensitive-file enumeration */
      else if (b.sensitivePaths.size >= 3 || (b.sensitive >= 4 && b.threat >= 4)) {
        campaigns.push(campaign('data-theft:' + b.ip, 'data-theft', 'high', ips, b.sensitive,
          ['Enumeration of sensitive/backup/credential paths: ' + Array.from(b.sensitivePaths).slice(0, 5).join(' , '),
           b.threat + ' security events from this IP in the window.'],
          Math.min(90, 55 + b.sensitive * 6 + b.sensitivePaths.size * 4)));
      }
      /* 3a. single-source credential brute force */
      if (b.brute >= 2 || b.ban >= 1 || (b.brute >= 1 && b.threat >= 6)) {
        campaigns.push(campaign('bruteforce:' + b.ip, 'credential-stuffing', 'high', ips, b.brute + b.ban,
          [b.brute + ' brute-force/throttle event(s), ' + b.ban + ' temporary ban(s).',
           'Repeated failed authentication / OTP attempts from one source.'],
          Math.min(88, 50 + (b.brute + b.ban) * 8)));
      }
      /* 5. heavy single-source scanner */
      if (b.threat >= 8 && !campaigns.some(function (c) { return c.ips.indexOf(b.ip) >= 0; })) {
        campaigns.push(campaign('scanner:' + b.ip, 'coordinated-scan', 'medium', ips, b.threat,
          [b.threat + ' blocked/suspicious requests in ' + Math.round(windowMs / 60000) + ' min.',
           'Categories: ' + Array.from(b.categories).join(', ') || 'signature scan'] ,
          Math.min(70, 35 + b.threat * 2)));
      }
    });

    /* 3b. distributed credential stuffing (many IPs, auth failures) */
    if (authIps.size >= 3 && bruteCount >= 3) {
      campaigns.push(campaign('dist-cred:' + Array.from(authIps).slice(0, 4).join(','), 'credential-stuffing', 'high',
        Array.from(authIps), bruteCount,
        [bruteCount + ' brute/auth events across ' + authIps.size + ' source IPs.', 'Possible distributed password/OTP spraying.'],
        Math.min(85, 50 + authIps.size * 6)));
    }

    /* 4. coordinated distributed scanning */
    var threatIps = [];
    byIp.forEach(function (b) { if (b.threat >= 1) threatIps.push(b.ip); });
    if (threatIps.length >= 4) {
      var already = campaigns.some(function (c) { return c.kind === 'coordinated-scan' && c.ipCount >= 4; });
      if (!already) campaigns.push(campaign('coord-scan:' + threatIps.slice(0, 4).join(','), 'coordinated-scan', 'high',
        threatIps, threatEvents,
        [threatIps.length + ' distinct IPs triggered security signatures in the window.', 'Matches coordinated scanning / botnet reconnaissance.'],
        Math.min(84, 45 + threatIps.length * 5)));
    }

    /* severity ordering */
    var order = { critical: 0, high: 1, medium: 2, low: 3 };
    campaigns.sort(function (a, b) { return (order[a.severity] - order[b.severity]) || (b.score - a.score); });

    return {
      ok: true, version: VERSION, at: now, windowMs: windowMs,
      totals: { events: events.length, threatEvents: threatEvents, distinctIps: distinctIps.size, bruteCount: bruteCount, sensitiveTargets: sensitiveTargets.size, integrityBreach: integrityBreach, autoSafe: safeOn },
      campaigns: campaigns,
      highest: campaigns[0] || null
    };
  }

  return { VERSION: VERSION, WINDOW_MS: WINDOW_MS, correlate: correlate, categories: categories, _pathsIn: pathsIn };
});
