/* ====================================================================
   SMART ALERT & NOTIFICATION ENGINE (v1.0)
   Intelligent price, pattern, and condition alerts with deduplication.
   ==================================================================== */
'use strict';

const AlertEngine = (function () {
  const alerts = new Map(); // key -> alert config
  const triggered = new Map(); // key -> last triggered timestamp
  const DEDUPE_WINDOW = 5 * 60 * 1000; // 5 minutes

  /* ---- Alert Types ---- */
  const TYPES = {
    PRICE: 'price',
    PERCENT_CHANGE: 'percent_change',
    VOLUME_SPIKE: 'volume_spike',
    PATTERN: 'pattern',
    INDICATOR: 'indicator',
    LEVEL_BREAK: 'level_break',
    RSI_EXTREME: 'rsi_extreme',
    MOVING_AVG_CROSS: 'ma_cross',
    BOLLINGER_SQUEEZE: 'bb_squeeze',
    VOLATILITY_BREAKOUT: 'vol_breakout',
    NEWS_SENTIMENT: 'news_sentiment',
    DAILY_LOSS_CAP: 'daily_loss_cap',
    DRAWDOWN: 'drawdown'
  };

  /* ---- Create Alert ---- */
  function createAlert(config) {
    const id = generateId(config);
    const alert = {
      id,
      ...config,
      created: Date.now(),
      enabled: true,
      triggerCount: 0,
      lastTriggered: null
    };
    alerts.set(id, alert);
    persist();
    return id;
  }

  function generateId(config) {
    const parts = [config.type, config.symbol, config.exchange, config.condition];
    return btoa(parts.join('|')).slice(0, 32);
  }

  /* ---- Built-in Alert Templates ---- */
  const TEMPLATES = {
    priceAbove: (symbol, exchange, price) => ({
      type: TYPES.PRICE,
      symbol,
      exchange,
      condition: 'above',
      price,
      message: `${symbol} crossed above ₹${price}`
    }),
    priceBelow: (symbol, exchange, price) => ({
      type: TYPES.PRICE,
      symbol,
      exchange,
      condition: 'below',
      price,
      message: `${symbol} dropped below ₹${price}`
    }),
    percentChange: (symbol, exchange, pct, period = '1d') => ({
      type: TYPES.PERCENT_CHANGE,
      symbol,
      exchange,
      condition: pct > 0 ? 'up' : 'down',
      percent: Math.abs(pct),
      period,
      message: `${symbol} ${pct > 0 ? 'gained' : 'dropped'} ${Math.abs(pct)}% (${period})`
    }),
    volumeSpike: (symbol, exchange, multiplier = 3) => ({
      type: TYPES.VOLUME_SPIKE,
      symbol,
      exchange,
      multiplier,
      message: `${symbol} volume spiked ${multiplier}x average`
    }),
    rsiExtreme: (symbol, exchange, level = 70, direction = 'overbought') => ({
      type: TYPES.RSI_EXTREME,
      symbol,
      exchange,
      level,
      direction,
      message: `${symbol} RSI ${direction} at ${level}`
    }),
    maCross: (symbol, exchange, fast = 20, slow = 50, direction = 'golden') => ({
      type: TYPES.MOVING_AVG_CROSS,
      symbol,
      exchange,
      fast,
      slow,
      direction,
      message: `${symbol} ${fast}/${slow} MA ${direction === 'golden' ? 'golden' : 'death'} cross`
    }),
    bollingerSqueeze: (symbol, exchange, width = 0.05) => ({
      type: TYPES.BOLLINGER_SQUEEZE,
      symbol,
      exchange,
      width,
      message: `${symbol} Bollinger Bands squeezed (${(width * 100).toFixed(1)}% width)`
    }),
    supportBreak: (symbol, exchange, level) => ({
      type: TYPES.LEVEL_BREAK,
      symbol,
      exchange,
      level,
      condition: 'below',
      message: `${symbol} broke support at ₹${level}`
    }),
    resistanceBreak: (symbol, exchange, level) => ({
      type: TYPES.LEVEL_BREAK,
      symbol,
      exchange,
      level,
      condition: 'above',
      message: `${symbol} broke resistance at ₹${level}`
    }),
    patternDetected: (symbol, exchange, pattern, direction) => ({
      type: TYPES.PATTERN,
      symbol,
      exchange,
      pattern,
      direction,
      message: `${pattern} detected on ${symbol} (${direction})`
    }),
    dailyLossCap: (threshold = 2) => ({
      type: TYPES.DAILY_LOSS_CAP,
      threshold,
      message: `Daily loss cap ${threshold}% reached - no new entries`
    }),
    drawdown: (symbol, threshold = 10) => ({
      type: TYPES.DRAWDOWN,
      symbol,
      threshold,
      message: `${symbol} drawdown exceeded ${threshold}%`
    })
  };

  /* ---- Condition Evaluation ---- */
  function evaluateAll(marketData) {
    const now = Date.now();
    const results = [];

    for (const [id, alert] of alerts) {
      if (!alert.enabled) continue;

      // Deduplication check
      const last = triggered.get(id);
      if (last && now - last < DEDUPE_WINDOW) continue;

      let triggered_now = false;
      let message = alert.message;

      try {
        switch (alert.type) {
          case TYPES.PRICE:
            triggered_now = evaluatePrice(alert, marketData);
            break;
          case TYPES.PERCENT_CHANGE:
            triggered_now = evaluatePercentChange(alert, marketData);
            break;
          case TYPES.VOLUME_SPIKE:
            triggered_now = evaluateVolumeSpike(alert, marketData);
            break;
          case TYPES.RSI_EXTREME:
            triggered_now = evaluateRSI(alert, marketData);
            break;
          case TYPES.MOVING_AVG_CROSS:
            triggered_now = evaluateMACross(alert, marketData);
            break;
          case TYPES.BOLLINGER_SQUEEZE:
            triggered_now = evaluateBBSqueeze(alert, marketData);
            break;
          case TYPES.LEVEL_BREAK:
            triggered_now = evaluateLevelBreak(alert, marketData);
            break;
          case TYPES.PATTERN:
            triggered_now = evaluatePattern(alert, marketData);
            break;
          case TYPES.DAILY_LOSS_CAP:
            triggered_now = evaluateDailyLossCap(alert, marketData);
            break;
          case TYPES.DRAWDOWN:
            triggered_now = evaluateDrawdown(alert, marketData);
            break;
        }
      } catch (e) {
        console.warn('[AlertEngine] Evaluation error:', id, e.message);
      }

      if (triggered_now) {
        alert.triggerCount++;
        alert.lastTriggered = now;
        triggered.set(id, now);
        results.push({
          id,
          alert,
          message,
          timestamp: now,
          data: marketData
        });
      }
    }

    if (results.length) persist();
    return results;
  }

  /* ---- Individual Evaluators ---- */
  function evaluatePrice(alert, data) {
    const price = data.price || data.close?.[data.close.length - 1];
    if (!price) return false;
    if (alert.condition === 'above') return price >= alert.price;
    if (alert.condition === 'below') return price <= alert.price;
    return false;
  }

  function evaluatePercentChange(alert, data) {
    if (!data.close || data.close.length < 2) return false;
    const change = ((data.close[data.close.length - 1] - data.close[0]) / data.close[0]) * 100;
    if (alert.condition === 'up') return change >= alert.percent;
    if (alert.condition === 'down') return change <= -alert.percent;
    return false;
  }

  function evaluateVolumeSpike(alert, data) {
    if (!data.volume || data.volume.length < 20) return false;
    const avg = data.volume.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const current = data.volume[data.volume.length - 1];
    return current >= avg * (alert.multiplier || 3);
  }

  function evaluateRSI(alert, data) {
    if (!window.AI || !data.close || data.close.length < 14) return false;
    const rsi = window.AI.rsi(data.close);
    if (alert.direction === 'overbought') return rsi >= alert.level;
    if (alert.direction === 'oversold') return rsi <= alert.level;
    return false;
  }

  function evaluateMACross(alert, data) {
    if (!data.close || data.close.length < alert.slow) return false;
    const fast = sma(data.close.slice(-alert.fast), alert.fast);
    const slow = sma(data.close.slice(-alert.slow), alert.slow);
    const prevFast = sma(data.close.slice(-alert.fast - 1, -1), alert.fast);
    const prevSlow = sma(data.close.slice(-alert.slow - 1, -1), alert.slow);

    const crossedUp = prevFast <= prevSlow && fast > slow;
    const crossedDown = prevFast >= prevSlow && fast < slow;

    if (alert.direction === 'golden') return crossedUp;
    if (alert.direction === 'death') return crossedDown;
    return false;
  }

  function evaluateBBSqueeze(alert, data) {
    if (!window.AI || !data.close || data.close.length < 20) return false;
    const bb = window.AI.bollinger(data.close, 20, 2);
    const width = (bb.upper - bb.lower) / bb.middle;
    return width < (alert.width || 0.05);
  }

  function evaluateLevelBreak(alert, data) {
    const price = data.price || data.close?.[data.close.length - 1];
    if (!price) return false;
    if (alert.condition === 'above') return price >= alert.level;
    if (alert.condition === 'below') return price <= alert.level;
    return false;
  }

  function evaluatePattern(alert, data) {
    if (!window.Patterns || !data.high || !data.low || !data.close) return false;
    const patterns = window.Patterns.detectAll(data.high, data.low, data.close, data.volume);
    return patterns.some(p =>
      p.type.toLowerCase().includes(alert.pattern.toLowerCase()) &&
      p.direction === alert.direction
    );
  }

  function evaluateDailyLossCap(alert, data) {
    if (!data.realizedPnL || !data.equity) return false;
    const cap = data.equity * (alert.threshold / 100);
    return data.realizedPnL <= -cap;
  }

  function evaluateDrawdown(alert, data) {
    if (!data.equity || !data.peakEquity) return false;
    const dd = ((data.peakEquity - data.equity) / data.peakEquity) * 100;
    return dd >= alert.threshold;
  }

  function sma(arr, period) {
    return arr.slice(-period).reduce((a, b) => a + b, 0) / period;
  }

  /* ---- Management Functions ---- */
  function enableAlert(id) {
    const alert = alerts.get(id);
    if (alert) { alert.enabled = true; persist(); return true; }
    return false;
  }

  function disableAlert(id) {
    const alert = alerts.get(id);
    if (alert) { alert.enabled = false; persist(); return true; }
    return false;
  }

  function deleteAlert(id) {
    alerts.delete(id);
    triggered.delete(id);
    persist();
  }

  function getAllAlerts() {
    return Array.from(alerts.values());
  }

  function getActiveAlerts() {
    return Array.from(alerts.values()).filter(a => a.enabled);
  }

  function getAlert(id) {
    return alerts.get(id);
  }

  /* ---- Persistence ---- */
  function persist() {
    try {
      const data = Array.from(alerts.entries());
      localStorage.setItem('sr-alerts', JSON.stringify(data));
    } catch (e) {}
  }

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem('sr-alerts') || '[]');
      alerts.clear();
      for (const [id, alert] of data) alerts.set(id, alert);
    } catch (e) {}
  }

  /* ---- Public API ---- */
  return {
    createAlert,
    TEMPLATES,
    TYPES,
    evaluateAll,
    enableAlert,
    disableAlert,
    deleteAlert,
    getAllAlerts,
    getActiveAlerts,
    getAlert,
    load,
    DEDUPE_WINDOW
  };
})();

/* Auto-load on init */
if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => AlertEngine.load());
  } else {
    AlertEngine.load();
  }
}

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = AlertEngine;
else if (typeof window !== 'undefined') window.AlertEngine = AlertEngine;