/* ====================================================================
   AI WAR ROOM · DAILY GAME PLAN + MISSION CONTROL (v220)

   Pure functions only (no I/O, no network) so the logic is easy to test.

   What this does:
   1) Turns the latest quant scan + AI SEARCH committee answer + crypto
      board into a ranked TOP 5 game plan for stocks/options and a ranked
      TOP 5 crypto spot plan. Every row keeps its source honest:
        - "ai+quant": at least one real AI voted and the AI score decided
        - "quant":    quant engine only (no AI vote on that candidate)
   2) Writes a deterministic, plain-English CIO brief (no invented data,
      no promised profit) from the real market clock, quorum and limits.
   3) Builds the autonomous desk timeline (scan -> war room -> entry ->
      protection -> review) so the UI can show what the AI is doing now
      and what happens next.

   This module never places an order and never changes a safety rule.
   ==================================================================== */
'use strict';

const INTEL = require('./intelligence');

const IST_OFFSET_MS = 19800000;
const DAY_MS = 24 * 60 * 60 * 1000;

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (d === undefined ? 0 : d);
}
function round2(v) { return Math.round(num(v) * 100) / 100; }
function sym(v) { return String(v == null ? '' : v).trim().toUpperCase(); }
function esc(v) { return String(v == null ? '' : v); }
function fmtIst(ts) {
  const n = Number(ts) || 0;
  if (!(n > 0)) return '';
  try { return new Date(n + IST_OFFSET_MS).toISOString().slice(11, 16); } catch (e) { return ''; }
}
function dayKey(ts) {
  return new Date((Number(ts) || Date.now()) + IST_OFFSET_MS).toISOString().slice(0, 10);
}
function istStartOfDay(now) {
  return Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}
function sideLabel(decision) {
  const d = String(decision || '').toUpperCase();
  if (d === 'LONG' || d === 'BUY') return 'LONG';
  return 'SHORT';
}
function topFactors(pick, sc) {
  const facts = (pick && pick.ai && Array.isArray(pick.ai.factors) ? pick.ai.factors.slice() : [])
    .filter(f => f && (f.text || f.name))
    .sort((a, b) => Math.abs(num(b.pts)) - Math.abs(num(a.pts)))
    .slice(0, 2)
    .map(f => String(f.text || f.name));
  if (!facts.length && pick && Array.isArray(pick.context)) {
    pick.context.filter(Boolean).slice(0, 2).forEach(x => facts.push(String(x)));
  }
  if (sc && sc.consensus && Array.isArray(sc.votes) && sc.votes.length) {
    facts.push('AI ' + esc(sc.consensus.view) + ' ' + num(sc.consensus.confidence) + '%');
  }
  return facts.join(' · ').slice(0, 220);
}
function aiBlock(sc) {
  if (!sc) return { voted: 0, view: '', confidence: null, agree: null, weighted: null, bestVotes: 0, top5Picks: 0, top5Pts: 0 };
  const voted = Array.isArray(sc.votes) ? sc.votes.length : 0;
  const view = sc.consensus ? String(sc.consensus.view || '').toUpperCase() : '';
  // Prefer the server-computed agreement; if an older/saved record has only
  // votes + consensus, derive it honestly (split / WAIT => null, not "agree").
  const want = String(sc.decision || '').toUpperCase() === 'LONG' ? 'BUY' : 'SELL';
  const opp = want === 'BUY' ? 'SELL' : 'BUY';
  const agree = sc.aiAgree === true ? true : sc.aiAgree === false ? false
    : (voted > 0 && view ? (view === want ? true : view === opp ? false : null) : null);
  return {
    voted,
    view,
    confidence: sc.consensus ? Math.round(num(sc.consensus.confidence)) : null,
    agree,
    weighted: sc.consensus && sc.consensus.votes ? {
      BUY: round2(sc.consensus.votes.BUY), SELL: round2(sc.consensus.votes.SELL), WAIT: round2(sc.consensus.votes.WAIT)
    } : null,
    bestVotes: num(sc.bestVotes),
    top5Picks: num(sc.top5Picks),
    top5Pts: round2(sc.top5Pts)
  };
}

function build(input) {
  const inp = input || {};
  const now = Number(inp.now) || Date.now();
  const scan = inp.scan && typeof inp.scan === 'object' ? inp.scan : null;
  const board = inp.board && typeof inp.board === 'object' ? inp.board : null;
  const search = inp.search && typeof inp.search === 'object' ? inp.search : null;
  const mi = inp.marketInfo && typeof inp.marketInfo === 'object' ? inp.marketInfo : {};
  const lim = inp.limits && typeof inp.limits === 'object' ? inp.limits : {};
  const optOn = lim.opt === true || lim.opt === 'mix';
  const realSpot = !!(inp.crypto && inp.crypto.realSpot);
  const brokerConnected = !!inp.brokerConnected;
  const cryptoReal = !!inp.cryptoReal;

  const cands = search && Array.isArray(search.candidates) ? search.candidates : [];
  const searchStocks = new Map();
  const searchCrypto = new Map();
  cands.forEach(c => {
    if (!c || !c.symbol) return;
    const k = sym(c.symbol);
    if (String(c.kind || '').toUpperCase() === 'CRYPTO') searchCrypto.set(k, c);
    else searchStocks.set(k, c);
  });

  /* ---------- STOCKS + OPTIONS: TOP 5 ---------- */
  // Primary source is the live whole-market scan. If the server just restarted
  // and the scan is not warm yet, fall back to the saved AI-search candidates
  // (they carry the same real levels and decisions) so the command centre can
  // still show the last genuine plan instead of going blank.
  const scanPicksRaw = scan && Array.isArray(scan.picks) ? scan.picks.slice() : [];
  const fromScan = scanPicksRaw.length > 0;
  const rawPicks = fromScan ? scanPicksRaw : cands.filter(c => c && c.symbol && String(c.kind || 'STOCK').toUpperCase() !== 'CRYPTO').slice(0, 5);
  const stockRows = [];
  rawPicks.forEach(p => {
    if (!p || !p.symbol) return;
    const k = sym(p.symbol);
    const sc = searchStocks.get(k) || null;
    const conf = num(p.ai ? p.ai.confidence : p.conf);
    const aiScore = sc && Number.isFinite(Number(sc.aiScore)) ? Number(sc.aiScore) : null;
    // AI-ranked candidates carry their full AI score; unvoted quant candidates
    // are discounted slightly so real AI conviction ranks above raw quant.
    const score = aiScore != null ? aiScore : conf * 0.7;
    const lv = p.levels || {};
    const ab = aiBlock(sc);
    const optionable = !!(p.optionable || (sc && sc.optionable));
    const instrument = optOn ? (optionable ? 'STOCK / OPTION (CE·PE)' : 'STOCK / OPTION (NIFTY fallback)') : 'STOCK CASH';
    // v221: expose the risk-fit ranking inputs (pure, additive). It never
    // changes a level, filter or safety rule.
    const fit = p.fit && typeof p.fit === 'object' ? p.fit : INTEL.assessCandidate(p);
    stockRows.push({
      symbol: k, name: p.name || '', exchange: p.exchange || 'NSE', kind: 'STOCK',
      decision: sideLabel(p.decision), side: sideLabel(p.decision),
      price: num(p.price), changePct: p.changePercent != null ? round2(p.changePercent) : (p.changePct != null ? round2(p.changePct) : null),
      entry: num(lv.entry), stop: num(lv.stop), t1: num(lv.t1), t2: num(lv.t2),
      conf: Math.round(conf), aiScore: aiScore != null ? Math.round(aiScore * 10) / 10 : null,
      ai: ab, source: ab.voted > 0 ? 'ai+quant' : 'quant',
      aiView: ab.view, aiConfidence: ab.confidence, aiAgree: ab.agree,
      optionable, instrument, optMode: optOn,
      sector: p.sector && p.sector.name ? p.sector.name : '',
      movePct: p.movePotentialPct != null ? round2(p.movePotentialPct) : null,
      fit,
      reason: topFactors(p, sc), regime: p.regime || '',
      _score: score
    });
  });
  stockRows.sort((a, b) => b._score - a._score || b.conf - a.conf);
  const stocks = stockRows.slice(0, 5).map((r, i) => {
    const out = Object.assign({}, r, { rank: i + 1 });
    delete out._score;
    return out;
  });

  /* ---------- CRYPTO SPOT: TOP 5 (24x7) ---------- */
  const coins = board && Array.isArray(board.coins) ? board.coins.slice(0, 120) : [];
  const cryptoRows = [];
  coins.forEach(c => {
    if (!c || !c.short || !c.signal) return;
    const side = String(c.signal.side || '').toUpperCase();
    if (side !== 'BUY' && side !== 'SELL') return;
    const k = sym(c.short);
    const sc = searchCrypto.get(k) || null;
    const conf = num(c.signal.conf);
    let score = sc && Number.isFinite(Number(sc.aiScore)) ? Number(sc.aiScore) : conf * 0.8;
    // In real spot mode only BUY can be executed; SELL stays a watch idea.
    if (realSpot) score += side === 'BUY' ? 8 : -25;
    const ab = aiBlock(sc);
    const actionable = side === 'BUY' || !realSpot;
    const watch = realSpot && side === 'SELL';
    const lv = c.signal;
    const fit = INTEL.cryptoFit(c);
    cryptoRows.push({
      symbol: k, sym: c.sym || '', name: c.name || '', kind: 'CRYPTO',
      decision: side === 'BUY' ? 'LONG' : 'SHORT', side,
      action: side === 'BUY' ? 'BUY' : (watch ? 'WATCH' : 'SELL'),
      tradeable: actionable, watch,
      price: num(c.price), changePct: c.changePct != null ? round2(c.changePct) : null,
      entry: num(lv.entry, num(c.price)), stop: num(lv.stop), target: num(lv.target),
      conf: Math.round(conf), aiScore: sc && sc.aiScore != null ? Math.round(num(sc.aiScore) * 10) / 10 : null,
      ai: ab, source: ab.voted > 0 ? 'ai+quant' : 'quant',
      aiView: ab.view, aiConfidence: ab.confidence, aiAgree: ab.agree,
      fit,
      reason: [String(lv.reason || '').slice(0, 150)].concat(ab.voted ? ['AI ' + ab.view + ' ' + ab.confidence + '%'] : []).filter(Boolean).join(' · ').slice(0, 220),
      _score: score
    });
  });
  cryptoRows.sort((a, b) => b._score - a._score || b.conf - a.conf);
  const crypto = cryptoRows.slice(0, 5).map((r, i) => {
    const out = Object.assign({}, r, { rank: i + 1 });
    delete out._score;
    return out;
  });

  /* ---------- AI COMMITTEE QUORUM ---------- */
  const providers = search && Array.isArray(search.providers) ? search.providers : [];
  const answered = providers.filter(p => p && p.ok);
  const health = inp.aiHealth && typeof inp.aiHealth === 'object' ? inp.aiHealth : {};
  const configured = Math.max(num(inp.aiConfigured), num(health.total), providers.length, answered.length);
  const healthCooling = health.cooling != null && Number.isFinite(Number(health.cooling)) ? Math.max(0, Number(health.cooling)) : null;
  // Cooling must never be invented: use the real health count when supplied;
  // otherwise only count callers that were configured but not even active in
  // the last search round.
  const cooling = healthCooling != null
    ? Math.min(configured, healthCooling)
    : Math.max(0, configured - providers.length);
  const untried = health.untried != null && Number.isFinite(Number(health.untried))
    ? Math.max(0, Math.min(configured, Number(health.untried)))
    : 0;
  const aiNotes = answered.map(p => ({
    name: p.name || p.id || 'AI',
    best: p.best || '',
    confidence: p.confidence == null ? null : Math.round(num(p.confidence)),
    plan: String(p.plan || p.reason || '').slice(0, 260)
  }));
  const quorum = {
    answered: answered.length,
    asked: providers.length,
    configured,
    cooling,
    untried,
    names: aiNotes.map(a => a.name),
    source: answered.length ? 'ai+quant' : 'quant'
  };

  /* ---------- DETERMINISTIC CIO BRIEF (real data only) ---------- */
  const mktLabel = mi.label || (mi.open ? 'MARKET OPEN' : 'MARKET CLOSED');
  const mktLine = 'Market: ' + mktLabel + (mi.reason ? ' — ' + mi.reason : '') + '.';
  let aiLine;
  if (answered.length) {
    aiLine = 'AI War Room: ' + answered.length + '/' + configured + ' AI answered (' + aiNotes.map(a => a.name).join(', ') + ') and ranked the shortlist.';
  } else if (configured > 0 && cooling >= configured) {
    aiLine = 'AI War Room: 0/' + configured + ' AI answered right now — every caller is cooling after errors / rate limits. The built-in quant engine ranked this plan and the AIs retry automatically.';
  } else if (configured > 0 && providers.length > 0) {
    aiLine = 'AI War Room: 0/' + configured + ' AI answered in the last search round' + (cooling > 0 ? ' (' + cooling + ' cooling)' : '') + ' — the built-in quant engine ranked this plan.';
  } else if (configured > 0) {
    aiLine = 'AI War Room: no AI opinion has been collected yet (' + configured + ' caller(s) configured' + (cooling > 0 ? ', ' + cooling + ' cooling' : '') + ') — the next AI search will ask them; the built-in quant engine ranked this plan.';
  } else {
    aiLine = 'AI War Room: no AI keys configured — the built-in quant engine ranked this plan.';
  }
  const sBest = stocks[0] || null;
  const cBest = crypto[0] || null;
  const parts = [];
  if (sBest) {
    parts.push('Stocks/options #1 ' + sBest.symbol + ' ' + sBest.decision + ' (entry ₹' + sBest.entry + ', SL ₹' + sBest.stop + ', T ₹' + (sBest.t2 || sBest.t1) + ', ' + sBest.source + ' score ' + (sBest.aiScore != null ? sBest.aiScore : sBest.conf) + ')');
  } else {
    parts.push('Stocks/options: no clean setup passed the scan filters — nothing forced');
  }
  if (cBest) {
    parts.push('Crypto #1 ' + cBest.symbol + ' ' + cBest.action + ' (entry $' + cBest.entry + ', SL $' + cBest.stop + ', T $' + cBest.target + ', ' + cBest.source + ' score ' + (cBest.aiScore != null ? cBest.aiScore : cBest.conf) + ')');
  } else {
    parts.push('Crypto: no clean setup right now');
  }
  const deskNote = aiNotes.find(n => n.plan) || null;
  const planLine = deskNote
    ? 'AI desk view (' + deskNote.name + (deskNote.best ? ' · best ' + deskNote.best : '') + '): ' + deskNote.plan
    : 'Plan order: ' + parts.join('; ') + '.';
  const cap = num(lim.capital);
  const riskLine = 'Risk guard: max ' + Math.max(1, num(lim.maxOpen, 5)) + ' open slot(s)' +
    (cap > 0 ? ', AI limit ₹' + Math.round(cap) : '') +
    ', daily loss cap ' + round2(lim.dailyLossPct || 0) + '%, 7% auto-book, no overnight hold. ' +
    (brokerConnected ? 'Broker is connected — live orders use your own account.' : 'Broker not connected — stock/option plan is SIGNAL only until you connect Kite/Upstox.') +
    (cryptoReal ? ' Crypto exchange is connected for real spot orders.' : ' Crypto is SIGNAL only until you connect an exchange API key.');
  const lines = [mktLine, aiLine, planLine, riskLine];
  const disclaimer = 'AI opinions + quant rules only — no system guarantees profit. The stop-loss, daily loss cap, 7% auto-book and no-overnight rule always win. Real orders are placed only through your own connected broker/exchange.';

  const sentinel = inp.sentinel && typeof inp.sentinel === 'object'
    ? Object.assign({ version: String(inp.sentinel.version || 'v221') }, inp.sentinel.guard && typeof inp.sentinel.guard === 'object' ? { guard: inp.sentinel.guard } : {})
    : null;
  return {
    at: now,
    dayKey: dayKey(now),
    scanAt: num(scan && scan.at),
    searchAt: num(search && search.at),
    dataAt: num(scan && scan.at) || num(search && search.at),
    fromScan,
    boardAt: board ? num(board.at, now) : 0,
    market: { open: !!mi.open, label: mktLabel, reason: mi.reason || '', phase: mi.phase || '', date: mi.date || dayKey(now), timeIst: mi.timeIst || fmtIst(now), holiday: mi.holiday || null },
    quorum,
    aiNotes,
    sentinel,
    stocks, crypto,
    brief: lines.join(' '),
    lines,
    limits: {
      capital: cap, maxOpen: Math.max(1, num(lim.maxOpen, 5)), dailyLossPct: round2(lim.dailyLossPct || 0),
      dailyTargetPct: round2(lim.dailyTargetPct || 0), opt: optOn ? (lim.opt === 'mix' ? 'mix' : 'options') : 'cash',
      brokerConnected, cryptoReal
    },
    disclaimer,
    note: 'AI WAR ROOM daily game plan: top 5 stock/option and top 5 crypto spot candidates ranked by real AI votes + quant engine. Plan order is used first by the auto engines when a fresh setup still passes every check.'
  };
}

/* ====================================================================
   MISSION CONTROL: what the autonomous desk is doing now + next step.
   Steps are honest: "wait" when there is nothing to do, "active" when
   monitoring is live, "done" only when there is real evidence.
   ==================================================================== */
function mission(input) {
  const inp = input || {};
  const now = Number(inp.now) || Date.now();
  const cal = inp.calendar || {};
  const mi = inp.marketInfo || {};
  const plan = inp.plan || null;
  const scan = inp.scan || null;
  const search = inp.search || null;
  const auto = inp.auto || {};
  const cy = inp.crypto || {};
  const self = inp.self || {};
  const center = inp.center || {};
  const min = new Date(now + IST_OFFSET_MS);
  const mins = min.getUTCHours() * 60 + min.getUTCMinutes();
  const start = istStartOfDay(now);
  const today = ts => Number(ts) > 0 && Number(ts) >= start && Number(ts) <= now + 5 * 60 * 1000;

  /* Phase: CAL phase is authoritative for closed days. */
  let phase = 'NIGHT_CRYPTO', phaseLabel = 'NIGHT · CRYPTO 24x7';
  const calPhase = String(cal.phase || mi.phase || '');
  if (calPhase === 'weekend') { phase = 'WEEKEND'; phaseLabel = 'WEEKEND · NSE/BSE CLOSED · CRYPTO 24x7'; }
  else if (calPhase === 'holiday') { phase = 'HOLIDAY'; phaseLabel = 'EXCHANGE HOLIDAY · CRYPTO 24x7'; }
  else if (cal.open || calPhase === 'open') { phase = 'MARKET_OPEN'; phaseLabel = 'NSE/BSE LIVE · CRYPTO 24x7'; }
  else if (calPhase === 'pre-open') {
    if (mins >= 480) { phase = 'PRE_MARKET'; phaseLabel = 'PRE-MARKET · PREPARING TODAY'; } else { phase = 'NIGHT_CRYPTO'; phaseLabel = 'NIGHT · CRYPTO 24x7'; }
  } else if (calPhase === 'after-hours') {
    if (mins < 16 * 60 + 30) { phase = 'POST_MARKET'; phaseLabel = 'POST-MARKET · REVIEW & LEARN'; } else { phase = 'NIGHT_CRYPTO'; phaseLabel = 'NIGHT · CRYPTO 24x7'; }
  }

  const scanPicks = scan && Array.isArray(scan.picks) ? scan.picks.length : 0;
  const planN = plan ? ((plan.stocks || []).length + (plan.crypto || []).length) : 0;
  const positions = (num(auto.positions && auto.positions.length)) + (cy.open ? 1 : 0);
  const entriesToday = num(auto.signalsToday) + num(cy.signalsToday);
  const reviewDone = today(self.aiReviewAt) || today(self.lessonsAt) || today(self.evolveAt);
  const reviewAt = Math.max(num(self.aiReviewAt), num(self.lessonsAt), num(self.evolveAt));

  const scanClosed = phase === 'WEEKEND' || phase === 'HOLIDAY' || phase === 'NIGHT_CRYPTO' || phase === 'POST_MARKET';
  const scanWaitDetail = scanClosed
    ? 'No live stock scan now (' + phaseLabel.toLowerCase().replace(/·/g, '—') + '). Next pre-market scan starts 08:00 IST on the next NSE/BSE trading day.'
    : 'No clean stock setup yet — the 45s pre-market / market-hours scan is waiting (no forced trade).';
  const steps = [
    {
      key: 'scan', label: 'SCAN',
      status: scanPicks > 0 ? 'done' : (auto.on || cy.on ? 'active' : 'wait'),
      detail: scanPicks > 0
        ? (scanPicks + ' clean setup(s)' + (scan.at ? ' · ' + (today(scan.at) ? 'today ' : 'last saved ') + fmtIst(scan.at) + ' IST' : ''))
        : scanWaitDetail
    },
    {
      key: 'warroom', label: 'AI WAR ROOM',
      status: planN > 0 ? 'done' : 'wait',
      detail: planN > 0
        ? ((plan.quorum && plan.quorum.answered ? plan.quorum.answered + '/' + plan.quorum.configured + ' AI answered' : 'Quant engine ranked the plan') + ' · ' + (plan.stocks || []).length + ' stock/option + ' + (plan.crypto || []).length + ' crypto picks' + (plan.at ? ' · ' + fmtIst(plan.at) + ' IST' : ''))
        : 'Waiting for the first scan + AI search to build the daily game plan.'
    },
    {
      key: 'entry', label: 'ENTRY',
      status: entriesToday > 0 ? 'done' : ((auto.on && !auto.halted) || cy.on ? 'active' : 'wait'),
      detail: entriesToday > 0
        ? (entriesToday + ' entry signal(s) today · ' + positions + ' open now')
        : (center.master ? 'Autonomous engine ON — waiting for a clean setup that passes every check (no forced trade).' : 'AI Trader master is OFF — no new entries.')
    },
    {
      key: 'protect', label: 'PROTECT',
      status: positions > 0 ? 'active' : 'wait',
      detail: positions > 0
        ? (positions + ' open position(s): hard SL, targets, 7% auto-book, trail, breakeven and AI exit manager are live.')
        : 'Protection rules armed: hard SL, 7% auto-book, profit lock, no overnight, daily loss cap.'
    },
    {
      key: 'review', label: 'REVIEW',
      status: reviewDone ? 'done' : (phase === 'POST_MARKET' ? 'active' : 'wait'),
      detail: reviewDone
        ? ('Self-review / lessons / evolution updated ' + (reviewAt ? fmtIst(reviewAt) + ' IST' : 'today'))
        : 'Self-update runs automatically (every 6h) + after close: review, lessons, parameter tuning and AI evolution.'
    }
  ];

  let next = '';
  if (phase === 'WEEKEND' || phase === 'HOLIDAY') {
    next = 'NSE/BSE closed. Crypto desk runs 24x7. Next trading day: pre-market scan starts 08:00 IST, NSE opens 09:15 IST.';
  } else if (phase === 'PRE_MARKET') {
    next = 'Pre-market scan + AI War Room plan. NSE opens 09:15 IST. No new stock entry after 15:08 IST.';
  } else if (phase === 'MARKET_OPEN') {
    next = 'Live: AI entries + rotation until 15:08 IST, exits and reporting until 15:30 IST. Crypto desk runs alongside.';
  } else if (phase === 'POST_MARKET') {
    next = 'Post-market: self-review, lessons and next-day preparation. Crypto desk continues 24x7.';
  } else {
    next = 'Crypto desk live 24x7 (day booked at 23:30 IST). Next NSE pre-market scan starts 08:00 IST.';
  }

  return {
    at: now,
    phase, phaseLabel,
    dayKey: dayKey(now),
    timeIst: fmtIst(now),
    steps,
    next,
    alwaysOn: !!(center.master || auto.on || cy.on),
    paused: !center.master,
    note: 'Autonomous desk timeline: scan → AI War Room → entries → protection → review. Everything is driven by the real engines; statuses use real data, never simulated progress.'
  };
}

module.exports = { build, mission, dayKey, fmtIst, istStartOfDay };
