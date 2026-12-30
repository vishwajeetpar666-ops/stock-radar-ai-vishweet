/* ====================================================================
   ADVANCED RISK MANAGEMENT & POSITION SIZING ENGINE (v1.0)
   Mathematical position sizing, risk metrics, and portfolio heat.
   ==================================================================== */
'use strict';

const RiskEngine = (function () {
  /* ---- Core Risk Metrics ---- */
  function calculateMetrics(trades) {
    if (!trades || !trades.length) return null;

    const wins = trades.filter(t => t.pnl > 0);
    const losses = trades.filter(t => t.pnl <= 0);

    const totalPnL = trades.reduce((a, b) => a + b.pnl, 0);
    const winRate = wins.length / trades.length;
    const avgWin = wins.length ? wins.reduce((a, b) => a + b.pnl, 0) / wins.length : 0;
    const avgLoss = losses.length ? Math.abs(losses.reduce((a, b) => a + b.pnl, 0) / losses.length) : 0;
    const profitFactor = avgLoss > 0 ? (avgWin * wins.length) / (avgLoss * losses.length) : 0;
    const expectancy = (winRate * avgWin) - ((1 - winRate) * avgLoss);

    // Max Drawdown
    let peak = -Infinity, maxDD = 0;
    let running = 0;
    for (const t of trades) {
      running += t.pnl;
      if (running > peak) peak = running;
      const dd = peak - running;
      if (dd > maxDD) maxDD = dd;
    }

    // Sharpe-like ratio (daily returns)
    const returns = trades.map(t => t.pnlPct || 0);
    const meanRet = returns.reduce((a, b) => a + b, 0) / returns.length;
    const stdRet = Math.sqrt(returns.reduce((s, r) => s + (r - meanRet) ** 2, 0) / returns.length);
    const sharpe = stdRet > 0 ? meanRet / stdRet * Math.sqrt(252) : 0;

    // Consecutive wins/losses
    let maxConsecWins = 0, maxConsecLosses = 0, curr = 0;
    for (const t of trades) {
      if (t.pnl > 0) { curr = curr >= 0 ? curr + 1 : 1; }
      else { curr = curr <= 0 ? curr - 1 : -1; }
      if (curr > maxConsecWins) maxConsecWins = curr;
      if (curr < maxConsecLosses) maxConsecLosses = curr;
    }

    return {
      totalTrades: trades.length,
      wins: wins.length,
      losses: losses.length,
      winRate: Math.round(winRate * 10000) / 100,
      avgWin: Math.round(avgWin * 100) / 100,
      avgLoss: Math.round(avgLoss * 100) / 100,
      profitFactor: Math.round(profitFactor * 100) / 100,
      expectancy: Math.round(expectancy * 100) / 100,
      totalPnL: Math.round(totalPnL * 100) / 100,
      maxDrawdown: Math.round(maxDD * 100) / 100,
      sharpe: Math.round(sharpe * 100) / 100,
      maxConsecWins,
      maxConsecLosses: Math.abs(maxConsecLosses),
      riskRating: calculateRiskRating({ winRate, profitFactor, maxDD: maxDD, sharpe })
    };
  }

  function calculateRiskRating(metrics) {
    let score = 0;
    if (metrics.winRate > 55) score += 2;
    else if (metrics.winRate > 50) score += 1;
    if (metrics.profitFactor > 2) score += 2;
    else if (metrics.profitFactor > 1.5) score += 1;
    if (metrics.maxDD < 5) score += 2;
    else if (metrics.maxDD < 10) score += 1;
    if (metrics.sharpe > 2) score += 2;
    else if (metrics.sharpe > 1) score += 1;
    if (score >= 6) return 'LOW';
    if (score >= 4) return 'MEDIUM';
    if (score >= 2) return 'HIGH';
    return 'CRITICAL';
  }

  /* ---- Position Sizing ---- */
  function calculatePositionSize(params) {
    const {
      equity,
      riskPercent = 2,
      entry,
      stopLoss,
      target,
      maxPositionPercent = 10,
      volatilityAdjustment = true,
      atr,
      kellyFraction = 0.5
    } = params;

    if (!equity || equity <= 0 || !entry || !stopLoss) {
      return { error: 'Missing required parameters' };
    }

    const riskPerShare = Math.abs(entry - stopLoss);
    if (riskPerShare === 0) return { error: 'Entry equals stop loss' };

    // Basic fixed fractional
    const riskAmount = equity * (riskPercent / 100);
    let shares = Math.floor(riskAmount / riskPerShare);

    // Max position limit
    const maxShares = Math.floor(equity * (maxPositionPercent / 100) / entry);
    shares = Math.min(shares, maxShares);

    // Volatility adjustment
    if (volatilityAdjustment && atr && atr > 0) {
      const atrPct = (atr / entry) * 100;
      if (atrPct > 3) shares = Math.floor(shares * 0.7); // High vol - reduce
      else if (atrPct > 2) shares = Math.floor(shares * 0.85);
    }

    // Kelly Criterion adjustment
    // Would need win rate and avg win/loss from history
    // shares = Math.floor(shares * kellyFraction);

    const riskAmountActual = shares * riskPerShare;
    const positionValue = shares * entry;
    const portfolioPercent = (positionValue / equity) * 100;
    const riskReward = Math.abs((params.target || entry) - entry) / riskPerShare;

    return {
      shares,
      entry,
      stopLoss,
      target: params.target,
      riskPerShare: Math.round(riskPerShare * 100) / 100,
      riskAmount: Math.round(riskAmountActual * 100) / 100,
      riskPercent: Math.round((riskAmountActual / equity) * 10000) / 100,
      positionValue: Math.round(positionValue * 100) / 100,
      portfolioPercent: Math.round(portfolioPercent * 100) / 100,
      riskReward: Math.round((params.target ? Math.abs(params.target - entry) / riskPerShare : 0) * 100) / 100,
      maxLossIfStopped: Math.round(riskAmountActual * 100) / 100,
      maxProfitIfTarget: params.target ? Math.round((Math.abs(params.target - entry) * shares) * 100) / 100 : 0
    };
  }

  function calculatePyramidEntries(params) {
    const { entry, stopLoss, target, maxLayers = 3, layerSizes = [0.5, 0.3, 0.2] } = params;
    if (!entry || !stopLoss) return [];

    const layers = [];
    let currentEntry = entry;
    const distance = Math.abs(entry - (params.target || entry)) / (layerSizes.length + 1);

    for (let i = 0; i < Math.min(maxLayers, layerSizes.length); i++) {
      const layerEntry = params.side === 'BUY'
        ? entry - (i * distance * 0.5)
        : entry + (i * distance * 0.5);
      const layerStop = params.side === 'BUY'
        ? stopLoss - (i * (entry - stopLoss) * 0.3)
        : stopLoss + (i * (stopLoss - entry) * 0.3);

      layers.push({
        layer: i + 1,
        sizePercent: layerSizes[i] * 100,
        entry: Math.round(layerEntry * 100) / 100,
        stopLoss: Math.round(layerStop * 100) / 100,
        target: params.target
      });
    }
    return layers;
  }

  /* ---- Portfolio Heat & Correlation ---- */
  function calculatePortfolioHeat(positions, equity) {
    if (!positions || !positions.length) return { heat: 0, details: [] };

    let totalRisk = 0;
    const details = positions.map(p => {
      const positionRisk = Math.abs(p.entry - p.stopLoss) * p.shares;
      const riskPct = equity > 0 ? (positionRisk / equity) * 100 : 0;
      totalRisk += positionRisk;
      return {
        symbol: p.symbol,
        shares: p.shares,
        entry: p.entry,
        stopLoss: p.stopLoss,
        riskAmount: Math.round(Math.abs(p.entry - p.stopLoss) * p.shares * 100) / 100,
        riskPercent: Math.round((Math.abs(p.entry - p.stopLoss) * p.shares / equity) * 10000) / 100
      };
    });

    const totalRiskPct = equity > 0 ? (totalRisk / equity) * 100 : 0;
    let heatLevel = 'LOW';
    if (totalRiskPct > 8) heatLevel = 'CRITICAL';
    else if (totalRiskPct > 5) heatLevel = 'HIGH';
    else if (totalRiskPct > 3) heatLevel = 'MEDIUM';

    return {
      totalRisk: Math.round(totalRisk * 100) / 100,
      totalRiskPercent: Math.round(totalRiskPct * 100) / 100,
      heatLevel,
      details,
      canAddPosition: totalRiskPct < 6,
      remainingRiskBudget: Math.max(0, Math.round((6 - totalRiskPct) * 100) / 100)
    };
  }

  function calculateCorrelationMatrix(positions, priceHistory) {
    // Simplified - would need actual price history
    const symbols = [...new Set(positions.map(p => p.symbol))];
    const matrix = {};

    for (const s1 of symbols) {
      matrix[s1] = {};
      for (const s2 of symbols) {
        if (s1 === s2) {
          matrix[s1][s2] = 1;
        } else {
          // Would calculate from priceHistory
          matrix[s1][s2] = 0; // placeholder
        }
      }
    }
    return matrix;
  }

  /* ---- Stop Loss Strategies ---- */
  function calculateATRStop(entry, atr, multiplier = 2, side = 'BUY') {
    return side === 'BUY'
      ? entry - atr * multiplier
      : entry + atr * multiplier;
  }

  function calculateTrailingStop(currentPrice, highestHigh, lowestLow, atr, trailType = 'atr', side = 'BUY') {
    if (side === 'BUY') {
      if (trailType === 'atr') {
        return highestHigh - (arguments[4] || 2) * (arguments[5] || 1); // atr * multiplier
      }
      if (trailType === 'percent') {
        return highestHigh * (1 - (arguments[4] || 0.05));
      }
      if (trailType === 'chandelier') {
        return highestHigh - 3 * (arguments[5] || 1);
      }
    } else {
      if (trailType === 'atr') {
        return lowestLow + (arguments[4] || 2) * (arguments[5] || 1);
      }
      if (trailType === 'percent') {
        return lowestLow * (1 + (arguments[4] || 0.05));
      }
      if (trailType === 'chandelier') {
        return lowestLow + 3 * (arguments[5] || 1);
      }
    }
    return side === 'BUY' ? lowestLow : highestHigh;
  }

  /* ---- Daily Loss Cap ---- */
  function checkDailyLossCap(realizedPnL, equity, capPercent = 2) {
    const cap = equity * (capPercent / 100);
    const used = Math.abs(Math.min(0, realizedPnL));
    const pctUsed = (used / cap) * 100;

    return {
      allowed: realizedPnL > -cap,
      cap: Math.round(cap * 100) / 100,
      used: Math.round(used * 100) / 100,
      remaining: Math.round(Math.max(0, cap - used) * 100) / 100,
      percentUsed: Math.round((used / cap) * 10000) / 100,
      blocked: realizedPnL <= -cap
    };
  }

  /* ---- Kelly Criterion ---- */
  function kellyCriterion(winRate, avgWin, avgLoss) {
    if (avgLoss <= 0) return 0;
    const b = avgWin / avgLoss;
    const p = winRate / 100;
    const kelly = (p * b - (1 - p)) / b;
    return Math.max(0, Math.min(1, kelly));
  }

  function halfKelly(winRate, avgWin, avgLoss) {
    return kellyCriterion(winRate, avgWin, avgLoss) / 2;
  }

  /* ---- Monte Carlo Simulation ---- */
  function monteCarloSimulation(params, iterations = 1000) {
    const { winRate, avgWin, avgLoss, tradesPerYear = 100, years = 10, startingEquity = 100000 } = params;
    const results = [];

    for (let i = 0; i < iterations; i++) {
      let equity = startingEquity;
      const equityCurve = [equity];

      for (let y = 0; y < years; y++) {
        for (let t = 0; t < tradesPerYear; t++) {
          if (Math.random() < winRate / 100) {
            equity *= (1 + avgWin / 100);
          } else {
            equity *= (1 - avgLoss / 100);
          }
        }
        equityCurve.push(equity);
      }
      results.push({ finalEquity: equity, curve: equityCurve });
    }

    const finalEquities = results.map(r => r.finalEquity).sort((a, b) => a - b);
    return {
      median: finalEquities[Math.floor(iterations / 2)],
      percentile5: finalEquities[Math.floor(iterations * 0.05)],
      percentile95: finalEquities[Math.floor(iterations * 0.95)],
      probProfit: results.filter(r => r.finalEquity > startingEquity).length / iterations,
      probDouble: results.filter(r => r.finalEquity > startingEquity * 2).length / iterations,
      probRuin: results.filter(r => r.finalEquity < startingEquity * 0.5).length / iterations,
      avgFinal: results.reduce((a, b) => a + b.finalEquity, 0) / iterations
    };
  }

  /* ---- Public API ---- */
  return {
    calculateMetrics,
    calculatePositionSize,
    calculatePyramidEntries,
    calculatePortfolioHeat,
    calculateCorrelationMatrix,
    calculateATRStop,
    calculateTrailingStop,
    checkDailyLossCap,
    kellyCriterion,
    halfKelly,
    monteCarloSimulation
  };
})();

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = RiskEngine;
else if (typeof window !== 'undefined') window.RiskEngine = RiskEngine;