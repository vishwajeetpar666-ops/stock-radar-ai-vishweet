/* ====================================================================
   ADVANCED CHART INTELLIGENCE OVERLAY (v1.0)
   Integrates with Lightweight Charts for intelligent visual analysis.
   ==================================================================== */
'use strict';

const ChartIntel = (function () {
  let chart = null;
  let candleSeries = null;
  let analysisLayer = null;
  let currentSymbol = '';
  let currentData = null;
  let indicators = {};

  /* ---- DOM Elements ---- */
  function getEl(id) { return document.getElementById(id); }

  /* ---- Initialize Chart Intelligence Panel ---- */
  function init() {
    createIntelPanel();
    hookChartEvents();
    console.log('[ChartIntel] Initialized');
  }

  function createIntelPanel() {
    const container = getEl('chartIntelPanel');
    if (!container) return;

    container.innerHTML = `
      <div class="intel-panel" style="
        background: var(--pnl); border: 1px solid var(--line); border-radius: 8px;
        padding: 12px; margin-top: 8px; font-size: 12px; color: var(--tx);
      ">
        <div class="intel-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-weight:700;color:var(--acc);">🧠 Chart Intelligence</span>
          <button id="intelRefresh" style="background:var(--btn);border:1px solid var(--line);border-radius:4px;padding:4px 8px;cursor:pointer;">Refresh</button>
        </div>
        <div class="intel-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;">
          <div class="intel-card" id="intelTrend">
            <div class="intel-label">Trend</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelStructure">
            <div class="intel-label">Market Structure</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelVolatility">
            <div class="intel-label">Volatility Regime</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelVolume">
            <div class="intel-label">Volume Profile</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelLevels">
            <div class="intel-label">Key Levels</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelSignal">
            <div class="intel-label">AI Signal</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelRiskReward">
            <div class="intel-label">Risk/Reward</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
          <div class="intel-card" id="intelMultiTF">
            <div class="intel-label">Multi-TF Alignment</div>
            <div class="intel-value" style="font-weight:700;font-size:14px;">Analyzing...</div>
            <div class="intel-detail"></div>
          </div>
        </div>
        <div class="intel-actions" style="margin-top:12px;padding-top:8px;border-top:1px solid var(--line);display:flex;gap:8px;">
          <button id="intelAutoTrade" style="flex:1;background:var(--acc);color:var(--acc-ink);border:none;border-radius:4px;padding:8px;font-weight:700;cursor:pointer;">Auto-Analyze Current</button>
          <button id="intelDeepScan" style="flex:1;background:var(--btn);color:var(--tx);border:1px solid var(--line);border-radius:4px;padding:8px;cursor:pointer;">Deep Scan</button>
        </div>
      </div>
    `;

    getEl('intelRefresh')?.addEventListener('click', runFullAnalysis);
    getEl('intelAutoTrade')?.addEventListener('click', runFullAnalysis);
    getEl('intelDeepScan')?.addEventListener('click', runDeepScan);
  }

  function hookChartEvents() {
    // Hook into the existing chart rendering
    const originalLoadAnalysis = window.loadAnalysis;
    if (originalLoadAnalysis) {
      window.loadAnalysis = async function (sym, tf, opts) {
        await originalLoadAnalysis(sym, tf, opts);
        if (typeof window.AI !== 'undefined' && window.S?.candleSeries) {
          setTimeout(() => runFullAnalysis(), 500);
        }
      };
    }
  }

  /* ---- Data Extraction ---- */
  function extractChartData() {
    if (!window.S?.candleSeries || !window.S?.analysis) return null;

    // Get OHLCV data from the candle series (LightweightCharts)
    const seriesData = window.S.candleSeries?.data?.();
    if (!seriesData || !seriesData.length) return null;

    return {
      open: seriesData.map(c => c.open),
      high: seriesData.map(c => c.high),
      low: seriesData.map(c => c.low),
      close: seriesData.map(c => c.close),
      volume: seriesData.map(c => c.volume || 0),
      time: seriesData.map(c => c.time)
    };
  }

  /* ---- Main Analysis Functions ---- */
  function runFullAnalysis() {
    const data = extractChartData();
    if (!data) {
      updatePanel('No chart data available');
      return;
    }

    const intel = window.AI;
    if (!intel) {
      updatePanel('AI Engine not loaded');
      return;
    }

    const signal = intel.generateSignal(data);
    const structure = intel.detectMarketStructure(data.high, data.low, data.close);
    const trend = intel.detectTrend(data.close);
    const volRegime = intel.volatilityRegime(data.close);
    
    // Use analysis data for levels if available
    const analysis = window.S?.analysis;
    const levels = (analysis?.support && analysis?.resistance) 
      ? [{ price: analysis.resistance, touches: 1, type: 'resistance' }, { price: analysis.support, touches: 1, type: 'support' }]
      : intel.findLevels(data.high, data.low, data.close);
    
    // Use OBV as volume proxy since volume data is not available
    const obvData = window.S?.analysis?.chart?.obv || [];
    const obvValues = obvData.map(d => d.value);
    const volProfile = intel.volumeProfile(data.close, obvValues);
    const volAnomaly = intel.detectVolumeAnomaly(obvValues);
    const rsi = intel.rsi(data.close);
    const atr = intel.atr(data.high, data.low, data.close);
    const currentPrice = data.close[data.close.length - 1];

    // Update UI Panels
    updateTrendPanel(trend, rsi, structure);
    updateStructurePanel(structure);
    updateVolatilityPanel(volRegime, atr, currentPrice);
    updateVolumePanel(volProfile, volAnomaly);
    updateLevelsPanel(levels, currentPrice);
    updateSignalPanel(signal);
    updateRiskRewardPanel(currentPrice, levels);
    updateMultiTFPanel(); // Would need multi-TF data

    // Draw on chart
    drawAnalysisOnChart(data, structure, levels, volProfile, signal);
  }

  function runDeepScan() {
    // Extended analysis with more data
    runFullAnalysis();
    // Could add: pattern recognition, fibonacci, harmonic patterns, etc.
  }

  /* ---- UI Update Functions ---- */
  function updateTrendPanel(trend, rsi, structure) {
    const colors = { bullish: 'var(--grn)', bearish: 'var(--red)', sideways: 'var(--mut)' };
    const labels = { bullish: '📈 Bullish', bearish: '📉 Bearish', sideways: '➡️ Sideways' };
    setHTML('intelTrend', `
      <div class="intel-label">Trend</div>
      <div class="intel-value" style="color:${colors[trend]};">${labels[trend]}</div>
      <div class="intel-detail">RSI: ${rsi.toFixed(1)} | Structure: ${structure.trend}</div>
    `);
  }

  function updateStructurePanel(structure) {
    const details = [];
    if (structure.higherHighs) details.push('HH ✓');
    if (structure.higherLows) details.push('HL ✓');
    if (structure.lowerHighs) details.push('LH ✓');
    if (structure.lowerLows) details.push('LL ✓');
    if (structure.bos) details.push(`BOS: ${structure.bos.toUpperCase()} ⚠️`);

    setHTML('intelStructure', `
      <div class="intel-label">Market Structure</div>
      <div class="intel-value" style="color:${structure.bos ? 'var(--red)' : 'var(--grn)'};">
        ${structure.bos ? 'BOS Detected' : 'Intact'}
      </div>
      <div class="intel-detail">${details.join(' | ')}</div>
    `);
  }

  function updateVolatilityPanel(regime, atr, price) {
    const colors = { high: 'var(--red)', normal: 'var(--acc)', low: 'var(--grn)' };
    const labels = { high: '🔴 High', normal: '🟡 Normal', low: '🟢 Low' };
    setHTML('intelVolatility', `
      <div class="intel-label">Volatility Regime</div>
      <div class="intel-value" style="color:${colors[regime]};">${labels[regime]}</div>
      <div class="intel-detail">ATR: ${price > 0 ? ((atr / price) * 100).toFixed(2) : 'N/A'}% of price</div>
    `);
  }

  function updateVolumePanel(volProfile, volAnomaly) {
    setHTML('intelVolume', `
      <div class="intel-label">Volume Profile</div>
      <div class="intel-value" style="color:${volAnomaly.anomaly ? 'var(--acc)' : 'var(--mut)'};">
        ${volAnomaly.anomaly ? '⚠️ Anomaly' : 'Normal'}
      </div>
      <div class="intel-detail">POC: ${volProfile.poc.toFixed(2)} | Ratio: ${volAnomaly.ratio.toFixed(2)}x</div>
    `);
  }

  function updateLevelsPanel(levels, currentPrice) {
    const nearby = levels.filter(l => Math.abs(l.price - currentPrice) / currentPrice < 0.05);
    setHTML('intelLevels', `
      <div class="intel-label">Key Levels</div>
      <div class="intel-value">${levels.length} found</div>
      <div class="intel-detail">
        ${nearby.slice(0, 3).map(l => `${l.type}: ${l.price.toFixed(2)} (${l.touches}t)`).join(' | ') || 'No nearby levels'}
      </div>
    `);
  }

  function updateSignalPanel(signal) {
    const colors = { bullish: 'var(--grn)', bearish: 'var(--red)', neutral: 'var(--mut)' };
    const labels = { bullish: '🟢 BUY', bearish: '🔴 SELL', neutral: '⚪ NEUTRAL' };
    setHTML('intelSignal', `
      <div class="intel-label">AI Signal</div>
      <div class="intel-value" style="color:${colors[signal.netDirection]};">${labels[signal.netDirection]}</div>
      <div class="intel-detail">Confidence: ${(signal.confidence * 100).toFixed(0)}% | B:${signal.bullScore} S:${signal.bearScore}</div>
    `);
  }

  function updateRiskRewardPanel(price, levels) {
    const resistance = levels.filter(l => l.type === 'resistance' && l.price > price).sort((a, b) => a.price - b.price)[0];
    const support = levels.filter(l => l.type === 'support' && l.price < price).sort((a, b) => b.price - a.price)[0];

    if (resistance && support) {
      const rr = (resistance.price - price) / (price - support.price);
      setHTML('intelRiskReward', `
        <div class="intel-label">Risk/Reward</div>
        <div class="intel-value" style="color:${rr >= 2 ? 'var(--grn)' : rr >= 1.5 ? 'var(--acc)' : 'var(--red)'};">
          1:${rr.toFixed(2)}
        </div>
        <div class="intel-detail">R: ${(price - support.price).toFixed(2)} | R: ${(resistance.price - price).toFixed(2)}</div>
      `);
    } else {
      setHTML('intelRiskReward', `
        <div class="intel-label">Risk/Reward</div>
        <div class="intel-value">Need levels</div>
        <div class="intel-detail">Define support/resistance</div>
      `);
    }
  }

  function updateMultiTFPanel() {
    setHTML('intelMultiTF', `
      <div class="intel-label">Multi-TF Alignment</div>
      <div class="intel-value">Pending</div>
      <div class="intel-detail">Load 1h, 4h, 1d data for alignment</div>
    `);
  }

  function setHTML(id, html) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  function updatePanel(msg) {
    const container = document.getElementById('chartIntelPanel');
    if (container) container.innerHTML = `<div style="padding:20px;text-align:center;color:var(--mut);">${msg}</div>`;
  }

  /* ---- Chart Drawing Functions ---- */
  function drawAnalysisOnChart(data, structure, levels, volProfile, signal) {
    if (!window.S?.chart || !window.LightweightCharts) return;

    const chart = window.S.chart;
    if (!chart) return;

    // Remove old drawings
    if (window.S.intelDrawings) {
      window.S.intelDrawings.forEach(d => {
        try { chart.removePrimitive(d); } catch (e) {}
      });
    }
    window.S.intelDrawings = [];

    // Draw Support/Resistance Levels
    levels.slice(0, 5).forEach(level => {
      const line = window.S.candleSeries.createPriceLine({
        price: level.price,
        color: level.type === 'resistance' ? 'rgba(220, 38, 38, 0.6)' : 'rgba(34, 197, 94, 0.6)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: `${level.type} ${level.price.toFixed(2)} (${level.touches}t)`
      });
      window.S.intelDrawings.push(line);
    });

    // Draw Trend Channel if structure is clear
    if (structure.trend !== 'sideways') {
      // Add trend line drawing logic here
    }

    // Draw Volume Profile as horizontal bars
    if (volProfile && volProfile.distribution) {
      const maxVol = Math.max(...volProfile.distribution.map(d => d.volume));
      if (maxVol > 0) {
        volProfile.distribution.forEach((bin, i) => {
          if (bin.volume / maxVol > 0.3) {
            const line = window.S.candleSeries.createPriceLine({
              price: bin.price,
              color: `rgba(59, 130, 246, ${0.2 + 0.4 * (bin.volume / maxVol)})`,
              lineWidth: Math.max(1, 3 * (bin.volume / maxVol)),
              lineStyle: 0,
              axisLabelVisible: false
            });
            window.S.intelDrawings.push(line);
          }
        });
      }
    }

    // Mark BOS/CHoCH
    if (structure.bos) {
      const lastIdx = data.close.length - 1;
      const bosPrice = data.close[lastIdx];
      const marker = window.S.candleSeries.createPriceLine({
        price: bosPrice,
        color: structure.bos === 'bullish' ? 'rgba(34, 197, 94, 0.8)' : 'rgba(220, 38, 38, 0.8)',
        lineWidth: 2,
        lineStyle: 0,
        axisLabelVisible: true,
        title: `BOS: ${structure.bos.toUpperCase()}`
      });
      window.S.intelDrawings.push(marker);
    }
  }

  /* ---- Public API ---- */
  return {
    init,
    runFullAnalysis,
    runDeepScan,
    drawAnalysisOnChart
  };
})();

/* Auto-init when DOM ready */
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => ChartIntel.init(), 1000));
  } else {
    setTimeout(() => ChartIntel.init(), 1000);
  }
}

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = ChartIntel;
else if (typeof window !== 'undefined') window.ChartIntel = ChartIntel;