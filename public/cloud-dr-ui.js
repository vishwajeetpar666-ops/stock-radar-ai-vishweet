/* ====================================================================
   STOCK RADAR — PERMANENT CLOUD & DR UI (v1.0)
   Settings-drawer card for the disaster-recovery layer:
   encrypted backups, offsite replication status, restore, DR drills,
   endpoint health and honest remaining-risk list.
   Owner-only endpoints; the server enforces auth + Auto-Safe gating.
   ==================================================================== */
'use strict';
(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  var last = null;
  var busy = false;
  var armedRestore = null;

  function apiBase() {
    try { if (typeof API_BASE !== 'undefined' && API_BASE) return API_BASE; } catch (e) {}
    return '';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtAt(ts) {
    if (!ts) return '—';
    try {
      var d = new Date(Number(ts));
      var p = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return '—'; }
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n > 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function mountCard() {
    var drawer = document.getElementById('drawer');
    if (!drawer || document.getElementById('cloudDrCard')) return;
    var card = document.createElement('div');
    card.id = 'cloudDrCard';
    card.className = 'dr-sec sec-card';
    card.innerHTML =
      '<label style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<span>☁️ Permanent Cloud &amp; Disaster Recovery</span>' +
        '<span id="cdrBadge" class="sec-badge">CHECKING…</span>' +
      '</label>' +
      '<div id="cdrBody" style="margin-top:8px;font-size:11px;line-height:1.55;color:var(--tx);">Loading cloud resilience status…</div>' +
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">' +
        '<button type="button" id="cdrBackup" class="sec-btn">💾 Backup now</button>' +
        '<button type="button" id="cdrDrill" class="sec-btn">🧪 Run DR drill</button>' +
        '<button type="button" id="cdrList" class="sec-btn">📦 Archives</button>' +
        '<button type="button" id="cdrChain" class="sec-btn">🔗 Verify chain</button>' +
        '<button type="button" id="cdrCfg" class="sec-btn">☁️ Offsite copy</button>' +
        '<button type="button" id="cdrRefresh" class="sec-btn">↻ Refresh</button>' +
      '</div>' +
      '<div id="cdrCfgBox" style="display:none;margin-top:8px;"></div>' +
      '<div id="cdrBox" style="display:none;margin-top:8px;max-height:260px;overflow:auto;font-size:10.5px;border-top:1px solid var(--line);padding-top:6px;"></div>' +
      '<div style="margin-top:6px;font-size:10px;color:var(--mut);">Encrypted AES-256-GCM backups · offsite copy optional · restore needs explicit confirmation. No system is 100% unhackable or always-up; this card shows the real state and remaining single points of failure.</div>';
    var anchor = null;
    for (var i = 0; i < drawer.children.length; i++) {
      var ch = drawer.children[i];
      if (ch.id === 'secCenterCard') { anchor = ch.nextSibling; break; }
      if (ch.classList && ch.classList.contains('dr-note')) { anchor = ch; break; }
    }
    if (anchor && anchor.parentNode === drawer) drawer.insertBefore(card, anchor);
    else drawer.appendChild(card);

    document.getElementById('cdrBackup').addEventListener('click', doBackup);
    document.getElementById('cdrDrill').addEventListener('click', doDrill);
    document.getElementById('cdrList').addEventListener('click', function () { renderBackups(last); });
    document.getElementById('cdrChain').addEventListener('click', verifyChain);
    document.getElementById('cdrCfg').addEventListener('click', toggleConfig);
    document.getElementById('cdrRefresh').addEventListener('click', function () { load(true); });
    document.getElementById('cdrBox').addEventListener('click', onBoxClick);
  }

  function onBoxClick(e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-cdr-act]') : null;
    if (!b) return;
    var act = b.getAttribute('data-cdr-act');
    var id = b.getAttribute('data-id') || '';
    if (act === 'download') {
      window.open(apiBase() + '/api/autonomous/dr/download?id=' + encodeURIComponent(id), '_blank');
    } else if (act === 'restore-arm') {
      armedRestore = id;
      renderBackups(last);
      setTimeout(function () { if (armedRestore === id) { armedRestore = null; renderBackups(last); } }, 6000);
    } else if (act === 'restore-yes') {
      doRestore(id);
    } else if (act === 'restore-no') {
      armedRestore = null; renderBackups(last);
    }
  }

  function showBox(html) {
    var box = document.getElementById('cdrBox');
    if (!box) return;
    box.style.display = 'block';
    box.innerHTML = html;
  }

  function badge(text, bg) {
    var el = document.getElementById('cdrBadge');
    if (!el) return;
    el.textContent = text;
    el.style.background = bg || '#334155';
    el.style.color = '#fff';
  }

  function riskColor(level) {
    return level === 'high' ? '#b91c1c' : level === 'medium' ? '#b45309' : '#15803d';
  }

  function renderStatus(s) {
    last = s;
    var body = document.getElementById('cdrBody');
    if (!body) return;
    var drill = s.lastDrillOk === true ? '<span style="color:#15803d;font-weight:700;">PASSED</span>'
      : s.lastDrillOk === false ? '<span style="color:#b91c1c;font-weight:700;">FAILED</span>'
      : '<span style="color:var(--mut);">not run yet</span>';
    var off = [];
    off.push(s.offsite && s.offsite.github ? 'GitHub ✓' : 'GitHub ✗');
    off.push(s.offsite && s.offsite.generic ? 'HTTPS ✓' : 'HTTPS ✗');
    var h = '';
    h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:3px 10px;margin-bottom:6px;">' +
      '<span>Encrypted backups: <b>' + esc(s.backups) + '</b></span>' +
      '<span>Last backup: <b>' + esc(fmtAt(s.lastBackupAt)) + '</b></span>' +
      '<span>DR drill: ' + drill + '</span>' +
      '<span>Last drill: <b>' + esc(fmtAt(s.lastDrillAt)) + '</b></span>' +
      '<span>Offsite: <b>' + esc(off.join(' · ')) + '</b></span>' +
      '<span>Backup key: <b title="key fingerprint">…' + esc(s.keyFingerprint || '—') + '</b>' + (s.keyFromEnv ? ' 🔑env' : ' 🔑volume') + '</span>' +
      '</div>';
    if (s.report && s.report.endpointsTotal) {
      h += '<div style="margin-bottom:6px;">Failover probes: <b>' + esc(s.report.endpointsHealthy) + '/' + esc(s.report.endpointsTotal) + '</b> endpoints healthy</div>';
    }
    var risks = Array.isArray(s.risks) ? s.risks : [];
    if (risks.length) {
      h += '<div style="border-top:1px solid var(--line);padding-top:5px;">';
      risks.slice(0, 6).forEach(function (r) {
        h += '<div style="display:flex;gap:6px;align-items:flex-start;padding:2px 0;">' +
          '<span style="flex:0 0 auto;width:7px;height:7px;border-radius:50%;margin-top:5px;background:' + riskColor(r.level) + ';"></span>' +
          '<span style="color:var(--tx);">' + esc(r.text) + '</span></div>';
      });
      h += '</div>';
    }
    body.innerHTML = h;

    if (s.lastDrillOk === true) badge('DR READY', '#15803d');
    else if (s.lastDrillOk === false) badge('DR DRILL FAILED', '#b91c1c');
    else badge('DR NOT TESTED', '#b45309');

    /* Only repaint the archive list while a restore confirmation is armed;
       action result panels (backup/drill) are never overwritten by polling. */
    if (armedRestore) renderBackups(s);
  }

  function renderBackups(s) {
    var box = document.getElementById('cdrBox');
    if (!box) return;
    box.style.display = 'block';
    box.setAttribute('data-mode', 'list');
    box.innerHTML = '<div style="color:var(--mut);">Loading archives…</div>';
    fetch(apiBase() + '/api/autonomous/dr/backups', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok || !res.j || !res.j.ok) { box.innerHTML = '<div style="color:#b91c1c;">Could not load backups.</div>'; return; }
        var list = (res.j.items || []).slice(0, 8);
        var h = '<div style="font-weight:700;margin-bottom:4px;">Backup archives (' + list.length + ' shown)</div>';
        if (!list.length) h += '<div style="color:var(--mut);">No backups yet — press “Backup now”.</div>';
        list.forEach(function (b) {
          var armed = armedRestore === b.id;
          h += '<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--line);">' +
            '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
              '<b>' + esc(b.id) + '</b><br><span style="color:var(--mut);">' + esc(fmtAt(b.at)) + ' · ' + esc(b.files) + ' files · ' + esc(fmtBytes(b.bytes)) +
              (b.reason ? ' · ' + esc(b.reason) : '') +
              (b.push && (b.push.github || b.push.generic) ? ' · ☁️' : '') +
            '</span></span>' +
            '<span style="flex:0 0 auto;display:flex;gap:4px;">' +
              '<button type="button" class="sec-btn" style="padding:2px 7px;" data-cdr-act="download" data-id="' + esc(b.id) + '">⬇</button>' +
              (armed
                ? '<button type="button" class="sec-btn" style="padding:2px 7px;background:#b91c1c;color:#fff;" data-cdr-act="restore-yes" data-id="' + esc(b.id) + '">Confirm restore</button>' +
                  '<button type="button" class="sec-btn" style="padding:2px 7px;" data-cdr-act="restore-no">Cancel</button>'
                : '<button type="button" class="sec-btn" style="padding:2px 7px;" data-cdr-act="restore-arm" data-id="' + esc(b.id) + '">♻ Restore</button>') +
            '</span></div>';
        });
        box.innerHTML = h;
      })
      .catch(function () { box.innerHTML = '<div style="color:#b91c1c;">Archive list failed to load.</div>'; });
  }

  function load(silent) {
    if (busy) return;
    fetch(apiBase() + '/api/autonomous/dr/status', { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401) { badge('OWNER LOGIN', '#64748b'); var b = document.getElementById('cdrBody'); if (b) b.innerHTML = 'Owner login required to view cloud backups and disaster recovery. Sign in on the Trading tab.'; return null; }
        if (r.status === 423) { badge('AUTO-SAFE', '#b45309'); var b2 = document.getElementById('cdrBody'); if (b2) b2.innerHTML = 'Auto-Safe Mode is active — sensitive DR actions are paused. Clear Auto-Safe in Security Center to manage backups.'; return null; }
        return r.json();
      })
      .then(function (j) { if (j && j.ok) renderStatus(j); })
      .catch(function () { if (!silent) { var b = document.getElementById('cdrBody'); if (b) b.innerHTML = '<span style="color:#b91c1c;">DR status unavailable.</span>'; } });
  }

  function doBackup() {
    if (busy) return;
    busy = true; badge('BACKING UP…', '#1d4ed8');
    showBox('<div>Creating encrypted backup and replicating offsite (if configured)…</div>');
    fetch(apiBase() + '/api/autonomous/dr/backup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        busy = false;
        if (!res.ok || !res.j.ok) { badge('BACKUP FAILED', '#b91c1c'); showBox('<div style="color:#b91c1c;">Backup failed: ' + esc((res.j && res.j.error) || 'unknown error') + '</div>'); return; }
        var m = res.j.backup || {};
        var push = m.push || {};
        var lines = ['<div style="color:#15803d;font-weight:700;">✓ Backup ' + esc(m.id) + ' created (' + esc(m.files) + ' files, ' + esc(fmtBytes(m.bytes)) + ').</div>'];
        if (push.github) lines.push('<div>GitHub offsite: ' + (push.github.ok ? '<b style="color:#15803d;">replicated ✓</b>' : '<span style="color:#b91c1c;">failed (' + esc(push.github.status || push.github.error) + ')</span>') + '</div>');
        if (push.generic) lines.push('<div>HTTPS offsite: ' + (push.generic.ok ? '<b style="color:#15803d;">replicated ✓</b>' : '<span style="color:#b91c1c;">failed (' + esc(push.generic.status || push.generic.error) + ')</span>') + '</div>');
        if (!push.github && !push.generic) lines.push('<div style="color:var(--mut);">Local backup only. Set DR_GH_REPO+DR_GH_TOKEN or DR_REMOTE_URL in the host secrets for offsite replication.</div>');
        showBox(lines.join(''));
        load(true);
      })
      .catch(function (e) { busy = false; badge('BACKUP FAILED', '#b91c1c'); showBox('<div style="color:#b91c1c;">Backup request failed: ' + esc(e.message) + '</div>'); });
  }

  function doDrill() {
    if (busy) return;
    busy = true; badge('DRILL RUNNING…', '#1d4ed8');
    showBox('<div>Running real disaster drill: temp backup → total data loss → restore → verify + endpoint probes (up to ~20s)…</div>');
    fetch(apiBase() + '/api/autonomous/dr/drill', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        busy = false;
        if (!res.ok || !res.j.ok) { badge('DRILL FAILED', '#b91c1c'); showBox('<div style="color:#b91c1c;">Drill failed to run: ' + esc((res.j && res.j.error) || 'unknown') + '</div>'); return; }
        var rep = res.j.report || {};
        var row = function (name, x) { return '<div>' + (x && x.ok ? '<span style="color:#15803d;font-weight:700;">✓</span>' : '<span style="color:#b91c1c;font-weight:700;">✗</span>') + ' ' + name + '</div>'; };
        var h = '<div style="font-weight:700;margin-bottom:4px;">DR Drill Report — ' + esc(fmtAt(rep.at)) + '</div>' +
          row('Backup → wipe → restore → hash match', rep.backupRestore) +
          row('Tampered backup rejected (GCM auth)', rep.tamperDetection) +
          row('Path-traversal bundle blocked', rep.pathTraversal) +
          '<div>Failover endpoints healthy: <b>' + esc(rep.endpointsHealthy) + '/' + esc(rep.endpointsTotal) + '</b></div>';
        (rep.endpoints || []).forEach(function (e) {
          h += '<div style="color:var(--mut);padding-left:12px;">' + (e.healthy ? '✓' : '✗') + ' ' + esc(e.url) + ' · ' + esc(e.status || 'ERR') + ' · ' + esc(e.ms) + 'ms' + (e.error ? ' · ' + esc(e.error) : '') + '</div>';
        });
        if (rep.error) h += '<div style="color:#b91c1c;">' + esc(rep.error) + '</div>';
        var box = document.getElementById('cdrBox');
        if (box) { box.setAttribute('data-mode', 'drill'); box.setAttribute('data-drill-html', h); }
        showBox(h);
        load(true);
      })
      .catch(function (e) { busy = false; badge('DRILL ERROR', '#b91c1c'); showBox('<div style="color:#b91c1c;">Drill request failed: ' + esc(e.message) + '</div>'); });
  }

  function doRestore(id) {
    if (busy) return;
    busy = true;
    showBox('<div>Restoring ' + esc(id) + ' — a safety snapshot of current data is taken first…</div>');
    fetch(apiBase() + '/api/autonomous/dr/restore', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, confirm: 'RESTORE' })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        busy = false; armedRestore = null;
        if (!res.ok || !res.j.ok) { showBox('<div style="color:#b91c1c;">Restore failed: ' + esc((res.j && res.j.error) || 'unknown') + '</div>'); return; }
        var o = res.j.restore || {};
        showBox('<div style="color:#15803d;font-weight:700;">✓ Restored ' + esc(o.count) + ' files from ' + esc(id) + '.</div>' +
          '<div style="color:var(--mut);">Safety snapshot before restore: ' + esc(o.safetyBackup || 'none') + '. Refresh the app to reload restored state.</div>');
        load(true);
      })
      .catch(function (e) { busy = false; showBox('<div style="color:#b91c1c;">Restore request failed: ' + esc(e.message) + '</div>'); });
  }

  function verifyChain() {
    showBox('<div>Verifying encrypted backup hash chain…</div>');
    fetch(apiBase() + '/api/autonomous/dr/chain', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        var c = res.j && res.j.chain;
        if (!res.ok || !c) { showBox('<div style="color:#b91c1c;">Chain check failed: ' + esc((res.j && res.j.error) || 'unavailable') + '</div>'); return; }
        var h = '<div style="font-weight:700;margin-bottom:4px;">🔗 Backup hash chain — ' + (c.ok ? '<span style="color:#15803d;">INTACT ✓</span>' : '<span style="color:#b91c1c;">BROKEN ✗</span>') + '</div>';
        h += '<div>Archives: <b>' + esc(c.count) + '</b> · latest seq: <b>' + esc(c.seq) + '</b></div>';
        h += '<div style="color:var(--mut);margin:3px 0;">' + esc(c.note || '') + '</div>';
        if (c.broken && c.broken.length) {
          h += '<div style="border-top:1px solid var(--line);margin-top:5px;padding-top:5px;">';
          c.broken.slice(0, 8).forEach(function (b) { h += '<div style="color:#b91c1c;">✗ ' + esc(b.id) + ' — ' + esc(b.reason) + '</div>'; });
          h += '</div>';
        }
        if (c.indexNote) h += '<div style="color:var(--mut);margin-top:4px;">Index: ' + esc(c.indexNote) + (c.indexOk ? ' ✓' : ' ⚠') + '</div>';
        showBox(h);
      })
      .catch(function (e) { showBox('<div style="color:#b91c1c;">Chain request failed: ' + esc(e.message) + '</div>'); });
  }

  function cfgInput(id, label, val, placeholder, type) {
    return '<label style="display:block;margin:6px 0 2px;color:var(--mut);">' + label + '</label>' +
      '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val || '') + '" placeholder="' + esc(placeholder || '') + '" ' +
      'style="width:100%;background:#0a1220;border:1px solid var(--line);border-radius:8px;color:var(--tx);padding:7px 9px;font-size:11.5px;">';
  }

  function toggleConfig() {
    var box = document.getElementById('cdrCfgBox');
    if (!box) return;
    if (box.style.display !== 'none') { box.style.display = 'none'; box.innerHTML = ''; return; }
    box.style.display = 'block';
    box.innerHTML = '<div style="color:var(--mut);">Loading offsite configuration…</div>';
    fetch(apiBase() + '/api/autonomous/dr/config', { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok || !res.j.ok) { box.innerHTML = '<div style="color:#b91c1c;">Config unavailable (owner login required).</div>'; return; }
        var c = res.j.config || {};
        box.innerHTML =
          '<div style="font-weight:700;margin-bottom:2px;">☁️ Offsite encrypted backup copy</div>' +
          '<div style="color:var(--mut);margin-bottom:4px;">Backups stay AES-256 encrypted. Tokens are saved encrypted in the server vault and never returned to the page. Environment variables override these fields.</div>' +
          cfgInput('cdrGhRepo', 'GitHub backup repo (owner/repo, ideally PRIVATE)', c.ghRepo, 'vishwajeetpar666-ops/stock-radar-dr-backups') +
          cfgInput('cdrGhBranch', 'Branch', c.ghBranch || 'main', 'main') +
          cfgInput('cdrGhToken', 'GitHub token' + (c.hasGhToken ? ' (saved — leave blank to keep)' : ''), '', c.hasGhToken ? '•••••••• saved' : 'fine-grained Contents: read/write on backup repo only', 'password') +
          cfgInput('cdrRemoteUrl', 'Or generic HTTPS endpoint (PUT URL prefix)', c.remoteUrl, 'https://your-store.example.com/dr') +
          cfgInput('cdrRemoteToken', 'HTTPS bearer token' + (c.hasRemoteToken ? ' (saved — leave blank to keep)' : ''), '', c.hasRemoteToken ? '•••••••• saved' : 'optional', 'password') +
          '<div style="display:flex;gap:6px;margin-top:9px;flex-wrap:wrap;">' +
            '<button type="button" class="sec-btn" id="cdrCfgSave" style="background:#15803d;color:#fff;">💾 Save offsite config</button>' +
            '<span id="cdrCfgMsg" style="font-size:11px;align-self:center;color:var(--mut);"></span>' +
          '</div>' +
          '<div style="margin-top:7px;font-size:10.5px;color:var(--mut);">Current effective target: GitHub <b>' + (c.effective && c.effective.github ? 'ON' : 'off') + '</b> · HTTPS <b>' + (c.effective && c.effective.generic ? 'ON' : 'off') + '</b>' + (c.tokenFromEnv ? ' · 🔑 env-managed token' : '') + '</div>';
        document.getElementById('cdrCfgSave').addEventListener('click', saveConfig);
      })
      .catch(function (e) { box.innerHTML = '<div style="color:#b91c1c;">Config load failed: ' + esc(e.message) + '</div>'; });
  }

  function saveConfig() {
    var msg = document.getElementById('cdrCfgMsg');
    var payload = {
      ghRepo: (document.getElementById('cdrGhRepo') || {}).value || '',
      ghBranch: (document.getElementById('cdrGhBranch') || {}).value || 'main',
      ghToken: (document.getElementById('cdrGhToken') || {}).value || '',
      remoteUrl: (document.getElementById('cdrRemoteUrl') || {}).value || '',
      remoteToken: (document.getElementById('cdrRemoteToken') || {}).value || ''
    };
    if (msg) { msg.style.color = 'var(--mut)'; msg.textContent = 'Saving…'; }
    fetch(apiBase() + '/api/autonomous/dr/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (res.ok && res.j.ok) { if (msg) { msg.style.color = '#15803d'; msg.textContent = '✓ Saved. The next backup copies offsite.'; } }
        else { if (msg) { msg.style.color = '#b91c1c'; msg.textContent = (res.j && res.j.error) || 'Save failed'; } }
      })
      .catch(function (e) { if (msg) { msg.style.color = '#b91c1c'; msg.textContent = e.message; } });
  }

  function boot() {
    mountCard();
    load(false);
    setInterval(function () {
      try { if (document.visibilityState === 'visible') { mountCard(); load(true); } } catch (e) {}
    }, 60000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
