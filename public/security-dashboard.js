/* ====================================================================
   STOCK RADAR — SECURITY DASHBOARD UI (v260)
   Full-screen owner dashboard aggregating the existing security,
   defense, session, audit-chain, incident-alert and DR endpoints.
   Read-mostly; every action calls an already owner-protected route.
   Pure scoring lives in security-dash-core.js (unit tested).
   ==================================================================== */
'use strict';
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  var Core = window.SecurityDashCore || (typeof SecurityDashCore !== 'undefined' ? SecurityDashCore : null);
  var open = false, timer = null, data = null, busy = false;

  function apiBase() { try { return (typeof API_BASE !== 'undefined' && API_BASE) || ''; } catch (e) { return ''; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(ts) { try { return ts ? new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '—'; } catch (e) { return '—'; } }
  function api(path, opts) {
    return fetch(apiBase() + path, Object.assign({ cache: 'no-store', headers: { 'Content-Type': 'application/json' } }, opts || {}))
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, ok: r.ok, j: j }; }); });
  }
  function toast(msg, bad) {
    var t = document.getElementById('sdToast');
    if (!t) return;
    t.textContent = msg; t.style.borderColor = bad ? '#ef4444' : '#22c55e'; t.style.opacity = '1';
    clearTimeout(t._h); t._h = setTimeout(function () { t.style.opacity = '0'; }, 3200);
  }

  var CSS = '' +
  '.sd-overlay{position:fixed;inset:0;z-index:10000;background:rgba(4,8,18,.82);backdrop-filter:blur(8px);display:none;overflow:auto;padding:18px 14px 60px;}' +
  '.sd-overlay.on{display:block;}' +
  '.sd-wrap{max-width:1120px;margin:0 auto;background:linear-gradient(180deg,#0d1628,#0a1120);border:1px solid #22324f;border-radius:18px;box-shadow:0 30px 90px rgba(0,0,0,.6);color:#e8eefc;font:13px/1.5 Segoe UI,system-ui,sans-serif;}' +
  '.sd-head{display:flex;align-items:center;gap:12px;padding:16px 20px;border-bottom:1px solid #1c2a45;position:sticky;top:0;background:rgba(13,22,40,.96);border-radius:18px 18px 0 0;z-index:2;}' +
  '.sd-head h2{margin:0;font-size:17px;letter-spacing:.3px;}.sd-head .sub{color:#8ea2c8;font-size:11px;margin-top:2px;}' +
  '.sd-x{margin-left:auto;width:36px;height:36px;border-radius:10px;border:1px solid #263756;background:#121d33;color:#cdd9f2;font-size:18px;cursor:pointer;}' +
  '.sd-body{padding:18px 20px;}' +
  '.sd-hero{display:flex;gap:20px;align-items:center;flex-wrap:wrap;margin-bottom:16px;}' +
  '.sd-ring{width:118px;height:118px;border-radius:50%;display:grid;place-items:center;flex:0 0 auto;}' +
  '.sd-ring .in{width:92px;height:92px;border-radius:50%;background:#0c1526;display:grid;place-items:center;text-align:center;}' +
  '.sd-ring .num{font-size:30px;font-weight:800;line-height:1;}.sd-ring .g{font-size:11px;color:#8ea2c8;letter-spacing:1px;}' +
  '.sd-hero-txt{flex:1;min-width:240px;}.sd-hero-txt h3{margin:0 0 6px;font-size:16px;}.sd-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;}' +
  '.sd-chip{font-size:10.5px;font-weight:700;border:1px solid #263756;border-radius:999px;padding:3px 10px;color:#aebfdf;background:#0f1a30;}' +
  '.sd-chip.good{color:#86efac;border-color:#166534;background:rgba(34,197,94,.1)}.sd-chip.warn{color:#fcd34d;border-color:#92610a;background:rgba(245,158,11,.1)}.sd-chip.bad{color:#fca5a5;border-color:#991b1b;background:rgba(239,68,68,.12)}' +
  '.sd-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(255px,1fr));gap:10px;margin-bottom:16px;}' +
  '.sd-chk{border:1px solid #1e2c48;border-radius:12px;padding:11px 12px;background:#0c1629;}' +
  '.sd-chk .t{display:flex;align-items:center;gap:8px;font-weight:700;font-size:12.5px;}.sd-dot{width:9px;height:9px;border-radius:50%;flex:0 0 auto;}' +
  '.sd-dot.good{background:#22c55e;box-shadow:0 0 8px #22c55e}.sd-dot.warn{background:#f59e0b;box-shadow:0 0 8px #f59e0b}.sd-dot.bad{background:#ef4444;box-shadow:0 0 8px #ef4444}.sd-dot.unknown{background:#64748b}' +
  '.sd-chk .d{color:#9db0d4;font-size:11px;margin-top:5px;line-height:1.45;}' +
  '.sd-actions{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 18px;}' +
  '.sd-btn{border:1px solid #2b3d61;background:#15223c;color:#dbe6ff;border-radius:9px;padding:8px 13px;font-weight:700;font-size:12px;cursor:pointer;}' +
  '.sd-btn:hover{border-color:#3f5b8f}.sd-btn.primary{background:linear-gradient(135deg,#0ea5e9,#2563eb);border-color:transparent;color:#fff;}.sd-btn.danger{background:rgba(239,68,68,.16);border-color:#7f1d1d;color:#fecaca;}.sd-btn.ok{background:rgba(34,197,94,.14);border-color:#166534;color:#bbf7d0;}' +
  '.sd-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;}' +
  '.sd-card{border:1px solid #1e2c48;border-radius:14px;background:#0c1629;padding:14px;min-width:0;}' +
  '.sd-card h4{margin:0 0 10px;font-size:13px;display:flex;align-items:center;gap:8px;}.sd-card h4 .tag{margin-left:auto;font-size:10px;color:#8ea2c8;font-weight:600;}' +
  '.sd-row{display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #16223b;font-size:11.5px;}.sd-row:last-child{border-bottom:0;}' +
  '.sd-row .grow{min-width:0;flex:1;}.sd-row .mut{color:#8ea2c8;font-size:10.5px;word-break:break-word;}' +
  '.sd-pill{font-size:9.5px;font-weight:800;letter-spacing:.5px;border-radius:6px;padding:2px 7px;color:#fff;flex:0 0 auto;}' +
  '.sd-mini{border:1px solid #2b3d61;background:#15223c;color:#dbe6ff;border-radius:7px;padding:3px 9px;font-size:10.5px;cursor:pointer;flex:0 0 auto;}' +
  '.sd-empty{color:#7186ad;font-size:11.5px;padding:8px 0;}' +
  '.sd-toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#0c1629;border:1px solid #22c55e;color:#e8eefc;padding:10px 16px;border-radius:10px;font-size:12px;font-weight:700;opacity:0;transition:opacity .25s;z-index:10002;max-width:80vw;}' +
  '.sd-gate{text-align:center;padding:70px 20px;color:#c6d4f2;}.sd-gate .big{font-size:42px;margin-bottom:10px;}.sd-gate p{color:#8ea2c8;max-width:480px;margin:8px auto 18px;}' +
  '.sd-prog{height:6px;border-radius:99px;background:#16223b;overflow:hidden;margin:8px 0;}.sd-prog i{display:block;height:100%;background:linear-gradient(90deg,#0ea5e9,#22c55e);}' +
  '@media(max-width:640px){.sd-ring{width:96px;height:96px}.sd-ring .in{width:74px;height:74px}.sd-ring .num{font-size:24px}}';

  function ensureStyle() {
    if (document.getElementById('sdStyle')) return;
    var st = document.createElement('style'); st.id = 'sdStyle'; st.textContent = CSS; document.head.appendChild(st);
  }
  function ensureOverlay() {
    var ov = document.getElementById('sdOverlay');
    if (ov) return ov;
    ov = document.createElement('div'); ov.id = 'sdOverlay'; ov.className = 'sd-overlay';
    ov.innerHTML = '<div class="sd-wrap"><div class="sd-head"><div style="font-size:22px">🛡️</div><div><h2>Security Command Dashboard</h2><div class="sub">Live posture · defense · sessions · audit chain · incidents · disaster recovery</div></div>' +
      '<button class="sd-x" id="sdClose" title="Close">✕</button></div><div class="sd-body" id="sdBody"></div></div><div class="sd-toast" id="sdToast"></div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.getElementById('sdClose').addEventListener('click', close);
    ov.addEventListener('click', onAction);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && open) close(); });
    return ov;
  }

  function stateColor(s) { return s === 'good' ? '#22c55e' : s === 'warn' ? '#f59e0b' : s === 'bad' ? '#ef4444' : '#64748b'; }

  function renderGate() {
    document.getElementById('sdBody').innerHTML =
      '<div class="sd-gate"><div class="big">🔐</div><h3>Owner login required</h3><p>The Security Dashboard contains sessions, audit and recovery controls. Sign in on this browser, then open 🛡 Security again.</p>' +
      '<button class="sd-btn primary" id="sdGateClose">Close</button></div>';
    var b = document.getElementById('sdGateClose'); if (b) b.onclick = close;
  }

  function render(d) {
    var body = document.getElementById('sdBody');
    if (!d || d.authFailed) { renderGate(); return; }
    var model = Core ? Core.scoreDashboard(d) : { score: 0, grade: '?', headline: 'Scoring core unavailable', counts: {}, checks: [] };
    var scoreColor = model.score >= 85 ? '#22c55e' : model.score >= 70 ? '#f59e0b' : '#ef4444';
    var st = d.status || {}, dr = d.dr || {}, defense = st.defense || {};
    var counts = model.counts || {};

    var html = '';
    /* hero */
    html += '<div class="sd-hero"><div class="sd-ring" style="background:conic-gradient(' + scoreColor + ' ' + (model.score * 3.6) + 'deg,#1a2740 0deg)"><div class="in"><div><div class="num" style="color:' + scoreColor + '">' + model.score + '</div><div class="g">GRADE ' + model.grade + '</div></div></div></div>' +
      '<div class="sd-hero-txt"><h3>' + esc(model.headline) + '</h3>' +
      '<div style="color:#9db0d4;font-size:12px">Auto-Safe <b style="color:' + (st.safeMode && st.safeMode.active ? '#fca5a5' : '#86efac') + '">' + (st.safeMode && st.safeMode.active ? 'INCIDENT ISOLATION' : 'ARMED · ALWAYS ON') + '</b> · Defense <b>' + esc(defense.level || 'normal') + (defense.lockdown ? ' · LOCKDOWN' : '') + '</b> · Threat <b>' + esc(st.threatScore != null ? st.threatScore : '—') + '/' + esc(st.threshold || 60) + '</b> · Blocked <b>' + esc(st.blockedRequests || 0) + '</b></div>' +
      '<div class="sd-chips">' +
        '<span class="sd-chip good">✓ ' + (counts.good || 0) + ' healthy</span>' +
        '<span class="sd-chip warn">⚠ ' + (counts.warn || 0) + ' review</span>' +
        '<span class="sd-chip bad">✕ ' + (counts.bad || 0) + ' action</span>' +
        '<span class="sd-chip">? ' + (counts.unknown || 0) + ' unknown</span>' +
      '</div></div></div>';

    /* checks */
    html += '<div class="sd-grid">' + model.checks.map(function (c) {
      return '<div class="sd-chk"><div class="t"><span class="sd-dot ' + c.state + '"></span>' + esc(c.label) + '</div><div class="d">' + esc(c.detail) + '</div></div>';
    }).join('') + '</div>';

    /* quick actions — v266: no OFF switch; defense is always armed. A resume
       action appears only while an incident isolation is active. */
    var safeOn = !!(st.safeMode && st.safeMode.active);
    html += '<div class="sd-actions">' +
      '<span class="sd-btn" style="cursor:default;border-color:#166534;background:rgba(34,197,94,.12);color:#86efac;font-weight:800;">🛡 DEFENSE · ALWAYS ON</span>' +
      (safeOn ? '<button class="sd-btn ok" data-sd-act="incident-resume">✅ Verify &amp; Resume trading</button>' : '') +
      '<button class="sd-btn" data-sd-act="self-test">🧪 Security self-test</button>' +
      '<button class="sd-btn" data-sd-act="alert-test">✉ Send test alert email</button>' +
      '<button class="sd-btn" data-sd-act="digest">📧 Send security digest</button>' +
      '<button class="sd-btn" data-sd-act="drill">🧪 Run DR drill</button>' +
      '<button class="sd-btn" data-sd-act="chain">🔗 Verify backup chain</button>' +
      '<button class="sd-btn primary" data-sd-act="backup">💾 Backup now</button>' +
      '<button class="sd-btn" data-sd-act="refresh">↻ Refresh</button>' +
      '</div><div id="sdProg"></div>';

    html += '<div class="sd-cols">';

    /* THREAT CAMPAIGNS (v261 correlation engine) — full width */
    var camps = (d.campaigns && d.campaigns.campaigns) || [];
    var ct = d.campaigns && d.campaigns.totals;
    html += '<div class="sd-card" style="grid-column:1/-1;"><h4>🧨 Correlated Threat Campaigns <span class="tag">30-min window' + (ct ? ' · ' + ct.threatEvents + ' events · ' + ct.distinctIps + ' IPs' : '') + '</span></h4>';
    if (camps.length) {
      camps.slice(0, 6).forEach(function (c) {
        var col = c.severity === 'critical' ? '#b91c1c' : c.severity === 'high' ? '#dc2626' : '#b45309';
        html += '<div class="sd-row" style="align-items:flex-start;"><span class="sd-pill" style="background:' + col + '">' + esc(String(c.severity || '').toUpperCase()) + '</span>' +
          '<div class="grow"><b>' + esc(c.kind.replace(/-/g, ' ').replace(/\b\w/g, function (ch) { return ch.toUpperCase(); })) + '</b> <span class="mut">· score ' + esc(c.score) + ' · ' + esc(c.count) + ' events · ' + esc(c.ipCount) + ' IP(s)</span>' +
          '<div class="mut">' + esc((c.evidence || []).slice(0, 2).join(' — ')) + '</div>' +
          ((c.ips || []).length ? '<div class="mut">IPs: ' + esc(c.ips.slice(0, 5).join(', ')) + '</div>' : '') + '</div></div>';
      });
    } else {
      html += '<div class="sd-empty">✅ No multi-signal attack campaigns in the last 30 minutes. Single malicious requests are still blocked individually by the signature filter and Auto-Defense.</div>';
    }
    /* v262 ransomware canary status (bundled in campaigns payload) */
    var cy = d.campaigns && d.campaigns.canary;
    if (cy) {
      if (cy.tripped) {
        html += '<div style="margin-top:10px;border:1px solid #991b1b;background:rgba(239,68,68,.12);border-radius:10px;padding:10px;">' +
          '<div style="font-weight:800;color:#fca5a5;">🚨 RANSOMWARE / MASS-TAMPER CANARY TRIPPED</div>' +
          (cy.signals || []).map(function (s) { return '<div class="mut" style="color:#fecaca;">• ' + esc(s) + '</div>'; }).join('') +
          '<button class="sd-btn danger" style="margin-top:8px;" data-sd-act="canary-ack">✓ I verified the server — acknowledge &amp; re-baseline</button></div>';
      } else {
        html += '<div style="margin-top:8px;font-size:11px;color:#9db0d4;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
          '<span style="color:#86efac;font-weight:700;">🐤 Ransomware canary armed</span> · ' + esc(cy.canaryFiles || 0) + ' decoys · ' +
          (cy.lastScanAt ? 'last scan ' + esc(fmt(cy.lastScanAt)) : 'first scan pending') + ' · ' + esc(cy.scans || 0) + ' scans' +
          (cy.level === 'warning' ? ' · <span style="color:#fcd34d;">⚠ elevated changes</span>' : '') + '</div>';
      }
    }
    html += '<div class="mut" style="margin-top:6px;">Application-layer correlation (exploit bursts, backup/secret file enumeration, brute force, distributed scans) + a data-directory canary tripwire. Not whole-disk EDR.</div></div>';

    /* DEFENSE */
    var t = defense.totals || {};
    html += '<div class="sd-card"><h4>🛡 Adaptive Defense <span class="tag">' + esc(defense.level || 'normal') + (defense.lockdown ? ' · LOCKDOWN' : '') + '</span></h4>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;font-size:11px;color:#9db0d4;margin-bottom:8px;">' +
      '<span>Blocked: <b>' + esc(t.blocked || 0) + '</b></span><span>Bans: <b>' + esc(t.bans || 0) + '</b></span>' +
      '<span>Evasions: <b>' + esc(t.evasions || 0) + '</b></span><span>Recoveries: <b>' + esc(t.recoveries || 0) + '</b></span>' +
      '<span>Active bans: <b>' + esc(defense.activeBans || 0) + '</b></span><span>Attackers: <b>' + esc(defense.knownAttackers || (defense.attackers || []).length) + '</b></span></div>';
    var atk = defense.attackers || [];
    if (atk.length) atk.slice(0, 6).forEach(function (a) {
      html += '<div class="sd-row"><div class="grow"><b>' + esc(a.ip) + '</b><div class="mut">' + esc(a.strikes) + ' strikes · ' + esc(a.distinctSigs) + ' sig' + (a.evasions ? ' · 🧠 evasion' : '') + '</div></div>' +
        '<button class="sd-mini" data-sd-act="unban" data-ip="' + esc(a.ip) + '">Unban</button></div>';
    }); else html += '<div class="sd-empty">No known attackers.</div>';
    html += '<button class="sd-btn" style="width:100%;margin-top:8px;" data-sd-act="def-recover">↻ Force Defense recovery to NORMAL</button></div>';

    /* SESSIONS */
    var sess = (d.sessions && d.sessions.sessions) || [];
    html += '<div class="sd-card"><h4>🔑 Owner Sessions <span class="tag">' + sess.length + ' active</span></h4>';
    if (sess.length) sess.slice(0, 8).forEach(function (s) {
      html += '<div class="sd-row"><div class="grow"><b>' + (s.current ? '🟢 This device' : '💻 ' + esc(String(s.id).slice(0, 12))) + '</b><div class="mut">' + (s.ip ? esc(s.ip) + ' · ' : '') + esc(fmt(s.last || s.at)) + (s.bound ? ' · fingerprint-bound' : '') + '</div></div>' +
        (s.current ? '<span class="sd-pill" style="background:#15803d">CURRENT</span>' : '<button class="sd-mini" data-sd-act="sess-revoke" data-id="' + esc(s.id) + '">Revoke</button>') + '</div>';
    }); else html += '<div class="sd-empty">No session data.</div>';
    html += '<button class="sd-btn danger" style="width:100%;margin-top:8px;" data-sd-act="sess-others">Revoke all other sessions</button></div>';

    /* ALERTS */
    var alerts = (d.alerts && d.alerts.items) || [];
    var ast = (d.alerts && d.alerts.stats) || {};
    html += '<div class="sd-card"><h4>🚨 Incident Alerts <span class="tag">24h: ' + esc(ast.last24h || 0) + ' · crit: ' + esc(ast.critical || 0) + '</span></h4>';
    if (alerts.length) alerts.slice(0, 12).forEach(function (a) {
      var c = a.severity === 'critical' ? '#b91c1c' : a.severity === 'high' ? '#dc2626' : a.severity === 'medium' ? '#b45309' : '#15803d';
      html += '<div class="sd-row"><span class="sd-pill" style="background:' + c + '">' + esc(String(a.severity || '').toUpperCase()) + '</span><div class="grow"><b>' + esc(a.title || a.type) + '</b><div class="mut">' + esc(fmt(a.at || a.ts)) + (a.ip ? ' · ' + esc(a.ip) : '') + (a.emailed ? ' · ✉ emailed' : '') + '</div><div class="mut">' + esc(a.detail || '') + '</div></div></div>';
    }); else html += '<div class="sd-empty">No security alerts yet. Critical/high events email you automatically.</div>';
    html += '</div>';

    /* AUDIT */
    var aud = (d.audit && d.audit.entries) || (st.audit) || [];
    var chain = d.chain || st.auditChain || {};
    html += '<div class="sd-card"><h4>🧾 Audit Log &amp; Hash Chain <span class="tag">' + (chain.ok ? '✓ intact · ' + esc(chain.count) : '⚠ verify') + '</span></h4>';
    if (aud.length) aud.slice(0, 14).forEach(function (e) {
      html += '<div class="sd-row"><span class="sd-pill" style="background:#243454">' + esc(String(e.type || '').slice(0, 10)) + '</span><div class="grow"><div>' + esc(e.detail || e.action || '') + '</div><div class="mut">' + esc(e.time || fmt(e.ts)) + (e.ip ? ' · ' + esc(e.ip) : '') + '</div></div></div>';
    }); else html += '<div class="sd-empty">No audit entries returned.</div>';
    html += '</div>';

    /* DR */
    var dr = d.dr || {};
    html += '<div class="sd-card"><h4>☁️ Disaster Recovery <span class="tag">' + esc(dr.backups || 0) + ' backups</span></h4>' +
      '<div class="sd-row"><div class="grow">Last drill<br><span class="mut">' + (dr.lastDrillOk === true ? '✅ passed · ' + esc(fmt(dr.lastDrillAt)) : dr.lastDrillOk === false ? '❌ failed' : 'Not run yet') + '</span></div></div>' +
      '<div class="sd-row"><div class="grow">Offsite copy<br><span class="mut">' + ((dr.offsite && (dr.offsite.github || dr.offsite.generic)) ? '✅ configured' : '⚠ local-only — add a private repo/target in Settings → Cloud & DR') + '</span></div></div>';
    (dr.risks || []).slice(0, 4).forEach(function (r) {
      html += '<div class="sd-row"><span class="sd-dot ' + (r.level === 'high' ? 'bad' : r.level === 'medium' ? 'warn' : 'good') + '"></span><div class="grow mut">' + esc(r.text) + '</div></div>';
    });
    html += '<div class="mut" style="margin-top:8px">Restore &amp; offsite token configuration live in <b>Settings ⚙ → ☁️ Permanent Cloud &amp; DR</b>.</div></div>';

    html += '</div>'; /* /cols */
    body.innerHTML = html;
  }

  function setProg(txt, pct) {
    var el = document.getElementById('sdProg');
    if (!el) return;
    el.innerHTML = txt ? ('<div style="font-size:11px;color:#9db0d4;margin-bottom:4px">' + esc(txt) + '</div><div class="sd-prog"><i style="width:' + Math.max(4, Math.min(100, pct || 30)) + '%"></i></div>') : '';
  }

  function load() {
    if (busy) return Promise.resolve();
    busy = true;
    return Promise.all([
      api('/api/security/status'),
      api('/api/security/audit-chain'),
      api('/api/security/audit?limit=25'),
      api('/api/security/sessions'),
      api('/api/security/alerts?limit=30'),
      api('/api/autonomous/dr/status'),
      api('/api/autonomous/dr/chain'),
      api('/api/security/campaigns')
    ]).then(function (rs) {
      var d = {
        status: rs[0].ok ? rs[0].j : null,
        chain: rs[1].ok ? (rs[1].j.chain || rs[1].j) : null,
        audit: rs[2].ok ? rs[2].j : null,
        sessions: rs[3].ok ? rs[3].j : null,
        alerts: rs[4].ok ? rs[4].j : null,
        dr: rs[5].ok ? rs[5].j : null,
        drChain: rs[6].ok ? rs[6].j.chain : null,
        campaigns: rs[7].ok ? rs[7].j : null,
        authFailed: rs[4].status === 401 || rs[3].status === 401
      };
      data = d; render(d);
    }).catch(function () {
      document.getElementById('sdBody').innerHTML = '<div class="sd-gate"><div class="big">📡</div><h3>Dashboard unavailable</h3><p>The security API did not answer. Check the connection and retry.</p><button class="sd-btn primary" data-sd-act="refresh">Retry</button></div>';
    }).finally(function () { busy = false; });
  }

  function post(path, body) { return api(path, { method: 'POST', body: JSON.stringify(body || {}) }); }

  function onAction(e) {
    var b = e.target.closest ? e.target.closest('[data-sd-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-sd-act');
    if (act === 'refresh') { load(); return; }
    if (act === 'incident-resume') {
      setProg('Verifying and clearing incident isolation (defense stays on)…', 55);
      post('/api/security/incident/resume', {}).then(function (r) {
        setProg('');
        toast(r.ok ? 'Incident cleared — trading resumed. AI Defense remains ALWAYS ON.' : 'Resume failed', !r.ok);
        setTimeout(load, 800);
      }).catch(function () { setProg(''); toast('Resume failed', true); });
      return;
    }
    if (act === 'self-test') {
      setProg('Running security self-test…', 55);
      api('/api/security/self-test').then(function (r) { setProg(''); var j = r.j || {}; toast(j.failed ? ('Self-test: ' + j.passed + ' passed, ' + j.failed + ' FAILED') : ('Self-test passed · ' + (j.passed || '')), !!j.failed); }).catch(function () { setProg(''); toast('Self-test failed', true); });
      return;
    }
    if (act === 'alert-test') { post('/api/security/alerts/test', {}).then(function (r) { toast(r.ok ? 'Test alert email sent (check inbox/spam)' : 'Test failed — owner email/channel?', !r.ok); }).catch(function () { toast('Test email failed', true); }); return; }
    if (act === 'digest') {
      setProg('Building and emailing the security digest…', 60);
      post('/api/security/digest/send', {}).then(function (r) { setProg(''); toast(r.ok ? ('Digest emailed ✓ ' + (r.state && r.state.lastSentAt ? '' : '')) : ('Digest failed: ' + ((r.j && r.j.detail) || '')), !r.ok); }).catch(function () { setProg(''); toast('Digest send failed', true); });
      return;
    }
    if (act === 'drill') {
      setProg('Running backup → wipe → restore DR drill (~10s)…', 55);
      post('/api/autonomous/dr/drill', {}).then(function (r) { setProg(''); var rep = r.j && r.j.report; toast(rep && rep.ok ? 'DR drill PASSED ✓' : 'DR drill reported failure', !(rep && rep.ok)); setTimeout(load, 800); }).catch(function () { setProg(''); toast('DR drill failed to run', true); });
      return;
    }
    if (act === 'chain') {
      setProg('Verifying encrypted backup chain…', 70);
      api('/api/autonomous/dr/chain').then(function (r) { setProg(''); var c = r.j && r.j.chain; toast(c && c.ok ? ('Backup chain intact · ' + c.count + ' archives') : 'Backup chain BROKEN', !(c && c.ok)); }).catch(function () { setProg(''); toast('Chain verify failed', true); });
      return;
    }
    if (act === 'backup') {
      setProg('Creating encrypted backup + offsite copy…', 45);
      post('/api/autonomous/dr/backup', {}).then(function (r) { setProg(''); toast(r.ok ? 'Encrypted backup created ✓' : 'Backup failed', !r.ok); setTimeout(load, 1200); }).catch(function () { setProg(''); toast('Backup failed', true); });
      return;
    }
    if (act === 'def-recover') { post('/api/security/defense/recover', {}).then(function () { toast('Defense recovery requested'); setTimeout(load, 800); }); return; }
    if (act === 'unban') { post('/api/security/defense/unban', { ip: b.getAttribute('data-ip') }).then(function () { toast('IP unbanned'); setTimeout(load, 700); }); return; }
    if (act === 'sess-revoke') { post('/api/security/sessions/revoke', { id: b.getAttribute('data-id') }).then(function () { toast('Session revoked'); setTimeout(load, 700); }); return; }
    if (act === 'sess-others') { post('/api/security/sessions/revoke', { others: true }).then(function () { toast('All other sessions revoked'); setTimeout(load, 700); }); return; }
    if (act === 'canary-ack') { post('/api/security/canary/ack', {}).then(function (r) { toast(r.ok ? 'Canary acknowledged · new baseline set' : 'Acknowledge failed', !r.ok); setTimeout(load, 900); }).catch(function () { toast('Acknowledge failed', true); }); return; }
  }

  function openDash() {
    ensureStyle(); ensureOverlay();
    document.getElementById('sdOverlay').classList.add('on');
    open = true; document.body.style.overflow = 'hidden';
    load();
    if (!timer) timer = setInterval(function () { if (open) load(); }, 20000);
  }
  function close() {
    var ov = document.getElementById('sdOverlay'); if (ov) ov.classList.remove('on');
    open = false; document.body.style.overflow = '';
    if (timer) { clearInterval(timer); timer = null; }
  }

  function bindEntry() {
    var btn = document.getElementById('secDashOpen');
    if (btn) btn.addEventListener('click', function (e) { e.preventDefault(); openDash(); });
    document.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'S' || e.key === 's')) { e.preventDefault(); openDash(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindEntry);
  else bindEntry();

  window.SecurityDashboard = { open: openDash, close: close, reload: load };
})();
