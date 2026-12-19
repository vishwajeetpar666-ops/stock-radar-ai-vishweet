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
    openai: pick('openai', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'https://api.openai.com/v1', 'gpt-4o'),
    anthropic: pick('anthropic', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'https://api.anthropic.com', 'claude-3-5-sonnet-latest'),
    gemini: pick('gemini', 'GEMINI_API_KEY', 'GEMINI_BASE_URL', 'GEMINI_MODEL', 'https://generativelanguage.googleapis.com', 'gemini-1.5-pro'),
    deepseek: pick('deepseek', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL', 'https://api.deepseek.com/v1', 'deepseek-chat'),
    sarvam: pick('sarvam', 'SARVAM_API_KEY', 'SARVAM_BASE_URL', 'SARVAM_MODEL', 'https://api.sarvam.ai/v1', 'sarvam-m'),
    kisan: pick('kisan', 'KISAN_API_KEY', 'KISAN_BASE_URL', 'KISAN_MODEL', '', 'default'),
    xai: pick('xai', 'XAI_API_KEY', 'XAI_BASE_URL', 'XAI_MODEL', 'https://api.x.ai/v1', 'grok-2-latest'),
    openrouter: pick('openrouter', 'OPENROUTER_API_KEY', 'OPENROUTER_BASE_URL', 'OPENROUTER_MODEL', 'https://openrouter.ai/api/v1', 'openai/gpt-4o'),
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
    { id: 'openrouter', name: 'OpenRouter (many models)', kind: 'openai', ...cfg.openrouter },
    { id: 'groq', name: 'Groq (Llama)', kind: 'openai', ...cfg.groq },
    { id: 'together', name: 'Together AI (Llama)', kind: 'openai', ...cfg.together }
  ];
  return list.filter(p => p.key);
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
  return KNOWN.map(id => {
    const p = providerList().find(x => x.id === id);
    return {
      id: id,
      name: NAMES[id] || id,
      configured: !!p,
      model: p ? p.model : ''
    };
  });
}

function promptFor(ctx) {
  return [
    'You are a careful Indian stock market analyst. Answer with ONE short JSON object only, no markdown.',
    'Context (real data):',
    'symbol: ' + ctx.symbol + ' (' + ctx.exchange + ')',
    'price: ' + ctx.price,
    'strategy decision: ' + ctx.decision,
    'regime: ' + ctx.regime,
    'AI score: ' + ctx.score + ' / confidence ' + ctx.confidence + '%',
    'Vishwajeet indicator: ' + ctx.vish,
    'entry: ' + ctx.entry + ' stop: ' + ctx.stop + ' target1: ' + ctx.t1,
    'backtest win rate: ' + ctx.winRate + '%  profit factor: ' + ctx.pf,
    'Question: for the next 1-3 trading days, is this BUY, SELL or WAIT?',
    'JSON shape: {"view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 160 chars"}',
    'Never claim guaranteed profit. If the setup is unclear, say WAIT.'
  ].join('\n');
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

async function askOne(p, prompt) {
  if (p.kind === 'anthropic') {
    const j = await httpJson(p.base + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': p.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: p.model, max_tokens: 300, messages: [{ role: 'user', content: prompt }] })
    });
    const text = (j.content || []).map(c => c.text || '').join(' ');
    return parseVerdict(text);
  }
  if (p.kind === 'gemini') {
    const j = await httpJson(p.base + '/v1beta/models/' + encodeURIComponent(p.model) + ':generateContent?key=' + encodeURIComponent(p.key), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 300 } })
    });
    const text = ((j.candidates || [])[0] || {}).content && (j.candidates[0].content.parts || []).map(x => x.text || '').join(' ');
    return parseVerdict(text);
  }
  const base = String(p.base || '').replace(/\/$/, '');
  if (!base) throw new Error('missing base URL');
  const j = await httpJson(base + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + p.key },
    body: JSON.stringify({ model: p.model, temperature: 0.2, max_tokens: 300, messages: [{ role: 'user', content: prompt }] })
  });
  const text = (((j.choices || [])[0] || {}).message || {}).content || '';
  return parseVerdict(text);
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
  const settled = await Promise.allSettled(list.map(async p => {
    const v = await askOne(p, prompt);
    return { id: p.id, name: p.name, model: p.model, ok: true, view: v.view, confidence: v.confidence, reason: v.reason };
  }));
  const providers = settled.map((r, i) => r.status === 'fulfilled'
    ? r.value
    : { id: list[i].id, name: list[i].name, model: list[i].model, ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) });
  const good = providers.filter(p => p.ok);
  const counts = { BUY: 0, SELL: 0, WAIT: 0 };
  let confSum = 0;
  good.forEach(p => { counts[p.view]++; confSum += p.confidence; });
  const view = counts.BUY === counts.SELL ? 'WAIT' : counts.BUY > counts.SELL ? 'BUY' : 'SELL';
  return {
    ok: true, available: true,
    providers,
    consensus: good.length ? {
      view, confidence: Math.round(confSum / good.length), votes: counts, asked: good.length,
      note: view === 'WAIT' ? 'The AIs are split or unsure.' : counts[view] + ' of ' + good.length + ' AIs lean ' + view + '.'
    } : null,
    note: 'AI opinions only. No guarantee of profit. The stop-loss and daily loss limit always win.'
  };
}

/* used by auto-pilot: blocks only when the AIs clearly disagree */
async function tradeGate(pick) {
  if (!providerList().length) return { ok: true, note: 'no AI keys' };
  const r = await consensus({
    symbol: pick.symbol, exchange: pick.exchange, price: pick.price,
    decision: pick.decision, regime: pick.regime,
    score: pick.ai && pick.ai.score, confidence: pick.ai && pick.ai.confidence,
    vish: pick.ai && pick.ai.vishwajeet ? pick.ai.vishwajeet.signal + ' (' + pick.ai.vishwajeet.score + ')' : 'n/a',
    entry: pick.levels && pick.levels.entry, stop: pick.levels && pick.levels.stop, t1: pick.levels && pick.levels.t1,
    winRate: pick.backtest && pick.backtest.winRate, pf: pick.backtest && pick.backtest.profitFactor
  });
  const c = r.consensus;
  const detail = (r.providers || []).filter(p => p.ok)
    .map(p => p.name.replace('Anthropic ', '').replace('OpenAI ', '').replace('Google ', '') + ' ' + p.view + ' ' + p.confidence + '%')
    .join(' · ').slice(0, 400);
  if (!c) return { ok: true, note: r.note, detail };
  const opposite = (pick.decision === 'LONG' && c.view === 'SELL') || (pick.decision === 'SHORT' && c.view === 'BUY');
  if (opposite && c.confidence >= 60) return { ok: false, note: 'AI consensus is ' + c.view + ' ' + c.confidence + '% against ' + pick.decision, detail };
  return { ok: true, note: 'AI consensus ' + c.view + ' ' + c.confidence + '%', detail };
}

/* Test one saved provider with a tiny question (used by the AI setup page). */
async function testProvider(id) {
  const p = providerList().find(x => x.id === id);
  if (!p) throw new Error('No key saved for ' + (NAMES[id] || id));
  const prompt = 'Reply with ONE short JSON object only, no markdown: {"view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 80 chars"}. Question: is NIFTY 50 likely to go up, down or sideways today? Never claim guaranteed profit.';
  const v = await askOne(p, prompt);
  return { ok: true, id, name: p.name, model: p.model, view: v.view, confidence: v.confidence, reason: v.reason };
}

module.exports = { available, consensus, tradeGate, saveConfig, testProvider };
