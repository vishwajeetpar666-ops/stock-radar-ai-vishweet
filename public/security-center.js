/* ====================================================================
   STOCK RADAR — SECURITY CENTER UI (v1.0)
   Lightweight front-end for the server security layer:
   - status card inside the Settings drawer
   - live Auto-Safe Mode banner
   - owner-only audit log + safe-mode toggle (server enforces login)
   Never exposes secrets. Polls gently (45s) only while visible.
   ==================================================================== */
'use strict';
(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  var base = '';
  var last = null;
  var busy = false;

  function apiBase() {
    try { if (typeof API_BASE !== 'undefined' && API_BASE) return API_BASE; } catch (e) {}
    return base;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function mountCard() {
    var drawer = document.getElementById('drawer');
    if (!drawer || document.getElementById('secCenterCard')) return;
    var card = document.createElement('div');
    card.id = 'secCenterCard';
    card.className = 'dr-sec sec-card';
    card.innerHTML =
      '<label style="display:flex;justify-content:space-between;align-items:center;">' +
        '<span>🛡 Security Center</span>' +
        '<span id="secBadge" class="sec-badge">CHECKING…</span>' +
      '</label>' +
      '<div id="secBody" style="margin-top:8px;font-size:11px;line-height:1.55;color:var(--tx);">Loading security status…</div>' +
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center;">' +
        '<span class="sec-btn" id="secAlwaysOn" style="cursor:default;border-color:#166534;background:rgba(34,197,94,.12);color:#86efac;font-weight:800;">🛡 AI DEFENSE · ALWAYS ON</span>' +
        '<button type="button" id="secResumeBtn" class="sec-btn" style="display:none;border-color:#92400e;background:rgba(245,158,11,.16);color:#fcd34d;font-weight:800;">✅ Verify &amp; Resume trading</button>' +
        '<button type="button" id="secAuditBtn" class="sec-btn">Audit log</button>' +
        '<button type="button" id="secTestBtn" class="sec-btn">🧪 Self-test</button>' +
        '<button type="button" id="secSessBtn" class="sec-btn">🔑 Sessions</button>' +
        '<button type="button" id="secDefBtn" class="sec-btn">🛡 Defense AI</button>' +
        '<button type="button" id="secAlertsBtn" class="sec-btn">🚨 Alerts</button>' +
      '</div>' +
      '<div id="secAudit" style="display:none;margin-top:8px;max-height:230px;overflow:auto;font-size:10px;border-top:1px solid var(--line);padding-top:6px;"></div>' +
      '<div id="secNote" style="margin-top:6px;font-size:10px;color:var(--mut);">Defense, Auto-Safe arming and threat blocking cannot be switched off. If an incident pauses trading, verify the cause, then use <b>Resume trading</b> — protection stays active. Not a claim of being unhackable.</div>';
    // Place the card just before the drawer's own footer note (direct child).
    var anchor = null;
    for (var i = 0; i < drawer.children.length; i++) {
      var ch = drawer.children[i];
      if (ch.classList && ch.classList.contains('dr-note')) { anchor = ch; break; }
    }
    if (anchor) drawer.insertBefore(card, anchor); else drawer.appendChild(card);
    var rs = document.getElementById('secResumeBtn');
    if (rs) rs.addEventListener('click', resumeSafe);
    var ab = document.getElementById('secAuditBtn');
    if (ab) ab.addEventListener('click', loadAudit);
    var tb = document.getElementById('secTestBtn');
    if (tb) tb.addEventListener('click', runSelfTest);
    var sb = document.getElementById('secSessBtn');
    if (sb) sb.addEventListener('click', loadSessions);
    var db = document.getElementById('secDefBtn');
    if (db) db.addEventListener('click', loadDefense);
    var ab2 = document.getElementById('secAlertsBtn');
    if (ab2) ab2.addEventListener('click', loadAlerts);
    var box = document.getElementById('secAudit');
    if (box) box.addEventListener('click', onAuditClick);
  }

  function onAuditClick(e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-sec-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-sec-act');
    if (act === 'revoke') revokeSession(b.getAttribute('data-id'));
    else if (act === 'revoke-others') revokeSession(null, true);
    else if (act === 'audit') loadAudit();
    else if (act === 'def-recover') defenseRecover();
    else if (act === 'def-unban') defenseUnban(b.getAttribute('data-ip'));
    else if (act === 'alert-test') testAlert(b);
  }

  function alertLevelColor(s) {
    return s === 'critical' ? '#b91c1c' : s === 'high' ? '#dc2626' : s === 'medium' ? '#b45309' : '#15803d';
  }

  function loadAlerts() {
    showBox('<div style="color:var(--mut);">Loading security alerts…</div>');
    fetch(apiBase() + '/api/security/alerts?limit=40', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { showBox('<div style="color:#b91c1c;">Owner login required to view security alerts.</div>'); return; }
        var items = (res.j && res.j.items) || [];
        var st = (res.j && res.j.stats) || {};
        var h = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
          '<b>🚨 Security incident alerts</b>' +
          '<button type="button" class="sec-btn" style="padding:3px 9px;" data-sec-act="alert-test">✉ Send test email</button></div>';
        h += '<div style="font-size:10.5px;color:var(--mut);margin-bottom:6px;">Last 24h: <b>' + (st.last24h || 0) + '</b> · critical: <b style="color:#b91c1c;">' + (st.critical || 0) + '</b> · emailed: <b>' + (st.emailed || 0) + '</b> · Critical/high incidents email the owner automatically (15-min dedupe per type+IP).</div>';
        if (!items.length) h += '<div style="color:var(--mut);font-size:11px;">No security alerts recorded yet.</div>';
        items.forEach(function (a) {
          h += '<div style="display:flex;gap:7px;align-items:flex-start;padding:5px 0;border-bottom:1px solid var(--line);">' +
            '<span style="flex:0 0 auto;font-size:9px;font-weight:800;color:#fff;background:' + alertLevelColor(a.severity) + ';border-radius:5px;padding:2px 6px;margin-top:1px;">' + esc(String(a.severity || '').toUpperCase()) + '</span>' +
            '<div style="min-width:0;flex:1;font-size:10.5px;"><b>' + esc(a.title || a.type) + '</b>' +
              (a.count > 1 ? ' <span style="color:#f0c14b;">×' + a.count + '</span>' : '') +
              '<div style="color:var(--mut);">' + esc(a.time || '') + (a.ip ? ' · ' + esc(a.ip) : '') + (a.emailed ? ' · ✉ emailed' : '') + '</div>' +
              '<div style="color:var(--mut);">' + esc(a.detail || '') + '</div>' +
            '</div></div>';
        });
        showBox(h);
      })
      .catch(function () { showBox('<div style="color:#b91c1c;">Alerts unavailable.</div>'); });
  }

  function testAlert(btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    fetch(apiBase() + '/api/security/alerts/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok) { loadAlerts(); }
      else { showBox('<div style="color:#b91c1c;">Test failed: ' + esc((j && j.error) || 'unknown') + '</div>'); }
    }).catch(function (e) { showBox('<div style="color:#b91c1c;">Test failed: ' + esc(e.message) + '</div>'); });
  }

  function defenseRecover() {
    fetch(apiBase() + '/api/security/defense/recover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).then(function (r) { return r.json(); }).then(function () { loadDefense(); refresh(); })
      .catch(function () { showBox('<div style="color:#b91c1c;">Recovery request failed.</div>'); });
  }
  function defenseUnban(ip) {
    fetch(apiBase() + '/api/security/defense/unban', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ip: ip })
    }).then(function (r) { return r.json(); }).then(function () { loadDefense(); refresh(); })
      .catch(function () { showBox('<div style="color:#b91c1c;">Unban failed.</div>'); });
  }

  function loadDefense() {
    showBox('<div style="color:var(--mut);">Loading adaptive defense state…</div>');
    fetch(apiBase() + '/api/security/defense', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { showBox('<div style="color:#b91c1c;">Owner login required to view AUTO DEFENSE.</div>'); return; }
        var d = (res.j && res.j.defense) || {};
        var col = d.level === 'lockdown' ? '#b91c1c' : d.level === 'defense' ? '#dc2626' : d.level === 'watch' ? '#b45309' : '#15803d';
        var h = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
          '<b>🛡 AUTO DEFENSE AI</b><span class="sec-badge" style="background:' + col + ';color:#fff;">' + String(d.level || 'normal').toUpperCase() + (d.lockdown ? ' · LOCKDOWN' : '') + '</span></div>';
        var t = d.totals || {};
        h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;font-size:10.5px;margin-bottom:6px;">' +
          '<span>Events blocked: <b>' + (t.blocked || 0) + '</b></span><span>Escalating bans: <b>' + (t.bans || 0) + '</b></span>' +
          '<span>Evasions learned: <b>' + (t.evasions || 0) + '</b></span><span>Auto recoveries: <b>' + (t.recoveries || 0) + '</b></span>' +
          '<span>Active bans: <b>' + (d.activeBans || 0) + '</b></span><span>Known attackers: <b>' + (d.knownAttackers || 0) + '</b></span></div>';
        h += '<div style="font-size:10px;color:var(--mut);margin-bottom:6px;">Repeated or signature-rotating attackers get 10m → 1h → 24h bans. 4+ coordinated IPs trigger LOCKDOWN. Auto-recovery runs after 3 quiet minutes with healthy integrity + audit chain.</div>';
        var list = d.attackers || [];
        if (list.length) {
          h += '<div style="border-top:1px solid var(--line);padding-top:5px;">';
          list.slice(0, 8).forEach(function (a) {
            var banned = a.banUntil > Date.now();
            h += '<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;padding:3px 0;border-bottom:1px solid var(--line);font-size:10.5px;">' +
              '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><b>' + esc(a.ip) + '</b> · ' + a.strikes + ' strikes · ' + a.distinctSigs + ' sig' + (a.evasions ? ' · 🧠 evasion' : '') + (banned ? ' · <span style="color:#b91c1c;font-weight:800;">BANNED</span>' : '') + '</span>' +
              (banned ? '<button type="button" class="sec-btn" style="flex:0 0 auto;min-width:0;padding:2px 7px;" data-sec-act="def-unban" data-ip="' + esc(a.ip) + '">Unban</button>' : '') +
              '</div>';
          });
          h += '</div>';
        } else {
          h += '<div style="color:var(--mut);font-size:10.5px;">No attackers recorded yet.</div>';
        }
        h += '<button type="button" class="sec-btn" style="margin-top:8px;width:100%;" data-sec-act="def-recover">↻ Force recovery to NORMAL (owner override)</button>';
        showBox(h);
      })
      .catch(function () { showBox('<div style="color:#b91c1c;">Defense state unavailable.</div>'); });
  }

  function showBox(html) {
    var box = document.getElementById('secAudit');
    if (!box) return;
    box.style.display = 'block';
    box.innerHTML = html;
  }

  function runSelfTest() {
    showBox('<div style="color:var(--mut);">Running live security self-test…</div>');
    fetch(apiBase() + '/api/security/self-test', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { showBox('<div style="color:#b91c1c;">Owner login required for the security self-test.</div>'); return; }
        var j = res.j || {};
        var col = j.failed ? '#b91c1c' : '#15803d';
        var h = '<div style="font-weight:800;color:' + col + ';margin-bottom:5px;">' + (j.failed ? '⚠ ' : '✓ ') +
          'Security self-test: ' + j.passed + ' passed' + (j.failed ? ' · ' + j.failed + ' FAILED' : ' · all green') + '</div>';
        (j.checks || []).forEach(function (c) {
          h += '<div style="display:flex;gap:6px;padding:2px 0;">' +
            '<span style="color:' + (c.pass ? '#15803d' : '#b91c1c') + ';font-weight:900;">' + (c.pass ? '✓' : '✗') + '</span>' +
            '<span>' + esc(c.name) + '</span></div>';
        });
        showBox(h);
      })
      .catch(function () { showBox('<div style="color:#b91c1c;">Self-test request failed.</div>'); });
  }

  function loadSessions() {
    showBox('<div style="color:var(--mut);">Loading active sessions…</div>');
    fetch(apiBase() + '/api/security/sessions', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { showBox('<div style="color:#b91c1c;">Owner login required to view sessions.</div>'); return; }
        var ss = (res.j && res.j.sessions) || [];
        var h = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
          '<b>Active owner sessions (' + ss.length + ')</b>' +
          '<button type="button" class="sec-btn" style="flex:0 0 auto;min-width:0;padding:3px 8px;" data-sec-act="revoke-others">Sign out other devices</button></div>';
        if (!ss.length) h += '<div style="color:var(--mut);">No active sessions.</div>';
        ss.forEach(function (s) {
          h += '<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--line);">' +
            '<span style="min-width:0;"><b>' + (s.current ? '🟢 This device' : '💻 ' + esc(s.id)) + '</b>' +
            '<br><small style="color:var(--mut);">' + (s.bound ? 'fingerprint-bound · ' : '') + esc(new Date(s.last || s.at).toLocaleString('en-IN', { hour12: false })) + '</small></span>' +
            (s.current ? '<span class="sec-badge">CURRENT</span>'
              : '<button type="button" class="sec-btn" style="flex:0 0 auto;min-width:0;padding:3px 8px;" data-sec-act="revoke" data-id="' + esc(s.id) + '">Revoke</button>') +
            '</div>';
        });
        showBox(h);
      })
      .catch(function () { showBox('<div style="color:#b91c1c;">Sessions unavailable.</div>'); });
  }

  function revokeSession(id, others) {
    var body = others ? { others: true } : { id: id };
    fetch(apiBase() + '/api/security/sessions/revoke', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) { return r.json(); }).then(function () { loadSessions(); })
      .catch(function () { showBox('<div style="color:#b91c1c;">Revoke failed.</div>'); });
  }

  function banner(active, reason) {
    var b = document.getElementById('secBanner');
    if (!active) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('div');
      b.id = 'secBanner';
      b.setAttribute('role', 'alert');
      b.style.cssText = 'position:fixed;left:50%;top:8px;transform:translateX(-50%);z-index:9999;background:#b91c1c;color:#fff;padding:8px 14px;border-radius:8px;font:700 12px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35);max-width:92vw;text-align:center;';
      document.body.appendChild(b);
    }
    b.textContent = '🛡 AUTO-SAFE MODE ACTIVE — sensitive trading actions paused' + (reason ? ' · ' + reason : '');
  }

  function render(st) {
    last = st;
    var badge = document.getElementById('secBadge');
    var body = document.getElementById('secBody');
    var resumeBtn = document.getElementById('secResumeBtn');
    var alwaysPill = document.getElementById('secAlwaysOn');
    if (!badge || !body) return;
    var safe = !!(st && st.safeMode && st.safeMode.active);
    badge.textContent = safe ? 'INCIDENT ISOLATION' : 'ALWAYS ON';
    badge.style.background = safe ? '#b91c1c' : '#15803d';
    badge.style.color = '#fff';
    if (alwaysPill) { alwaysPill.style.opacity = safe ? '.7' : '1'; alwaysPill.textContent = safe ? '🛡 AI DEFENSE · STILL ARMED' : '🛡 AI DEFENSE · ALWAYS ON'; }
    if (resumeBtn) resumeBtn.style.display = safe ? 'inline-block' : 'none';
    var integ = (st && st.integrity) || {};
    var chain = (st && st.auditChain) || {};
    var def = (st && st.defense) || {};
    var rows = [
      ['Auto-Safe', safe ? 'ACTIVE — incident isolation' : 'ARMED · cannot be switched off'],
      ['AUTO DEFENSE', String(def.level || 'normal').toUpperCase() + (def.lockdown ? ' · LOCKDOWN' : '') + (def.activeBans ? ' · ' + def.activeBans + ' ban' : '')],
      ['Threat score', (st && st.threatScore != null ? st.threatScore : 0) + ' / ' + (st && st.threshold != null ? st.threshold : '—')],
      ['Blocked requests', st && st.blockedRequests != null ? st.blockedRequests : 0],
      ['Blocked IPs', st && st.bannedIps != null ? st.bannedIps : 0],
      ['File integrity', integ.compromised ? '⚠ BREACH: ' + (integ.changed || []).join(', ') : (integ.ok === false ? 'CHANGED: ' + (integ.changed || []).join(', ') : 'verified (' + (integ.files || 0) + ' files)')],
      ['Audit chain', chain.ok === false ? '⚠ TAMPER at #' + chain.brokenAt : 'intact · ' + (chain.count || 0) + ' events'],
      ['Sessions', 'UA/IP bound · idle ' + ((st.sessionPolicy && st.sessionPolicy.idleHours) || 12) + 'h'],
      ['Web shield', 'CSP + HSTS + frame lock'],
      ['Defence layers', st && st.layers ? st.layers.length : 0]
    ];
    var h = '';
    for (var i = 0; i < rows.length; i++) {
      h += '<div style="display:flex;justify-content:space-between;gap:8px;"><span style="color:var(--mut);">' + esc(rows[i][0]) + '</span><span style="font-weight:600;text-align:right;">' + esc(rows[i][1]) + '</span></div>';
    }
    if (safe && st.safeMode.reason) h += '<div style="margin-top:4px;color:#b91c1c;font-weight:600;">' + esc(st.safeMode.reason) + '</div>';
    body.innerHTML = h;
    banner(safe, st && st.safeMode ? st.safeMode.reason : '');
  }

  function refresh() {
    if (busy) return;
    busy = true;
    fetch(apiBase() + '/api/security/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { render(j); })
      .catch(function () { /* stay silent; server may be restarting */ })
      .finally(function () { busy = false; });
  }

  /* v266: there is deliberately NO off toggle. The only action is incident
     recovery: clear a tripped Auto-Safe isolation after owner verification.
     All security layers remain armed and re-arm automatically. */
  function resumeSafe() {
    var n = document.getElementById('secNote');
    fetch(apiBase() + '/api/security/incident/resume', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) {
          if (n) { n.textContent = 'Owner login required to resume trading.'; n.style.color = '#b91c1c'; }
          return;
        }
        if (n) { n.textContent = 'Incident isolation cleared — trading resume requested. AI Defense remains ALWAYS ON.'; n.style.color = '#86efac'; }
        refresh();
      })
      .catch(function () { if (n) { n.textContent = 'Resume request failed — server may be restarting.'; n.style.color = '#b91c1c'; } });
  }

  function loadAudit() {
    var box = document.getElementById('secAudit');
    if (!box) return;
    var open = box.style.display === 'none';
    box.style.display = open ? 'block' : 'none';
    if (!open) return;
    box.textContent = 'Loading…';
    fetch(apiBase() + '/api/security/audit?limit=30', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { box.innerHTML = '<div style="color:#b91c1c;">Owner login required to view the audit log.</div>'; return; }
        var list = (res.j && res.j.entries) || [];
        if (!list.length) { box.innerHTML = '<div style="color:var(--mut);">No security events yet.</div>'; return; }
        var h = '';
        for (var i = 0; i < list.length; i++) {
          var e = list[i];
          h += '<div style="padding:3px 0;border-bottom:1px solid var(--line);"><b>' + esc(e.type) + '</b> <span style="color:var(--mut);">' + esc(e.time || '') + '</span><br>' + esc(e.detail || '') + (e.ip ? ' <span style="color:var(--mut);">[' + esc(e.ip) + ']</span>' : '') + '</div>';
        }
        box.innerHTML = h;
      })
      .catch(function () { box.textContent = 'Audit log unavailable'; });
  }

  function boot() {
    if (!document.getElementById('secStyle')) {
      var st = document.createElement('style');
      st.id = 'secStyle';
      st.textContent = '.sec-badge{font-size:9px;font-weight:800;letter-spacing:.5px;padding:2px 7px;border-radius:999px;background:#64748b;color:#fff;}' +
        '.sec-btn{flex:1;min-width:110px;background:var(--pnl2,#1e293b);color:var(--tx,#e2e8f0);border:1px solid var(--line,#334155);border-radius:6px;padding:6px 8px;font-size:11px;font-weight:600;cursor:pointer;}' +
        '.sec-btn:hover{border-color:var(--acc,#3b82f6);}';
      document.head.appendChild(st);
    }
    mountCard();
    refresh();
    var t = setInterval(function () {
      if (document.visibilityState === 'visible') { mountCard(); refresh(); }
    }, 45000);
    if (t && t.unref) t.unref();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.SecurityCenter = { refresh: refresh, status: function () { return last; } };
})();
