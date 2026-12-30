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
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">' +
        '<button type="button" id="secToggle" class="sec-btn">Enable Auto-Safe</button>' +
        '<button type="button" id="secAuditBtn" class="sec-btn">Audit log</button>' +
      '</div>' +
      '<div id="secAudit" style="display:none;margin-top:8px;max-height:180px;overflow:auto;font-size:10px;border-top:1px solid var(--line);padding-top:6px;"></div>' +
      '<div id="secNote" style="margin-top:6px;font-size:10px;color:var(--mut);">Layered defence with automatic containment. Not a claim of being unhackable.</div>';
    // Place the card just before the drawer's own footer note (direct child).
    var anchor = null;
    for (var i = 0; i < drawer.children.length; i++) {
      var ch = drawer.children[i];
      if (ch.classList && ch.classList.contains('dr-note')) { anchor = ch; break; }
    }
    if (anchor) drawer.insertBefore(card, anchor); else drawer.appendChild(card);
    var tgl = document.getElementById('secToggle');
    if (tgl) tgl.addEventListener('click', toggleSafe);
    var ab = document.getElementById('secAuditBtn');
    if (ab) ab.addEventListener('click', loadAudit);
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
    var tgl = document.getElementById('secToggle');
    if (!badge || !body) return;
    var safe = !!(st && st.safeMode && st.safeMode.active);
    badge.textContent = safe ? 'SAFE MODE' : 'PROTECTED';
    badge.style.background = safe ? '#b91c1c' : '#15803d';
    badge.style.color = '#fff';
    var integ = (st && st.integrity) || {};
    var rows = [
      ['Safe mode', safe ? 'ACTIVE' : 'standby'],
      ['Threat score', (st && st.threatScore != null ? st.threatScore : 0) + ' / ' + (st && st.threshold != null ? st.threshold : '—')],
      ['Blocked requests', st && st.blockedRequests != null ? st.blockedRequests : 0],
      ['Blocked IPs', st && st.bannedIps != null ? st.bannedIps : 0],
      ['File integrity', integ.ok === false ? 'CHANGED: ' + (integ.changed || []).join(', ') : 'verified (' + (integ.files || 0) + ' files)'],
      ['Layers', st && st.layers ? st.layers.length : 0]
    ];
    var h = '';
    for (var i = 0; i < rows.length; i++) {
      h += '<div style="display:flex;justify-content:space-between;gap:8px;"><span style="color:var(--mut);">' + esc(rows[i][0]) + '</span><span style="font-weight:600;text-align:right;">' + esc(rows[i][1]) + '</span></div>';
    }
    if (safe && st.safeMode.reason) h += '<div style="margin-top:4px;color:#b91c1c;font-weight:600;">' + esc(st.safeMode.reason) + '</div>';
    body.innerHTML = h;
    if (tgl) tgl.textContent = safe ? 'Clear Auto-Safe' : 'Enable Auto-Safe';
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

  function toggleSafe() {
    var active = !!(last && last.safeMode && last.safeMode.active);
    var body = JSON.stringify({ enable: !active });
    fetch(apiBase() + '/api/security/safe-mode', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) {
          var n = document.getElementById('secNote');
          if (n) { n.textContent = 'Owner login required to change Safe Mode.'; n.style.color = '#b91c1c'; }
          return;
        }
        render(res.j);
      })
      .catch(function () {});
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
