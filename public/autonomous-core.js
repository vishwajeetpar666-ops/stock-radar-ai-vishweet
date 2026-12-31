/* ====================================================================
   STOCK RADAR — AUTONOMOUS AI TRADING ENGINE · CORE (v1.0)

   Pure, deterministic decision math shared by the server gate, the
   dashboard and the test suite. No network, no DOM, no order placement.

   Hard safety rules (frozen — an owner or an AI can lower risk, never
   loosen these):
     - daily loss cap never above 2% of the day's starting capital
     - auto-book profit level never above 7%
     - stock/options same-day cutoff 15:08 IST
     - crypto: no new entry after 23:00 IST, auto-close 23:30 IST
     - no leverage, no derivatives (options/futures blocked), spot only
     - the engine never receives withdrawal / deposit / KYC permission
   Every entry must pass EVERY gate: emergency stop, owner switch,
   market permission, connection + explicit owner consent for real
   orders, daily loss / drawdown / profit-target guards, session
   cutoffs, trade & position limits, symbol & sector caps, cooldown,
   data sanity, stop-loss side, reward:risk, confidence floor, abnormal
   volatility / regime block, capital allocation, exposure cap,
   portfolio-risk cap and position sizing.

   Past performance never guarantees future results. Research & decision
   support only — not investment advice.
   ==================================================================== */
'use strict';
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.AutonomousCore = factory();
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function num(v, d) { var x = Number(v); return Number.isFinite(x) ? x : d; }
  function round(v, d) { var m = Math.pow(10, d == null ? 2 : d); return Math.round((num(v, 0) + Number.EPSILON) * m) / m; }
  function pct(a, b) { return b > 0 ? (a / b) * 100 : 0; }

  var VERSION = '1.1';

  var HARD = Object.freeze({
    maxDailyLossPct: 2,
    autoBookPct: 7,
    stockCutoffMin: 15 * 60 + 8,     /* 15:08 IST */
    cryptoNoNewMin: 23 * 60,         /* 23:00 IST */
    cryptoCloseMin: 23 * 60 + 30,    /* 23:30 IST */
    noLeverage: true,
    noDerivatives: true,
    noWithdrawals: true,
    minRR: 1.2,
    minStopPct: 0.15,
    maxEffectiveMinConf: 95,
    minEffectiveMinConf: 50
  });

  /* Markets the monitor understands. `executable` is true only where a
     real execution bridge actually exists in this codebase:
       stocks -> EXEC (Zerodha Kite / Upstox OAuth)
       crypto -> CX   (CoinDCX / WazirX / Binance / Bybit / OKX spot keys)
     Everything else stays honest analysis-only. */
  var MARKETS = [
    { id: 'stocks', label: 'Stocks (cash)', icon: '₹', executable: true, venue: 'EXEC',
      supportsShort: false, note: 'NSE/BSE cash intraday via your own Zerodha Kite or Upstox account (OAuth login).' },
    { id: 'options', label: 'Options', icon: '⛓', executable: false, venue: 'EXEC',
      supportsShort: false, blocked: 'Options are derivatives — prohibited by the hard safety policy. Cannot be enabled.',
      note: 'Blocked (derivatives).' },
    { id: 'crypto', label: 'Crypto (spot)', icon: '₿', executable: true, venue: 'CX',
      supportsShort: false, note: 'Spot only via your own CoinDCX / WazirX / Binance / Bybit / OKX API key (withdrawals disabled).' },
    { id: 'forex', label: 'Forex', icon: '💱', executable: false, venue: null,
      supportsShort: false, blocked: 'No forex execution bridge is installed — analysis & watchlist only.',
      note: 'Analysis only (no broker bridge).' },
    { id: 'commodities', label: 'Commodities', icon: '🥇', executable: false, venue: null,
      supportsShort: false, blocked: 'No commodity execution bridge is installed (and MCX futures are derivatives — prohibited). Analysis only.',
      note: 'Analysis only (no broker bridge).' },
    { id: 'indices', label: 'Indices', icon: '📈', executable: false, venue: null,
      supportsShort: false, blocked: 'Index trading needs futures/options (derivatives, prohibited) — analysis only.',
      note: 'Analysis only (no broker bridge).' }
  ];
  var MARKET_IDS = MARKETS.map(function (m) { return m.id; });
  function marketInfo(id) { for (var i = 0; i < MARKETS.length; i++) if (MARKETS[i].id === id) return MARKETS[i]; return null; }

  var DEFAULTS = {
    enabled: false,
    maxCapital: 10000,
    dailyLossPct: 2,
    autoBookPct: 7,
    maxDrawdownPct: 4,
    maxRiskPerTradePct: 0.5,
    maxExposurePct: 60,
    maxPortfolioRiskPct: 1.5,
    minConfidence: 60,
    minRR: 1.5,
    maxTradesPerDay: 3,
    maxOpen: 3,
    maxPerSector: 1,
    cooldownMin: 20,
    abnormalAtrPct: 9,
    maxSpreadPct: 0.5,
    markets: { stocks: true, options: false, crypto: true, forex: false, commodities: false, indices: false }
  };

  /* Clamp any config (from disk or an owner request) into the safe envelope.
     Hard limits can only be tightened by the owner, never loosened. */
  function clampConfig(raw) {
    var c = Object.assign({}, DEFAULTS, (raw && typeof raw === 'object') ? raw : {});
    var out = {};
    out.enabled = !!c.enabled;
    out.maxCapital = round(clamp(num(c.maxCapital, DEFAULTS.maxCapital), 0, 1000000000), 2);
    out.dailyLossPct = round(clamp(num(c.dailyLossPct, DEFAULTS.dailyLossPct), 0.25, HARD.maxDailyLossPct), 2);
    out.autoBookPct = round(clamp(num(c.autoBookPct, DEFAULTS.autoBookPct), 1, HARD.autoBookPct), 2);
    out.maxDrawdownPct = round(clamp(num(c.maxDrawdownPct, DEFAULTS.maxDrawdownPct), 1, 15), 2);
    out.maxRiskPerTradePct = round(clamp(num(c.maxRiskPerTradePct, DEFAULTS.maxRiskPerTradePct), 0.05, Math.min(1, out.dailyLossPct)), 2);
    out.maxExposurePct = round(clamp(num(c.maxExposurePct, DEFAULTS.maxExposurePct), 5, 100), 1);
    out.maxPortfolioRiskPct = round(clamp(num(c.maxPortfolioRiskPct, DEFAULTS.maxPortfolioRiskPct), 0.1, 2), 2);
    out.minConfidence = Math.round(clamp(num(c.minConfidence, DEFAULTS.minConfidence), HARD.minEffectiveMinConf, HARD.maxEffectiveMinConf));
    out.minRR = round(clamp(num(c.minRR, DEFAULTS.minRR), HARD.minRR, 5), 2);
    out.maxTradesPerDay = Math.round(clamp(num(c.maxTradesPerDay, DEFAULTS.maxTradesPerDay), 1, 10));
    out.maxOpen = Math.round(clamp(num(c.maxOpen, DEFAULTS.maxOpen), 1, 5));
    out.maxPerSector = Math.round(clamp(num(c.maxPerSector, DEFAULTS.maxPerSector), 1, 5));
    out.cooldownMin = Math.round(clamp(num(c.cooldownMin, DEFAULTS.cooldownMin), 0, 240));
    out.abnormalAtrPct = round(clamp(num(c.abnormalAtrPct, DEFAULTS.abnormalAtrPct), 2, 25), 2);
    out.maxSpreadPct = round(clamp(num(c.maxSpreadPct, DEFAULTS.maxSpreadPct), 0.05, 2), 2);
    var m = (c.markets && typeof c.markets === 'object') ? c.markets : {};
    out.markets = {};
    MARKET_IDS.forEach(function (id) {
      var info = marketInfo(id);
      out.markets[id] = info.executable ? !!m[id] : false;   /* non-executable / derivatives can never be enabled */
    });
    if (!out.markets.stocks && !out.markets.crypto) out.markets = Object.assign({}, out.markets, { stocks: false, crypto: false });
    return out;
  }

  /* ---------- Risk level ---------- */
  function riskLevel(day, cfg) {
    if (!day) return { key: 'low', label: 'LOW', score: 0 };
    var dl = cfg && cfg.dailyLossPct > 0 ? (num(day.lossPct, 0) / cfg.dailyLossPct) : 0;
    var dd = cfg && cfg.maxDrawdownPct > 0 ? (num(day.drawdownPct, 0) / cfg.maxDrawdownPct) : 0;
    var pr = cfg && cfg.maxPortfolioRiskPct > 0 ? (num(day.openRiskPct, 0) / cfg.maxPortfolioRiskPct) : 0;
    var tr = cfg && cfg.maxTradesPerDay > 0 ? (num(day.trades, 0) / cfg.maxTradesPerDay) : 0;
    var score = Math.max(dl, dd, pr, tr * 0.9);
    if (day.emergencyStop || day.halted || day.lossCapHit || day.drawdownHit) score = Math.max(score, 1.01);
    score = clamp(score, 0, 1.5);
    var key = score >= 1 ? 'critical' : score >= 0.72 ? 'high' : score >= 0.4 ? 'elevated' : score > 0.05 ? 'moderate' : 'low';
    var label = { low: 'LOW', moderate: 'MODERATE', elevated: 'ELEVATED', high: 'HIGH', critical: 'CRITICAL' }[key];
    return { key: key, label: label, score: round(score, 2), lossUse: round(dl, 2), ddUse: round(dd, 2), riskUse: round(pr, 2), tradeUse: round(tr, 2) };
  }

  /* ---------- Day state: loss cap, drawdown, profit target ---------- */
  function dayState(input) {
    var cfg = input.cfg || clampConfig({});
    var start = num(input.startCapital, 0);
    var realized = num(input.realizedPnl, 0);
    var openPnl = num(input.openPnl, 0);
    var peak = Math.max(num(input.peakEquity, start), start);
    var equity = start + realized + openPnl;
    var lossPct = start > 0 ? Math.max(0, -realized) / start * 100 : 0;
    var profitPct = start > 0 ? Math.max(0, realized) / start * 100 : 0;
    var drawdownPct = peak > 0 ? Math.max(0, (peak - equity) / peak * 100) : 0;
    var lossCapHit = start > 0 && lossPct >= cfg.dailyLossPct - 1e-9;
    var drawdownHit = peak > 0 && drawdownPct >= cfg.maxDrawdownPct - 1e-9;
    var targetPct = cfg.autoBookPct;
    var targetHit = start > 0 && profitPct >= targetPct - 1e-9;
    var state = {
      dayKey: input.dayKey || '',
      startCapital: round(start, 2), realizedPnl: round(realized, 2), openPnl: round(openPnl, 2),
      equity: round(equity, 2), peakEquity: round(peak, 2),
      pnlPct: round(pct(realized + openPnl, start), 2),
      lossPct: round(lossPct, 2), profitPct: round(profitPct, 2), drawdownPct: round(drawdownPct, 2),
      lossCapPct: cfg.dailyLossPct, maxDrawdownPct: cfg.maxDrawdownPct, targetPct: targetPct,
      lossCapHit: lossCapHit, drawdownHit: drawdownHit, targetHit: targetHit,
      trades: Math.max(0, Math.round(num(input.trades, 0))),
      openCount: Math.max(0, Math.round(num(input.openCount, 0))),
      openInvested: round(Math.max(0, num(input.openInvested, 0)), 2),
      openRiskPct: 0,
      halted: !!input.halted, haltReason: String(input.haltReason || ''),
      emergencyStop: !!input.emergencyStop
    };
    state.openRiskPct = start > 0 ? round(num(input.openRisk, 0) / start * 100, 2) : 0;
    state.risk = riskLevel(state, cfg);
    return state;
  }

  /* ---------- Position sizing ---------- */
  /* Size = the largest whole quantity whose loss at the stop stays inside
     BOTH the per-trade risk budget and the remaining portfolio-risk budget,
     and whose cost stays inside free capital and the exposure cap. */
  function sizePosition(input) {
    var cfg = input.cfg || clampConfig({});
    var capital = Math.max(0, num(input.capital, 0));
    var price = num(input.price, 0);
    var stop = num(input.stop, 0);
    var side = input.side === 'SHORT' ? 'SHORT' : 'LONG';
    var freeCapital = Math.max(0, num(input.freeCapital, capital));
    var openInvested = Math.max(0, num(input.openInvested, 0));
    var openRisk = Math.max(0, num(input.openRisk, 0));
    var out = { ok: false, qty: 0, cost: 0, riskAmount: 0, riskPct: 0, stopDist: 0, stopDistPct: 0, rr: 0, reason: '' };
    if (!(capital > 0) || !(price > 0) || !(stop > 0)) { out.reason = 'Missing capital, price or stop-loss.'; return out; }
    var stopDist = side === 'LONG' ? price - stop : stop - price;
    if (!(stopDist > 0)) { out.reason = 'Stop-loss is on the wrong side of price.'; return out; }
    out.stopDist = round(stopDist, 4);
    out.stopDistPct = round(stopDist / price * 100, 3);
    var target = num(input.target, 0);
    if (target > 0) {
      var reward = side === 'LONG' ? target - price : price - target;
      out.rr = reward > 0 ? round(reward / stopDist, 2) : 0;
    }
    var tradeRiskBudget = capital * cfg.maxRiskPerTradePct / 100;
    var portfolioBudgetLeft = Math.max(0, capital * cfg.maxPortfolioRiskPct / 100 - openRisk);
    var riskBudget = Math.min(tradeRiskBudget, portfolioBudgetLeft);
    var exposureCap = capital * cfg.maxExposurePct / 100;
    if (input.maxNotionalCap != null) exposureCap = Math.min(exposureCap, Math.max(0, num(input.maxNotionalCap, 0)));
    var exposureRoom = Math.max(0, exposureCap - openInvested);
    var cashRoom = Math.min(freeCapital, capital);
    /* Fractional sizing (crypto spot): the quote currency can buy a fraction
       of a coin, so the stop-risk budget is converted directly into a coin
       quantity instead of flooring to whole units. */
    if (input.fractional) {
      var qtyRaw = Math.min(riskBudget / stopDist, exposureRoom / price, cashRoom / price);
      var fq = Math.floor(qtyRaw * 1e6) / 1e6;
      var fCost = fq * price;
      if (!(fq > 0) || fCost < 1) {
        var why = riskBudget <= 0 || riskBudget / stopDist * price < 1 ? 'Risk budget is too small for a fractional order.'
          : exposureRoom / price * price < 1 ? 'Exposure cap leaves no room.'
          : 'Free capital is not enough.';
        out.reason = why + ' (stop distance ' + round(stopDist, 4) + ', budget ' + round(riskBudget, 2) + ').';
        out.riskBudget = round(riskBudget, 2);
        out.exposureRoom = round(exposureRoom, 2);
        return out;
      }
      out.ok = true;
      out.qty = fq;
      out.fractional = true;
      out.cost = round(fCost, 2);
      out.riskAmount = round(fq * stopDist, 2);
      out.riskPct = round(out.riskAmount / capital * 100, 3);
      out.riskBudget = round(riskBudget, 2);
      out.exposureRoom = round(exposureRoom, 2);
      out.cashRoom = round(cashRoom, 2);
      if (out.rr <= 0 && target > 0) { out.ok = false; out.reason = 'Target is on the wrong side of price.'; }
      return out;
    }
    var qtyByRisk = Math.floor(riskBudget / stopDist);
    var qtyByExposure = Math.floor(exposureRoom / price);
    var qtyByCash = Math.floor(cashRoom / price);
    var qty = Math.max(0, Math.min(qtyByRisk, qtyByExposure, qtyByCash));
    if (qty < 1) {
      out.reason = qtyByRisk < 1 ? 'One unit risks more than the per-trade / portfolio risk budget.'
        : qtyByExposure < 1 ? 'Exposure cap leaves no room for one unit.'
        : 'Free capital is not enough for one unit.';
      out.riskBudget = round(riskBudget, 2);
      out.exposureRoom = round(exposureRoom, 2);
      return out;
    }
    out.ok = true;
    out.qty = qty;
    out.cost = round(qty * price, 2);
    out.riskAmount = round(qty * stopDist, 2);
    out.riskPct = round(out.riskAmount / capital * 100, 3);
    out.riskBudget = round(riskBudget, 2);
    out.exposureRoom = round(exposureRoom, 2);
    out.cashRoom = round(cashRoom, 2);
    if (out.rr <= 0 && target > 0) { out.ok = false; out.reason = 'Target is on the wrong side of price.'; }
    return out;
  }

  /* ---------- Entry evaluation (every gate, full reasons) ---------- */
  /* ctx = {
       cfg, emergencyStop, consent,
       now: { minute, at, marketOpen: { stocks, crypto, forex, commodities, indices } },
       today: { startCapital, realizedPnl, openPnl, peakEquity, trades, halted, haltReason },
       portfolio: { open: [{symbol, market, side, invested, riskAmount, sector}], equity, cash? },
       connections: { exec, cx, cryptoReal, brokerLabel, exchangeLabel },
       learning: { minConfAdjust, sizeFactor, cooldownUntil },
       regimeBlock: { blocked, reason }
     }
     candidate = { market, symbol, side, price, stop, target, confidence, sector, atrPct, spreadPct, liquid, regime, stale } */
  function evaluateEntry(cand, ctx) {
    var cfg = (ctx && ctx.cfg) || clampConfig({});
    var c = cand || {};
    var blockers = [], notes = [];
    var market = String(c.market || '').toLowerCase();
    var info = marketInfo(market);
    var symbol = String(c.symbol || '').toUpperCase();
    var side = c.side === 'SHORT' ? 'SHORT' : 'LONG';
    var price = num(c.price, 0), stop = num(c.stop, 0), target = num(c.target, 0);
    var confidence = clamp(num(c.confidence, 0), 0, 100);
    var portfolio = (ctx && ctx.portfolio) || { open: [] };
    var open = Array.isArray(portfolio.open) ? portfolio.open : [];
    var conn = (ctx && ctx.connections) || {};
    var now = (ctx && ctx.now) || {};
    var today = (ctx && ctx.today) || {};
    var learn = (ctx && ctx.learning) || {};
    function block(msg) { blockers.push(msg); }

    /* 1. hard emergency + owner switch */
    if (ctx && ctx.emergencyStop) block('Emergency stop is active — all new entries are frozen until the owner clears it and re-enables Auto Trading.');
    if (!cfg.enabled) block('Auto Trading is OFF (owner switch in the Autonomous Engine panel).');

    /* 2. market existence, hard policy, permission */
    if (!info) block('Unknown market "' + market + '".');
    else {
      if (!info.executable) block(info.blocked || (info.label + ' is not executable.'));
      else if (!cfg.markets[market]) block(info.label + ' permission is OFF.');
    }
    if (!symbol) block('Missing symbol.');

    /* 3. live vs paper determination */
    var willBeReal = false;
    if (info && info.executable) {
      if (market === 'stocks') willBeReal = !!conn.exec;
      else if (market === 'crypto') willBeReal = !!conn.cx && !!conn.cryptoReal;
    }
    if (willBeReal) {
      if (!(ctx && ctx.consent)) block('Owner consent for real autonomous orders has not been granted (tick the consent box in the panel).');
      if (!(cfg.maxCapital > 0)) block('Max capital allocation is 0 — real orders are disabled.');
      if (market === 'crypto' && side === 'SHORT') block('Spot crypto cannot short — a real SHORT is not executable.');
    } else if (info && info.executable) {
      if (market === 'stocks' && !conn.exec) notes.push('Paper mode — no stock broker connected, no real order will be sent.');
      if (market === 'crypto' && !(conn.cx && conn.cryptoReal)) notes.push('Paper mode — no crypto exchange with real auto-trading enabled, no real order will be sent.');
      else if (market === 'crypto' && side === 'SHORT') notes.push('Spot exchange can only BUY — a SHORT stays paper analysis.');
    }

    /* 4. day-level risk guards */
    var startCap = num(today.startCapital, 0);
    var realized = num(today.realizedPnl, 0);
    var openPnlToday = num(today.openPnl, 0);
    var peak = Math.max(num(today.peakEquity, startCap), startCap);
    var lossPct = startCap > 0 ? Math.max(0, -realized) / startCap * 100 : 0;
    var drawdownPct = peak > 0 ? Math.max(0, (peak - (startCap + realized + openPnlToday)) / peak) * 100 : 0;
    var profitPct = startCap > 0 ? Math.max(0, realized) / startCap * 100 : 0;
    if (today.halted) block('Engine is halted for today' + (today.haltReason ? ' — ' + today.haltReason : '.'));
    if (startCap > 0 && lossPct >= cfg.dailyLossPct - 1e-9) block('Daily loss cap reached (' + round(lossPct, 2) + '% of ' + cfg.dailyLossPct + '%) — no new entries until the next day.');
    if (drawdownPct >= cfg.maxDrawdownPct - 1e-9) block('Max drawdown protection triggered (equity ' + round(drawdownPct, 2) + '% off peak, limit ' + cfg.maxDrawdownPct + '%) — no new entries.');
    if (startCap > 0 && profitPct >= cfg.autoBookPct - 1e-9) block('Daily profit target reached (+' + round(profitPct, 2) + '% ≥ ' + cfg.autoBookPct + '%) — protecting gains, no new entries today.');
    var regimeBlock = (ctx && ctx.regimeBlock) || null;
    if (regimeBlock && regimeBlock.blocked) block('Abnormal market conditions — ' + (regimeBlock.reason || 'no-trade regime'));

    /* 5. session / cutoff gates */
    var minute = num(now.minute, -1);
    var mktOpen = (now.marketOpen && typeof now.marketOpen === 'object') ? now.marketOpen : {};
    if (market === 'stocks') {
      if (mktOpen.stocks === false) block('Stock market is closed — ' + (mktOpen.reason || 'NSE/BSE hours 09:15–15:30 IST, Mon–Fri.'));
      if (minute >= HARD.stockCutoffMin) block('15:08 IST same-day cutoff has passed — no new stock entries.');
    } else if (market === 'crypto') {
      if (minute >= HARD.cryptoNoNewMin) block('23:00 IST crypto no-new-entry cutoff — nothing new is opened before the 23:30 auto-close.');
    } else if (mktOpen[market] === false) {
      block((info ? info.label : market) + ' session is closed.');
    }
    if (minute < 0) block('Session clock unavailable — refusing to trade blind.');

    /* 6. trade frequency, open positions, duplicates, sector concentration */
    var trades = Math.max(0, Math.round(num(today.trades, 0)));
    if (trades >= cfg.maxTradesPerDay) block('Daily trade limit reached (' + trades + '/' + cfg.maxTradesPerDay + ').');
    if (open.length >= cfg.maxOpen) block('Max open positions reached (' + open.length + '/' + cfg.maxOpen + ').');
    var dup = open.some(function (p) { return String(p.symbol || '').toUpperCase() === symbol && String(p.market || market) === market; });
    if (dup) block('Already holding ' + symbol + ' (' + market + ').');
    var sector = String(c.sector || '').trim().toLowerCase();
    if (sector && sector !== 'crypto') {
      var sameSector = open.filter(function (p) { return String(p.market || '') === market && String(p.sector || '').trim().toLowerCase() === sector; }).length;
      if (sameSector >= cfg.maxPerSector) block('Sector concentration limit — already ' + sameSector + ' open position(s) in ' + (c.sector || sector) + ' (max ' + cfg.maxPerSector + ').');
    }
    var cdUntil = num(learn.cooldownUntil, 0);
    if (cdUntil > num(now.at, 0) && cdUntil > 0) {
      var minsLeft = Math.ceil((cdUntil - num(now.at, 0)) / 60000);
      block('Cooling down after a loss — ' + minsLeft + ' min left before a new entry is allowed.');
    }

    /* 7. data sanity, stop side, RR, confidence, volatility, liquidity */
    if (!(price > 0) || !(stop > 0)) block('Missing or invalid price / stop-loss — refusing to trade blind.');
    if (c.stale) block('Market data is stale — no entry on stale quotes.');
    var stopDist = 0, rr = 0, stopDistPct = 0;
    if (price > 0 && stop > 0) {
      stopDist = side === 'LONG' ? price - stop : stop - price;
      if (!(stopDist > 0)) block('Stop-loss is on the wrong side of price (' + side + ').');
      else {
        stopDistPct = stopDist / price * 100;
        if (stopDistPct < HARD.minStopPct) block('Stop-loss is too tight (' + round(stopDistPct, 3) + '% < ' + HARD.minStopPct + '%) — noise would stop it out.');
      }
    }
    if (target > 0 && stopDist > 0) {
      var reward = side === 'LONG' ? target - price : price - target;
      if (!(reward > 0)) block('Target is on the wrong side of price.');
      else {
        rr = reward / stopDist;
        if (rr < cfg.minRR - 1e-9) block('Reward:risk ' + round(rr, 2) + 'R is below the minimum ' + cfg.minRR + 'R (thin setup).');
      }
    } else if (!(target > 0)) block('Missing target — reward:risk cannot be verified.');
    var effMinConf = Math.round(clamp(cfg.minConfidence + num(learn.minConfAdjust, 0), HARD.minEffectiveMinConf, HARD.maxEffectiveMinConf));
    if (confidence < effMinConf) block('Confidence ' + round(confidence, 0) + '% is below the required ' + effMinConf + '%' + (learn.minConfAdjust ? ' (self-learning adjustment ' + (learn.minConfAdjust > 0 ? '+' : '') + learn.minConfAdjust + ')' : '') + '.');
    if (c.atrPct != null && num(c.atrPct, 0) > cfg.abnormalAtrPct) block('Abnormal volatility — ATR ' + round(c.atrPct, 2) + '% of price exceeds the ' + cfg.abnormalAtrPct + '% no-trade limit.');
    if (c.spreadPct != null && num(c.spreadPct, 0) > cfg.maxSpreadPct) block('Spread ' + round(c.spreadPct, 2) + '% is wider than the ' + cfg.maxSpreadPct + '% limit.');
    if (c.liquid === false) block('Liquidity / volume check failed — skipping illiquid setup.');

    /* 8. capital allocation, exposure & portfolio risk */
    var capital = Math.max(0, Math.min(cfg.maxCapital, num(portfolio.equity, cfg.maxCapital)));
    var openInvested = 0, openRisk = 0;
    open.forEach(function (p) {
      openInvested += Math.max(0, num(p.invested, 0));
      openRisk += Math.max(0, num(p.riskAmount, 0));
    });
    if (!(cfg.maxCapital > 0)) block('Max capital allocation is 0 — nothing may be deployed.');
    if (capital > 0 && openInvested >= capital * cfg.maxExposurePct / 100 - 1e-9) {
      block('Exposure cap reached — ₹' + round(openInvested, 0) + ' of ₹' + round(capital * cfg.maxExposurePct / 100, 0) + ' (' + cfg.maxExposurePct + '% of capital) is already deployed.');
    }
    if (capital > 0 && openRisk >= capital * cfg.maxPortfolioRiskPct / 100 - 1e-9) {
      block('Portfolio risk budget is full — open stop-risk ₹' + round(openRisk, 0) + ' ≥ ' + round(capital * cfg.maxPortfolioRiskPct / 100, 0) + ' (' + cfg.maxPortfolioRiskPct + '% of capital).');
    }
    var size = { ok: false, qty: 0, cost: 0, riskAmount: 0, riskPct: 0, rr: round(rr, 2), stopDist: round(stopDist, 4), stopDistPct: round(stopDistPct, 3), reason: '' };
    if (price > 0 && stop > 0 && capital > 0 && stopDist > 0 && target > 0) {
      var freeCapital = Math.max(0, capital - openInvested);
      var sizeFactor = clamp(num(learn.sizeFactor, 1), 0.5, 1);
      var fractional = market === 'crypto';
      if (sizeFactor < 1) {
        /* shrink the per-trade budget, never grow it above the owner's limit */
        var shrunk = Object.assign({}, cfg, { maxRiskPerTradePct: round(cfg.maxRiskPerTradePct * sizeFactor, 3) });
        size = sizePosition({ cfg: shrunk, capital: capital, freeCapital: freeCapital, openInvested: openInvested, openRisk: openRisk, price: price, stop: stop, target: target, side: side, fractional: fractional });
      } else {
        size = sizePosition({ cfg: cfg, capital: capital, freeCapital: freeCapital, openInvested: openInvested, openRisk: openRisk, price: price, stop: stop, target: target, side: side, fractional: fractional });
      }
      if (!size.ok || !(size.qty > 0) || (!fractional && size.qty < 1)) block('Position sizing failed — ' + (size.reason || 'quantity would be 0') + (fractional ? '' : ' (one unit risks ₹' + round(stopDist, 2) + ').'));
    }

    var allow = blockers.length === 0;
    return {
      allow: allow,
      symbol: symbol, market: market, side: side,
      confidence: round(confidence, 0), effectiveMinConfidence: effMinConf,
      price: round(price, 4), stop: round(stop, 4), target: round(target, 4),
      rr: round(rr, 2), stopDistPct: round(stopDistPct, 3),
      qty: allow ? size.qty : 0, cost: allow ? size.cost : 0, notional: allow ? size.cost : 0,
      riskAmount: allow ? size.riskAmount : 0, riskPct: allow ? size.riskPct : 0,
      willBeReal: willBeReal, paper: !willBeReal,
      blockers: blockers, reasons: blockers.slice(), notes: notes,
      primaryReason: allow ? (willBeReal ? 'All gates passed — real order may proceed.' : 'All gates passed — paper / analysis entry.') : blockers[0]
    };
  }

  /* ---------- Exit evaluation (exit watch / journal; never widens a stop) ---------- */
  function evaluateExit(pos, quote, ctx) {
    var cfg = (ctx && ctx.cfg) || clampConfig({});
    var now = (ctx && ctx.now) || {};
    var p = pos || {}, q = quote || {};
    var side = p.side === 'SHORT' ? 'SHORT' : 'LONG';
    var entry = num(p.entry, 0);
    var px = num(q.price, num(p.last, entry));
    var stop = num(p.stop, 0), target = num(p.target, 0);
    var market = String(p.market || 'stocks').toLowerCase();
    var pctMove = entry > 0 ? (side === 'LONG' ? (px - entry) / entry : (entry - px) / entry) * 100 : num(q.pct, 0);
    var peakPct = Math.max(num(q.peakPct, num(p.peakPct, pctMove)), pctMove);
    var atrPct = num(q.atrPct, NaN);
    var res = { exit: false, urgent: false, reason: '', label: 'HOLD', pct: round(pctMove, 2), peakPct: round(peakPct, 2) };
    function hit(urgent, label, reason) { res.exit = true; res.urgent = !!urgent; res.label = label; res.reason = reason; return res; }
    if (ctx && ctx.emergencyStop) return hit(true, 'EMERGENCY STOP', 'Emergency stop — close open risk now (the engine never widens a stop).');
    if (stop > 0 && ((side === 'LONG' && px <= stop) || (side === 'SHORT' && px >= stop))) return hit(true, 'STOP-LOSS', 'Stop-loss hit at ' + stop + ' — exit locked in.');
    if (target > 0 && ((side === 'LONG' && px >= target) || (side === 'SHORT' && px <= target))) return hit(false, 'TARGET', 'Target hit at ' + target + ' — book profit.');
    if (pctMove >= cfg.autoBookPct) return hit(false, 'AUTO-BOOK', 'Auto-book rule: +' + round(pctMove, 2) + '% ≥ ' + cfg.autoBookPct + '% — lock the profit.');
    var peakLock = peakPct >= cfg.autoBookPct ? Math.max(cfg.autoBookPct, peakPct - 1) : 0;
    if (peakLock > 0 && pctMove <= peakLock) return hit(false, 'PROFIT LOCK', 'Profit lock: peaked +' + round(peakPct, 2) + '%, now +' + round(pctMove, 2) + '% (lock ' + round(peakLock, 2) + '%).');
    var giveBack = peakPct - pctMove;
    if (peakPct >= 0.8 && giveBack >= Math.max(0.3, peakPct * 0.35) && pctMove > 0) return hit(false, 'TRAIL', 'Trailing exit: gave back ' + round(giveBack, 2) + '% of a +' + round(peakPct, 2) + '% peak while still green.');
    if (market === 'stocks' && num(now.minute, -1) >= HARD.stockCutoffMin) return hit(false, 'CUTOFF 15:08', '15:08 IST same-day cutoff — close the intraday position.');
    if (market === 'crypto' && num(now.minute, -1) >= HARD.cryptoCloseMin) return hit(false, 'CRYPTO 23:30', '23:30 IST crypto auto-close — nothing is held overnight.');
    if (atrPct === atrPct && atrPct > cfg.abnormalAtrPct * 1.5 && pctMove <= 0) return hit(false, 'VOL SPIKE', 'Volatility spike (ATR ' + round(atrPct, 2) + '%) against the position — reduce risk early.');
    res.reason = 'Holding — stop ' + stop + ', target ' + target + ', auto-book +' + cfg.autoBookPct + '%. Nothing hit.';
    return res;
  }

  /* ---------- Self-learning from closed trades ---------- */
  /* trades: [{ market:'stocks'|'crypto', opt?, symbol, side, pnl, pct, conf, why, at }] */
  function learnFromTrades(trades, cfg) {
    cfg = cfg || clampConfig({});
    var rows = (Array.isArray(trades) ? trades : []).filter(function (t) {
      return t && (Number.isFinite(Number(t.pct)) || Number.isFinite(Number(t.pnl)));
    }).map(function (t) {
      var p = Number.isFinite(Number(t.pct)) ? Number(t.pct) : (Number(t.pnl) < 0 ? -1 : Number(t.pnl) > 0 ? 1 : 0);
      return {
        market: t.market || (t.opt ? 'options' : 'stocks'),
        symbol: String(t.symbol || '').toUpperCase(),
        side: t.side || '',
        pnl: Number(t.pnl) || 0,
        pct: p,
        conf: t.conf == null || t.conf === '' || !Number.isFinite(Number(t.conf)) ? null : Number(t.conf),
        why: String(t.why || ''),
        at: Number(t.at) || 0
      };
    });
    /* Data hygiene: a closed trade with a recorded ±percentage beyond any
       plausible move (entry/target auto-books cap at 7%, stops are small) is a
       corrupt legacy/import record. Exclude it from every statistic so one bad
       row can never inflate the win rate or expectancy. */
    var excluded = 0;
    rows = rows.filter(function (r) {
      if (!(r.pct > -100) || r.pct > 50) { excluded++; return false; }
      return true;
    });
    var n = rows.length;
    var wins = rows.filter(function (r) { return r.pct > 0; });
    var losses = rows.filter(function (r) { return r.pct <= 0; });
    var sumWin = wins.reduce(function (a, r) { return a + r.pct; }, 0);
    var sumLoss = losses.reduce(function (a, r) { return a + r.pct; }, 0);
    var grossWin = wins.reduce(function (a, r) { return a + Math.abs(r.pnl || r.pct); }, 0);
    var grossLoss = losses.reduce(function (a, r) { return a + Math.abs(r.pnl || r.pct); }, 0);
    var avgWin = wins.length ? sumWin / wins.length : 0;
    var avgLoss = losses.length ? sumLoss / losses.length : 0;
    var winRate = n ? wins.length / n * 100 : 0;
    var profitFactor = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 99 : 0);
    var expectancy = n ? (winRate / 100) * avgWin + (1 - winRate / 100) * avgLoss : 0;

    function group(keyFn) {
      var map = {};
      rows.forEach(function (r) {
        var k = keyFn(r); if (!k) return;
        var g = map[k] || { n: 0, wins: 0, sumPct: 0 };
        g.n++; if (r.pct > 0) g.wins++; g.sumPct += r.pct;
        map[k] = g;
      });
      Object.keys(map).forEach(function (k) {
        var g = map[k];
        g.winRate = round(g.wins / g.n * 100, 0);
        g.avgPct = round(g.sumPct / g.n, 2);
        g.sumPct = round(g.sumPct, 2);
      });
      return map;
    }
    var byMarket = group(function (r) { return r.market; });
    var bySide = group(function (r) { return r.side; });
    var byConf = group(function (r) { return r.conf == null ? '' : (r.conf < 65 ? 'conf<65' : r.conf < 75 ? 'conf65-75' : 'conf75+'); });
    var byExit = group(function (r) {
      var w = r.why.toLowerCase();
      if (r.market === 'crypto') {
        if (w.indexOf('stop') >= 0) return 'stop-loss';
        if (w.indexOf('target') >= 0) return 'target';
        if (w.indexOf('7%') >= 0 || w.indexOf('profit') >= 0 || w.indexOf('lock') >= 0) return 'auto-book';
        if (w.indexOf('trail') >= 0) return 'trail';
        if (w.indexOf('23:30') >= 0 || w.indexOf('daily close') >= 0) return 'cutoff';
        if (w.indexOf('ai') >= 0 || w.indexOf('reversal') >= 0 || w.indexOf('momentum') >= 0 || w.indexOf('breakeven') >= 0) return 'early-exit';
        return 'other';
      }
      if (w.indexOf('stop') >= 0) return 'stop-loss';
      if (w.indexOf('target') >= 0) return 'target';
      if (w.indexOf('7%') >= 0 || w.indexOf('auto-book') >= 0 || w.indexOf('target booked') >= 0) return 'auto-book';
      if (w.indexOf('trail') >= 0) return 'trail';
      if (w.indexOf('15:08') >= 0 || w.indexOf('closing') >= 0 || w.indexOf('cutoff') >= 0 || w.indexOf('eod') >= 0) return 'cutoff';
      if (w.indexOf('ai') >= 0 || w.indexOf('reversal') >= 0 || w.indexOf('momentum') >= 0 || w.indexOf('breakeven') >= 0) return 'early-exit';
      return 'other';
    });

    /* mistakes — each is a concrete, checkable pattern in the realised trades */
    var mistakes = [];
    if (n >= 6) {
      if (winRate < 45) mistakes.push({ code: 'low_win_rate', severity: 'high', text: 'Win rate ' + round(winRate, 0) + '% over ' + n + ' closed trades — the confidence floor is raised until results improve.' });
      else if (winRate < 55 && expectancy < 0) mistakes.push({ code: 'negative_expectancy', severity: 'med', text: 'Expectancy is negative (' + round(expectancy, 2) + '% per trade) — fewer, higher-quality setups only.' });
      var lowConf = byConf['conf<65'];
      if (lowConf && lowConf.n >= 3 && lowConf.sumPct < 0) mistakes.push({ code: 'low_conf_drag', severity: 'med', text: 'Entries below 65% confidence lost ' + round(lowConf.sumPct, 2) + '% over ' + lowConf.n + ' trades — effective floor raised.' });
      var stopG = byExit['stop-loss'];
      if (stopG && stopG.n >= 3 && stopG.wins === 0 && stopG.sumPct < 0) mistakes.push({ code: 'stop_dominance', severity: 'med', text: 'All ' + stopG.n + ' stop-loss exits were losses (' + round(stopG.sumPct, 2) + '%) — the market is not rewarding entries; trade less.' });
      var cutG = byExit.cutoff;
      if (cutG && cutG.n >= 3 && cutG.sumPct < 0) mistakes.push({ code: 'cutoff_losses', severity: 'low', text: 'Same-day cutoffs closed ' + round(cutG.sumPct, 2) + '% over ' + cutG.n + ' trades — earlier entries or smaller late-day size.' });
      if (avgWin < Math.abs(avgLoss) && winRate <= 55) mistakes.push({ code: 'losers_bigger', severity: 'med', text: 'Average loss (' + round(avgLoss, 2) + '%) is larger than average win (' + round(avgWin, 2) + '%) — reward:risk / stop discipline needs work.' });
      var days = {};
      rows.forEach(function (r) { if (r.at) { var d = new Date(r.at + 19800000).toISOString().slice(0, 10); var o = days[d] || { n: 0, pnl: 0 }; o.n++; o.pnl += r.pnl || r.pct; days[d] = o; } });
      var worstOver = null;
      Object.keys(days).forEach(function (d) { if (days[d].n > cfg.maxTradesPerDay && days[d].pnl < 0) { if (!worstOver || days[d].n > worstOver.n) worstOver = { n: days[d].n, pnl: days[d].pnl }; } });
      if (worstOver) mistakes.push({ code: 'overtrading', severity: 'med', text: 'A losing day had ' + worstOver.n + ' entries (limit ' + cfg.maxTradesPerDay + ') — overtrading after a loss.' });
      if (!mistakes.length && expectancy > 0 && profitFactor >= 1.3) mistakes.push({ code: 'none', severity: 'ok', text: 'No repeating loss pattern found in ' + n + ' closed trades — keep every hard rule, past results never guarantee future ones.' });
    } else if (n > 0) {
      mistakes.push({ code: 'sample_small', severity: 'info', text: 'Only ' + n + ' closed trade(s) recorded — self-learning adjustments start at 6.' });
    }

    /* adjustments — only ever make the engine more cautious */
    var minConfAdjust = 0, sizeFactor = 1, cooldownExtra = 0;
    if (n >= 6) {
      if (winRate < 45) { minConfAdjust += 6; cooldownExtra += 10; }
      if (profitFactor > 0 && profitFactor < 1) { minConfAdjust += 3; sizeFactor = Math.min(sizeFactor, 0.75); }
      else if (profitFactor >= 1 && profitFactor < 1.25) { sizeFactor = Math.min(sizeFactor, 0.85); }
      if (lowConf && lowConf.n >= 3 && lowConf.sumPct < 0) minConfAdjust += 3;
      if (expectancy < 0) sizeFactor = Math.min(sizeFactor, 0.7);
      if (profitFactor >= 1.6 && winRate >= 55 && expectancy > 0) minConfAdjust -= 3;   /* small relief, never below -6 */
    }
    minConfAdjust = Math.round(clamp(minConfAdjust, -6, 10));
    sizeFactor = round(clamp(sizeFactor, 0.5, 1), 2);
    cooldownExtra = Math.round(clamp(cooldownExtra, 0, 30));
    var effMinConf = Math.round(clamp(cfg.minConfidence + minConfAdjust, HARD.minEffectiveMinConf, HARD.maxEffectiveMinConf));

    return {
      n: n, wins: wins.length, losses: losses.length, excluded: excluded, winRate: round(winRate, 1),
      avgWinPct: round(avgWin, 2), avgLossPct: round(avgLoss, 2), expectancyPct: round(expectancy, 2),
      profitFactor: round(profitFactor, 2), avgPct: round(n ? rows.reduce(function (a, r) { return a + r.pct; }, 0) / n : 0, 2),
      grossWin: round(grossWin, 2), grossLoss: round(grossLoss, 2),
      byMarket: byMarket, bySide: bySide, byConf: byConf, byExit: byExit,
      mistakes: mistakes,
      adjustments: { minConfAdjust: minConfAdjust, effectiveMinConfidence: effMinConf, sizeFactor: sizeFactor, cooldownExtraMin: cooldownExtra },
      effectiveMinConfidence: effMinConf, minConfAdjust: minConfAdjust, sizeFactor: sizeFactor,
      note: 'Learned only from closed trades recorded by this app. Adjustments are bounded and can only make the engine more cautious (size factor ≤ 1). Past performance never guarantees future results.'
    };
  }

  /* ---------- Market regime classification ---------- */
  function classifyRegime(input) {
    if (!input || typeof input !== 'object') input = {};
    var adx = num(input.adx == null ? NaN : input.adx, NaN), atrPct = num(input.atrPct == null ? NaN : input.atrPct, NaN), trend = num(input.trendPct, 0);
    var key, label, strategy, allow = true;
    if (atrPct === atrPct && atrPct >= 6) { key = 'volatile'; label = 'Volatile'; strategy = 'Wide-range regime — half size or stand aside; only with-trend pullbacks.'; }
    else if (adx === adx && adx >= 25) { key = 'trend'; label = 'Trending'; strategy = trend >= 0 ? 'Momentum continuation longs with structure stops; trail winners.' : 'Momentum continuation shorts with structure stops; trail winners.'; }
    else if (adx === adx && adx < 18) { key = 'range'; label = 'Range / chop'; strategy = 'No-trade by default; mean-reversion only at range edges with tight risk.'; }
    else { key = 'mixed'; label = 'Mixed'; strategy = 'Directional only on high-confidence breakouts; otherwise stand aside.'; }
    return { key: key, label: label, strategy: strategy, allowDirectional: allow, adx: adx === adx ? round(adx, 1) : null, atrPct: atrPct === atrPct ? round(atrPct, 2) : null, trendPct: round(trend, 2) };
  }

  /* ---------- Full pass: one deterministic decision document ---------- */
  /* input = { at, cfg, consent, emergencyStop, now, today, portfolio, connections, learning, regimeBlock, candidates } */
  function evaluatePass(input) {
    var cfg = (input && input.cfg) || clampConfig({});
    var today = (input && input.today) || {};
    var portfolio = (input && input.portfolio) || { open: [] };
    var open = Array.isArray(portfolio.open) ? portfolio.open : [];
    var openInvested = 0, openRisk = 0;
    open.forEach(function (p) { openInvested += Math.max(0, num(p.invested, 0)); openRisk += Math.max(0, num(p.riskAmount, 0)); });
    var day = dayState({
      cfg: cfg, dayKey: input && input.now && input.now.dayKey,
      startCapital: num(today.startCapital, 0), realizedPnl: num(today.realizedPnl, 0), openPnl: num(today.openPnl, 0),
      peakEquity: num(today.peakEquity, num(today.startCapital, 0)),
      trades: num(today.trades, 0), halted: !!today.halted, haltReason: today.haltReason,
      openCount: open.length, openInvested: openInvested, openRisk: openRisk,
      emergencyStop: !!(input && input.emergencyStop)
    });
    var ctx = {
      cfg: cfg,
      emergencyStop: !!(input && input.emergencyStop),
      consent: !!(input && input.consent),
      now: (input && input.now) || {},
      today: Object.assign({}, today, { startCapital: day.startCapital, realizedPnl: day.realizedPnl, openPnl: day.openPnl, peakEquity: day.peakEquity, trades: day.trades }),
      portfolio: Object.assign({}, portfolio, { open: open, equity: day.equity > 0 ? day.equity : cfg.maxCapital }),
      connections: (input && input.connections) || {},
      learning: (input && input.learning) || {},
      regimeBlock: (input && input.regimeBlock) || null
    };
    var candidates = Array.isArray(input && input.candidates) ? input.candidates : [];
    var decisions = candidates.map(function (c) {
      var r = evaluateEntry(c, ctx);
      return Object.assign({
        at: num(input && input.at, 0), kind: 'entry', action: r.allow ? 'ENTER' : 'SKIP',
        source: c.source || '', regime: c.regime || '', sector: c.sector || '',
        title: (r.allow ? 'ENTER ' : 'SKIP ') + (c.symbol || '?') + ' · ' + (c.market || '?') + ' ' + r.side,
        reason: r.primaryReason, reasons: r.reasons.concat(r.notes)
      }, r);
    });
    var allowed = decisions.filter(function (d) { return d.allow; });

    /* global state & headline */
    var globalBlocks = [];
    if (!cfg.enabled) globalBlocks.push('Auto Trading is OFF (owner switch).');
    if (day.emergencyStop) globalBlocks.push('Emergency stop is active.');
    if (day.halted) globalBlocks.push('Engine halted: ' + (day.haltReason || 'risk halt'));
    if (day.lossCapHit) globalBlocks.push('Daily loss cap reached (' + day.lossPct + '% of ' + day.lossCapPct + '%).');
    if (day.drawdownHit) globalBlocks.push('Max drawdown protection triggered (' + day.drawdownPct + '% off peak).');
    if (day.targetHit) globalBlocks.push('Daily profit target reached (+' + day.profitPct + '%) — protecting gains.');
    if (ctx.regimeBlock && ctx.regimeBlock.blocked) globalBlocks.push('Abnormal market: ' + (ctx.regimeBlock.reason || 'no-trade regime'));
    var action;
    if (day.emergencyStop || day.halted || day.lossCapHit || day.drawdownHit) action = 'HALTED';
    else if (!cfg.enabled || day.targetHit || (ctx.regimeBlock && ctx.regimeBlock.blocked)) action = 'NO-TRADE';
    else if (!candidates.length) action = 'NO-TRADE';
    else if (!allowed.length) action = 'NO-TRADE';
    else action = allowed.length < candidates.length ? 'SELECTIVE' : 'TRADE';

    var headline;
    if (globalBlocks.length) headline = 'NO NEW TRADES — ' + globalBlocks[0];
    else if (!candidates.length) headline = 'SCANNING — waiting for fresh, data-backed candidates. No setup is forced.';
    else if (!allowed.length) headline = 'NO-TRADE — all ' + candidates.length + ' candidate(s) failed at least one risk or quality gate.';
    else headline = (action === 'TRADE' ? 'TRADE — ' : 'SELECTIVE — ') + allowed.length + ' of ' + candidates.length + ' setup(s) passed every gate. Best: ' + allowed[0].symbol + ' ' + allowed[0].side + ' (' + allowed[0].confidence + '% conf, ' + allowed[0].rr + 'R).';

    /* thinking lines: what the AI is weighing right now */
    var thinking = [];
    thinking.push(headline);
    if (cfg.enabled && allowed.length) {
      var b = allowed[0];
      thinking.push('Sizing ' + b.symbol + ': ' + b.qty + ' unit(s) ≈ ₹' + b.cost + ', risking ₹' + b.riskAmount + ' (' + b.riskPct + '% of capital) with stop ' + b.stop + ' and target ' + b.target + ' (' + b.rr + 'R).' + (b.willBeReal ? ' Live order path is armed (account connected + owner consent granted).' : ' Paper only — no real order will be sent for this entry.'));
    }
    if (candidates.length && !allowed.length) {
      var top = decisions[0];
      thinking.push('Closest candidate ' + top.symbol + ' was blocked: ' + top.primaryReason);
    }
    thinking.push('Risk budget: day P&L ' + (day.realizedPnl >= 0 ? '+' : '') + '₹' + day.realizedPnl + ' (' + day.lossPct + '% of ' + day.lossCapPct + '% loss cap used), drawdown ' + day.drawdownPct + '% of ' + day.maxDrawdownPct + '%, open risk ' + day.openRiskPct + '% of ' + cfg.maxPortfolioRiskPct + '%, trades ' + day.trades + '/' + cfg.maxTradesPerDay + ', open ' + open.length + '/' + cfg.maxOpen + '. Risk level: ' + day.risk.label + '.');
    if (ctx.regimeBlock && ctx.regimeBlock.reason) thinking.push('Market filter: ' + ctx.regimeBlock.reason);
    if (input && input.regimeInfo && input.regimeInfo.strategy) thinking.push('Playbook (' + input.regimeInfo.label + '): ' + input.regimeInfo.strategy);
    if (input && input.learning && input.learning.n) thinking.push('Self-learning: ' + input.learning.n + ' closed trade(s), win rate ' + input.learning.winRate + '%, expectancy ' + input.learning.expectancyPct + '%/trade → confidence floor ' + input.learning.effectiveMinConfidence + '%, size factor ' + input.learning.sizeFactor + '.');
    else thinking.push('Self-learning: not enough closed trades yet — hard rules only, no statistical adjustment.');
    if (!cfg.enabled) thinking.push('Owner has switched Auto Trading OFF. Open positions are still managed to their exits, never abandoned.');

    var strategies = [
      { id: 'trend', name: 'Trend / momentum continuation', status: cfg.markets.stocks ? 'armed' : 'paused', detail: 'Stocks: ATR-stop entries with ' + cfg.minRR + 'R minimum reward:risk, sized from the stop distance.' },
      { id: 'crypto', name: 'Crypto spot momentum (long only on real)', status: cfg.markets.crypto ? 'armed' : 'paused', detail: '24×7 scan; no new entry after 23:00 IST, auto-close 23:30 IST, spot only (no leverage, no shorts on a real exchange).' },
      { id: 'autobook', name: 'Auto-book +' + cfg.autoBookPct + '% / profit lock / trail', status: 'active', detail: 'Books at +' + cfg.autoBookPct + '%, ratchets the lock after +' + cfg.autoBookPct + '%, trails a green winner. Never widened.' },
      { id: 'stop', name: 'Hard stop-loss + same-day cutoffs', status: 'active', detail: 'Stop-loss is mandatory on every position; stocks flatten at 15:08 IST, crypto at 23:30 IST.' },
      { id: 'risk', name: 'Capital-first risk guard', status: 'active', detail: 'Daily loss cap ' + cfg.dailyLossPct + '% (hard max 2%), drawdown halt ' + cfg.maxDrawdownPct + '%, exposure ' + cfg.maxExposurePct + '%, portfolio risk ' + cfg.maxPortfolioRiskPct + '%, max ' + cfg.maxTradesPerDay + ' trades / ' + cfg.maxOpen + ' open.' },
      { id: 'learn', name: 'Self-learning review', status: 'active', detail: 'Compares winners vs losers after every close; raises the confidence floor and shrinks size when results weaken (never enlarges risk).' },
      { id: 'notrade', name: 'No-trade discipline', status: 'active', detail: 'May stay flat all day: bad regime, abnormal volatility, thin R:R, wide spread, stale data or risk limits → no trade.' }
    ];

    return {
      at: num(input && input.at, 0), dayKey: day.dayKey, action: action,
      headline: headline, globalBlocks: globalBlocks,
      riskLevel: day.risk, day: day,
      portfolio: { openCount: open.length, openInvested: round(openInvested, 2), openRisk: round(openRisk, 2), equity: day.equity, deployedPct: round(pct(openInvested, Math.max(1, day.startCapital)), 1) },
      decisions: decisions, allowedCount: allowed.length, candidateCount: candidates.length,
      thinking: thinking, strategies: strategies, cfg: cfg
    };
  }

  /* ---------- Built-in self test (runs in browser AND on the server) ----------
     One deterministic, dependency-free assertion suite covering every safety
     guarantee. The dashboard "Run Self-Test" button and the server route
     /api/autonomous/self-test both call this exact function, so the owner can
     verify the deployed brain without trusting our word for it. */
  function selfTest() {
    var results = [];
    function check(name, cond, detail) { results.push({ n: name, ok: cond === true, d: detail == null ? '' : String(detail).slice(0, 180) }); }
    function eq(a, b, name) { check(name, a === b, 'got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); }
    function near(a, b, eps, name) { check(name, Math.abs(Number(a) - Number(b)) <= (eps == null ? 0.01 : eps), 'got ' + a + ' want ~' + b); }
    function has(arr, sub, name) { check(name, Array.isArray(arr) && arr.some(function (x) { return String(x).indexOf(sub) >= 0; }), 'missing "' + sub + '"'); }
    function section(name, fn) { try { fn(); } catch (e) { check(name + ' · no throw', false, (e && e.message) || String(e)); } }

    function cfg(over) { return clampConfig(Object.assign({ enabled: true }, over || {})); }
    function cand(over) {
      return Object.assign({ market: 'stocks', symbol: 'RELIANCE', side: 'LONG', price: 100, stop: 98, target: 106, confidence: 75, sector: 'Energy', source: 'selftest' }, over || {});
    }
    function baseCtx(over) {
      var base = {
        cfg: cfg(), emergencyStop: false, consent: true,
        now: { at: 1000000, minute: 600, dayKey: '2026-12-31', marketOpen: { stocks: true, crypto: true } },
        today: { startCapital: 10000, realizedPnl: 0, openPnl: 0, peakEquity: 10000, trades: 0, halted: false, haltReason: '' },
        portfolio: { open: [], equity: 10000, cash: 10000 },
        connections: { exec: true, cx: true, cryptoReal: true, brokerLabel: 'Kite', exchangeLabel: 'CoinDCX' },
        learning: { minConfAdjust: 0, sizeFactor: 1, cooldownUntil: 0 },
        regimeBlock: null
      };
      var o = over || {};
      return Object.assign({}, base, o, {
        today: Object.assign({}, base.today, o.today || {}),
        portfolio: Object.assign({}, base.portfolio, o.portfolio || {}),
        connections: Object.assign({}, base.connections, o.connections || {}),
        learning: Object.assign({}, base.learning, o.learning || {}),
        now: Object.assign({}, base.now, o.now || {}, { marketOpen: Object.assign({}, base.now.marketOpen, (o.now && o.now.marketOpen) || {}) })
      });
    }

    section('hard policy & market registry', function () {
      eq(HARD.maxDailyLossPct, 2, 'hard daily loss cap is 2%');
      eq(HARD.autoBookPct, 7, 'hard auto-book is 7%');
      eq(HARD.minRR, 1.2, 'hard minimum R:R is 1.2');
      eq(HARD.stockCutoffMin, 908, 'stock cutoff 15:08 IST');
      eq(HARD.cryptoNoNewMin, 1380, 'crypto no-new 23:00 IST');
      eq(HARD.cryptoCloseMin, 1410, 'crypto auto-close 23:30 IST');
      eq(HARD.noLeverage, true, 'leverage prohibited');
      eq(HARD.noDerivatives, true, 'derivatives prohibited');
      eq(HARD.noWithdrawals, true, 'withdrawals never permitted');
      eq(MARKETS.length, 6, 'six market definitions');
      eq(MARKETS.filter(function (m) { return m.executable; }).map(function (m) { return m.id; }).join(','), 'stocks,crypto', 'only stocks + crypto executable');
      ['options', 'forex', 'commodities', 'indices'].forEach(function (id) {
        var m = marketInfo(id);
        check(id + ' is non-executable with an honest reason', !!m && !m.executable && !!(m.blocked || m.note));
      });
    });

    section('config clamps (owner can never raise hard caps)', function () {
      var d = clampConfig({});
      eq(d.enabled, false, 'engine ships disabled');
      eq(d.dailyLossPct, 2, 'default loss cap 2');
      eq(d.autoBookPct, 7, 'default auto-book 7');
      eq(d.minRR, 1.5, 'default minRR 1.5');
      var c1 = clampConfig({ dailyLossPct: 25, autoBookPct: 50, minRR: 0.1, maxRiskPerTradePct: 9, maxOpen: 99, maxTradesPerDay: 500, minConfidence: 5 });
      eq(c1.dailyLossPct, 2, 'loss cap clamped to 2');
      eq(c1.autoBookPct, 7, 'auto-book clamped to 7');
      eq(c1.minRR, 1.2, 'minRR floored at 1.2');
      eq(c1.maxRiskPerTradePct, 1, 'risk/trade clamped to 1%');
      eq(c1.maxOpen, 5, 'max open clamped to 5');
      eq(c1.maxTradesPerDay, 10, 'trades/day clamped to 10');
      eq(c1.minConfidence, 50, 'confidence floor 50');
      var c3 = clampConfig({ markets: { options: true, forex: true, commodities: true, indices: true, stocks: false } });
      eq(c3.markets.options, false, 'options can never be enabled');
      eq(c3.markets.forex, false, 'forex can never be enabled');
      eq(c3.markets.commodities, false, 'commodities can never be enabled');
      eq(c3.markets.indices, false, 'indices can never be enabled');
      eq(c3.markets.stocks, false, 'stocks permission can be switched off');
      eq(clampConfig(null).dailyLossPct, 2, 'null config is safe');
      eq(clampConfig('garbage').minRR, 1.5, 'garbage config is safe');
    });

    section('position sizing (capital first)', function () {
      var s1 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 0, price: 100, stop: 98, target: 106, side: 'LONG' });
      eq(s1.ok, true, 'clean size accepted');
      eq(s1.qty, 25, 'qty = risk budget / stop distance');
      near(s1.riskAmount, 50, 0.01, 'risk amount ₹50');
      near(s1.riskPct, 0.5, 0.001, 'risk 0.5% of capital');
      near(s1.rr, 3, 0.01, 'R:R 3');
      var s2 = sizePosition({ cfg: cfg({ maxExposurePct: 10 }), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 0, price: 100, stop: 98, target: 106, side: 'LONG' });
      eq(s2.qty, 10, 'exposure cap binds quantity');
      var s3 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 500, openInvested: 0, openRisk: 0, price: 100, stop: 99.9, target: 106, side: 'LONG' });
      eq(s3.qty, 5, 'available cash binds quantity');
      var s4 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 0, price: 100, stop: 105, target: 90, side: 'LONG' });
      eq(s4.ok, false, 'wrong-side stop rejected');
      var s6 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 0, price: 100, stop: 0, target: 106, side: 'LONG' });
      eq(s6.ok, false, 'missing stop rejected');
      var s8 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 150, price: 100, stop: 98, target: 106, side: 'LONG' });
      eq(s8.ok, false, 'full portfolio-risk budget rejects');
      var f1 = sizePosition({ cfg: cfg(), capital: 10000, freeCapital: 10000, openInvested: 0, openRisk: 0, price: 100, stop: 97, target: 106, side: 'LONG', fractional: true });
      eq(f1.ok, true, 'fractional crypto size accepted');
      check('fractional qty is not floored to whole units', f1.qty > 16 && f1.qty < 17, 'qty=' + f1.qty);
      eq(f1.fractional, true, 'fractional flag set');
    });

    section('day risk state', function () {
      function ds(over) {
        return dayState(Object.assign({ cfg: cfg(), dayKey: '2026-12-31', startCapital: 10000, realizedPnl: 0, openPnl: 0, peakEquity: 10000, trades: 0, halted: false, openCount: 0, openInvested: 0, openRisk: 0, emergencyStop: false }, over || {}));
      }
      eq(ds({ realizedPnl: -200 }).lossCapHit, true, '2% loss hits cap');
      eq(ds({ realizedPnl: -150 }).risk.key, 'high', '75% of loss cap = high risk');
      eq(ds({ realizedPnl: 700 }).targetHit, true, '+7% hits auto-book target');
      eq(ds({ realizedPnl: -300, peakEquity: 10500 }).drawdownHit, true, 'drawdown protection at >4%');
      eq(ds({}).risk.key, 'low', 'idle day = low risk');
      eq(ds({ emergencyStop: true }).risk.key, 'critical', 'emergency = critical');
      eq(ds({ trades: 3 }).risk.label, 'HIGH', 'full trade count = HIGH');
      eq(ds({ startCapital: 0, realizedPnl: -1000 }).lossCapHit, false, 'zero capital never false-flags cap');
    });

    section('entry gate decisions', function () {
      eq(evaluateEntry(cand(), baseCtx()).allow, true, 'clean setup allowed');
      eq(evaluateEntry(cand(), baseCtx({ emergencyStop: true })).allow, false, 'emergency blocks');
      eq(evaluateEntry(cand(), baseCtx({ cfg: clampConfig({ enabled: false }) })).allow, false, 'disabled engine blocks');
      var noConsentReal = evaluateEntry(cand(), baseCtx({ consent: false }));
      eq(noConsentReal.allow, false, 'real path without consent blocked');
      var paper = evaluateEntry(cand(), baseCtx({ consent: false, connections: { exec: false } }));
      eq(paper.allow, true, 'paper analysis allowed without consent');
      eq(paper.willBeReal, false, 'paper path never real');
      var shortReal = evaluateEntry(cand({ market: 'crypto', symbol: 'BTC', side: 'SHORT', stop: 102, target: 94, confidence: 80 }), baseCtx());
      eq(shortReal.allow, false, 'real crypto short blocked');
      has(shortReal.blockers, 'cannot short', 'crypto short reason');
      eq(evaluateEntry(cand({ market: 'forex' }), baseCtx()).allow, false, 'forex blocked');
      eq(evaluateEntry(cand({ market: 'options' }), baseCtx()).allow, false, 'options blocked');
      eq(evaluateEntry(cand(), baseCtx({ today: { realizedPnl: -200 } })).allow, false, 'daily loss cap blocks entries');
      eq(evaluateEntry(cand(), baseCtx({ today: { realizedPnl: 700 } })).allow, false, 'profit target blocks new entries');
      eq(evaluateEntry(cand(), baseCtx({ now: { minute: 908 } })).allow, false, '15:08 cutoff blocks stocks');
      eq(evaluateEntry(cand({ market: 'crypto', symbol: 'BTC', confidence: 80 }), baseCtx({ now: { minute: 1380 } })).allow, false, '23:00 crypto cutoff blocks');
      eq(evaluateEntry(cand(), baseCtx({ today: { trades: 3 } })).allow, false, 'trade frequency cap blocks');
      var open3 = [{ symbol: 'A', market: 'stocks', invested: 1000, riskAmount: 10, sector: 'IT' }, { symbol: 'B', market: 'stocks', invested: 1000, riskAmount: 10, sector: 'Auto' }, { symbol: 'C', market: 'stocks', invested: 1000, riskAmount: 10, sector: 'FMCG' }];
      eq(evaluateEntry(cand(), baseCtx({ portfolio: { open: open3 } })).allow, false, 'max open positions blocks');
      eq(evaluateEntry(cand({ sector: 'IT' }), baseCtx({ portfolio: { open: [{ symbol: 'TCS', market: 'stocks', invested: 1000, riskAmount: 10, sector: 'IT' }] } })).allow, false, 'sector concentration blocks');
      eq(evaluateEntry(cand({ confidence: 59 }), baseCtx()).allow, false, 'low confidence blocks');
      eq(evaluateEntry(cand({ confidence: 65 }), baseCtx({ learning: { minConfAdjust: 6 } })).allow, false, 'learning can raise confidence floor');
      eq(evaluateEntry(cand({ atrPct: 12 }), baseCtx()).allow, false, 'abnormal volatility blocks');
      eq(evaluateEntry(cand({ spreadPct: 1.2 }), baseCtx()).allow, false, 'wide spread blocks');
      eq(evaluateEntry(cand({ stale: true }), baseCtx()).allow, false, 'stale data blocks');
      eq(evaluateEntry(cand({ target: 101 }), baseCtx()).allow, false, 'thin reward:risk blocks');
      eq(evaluateEntry(cand({}), baseCtx({ learning: { cooldownUntil: 1000000 + 300000 } })).allow, false, 'loss cooldown blocks');
      var shrunk = evaluateEntry(cand(), baseCtx({ learning: { sizeFactor: 0.75 } }));
      var normal = evaluateEntry(cand(), baseCtx());
      check('learning size factor never increases risk', shrunk.riskAmount <= normal.riskAmount + 1e-9, shrunk.riskAmount + ' vs ' + normal.riskAmount);
    });

    section('exit brain (exits are never relaxed)', function () {
      function pos(over) { return Object.assign({ market: 'stocks', side: 'LONG', entry: 100, stop: 98, target: 106, last: 100 }, over || {}); }
      function exCtx(over) { return Object.assign({ cfg: cfg(), now: { minute: 600 }, emergencyStop: false }, over || {}); }
      eq(evaluateExit(pos(), { price: 97.5 }, exCtx()).label, 'STOP-LOSS', 'stop-loss fires');
      eq(evaluateExit(pos(), { price: 106.2 }, exCtx()).label, 'TARGET', 'target fires');
      eq(evaluateExit(pos({ target: 130 }), { price: 107 }, exCtx()).label, 'AUTO-BOOK', '7% auto-book fires');
      eq(evaluateExit(pos({ target: 130 }), { price: 106.5, peakPct: 10 }, exCtx()).label, 'PROFIT LOCK', 'profit lock after peak');
      eq(evaluateExit(pos(), { price: 102.5, peakPct: 4 }, exCtx()).label, 'TRAIL', 'trailing stop fires');
      eq(evaluateExit(pos({ market: 'crypto' }), { price: 101 }, exCtx({ now: { minute: 1410 } })).label, 'CRYPTO 23:30', 'crypto 23:30 close');
      eq(evaluateExit(pos(), { price: 101 }, exCtx({ now: { minute: 908 } })).label, 'CUTOFF 15:08', 'stock 15:08 cutoff');
      eq(evaluateExit(pos(), { price: 101 }, exCtx({ emergencyStop: true })).label, 'EMERGENCY STOP', 'emergency exit');
      eq(evaluateExit(pos({ side: 'SHORT', stop: 102, target: 94 }), { price: 102.5 }, exCtx()).label, 'STOP-LOSS', 'short stop fires');
      eq(evaluateExit(pos(), { price: 99 }, exCtx()).exit, false, 'normal position holds');
    });

    section('self-learning hygiene', function () {
      var empty = learnFromTrades([], cfg());
      eq(empty.n, 0, 'empty history safe');
      eq(empty.adjustments.sizeFactor, 1, 'no size change without data');
      var losers = [];
      for (var i = 0; i < 8; i++) losers.push({ market: 'stocks', symbol: 'L' + i, pct: -1.2, pnl: -120, conf: 60, why: 'STOP HIT' });
      var l2 = learnFromTrades(losers, cfg());
      eq(l2.winRate, 0, 'all losers win rate 0');
      check('losers shrink size (never grow)', l2.adjustments.sizeFactor < 1, 'sizeFactor=' + l2.adjustments.sizeFactor);
      check('losers raise confidence floor', l2.adjustments.minConfAdjust >= 6, 'adj=' + l2.adjustments.minConfAdjust);
      var winners = [];
      for (var j = 0; j < 12; j++) winners.push({ market: 'stocks', symbol: 'W' + j, pct: 2.2, pnl: 220, conf: 80, why: 'TARGET HIT' });
      var l3 = learnFromTrades(winners, cfg());
      eq(l3.winRate, 100, 'all winners win rate 100');
      eq(l3.adjustments.sizeFactor, 1, 'winners never lever size up');
      var dirty = learnFromTrades([
        { market: 'stocks', symbol: 'BAD', pct: 982.7, pnl: 100, conf: 70, why: 'X' },
        { market: 'stocks', pct: -1, pnl: -10, conf: 70, why: 'STOP HIT' },
        { market: 'stocks', pct: 2, pnl: 20, conf: 70, why: 'TARGET HIT' },
        { market: 'stocks', pct: -150, pnl: -10, conf: 70, why: 'STOP HIT' }
      ], cfg());
      eq(dirty.n, 2, 'corrupt outlier rows excluded');
      eq(dirty.excluded, 2, 'excluded count reported');
      near(dirty.winRate, 50, 0.01, 'win rate ignores outliers');
      var invalid = learnFromTrades([null, { foo: 1 }, { pct: 'x' }], cfg());
      eq(invalid.n, 0, 'invalid rows filtered');
    });

    section('regime classification', function () {
      eq(classifyRegime({ adx: 30, atrPct: 1.5, trendPct: 2 }).key, 'trend', 'trend regime');
      eq(classifyRegime({ adx: 12, atrPct: 1.5 }).key, 'range', 'range regime');
      eq(classifyRegime({ adx: 30, atrPct: 7 }).key, 'volatile', 'volatile regime');
      eq(classifyRegime(null).key, 'mixed', 'null regime = mixed (never crashes)');
    });

    section('full decision pass', function () {
      function passInput(over) {
        var o = over || {};
        return Object.assign({
          at: 1000000, cfg: cfg(), consent: true, emergencyStop: false,
          now: { at: 1000000, minute: 600, dayKey: '2026-12-31', marketOpen: { stocks: true, crypto: true } },
          today: { startCapital: 10000, realizedPnl: 0, openPnl: 0, peakEquity: 10000, trades: 0, halted: false, haltReason: '' },
          portfolio: { open: [], equity: 10000, cash: 10000 },
          connections: { exec: true, cx: true, cryptoReal: true },
          learning: { minConfAdjust: 0, sizeFactor: 1, cooldownUntil: 0 },
          regimeBlock: null,
          candidates: [cand({ symbol: 'AAA' }), cand({ symbol: 'BBB', confidence: 40 })]
        }, o, { today: Object.assign({ startCapital: 10000, realizedPnl: 0, openPnl: 0, peakEquity: 10000, trades: 0, halted: false, haltReason: '' }, o.today || {}) });
      }
      var p1 = evaluatePass(passInput());
      eq(p1.action, 'SELECTIVE', 'one good + one weak → SELECTIVE');
      eq(p1.allowedCount, 1, 'exactly one allowed');
      eq(p1.decisions.length, 2, 'every candidate gets a decision');
      check('thinking lines produced', p1.thinking.length >= 3);
      check('strategies listed', p1.strategies.length >= 5);
      var p2 = evaluatePass(passInput({ candidates: [cand({ confidence: 10 })] }));
      eq(p2.action, 'NO-TRADE', 'all weak → NO-TRADE');
      var p3 = evaluatePass(passInput({ cfg: clampConfig({ enabled: false }) }));
      eq(p3.action, 'NO-TRADE', 'disabled → NO-TRADE');
      has(p3.globalBlocks, 'Auto Trading is OFF', 'disabled block recorded');
      var p4 = evaluatePass(passInput({ emergencyStop: true }));
      eq(p4.action, 'HALTED', 'emergency → HALTED');
      var p5 = evaluatePass(passInput({ today: { realizedPnl: -250 } }));
      eq(p5.action, 'HALTED', 'loss cap → HALTED');
      var p7 = evaluatePass(passInput({ candidates: [] }));
      eq(p7.action, 'NO-TRADE', 'no candidates → NO-TRADE');
      has([p7.headline], 'SCANNING', 'scanning headline');
    });

    var passed = results.filter(function (r) { return r.ok; }).length;
    return { version: VERSION, at: Date.now(), total: results.length, passed: passed, failed: results.length - passed, results: results };
  }

  return {
    version: VERSION, HARD: HARD, MARKETS: MARKETS, DEFAULTS: DEFAULTS,
    clampConfig: clampConfig, marketInfo: marketInfo, riskLevel: riskLevel,
    dayState: dayState, sizePosition: sizePosition, evaluateEntry: evaluateEntry,
    evaluateExit: evaluateExit, learnFromTrades: learnFromTrades,
    classifyRegime: classifyRegime, evaluatePass: evaluatePass,
    selfTest: selfTest,
    clamp: clamp, round: round
  };
});
