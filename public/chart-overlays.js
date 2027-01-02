/* ====================================================================
   STOCK RADAR — CHART OVERLAYS (v1.0)
   Draws the AI Decision Desk's structure directly on the candles as
   price lines:
     - nearest support / resistance (+ second-level dashed levels)
     - volume POC
     - Smart Plan: entry zone mid, structural stop, 1R / 2R / 3R targets
     - nearest unmitigated Fair Value Gaps (dashed edges)
   Everything is derived from the same real OHLCV candles as the Desk.
   UMD: browser (window.ChartOverlays) and Node (module.exports) for tests.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./decision-desk.js'));
  else root.ChartOverlays = factory(root.DecisionDesk);
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (DD) {
  var COL = {
    res: 'rgba(246,70,93,0.80)', res2: 'rgba(246,70,93,0.38)',
    sup: 'rgba(14,203,129,0.80)', sup2: 'rgba(14,203,129,0.38)',
    poc: 'rgba(240,185,11,0.60)',
    entry: 'rgba(74,158,255,0.95)',
    stop: 'rgba(246,70,93,0.95)',
    target: 'rgba(14,203,129,0.90)', target2: 'rgba(14,203,129,0.50)',
    fvgBull: 'rgba(14,203,129,0.26)', fvgBear: 'rgba(246,70,93,0.26)'
  };

  function okPrice(p) { return p != null && isFinite(Number(p)) && Number(p) > 0; }
  function push(list, price, color, width, style, axis, title) {
    if (!okPrice(price)) return;
    list.push({ price: Number(price), color: color, lineWidth: width, lineStyle: style, axisLabelVisible: !!axis, title: title || '' });
  }

  /* Pure: turn a DecisionDesk.decisionBrief() result into price-line specs. */
  function buildOverlays(brief) {
    var out = [];
    if (!brief || !brief.ok) return out;
    var lv = brief.levels;
    if (lv && lv.ok) {
      var all = Array.isArray(lv.levels) ? lv.levels.filter(function (l) { return l && okPrice(l.price); }) : [];
      var sup = all.filter(function (l) { return l.role === 'support'; }).sort(function (a, b) { return b.price - a.price; });
      var res = all.filter(function (l) { return l.role === 'resistance'; }).sort(function (a, b) { return a.price - b.price; });
      // nearest first, then one second-level dashed line each side
      if (res[0]) push(out, res[0].price, COL.res, 2, 0, true, 'R ' + res[0].price);
      if (res[1]) push(out, res[1].price, COL.res2, 1, 2, false, 'R2 ' + res[1].price);
      if (sup[0]) push(out, sup[0].price, COL.sup, 2, 0, true, 'S ' + sup[0].price);
      if (sup[1]) push(out, sup[1].price, COL.sup2, 1, 2, false, 'S2 ' + sup[1].price);
    }
    var kl = brief.keyLevels || {};
    if (okPrice(kl.poc)) push(out, kl.poc, COL.poc, 1, 2, false, 'POC ' + kl.poc);

    // Smart plan — only draw trade levels when the Desk is NOT on WAIT
    var p = brief.plan;
    if (p && p.ok && !p.noTrade) {
      var isBuy = p.side === 'BUY';
      if (okPrice(p.entry)) push(out, p.entry, COL.entry, 1, 2, true, (isBuy ? '▲ ENTRY ' : '▼ ENTRY ') + p.entry);
      if (okPrice(p.stop)) push(out, p.stop, COL.stop, 2, 0, true, 'STOP ' + p.stop);
      var tg = Array.isArray(p.targets) ? p.targets : [];
      for (var i = 0; i < Math.min(3, tg.length); i++) {
        push(out, tg[i], i === 0 ? COL.target : COL.target2, 1, 2, i === 0, 'T' + (i + 1) + ' ' + tg[i]);
      }
    }

    // Nearest unmitigated Fair Value Gaps (edges only, no axis labels)
    var liq = brief.liquidity;
    if (liq && liq.ok && Array.isArray(liq.unmitigated)) {
      var gaps = liq.unmitigated.slice(0, 2);
      for (var g = 0; g < gaps.length; g++) {
        var z = gaps[g];
        var zc = z.type === 'bullish' ? COL.fvgBull : COL.fvgBear;
        push(out, z.low, zc, 1, 2, false, '');
        push(out, z.high, zc, 1, 2, false, '');
      }
    }
    return out;
  }

  /* v259: collapse visually-identical specs before drawing so the Desk never
     creates two overlapping lines itself. */
  function dedupeSpecs(specs) {
    var out = [];
    for (var i = 0; i < specs.length; i++) {
      var p = specs[i].price, dup = false;
      for (var j = 0; j < out.length; j++) {
        var q = out[j].price;
        if (q > 0 && Math.abs(p - q) / Math.max(q, 1e-9) <= 0.0035) { dup = true; break; }
      }
      if (!dup) out.push(specs[i]);
    }
    return out;
  }

  /* Compact one-line legend text for the chart corner. */
  function legendText(brief) {
    if (!brief || !brief.ok) return '';
    var kl = brief.keyLevels || {}, parts = [];
    if (brief.levels && brief.levels.ok) {
      if (kl.support != null) parts.push('S ' + kl.support);
      if (kl.resistance != null) parts.push('R ' + kl.resistance);
    }
    if (kl.poc != null) parts.push('POC ' + kl.poc);
    if (brief.plan && brief.plan.ok && !brief.plan.noTrade) parts.push(brief.plan.side + ' ' + brief.plan.conviction + '%');
    else if (brief.action === 'WAIT') parts.push('WAIT');
    if (!parts.length) return '';
    return 'DESK · ' + parts.join(' · ');
  }

  /* ---------------- browser drawing ---------------- */
  var _lines = [], _sig = '', _series = null, _brief = null;

  function ld() {
    try { if (typeof window !== 'undefined' && window.LevelDedupe && window.LevelDedupe.registry) return window.LevelDedupe; } catch (e) {}
    try { return require('./level-dedupe.js'); } catch (e2) { return null; }
  }
  function coord() { var m = ld(); return m && m.registry ? m.registry : null; }

  function clear() {
    for (var i = 0; i < _lines.length; i++) {
      try { _lines[i].series.removePriceLine(_lines[i].line); } catch (e) { /* chart rebuilt */ }
    }
    _lines = [];
    try { var r = coord(); if (r) r.clear('desk'); } catch (e) {}
    var leg = typeof document !== 'undefined' ? document.getElementById('deskLvLegend') : null;
    if (leg) leg.textContent = '';
  }

  function enabled() {
    try { return !!(window.S && window.S.indOn && typeof window.S.indOn.has === 'function' && window.S.indOn.has('desk')); } catch (e) { return false; }
  }

  function sync(force) {
    if (typeof document === 'undefined' || !window.S) return;
    var S = window.S, cs = S.candleSeries;
    if (!cs) { clear(); return; }
    if (!enabled()) { clear(); _sig = ''; _brief = null; return; }
    var a = S.analysis, raw = a && a.chart && a.chart.candles;
    if (!Array.isArray(raw) || raw.length < 30) { clear(); _sig = ''; _brief = null; return; }
    var last = raw[raw.length - 1];
    var sig = (a.symbol || '') + '|' + (a.timeframe || S.tf || '') + '|' + raw.length + '|' + (last ? last.close : '') + '|' + (last ? (last.time || last.t || '') : '') + '|' + (S.tf || '');
    if (!force && sig === _sig && _series === cs) return;
    clear();
    var brief = null;
    try { brief = window.DecisionDesk ? window.DecisionDesk.decisionBrief(raw) : null; } catch (e) { brief = null; }
    _brief = brief;
    if (brief && brief.ok) {
      var specs = dedupeSpecs(buildOverlays(brief));
      var LD = ld();
      for (var i = 0; i < specs.length; i++) {
        var spec = specs[i];
        /* v264: coordinate trade-plan lines with the Chart Brain drawer so
           ENTRY/STOP/TARGET are never stacked twice at the same price. */
        var pKind = LD ? LD.planKind(spec.title) : 'other';
        if (pKind !== 'other') {
          var reg = coord();
          if (reg && !reg.claim('desk', { price: spec.price, kind: pKind, title: spec.title })) continue;
        }
        try {
          var l = cs.createPriceLine({
            price: spec.price, color: spec.color, lineWidth: spec.lineWidth,
            lineStyle: spec.lineStyle, axisLabelVisible: spec.axisLabelVisible, title: spec.title
          });
          _lines.push({ series: cs, line: l, price: spec.price, title: spec.title || '', kind: pKind });
        } catch (e) { /* older lib */ }
      }
      var host = document.getElementById('candles');
      if (host) {
        var leg = document.getElementById('deskLvLegend');
        if (!leg) {
          leg = document.createElement('div'); leg.id = 'deskLvLegend'; leg.className = 'ch-desk-leg';
          host.appendChild(leg);
        }
        leg.textContent = legendText(brief);
        leg.title = 'Desk overlays: support / resistance, volume POC, Fair Value Gap edges, and Smart Plan entry / stop / targets. Toggle with the Desk button in the indicator bar.';
      }
    }
    _sig = sig; _series = cs;
  }

  function migrate() {
    try {
      var S = window.S; if (!S || !S.indOn) return;
      var stored = JSON.parse(localStorage.getItem('sr-ind') || 'null');
      if (!Array.isArray(stored)) S.indOn.add('desk');
      else if (!localStorage.getItem('sr-desk-migrated')) {
        S.indOn.add('desk');
        localStorage.setItem('sr-ind', JSON.stringify(Array.from(S.indOn)));
        localStorage.setItem('sr-desk-migrated', '1');
      }
    } catch (e) { /* ignore */ }
    try {
      var btn = document.querySelector('#indToggles button[data-ind="desk"]');
      if (btn && window.S && window.S.indOn) btn.classList.toggle('on', window.S.indOn.has('desk'));
    } catch (e2) { /* ignore */ }
  }

  function boot() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    migrate();
    try {
      window.addEventListener('sr:ind-visibility', function () { sync(false); });
      window.addEventListener('sr:chart-rendered', function () { sync(true); });
    } catch (e) { /* ignore */ }
    sync(false);
    var lastView = (document.body && document.body.dataset && document.body.dataset.view) || '';
    var timer = setInterval(function () {
      var v = (document.body && document.body.dataset && document.body.dataset.view) || '';
      if (v === 'chart' && lastView !== 'chart') sync(false);
      else if (window.S && window.S.candleSeries !== _series) sync(false);
      lastView = v;
    }, 1200);
    if (timer && timer.unref) timer.unref();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  function debug() {
    return {
      count: _lines.length, sig: _sig, seriesAttached: !!_series,
      hasBrief: !!(_brief && _brief.ok),
      prices: _lines.map(function (l) { return l.price; }),
      legend: (typeof document !== 'undefined' && document.getElementById('deskLvLegend') && document.getElementById('deskLvLegend').textContent) || ''
    };
  }

  /* v259: prices currently drawn by the Desk, so other drawers (Chart Brain)
     can skip identical S/R lines instead of stacking duplicates. */
  function activeLevels() {
    return _lines.map(function (l) { return { price: l.price, title: l.title || '' }; })
      .filter(function (x) { return x.price > 0; });
  }

  return {
    version: '1.1',
    COLORS: COL,
    buildOverlays: buildOverlays,
    legendText: legendText,
    sync: sync,
    debug: debug,
    activeLevels: activeLevels,
    boot: boot
  };
});
