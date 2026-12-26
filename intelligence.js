/* ====================================================================
   AI SENTINEL · RISK-FIT, CRYPTO FIT, REVERSAL GUARD, DAY GUARD (v221)

   Pure functions only (no I/O, no network) so every rule can be unit
   tested without a broker, exchange or AI key.

   What this adds on top of the v220 AI War Room:
   1) assessCandidate(): risk-fit ranking for stock / option candidates.
      Penalises setups whose stop is tighter than 0.75 ATR (noise-hit
      risk), over-extended moves and thin reward:risk; rewards a clean
      ATR cushion and strong R:R. Ranking only — never adds, removes
      or relaxes a candidate or a safety filter.
   2) cryptoFit(): risk-fit for crypto spot signals (over-extended 24h
      moves, thin R:R, dead ranges). Ranking only.
   3) reversalGuard(): quant momentum-reversal exit. If a trade was in
      profit and round-trips, or drops fast before the hard stop, it
      asks the engine to exit early — it never widens a stop or holds
      past a stop / target / 7% auto-book / 23:30 crypto close.
   4) dayGuard(): combined stock + crypto daily loss-cap guard. Crypto
      must never get a fresh entry after the combined desk has hit the
      daily loss cap or is halted for the day.

   Nothing here promises profit. Hard stop-loss, daily loss cap, 7%
   auto-book, no-overnight and no-leverage rules always win.
   ==================================================================== */
'use strict';

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (d === undefined ? 0 : d);
}
function round2(v) { return Math.round(num(v) * 100) / 100; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, num(v))); }
function upper(v) { return String(v == null ? '' : v).trim().toUpperCase(); }

/* 1) STOCK / OPTION RISK-FIT ---------------------------------------- */
function assessCandidate(pick) {
  const p = pick || {};
  const lv = p.levels || {};
  const ai = p.ai || {};
  const entry = num(lv.entry);
  const stop = num(lv.stop);
  const t1 = num(lv.t1);
  const t2 = num(lv.t2) || t1;
  const atrPct = num(ai.atrPct);
  const conf = num(ai.confidence, num(p.conf));
  const decision = upper(p.decision) === 'SHORT' ? 'SHORT' : 'LONG';

  const risk = Math.abs(entry - stop);
  const reward = Math.abs(t2 - entry);
  const reward1 = Math.abs(t1 - entry);
  const rr = risk > 0 ? reward / risk : 0;
  const rr1 = risk > 0 ? reward1 / risk : 0;
  // Stop distance in ATR units: below ~0.75 ATR is inside normal noise.
  const stopAtr = risk > 0 && atrPct > 0 && entry > 0 ? ((risk / entry) * 100) / atrPct : 0;
  const chg = num(p.changePercent);
  const alignedMove = decision === 'LONG' ? chg : -chg;
  const stretch = atrPct > 0 ? Math.abs(chg) / atrPct : 0;

  let bonus = 0;
  const tags = [];

  if (rr > 0) {
    if (rr >= 2.1) { bonus += 3; tags.push('R:R ' + rr.toFixed(2) + ' strong'); }
    else if (rr >= 1.75) { bonus += 1; tags.push('R:R ' + rr.toFixed(2) + ' ok'); }
    else if (rr < 1.35) { bonus -= 4; tags.push('R:R ' + rr.toFixed(2) + ' thin'); }
  } else {
    bonus -= 2; tags.push('no target levels');
  }

  if (stopAtr > 0) {
    if (stopAtr < 0.75) { bonus -= 5; tags.push('SL under 0.75 ATR (noise-hit risk)'); }
    else if (stopAtr > 3.5) { bonus -= 2; tags.push('SL over 3.5 ATR (wide risk)'); }
    else if (stopAtr >= 0.9 && stopAtr <= 2.2) { bonus += 2; tags.push('SL ' + stopAtr.toFixed(1) + '× ATR cushion'); }
  }

  if (atrPct > 0) {
    if (alignedMove > 0 && stretch > 2.4) { bonus -= 5; tags.push('move ' + stretch.toFixed(1) + '× ATR over-extended'); }
    else if (alignedMove > 0 && stretch >= 0.7 && stretch <= 2.0) { bonus += 1; tags.push('orderly momentum'); }
  }

  if (conf >= 75) bonus += 1;
  else if (conf > 0 && conf < 60) bonus -= 1;

  return {
    bonus: Math.round(clamp(bonus, -10, 8) * 10) / 10,
    decision,
    rewardRisk: round2(rr),
    rewardRiskT1: round2(rr1),
    stopAtr: round2(stopAtr),
    stretch: round2(stretch),
    tags: tags.slice(0, 3),
    note: 'Risk-fit ranking only — every scan filter, stop-loss, confidence floor, AI gate and size rule still applies.'
  };
}

/* 2) CRYPTO SPOT RISK-FIT ------------------------------------------- */
function cryptoFit(coin) {
  const c = coin || {};
  const s = c.signal || {};
  const side = upper(s.side);
  if (side !== 'BUY' && side !== 'SELL') {
    return { bonus: 0, rewardRisk: 0, rangePct: 0, chg24h: round2(c.changePct), tags: ['no directional signal'] };
  }
  const price = num(c.price);
  const entry = num(s.entry, price);
  const stop = num(s.stop);
  const target = num(s.target);
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  const rr = risk > 0 ? reward / risk : 0;
  const chg = num(c.changePct);
  const aligned = side === 'BUY' ? chg : -chg;
  const sp = Array.isArray(c.spark) ? c.spark.filter(x => Number.isFinite(Number(x)) && Number(x) > 0).map(Number) : [];
  let rangePct = 0;
  if (sp.length >= 2) {
    const mn = Math.min.apply(null, sp), mx = Math.max.apply(null, sp);
    if (mn > 0) rangePct = ((mx - mn) / mn) * 100;
  }

  let bonus = 0;
  const tags = [];
  if (risk > 0) {
    if (rr >= 1.5) { bonus += 2; tags.push('R:R ' + rr.toFixed(2)); }
    else if (rr < 1.25) { bonus -= 4; tags.push('R:R ' + rr.toFixed(2) + ' thin'); }
  } else {
    bonus -= 2; tags.push('no stop/target');
  }
  const absChg = Math.abs(chg);
  if (absChg >= 18) { bonus -= 5; tags.push('24h move ' + chg.toFixed(1) + '% over-extended'); }
  else if (absChg >= 8 && aligned > 0) { bonus -= 2; tags.push('extended 24h move'); }
  if (aligned >= 1.5 && aligned <= 9) { bonus += 2; tags.push('aligned 24h trend'); }
  if (aligned <= -3) { bonus -= 2; tags.push('moving against signal'); }
  if (rangePct > 0) {
    if (rangePct < 2.5) { bonus -= 2; tags.push('quiet 7d range'); }
    else if (rangePct >= 5 && rangePct <= 45) { bonus += 1; tags.push('active 7d range'); }
    else if (rangePct > 45) { bonus -= 2; tags.push('wild 7d range'); }
  }
  return {
    bonus: Math.round(clamp(bonus, -8, 5) * 10) / 10,
    rewardRisk: round2(rr), rangePct: round2(rangePct), chg24h: round2(chg),
    tags: tags.slice(0, 3)
  };
}

/* 3) QUANT MOMENTUM-REVERSAL GUARD ---------------------------------
   Only exits EARLIER than the hard stop / target / 7% book / daily
   close. Never widens risk and never delays a mandatory exit. */
function reversalGuard(input) {
  const inp = input || {};
  const peakPct = num(inp.peakPct);
  const pct = num(inp.pct);
  const prev = inp.prevPct == null || !Number.isFinite(Number(inp.prevPct)) ? null : Number(inp.prevPct);
  const giveBack = Math.max(0, peakPct - pct);
  const base = { exit: false, code: '', label: '', reason: '', peakPct: round2(peakPct), pct: round2(pct), giveBack: round2(giveBack) };

  // A) Peak of +2.5% faded back to near cost: book/exit before it turns into a loss.
  if (peakPct >= 2.5 && pct <= 0.15 && giveBack >= 1.8) {
    return Object.assign(base, {
      exit: true, code: 'BE_FADE', label: 'MOMENTUM FADE GUARD',
      reason: 'was up +' + peakPct.toFixed(2) + '%, faded to ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% — exit before it becomes a loss'
    });
  }
  // B) A real winner (+1.2% or more) fully round-tripped into negative territory.
  if (peakPct >= 1.2 && pct <= -0.35 && giveBack >= 0.95) {
    return Object.assign(base, {
      exit: true, code: 'ROUND_TRIP', label: 'ROUND-TRIP GUARD',
      reason: 'was up +' + peakPct.toFixed(2) + '%, now ' + pct.toFixed(2) + '% — cut the failed move before the full stop'
    });
  }
  // C) Fast adverse drop while already losing: cut before the hard stop.
  if (pct <= -1.1 && prev != null && prev - pct >= 0.6) {
    return Object.assign(base, {
      exit: true, code: 'FAST_FADE', label: 'FAST-FADE GUARD',
      reason: 'dropped ' + (prev - pct).toFixed(2) + '% in one tick to ' + pct.toFixed(2) + '% — cut before the hard stop'
    });
  }
  return base;
}

/* 4) COMBINED STOCK + CRYPTO DAILY LOSS-CAP GUARD ------------------- */
function dayGuard(input) {
  const inp = input || {};
  const base = Math.max(0, num(inp.dayBase));
  const cap = Math.abs(num(inp.lossCapPct));
  const stock = num(inp.stockRealizedPnl);
  const crypto = num(inp.cryptoRealizedPnl);
  const combined = stock + crypto;
  const pct = base > 0 ? (combined / base) * 100 : 0;
  const lossCapHit = cap > 0 && base > 0 && pct <= -cap;
  const stockHalted = !!inp.stockHalted;
  const block = lossCapHit || stockHalted;
  let reason = '';
  if (lossCapHit) {
    reason = 'Combined daily loss cap hit (' + pct.toFixed(2) + '%, limit -' + cap + '%) — no new crypto entry today.';
  } else if (stockHalted) {
    reason = 'AI desk is halted for today (' + String(inp.stockHaltReason || 'daily rule') + ') — no new crypto entry.';
  }
  return {
    ok: !block,
    block,
    lossCapHit,
    stockHalted,
    dayBase: round2(base),
    stockRealizedPnl: round2(stock),
    cryptoRealizedPnl: round2(crypto),
    combinedPnl: round2(combined),
    pct: round2(pct),
    lossCapPct: round2(cap),
    reason
  };
}

module.exports = { assessCandidate, cryptoFit, reversalGuard, dayGuard };
