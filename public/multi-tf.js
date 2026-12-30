/* ====================================================================
   MULTI-TIMEFRAME INTELLIGENCE ENGINE (v1.0)
   Analyzes multiple timeframes simultaneously for alignment signals.
   ==================================================================== */
'use strict';

const MultiTF = (function () {
  const TF_MAP = {
    '1m': { label: '1m', weight: 0.5 },
    '5m': { label: '5m', weight: 0.7 },
    '15m': { label: '15m', weight: 1.0 },
    '1h': { label: '1h', weight: 1.5 },
    '4h': { label: '4h', weight: 2.0 },
    '1d': { label: '1d', weight: 3.0 },
    '1w': { label: '1w', weight: 4.0 }
  };

  const CORE_TFS = ['15m', '1h', '4h', '1d'];

  async function fetchTFData(symbol, exchange, timeframe, limit = 500) {
    try {
      const res = await fetch(`/api/candles/${encodeURIComponent(symbol)}?ex=${exchange}&tf=${timeframe}&limit=${limit}`);
      if (!res.ok) return null;
      const data = await res.json();
      return data.candles || [];
    } catch (e) {
      console.warn(`[MultiTF] Failed to fetch ${timeframe}:`, e.message);
      return null;
    }
  }

  function analyzeTF(candles) {
    if (!candles || candles.length < 50) return null;

    const close = candles.map(c => c.close);
    const high = candles.map(c => c.high);
    const low = candles.map(c => c.low);
    const volume = candles.map(c => c.volume || 0);

    const AI = window.AI;
    if (!AI) return null;

    const trend = AI.detectTrend(close);
    const rsi = AI.rsi(close);
    const structure = AI.detectMarketStructure(high, low, close);
    const volRegime = AI.volatilityRegime(close);
    const levels = AI.findLevels(high, low, close);
    const volAnomaly = AI.detectVolumeAnomaly(volume);
    const atr = AI.atr(high, low, close);

    return {
      trend,
      rsi,
      structure,
      volRegime,
      levels: levels.length,
      volAnomaly: volAnomaly.anomaly,
      atr: atr,
      currentPrice: close[close.length - 1],
      timestamp: Date.now()
    };
  }

  async function analyzeAllTFs(symbol, exchange = 'NSE') {
    const results = {};

    // Fetch all core timeframes in parallel
    const promises = CORE_TFS.map(async (tf) => {
      const candles = await fetchTFData(symbol, exchange, tf);
      if (candles) {
        results[tf] = analyzeTF(candles);
      }
    });

    await Promise.all(promises);

    // Compute alignment
    const alignment = computeAlignment(results);
    const consensus = computeConsensus(results);

    return {
      timeframes: results,
      alignment,
      consensus,
      timestamp: Date.now(),
      symbol,
      exchange
    };
  }

  function computeAlignment(results) {
    const bullish = Object.values(results).filter(r => r && r.trend === 'bullish').length;
    const bearish = Object.values(results).filter(r => r && r.trend === 'bearish').length;
    const sideways = Object.values(results).filter(r => r && r.trend === 'sideways').length;
    const total = Object.keys(results).length;

    let score = 0;
    let alignment = 'mixed';

    if (bullish > bearish && bullish > sideways) {
      alignment = 'bullish';
      score = bullish / (total || 1);
    } else if (bearish > bullish && bearish > sideways) {
      alignment = 'bearish';
      score = bearish / (total || 1);
    } else {
      alignment = 'mixed';
      score = Math.max(bullish, bearish, sideways) / (total || 1);
    }

    return {
      direction: alignment,
      score: Math.round(score * 100) / 100,
      breakdown: { bullish, bearish, sideways, total }
    };
  }

  function computeConsensus(results) {
    let bullScore = 0, bearScore = 0;
    let totalWeight = 0;

    for (const [tf, data] of Object.entries(results)) {
      if (!data) continue;
      const weight = TF_MAP[tf]?.weight || 1;
      totalWeight += weight;

      // Trend contribution
      if (data.trend === 'bullish') bullScore += weight * 2;
      else if (data.trend === 'bearish') bearScore += weight * 2;

      // RSI contribution
      if (data.rsi > 70) bearScore += weight * 0.5;
      else if (data.rsi < 30) bullScore += weight * 0.5;

      // Structure
      if (data.structure?.bos === 'bullish') bullScore += weight * 1.5;
      else if (data.structure?.bos === 'bearish') bearScore += weight * 1.5;

      // Volume
      if (data.volAnomaly) {
        // Volume anomaly in direction of trend adds weight
        if (data.trend === 'bullish') bullScore += weight * 0.5;
        else if (data.trend === 'bearish') bearScore += weight * 0.5;
      }
    }

    const maxScore = totalWeight * 4; // theoretical max
    const netScore = (bullScore - bearScore) / maxScore;

    let direction = 'neutral';
    if (netScore > 0.3) direction = 'bullish';
    else if (netScore < -0.3) direction = 'bearish';

    return {
      direction,
      confidence: Math.min(1, Math.abs(netScore) * 1.5),
      bullScore: Math.round(bullScore * 10) / 10,
      bearScore: Math.round(bearScore * 10) / 10,
      netScore: Math.round(netScore * 100) / 100
    };
  }

  function generateTFSignal(results, consensus) {
    if (!consensus || consensus.direction === 'neutral') {
      return { action: 'WAIT', reason: 'No clear multi-timeframe consensus' };
    }

    const currentTF = results['15m'] || results['1h'] || Object.values(results)[0];
    if (!currentTF) return { action: 'WAIT', reason: 'Insufficient data' };

    const entry = currentTF.currentPrice;
    const atr = currentTF.atr || 0;

    // Determine stop and target based on consensus
    let stop, target1, target2;

    if (consensus.direction === 'bullish') {
      // Find nearest support
      const supports = [];
      for (const [tf, data] of Object.entries(results)) {
        if (data && data.levels) {
          // Would need actual levels from data
        }
      }
      stop = entry - atr * 1.5;
      target1 = entry + atr * 2;
      target2 = entry + atr * 3.5;
    } else {
      stop = entry + atr * 1.5;
      target1 = entry - atr * 2;
      target2 = entry - atr * 3.5;
    }

    const risk = Math.abs(entry - (stop || entry));
    const reward = Math.abs((target1 || entry) - entry);

    return {
      action: consensus.direction === 'bullish' ? 'BUY' : 'SELL',
      entry: entry,
      stop: stop,
      target1: target1,
      target2: target2,
      riskReward: risk > 0 ? (reward / risk).toFixed(2) : 'N/A',
      confidence: Math.round(consensus.confidence * 100),
      reasoning: `Multi-TF ${consensus.direction} (${consensus.confidence * 100}% confidence)`
    };
  }

  /* ---- Public API ---- */
  return {
    analyzeAllTFs,
    computeAlignment,
    computeConsensus,
    generateTFSignal,
    TF_MAP,
    CORE_TFS
  };
})();

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = MultiTF;
else if (typeof window !== 'undefined') window.MultiTF = MultiTF;