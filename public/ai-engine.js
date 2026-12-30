/* ====================================================================
   ADVANCED CHART INTELLIGENCE ENGINE (v1.0)
   Pure mathematical/algorithmic intelligence for chart analysis.
   Zero external dependencies - pure math, statistics, and logic.
   ==================================================================== */
'use strict';

/* ---- Core Mathematical Utilities ---- */
const AI = {
  /* ---- Statistical Functions ---- */
  mean: (arr) => arr.reduce((a, b) => a + b, 0) / arr.length,
  std: (arr) => {
    const m = AI.mean(arr);
    return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
  },
  median: (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  },
  percentile: (arr, p) => {
    const s = [...arr].sort((a, b) => a - b);
    const idx = Math.ceil(p / 100 * s.length) - 1;
    return s[Math.max(0, idx)];
  },
  covariance: (x, y) => {
    const mx = AI.mean(x), my = AI.mean(y);
    return x.reduce((s, xi, i) => s + (xi - mx) * (y[i] - my), 0) / x.length;
  },
  correlation: (x, y) => AI.covariance(x, y) / (AI.std(x) * AI.std(y) || 1),
  linearRegression: (x, y) => {
    const n = x.length, mx = AI.mean(x), my = AI.mean(y);
    const b = x.reduce((s, xi, i) => s + (xi - mx) * (y[i] - my), 0) / x.reduce((s, xi) => s + (xi - mx) ** 2, 0);
    return { slope: b, intercept: my - b * mx };
  },

  /* ---- Technical Analysis Primitives ---- */
  sma: (arr, period) => arr.slice(-period).reduce((a, b) => a + b, 0) / period,
  ema: (arr, period, prevEMA) => {
    const k = 2 / (period + 1);
    return arr[arr.length - 1] * k + prevEMA * (1 - k);
  },
  rsi: (arr, period = 14) => {
    if (arr.length < period + 1) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = arr[arr.length - i] - arr[arr.length - i - 1];
      if (diff > 0) gains += diff; else losses -= diff;
    }
    const avgGain = gains / period, avgLoss = losses / period;
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
  },
  atr: (high, low, close, period = 14) => {
    const tr = [];
    for (let i = 1; i < high.length; i++) {
      tr.push(Math.max(
        high[i] - low[i],
        Math.abs(high[i] - close[i - 1]),
        Math.abs(low[i] - close[i - 1])
      ));
    }
    return AI.sma(tr.slice(-period), period);
  },
  bollinger: (arr, period = 20, mult = 2) => {
    const slice = arr.slice(-period);
    const mid = AI.mean(slice);
    const sd = AI.std(slice);
    return { upper: mid + mult * sd, middle: mid, lower: mid - mult * sd };
  },
  macd: (arr, fast = 12, slow = 26, signal = 9) => {
    const emaFast = arr.slice(-fast).reduce((a, b) => a + b, 0) / fast;
    const emaSlow = arr.slice(-slow).reduce((a, b) => a + b, 0) / slow;
    const macdLine = emaFast - emaSlow;
    // Simplified signal line
    return { macd: macdLine, signal: macdLine * 0.9, histogram: macdLine * 0.1 };
  },

  /* ---- Market Structure Detection ---- */
  findPivots: (high, low, left = 5, right = 5) => {
    const pivots = { highs: [], lows: [] };
    for (let i = left; i < high.length - right; i++) {
      let isHigh = true, isLow = true;
      for (let j = i - left; j <= i + right; j++) {
        if (j !== i) {
          if (high[j] >= high[i]) isHigh = false;
          if (low[j] <= low[i]) isLow = false;
        }
      }
      if (isHigh) pivots.highs.push({ idx: i, price: high[i] });
      if (isLow) pivots.lows.push({ idx: i, price: low[i] });
    }
    return pivots;
  },
  detectTrend: (close, lookback = 20) => {
    const slice = close.slice(-lookback);
    const reg = AI.linearRegression(slice.map((_, i) => i), slice);
    if (reg.slope > 0.001) return 'bullish';
    if (reg.slope < -0.001) return 'bearish';
    return 'sideways';
  },
  detectMarketStructure: (high, low, close) => {
    const pivots = AI.findPivots(high, low);
    const trend = AI.detectTrend(close);
    const structure = {
      trend,
      higherHighs: false,
      higherLows: false,
      lowerHighs: false,
      lowerLows: false,
      bos: null, // Break of Structure
      choch: null // Change of Character
    };
    const highs = pivots.highs.slice(-3);
    const lows = pivots.lows.slice(-3);
    if (highs.length >= 2) {
      structure.higherHighs = highs[highs.length - 1].price > highs[highs.length - 2].price;
      structure.lowerHighs = highs[highs.length - 1].price < highs[highs.length - 2].price;
    }
    if (lows.length >= 2) {
      structure.higherLows = lows[lows.length - 1].price > lows[lows.length - 2].price;
      structure.lowerLows = lows[lows.length - 1].price < lows[lows.length - 2].price;
    }
    // BOS detection
    if (trend === 'bullish' && structure.lowerLows) structure.bos = 'bearish';
    if (trend === 'bearish' && structure.higherHighs) structure.bos = 'bullish';
    return structure;
  },

  /* ---- Support & Resistance Intelligence ---- */
  findLevels: (high, low, close, sensitivity = 0.005) => {
    const allPrices = [...high, ...low, ...close];
    const levels = [];
    const sorted = [...allPrices].sort((a, b) => a - b);
    let cluster = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const base = cluster[0] || 1;
      if ((sorted[i] - cluster[cluster.length - 1]) / base < sensitivity) {
        cluster.push(sorted[i]);
      } else {
        if (cluster.length >= 2) levels.push(AI.mean(cluster));
        cluster = [sorted[i]];
      }
    }
    if (cluster.length >= 2) levels.push(AI.mean(cluster));
    // Filter by touch count
    return levels.map(level => ({
      price: level,
      touches: allPrices.filter(p => Math.abs(p - level) / (level || 1) < sensitivity * 2).length,
      type: level > close[close.length - 1] ? 'resistance' : 'support'
    })).sort((a, b) => b.touches - a.touches).slice(0, 10);
  },

  /* ---- Volume Intelligence ---- */
  volumeProfile: (close, volume, bins = 20) => {
    const min = Math.min(...close), max = Math.max(...close);
    if (max === min) return { poc: close[0], distribution: [] };
    const binSize = (max - min) / bins;
    const profile = Array(bins).fill(0);
    for (let i = 0; i < close.length; i++) {
      const idx = Math.min(bins - 1, Math.floor((close[i] - min) / binSize));
      profile[idx] += volume[i] || 0;
    }
    const maxVol = Math.max(...profile);
    if (maxVol === 0) return { poc: close[close.length - 1], distribution: [] };
    const pocIdx = profile.indexOf(maxVol);
    return {
      poc: min + (pocIdx + 0.5) * binSize,
      distribution: profile.map((v, i) => ({ price: min + (i + 0.5) * binSize, volume: v }))
    };
  },
  detectVolumeAnomaly: (volume, lookback = 20, threshold = 2.5) => {
    const recent = volume.slice(-lookback);
    const mean = AI.mean(recent), sd = AI.std(recent);
    const last = volume[volume.length - 1];
    if (mean === 0) return { anomaly: false, zscore: 0, ratio: 1 };
    const zscore = (last - mean) / (sd || 1);
    return { anomaly: Math.abs(zscore) > threshold, zscore, ratio: last / (mean || 1) };
  },

  /* ---- Volatility Analysis ---- */
  realizedVolatility: (close, period = 20) => {
    const returns = [];
    for (let i = 1; i < close.length; i++) {
      returns.push(Math.log(close[i] / close[i - 1]));
    }
    const recent = returns.slice(-period);
    return AI.std(recent) * Math.sqrt(252); // Annualized
  },
  volatilityRegime: (close, period = 50) => {
    const vol = AI.realizedVolatility(close, period);
    if (vol > 0.4) return 'high';
    if (vol > 0.2) return 'normal';
    return 'low';
  },

  /* ---- Smart Entry/Exit Analysis ---- */
  calculateRiskReward: (entry, stop, target) => {
    const risk = Math.abs(entry - stop);
    const reward = Math.abs(target - entry);
    return { risk, reward, ratio: risk > 0 ? reward / risk : 0 };
  },
  optimalPositionSize: (equity, riskPct, entry, stop) => {
    const riskPerShare = Math.abs(entry - stop);
    if (riskPerShare === 0) return 0;
    return Math.floor((equity * riskPct / 100) / riskPerShare);
  },
  kellyCriterion: (winRate, avgWin, avgLoss) => {
    if (avgLoss === 0) return 0;
    const b = avgWin / avgLoss;
    return Math.max(0, (winRate * b - (1 - winRate)) / b);
  },

  /* ---- False Breakout Detection ---- */
  detectFalseBreakout: (high, low, close, level, direction = 'up', lookback = 3) => {
    const recentClose = close.slice(-lookback);
    if (direction === 'up') {
      const broke = recentClose.some(c => c > level);
      const closedBelow = recentClose[recentClose.length - 1] < level;
      return broke && closedBelow;
    } else {
      const broke = recentClose.some(c => c < level);
      const closedAbove = recentClose[recentClose.length - 1] > level;
      return broke && closedAbove;
    }
  },

  /* ---- Multi-Timeframe Analysis ---- */
  alignTimeframes: (dataByTF) => {
    const trends = {};
    for (const [tf, closes] of Object.entries(dataByTF)) {
      trends[tf] = AI.detectTrend(closes);
    }
    const bullish = Object.values(trends).filter(t => t === 'bullish').length;
    const bearish = Object.values(trends).filter(t => t === 'bearish').length;
    return {
      trends,
      alignment: bullish > bearish ? 'bullish' : bearish > bullish ? 'bearish' : 'mixed',
      consensus: Math.max(bullish, bearish) / Object.keys(trends).length
    };
  },

  /* ---- Smart Signal Generation ---- */
  generateSignal: (ohlcv, indicators = {}) => {
    const { high, low, close, volume } = ohlcv;
    const signals = [];
    const currentPrice = close[close.length - 1];

    // Trend signal
    const trend = AI.detectTrend(close);
    if (trend !== 'sideways') signals.push({ type: 'trend', direction: trend, strength: 0.7 });

    // RSI signal
    const rsi = AI.rsi(close);
    if (rsi > 70) signals.push({ type: 'rsi', direction: 'bearish', strength: 0.6 });
    if (rsi < 30) signals.push({ type: 'rsi', direction: 'bullish', strength: 0.6 });

    // Volume anomaly
    const volAnomaly = AI.detectVolumeAnomaly(volume);
    if (volAnomaly.anomaly) signals.push({ type: 'volume', direction: volume[volume.length - 1] > volume[volume.length - 2] ? 'bullish' : 'bearish', strength: 0.5 });

    // Structure
    const structure = AI.detectMarketStructure(
      ohlcv.high, ohlcv.low, ohlcv.close
    );
    if (structure.bos) signals.push({ type: 'structure', direction: structure.bos, strength: 0.8 });

    // Aggregate
    let bullScore = 0, bearScore = 0;
    for (const s of signals) {
      if (s.direction === 'bullish') bullScore += s.strength;
      else if (s.direction === 'bearish') bearScore += s.strength;
    }

    return {
      signals,
      netDirection: bullScore > bearScore ? 'bullish' : bearScore > bullScore ? 'bearish' : 'neutral',
      confidence: Math.min(1, Math.abs(bullScore - bearScore) / signals.length),
      bullScore: Math.round(bullScore * 100) / 100,
      bearScore: Math.round(bearScore * 100) / 100
    };
  }
};

/* Export for both Node and Browser */
if (typeof module !== 'undefined' && module.exports) module.exports = AI;
else if (typeof window !== 'undefined') window.AI = AI;