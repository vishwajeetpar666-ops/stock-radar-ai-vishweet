/* ====================================================================
   STOCK RADAR — CHART BRAIN UI (v1.0)
   Premium terminal panel for the original ChartBrain math engine.

   - Pure renderer `renderHTML(report, meta)` is UMD-exported for tests.
   - Browser controller mounts into #chartBrainHost (Chart tab → Brain).
   - Data: raw S.analysis.chart.candles instantly, upgraded to 420-candle
     /api/research/history when available; multi-timeframe confluence from
     the same history endpoint (the dead /api/candles route is NOT used).
   - Optional price-line drawing on the real LightweightCharts series.
   - Research/decision support only — never a profit or accuracy claim.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./chart-brain.js'));
  else root.ChartBrainUI = factory(root.ChartBrain);
})(typeof self !== 'undefined' ? self : this, function (CB) {

  var VERSION = '1.0';

  /* ---------------- formatting (pure) ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fp(v, d) { var n = Number(v); if (!isFinite(n)) return '—'; return n.toFixed(d == null ? 2 : d); }
  function sg(v, d) { var n = Number(v); if (!isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toFixed(d == null ? 2 : d); }
  function fm(v) {
    var n = Number(v); if (!isFinite(n)) return '—';
    var neg = n < 0, a = Math.abs(n);
    var s = a >= 1e7 ? (a / 1e7).toFixed(2) + 'Cr' : a >= 1e5 ? (a / 1e5).toFixed(2) + 'L' : a.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return (neg ? '-' : '') + s;
  }
  function scoreColor(x) { return x >= 72 ? 'var(--grn)' : x >= 58 ? 'var(--acc)' : x >= 45 ? 'var(--org)' : 'var(--red)'; }
  function biasClass(b) {
    b = String(b || '').toLowerCase();
    if (b.indexOf('bull') >= 0) return 'bull';
    if (b.indexOf('bear') >= 0) return 'bear';
    return 'mix';
  }
  function bar(pct, color) {
    var w = Math.max(0, Math.min(100, Number(pct) || 0));
    return '<span class="cb-bar"><i style="width:' + w + '%;background:' + (color || 'var(--acc)') + ';"></i></span>';
  }
  function chip(on, yes, no) {
    return '<span class="cb-chip ' + (on === true ? 'yes' : on === false ? 'no' : 'na') + '">' + (on === true ? '✓ ' + yes : on === false ? '✕ ' + no : '· n/a') + '</span>';
  }

  /* ---------------- sections (pure HTML) ---------------- */
  function gauge(total, grade) {
    var C = 2 * Math.PI * 52, off = C * (1 - (total || 0) / 100);
    var col = scoreColor(total);
    return '<div class="cb-gauge-wrap"><svg viewBox="0 0 120 120" class="cb-gauge" role="img" aria-label="Brain score ' + total + ' of 100">' +
      '<circle cx="60" cy="60" r="52" class="cb-g-bg"></circle>' +
      '<circle cx="60" cy="60" r="52" class="cb-g-fg" stroke="' + col + '" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '"></circle>' +
      '<text x="60" y="57" text-anchor="middle" class="cb-g-num" fill="' + col + '">' + (total == null ? '—' : total) + '</text>' +
      '<text x="60" y="75" text-anchor="middle" class="cb-g-grade">' + esc(grade || '—') + '</text>' +
      '</svg><div class="cb-g-cap">BRAIN SCORE<br><small>0–100 confluence</small></div></div>';
  }

  function structureHTML(st) {
    if (!st) return '';
    var bos = st.lastBOS ? '<span class="cb-tag ' + (st.lastBOS.type === 'bullish' ? 'bull' : 'bear') + '">BOS ' + esc(st.lastBOS.type) + ' @ ' + fp(st.lastBOS.level) + '</span>' : '<span class="cb-tag na">No fresh BOS</span>';
    var choch = st.lastCHoCH ? '<span class="cb-tag ' + (st.lastCHoCH.type === 'bullish' ? 'bull' : 'bear') + '">CHoCH ' + esc(st.lastCHoCH.type) + '</span>' : '';
    var swings = (st.swings || []).slice(-6).reverse().map(function (p) {
      return '<span class="cb-sw ' + (p.type === 'H' ? 'h' : 'l') + '">' + (p.type === 'H' ? 'H' : 'L') + ' ' + fp(p.price) + '</span>';
    }).join('');
    return '<div class="cb-card"><div class="cb-card-h">🏛 Market structure <small>ATR-adaptive ZigZag · BOS / CHoCH</small></div>' +
      '<div class="cb-struct-label ' + biasClass(st.trend) + '">' + esc(st.label || st.trend) + '</div>' +
      '<div class="cb-chips">' + chip(st.hh, 'HH', 'no HH') + chip(st.hl, 'HL', 'no HL') + chip(st.lh, 'LH', 'no LH') + chip(st.ll, 'LL', 'no LL') + '</div>' +
      '<div class="cb-chips">' + bos + choch + '</div>' +
      (swings ? '<div class="cb-swings">' + swings + '</div>' : '') +
      '</div>';
  }

  function planHTML(p) {
    if (!p) return '';
    if (p.side === 'NONE') {
      return '<div class="cb-card cb-plan none"><div class="cb-card-h">🎯 Smart trade plan <span class="cb-tag na">NO TRADE</span></div>' +
        '<div class="cb-plan-none">' + ((p.reasons || []).map(esc).join('<br>') || 'No edge — standing aside is a decision.') + '</div>' +
        (p.risks && p.risks.length ? '<ul class="cb-risks">' + p.risks.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' : '') +
        '</div>';
    }
    var sideCls = p.side === 'LONG' ? 'bull' : 'bear';
    var targets = (p.targets || []).map(function (t) {
      return '<div class="cb-tgt"><b>' + fp(t.price) + '</b><span>' + esc(t.kind || (t.r + 'R')) + ' · ' + fp(t.r, 2) + 'R</span></div>';
    }).join('');
    return '<div class="cb-card cb-plan ' + sideCls + '"><div class="cb-card-h">🎯 Smart trade plan <span class="cb-tag ' + sideCls + '">' + (p.side === 'LONG' ? '▲ LONG' : '▼ SHORT') + '</span>' +
      '<span class="cb-conf">confidence ' + (p.confidence || 0) + '%</span></div>' +
      '<div class="cb-plan-grid">' +
        '<div><small>Entry zone</small><b>' + fp(p.entry) + '</b></div>' +
        '<div><small>Stop loss</small><b class="cb-red">' + fp(p.stop) + '</b></div>' +
        '<div><small>R : R (T1)</small><b class="cb-grn">' + fp(p.rr, 2) + 'R</b></div>' +
        '<div><small>Risk / unit</small><b>' + fp(p.riskPerUnit) + '</b></div>' +
        '<div><small>Risk amount</small><b>' + fm(p.riskAmount) + '</b></div>' +
        '<div><small>Qty hint</small><b>' + (p.qtyHint || 0) + '</b></div>' +
      '</div>' +
      '<div class="cb-targets">' + targets + '</div>' +
      '<div class="cb-plan-note">' + (p.spotExecutable ? 'Cash/spot plan — long only, no leverage.' : '⚠ Research/hedge-only: cash/spot accounts cannot short; the autonomous spot engine will not place this.') + '</div>' +
      '<ul class="cb-reasons">' + (p.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' +
      (p.risks && p.risks.length ? '<ul class="cb-risks">' + p.risks.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' : '') +
      '</div>';
  }

  function levelsHTML(lv) {
    if (!lv) return '';
    function row(l, kind) {
      return '<div class="cb-lvl ' + kind + '"><span class="cb-lvl-p">' + fp(l.price) + '</span>' +
        '<span class="cb-lvl-s"><i class="cb-strength ' + l.strength + '"></i>' + bar(l.score, kind === 'sup' ? 'var(--grn)' : 'var(--red)') + '</span>' +
        '<span class="cb-lvl-m"><b>' + l.score + '</b> · ' + l.touches + ' touches · ' + esc(l.strength) + '</span></div>';
    }
    return '<div class="cb-card"><div class="cb-card-h">🧱 Support &amp; resistance intelligence <small>weighted clusters · touch/recency/bounce</small></div>' +
      '<div class="cb-lvl-cols"><div><div class="cb-sub-h cb-grn">SUPPORT</div>' + ((lv.support || []).map(function (l) { return row(l, 'sup'); }).join('') || '<div class="cb-empty-s">—</div>') + '</div>' +
      '<div><div class="cb-sub-h cb-red">RESISTANCE</div>' + ((lv.resistance || []).map(function (l) { return row(l, 'res'); }).join('') || '<div class="cb-empty-s">—</div>') + '</div></div>' +
      (lv.tolerance ? '<div class="cb-foot-note">Cluster tolerance ≈ ' + fp(lv.tolerance) + ' (ATR-adaptive).</div>' : '') +
      '</div>';
  }

  function volumeHTML(v) {
    if (!v) return '';
    var maxPct = Math.max.apply(null, (v.profile || []).map(function (b) { return b.pct; }).concat([1]));
    var prof = (v.profile || []).slice(-14).map(function (b) {
      var w = Math.max(3, b.pct / maxPct * 100);
      var poc = v.poc && Math.abs(b.price - v.poc) < (b.price * 0.004);
      return '<div class="cb-vp-row' + (poc ? ' poc' : '') + '" title="' + fp(b.price) + ' · ' + b.pct + '% volume"><span class="cb-vp-p">' + fp(b.price) + '</span><span class="cb-vp-bar"><i style="width:' + w.toFixed(1) + '%"></i></span><span class="cb-vp-v">' + b.pct + '%</span></div>';
    }).join('');
    return '<div class="cb-card"><div class="cb-card-h">📊 Volume intelligence <small>distribution profile · flow · divergence</small></div>' +
      '<div class="cb-stat-grid">' +
        '<div><small>POC</small><b>' + fp(v.poc) + '</b></div>' +
        '<div><small>Value low</small><b class="cb-grn">' + fp(v.val) + '</b></div>' +
        '<div><small>Value high</small><b class="cb-red">' + fp(v.vah) + '</b></div>' +
        '<div><small>Rel volume</small><b>' + fp(v.relVol) + '×</b></div>' +
        '<div><small>OBV slope</small><b>' + fm(v.obvSlope) + '</b></div>' +
        '<div><small>Divergence</small><b class="' + (v.divergence === 'bullish' ? 'cb-grn' : v.divergence === 'bearish' ? 'cb-red' : '') + '">' + (v.divergence ? esc(v.divergence) : 'none') + '</b></div>' +
      '</div>' +
      (v.effortResult && v.effortResult !== 'normal' ? '<div class="cb-effort">⚡ ' + esc(v.effortResult) + '</div>' : '') +
      (prof ? '<div class="cb-vp">' + prof + '</div>' : '<div class="cb-empty-s">Not enough volume history.</div>') +
      '</div>';
  }

  function falseBreaksHTML(fb) {
    fb = fb || [];
    return '<div class="cb-card"><div class="cb-card-h">🪤 False-break detector <small>bull/bear traps · wick + volume + follow-through</small></div>' +
      (fb.length ? fb.map(function (f) {
        return '<div class="cb-trap ' + (f.dir === 'bull_trap' ? 'bear' : 'bull') + '"><div class="cb-trap-h"><b>' + esc(f.label) + '</b><span class="cb-tag ' + (f.dir === 'bull_trap' ? 'bear' : 'bull') + '">' + f.confidence + '%</span></div>' +
          '<div class="cb-trap-lvl">Level ' + fp(f.level) + '</div><ul>' + (f.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul></div>';
      }).join('') : '<div class="cb-empty-s">No high-confidence false break in the recent window. Clean breaks are more likely to follow through.</div>') +
      '</div>';
  }

  function momentumHTML(m) {
    if (!m) return '';
    return '<div class="cb-card"><div class="cb-card-h">🚀 Momentum composite <small>RSI · MACD-hist accel · ROC z · EMA align · efficiency</small></div>' +
      '<div class="cb-mom-top"><b style="color:' + scoreColor(50 + m.score / 2) + ';font-size:20px;">' + (m.score > 0 ? '+' : '') + fp(m.score, 1) + '</b><span class="cb-tag ' + biasClass(m.label) + '">' + esc(m.label) + '</span></div>' +
      bar(50 + m.score / 2, scoreColor(50 + m.score / 2)) +
      '<div class="cb-stat-grid" style="margin-top:8px;">' +
        '<div><small>RSI 14</small><b>' + fp(m.rsi, 1) + '</b></div>' +
        '<div><small>Efficiency</small><b>' + fp(m.er, 2) + '</b></div>' +
        '<div><small>MACD hist</small><b>' + fp(m.macdHist, 4) + '</b></div>' +
        '<div><small>ROC z</small><b>' + fp(m.rocZ, 2) + '</b></div>' +
        '<div><small>EMA20</small><b>' + fp(m.ema20) + '</b></div>' +
        '<div><small>EMA50</small><b>' + fp(m.ema50) + '</b></div>' +
      '</div></div>';
  }

  function volatilityHTML(v, atrPct, atr) {
    if (!v) return '';
    return '<div class="cb-card"><div class="cb-card-h">🌪 Volatility intelligence</div>' +
      '<div class="cb-stat-grid">' +
        '<div><small>ATR(14)</small><b>' + fp(atr) + '</b></div>' +
        '<div><small>ATR %</small><b>' + fp(atrPct, 2) + '%</b></div>' +
        '<div><small>ATR rank</small><b>' + (v.atrRank == null ? '—' : v.atrRank + '%') + '</b></div>' +
        '<div><small>Bandwidth rank</small><b>' + (v.bwRank == null ? '—' : v.bwRank + '%') + '</b></div>' +
      '</div>' +
      '<div class="cb-chips">' +
        (v.squeeze ? '<span class="cb-tag warn">SQUEEZE · contraction</span>' : '<span class="cb-tag na">No squeeze</span>') +
        (v.expansion ? '<span class="cb-tag bull">EXPANSION</span>' : '') +
      '</div></div>';
  }

  function confluenceHTML(cf) {
    if (!cf || cf.score == null) return '<div class="cb-card"><div class="cb-card-h">🧭 Multi-timeframe confluence</div><div class="cb-empty-s">Fetching higher-timeframe structure…</div></div>';
    var rows = (cf.frames || []).map(function (f) {
      return '<div class="cb-mtf-row"><span class="cb-mtf-tf">' + esc(f.tf) + '</span>' +
        '<span class="cb-tag ' + biasClass(f.bias) + '">' + esc(f.bias) + '</span>' +
        bar(f.score, scoreColor(f.score)) +
        '<b>' + (f.brain != null ? f.brain : '—') + '</b></div>';
    }).join('');
    return '<div class="cb-card"><div class="cb-card-h">🧭 Multi-timeframe confluence <small>higher TFs weighted more</small></div>' +
      '<div class="cb-conf-top"><b style="color:' + scoreColor(cf.score) + ';font-size:20px;">' + cf.score + '</b><span class="cb-tag ' + biasClass(cf.bias) + '">' + esc(String(cf.bias).toUpperCase()) + '</span><small>agreement ' + cf.agreement + '%</small></div>' +
      rows + '</div>';
  }

  function componentsHTML(c) {
    if (!c) return '';
    var rows = [['Structure', c.structure], ['Momentum', c.momentum], ['Volume', c.volume], ['Location', c.location], ['Volatility', c.volatility]];
    return '<div class="cb-comps">' + rows.map(function (r) {
      return '<div class="cb-comp"><span>' + r[0] + '</span>' + bar(r[1], scoreColor(r[1])) + '<b>' + r[1] + '</b></div>';
    }).join('') + '</div>';
  }

  function btSpark(equity) {
    var e = Array.isArray(equity) && equity.length > 1 ? equity : [0, 0];
    var w = 320, h = 64, pad = 4;
    var min = Math.min.apply(null, e), max = Math.max.apply(null, e);
    if (max - min < 1e-6) { max += 1; min -= 1; }
    var pts = e.map(function (v, i) {
      var x = pad + (w - pad * 2) * (i / (e.length - 1));
      var y = h - pad - (h - pad * 2) * ((v - min) / (max - min));
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var col = e[e.length - 1] >= 0 ? 'var(--grn)' : 'var(--red)';
    return '<svg class="cb-bt-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + col + '" stroke-width="2"/></svg>';
  }
  function btSeg(label, seg) {
    if (!seg) return '';
    return '<div class="cb-bt-seg"><b>' + label + '</b><span>' + seg.count + ' trades · ' + fp(seg.winRate, 0) + '% win</span>' +
      '<span style="color:' + (seg.expectancyR >= 0 ? 'var(--grn)' : 'var(--red)') + ';">' + sg(seg.expectancyR, 2) + 'R/trade</span>' +
      '<span>Σ ' + sg(seg.totalR, 1) + 'R</span></div>';
  }
  function backtestHTML(bt) {
    if (!bt || !bt.ok) return '<div class="cb-card"><div class="cb-card-h">📈 Brain strategy backtest</div><div class="cb-empty-s">' + esc((bt && bt.reason) || 'No backtest yet.') + '</div></div>';
    var a = bt.all;
    var col = a.totalR >= 0 ? 'var(--grn)' : 'var(--red)';
    var recent = (a.trades || []).slice(-6).reverse().map(function (t) {
      return '<tr><td>' + esc(t.side) + '</td><td>' + fp(t.entry, 2) + '</td><td>' + fp(t.exit, 2) + '</td>' +
        '<td style="color:' + (t.r >= 0 ? 'var(--grn)' : 'var(--red)') + ';"><b>' + sg(t.r, 2) + 'R</b></td><td>' + esc(t.reason) + '</td><td>' + t.bars + 'b</td></tr>';
    }).join('');
    return '<div class="cb-card cb-bt"><div class="cb-card-h">📈 Brain strategy backtest <small>fixed rules · next-bar / limit-fill · costs included · no optimisation</small></div>' +
      '<div class="cb-bt-kpis">' +
        '<div><small>Total</small><b style="color:' + col + ';">' + sg(a.totalR, 1) + 'R</b></div>' +
        '<div><small>Expectancy</small><b>' + sg(a.expectancyR, 2) + 'R</b></div>' +
        '<div><small>Win rate</small><b>' + fp(a.winRate, 0) + '%</b></div>' +
        '<div><small>Trades</small><b>' + a.count + '</b></div>' +
        '<div><small>Profit factor</small><b>' + fp(a.profitFactor, 2) + '</b></div>' +
        '<div><small>Max DD</small><b style="color:var(--red);">' + fp(a.maxDrawdownR, 1) + 'R</b></div>' +
      '</div>' +
      btSpark(a.equity) +
      '<div class="cb-bt-segs">' + btSeg('In-sample 60%', bt.inSample) + btSeg('Out-of-sample 40%', bt.outSample) + '</div>' +
      (recent ? '<div style="overflow-x:auto;"><table class="cb-tbl"><tr><th>Side</th><th>Entry</th><th>Exit</th><th>R</th><th>Exit</th><th>Hold</th></tr>' + recent + '</table></div>' : '<div class="cb-empty-s">No trades on this series — the Brain chose to stand aside.</div>') +
      '<div class="cb-foot-note">' + esc(bt.disclaimer) + ' Synthetic/limited history can look unusually clean; validate on long real data before trusting it.</div>' +
    '</div>';
  }

  function scPx(v) { var x = Number(v); return isFinite(x) ? (Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(4)) : '—'; }
  function scPct(x) { var n = Number(x); return isFinite(n) ? (n * 100).toFixed(1) + '%' : '—'; }
  function scChart(sc) {
    var W = 460, Hh = 150, padL = 8, padR = 62, padT = 12, padB = 18;
    var P = Number(sc.lastPrice), bands = sc.bands || [];
    if (!(P > 0) || !bands.length) return '';
    var f05 = [P], f25 = [P], f50 = [P], f75 = [P], f95 = [P];
    bands.forEach(function (b) { f05.push(b.p05); f25.push(b.p25); f50.push(b.p50); f75.push(b.p75); f95.push(b.p95); });
    var lo = Math.min.apply(null, f05), hi = Math.max.apply(null, f95);
    var pl = sc.plan || {}, tgt = pl.target, stp = pl.stop;
    var span = Math.max(hi - lo, P * 1e-6);
    if (tgt > 0 && tgt > lo - span * 1.2 && tgt < hi + span * 1.2) { lo = Math.min(lo, tgt); hi = Math.max(hi, tgt); }
    if (stp > 0 && stp > lo - span * 1.2 && stp < hi + span * 1.2) { lo = Math.min(lo, stp); hi = Math.max(hi, stp); }
    lo -= span * 0.06; hi += span * 0.06;
    var n = bands.length;
    function X(i) { return padL + (W - padL - padR) * (i / n); }
    function Y(v) { return padT + (Hh - padT - padB) * (1 - (v - lo) / (hi - lo)); }
    function poly(arr) { return arr.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' '); }
    var poly95 = poly(f95) + ' ' + f05.slice().reverse().map(function (v, i) { return X(n - i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
    var poly75 = poly(f75) + ' ' + f25.slice().reverse().map(function (v, i) { return X(n - i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
    var s = '<svg class="cb-sc-chart" viewBox="0 0 ' + W + ' ' + Hh + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Scenario probability cone">';
    s += '<polygon points="' + poly95 + '" fill="rgba(124,108,255,.14)"/>';
    s += '<polygon points="' + poly75 + '" fill="rgba(124,108,255,.24)"/>';
    if (tgt > 0 && tgt >= lo && tgt <= hi) {
      s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(tgt).toFixed(1) + '" y2="' + Y(tgt).toFixed(1) + '" stroke="#0ECB81" stroke-width="1" stroke-dasharray="4 3" opacity=".75"/>';
      s += '<text x="' + (W - padR + 4) + '" y="' + (Y(tgt) + 3).toFixed(1) + '" fill="#0ECB81" font-size="8.5" font-weight="800">TGT ' + scPx(tgt) + '</text>';
    }
    if (stp > 0 && stp >= lo && stp <= hi) {
      s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(stp).toFixed(1) + '" y2="' + Y(stp).toFixed(1) + '" stroke="#FF6B7D" stroke-width="1" stroke-dasharray="4 3" opacity=".75"/>';
      s += '<text x="' + (W - padR + 4) + '" y="' + (Y(stp) + 3).toFixed(1) + '" fill="#FF6B7D" font-size="8.5" font-weight="800">STP ' + scPx(stp) + '</text>';
    }
    s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(P).toFixed(1) + '" y2="' + Y(P).toFixed(1) + '" stroke="#8b96b8" stroke-width="1" stroke-dasharray="2 3"/>';
    s += '<polyline points="' + poly(f50) + '" fill="none" stroke="#9f92ff" stroke-width="2.2" stroke-linejoin="round"/>';
    s += '<circle cx="' + X(0).toFixed(1) + '" cy="' + Y(P).toFixed(1) + '" r="2.6" fill="#e6ebff"/>';
    s += '<text x="' + (W - padR + 4) + '" y="' + (Y(P) + 3).toFixed(1) + '" fill="#8b96b8" font-size="8.5" font-weight="700">NOW ' + scPx(P) + '</text>';
    s += '<text x="' + (W - padR + 4) + '" y="' + (Y(f95[n]) + 3).toFixed(1) + '" fill="#9f92ff" font-size="8" font-weight="700">p95 ' + scPx(f95[n]) + '</text>';
    s += '<text x="' + (W - padR + 4) + '" y="' + (Y(f05[n]) + 3).toFixed(1) + '" fill="#9f92ff" font-size="8" font-weight="700">p05 ' + scPx(f05[n]) + '</text>';
    s += '<text x="' + padL + '" y="' + (Hh - 4) + '" fill="#8b96b8" font-size="8.5">now</text>';
    s += '<text x="' + (W - padR) + '" y="' + (Hh - 4) + '" text-anchor="end" fill="#8b96b8" font-size="8.5">+' + n + ' bars</text>';
    s += '</svg>';
    return s;
  }
  function scenarioHTML(sc) {
    if (!sc || !sc.ok) {
      return '<div class="cb-card cb-sc"><div class="cb-card-h">🔮 Scenario cone <small>historical-analog bootstrap</small></div><div class="cb-empty-s">' + esc((sc && sc.reason) || 'Scenario not computed yet.') + '</div></div>';
    }
    var pl = sc.plan || {}, an = sc.analog || {};
    var er = pl.expectedR, erCol = (er == null) ? 'var(--mut)' : (er >= 0 ? 'var(--grn)' : 'var(--red)');
    function kpi(l, v, col) { return '<div><small>' + l + '</small><b' + (col ? ' style="color:' + col + ';"' : '') + '>' + v + '</b></div>'; }
    var fav = pl.pFavFirst != null ? scPct(pl.pFavFirst) : scPct(pl.pTargetTouch);
    var adv = pl.pAdvFirst != null ? scPct(pl.pAdvFirst) : scPct(pl.pStopTouch);
    return '<div class="cb-card cb-sc"><div class="cb-card-h">🔮 Scenario cone <small>historical-analog bootstrap · close prices · weighted deterministic paths · no optimisation</small></div>' +
      '<div class="cb-sc-kpis">' +
        kpi('P(up)', scPct(sc.probUp), sc.probUp >= 0.5 ? 'var(--grn)' : 'var(--red)') +
        kpi('Median end', scPx(sc.medianEnd) + ' <span style="font-weight:700;font-size:10px">(' + (sc.medianPct >= 0 ? '+' : '') + fp(sc.medianPct, 2) + '%)</span>') +
        kpi('5–95% cone', scPx(sc.cone.p05) + ' – ' + scPx(sc.cone.p95)) +
        kpi(pl.direction === 'short' ? 'Target-first (' + (pl.rr != null ? fp(pl.rr, 2) + 'R' : '—') + ')' : 'Target-first', fav, 'var(--grn)') +
        kpi('Stop-first', adv, 'var(--red)') +
        kpi('Expected R', er == null ? '—' : sg(er, 2) + 'R', erCol) +
        kpi('Analog confidence', sc.confidence + '/100') +
        kpi('Regime', esc(an.regime || '—')) +
      '</div>' +
      scChart(sc) +
      '<div class="cb-sc-sum">' + esc(sc.summary) + '</div>' +
      '<div class="cb-sc-meta">' + (pl.rr != null ? 'Plan ' + esc(pl.direction) + ' · ref ' + scPx(pl.ref) + ' · target ' + scPx(pl.target) + ' · stop ' + scPx(pl.stop) + (pl.source === 'vol-cone' ? ' (68%/80% vol-cone levels by default)' : ' (from Brain plan)') + ' · ' : '') +
        sc.analog.count + ' analogs of ' + sc.analog.available + ' candidates · effective ' + sc.analog.effective + ' · avg distance ' + sc.analog.avgDistance + ' · vol percentile ' + sc.analog.volPct + ' · ' + sc.samples + ' paths</div>' +
      '<div class="cb-foot-note">' + esc(sc.disclaimer) + '</div></div>';
  }

  function renderHTML(r, meta) {
    meta = meta || {};
    if (!r || !r.ok) {
      var why = (r && r.reason) || 'Not enough candle data for Chart Brain yet (need 30+ bars). Open a liquid symbol and timeframe.';
      return '<div class="cb-wrap"><div class="cb-head"><div><b>🧠 CHART BRAIN</b><span class="cb-sub">original market-structure &amp; decision intelligence</span></div></div>' +
        '<div class="cb-empty-big">⚠ ' + esc(why) + '</div></div>';
    }
    var sym = meta.symbol || r.symbol || '—', tf = meta.tf || r.tf || '—';
    var head = '<div class="cb-head"><div class="cb-title"><b>🧠 CHART BRAIN</b><span class="cb-sub">' + esc(sym) + ' · ' + esc(tf) + ' · ' + fp(r.price) + ' · ' + r.count + ' candles' + (meta.history ? ' · deep history' : ' · chart') + '</span></div>' +
      '<div class="cb-head-acts"><button type="button" class="cb-btn" data-cb-act="draw">' + (meta.drawn ? '🧹 Clear levels' : '📈 Draw levels') + '</button>' +
      '<button type="button" class="cb-btn" data-cb-act="backtest">📈 Backtest</button>' +
      '<button type="button" class="cb-btn" data-cb-act="scenario">🔮 Scenario</button>' +
      '<button type="button" class="cb-btn primary" data-cb-act="refresh">↻ Re-analyse</button></div></div>';

    var summary = '<div class="cb-card cb-summary"><div class="cb-summary-l">' + gauge(r.score.total, r.score.grade) +
      '<div class="cb-verdict"><div class="cb-struct-label ' + biasClass(r.structure && r.structure.trend) + '">' + esc(r.structure ? r.structure.label : '—') + '</div>' +
      componentsHTML(r.score.components) + '</div></div>' +
      '<div class="cb-why"><div class="cb-sub-h">What the brain sees</div><ul>' + (r.reasons || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' +
      '<div class="cb-sub-h cb-red">Risks / invalidation</div><ul class="cb-risks">' + (r.risks || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div></div>';

    return '<div class="cb-wrap" data-cb-ver="' + VERSION + '">' + head +
      '<div class="cb-grid cb-grid-top">' + summary + confluenceHTML(meta.confluence) + '</div>' +
      '<div class="cb-grid">' + planHTML(r.plan) + structureHTML(r.structure) + '</div>' +
      '<div class="cb-grid cb-grid-3">' + levelsHTML(r.levels) + volumeHTML(r.volume) + momentumHTML(r.momentum) + '</div>' +
      '<div class="cb-grid cb-grid-2">' + falseBreaksHTML(r.falseBreaks) + volatilityHTML(r.volatility, r.atrPct, r.atr) + '</div>' +
      (meta.backtest ? backtestHTML(meta.backtest) : '<div id="cbBtSlot"></div>') +
      (meta.scenario ? scenarioHTML(meta.scenario) : '') +
      '<div class="cb-disclaimer">Chart Brain is a deterministic research &amp; decision-support model built from price/volume mathematics only. It is <b>not investment advice</b>, predicts nothing with certainty, and never guarantees profit. Past structure does not guarantee future results. Real orders remain gated by the Autonomous Engine consent, risk caps and your controls.</div>' +
      '</div>';
  }

  /* ---------------- browser controller ---------------- */
  var UI = { version: VERSION, renderHTML: renderHTML, scenarioHTML: scenarioHTML, _core: CB };

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var host = null, timer = null;
    var lastSig = '', lastReport = null, lastMeta = null;
    var lastBt = null, lastBtKey = '', _lastCandles = null;
    var lastSc = null, lastScKey = '';
    var histCache = new Map();
    var mainHist = null, mtfData = null, reqToken = 0;
    var drawOn = false, drawnLines = [], lastDrawInfo = null;
    var HIST_TTL = 5 * 60 * 1000;

    function S() { try { return window.S || {}; } catch (e) { return {}; } }
    function activePane() {
      return document.body && document.body.dataset.view === 'chart' &&
        !!document.querySelector('#tvPanes .tv-pane[data-p="brain"].on');
    }
    function historyUrl(s, tf) {
      var sym = encodeURIComponent(s.sym || '');
      if (s.ex === 'WORLD') return '/api/research/history-w/' + sym + '?tf=' + encodeURIComponent(tf);
      return '/api/research/history/' + sym + '?tf=' + encodeURIComponent(tf) + (s.ex === 'BSE' ? '&ex=BSE' : '');
    }
    function fetchCandles(url) {
      var hit = histCache.get(url);
      if (hit && Date.now() - hit.at < HIST_TTL) return Promise.resolve(hit.candles);
      return fetch(url, { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          var cs = j && j.ok && Array.isArray(j.candles) ? j.candles : null;
          if (cs && cs.length) histCache.set(url, { at: Date.now(), candles: cs });
          return cs;
        })
        .catch(function () { return null; });
    }
    function rawCandles(s) {
      try { return (s.analysis && s.analysis.chart && Array.isArray(s.analysis.chart.candles)) ? s.analysis.chart.candles : []; }
      catch (e) { return []; }
    }
    function mtfLadder(tf) {
      var cur = tf || '1d';
      var higher;
      if (cur === '1d' || cur === '1w' || cur === '1mo') higher = ['1h', '1d', '1w'];
      else if (cur === '4h') higher = ['1h', '4h', '1d'];
      else higher = [cur, '1h', '1d'];
      /* unique, current timeframe first */
      var seen = {}, out = [];
      [cur].concat(higher).forEach(function (t) { if (t && !seen[t]) { seen[t] = 1; out.push(t); } });
      return out.slice(0, 4);
    }
    function loadDeep(s, key) {
      var token = reqToken;
      mainHist = null; mtfData = null;
      var curTf = s.tf || '1d';
      var ladder = mtfLadder(curTf);
      Promise.all(ladder.map(function (tf) {
        return fetchCandles(historyUrl(s, tf)).then(function (cs) { return { tf: tf, candles: cs }; });
      })).then(function (frames) {
        if (token !== reqToken || key !== curKey()) return;
        var curFrame = frames.find(function (f) { return f.tf === curTf && f.candles && f.candles.length >= 30; });
        if (curFrame) mainHist = { candles: curFrame.candles };
        var reps = frames.filter(function (f) { return f.candles && f.candles.length >= 30; }).map(function (f) {
          var rep = CB.analyze(f.candles, { tf: f.tf, symbol: s.sym, capital: 10000, riskPct: 0.5 });
          return { tf: f.tf, report: rep };
        }).filter(function (f) { return f.report.ok; });
        mtfData = reps.length >= 2 ? CB.confluence(reps) : null;
      }).catch(function () {});
    }
    var _curKey = '';
    function curKey() { return _curKey; }

    function brainRegistry() {
      try { return (window.LevelDedupe && window.LevelDedupe.registry) ? window.LevelDedupe.registry : null; } catch (e) { return null; }
    }
    function clearLines() {
      var s = S();
      drawnLines.forEach(function (l) { try { (l.series || s.candleSeries).removePriceLine(l.line); } catch (e) { /* series gone */ } });
      drawnLines = [];
      try { var reg0 = brainRegistry(); if (reg0) reg0.clear('brain'); } catch (e) {}
    }
    function drawOnChart(r) {
      clearLines();
      var s = S();
      var ser = s.candleSeries || (s.chartSeries && s.chartSeries.candles);
      if (!ser || typeof ser.createPriceLine !== 'function') return { drawn: 0, skipped: 0 };
      /* v259: don't stack a second S/R/POC line on top of a level the Desk
         overlay already draws at essentially the same price. */
      var LD = null;
      try { LD = (typeof window !== 'undefined' && window.LevelDedupe) ? window.LevelDedupe : (typeof LevelDedupe !== 'undefined' ? LevelDedupe : null); } catch (e) { LD = null; }
      var deskPrices = [];
      try {
        if (window.ChartOverlays && typeof window.ChartOverlays.activeLevels === 'function') {
          deskPrices = window.ChartOverlays.activeLevels().map(function (x) { return x.price; });
        }
      } catch (e) { deskPrices = []; }

      var structural = [];
      (r.levels.support || []).slice(0, 3).forEach(function (l) { structural.push({ price: l.price, color: '#0ECB81', title: 'S ' + l.score, style: 2, kind: 'SR' }); });
      (r.levels.resistance || []).slice(0, 3).forEach(function (l) { structural.push({ price: l.price, color: '#FF6B7D', title: 'R ' + l.score, style: 2, kind: 'SR' }); });
      if (r.volume && r.volume.poc) structural.push({ price: r.volume.poc, color: '#FCD535', title: 'POC', style: 0, kind: 'POC' });

      var skipped = 0;
      var toDraw = structural;
      if (LD && deskPrices.length) {
        var part = LD.partitionAgainst(deskPrices, structural);
        toDraw = part.draw; skipped = part.duplicates.length;
      } else if (LD) {
        toDraw = LD.collapse(structural);
        skipped = structural.length - toDraw.length;
      }

      function line(spec) {
        if (!(spec.price > 0)) return;
        try { var pl = ser.createPriceLine({ price: spec.price, color: spec.color, lineWidth: 1, lineStyle: spec.style || 2, axisLabelVisible: true, title: spec.title }); drawnLines.push({ series: ser, line: pl }); } catch (e) {}
      }
      toDraw.forEach(line);
      /* v264: coordinate trade-plan ENTRY/STOP/TARGET with the Desk overlay
         via the shared registry so the same plan level is never drawn twice
         at the same price. Engine-specific plan values that differ are kept. */
      var planSkipped = 0;
      var reg = brainRegistry();
      function planLine(spec) {
        if (!(spec.price > 0)) return;
        if (reg && !reg.claim('brain', spec)) { planSkipped++; return; }
        line(spec);
      }
      if (r.plan && r.plan.side !== 'NONE') {
        planLine({ price: r.plan.entry, color: '#4A9EFF', title: 'ENTRY', style: 0, kind: 'entry' });
        planLine({ price: r.plan.stop, color: '#FF6B7D', title: 'STOP', style: 0, kind: 'stop' });
        (r.plan.targets || []).slice(0, 2).forEach(function (t) { planLine({ price: t.price, color: '#0ECB81', title: 'TGT', style: 0, kind: 'target' }); });
      }
      try { lastDrawInfo = { drawn: drawnLines.length, skipped: skipped, planSkipped: planSkipped }; } catch (e) {}
      return { drawn: drawnLines.length, skipped: skipped, planSkipped: planSkipped };
    }

    function preserveDetails(fn) {
      var open = [];
      if (host) host.querySelectorAll('details[open]').forEach(function (d) { if (d.dataset.cbDid) open.push(d.dataset.cbDid); });
      fn();
      if (host) open.forEach(function (id) { var d = host.querySelector('details[data-cb-did="' + id + '"]'); if (d) d.open = true; });
    }

    function render() {
      if (!host) return;
      var s = S();
      var key = (s.sym || '?') + '|' + (s.tf || '1d') + '|' + (s.ex || 'NSE');
      if (key !== _curKey) { _curKey = key; reqToken++; lastBt = null; lastBtKey = ''; lastSc = null; lastScKey = ''; loadDeep(s, key); }
      var raw = rawCandles(s);
      var deep = mainHist && mainHist.candles;
      var candles = deep || raw;
      _lastCandles = candles;
      var lastT = candles.length ? (candles[candles.length - 1].time || candles[candles.length - 1].t || '') : '';
      var sig = key + '|' + (deep ? 'h' + deep.length : 'r' + raw.length) + '|' + candles.length + '|' + lastT + '|' + Math.floor(Date.now() / 60000);
      if (sig === lastSig && lastReport) {
        /* still allow draw-state changes */
        return;
      }
      lastSig = sig;
      if (!candles || candles.length < 30) {
        lastReport = null;
        preserveDetails(function () { host.innerHTML = renderHTML({ ok: false, reason: 'Open a symbol with at least 30 candles (current: ' + (candles ? candles.length : 0) + ').' }, { symbol: s.sym, tf: s.tf }); });
        return;
      }
      var r;
      try { r = CB.analyze(candles, { tf: s.tf, symbol: s.sym, capital: 10000, riskPct: 0.5 }); }
      catch (e) { r = { ok: false, reason: 'Analysis error: ' + ((e && e.message) || e) }; }
      lastReport = r;
      lastMeta = { symbol: s.sym, tf: s.tf, history: !!deep, confluence: mtfData, drawn: drawOn, backtest: lastBt, scenario: lastSc };
      preserveDetails(function () { host.innerHTML = renderHTML(r, lastMeta); });
      if (drawOn && r.ok) drawOnChart(r);
    }

    function onClick(e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-cb-act]') : null;
      if (!b || !host.contains(b)) return;
      var act = b.getAttribute('data-cb-act');
      if (act === 'refresh') {
        histCache.clear(); mainHist = null; mtfData = null; lastSig = ''; reqToken++;
        var s = S(); loadDeep(s, _curKey); render();
        b.textContent = '✓ Re-analysed'; setTimeout(function () { try { b.textContent = '↻ Re-analyse'; } catch (e) {} }, 1200);
      } else if (act === 'draw') {
        drawOn = !drawOn;
        if (!drawOn) clearLines();
        if (drawOn && lastReport && lastReport.ok) {
          var info = drawOnChart(lastReport);
          lastDrawInfo = info || null;
        }
        lastSig = ''; /* re-render to flip button label */
        render();
        if (drawOn && lastDrawInfo && lastDrawInfo.skipped > 0) {
          setTimeout(function () {
            try {
              var db = host.querySelector('[data-cb-act="draw"]');
              if (db) { db.title = lastDrawInfo.skipped + ' duplicate level(s) already drawn by Desk overlays were hidden.'; }
            } catch (e) {}
          }, 0);
        }
      } else if (act === 'backtest') {
        var BB = null;
        try { BB = (typeof window !== 'undefined' && window.BrainBacktest) ? window.BrainBacktest : (typeof BrainBacktest !== 'undefined' ? BrainBacktest : null); } catch (e) { BB = null; }
        if (b) { b.disabled = true; b.textContent = '⏳ Running…'; }
        /* let the button paint before the synchronous rolling analysis */
        setTimeout(function () {
          try {
            if (!BB) { lastBt = { ok: false, reason: 'Backtest engine failed to load (brain-backtest.js).' }; }
            else if (!_lastCandles || _lastCandles.length < 45) { lastBt = { ok: false, reason: 'Need 45+ candles for a backtest (have ' + (_lastCandles ? _lastCandles.length : 0) + ').' }; }
            else { lastBt = BB.backtest(_lastCandles, {}); lastBtKey = _curKey; }
          } catch (e) { lastBt = { ok: false, reason: 'Backtest error: ' + ((e && e.message) || e) }; }
          lastSig = '';
          render();
          setTimeout(function () { try { var el = host.querySelector('.cb-bt'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {} }, 80);
        }, 40);
      } else if (act === 'scenario') {
        var SE = null;
        try { SE = (typeof window !== 'undefined' && window.ScenarioEngine) ? window.ScenarioEngine : (typeof ScenarioEngine !== 'undefined' ? ScenarioEngine : null); } catch (e) { SE = null; }
        if (b) { b.disabled = true; b.textContent = '⏳ Simulating…'; }
        setTimeout(function () {
          try {
            var minN = (SE && SE.DEFAULTS && SE.DEFAULTS.minHistory) || 80;
            if (!SE) { lastSc = { ok: false, reason: 'Scenario engine failed to load (scenario.js).' }; }
            else if (!_lastCandles || _lastCandles.length < minN) { lastSc = { ok: false, reason: 'Need ' + minN + '+ candles for the scenario cone (have ' + (_lastCandles ? _lastCandles.length : 0) + ').' }; }
            else {
              var o = { horizon: 20 };
              var pl = lastReport && lastReport.plan;
              if (pl && pl.side && pl.side !== 'NONE' && pl.entry > 0 && pl.stop > 0 && pl.targets && pl.targets[0] && pl.targets[0].price > 0) {
                o.entry = pl.entry; o.stop = pl.stop; o.target = pl.targets[0].price;
              }
              lastSc = SE.forecast(_lastCandles, o); lastScKey = _curKey;
            }
          } catch (e) { lastSc = { ok: false, reason: 'Scenario error: ' + ((e && e.message) || e) }; }
          lastSig = '';
          render();
          setTimeout(function () { try { var el = host.querySelector('.cb-sc'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {} }, 80);
        }, 40);
      }
    }

    function boot() {
      host = document.getElementById('chartBrainHost');
      if (!host) return false;
      if (host.__cbWired) return true;
      host.__cbWired = true;
      host.addEventListener('click', onClick);
      timer = setInterval(function () {
        try {
          var on = activePane();
          var panesEl = document.getElementById('tvPanes');
          if (panesEl) panesEl.classList.toggle('cb-open', on);
          if (on) render();
        } catch (e) { /* never break the chart tab */ }
      }, 1200);
      if (timer.unref) timer.unref();
      /* re-render promptly after a chart rebuild / visibility event */
      try { window.addEventListener('sr:ind-visibility', function () { if (activePane()) { lastSig = ''; render(); } }); } catch (e) {}
      document.addEventListener('visibilitychange', function () { if (!document.hidden && activePane()) { lastSig = ''; render(); } });
      render();
      return true;
    }
    var tries = 0;
    var bootTimer = setInterval(function () {
      tries++;
      if (boot() || tries > 80) clearInterval(bootTimer);
    }, 500);
    if (bootTimer.unref) bootTimer.unref();

    /* test/debug hook */
    UI._controller = { render: render, setHost: function (h) { host = h; }, analyze: function (c, o) { return CB.analyze(c, o); } };
  }

  return UI;
});
