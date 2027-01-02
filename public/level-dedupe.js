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

  return {
    VERSION: '1.0',
    DEFAULT_TOL_PCT: DEFAULT_TOL_PCT,
    isNear: isNear,
    collapse: collapse,
    partitionAgainst: partitionAgainst
  };
});
