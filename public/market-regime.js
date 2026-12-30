/* ====================================================================
   MARKET REGIME DETECTOR (v1.0)
   Identifies market regimes: Trending, Mean-Reverting, Volatile, Quiet.
   ==================================================================== */
'use strict';

const MarketRegime = (function () {
  const REGIMES = {
    TRENDING_BULL: 'trending_bull',
    TRENDING_BEAR: 'trending_bear',
    MEAN_REVERTING: 'mean_reverting',
    VOLATILE: 'volatile',
    QUIET: 'quiet',
    TRANSITION: 'transition'
  };

  const LOOKBACK = {
    short: 20,
    medium: 50,
    long: 200
  };

  function detect(close, high, low, volume) {
    if (!close || close.length < LOOKBACK.long) {
      return { regime: REGIMES.TRANSITION, confidence: 0, reason: 'Insufficient data' };
    }

    const AI = window.AI;
    if (!AI) return { regime: REGIMES.TRANSITION, confidence: 0, reason: 'AI not loaded' };

    const metrics = computeMetrics(close, high, low, volume);
    const regime = classifyRegime(metrics);
    const confidence = calculateConfidence(metrics, regime);

    return {
      regime,
      confidence: Math.round(confidence * 100) / 100,
      metrics,
      reason: generateReason(metrics, regime),
      timestamp: Date.now()
    };
  }

  function computeMetrics(close, high, low, volume) {
    const currentPrice = close[close.length - 1];

    // Trend metrics
    const trendShort = calculateTrend(close, LOOKBACK.short);
    const trendMedium = calculateTrend(close, LOOKBACK.medium);
    const trendLong = calculateTrend(close, LOOKBACK.long);

    // ADX-like trend strength
    const adx = calculateADX(high, low, close, 14);

    // Volatility
    const volatility = calculateVolatility(close, 20);
    const volPercentile = calculateVolPercentile(close);

    // Volume
    const volTrend = calculateVolumeTrend(volume);
    const volAnomaly = window.AI?.detectVolumeAnomaly?.(volume) || { anomaly: false };

    // Trend consistency
    const trendConsistency = calculateTrendConsistency(close);

    // Momentum
    const momentum = calculateMomentum(close, 10);

    // Mean reversion tendency
    const meanRev = calculateMeanReversion(close);

    return {
      trendShort,
      trendMedium,
      trendLong,
      adx,
      volatility,
      volPercentile,
      volTrend,
      volAnomaly,
      trendConsistency,
      momentum,
      meanRev,
      currentPrice: close[close.length - 1]
    };
  }

  function calculateTrend(close, period) {
    const slice = close.slice(-period);
    if (slice.length < 2) return 0;
    const reg = linearRegression(slice.map((_, i) => i), slice);
    return reg.slope / (reg.intercept || 1) * 100; // % per bar
  }

  function linearRegression(x, y) {
    const n = x.length;
    const mx = x.reduce((a, b) => a + b, 0) / n;
    const my = y.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (x[i] - x.reduce((a, b) => a + b, 0) / n) * (y[i] - y.reduce((a, b) => a + b, 0) / n);
      den += (x[i] - x.reduce((a, b) => a + b, 0) / n) ** 2;
    }
    const slope = den ? num / den : 0;
    const intercept = y.reduce((a, b) => a + b, 0) / n - slope * (x.reduce((a, b) => a + b, 0) / n);
    return { slope, intercept };
  }

  function calculateADX(high, low, close, period = 14) {
    if (high.length < period + 1) return 0;
    let plusDM = 0, minusDM = 0, tr = 0;
    for (let i = 1; i <= period; i++) {
      const idx = high.length - i;
      const upMove = high[idx] - high[idx - 1];
      const downMove = low[idx - 1] - low[idx];
      plusDM += upMove > downMove && upMove > 0 ? upMove : 0;
      minusDM += downMove > upMove && downMove > 0 ? downMove : 0;
      tr += Math.max(
        high[idx] - low[idx],
        Math.abs(high[idx] - arguments[2][arguments[2].length - i]),
        Math.abs(low[idx] - arguments[2][arguments[2].length - i])
      );
    }
    const atr = tr / period;
    const plusDI = atr > 0 ? (plusDM / atr) * 100 : 0;
    const minusDI = atr > 0 ? (minusDM / atr) * 100 : 0;
    const dx = (plusDI + minusDI) > 0 ? Math.abs(plusDI - minusDI) / (plusDI + minusDI) * 100 : 0;
    return dx; // Simplified - real ADX would smooth this
  }

  function calculateVolatility(close, period) {
    const returns = [];
    for (let i = 1; i < close.length; i++) {
      returns.push(Math.log(close[i] / close[i - 1]));
    }
    const recent = returns.slice(-period);
    return Math.sqrt(recent.reduce((a, b) => a + b ** 2, 0) / recent.length) * Math.sqrt(252);
  }

  function calculateVolPercentile(close) {
    const returns = [];
    for (let i = 1; i < close.length; i++) {
      returns.push(Math.abs(Math.log(close[i] / close[i - 1])));
    }
    const recent = returns.slice(-252); // ~1 year
    const current = returns[returns.length - 1];
    const sorted = [...recent].sort((a, b) => a - b);
    const rank = sorted.findIndex(v => v >= current);
    return rank / (sorted.length || 1);
  }

  function calculateVolumeTrend(volume) {
    if (!volume || volume.length < 20) return 'neutral';
    const recent = volume.slice(-10).reduce((a, b) => a + b, 0) / 10;
    const older = volume.slice(-20, -10).reduce((a, b) => a + b, 0) / 10;
    if (recent > older * 1.2) return 'increasing';
    if (recent < older * 0.8) return 'decreasing';
    return 'stable';
  }

  function calculateTrendConsistency(close) {
    const returns = [];
    for (let i = 1; i < close.length; i++) {
      returns.push(Math.log(close[i] / close[i - 1]));
    }
    const recent = returns.slice(-20);
    const positive = returns.filter(r => r > 0).length;
    return positive / returns.length;
  }

  function calculateMomentum(close, period) {
    if (close.length < period + 1) return 0;
    return (close[close.length - 1] - close[close.length - period - 1]) / close[close.length - period - 1] * 100;
  }

  function calculateMeanReversion(close) {
    const sma20 = close.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const current = close[close.length - 1];
    const deviation = (current - sma20) / sma20;
    return deviation; // Positive = above mean, negative = below
  }

  function classifyRegime(m) {
    const { adx, trendShort, trendMedium, trendLong, volatility, volPercentile, trendConsistency, meanRev } = m;

    // Strong trend with high ADX
    if (adx > 25 && m.trendShort > 0.1 && m.trendMedium > 0.1) {
      return REGIMES.TRENDING_BULL;
    }
    if (adx > 25 && m.trendShort < -0.1 && m.trendMedium < -0.1) {
      return REGIMES.TRENDING_BEAR;
    }

    // High volatility
    if (m.volPercentile > 0.8 || m.adx > 40) {
      return REGIMES.VOLATILE;
    }

    // Low volatility, low ADX
    if (m.volPercentile < 0.2 && m.adx < 20) {
      return REGIMES.QUIET;
    }

    // Mean reverting: price far from mean, low ADX
    if (Math.abs(m.meanRev) > 0.02 && m.adx < 20) {
      return REGIMES.MEAN_REVERTING;
    }

    // Transition
    return REGIMES.TRANSITION;
  }

  function calculateConfidence(m, regime) {
    let conf = 0.5;

    switch (regime) {
      case 'trending_bull':
      case 'trending_bear':
        conf = Math.min(0.95, 0.5 + m.adx / 100 + (m.trendShort > 0 ? 0.2 : 0));
        break;
      case 'volatile':
        conf = Math.min(0.9, 0.4 + m.volPercentile * 0.5);
        break;
      case 'quiet':
        conf = Math.min(0.85, 0.5 + (1 - m.volPercentile) * 0.3);
        break;
      case 'mean_reverting':
        conf = Math.min(0.85, 0.4 + Math.abs(arguments[0].meanRev) * 10);
        break;
    }

    return Math.min(0.95, Math.max(0.3, conf));
  }

  function generateReason(m, regime) {
    const reasons = [];
    if (m.adx > 25) reasons.push(`ADX ${m.adx.toFixed(0)}`);
    if (m.trendShort > 0.1) reasons.push('short-term up');
    if (m.trendShort < -0.1) reasons.push('short-term down');
    if (m.volPercentile > 0.8) reasons.push('high vol');
    if (m.volPercentile < 0.2) reasons.push('low vol');
    return reasons.join(', ') || 'mixed signals';
  }

  /* ---- Regime-Based Strategy Recommendations ---- */
  function getStrategyRecommendations(regime, metrics) {
    const strategies = {
      [REGIMES.TRENDING_BULL]: {
        style: 'trend_following',
        bias: 'long',
        timeframes: ['1h', '4h', '1d'],
        indicators: ['EMA 20/50', 'Supertrend', 'MACD'],
        avoid: 'counter-trend shorts',
        positionSizing: 'normal to aggressive',
        stopType: 'trailing (ATR 2x)'
      },
      [REGIMES.TRENDING_BEAR]: {
        style: 'trend_following',
        bias: 'short',
        timeframes: ['1h', '4h', '1d'],
        indicators: ['EMA 20/50', 'Supertrend', 'MACD'],
        avoid: 'counter-trend longs',
        positionSizing: 'normal to aggressive',
        stopType: 'trailing (ATR 2x)'
      },
      [REGIMES.MEAN_REVERTING]: {
        style: 'mean_reversion',
        bias: 'neutral',
        timeframes: ['15m', '1h', '4h'],
        indicators: ['Bollinger Bands', 'RSI', 'VWAP'],
        avoid: 'trend following',
        positionSizing: 'conservative',
        stopType: 'tight (ATR 1x)'
      },
      [REGIMES.VOLATILE]: {
        style: 'breakout / options',
        bias: 'directional',
        timeframes: ['5m', '15m', '1h'],
        indicators: ['ATR', 'Bollinger Bands', 'Volume'],
        avoid: 'tight stops, mean reversion',
        positionSizing: 'reduced',
        stopType: 'wide (ATR 3x)'
      },
      [REGIMES.QUIET]: {
        style: 'accumulation / options selling',
        bias: 'neutral',
        timeframes: ['1h', '4h', '1d'],
        indicators: ['VWAP', 'Volume Profile', 'RSI'],
        avoid: 'aggressive breakouts',
        positionSizing: 'small',
        stopType: 'tight (ATR 1x)'
      },
      [REGIMES.TRANSITION]: {
        style: 'wait_and_watch',
        bias: 'neutral',
        timeframes: ['15m', '1h'],
        indicators: ['Volume', 'Price Action'],
        avoid: 'large positions',
        positionSizing: 'minimal',
        stopType: 'very tight'
      }
    };

    return strategies[arguments[0]] || strategies.transition;
  }

  /* ---- Public API ---- */
  return {
    detect,
    REGIMES,
    getStrategyRecommendations
  };
})();

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = MarketRegime;
else if (typeof window !== 'undefined') window.MarketRegime = MarketRegime;