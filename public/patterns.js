/* ====================================================================
   PATTERN RECOGNITION ENGINE (v1.0)
   Detects classical and advanced chart patterns mathematically.
   ==================================================================== */
'use strict';

const Patterns = (function () {
  const MIN_PATTERN_LENGTH = 10;
  const MAX_PATTERN_LENGTH = 100;

  function detectAll(high, low, close, volume) {
    const patterns = [];

    // Classical Patterns
    patterns.push(...detectHeadAndShoulders(high, low, close));
    patterns.push(...detectInverseHeadAndShoulders(high, low, close));
    patterns.push(...detectDoubleTop(high, low, close));
    patterns.push(...detectDoubleBottom(high, low, close));
    patterns.push(...detectTripleTop(high, low, close));
    patterns.push(...detectTripleBottom(high, low, close));
    patterns.push(...detectAscendingTriangle(high, low, close));
    patterns.push(...detectDescendingTriangle(high, low, close));
    patterns.push(...detectSymmetricalTriangle(high, low, close));
    patterns.push(...detectWedge(high, low, close, 'rising'));
    patterns.push(...detectWedge(high, low, close, 'falling'));
    patterns.push(...detectFlag(high, low, close, volume, 'bull'));
    patterns.push(...detectFlag(high, low, close, volume, 'bear'));
    patterns.push(...detectPennant(high, low, close, volume));
    patterns.push(...detectCupAndHandle(high, low, close, volume));

    // Harmonic Patterns
    patterns.push(...detectGartley(high, low, close));
    patterns.push(...detectButterfly(high, low, close));
    patterns.push(...detectBat(high, low, close));
    patterns.push(...detectCrab(high, low, close));

    // Candlestick Patterns
    patterns.push(...detectCandlestickPatterns(high, low, close, volume));

    // Sort by confidence and recency
    return patterns
      .filter(p => p.confidence > 0.5)
      .sort((a, b) => b.confidence - a.confidence || b.endIdx - a.endIdx)
      .slice(0, 20);
  }

  /* ---- Helper Functions ---- */
  function findSwings(high, low, left = 3, right = 3) {
    const swings = { highs: [], lows: [] };
    for (let i = 2; i < high.length - 2; i++) {
      let isHigh = true, isLow = true;
      for (let j = i - 2; j <= i + 2; j++) {
        if (j !== i) {
          if (high[j] >= high[i]) isHigh = false;
          if (low[j] <= low[i]) isLow = false;
        }
      }
      if (isHigh) swings.highs.push({ idx: i, price: high[i] });
      if (isLow) swings.lows.push({ idx: i, price: low[i] });
    }
    return swings;
  }

  function isSimilar(p1, p2, tolerance = 0.02) {
    return Math.abs(p1 - p2) / Math.max(p1, p2) < tolerance;
  }

  function calculateConfidence(base, modifiers) {
    let conf = base;
    for (const m of modifiers) conf *= m;
    return Math.min(1, Math.max(0, conf));
  }

  /* ---- Classical Patterns ---- */
  function detectHeadAndShoulders(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;

    for (let i = 2; i < highs.length - 1; i++) {
      const left = highs[i - 2];
      const head = highs[i - 1];
      const right = highs[i];

      if (head.price > left.price && head.price > right.price &&
          isSimilar(left.price, right.price, 0.03) &&
          (head.idx - left.idx) > 5 && (right.idx - head.idx) > 5) {

        // Find neckline
        const leftLow = findLowBetween(low, left.idx, head.idx);
        const rightLow = findLowBetween(low, head.idx, right.idx);
        if (!leftLow || !rightLow) continue;

        const neckline = (leftLow.price + rightLow.price) / 2;
        const currentPrice = arguments[3][arguments[3].length - 1];

        if (currentPrice < neckline * 1.01) {
          const target = neckline - (head.price - neckline);
          const confidence = 0.75 + (isSimilar(left.price, right.price, 0.015) ? 0.1 : 0);
          patterns.push({
            type: 'Head and Shoulders',
            direction: 'bearish',
            startIdx: left.idx,
            endIdx: right.idx,
            headIdx: head.idx,
            neckline,
            target: target.toFixed(2),
            confidence: Math.min(0.95, confidence),
            description: `H&S complete, neckline at ${neckline.toFixed(2)}, target ${target.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function findLowBetween(low, start, end) {
    let min = { idx: -1, price: Infinity };
    for (let i = start; i <= end && i < low.length; i++) {
      if (low[i] < min.price) min = { idx: i, price: low[i] };
    }
    return min.idx >= 0 ? min : null;
  }

  function detectInverseHeadAndShoulders(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const lows = swings.lows;

    for (let i = 2; i < lows.length - 1; i++) {
      const left = lows[i - 2];
      const head = lows[i - 1];
      const right = lows[i];

      if (head.price < left.price && head.price < right.price &&
          isSimilar(left.price, right.price, 0.03) &&
          (head.idx - left.idx) > 5 && (right.idx - head.idx) > 5) {

        const leftHigh = findHighBetween(arguments[0], left.idx, head.idx);
        const rightHigh = findHighBetween(arguments[0], head.idx, right.idx);
        if (!leftHigh || !rightHigh) continue;

        const neckline = (leftHigh.price + rightHigh.price) / 2;
        const currentPrice = arguments[2][arguments[2].length - 1];

        if (currentPrice > neckline * 0.99) {
          const target = neckline + (neckline - head.price);
          const confidence = 0.75 + (isSimilar(left.price, right.price, 0.015) ? 0.1 : 0);
          patterns.push({
            type: 'Inverse Head and Shoulders',
            direction: 'bullish',
            startIdx: left.idx,
            endIdx: right.idx,
            headIdx: head.idx,
            neckline,
            target: target.toFixed(2),
            confidence: Math.min(0.95, confidence),
            description: `Inverse H&S complete, neckline at ${neckline.toFixed(2)}, target ${target.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function findHighBetween(high, start, end) {
    let max = { idx: -1, price: -Infinity };
    for (let i = start; i <= end && i < high.length; i++) {
      if (high[i] > max.price) max = { idx: i, price: high[i] };
    }
    return max.idx >= 0 ? max : null;
  }

  function detectDoubleTop(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;

    for (let i = 1; i < highs.length; i++) {
      const first = highs[i - 1];
      const second = highs[i];

      if (isSimilar(first.price, second.price, 0.02) &&
          (second.idx - first.idx) > 10) {

        const valleyLow = findLowBetween(arguments[1], first.idx, second.idx);
        if (!valleyLow) continue;

        const currentPrice = arguments[2][arguments[2].length - 1];
        if (currentPrice < valleyLow.price * 1.01) {
          const target = valleyLow.price - (first.price - valleyLow.price);
          patterns.push({
            type: 'Double Top',
            direction: 'bearish',
            startIdx: first.idx,
            endIdx: second.idx,
            neckline: valleyLow.price,
            target: target.toFixed(2),
            confidence: 0.7,
            description: `Double Top at ${first.price.toFixed(2)}, neckline ${valleyLow.price.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function detectDoubleBottom(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const lows = swings.lows;

    for (let i = 1; i < lows.length; i++) {
      const first = lows[i - 1];
      const second = lows[i];

      if (isSimilar(first.price, second.price, 0.02) &&
          (second.idx - first.idx) > 10) {

        const peakHigh = findHighBetween(arguments[0], first.idx, second.idx);
        if (!peakHigh) continue;

        const currentPrice = arguments[2][arguments[2].length - 1];
        if (currentPrice > peakHigh.price * 0.99) {
          const target = peakHigh.price + (peakHigh.price - first.price);
          patterns.push({
            type: 'Double Bottom',
            direction: 'bullish',
            startIdx: first.idx,
            endIdx: second.idx,
            neckline: peakHigh.price,
            target: target.toFixed(2),
            confidence: 0.7,
            description: `Double Bottom at ${first.price.toFixed(2)}, neckline ${peakHigh.price.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function detectTripleTop(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;

    for (let i = 2; i < highs.length; i++) {
      const first = highs[i - 2];
      const second = highs[i - 1];
      const third = highs[i];

      if (isSimilar(first.price, second.price, 0.015) &&
          isSimilar(second.price, third.price, 0.015) &&
          (third.idx - first.idx) > 15) {

        const valley1 = findLowBetween(arguments[1], first.idx, second.idx);
        const valley2 = findLowBetween(arguments[1], second.idx, third.idx);
        if (!valley1 || !valley2) continue;

        const neckline = (valley1.price + valley2.price) / 2;
        const currentPrice = arguments[2][arguments[2].length - 1];

        if (currentPrice < neckline * 1.01) {
          const target = neckline - (first.price - neckline);
          patterns.push({
            type: 'Triple Top',
            direction: 'bearish',
            startIdx: first.idx,
            endIdx: third.idx,
            neckline,
            target: target.toFixed(2),
            confidence: 0.8,
            description: `Triple Top at ${first.price.toFixed(2)}, neckline ${neckline.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function detectTripleBottom(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const lows = swings.lows;

    for (let i = 2; i < lows.length; i++) {
      const first = lows[i - 2];
      const second = lows[i - 1];
      const third = lows[i];

      if (isSimilar(first.price, second.price, 0.015) &&
          isSimilar(second.price, third.price, 0.015) &&
          (third.idx - first.idx) > 15) {

        const peak1 = findHighBetween(arguments[0], first.idx, second.idx);
        const peak2 = findHighBetween(arguments[0], second.idx, third.idx);
        if (!peak1 || !peak2) continue;

        const neckline = (peak1.price + peak2.price) / 2;
        const currentPrice = arguments[2][arguments[2].length - 1];

        if (currentPrice > neckline * 0.99) {
          const target = neckline + (neckline - first.price);
          patterns.push({
            type: 'Triple Bottom',
            direction: 'bullish',
            startIdx: first.idx,
            endIdx: third.idx,
            neckline,
            target: target.toFixed(2),
            confidence: 0.8,
            description: `Triple Bottom at ${first.price.toFixed(2)}, neckline ${neckline.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function detectAscendingTriangle(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;
    const lows = swings.lows;

    for (let i = 2; i < highs.length; i++) {
      const h1 = highs[i - 2];
      const h2 = highs[i - 1];
      const h3 = highs[i];

      // Flat tops
      if (isSimilar(h1.price, h2.price, 0.01) && isSimilar(h2.price, h3.price, 0.01)) {
        // Rising bottoms
        const recentLows = lows.filter(l => l.idx > h1.idx && l.idx < highs[i].idx);
        if (recentLows.length >= 2) {
          const rising = recentLows.every((l, i) => i === 0 || l.price > recentLows[i - 1].price);
          if (rising) {
            const resistance = (h1.price + h2.price + h3.price) / 3;
            const currentPrice = arguments[2][arguments[2].length - 1];
            if (currentPrice > resistance * 0.995) {
              patterns.push({
                type: 'Ascending Triangle',
                direction: 'bullish',
                resistance: resistance.toFixed(2),
                confidence: 0.75,
                description: `Ascending Triangle, resistance at ${resistance.toFixed(2)}`
              });
            }
          }
        }
      }
    }
    return patterns;
  }

  function detectDescendingTriangle(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;
    const lows = swings.lows;

    for (let i = 2; i < lows.length; i++) {
      const l1 = lows[i - 2];
      const l2 = lows[i - 1];
      const l3 = lows[i];

      if (isSimilar(l1.price, l2.price, 0.01) && isSimilar(l2.price, l3.price, 0.01)) {
        const recentHighs = highs.filter(h => h.idx > l1.idx && h.idx < lows[i].idx);
        if (recentHighs.length >= 2) {
          const falling = recentHighs.every((h, i) => i === 0 || h.price < recentHighs[i - 1].price);
          if (falling) {
            const support = (l1.price + l2.price + l3.price) / 3;
            const currentPrice = arguments[2][arguments[2].length - 1];
            if (currentPrice < support * 1.005) {
              patterns.push({
                type: 'Descending Triangle',
                direction: 'bearish',
                support: support.toFixed(2),
                confidence: 0.75,
                description: `Descending Triangle, support at ${support.toFixed(2)}`
              });
            }
          }
        }
      }
    }
    return patterns;
  }

  function detectSymmetricalTriangle(high, low, close) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs;
    const lows = swings.lows;

    for (let i = 2; i < highs.length && i < lows.length; i++) {
      const recentHighs = highs.slice(-3);
      const recentLows = lows.slice(-3);

      if (recentHighs.length === 3 && recentLows.length === 3) {
        const highsFalling = recentHighs.every((h, i) => i === 0 || h.price < recentHighs[i - 1].price);
        const lowsRising = recentLows.every((l, i) => i === 0 || l.price > recentLows[i - 1].price);

        if (highsFalling && lowsRising) {
          const currentPrice = arguments[2][arguments[2].length - 1];
          const resistance = recentHighs[recentHighs.length - 1].price;
          const support = recentLows[recentLows.length - 1].price;
          const mid = (resistance + support) / 2;

          patterns.push({
            type: 'Symmetrical Triangle',
            direction: currentPrice > mid ? 'bullish' : 'bearish',
            resistance: resistance.toFixed(2),
            support: support.toFixed(2),
            confidence: 0.7,
            description: `Symmetrical Triangle, apex near ${mid.toFixed(2)}`
          });
        }
      }
    }
    return patterns;
  }

  function detectWedge(high, low, close, type) {
    const patterns = [];
    const swings = findSwings(high, low);
    const highs = swings.highs.slice(-5);
    const lows = swings.lows.slice(-5);

    if (highs.length < 3 || lows.length < 3) return patterns;

    const highsFalling = highs.every((h, i) => i === 0 || h.price < highs[i - 1].price);
    const highsRising = highs.every((h, i) => i === 0 || h.price > highs[i - 1].price);
    const lowsFalling = lows.every((l, i) => i === 0 || l.price < lows[i - 1].price);
    const lowsRising = lows.every((l, i) => i === 0 || l.price > lows[i - 1].price);

    if (type === 'rising' && highsRising && lowsRising) {
      // Rising wedge - bearish
      const currentPrice = arguments[3][arguments[3].length - 1];
      const support = Math.min(...lows.map(l => l.price));
      if (currentPrice < support * 1.02) {
        patterns.push({
          type: 'Rising Wedge',
          direction: 'bearish',
          confidence: 0.7,
          description: 'Rising Wedge - bearish reversal pattern'
        });
      }
    } else if (type === 'falling' && highsFalling && lowsFalling) {
      // Falling wedge - bullish
      const currentPrice = arguments[3][arguments[3].length - 1];
      const resistance = Math.max(...highs.map(h => h.price));
      if (currentPrice > resistance * 0.98) {
        patterns.push({
          type: 'Falling Wedge',
          direction: 'bullish',
          confidence: 0.7,
          description: 'Falling Wedge - bullish reversal pattern'
        });
      }
    }
    return patterns;
  }

  function detectFlag(high, low, close, volume, type) {
    const patterns = [];
    // Simplified flag detection - needs strong trend then consolidation
    const lookback = 20;
    const recentClose = close.slice(-lookback);
    const recentVol = volume.slice(-volume.length + lookback);

    if (recentClose.length < lookback) return patterns;

    const trend = (recentClose[recentClose.length - 1] - recentClose[0]) / recentClose[0];

    if (type === 'bull' && trend > 0.05) {
      // Strong up move, then consolidation
      const recentHigh = Math.max(...close.slice(-10));
      const recentLow = Math.min(...close.slice(-10));
      const range = (recentHigh - recentLow) / recentHigh;

      if (range < 0.03) { // Tight consolidation
        const avgVol = volume.slice(-20).reduce((a, b) => a + b, 0) / 20;
        const flagVol = volume.slice(-5).reduce((a, b) => a + b, 0) / 5;

        if (flagVol < avgVol * 0.7) { // Volume drying up
          patterns.push({
            type: 'Bull Flag',
            direction: 'bullish',
            confidence: 0.65,
            description: 'Bull Flag - continuation pattern'
          });
        }
      }
    } else if (type === 'bear' && trend < -0.05) {
      const recentHigh = Math.max(...close.slice(-10));
      const recentLow = Math.min(...close.slice(-10));
      const range = (recentHigh - recentLow) / recentHigh;

      if (range < 0.03) {
        const avgVol = volume.slice(-20).reduce((a, b) => a + b, 0) / 20;
        const flagVol = volume.slice(-5).reduce((a, b) => a + b, 0) / 5;

        if (flagVol < avgVol * 0.7) {
          patterns.push({
            type: 'Bear Flag',
            direction: 'bearish',
            confidence: 0.65,
            description: 'Bear Flag - continuation pattern'
          });
        }
      }
    }
    return patterns;
  }

  function detectPennant(high, low, close, volume) {
    // Similar to flag but with converging trendlines
    return [];
  }

  function detectCupAndHandle(high, low, close, volume) {
    const patterns = [];
    const lookback = 50;
    if (close.length < lookback) return patterns;

    const recent = close.slice(-lookback);
    const maxIdx = recent.indexOf(Math.max(...recent));
    const minIdx = recent.indexOf(Math.min(...recent));

    // Cup: U-shape with rounded bottom
    if (minIdx > 5 && minIdx < maxIdx - 5 && maxIdx > recent.length - 10) {
      const leftRim = recent[0];
      const bottom = recent[minIdx];
      const rightRim = recent[maxIdx];

      const cupDepth = (leftRim - bottom) / leftRim;
      const rimSimilarity = Math.abs(leftRim - rightRim) / leftRim;

      if (cupDepth > 0.1 && cupDepth < 0.5 && rimSimilarity < 0.05) {
        // Handle: small pullback after cup
        const handleStart = maxIdx;
        const handleEnd = recent.length - 1;
        const handleLow = Math.min(...recent.slice(handleStart));
        const handleDepth = (rightRim - handleLow) / rightRim;

        if (handleDepth > 0.02 && handleDepth < 0.15) {
          patterns.push({
            type: 'Cup and Handle',
            direction: 'bullish',
            confidence: 0.7,
            description: 'Cup and Handle - bullish continuation'
          });
        }
      }
    }
    return patterns;
  }

  /* ---- Harmonic Patterns ---- */
  function detectGartley(high, low, close) {
    // Gartley: XA, AB, BC, CD with specific Fibonacci ratios
    return [];
  }

  function detectButterfly(high, low, close) {
    return [];
  }

  function detectBat(high, low, close) {
    return [];
  }

  function detectCrab(high, low, close) {
    return [];
  }

  /* ---- Candlestick Patterns ---- */
  function detectCandlestickPatterns(high, low, close, volume) {
    const patterns = [];
    const len = close.length;
    if (len < 3) return patterns;

    for (let i = len - 10; i < len; i++) {
      if (i < 2) continue;

      const o1 = close[i - 2], h1 = high[i - 2], l1 = low[i - 2], c1 = close[i - 2];
      const o2 = close[i - 1], h2 = high[i - 1], l2 = low[i - 1], c2 = close[i - 1];
      const o3 = close[i], h3 = high[i], l3 = low[i], c3 = close[i];

      const body1 = Math.abs(c1 - o1), range1 = h1 - l1;
      const body2 = Math.abs(c2 - o2), range2 = h2 - l2;
      const body3 = Math.abs(c3 - o3), range3 = h3 - l3;

      // Doji
      if (body3 / range3 < 0.1) {
        patterns.push({ type: 'Doji', direction: 'neutral', confidence: 0.5, idx: i });
      }

      // Hammer / Hanging Man
      const lowerShadow3 = Math.min(o3, c3) - l3;
      const upperShadow3 = h3 - Math.max(o3, c3);
      if (lowerShadow3 > 2 * body3 && upperShadow3 < body3) {
        patterns.push({ type: 'Hammer', direction: 'bullish', confidence: 0.6, idx: i });
      }
      if (upperShadow3 > 2 * body3 && lowerShadow3 < body3) {
        patterns.push({ type: 'Shooting Star', direction: 'bearish', confidence: 0.6, idx: i });
      }

      // Engulfing
      if (c2 > o2 && c1 < o1 && c2 > o1 && o2 < c1) {
        patterns.push({ type: 'Bullish Engulfing', direction: 'bullish', confidence: 0.7, idx: i - 1 });
      }
      if (c2 < o2 && c1 > o1 && c2 < o1 && o2 > c1) {
        patterns.push({ type: 'Bearish Engulfing', direction: 'bearish', confidence: 0.7, idx: i - 1 });
      }

      // Morning/Evening Star
      if (c1 < o1 && body2 / range2 < 0.3 && c3 > o3 && c3 > (o1 + c1) / 2) {
        patterns.push({ type: 'Morning Star', direction: 'bullish', confidence: 0.75, idx: i - 2 });
      }
      if (c1 > o1 && body2 / range2 < 0.3 && c3 < o3 && c3 < (o1 + c1) / 2) {
        patterns.push({ type: 'Evening Star', direction: 'bearish', confidence: 0.75, idx: i - 2 });
      }

      // Three White Soldiers / Three Black Crows
      if (i >= 4) {
        const c4 = close[i - 3], o4 = close[i - 3]; // simplified
        if (c1 > o1 && c2 > o2 && c3 > o3 && c1 > c2 && c2 > c3) {
          patterns.push({ type: 'Three White Soldiers', direction: 'bullish', confidence: 0.8, idx: i - 2 });
        }
        if (c1 < o1 && c2 < o2 && c3 < o3 && c1 < c2 && c2 < c3) {
          patterns.push({ type: 'Three Black Crows', direction: 'bearish', confidence: 0.8, idx: i - 2 });
        }
      }
    }

    return patterns.slice(-20); // Recent only
  }

  /* ---- Public API ---- */
  return {
    detectAll,
    findSwings,
    detectHeadAndShoulders,
    detectInverseHeadAndShoulders,
    detectDoubleTop,
    detectDoubleBottom,
    detectAscendingTriangle,
    detectDescendingTriangle,
    detectSymmetricalTriangle,
    detectWedge,
    detectFlag,
    detectCupAndHandle,
    detectCandlestickPatterns
  };
})();

/* Export */
if (typeof module !== 'undefined' && module.exports) module.exports = Patterns;
else if (typeof window !== 'undefined') window.Patterns = Patterns;