/* ====================================================================
   STOCK RADAR — SCENARIO CONE → MAIN CHART OVERLAY (v257)

   Draws the Scenario Engine's 5/25/50/75/95 percentile cone directly on
   the main Lightweight-Charts candle chart as five projection lines that
   start at the live candle and extend H bars into the future.

   Design:
   - Pure helpers (barSeconds / futureTimes / buildCone) are unit-tested.
   - The browser controller only reads the already-loaded analysis candles
     (no extra fetch), re-renders on symbol/timeframe/bar-count change and
     cleans up its own series. It never trades and never blocks rendering.
   - Toggle persists in localStorage (sr_cone_on), default ON.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ScenarioCone = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0';
  var STORE_KEY = 'sr_cone_on';
  var HORIZON = 20;
  var SAMPLES = 400;

  /* Median gap between candle timestamps (seconds). Robust to a few gaps. */
  function barSeconds(times) {
    var d = [];
    if (Array.isArray(times)) {
      for (var i = 1; i < times.length; i++) {
        var a = Number(times[i - 1]), b = Number(times[i]);
        if (isFinite(a) && isFinite(b) && b > a) d.push(b - a);
      }
    }
    if (!d.length) return 300;
    d.sort(function (x, y) { return x - y; });
    var m = d.length >> 1;
    return d.length % 2 ? d[m] : Math.round((d[m - 1] + d[m]) / 2);
  }

  /* H future bar times strictly after lastTime, spaced by step seconds. */
  function futureTimes(lastTime, step, h) {
    var last = Math.floor(Number(lastTime));
    var sec = Math.max(1, Math.round(Number(step) || 300));
    var n = Math.max(1, Math.min(120, Math.round(h || HORIZON)));
    var out = [];
    for (var k = 1; k <= n; k++) out.push(last + sec * k);
    return out;
  }

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : d; }

  /* Turn engine output into lightweight-charts line series.
     Each line gets an anchor point at the last candle so the cone visibly
     originates from the current price. */
  function buildCone(forecast, opts) {
    opts = opts || {};
    if (!forecast || forecast.ok !== true || !Array.isArray(forecast.bands) || forecast.bands.length < 2) {
      return { ok: false, reason: (forecast && forecast.reason) || 'No cone bands' };
    }
    var lastTime = Math.floor(num(opts.lastTime, 0));
    if (!(lastTime > 0)) return { ok: false, reason: 'Bad lastTime' };
    var step = Math.max(1, Math.round(num(opts.barSec, 300)));
    var anchor = num(opts.anchorPrice, forecast.lastPrice);
    var bands = forecast.bands.slice(0, HORIZON);
    var times = futureTimes(lastTime, step, bands.length);
    var defs = [
      { key: 'coneP95', field: 'p95', color: 'rgba(246,70,93,.95)', width: 1, style: 2 },
      { key: 'coneP75', field: 'p75', color: 'rgba(240,193,75,.85)', width: 1, style: 2 },
      { key: 'coneP50', field: 'p50', color: '#38bdf8', width: 2, style: 0 },
      { key: 'coneP25', field: 'p25', color: 'rgba(240,193,75,.85)', width: 1, style: 2 },
      { key: 'coneP05', field: 'p05', color: 'rgba(246,70,93,.95)', width: 1, style: 2 }
    ];
    var lines = defs.map(function (d) {
      var data = [{ time: lastTime, value: anchor }];
      for (var i = 0; i < bands.length; i++) {
        var v = num(bands[i][d.field], NaN);
        if (!isFinite(v)) continue;
        data.push({ time: times[i], value: v });
      }
      /* lightweight-charts needs strictly ascending unique times */
      var seen = {}, clean = [];
      data.forEach(function (p) { if (!seen[p.time]) { seen[p.time] = 1; clean.push(p); } });
      return {
        key: d.key, field: d.field, color: d.color, lineWidth: d.width, lineStyle: d.style,
        title: d.field.toUpperCase(), data: clean
      };
    }).filter(function (l) { return l.data.length >= 2; });
    return { ok: lines.length === 5, lines: lines, times: times, barSec: step, horizon: bands.length };
  }

  function candleTimes(candles) {
    var out = [];
    if (Array.isArray(candles)) {
      for (var i = 0; i < candles.length; i++) {
        var t = Number(candles[i] && candles[i].time);
        if (isFinite(t) && t > 0) out.push(t);
      }
    }
    return out;
  }

  /* ---------------- browser controller ---------------- */
  var ctrl = {
    version: VERSION,
    enabled: true,
    series: [],
    chart: null,
    drawnKey: '',
    timer: null,
    chip: null,
    busy: false
  };

  function storeGet() {
    try { return window.localStorage.getItem(STORE_KEY); } catch (e) { return null; }
  }
  function storeSet(v) {
    try { window.localStorage.setItem(STORE_KEY, v ? '1' : '0'); } catch (e) { /* private mode */ }
  }
  ctrl.isEnabled = function () { return ctrl.enabled; };
  ctrl.setEnabled = function (on) {
    ctrl.enabled = !!on;
    storeSet(ctrl.enabled);
    if (!ctrl.enabled) ctrl.clearSeries();
    ctrl.updateChip();
    if (ctrl.enabled) ctrl.draw(true);
  };

  function getS() {
    try { if (typeof S !== 'undefined' && S) return S; } catch (e) {}
    try { if (typeof window !== 'undefined' && window.S) return window.S; } catch (e2) {}
    return null;
  }

  ctrl.clearSeries = function () {
    var s = getS();
    var chart = ctrl.chart || (s && s.mainChart);
    if (chart) {
      ctrl.series.forEach(function (ser) { try { chart.removeSeries(ser); } catch (e) { /* gone */ } });
    }
    ctrl.series = [];
  };

  ctrl.updateChip = function () {
    if (!ctrl.chip) return;
    ctrl.chip.textContent = '🔮 Cone ' + (ctrl.enabled ? 'ON' : 'OFF');
    ctrl.chip.style.opacity = ctrl.enabled ? '1' : '.62';
    ctrl.chip.title = ctrl.enabled ? 'Hide the Scenario Cone projection' : 'Draw the Scenario Cone (5–95% percentile projection)';
  };

  ctrl.ensureChip = function () {
    if (typeof document === 'undefined') return null;
    var host = document.getElementById('candles');
    if (!host) return null;
    if (ctrl.chip && document.body.contains(ctrl.chip)) return ctrl.chip;
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'coneToggleBtn';
    b.className = 'cone-toggle';
    b.style.cssText = 'position:absolute;left:50%;top:8px;transform:translateX(-50%);z-index:6;font:700 10.5px/1 Segoe UI,system-ui,sans-serif;padding:6px 11px;border-radius:999px;border:1px solid rgba(125,211,252,.55);background:rgba(7,14,26,.78);color:#bae6fd;cursor:pointer;backdrop-filter:blur(6px);box-shadow:0 4px 16px rgba(0,0,0,.35);';
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); ctrl.setEnabled(!ctrl.enabled); });
    host.appendChild(b);
    ctrl.chip = b;
    ctrl.updateChip();
    return b;
  };

  ctrl.draw = function (force) {
    if (typeof window === 'undefined' || ctrl.busy) return;
    if (!ctrl.enabled) return;
    var Sc = window.ScenarioEngine;
    var s = getS();
    if (!Sc || !s || !s.mainChart || !s.candleSeries) return;
    var candles = (s.analysis && s.analysis.chart && Array.isArray(s.analysis.chart.candles)) ? s.analysis.chart.candles : null;
    if (!candles || candles.length < 40) return;
    var times = candleTimes(candles);
    var lastTime = (s.lastCandle && Number(s.lastCandle.time)) || times[times.length - 1] || 0;
    var key = [s.sym || '', s.tf || '', candles.length, lastTime].join('|');
    if (!force && key === ctrl.drawnKey && ctrl.chart === s.mainChart && ctrl.series.length) return;
    ctrl.busy = true;
    try {
      var fc = Sc.forecast(candles, { horizon: HORIZON, samples: SAMPLES });
      var cone = buildCone(fc, { lastTime: lastTime, barSec: barSeconds(times), anchorPrice: fc && fc.lastPrice });
      /* chart was recreated by renderChart: old series belong to the dead chart */
      if (ctrl.chart !== s.mainChart) { ctrl.series = []; ctrl.chart = s.mainChart; }
      ctrl.clearSeries();
      if (!ctrl.enabled || !cone.ok) { ctrl.drawnKey = key; return; }
      cone.lines.forEach(function (ln) {
        try {
          var ser = s.mainChart.addLineSeries({
            color: ln.color, lineWidth: ln.lineWidth, lineStyle: ln.lineStyle,
            lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
            title: 'Cone ' + ln.title
          });
          ser.setData(ln.data);
          ctrl.series.push(ser);
        } catch (e) { /* one line failing must not kill the others */ }
      });
      ctrl.drawnKey = key;
    } catch (e) {
      /* overlay is decorative: never break the main chart */
      ctrl.drawnKey = key;
    } finally { ctrl.busy = false; }
  };

  ctrl.boot = function () {
    if (typeof window === 'undefined' || typeof document === 'undefined' || ctrl.timer) return;
    var init = storeGet();
    ctrl.enabled = init == null ? true : init === '1';
    var start = function () {
      ctrl.ensureChip();
      ctrl.draw(false);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
    window.addEventListener('sr:chart-rendered', function () { setTimeout(function () { try { ctrl.ensureChip(); ctrl.draw(true); } catch (e) {} }, 250); });
    /* fallback: chart identity/symbol changes without an event */
    ctrl.timer = setInterval(function () {
      try {
        ctrl.ensureChip();
        var s = getS();
        if (s && s.mainChart && (s.mainChart !== ctrl.chart || !ctrl.series.length)) ctrl.draw(false);
        else if (ctrl.enabled) ctrl.draw(false);
      } catch (e) { /* ignore */ }
    }, 1600);
    if (ctrl.timer.unref) { /* browser interval stays */ }
  };

  if (typeof window !== 'undefined') ctrl.boot();

  return {
    VERSION: VERSION, HORIZON: HORIZON,
    barSeconds: barSeconds, futureTimes: futureTimes, buildCone: buildCone, candleTimes: candleTimes,
    overlay: ctrl
  };
});
