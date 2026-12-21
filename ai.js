/* ====================================================================
   MULTI-AI CONSENSUS (optional)
   --------------------------------------------------------------------
   Asks every AI provider that has an API key in the environment:
     OPENAI_API_KEY     (OpenAI GPT)
     ANTHROPIC_API_KEY  (Claude)
     GEMINI_API_KEY     (Google Gemini)  [GOOGLE_API_KEY also works]
     DEEPSEEK_API_KEY   (DeepSeek)
     SARVAM_API_KEY     (Sarvam AI)
     KISAN_API_KEY + KISAN_BASE_URL (Kisan AI, if you have an endpoint)
   No key = that provider is simply skipped. Nothing is faked.
   The consensus is an opinion, not a guarantee. It never overrides
   the stop-loss or the daily loss limit.
   ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const TIMEOUT_MS = 25000;
const AI_PATH = path.join(__dirname, 'data', 'ai.json');
const KNOWN = ['openai', 'anthropic', 'gemini', 'deepseek', 'sarvam', 'kisan', 'xai', 'openrouter', 'groq', 'together'];
const NAMES = {
  openai: 'OpenAI GPT', anthropic: 'Anthropic Claude', gemini: 'Google Gemini', deepseek: 'DeepSeek',
  sarvam: 'Sarvam AI', kisan: 'Kisan AI', xai: 'xAI Grok', openrouter: 'OpenRouter (many models)',
  groq: 'Groq (Llama)', together: 'Together AI (Llama)'
};

/* Model IDs checked on the official pages (Dec 2026).
   In the Model box you may type ONE model or several separated by commas —
   each model is asked separately and counts as its own AI voter.
   Example for OpenRouter (one key, many models):
   openai/gpt-6.3-astra, anthropic/claude-fable-5.2, anthropic/claude-opus-5.5,
   google/gemini-4-neon, google/gemini-4-carbon, x-ai/grok-4.7, meta-llama/llama-3.1-70b-instruct */
const PRESETS = {
  openai: ['gpt-6.3-astra', 'gpt-4o', 'o1'],
  anthropic: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-3-5-sonnet-latest'],
  gemini: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-1.5-pro'],
  xai: ['grok-4.7', 'grok-4.20', 'grok-2-latest'],
  openrouter: [
    'openai/gpt-6.3-astra', 'anthropic/claude-fable-5.2', 'anthropic/claude-opus-5.5',
    'google/gemini-4-neon', 'google/gemini-4-carbon', 'x-ai/grok-4.7',
    'meta-llama/llama-3.1-70b-instruct', 'openai/gpt-4o'
  ],
  groq: ['llama-3.3-70b-versatile'],
  together: ['meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo'],
  deepseek: ['deepseek-chat'],
  sarvam: ['sarvam-m'],
  kisan: []
};

/* Keys can come from the environment or from data/ai.json (owner settings in
   the app). The file is read on every call so a saved key works immediately. */
function fileCfg() {
  try {
    const j = JSON.parse(fs.readFileSync(AI_PATH, 'utf8'));
    return (j && typeof j === 'object') ? j : {};
  } catch (e) { return {}; }
}

function providerList() {
  const f = fileCfg();
  const pick = (id, envKey, envBase, envModel, defBase, defModel) => {
    const fc = f[id] || {};
    return {
      key: process.env[envKey] || fc.key || '',
      base: process.env[envBase] || fc.base || defBase,
      model: process.env[envModel] || fc.model || defModel
    };
  };
  const cfg = {
    openai: pick('openai', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'https://api.openai.com/v1', 'gpt-6.3-astra'),
    anthropic: pick('anthropic', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'https://api.anthropic.com', 'claude-fable-5-2'),
    gemini: pick('gemini', 'GEMINI_API_KEY', 'GEMINI_BASE_URL', 'GEMINI_MODEL', 'https://generativelanguage.googleapis.com', 'gemini-4-neon'),
    deepseek: pick('deepseek', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL', 'https://api.deepseek.com/v1', 'deepseek-chat'),
    sarvam: pick('sarvam', 'SARVAM_API_KEY', 'SARVAM_BASE_URL', 'SARVAM_MODEL', 'https://api.sarvam.ai/v1', 'sarvam-m'),
    kisan: pick('kisan', 'KISAN_API_KEY', 'KISAN_BASE_URL', 'KISAN_MODEL', '', 'default'),
    xai: pick('xai', 'XAI_API_KEY', 'XAI_BASE_URL', 'XAI_MODEL', 'https://api.x.ai/v1', 'grok-4.7'),
    openrouter: pick('openrouter', 'OPENROUTER_API_KEY', 'OPENROUTER_BASE_URL', 'OPENROUTER_MODEL', 'https://openrouter.ai/api/v1', 'openai/gpt-6.3-astra'),
    groq: pick('groq', 'GROQ_API_KEY', 'GROQ_BASE_URL', 'GROQ_MODEL', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile'),
    together: pick('together', 'TOGETHER_API_KEY', 'TOGETHER_BASE_URL', 'TOGETHER_MODEL', 'https://api.together.xyz/v1', 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo')
  };
  const list = [
    { id: 'openai', name: 'OpenAI GPT', kind: 'openai', ...cfg.openai },
    { id: 'anthropic', name: 'Anthropic Claude', kind: 'anthropic', ...cfg.anthropic },
    { id: 'gemini', name: 'Google Gemini', kind: 'gemini', ...cfg.gemini },
    { id: 'deepseek', name: 'DeepSeek', kind: 'openai', ...cfg.deepseek },
    { id: 'sarvam', name: 'Sarvam AI', kind: 'openai', ...cfg.sarvam },
    { id: 'kisan', name: 'Kisan AI', kind: 'openai', ...cfg.kisan },
    { id: 'xai', name: 'xAI Grok', kind: 'openai', ...cfg.xai },
    { id: 'openrouter', name: 'OpenRouter', kind: 'openai', ...cfg.openrouter },
    { id: 'groq', name: 'Groq (Llama)', kind: 'openai', ...cfg.groq },
    { id: 'together', name: 'Together AI (Llama)', kind: 'openai', ...cfg.together }
  ];
  // One key can ask several models: "modelA, modelB" becomes two voters.
  const out = [];
  list.forEach(p => {
    if (!p.key) return;
    const models = String(p.model || '').split(',').map(s => s.trim()).filter(Boolean);
    if (models.length <= 1) { out.push(p); return; }
    models.forEach(m => {
      const short = m.split('/').pop();
      out.push(Object.assign({}, p, { id: p.id + ':' + m, baseId: p.id, name: p.name + ' · ' + short, model: m }));
    });
  });
  return out;
}

function saveConfig(id, body) {
  if (!KNOWN.includes(id)) throw new Error('Unknown AI provider');
  const f = fileCfg();
  const cur = f[id] || {};
  const b = body || {};
  if (b.action === 'clear') {
    delete f[id];
  } else {
    if (b.key !== undefined) {
      const k = String(b.key || '').trim();
      if (k) cur.key = k.slice(0, 400); else delete cur.key;
    }
    if (b.base !== undefined) {
      const u = String(b.base || '').trim();
      if (u) cur.base = u.slice(0, 300); else delete cur.base;
    }
    if (b.model !== undefined) {
      const m = String(b.model || '').trim();
      if (m) cur.model = m.slice(0, 120); else delete cur.model;
    }
    f[id] = cur;
  }
  fs.mkdirSync(path.dirname(AI_PATH), { recursive: true });
  fs.writeFileSync(AI_PATH, JSON.stringify(f, null, 2), { mode: 0o600 });
  return true;
}

function available() {
  const list = providerList();
  return KNOWN.map(id => {
    const mine = list.filter(x => x.id === id || x.baseId === id);
    const p = mine[0];
    return {
      id: id,
      name: NAMES[id] || id,
      configured: !!p,
      model: p ? mine.map(x => x.model).join(', ') : '',
      voters: mine.length,
      presets: PRESETS[id] || []
    };
  });
}

/* AI LESSONS: short lessons the app writes itself after reviewing closed
   trades (data/ai-lessons.json). They are added to every AI prompt so all
   AIs learn from the app's own past mistakes and wins. */
function aiLessons() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ai-lessons.json'), 'utf8'));
    const l = Array.isArray(j && j.lessons) ? j.lessons : [];
    return l.map(x => String((x && x.text) || x || '').trim()).filter(Boolean).slice(-6);
  } catch (e) { return []; }
}
function lessonsLine() {
  const l = aiLessons();
  return l.length ? 'Lessons learned from past closed trades (auto-updated — follow them): ' + l.join(' | ') : '';
}

function promptFor(ctx) {
  return [
    ctx.exchange === 'CRYPTO'
      ? 'You are a careful crypto spot market analyst (no leverage, no futures, spot only). Answer with ONE short JSON object only, no markdown.'
      : 'You are a careful Indian stock market analyst. Answer with ONE short JSON object only, no markdown.',
    'Context (real data):',
    'symbol: ' + ctx.symbol + ' (' + ctx.exchange + ')',
    'price: ' + ctx.price,
    'strategy decision: ' + ctx.decision,
    'regime: ' + ctx.regime,
    'AI score: ' + ctx.score + ' / confidence ' + ctx.confidence + '%',
    'Vishwajeet indicator: ' + ctx.vish,
    'entry: ' + ctx.entry + ' stop: ' + ctx.stop + ' target1: ' + ctx.t1,
    'backtest win rate: ' + ctx.winRate + '%  profit factor: ' + ctx.pf,
    lessonsLine(),
    'Question: for the next 1-3 trading days, is this BUY, SELL or WAIT?',
    'JSON shape: {"view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 160 chars"}',
    'Never claim guaranteed profit. If the setup is unclear, say WAIT.'
  ].filter(Boolean).join('\n');
}

async function httpJson(url, opts) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* gone */ } }, TIMEOUT_MS) : null;
  try {
    const r = await fetch(url, Object.assign({}, opts, { signal: ctrl ? ctrl.signal : undefined }));
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!r.ok) throw new Error('HTTP ' + r.status + (j && j.error && j.error.message ? ' ' + j.error.message : ''));
    if (!j) throw new Error('non-JSON response');
    return j;
  } finally { if (timer) clearTimeout(timer); }
}

function parseVerdict(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return { view: 'WAIT', confidence: 30, reason: 'No clear JSON verdict' };
  let j = null;
  try { j = JSON.parse(m[0]); } catch (e) { return { view: 'WAIT', confidence: 30, reason: 'Unreadable verdict' }; }
  const view = String(j.view || j.signal || '').toUpperCase();
  const v = view.includes('BUY') || view.includes('LONG') ? 'BUY' : view.includes('SELL') || view.includes('SHORT') ? 'SELL' : 'WAIT';
  const conf = Math.max(0, Math.min(100, Math.round(Number(j.confidence) || 0)));
  return { view: v, confidence: conf, reason: String(j.reason || '').slice(0, 200) };
}

async function askOne(p, prompt, maxTokens) {
  const maxOut = Math.max(120, Math.min(1600, Number(maxTokens) || 300));
  if (p.kind === 'anthropic') {
    const j = await httpJson(p.base + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': p.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: p.model, max_tokens: maxOut, messages: [{ role: 'user', content: prompt }] })
    });
    const text = (j.content || []).map(c => c.text || '').join(' ');
    return parseVerdict(text);
  }
  if (p.kind === 'gemini') {
    const j = await httpJson(p.base + '/v1beta/models/' + encodeURIComponent(p.model) + ':generateContent?key=' + encodeURIComponent(p.key), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: maxOut } })
    });
    const text = ((j.candidates || [])[0] || {}).content && (j.candidates[0].content.parts || []).map(x => x.text || '').join(' ');
    return parseVerdict(text);
  }
  const base = String(p.base || '').replace(/\/$/, '');
  if (!base) throw new Error('missing base URL');
  const messages = [{ role: 'user', content: prompt }];
  const model = String(p.model || '');
  const reasoning = /^(o1|o3|o4)/i.test(model);
  const body = reasoning
    ? { model, max_completion_tokens: maxOut, messages }
    : { model, temperature: 0.2, max_tokens: maxOut, messages };
  let j;
  try {
    j = await httpJson(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + p.key },
      body: JSON.stringify(body)
    });
  } catch (e) {
    // Some reasoning models reject temperature / max_tokens — retry with the simple shape.
    const msg = String(e && e.message || '');
    if (!/HTTP 400/.test(msg) || !/temperature|max_tokens|max_completion|unsupported/i.test(msg)) throw e;
    j = await httpJson(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + p.key },
      body: JSON.stringify({ model, max_completion_tokens: maxOut, messages })
    });
  }
  const text = (((j.choices || [])[0] || {}).message || {}).content || '';
  return parseVerdict(text);
}

/* AI REPUTATION: each provider's weight comes from how often its past votes
   were right (data/learning.json stats.aiStats). 50% right = 1.0, 70% = 1.12,
   30% = 0.88; fewer than 5 closed votes = 1.0. */
function aiWeights() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'learning.json'), 'utf8'));
    const st = (j && j.stats && j.stats.aiStats) || {};
    const out = {};
    Object.keys(st).forEach(k => { const w = Number(st[k] && st[k].weight); if (w > 0) out[k] = Math.max(0.6, Math.min(1.4, w)); });
    return out;
  } catch (e) { return {}; }
}

async function consensus(ctx) {
  const list = providerList();
  if (!list.length) {
    return {
      ok: true, available: false, providers: [], consensus: null,
      note: 'No AI provider keys are configured on the server, so no AI can be asked. Add keys on the AI setup page (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Sarvam, xAI Grok, OpenRouter, Groq, Together) to enable this panel.'
    };
  }
  const prompt = promptFor(ctx);
  const W = aiWeights();
  const settled = await Promise.allSettled(list.map(async p => {
    const v = await askOne(p, prompt);
    return { id: p.id, name: p.name, model: p.model, ok: true, view: v.view, confidence: v.confidence, reason: v.reason };
  }));
  const providers = settled.map((r, i) => r.status === 'fulfilled'
    ? Object.assign({ weight: W[String(list[i].id).split(':')[0]] || 1 }, r.value)
    : { id: list[i].id, name: list[i].name, model: list[i].model, ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) });
  const good = providers.filter(p => p.ok);
  const counts = { BUY: 0, SELL: 0, WAIT: 0 };
  let confSum = 0, wSum = 0;
  good.forEach(p => { const w = Number(p.weight) || 1; counts[p.view] += w; confSum += p.confidence * w; wSum += w; });
  const view = counts.BUY === counts.SELL ? 'WAIT' : counts.BUY > counts.SELL ? 'BUY' : 'SELL';
  return {
    ok: true, available: true,
    providers,
    consensus: good.length ? {
      view, confidence: wSum ? Math.round(confSum / wSum) : 0, votes: counts, asked: good.length,
      note: view === 'WAIT' ? 'The AIs are split or unsure.' : Math.round(counts[view] * 10) / 10 + ' of ' + good.length + ' AIs lean ' + view + ' (accuracy-weighted).'
    } : null,
    note: 'AI opinions only. No guarantee of profit. The stop-loss and daily loss limit always win.'
  };
}

/* used by auto-pilot: the AIs must confirm the direction before a trade */
async function tradeGate(pick) {
  if (!providerList().length) return { ok: true, note: 'no AI keys', votes: [] };
  const r = await consensus({
    symbol: pick.symbol, exchange: pick.exchange, price: pick.price,
    decision: pick.decision, regime: pick.regime,
    score: pick.ai && pick.ai.score, confidence: pick.ai && pick.ai.confidence,
    vish: pick.ai && pick.ai.vishwajeet ? pick.ai.vishwajeet.signal + ' (' + pick.ai.vishwajeet.score + ')' : 'n/a',
    entry: pick.levels && pick.levels.entry, stop: pick.levels && pick.levels.stop, t1: pick.levels && pick.levels.t1,
    winRate: pick.backtest && pick.backtest.winRate, pf: pick.backtest && pick.backtest.profitFactor
  });
  const c = r.consensus;
  const votes = (r.providers || []).filter(p => p.ok).map(p => ({ id: p.id, name: p.name, view: p.view, confidence: p.confidence, weight: p.weight || 1 }));
  const detail = (r.providers || []).filter(p => p.ok)
    .map(p => p.name.replace('Anthropic ', '').replace('OpenAI ', '').replace('Google ', '') + ' ' + p.view + ' ' + p.confidence + '%')
    .join(' · ').slice(0, 400);
  if (!c) return { ok: true, note: r.note, detail, votes };
  const want = pick.decision === 'LONG' ? 'BUY' : 'SELL';
  const opposite = (want === 'BUY' && c.view === 'SELL') || (want === 'SELL' && c.view === 'BUY');
  // The AIs must actually confirm the trade direction before the engine buys:
  // opposite view, a clear WAIT, or a different view with high confidence blocks it.
  if (opposite && c.confidence >= 55) return { ok: false, note: 'AI consensus is ' + c.view + ' ' + c.confidence + '% against ' + pick.decision, detail, votes };
  if (c.view === 'WAIT' && c.confidence >= 55) return { ok: false, note: 'AIs are not convinced (WAIT ' + c.confidence + '%) — skipping this trade', detail, votes };
  if (c.view !== want && c.confidence >= 60) return { ok: false, note: 'AI consensus ' + c.view + ' ' + c.confidence + '% does not confirm ' + pick.decision, detail, votes };
  // STRICT CONFIRMATION: at least one AI must actually confirm the direction.
  if (!votes.some(v => v.view === want)) return { ok: false, note: 'Koi AI is trade ko confirm nahi kar raha (sab WAIT ya opposite) — skipping ' + pick.decision, detail, votes };
  return { ok: true, note: 'AI consensus ' + c.view + ' ' + c.confidence + '%', detail, votes };
}

/* Test one saved provider with a tiny question (used by the AI setup page). */
async function testProvider(id) {
  const list = providerList();
  const p = list.find(x => x.id === id) || list.find(x => x.baseId === id);
  if (!p) throw new Error('No key saved for ' + (NAMES[id] || id));
  const prompt = 'Reply with ONE short JSON object only, no markdown: {"view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 80 chars"}. Question: is NIFTY 50 likely to go up, down or sideways today? Never claim guaranteed profit.';
  const v = await askOne(p, prompt, 200);
  return { ok: true, id, name: p.name, model: p.model, view: v.view, confidence: v.confidence, reason: v.reason };
}

/* --------------------------------------------------------------------
   ALL-AI SEARCH: one question to every configured AI about today's
   shortlist (stocks / options / crypto). Each AI picks its best idea and
   gives a BUY / SELL / WAIT verdict on every candidate. Opinions only —
   never a guarantee, and never bigger than the stop-loss / daily loss cap.
   -------------------------------------------------------------------- */
function lineFor(c, i) {
  const lv = c.levels || {};
  const bits = [
    (i + 1) + ') [' + (c.kind === 'CRYPTO' ? 'CRYPTO SPOT' : 'STOCK' + (c.optionable ? '/OPTION' : '')) + '] ' + c.symbol + (c.name ? ' (' + c.name + ')' : '') + ' · ' + c.exchange,
    'engine view: ' + (c.decision === 'LONG' ? 'UP / BUY' : 'DOWN / SELL') + ' · quant confidence ' + c.conf + '%',
    'price ' + c.price + (c.changePct != null ? ' (' + (c.changePct > 0 ? '+' : '') + c.changePct + '% today)' : ''),
    'entry ' + lv.entry + ' · stop ' + lv.stop + ' · target1 ' + lv.t1 + ' · target2 ' + lv.t2,
    c.regime ? 'regime ' + c.regime : '',
    c.context && c.context.length ? c.context.join(' | ') : ''
  ];
  return bits.filter(Boolean).join(' · ');
}

function promptForSearch(cands, market) {
  const lines = cands.map(lineFor);
  return [
    'You are a top-tier quantitative trader and risk manager for Indian markets (NSE/BSE stocks, stock options, crypto spot).',
    'Below is today\'s real shortlist from our scan engine (latest prices, indicators, news, sector, market regime).',
    market ? 'Market context: ' + market : '',
    lessonsLine(),
    lines.join('\n'),
    'Task: pick the BEST opportunity for today from this list. Then give your verdict on EVERY candidate.',
    'view = direction you expect: "BUY" (go up / long), "SELL" (go down / short) or "WAIT" (not clear).',
    'Answer with ONE JSON object only, no markdown:',
    '{"best":"<SYMBOL from the list>","confidence":0-100,"reason":"max 160 chars","verdicts":[{"symbol":"<SYMBOL>","view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 100 chars"}]}',
    'Never claim guaranteed profit or a fixed daily return. If a setup is unclear, say WAIT.'
  ].filter(Boolean).join('\n');
}

function parseSearch(text, symbols) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI did not return JSON');
  let j = null;
  try { j = JSON.parse(m[0]); } catch (e) { throw new Error('AI returned unreadable JSON'); }
  const want = new Map((symbols || []).map(s => [String(s).toUpperCase(), s]));
  const norm = s => { const u = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return want.get(String(s || '').toUpperCase()) || Array.from(want.entries()).find(([k]) => k.replace(/[^A-Z0-9]/g, '') === u)?.[1] || null; };
  const verdicts = [];
  const seen = new Set();
  (Array.isArray(j.verdicts) ? j.verdicts : []).forEach(v => {
    const sym = norm(v && (v.symbol || v.ticker || v.pick));
    if (!sym || seen.has(sym)) return;
    seen.add(sym);
    const view = String((v && (v.view || v.signal || v.decision)) || '').toUpperCase();
    const w = view.includes('BUY') || view.includes('LONG') || view.includes('UP') ? 'BUY' : view.includes('SELL') || view.includes('SHORT') || view.includes('DOWN') ? 'SELL' : 'WAIT';
    verdicts.push({ symbol: sym, view: w, confidence: Math.max(0, Math.min(100, Math.round(Number(v.confidence) || 0))), reason: String((v && v.reason) || '').slice(0, 140) });
  });
  const best = norm(j.best || j.best_symbol || j.top || j.pick);
  return { best, confidence: Math.max(0, Math.min(100, Math.round(Number(j.confidence) || 0))), reason: String(j.reason || '').slice(0, 200), verdicts };
}

async function search(cands, market) {
  const list = cands || [];
  const symbols = list.map(c => c.symbol);
  const clean = list.map(c => ({
    kind: c.kind || 'STOCK', symbol: c.symbol, name: c.name || '', exchange: c.exchange || '',
    price: c.price, decision: c.decision || 'LONG', conf: Number(c.conf) || 0,
    changePct: c.changePct == null ? null : c.changePct, regime: c.regime || '',
    levels: c.levels || {}, context: c.context || [], optionable: !!c.optionable
  }));
  const baseOut = () => ({
    ok: true, at: Date.now(), market: market || '',
    candidates: clean.map((c, i) => Object.assign({}, c, {
      quantRank: i + 1, bestVotes: 0, votes: [], consensus: null, aiScore: c.conf, aiAgree: null
    }))
  });
  const providersAvail = providerList();
  if (!providersAvail.length) {
    const out = baseOut();
    out.available = false;
    out.providers = [];
    out.best = out.candidates[0] || null;
    out.bestSource = 'quant';
    out.note = 'No AI provider keys are configured, so only the built-in quant engine ranked this list. Add keys on the AI setup page (OpenRouter gives GPT-6.3 Astra, Claude Fable 5.2 / Opus 5.5, Gemini 4 Neon / Carbon, Grok and Llama with ONE key).';
    return out;
  }
  const prompt = promptForSearch(clean, market);
  const settled = await Promise.allSettled(providersAvail.map(async p => {
    const text = await askRaw(p, prompt, 1100);
    const r = parseSearch(text, symbols);
    return { id: p.id, name: p.name, model: p.model, ok: true, best: r.best, confidence: r.confidence, reason: r.reason, verdicts: r.verdicts };
  }));
  const providers = settled.map((r, i) => r.status === 'fulfilled'
    ? r.value
    : { id: providersAvail[i].id, name: providersAvail[i].name, model: providersAvail[i].model, ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) });
  const good = providers.filter(p => p.ok);
  const out = baseOut();
  out.available = good.length > 0;
  out.providers = providers.map(p => p.ok
    ? { id: p.id, name: p.name, model: p.model, ok: true, best: p.best || null, confidence: p.confidence, reason: p.reason, verdicts: (p.verdicts || []).length }
    : p);
  const providerVerdicts = {};
  providers.forEach(p => { if (p.ok) providerVerdicts[p.id] = p.verdicts || []; });
  const W = aiWeights();
  out.candidates.forEach(c => {
    const votes = [];
    good.forEach(p => {
      const v = (providerVerdicts[p.id] || []).find(x => x.symbol === c.symbol);
      if (v) votes.push({ id: p.id, name: p.name, model: p.model, view: v.view, confidence: v.confidence, reason: v.reason, best: p.best === c.symbol, weight: W[String(p.id).split(':')[0]] || 1 });
    });
    c.votes = votes;
    const counts = { BUY: 0, SELL: 0, WAIT: 0 }; let confSum = 0, wSum = 0;
    votes.forEach(v => { const w = Number(v.weight) || 1; counts[v.view] = (counts[v.view] || 0) + w; confSum += v.confidence * w; wSum += w; });
    const n = votes.length;
    const view = counts.BUY === counts.SELL ? 'WAIT' : counts.BUY > counts.SELL ? 'BUY' : 'SELL';
    c.consensus = n ? { view, confidence: wSum ? Math.round(confSum / wSum) : 0, votes: counts, asked: n } : null;
    const want = c.decision === 'LONG' ? 'BUY' : 'SELL';
    const opp = c.decision === 'LONG' ? 'SELL' : 'BUY';
    c.aiAgree = n ? (view === want ? true : view === opp ? false : null) : null;
    c.bestVotes = Math.round(good.reduce((s, p) => s + (p.best === c.symbol ? (W[String(p.id).split(':')[0]] || 1) : 0), 0) * 10) / 10;
    let score = c.conf;
    if (n) {
      const cc = c.consensus.confidence;
      score += view === want ? cc * 0.30 : view === opp ? -cc * 0.35 : 0;
    }
    score += c.bestVotes * 8;
    c.aiScore = Math.round(score * 10) / 10;
    c.consensus.note = !n ? 'No AI gave a verdict for this one.'
      : view === 'WAIT' ? 'AIs are split or unsure.'
      : Math.round(counts[view] * 10) / 10 + ' of ' + n + ' AIs lean ' + view + ' (accuracy-weighted).';
  });
  out.candidates.sort((a, b) => b.aiScore - a.aiScore);
  out.candidates.forEach((c, i) => { c.rank = i + 1; });
  out.best = good.length ? out.candidates[0] : (out.candidates.find(c => c.quantRank === 1) || out.candidates[0] || null);
  out.bestSource = good.length ? 'ai+quant' : 'quant';
  if (out.best) {
    const votesForBest = out.best.votes.length;
    out.summary = out.best.symbol + ' · ' + (out.best.decision === 'LONG' ? 'LONG (up)' : 'SHORT (down)') + ' · ' + out.best.conf + '% quant' +
      (votesForBest ? ' · AI ' + (out.best.consensus ? out.best.consensus.view + ' ' + out.best.consensus.confidence + '%' : 'no verdict') + ' · ' + out.best.bestVotes + ' AI best vote(s)' : '');
  }
  out.note = good.length
    ? good.length + ' AI voter' + (good.length > 1 ? 's' : '') + ' answered (' + good.map(p => p.name).join(', ') + '). Plain-English opinion only — no guarantee of profit; the stop-loss and daily loss cap always win.'
    : 'Every AI call failed — check the key/model on the AI setup page. The built-in quant engine ranked the list instead.';
  return out;
}

/* Like askOne but returns the raw text (search needs the full JSON list). */
async function askRaw(p, prompt, maxTokens) {
  const maxOut = Math.max(200, Math.min(2400, Number(maxTokens) || 900));
  if (p.kind === 'anthropic') {
    const j = await httpJson(p.base + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': p.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: p.model, max_tokens: maxOut, messages: [{ role: 'user', content: prompt }] })
    });
    return (j.content || []).map(c => c.text || '').join(' ');
  }
  if (p.kind === 'gemini') {
    const j = await httpJson(p.base + '/v1beta/models/' + encodeURIComponent(p.model) + ':generateContent?key=' + encodeURIComponent(p.key), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: maxOut } })
    });
    return (((j.candidates || [])[0] || {}).content && (j.candidates[0].content.parts || []).map(x => x.text || '').join(' ')) || '';
  }
  const base = String(p.base || '').replace(/\/$/, '');
  if (!base) throw new Error('missing base URL');
  const messages = [{ role: 'user', content: prompt }];
  const model = String(p.model || '');
  const reasoning = /^(o1|o3|o4)/i.test(model);
  const body = reasoning
    ? { model, max_completion_tokens: maxOut, messages }
    : { model, temperature: 0.2, max_tokens: maxOut, messages };
  let j;
  try {
    j = await httpJson(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + p.key },
      body: JSON.stringify(body)
    });
  } catch (e) {
    const msg = String(e && e.message || '');
    if (!/HTTP 400/.test(msg) || !/temperature|max_tokens|max_completion|unsupported/i.test(msg)) throw e;
    j = await httpJson(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + p.key },
      body: JSON.stringify({ model, max_completion_tokens: maxOut, messages })
    });
  }
  return (((j.choices || [])[0] || {}).message || {}).content || '';
}

/* Daily self-review: ask the first configured AI for a short plain-text review. */
async function selfReview(prompt) {
  const list = providerList();
  if (!list.length) return { ok: false, note: 'no AI keys configured' };
  const p = list[0];
  try {
    const text = await askRaw(p, prompt, 500);
    return { ok: true, provider: p.name, model: p.model, text: String(text || '').slice(0, 1200), at: Date.now() };
  } catch (e) { return { ok: false, provider: p.name, error: String((e && e.message) || e).slice(0, 200), at: Date.now() }; }
}

/* SELF-UPDATE: ask each configured provider for its live model list and move
   to the newest model it actually offers. Only the model name in data/ai.json
   is changed — keys and base URLs are never touched. */
async function listModels(p) {
  const base = String(p.base || '').replace(/\/$/, '');
  if (!base) return [];
  if (p.kind === 'anthropic') {
    const j = await httpJson(base + '/v1/models?limit=100', { headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' } });
    return (j.data || []).map(x => String(x.id || '')).filter(Boolean);
  }
  if (p.kind === 'gemini') {
    const j = await httpJson(base + '/v1beta/models?key=' + encodeURIComponent(p.key) + '&pageSize=200', {});
    return (j.models || []).map(x => String(x.name || '').replace(/^models\//, '')).filter(Boolean);
  }
  const j = await httpJson(base + '/models', { headers: { Authorization: 'Bearer ' + p.key } });
  return (j.data || []).map(x => String(x.id || '')).filter(Boolean);
}

function pickBestModel(id, current, list) {
  const cur = String(current || '').split(',').map(s => s.trim()).filter(Boolean);
  const presets = PRESETS[id] || [];
  const has = m => list.includes(m);
  const curOk = cur.filter(has);
  if (curOk.length) {
    // Single-model config: if a newer preset (earlier in the preset list) is
    // offered, upgrade to it. Multi-model configs are kept as they are.
    if (cur.length === 1) {
      const idx = presets.indexOf(cur[0]);
      const newer = presets.find((m, i) => has(m) && (idx < 0 || i < idx));
      if (newer && newer !== cur[0]) return { model: newer, changed: true, reason: 'newer preset model available' };
    }
    return { model: cur.join(', '), changed: false, reason: 'current model still available' };
  }
  // Current model is gone — pick the first preset that exists, else a heuristic best.
  const presetOk = presets.find(has);
  if (presetOk) return { model: presetOk, changed: true, reason: 'current model not listed — switched to available preset' };
  const bad = /embed|tts|whisper|audio|image|dall|realtime|moderation|transcribe|guard|safety/i;
  const good = list.filter(m => !bad.test(m));
  const rank = m => {
    let s = 0;
    if (/gpt-6|gpt-5|o[34]|claude|gemini-[4-9]|grok-[4-9]|llama-[4-9]|deepseek-(v[3-9]|r[2-9]|chat)/i.test(m)) s += 10;
    if (/latest|pro|opus|sonnet|max|ultra|astra|neon|carbon/i.test(m)) s += 3;
    if (/mini|nano|flash-lite|small|tiny|lite/i.test(m)) s -= 4;
    return s;
  };
  const best = good.slice().sort((a, b) => rank(b) - rank(a) || a.localeCompare(b))[0];
  if (best) return { model: best, changed: true, reason: 'current model not listed — picked best available' };
  return { model: cur.join(', '), changed: false, reason: 'model list empty' };
}

async function autoUpgradeModels() {
  const f = fileCfg();
  const changes = [];
  const ids = Object.keys(f).filter(id => KNOWN.includes(id) && f[id] && f[id].key);
  for (const id of ids) {
    const p = providerList().find(x => x.id === id || x.baseId === id);
    if (!p) continue;
    try {
      const list = await listModels(p);
      if (!list.length) { changes.push({ id, ok: false, note: 'empty model list' }); continue; }
      const cur = f[id].model || p.model || '';
      const pick = pickBestModel(id, cur, list);
      if (pick.changed && pick.model) {
        f[id].model = pick.model;
        changes.push({ id, ok: true, from: cur, to: pick.model, reason: pick.reason, count: list.length });
      } else {
        changes.push({ id, ok: true, from: cur, to: cur, reason: pick.reason, count: list.length });
      }
    } catch (e) {
      changes.push({ id, ok: false, note: String((e && e.message) || e).slice(0, 120) });
    }
  }
  const changed = changes.filter(c => c.ok && c.from !== c.to);
  if (changed.length) {
    fs.mkdirSync(path.dirname(AI_PATH), { recursive: true });
    fs.writeFileSync(AI_PATH, JSON.stringify(f, null, 2), { mode: 0o600 });
  }
  return { ok: true, checked: ids.length, changed, changes };
}

module.exports = { available, consensus, tradeGate, saveConfig, testProvider, search, PRESETS, selfReview, autoUpgradeModels };
