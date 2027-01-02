/* ====================================================================
   STOCK RADAR — SHARED LEVEL DEDUPE (v259)

   Single source of truth for "are these two chart price levels the same
   line?". The Decision Desk overlay and the Chart Brain both draw
   support/resistance/POC lines. Without coordination the chart gets two
   near-identical lines (different colours/titles) on the same price.

   Pure, deterministic, DOM-free so it is unit-tested and shared by both
   drawers. Trade plan lines (entry/stop/targets) are intentionally NOT
   deduped here — they carry engine-specific meaning.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.LevelDedupe = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var DEFAULT_TOL_PCT = 0.0035; /* 0.35% — below this two lines visually overlap */

  function num(p) { var x = Number(p); return isFinite(x) && x > 0 ? x : null; }

  /* Relative proximity: |a-b| / max(|a|,|b|) <= tol. Safe around 0. */
  function isNear(a, b, tolPct) {
    var x = num(a), y = num(b);
    if (x == null || y == null) return false;
    var tol = Number(tolPct) > 0 ? Number(tolPct) : DEFAULT_TOL_PCT;
    var base = Math.max(Math.abs(x), Math.abs(y), 1e-9);
    return Math.abs(x - y) / base <= tol + 1e-12;
  }

  /* Collapse a candidate list where neighbouring-in-price entries describe
     the same level. Keeps the first/highest-score representative.
     Input items: { price, score?, role?, ... }. Returns new array. */
  function collapse(levels, tolPct) {
    if (!Array.isArray(levels)) return [];
    var tol = Number(tolPct) > 0 ? Number(tolPct) : DEFAULT_TOL_PCT;
    var sorted = levels.filter(function (l) { return l && num(l.price) != null; })
      .slice()
      .sort(function (a, b) { return num(a.price) - num(b.price); });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      var cur = sorted[i];
      var merged = false;
      /* compare against the last accepted line near this price (sorted list) */
      for (var j = out.length - 1; j >= 0; j--) {
        var acc = out[j];
        if (num(acc.price) != null && Math.abs(num(cur.price) - num(acc.price)) / Math.max(num(acc.price), 1e-9) <= tol + 1e-12) {
          /* keep whichever has the stronger score; preserve first on ties */
          var cs = Number(cur.score) || 0, as = Number(acc.score) || 0;
          if (cs > as) out[j] = cur;
          merged = true;
          break;
        }
        /* once price gap exceeds tolerance going backwards, older ones are farther */
        if (num(acc.price) != null && num(cur.price) - num(acc.price) > num(acc.price) * tol * 3) break;
      }
      if (!merged) out.push(cur);
    }
    return out;
  }

  /* Partition candidates against prices already drawn by another module.
     Returns { draw, duplicates } where duplicates carry the matched price. */
  function partitionAgainst(existingPrices, candidates, tolPct) {
    var tol = Number(tolPct) > 0 ? Number(tolPct) : DEFAULT_TOL_PCT;
    var existing = (Array.isArray(existingPrices) ? existingPrices : []).map(num).filter(function (p) { return p != null; });
    var draw = [], duplicates = [];
    var selfKept = [];
    var list = collapse(candidates || [], tol);
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var p = num(c.price);
      var hit = null;
      for (var k = 0; k < existing.length; k++) {
        if (isNear(p, existing[k], tol)) { hit = existing[k]; break; }
      }
      /* also avoid dupes within this same batch after collapse (collapse already handles) */
      if (hit == null) {
        for (var m = 0; m < selfKept.length; m++) if (isNear(p, selfKept[m], tol)) { hit = selfKept[m]; break; }
      }
      if (hit == null) { selfKept.push(p); draw.push(c); }
      else duplicates.push({ candidate: c, matchedPrice: hit });
    }
    return { draw: draw, duplicates: duplicates };
  }

  /* ---------------- runtime cross-drawer registry ----------------
     Both the Desk overlay and the Chart Brain draw trade-plan price lines.
     This tiny registry lets a drawer ask "is an ENTRY/STOP/TARGET line at
     this price already owned by the OTHER drawer?" so toggling/redrawing
     either panel never stacks duplicate plan lines. Pure state, no DOM. */
  function planKind(k) {
    var s = String(k || '').toLowerCase().trim();
    var head = s.split(/[\s:]+/)[0] || '';
    if (/entry|enter|^e$/.test(s) || head === 'entry') return 'entry';
    if (/stop|\bsl\b/.test(s) || head === 'stop' || head === 'sl') return 'stop';
    if (/target|tgt|\btp\b|take/.test(s) || head === 'tgt' || head === 'tp' || /^t[0-9]$/.test(head)) return 'target';
    return 'other';
  }

  function coordinatePlanLines(existing, candidates, tolPct) {
    var tol = Number(tolPct) > 0 ? Number(tolPct) : DEFAULT_TOL_PCT;
    var ex = (Array.isArray(existing) ? existing : []).map(function (l) {
      return { price: num(l && l.price), kind: planKind(l && (l.kind || l.title)) };
    }).filter(function (l) { return l.price != null; });
    var draw = [], duplicates = [];
    (Array.isArray(candidates) ? candidates : []).forEach(function (c) {
      var price = num(c && c.price);
      if (price == null) return;
      var kind = planKind(c.kind || c.title);
      var hit = null;
      for (var i = 0; i < ex.length; i++) {
        if (ex[i].kind !== kind) continue;
        if (isNear(price, ex[i].price, tol)) { hit = ex[i]; break; }
      }
      if (hit) duplicates.push({ candidate: c, matched: hit });
      else draw.push(c);
    });
    return { draw: draw, duplicates: duplicates };
  }

  function createRegistry() {
    var entries = []; /* {source, kind, price, title} */
    return {
      clear: function (source) { entries = entries.filter(function (e) { return e.source !== source; }); },
      entries: function (source) { return entries.filter(function (e) { return !source || e.source === source; }); },
      /* Claim a plan line. Returns false when the OTHER source already owns
         the same kind of line at a near-identical price. */
      claim: function (source, line, tolPct) {
        var price = num(line && line.price);
        if (price == null || !source) return true;
        var kind = planKind(line.kind || line.title);
        var tol = Number(tolPct) > 0 ? Number(tolPct) : DEFAULT_TOL_PCT;
        for (var i = 0; i < entries.length; i++) {
          var e = entries[i];
          if (e.source === source) continue;
          if (e.kind !== kind) continue;
          if (isNear(price, e.price, tol)) return false;
        }
        entries.push({ source: source, kind: kind, price: price, title: String(line.title || '') });
        return true;
      }
    };
  }

  var sharedRegistry = createRegistry();

  return {
    VERSION: '1.1',
    DEFAULT_TOL_PCT: DEFAULT_TOL_PCT,
    isNear: isNear,
    collapse: collapse,
    partitionAgainst: partitionAgainst,
    planKind: planKind,
    coordinatePlanLines: coordinatePlanLines,
    createRegistry: createRegistry,
    registry: sharedRegistry
  };
});
