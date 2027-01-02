/* ====================================================================
   STOCK RADAR — RANSOMWARE CANARY + MASS-FILE TAMPER WATCH (v262)

   A tiny, honest host/data-directory tripwire layer:

   1. CANARY DECOYS: files with realistic document names + unique markers
      inside data/canary/ that the application never reads or writes.
      Ransomware that enumerates/encrypts nearby user/data files is very
      likely to touch these -> hash/delete change is a strong signal.

   2. RANSOM NOTE / RANSOM EXTENSION detection (DECRYPT*.txt, *.locked,
      *.encrypted, *.ransom, HOW_TO_RECOVER*).

   3. MASS TAMPER heuristics on the app data dir: many files deleted in one
      interval (encryption + cleanup / wiper pattern) or multiple structured
      JSON/key files rewritten into HIGH-ENTROPY (encrypted-looking) content.

   The detection DECISION is pure (analyzeSnapshots) so thresholds and
   false-positive resistance are unit tested. Filesystem helpers create and
   verify decoys and take cheap hash snapshots.

   LIMIT: this watches the app data directory (and its canary folder) on the
   attached volume/container. It is not a whole-disk EDR and cannot see
   encryption elsewhere on a host. It never deletes or modifies user data —
   it only reports and can arm Auto-Safe via the server.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.RansomwareCanary = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';
  var CANARY_DIR = 'canary';
  var MANIFEST = 'canary-manifest.json';

  /* Conservative thresholds — normal app bursts (DR restore rewrites JSON,
     backup rotation deletes ~1 .drb) stay well below these. */
  var DEFAULTS = {
    deleteThreshold: 8,          /* >= 8 known files vanished in one scan */
    entropyFilesThreshold: 3,    /* >= 3 structured files became high-entropy */
    entropyChangedTotal: 5,       /*   among >= 5 changed structured files */
    entropyBits: 7.2             /* Shannon bits/byte for encrypted content */
  };

  var RANSOM_NOTE_RE = /(^|[/\\])(?:read[_-]?me|decrypt|how[_-]?to[_-]?recover|recovery[_-]?instructions|your[_-]?files)[^/\\]{0,40}\.(?:txt|html?|hta)$/i;
  var RANSOM_EXT_RE = /\.(?:locked|encrypted|ransom|crypt|enc)$/i;
  var STRUCTURED_RE = /\.(?:json|key|txt)$/i;

  function entropyBits(buf) {
    if (!buf || !buf.length) return 0;
    var sample = buf.length > 16384 ? Buffer.concat([buf.slice(0, 8192), buf.slice(buf.length - 8192)]) : buf;
    var freq = new Array(256).fill(0);
    for (var i = 0; i < sample.length; i++) freq[sample[i]]++;
    var h = 0;
    for (var j = 0; j < 256; j++) {
      if (!freq[j]) continue;
      var p = freq[j] / sample.length;
      h -= p * Math.log2(p);
    }
    return h;
  }

  function isRansomNote(name) { return RANSOM_NOTE_RE.test(String(name || '')) || RANSOM_EXT_RE.test(String(name || '')); }

  /* ---------------- PURE decision ----------------
     prev/curr snapshots:
       { files: { rel: { sha } }, canary: { ok, broken:[], missing:[] },
         notes: [rel...], highEntropyChanged: [rel...] }
     curr also carries changed/deleted/added arrays (see diffSnapshots). */
  function analyzeSnapshots(prev, curr, opts) {
    var cfg = Object.assign({}, DEFAULTS, opts || {});
    var signals = [];
    var critical = false;
    var warning = false;

    if (!curr) return { ransomware: false, level: 'unknown', signals: ['no current snapshot'] };

    /* 1. canary tripwire */
    if (curr.canary) {
      if (Array.isArray(curr.canary.broken) && curr.canary.broken.length) {
        critical = true;
        signals.push('Canary decoy modified/encrypted: ' + curr.canary.broken.slice(0, 4).join(', '));
      }
      if (Array.isArray(curr.canary.missing) && curr.canary.missing.length) {
        critical = true;
        signals.push('Canary decoy deleted: ' + curr.canary.missing.slice(0, 4).join(', '));
      }
    }

    /* 2. ransom notes / extensions */
    var notes = Array.isArray(curr.notes) ? curr.notes : [];
    if (notes.length) {
      critical = true;
      signals.push('Ransom note / encrypted extension file(s): ' + notes.slice(0, 5).join(', '));
    }

    /* 3. mass deletion of previously known files */
    var deleted = Array.isArray(curr.deleted) ? curr.deleted : [];
    if (deleted.length >= cfg.deleteThreshold) {
      critical = true;
      signals.push(deleted.length + ' data files disappeared in one interval (mass deletion / wiper pattern).');
    } else if (deleted.length >= Math.ceil(cfg.deleteThreshold / 2)) {
      warning = true;
      signals.push(deleted.length + ' files deleted (elevated).');
    }

    /* 4. mass encryption-like rewrites */
    var high = Array.isArray(curr.highEntropyChanged) ? curr.highEntropyChanged : [];
    var changed = Array.isArray(curr.changed) ? curr.changed : [];
    if (high.length >= cfg.entropyFilesThreshold && changed.length >= cfg.entropyChangedTotal) {
      critical = true;
      signals.push(high.length + ' structured files rewritten into high-entropy (encrypted-looking) content among ' + changed.length + ' changed.');
    }

    var level = critical ? 'critical' : warning ? 'warning' : 'normal';
    return {
      ransomware: critical,
      level: level,
      signals: signals,
      counts: {
        changed: changed.length, deleted: deleted.length,
        added: (curr.added || []).length, highEntropy: high.length,
        notes: notes.length,
        canaryBroken: curr.canary ? (curr.canary.broken || []).length + (curr.canary.missing || []).length : 0
      }
    };
  }

  /* Compare two file maps and classify changes. */
  function diffSnapshots(prev, curr) {
    var pf = (prev && prev.files) || {};
    var cf = (curr && curr.files) || {};
    var changed = [], deleted = [], added = [];
    Object.keys(pf).forEach(function (rel) {
      if (!cf[rel]) deleted.push(rel);
      else if (pf[rel].sha !== cf[rel].sha) changed.push(rel);
    });
    Object.keys(cf).forEach(function (rel) { if (!pf[rel]) added.push(rel); });
    return { changed: changed, deleted: deleted, added: added };
  }

  /* ---------------- filesystem helpers (loaded lazily so the pure core
     stays browser-safe if this file is ever bundled) ---------------- */
  function fsx() { return require('fs'); }
  function pathx() { return require('path'); }
  function cryptox() { return require('crypto'); }

  var DECOYS = [
    { name: 'Financial-Report-2026.docx', body: 'PK\u0003\u0004CANARY-DOCX-STOCKRADAR-7f3a9c\nQuarterly financial report decoy. CanaryToken marker: SR-CANARY-ALPHA-2026\n' },
    { name: 'Portfolio-Backup.xlsx', body: 'PK\u0003\u0004CANARY-XLSX-STOCKRADAR-2b81de\nHoldings backup decoy. Marker SR-CANARY-BRAVO-2026\n' },
    { name: 'Tax-Documents-2025.pdf', body: '%PDF-1.4\nCANARY-PDF-STOCKRADAR-91ac44\nTax documents decoy. Marker SR-CANARY-CHARLIE-2026\n%%EOF\n' },
    { name: 'Scan-0042.jpg', body: '\u00ff\u00d8\u00ff\u00e0CANARY-JPG-STOCKRADAR-55dd01\nImage decoy marker SR-CANARY-DELTA-2026\n\u00ff\u00d9\n' },
    { name: 'Passwords-Export.txt', body: 'Stock Radar canary file — DO NOT EDIT OR DELETE.\nCANARY PASSWORD VAULT DECOY. Marker SR-CANARY-ECHO-2026\n' }
  ];

  function canaryPath(dataDir) { return pathx().join(dataDir, CANARY_DIR); }
  function manifestPath(dataDir) { return pathx().join(canaryPath(dataDir), MANIFEST); }

  function ensureCanary(dataDir) {
    var fs = fsx(), path = pathx(), crypto = cryptox();
    var dir = canaryPath(dataDir);
    fs.mkdirSync(dir, { recursive: true });
    var manifest = { version: VERSION, createdAt: Date.now(), files: [] };
    var existing = null;
    try { existing = JSON.parse(fs.readFileSync(manifestPath(dataDir), 'utf8')); } catch (e) { existing = null; }
    DECOYS.forEach(function (d) {
      var fp = path.join(dir, d.name);
      var body = Buffer.from(d.body, 'utf8');
      var sha = crypto.createHash('sha256').update(body).digest('hex');
      if (!fs.existsSync(fp)) { try { fs.writeFileSync(fp, body, { mode: 0o600 }); } catch (e) {} }
      manifest.files.push({ name: d.name, sha: sha, size: body.length });
    });
    /* preserve createdAt if a manifest already existed */
    if (existing && existing.createdAt) manifest.createdAt = existing.createdAt;
    try { fs.writeFileSync(manifestPath(dataDir), JSON.stringify(manifest, null, 2), { mode: 0o600 }); } catch (e) {}
    return manifest.files.length;
  }

  function verifyCanary(dataDir) {
    var fs = fsx(), path = pathx(), crypto = cryptox();
    var manifest;
    try { manifest = JSON.parse(fs.readFileSync(manifestPath(dataDir), 'utf8')); }
    catch (e) { return { ok: false, broken: [], missing: DECOYS.map(function (d) { return d.name; }), error: 'manifest missing' }; }
    var broken = [], missing = [];
    (manifest.files || []).forEach(function (f) {
      var fp = path.join(canaryPath(dataDir), f.name);
      if (!fs.existsSync(fp)) { missing.push(f.name); return; }
      var sha = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
      if (sha !== f.sha) broken.push(f.name);
    });
    return { ok: broken.length === 0 && missing.length === 0, broken: broken, missing: missing };
  }

  /* Snapshot top-level data files + canary integrity + ransom-note names.
     Changed-file entropy is computed for structured files vs prev hashes. */
  function snapshot(dataDir, prev) {
    var fs = fsx(), path = pathx(), crypto = cryptox();
    var files = {};
    var notes = [];
    var highEntropyChanged = [];
    var dir = dataDir;
    var names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { names = []; }
    names.forEach(function (ent) {
      if (!ent.isFile()) return;                 /* canary/ is a subdir; backups are files */
      var rel = ent.name;
      var fp = path.join(dir, rel);
      if (isRansomNote(rel)) notes.push(rel);
      try {
        var buf = fs.readFileSync(fp);
        var sha = crypto.createHash('sha256').update(buf).digest('hex');
        files[rel] = { sha: sha, size: buf.length };
        if (prev && prev.files && prev.files[rel] && prev.files[rel].sha !== sha && STRUCTURED_RE.test(rel)) {
          if (entropyBits(buf) >= DEFAULTS.entropyBits) highEntropyChanged.push(rel);
        }
      } catch (e) { /* unreadable file skipped */ }
    });
    /* canary dir: ransom notes + integrity */
    try {
      fs.readdirSync(canaryPath(dataDir)).forEach(function (n) { if (isRansomNote(n)) notes.push(CANARY_DIR + '/' + n); });
    } catch (e) {}
    var canary = verifyCanary(dataDir);
    var snap = { at: Date.now(), files: files, notes: notes, highEntropyChanged: highEntropyChanged, canary: canary };
    if (prev) {
      var d = diffSnapshots(prev, snap);
      snap.changed = d.changed; snap.deleted = d.deleted; snap.added = d.added;
    }
    return snap;
  }

  return {
    VERSION: VERSION, DEFAULTS: DEFAULTS,
    entropyBits: entropyBits, isRansomNote: isRansomNote,
    analyzeSnapshots: analyzeSnapshots, diffSnapshots: diffSnapshots,
    ensureCanary: ensureCanary, verifyCanary: verifyCanary, snapshot: snapshot,
    CANARY_DIR: CANARY_DIR
  };
});
