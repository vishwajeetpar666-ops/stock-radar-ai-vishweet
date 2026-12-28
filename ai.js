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
const KNOWN = ['openai', 'anthropic', 'gemini', 'deepseek', 'sarvam', 'kisan', 'xai', 'openrouter', 'groq', 'together', 'perplexity', 'mistral', 'qwen', 'cerebras', 'sambanova', 'huggingface', 'github', 'cohere', 'fireworks', 'pollinations'];
const NAMES = {
  openai: 'OpenAI GPT', anthropic: 'Anthropic Claude', gemini: 'Google Gemini', deepseek: 'DeepSeek',
  sarvam: 'Sarvam AI', kisan: 'Kisan AI', xai: 'xAI Grok', openrouter: 'OpenRouter (many models)',
  groq: 'Groq (Llama)', together: 'Together AI (Llama)', perplexity: 'Perplexity', mistral: 'Mistral AI', qwen: 'Alibaba Qwen',
  cerebras: 'Cerebras (Llama/Qwen)', sambanova: 'SambaNova (Llama/DeepSeek)', huggingface: 'Hugging Face (many models)',
  github: 'GitHub Models (OpenAI/Llama)', cohere: 'Cohere (Command)', fireworks: 'Fireworks AI (Llama/DeepSeek)',
  pollinations: 'Pollinations (free, no key needed)'
};

/* Friendly family names shown in the AI SABHA roster and debate (brand + model). */
const BRAND = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google', deepseek: 'DeepSeek',
  sarvam: 'Sarvam AI', kisan: 'Kisan AI', xai: 'xAI', openrouter: 'OpenRouter',
  groq: 'Groq', together: 'Together AI', perplexity: 'Perplexity', mistral: 'Mistral AI', qwen: 'Qwen',
  cerebras: 'Cerebras', sambanova: 'SambaNova', huggingface: 'Hugging Face', github: 'GitHub Models', cohere: 'Cohere', fireworks: 'Fireworks AI', pollinations: 'Pollinations'
};
const MODEL_LABEL = {
  'gpt-6.3-astra': 'GPT-6.3 Astra', 'gpt-4o': 'GPT-4o', 'o1': 'o1',
  'claude-fable-5-2': 'Claude Fable 5.2', 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-opus-5-6': 'Claude Opus 5.6',
  'claude-3-5-sonnet-latest': 'Claude 3.5 Sonnet',
  'gemini-4-neon': 'Gemini 4 Neon', 'gemini-4-carbon': 'Gemini 4 Carbon', 'gemini-1.5-pro': 'Gemini 1.5 Pro',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'grok-4.7': 'Grok 4.7', 'grok-4.20': 'Grok 4.20', 'grok-2-latest': 'Grok 2',
  'deepseek-chat': 'DeepSeek Chat', 'deepseek-reasoner': 'DeepSeek Reasoner',
  'sarvam-m': 'Sarvam M',
  'llama-3.3-70b-versatile': 'Llama 3.3 70B',
  'meta-llama/llama-3.1-70b-instruct': 'Llama 3.1 70B',
  'meta-llama/meta-llama-3.1-70b-instruct-turbo': 'Llama 3.1 70B Turbo',
  'sonar-pro': 'Sonar Pro', 'sonar': 'Sonar',
  'mistral-large-latest': 'Mistral Large', 'mistral-medium-latest': 'Mistral Medium', 'mistral-small-latest': 'Mistral Small',
  'qwen-max': 'Qwen Max', 'qwen-plus': 'Qwen Plus', 'qwen-turbo': 'Qwen Turbo'
};
function prettyModel(m) {
  const raw = String(m || '').trim();
  if (!raw) return '';
  if (MODEL_LABEL[raw]) return MODEL_LABEL[raw];
  if (MODEL_LABEL[raw.toLowerCase()]) return MODEL_LABEL[raw.toLowerCase()];
  const base = raw.split('/').pop();
  if (MODEL_LABEL[base]) return MODEL_LABEL[base];
  return base.replace(/[-_]/g, ' ').replace(/\b([a-z])/g, c => c.toUpperCase()).slice(0, 40);
}
function vendorOf(model) {
  const p = String(model || '').split('/')[0].toLowerCase();
  return ({ openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'x-ai': 'xAI', 'meta-llama': 'Meta', deepseek: 'DeepSeek', mistralai: 'Mistral AI', qwen: 'Qwen', alibaba: 'Qwen' })[p] || '';
}
function friendlyName(id, model) {
  const brand = BRAND[id] || id;
  const raw = String(model || '');
  if (id === 'kisan' && (!raw || raw === 'default')) return brand;
  const pm = prettyModel(raw);
  if (!pm) return brand;
  if (id === 'openrouter') {
    const v = vendorOf(raw);
    return brand + ' · ' + (v ? v + ' ' : '') + pm;
  }
  if (pm.toLowerCase().startsWith(brand.toLowerCase().split(' ')[0])) return pm;
  return brand + ' ' + pm;
}

/* Model IDs checked on the official pages (Dec 2026).
   In the Model box you may type ONE model or several separated by commas —
   each model is asked separately and counts as its own AI voter.
   Example for OpenRouter (one key, many models):
   openai/gpt-6.3-astra, anthropic/claude-fable-5.2, anthropic/claude-opus-5.5,
   google/gemini-4-neon, google/gemini-4-carbon, x-ai/grok-4.7, meta-llama/llama-3.1-70b-instruct */
const PRESETS = {
  openai: ['gpt-6.3-astra', 'gpt-4o', 'o1', 'gpt-6.3-astra, gpt-4o'],
  anthropic: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-3-5-sonnet-latest', 'claude-fable-5-2, claude-opus-5-5'],
  gemini: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-1.5-pro', 'gemini-4-neon, gemini-4-carbon'],
  xai: ['grok-4.7', 'grok-4.20', 'grok-2-latest', 'grok-4.7, grok-4.20'],
  openrouter: [
    'openai/gpt-6.3-astra', 'anthropic/claude-fable-5.2', 'anthropic/claude-opus-5.5',
    'google/gemini-4-neon', 'google/gemini-4-carbon', 'x-ai/grok-4.7',
    'meta-llama/llama-3.1-70b-instruct', 'openai/gpt-4o'
  ],
  groq: ['llama-3.3-70b-versatile'],
  together: ['meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo'],
  perplexity: ['sonar-pro', 'sonar', 'sonar-pro, sonar'],
  mistral: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'mistral-large-latest, mistral-medium-latest'],
  qwen: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-max, qwen-plus'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-chat, deepseek-reasoner'],
  sarvam: ['sarvam-m'],
  kisan: [],
  cerebras: ['llama-3.3-70b', 'llama3.1-8b', 'qwen-3-32b', 'gpt-oss-120b', 'llama-3.3-70b, qwen-3-32b'],
  sambanova: ['Meta-Llama-3.3-70B-Instruct', 'DeepSeek-R1', 'Qwen2.5-72B-Instruct', 'Meta-Llama-3.3-70B-Instruct, DeepSeek-R1'],
  huggingface: ['meta-llama/Llama-3.1-8B-Instruct', 'Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
  github: ['openai/gpt-4o-mini', 'openai/gpt-4o', 'meta/Llama-3.3-70B-Instruct', 'openai/gpt-4o-mini, meta/Llama-3.3-70B-Instruct'],
  cohere: ['command-r-plus', 'command-r', 'command-a-03-2025', 'command-r-plus, command-r'],
  fireworks: ['accounts/fireworks/models/llama-v3p3-70b-instruct', 'accounts/fireworks/models/deepseek-v3'],
  pollinations: ['openai-fast']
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
    together: pick('together', 'TOGETHER_API_KEY', 'TOGETHER_BASE_URL', 'TOGETHER_MODEL', 'https://api.together.xyz/v1', 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo'),
    perplexity: pick('perplexity', 'PERPLEXITY_API_KEY', 'PERPLEXITY_BASE_URL', 'PERPLEXITY_MODEL', 'https://api.perplexity.ai', 'sonar-pro'),
    mistral: pick('mistral', 'MISTRAL_API_KEY', 'MISTRAL_BASE_URL', 'MISTRAL_MODEL', 'https://api.mistral.ai/v1', 'mistral-large-latest'),
    qwen: pick('qwen', 'QWEN_API_KEY', 'QWEN_BASE_URL', 'QWEN_MODEL', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'qwen-plus'),
    cerebras: pick('cerebras', 'CEREBRAS_API_KEY', 'CEREBRAS_BASE_URL', 'CEREBRAS_MODEL', 'https://api.cerebras.ai/v1', 'llama-3.3-70b'),
    sambanova: pick('sambanova', 'SAMBANOVA_API_KEY', 'SAMBANOVA_BASE_URL', 'SAMBANOVA_MODEL', 'https://api.sambanova.ai/v1', 'Meta-Llama-3.3-70B-Instruct'),
    huggingface: pick('huggingface', 'HUGGINGFACE_API_KEY', 'HUGGINGFACE_BASE_URL', 'HUGGINGFACE_MODEL', 'https://router.huggingface.co/v1', 'meta-llama/Llama-3.1-8B-Instruct'),
    github: pick('github', 'GITHUB_MODELS_TOKEN', 'GITHUB_MODELS_BASE_URL', 'GITHUB_MODELS_MODEL', 'https://models.github.ai/inference', 'openai/gpt-4o-mini'),
    cohere: pick('cohere', 'COHERE_API_KEY', 'COHERE_BASE_URL', 'COHERE_MODEL', 'https://api.cohere.ai/compatibility/v1', 'command-r-plus'),
    fireworks: pick('fireworks', 'FIREWORKS_API_KEY', 'FIREWORKS_BASE_URL', 'FIREWORKS_MODEL', 'https://api.fireworks.ai/inference/v1', 'accounts/fireworks/models/llama-v3p3-70b-instruct'),
    pollinations: pick('pollinations', 'POLLINATIONS_API_KEY', 'POLLINATIONS_BASE_URL', 'POLLINATIONS_MODEL', 'https://text.pollinations.ai/openai', 'openai-fast')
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
    { id: 'together', name: 'Together AI (Llama)', kind: 'openai', ...cfg.together },
    { id: 'perplexity', name: 'Perplexity', kind: 'openai', ...cfg.perplexity },
    { id: 'mistral', name: 'Mistral AI', kind: 'openai', ...cfg.mistral },
    { id: 'qwen', name: 'Alibaba Qwen', kind: 'openai', ...cfg.qwen },
    { id: 'cerebras', name: 'Cerebras (Llama/Qwen)', kind: 'openai', ...cfg.cerebras },
    { id: 'sambanova', name: 'SambaNova (Llama/DeepSeek)', kind: 'openai', ...cfg.sambanova },
    { id: 'huggingface', name: 'Hugging Face (many models)', kind: 'openai', ...cfg.huggingface },
    { id: 'github', name: 'GitHub Models (OpenAI/Llama)', kind: 'openai', ...cfg.github },
    { id: 'cohere', name: 'Cohere (Command)', kind: 'openai', ...cfg.cohere },
    { id: 'fireworks', name: 'Fireworks AI (Llama/DeepSeek)', kind: 'openai', ...cfg.fireworks },
    { id: 'pollinations', name: 'Pollinations (free)', kind: 'openai', ...cfg.pollinations }
  ];
  // One key can ask several models: "modelA, modelB" becomes two voters.
  const out = [];
  list.forEach(p => {
    // Pollinations works without any key (free tier), every other provider needs one.
    if (!p.key && p.id !== 'pollinations') return;
    const baseName = friendlyName(p.id, p.model);
    const models = String(p.model || '').split(',').map(s => s.trim()).filter(Boolean);
    if (models.length <= 1) { out.push(Object.assign({}, p, { name: baseName })); return; }
    models.forEach(m => {
      out.push(Object.assign({}, p, { id: p.id + ':' + m, baseId: p.id, name: friendlyName(p.id, m), model: m }));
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
      if (m) { cur.model = m.slice(0, 120); cur.pinned = true; }
      else { delete cur.model; delete cur.pinned; }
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
      label: mine.length ? mine.map(x => x.name).join(', ') : (NAMES[id] || id),
      configured: !!p,
      model: p ? mine.map(x => x.model).join(', ') : '',
      voters: mine.length,
      votersList: mine.map(x => ({ id: x.id, name: x.name, model: x.model })),
      presets: PRESETS[id] || []
    };
  });
}

/* --------------------------------------------------------------------
   AI BRAIN HEALTH GUARD (v217)
   Every provider call is watched. A provider that fails because of a dead
   key, no credit, an unknown model, a rate limit or a timeout goes into a
   cool-down and is skipped by the next AI round — so a debate is not slowed
   down or spammed by brains that cannot answer right now. After the
   cool-down it is asked again automatically (self-recovery). Nothing is
   hidden: live / cooling state and the real error are exposed to the UI.
   -------------------------------------------------------------------- */
const HEALTH = new Map(); // provider voter id -> { okAt, failAt, fails, kind, label, lastError, until }
function classifyAiError(err) {
  const msg = String((err && err.message) || err || '').slice(0, 240);
  if (/free limit reached|reply every|per network/i.test(msg)) return { kind: 'ratelimit', label: 'free limit', ms: 50000 };
  if (/HTTP 401|invalid.*(api[ _-]?)?key|incorrect api key|unauthorized|authentication/i.test(msg)) return { kind: 'nokey', label: 'key rejected', ms: 60 * 60 * 1000 };
  if (/HTTP 429|rate.?limit|too many requests/i.test(msg)) return { kind: 'ratelimit', label: 'rate limited', ms: 100000 };
  if (/HTTP 402|insufficient balance|insufficient (credit|funds|quota)|credit balance|no credits|payment required|billing/i.test(msg)) return { kind: 'nocredit', label: 'no credit', ms: 60 * 60 * 1000 };
  if (/HTTP 403|forbidden|permission|access denied/i.test(msg)) return { kind: 'nokey', label: 'access denied', ms: 45 * 60 * 1000 };
  if (/HTTP 404|model.*(not found|does not exist|not available|unknown)|no such model|not found/i.test(msg)) return { kind: 'nomodel', label: 'model not found', ms: 30 * 60 * 1000 };
  if (/abort|timed? ?out|timeout|ETIMEDOUT|ECONNRESET|fetch failed|socket/i.test(msg)) return { kind: 'timeout', label: 'timed out', ms: 45000 };
  if (/HTTP 5\d\d|server error|bad gateway|unavailable/i.test(msg)) return { kind: 'server', label: 'server error', ms: 60000 };
  if (/non-JSON|unreadable/i.test(msg)) return { kind: 'badreply', label: 'bad reply', ms: 10 * 60 * 1000 };
  return { kind: 'error', label: 'error', ms: 3 * 60 * 1000 };
}
function healthKey(p) { return String((p && p.id) || ''); }
function healthMark(p, ok, err) {
  const k = healthKey(p); if (!k) return;
  const now = Date.now();
  const cur = HEALTH.get(k) || { okAt: 0, failAt: 0, fails: 0, kind: 'untried', label: 'not asked yet', lastError: '', until: 0 };
  if (ok) { HEALTH.set(k, { okAt: now, failAt: cur.failAt || 0, fails: 0, kind: 'ok', label: 'live', lastError: '', until: 0 }); return; }
  const c = classifyAiError(err);
  HEALTH.set(k, { okAt: cur.okAt || 0, failAt: now, fails: (cur.fails || 0) + 1, kind: c.kind, label: c.label, lastError: String((err && err.message) || err || '').slice(0, 160), until: now + c.ms });
}
function healthState(p) {
  const h = HEALTH.get(healthKey(p)) || { okAt: 0, failAt: 0, fails: 0, kind: 'untried', label: 'not asked yet', lastError: '', until: 0 };
  const now = Date.now();
  const cooling = h.until > now;
  const state = h.kind === 'ok' ? 'live' : h.kind === 'untried' ? 'untried' : cooling ? 'cooling' : 'retry';
  return Object.assign({ id: healthKey(p), name: p.name, model: p.model, state, cooling, retryInSec: cooling ? Math.ceil((h.until - now) / 1000) : 0 }, h);
}
/* Providers that are allowed to be asked right now (skips cooling ones). */
function activeProviders() {
  const now = Date.now();
  return providerList().filter(p => { const h = HEALTH.get(healthKey(p)); return !(h && h.until > now); });
}
function healthSummary() {
  const rows = providerList().map(p => {
    const s = healthState(p);
    return { id: s.id, name: s.name, model: s.model, state: s.state, label: s.label, lastError: s.lastError || '', fails: s.fails || 0, okAt: s.okAt || 0, retryInSec: s.retryInSec || 0 };
  });
  const live = rows.filter(r => r.state === 'live').length;
  const cooling = rows.filter(r => r.state === 'cooling').length;
  return { providers: rows, total: rows.length, live, cooling, untried: rows.length - live - cooling, active: activeProviders().length, at: Date.now() };
}

/* AI LESSONS: short lessons the app writes itself after reviewing closed
   trades (data/ai-lessons.json). They are added to every AI prompt so all
   AIs learn from the app's own past mistakes and wins. */
function aiLessons() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ai-lessons.json'), 'utf8'));
    const l = Array.isArray(j && j.lessons) ? j.lessons : [];
    const out = l.map(x => String((x && x.text) || x || '').trim()).filter(Boolean);
    // v200: the winning idea of the last AI EVOLUTION SABHA is kept as a live
    // lesson too, so every AI sees it in every future prompt.
    try {
      const ev = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ai-evolve.json'), 'utf8'));
      const wl = String((ev && ev.appliedLesson) || '').trim();
      if (wl) out.push(wl);
    } catch (e2) { /* no evolution yet */ }
    return out.slice(-8);
  } catch (e) {
    try {
      const ev = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ai-evolve.json'), 'utf8'));
      const wl = String((ev && ev.appliedLesson) || '').trim();
      return wl ? [wl] : [];
    } catch (e2) { return []; }
  }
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
  if (!m) return { view: 'WAIT', confidence: 30, reason: 'No clear JSON verdict', reply: '' };
  let j = null;
  try { j = JSON.parse(m[0]); } catch (e) { return { view: 'WAIT', confidence: 30, reason: 'Unreadable verdict', reply: '' }; }
  const view = String(j.view || j.signal || '').toUpperCase();
  const v = view.includes('BUY') || view.includes('LONG') ? 'BUY' : view.includes('SELL') || view.includes('SHORT') ? 'SELL' : 'WAIT';
  const conf = Math.max(0, Math.min(100, Math.round(Number(j.confidence) || 0)));
  return {
    view: v, confidence: conf,
    reason: String(j.reason || '').slice(0, 200),
    reply: String(j.reply || j.message || j.to_others || '').slice(0, 180)
  };
}

async function askOneCall(p, prompt, maxTokens) {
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
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: maxOut, thinkingConfig: { thinkingBudget: 0 } } })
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

/* One question to every configured AI at once (parallel). Each caller gets
   its own weighted voter list; a provider that fails is reported, not hidden. */
async function askAll(prompt, maxTokens) {
  const list = activeProviders();
  const W = aiWeights();
  const settled = await Promise.allSettled(list.map(async p => {
    const v = await askOne(p, prompt, maxTokens);
    return { id: p.id, baseId: p.baseId || p.id, name: p.name, model: p.model, ok: true, view: v.view, confidence: v.confidence, reason: v.reason, reply: v.reply || '' };
  }));
  return settled.map((r, i) => {
    const p = list[i];
    const w = W[String(p.id).split(':')[0]] || 1;
    return r.status === 'fulfilled'
      ? Object.assign({ weight: w }, r.value)
      : { id: p.id, baseId: p.baseId || p.id, name: p.name, model: p.model, weight: w, ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) };
  });
}
function tallyVotes(providers) {
  const good = (providers || []).filter(p => p.ok);
  if (!good.length) return null;
  const counts = { BUY: 0, SELL: 0, WAIT: 0 };
  const raw = { BUY: 0, SELL: 0, WAIT: 0 };
  let confSum = 0, wSum = 0;
  good.forEach(p => {
    const w = Number(p.weight) || 1;
    counts[p.view] = (counts[p.view] || 0) + w;
    raw[p.view] = (raw[p.view] || 0) + 1;
    confSum += p.confidence * w; wSum += w;
  });
  const view = counts.BUY === counts.SELL ? 'WAIT' : counts.BUY > counts.SELL ? 'BUY' : 'SELL';
  return {
    view, confidence: wSum ? Math.round(confSum / wSum) : 0, votes: counts, raw, asked: good.length,
    note: view === 'WAIT' ? 'The AIs are split or unsure.' : Math.round(counts[view] * 10) / 10 + ' of ' + good.length + ' AIs lean ' + view + ' (accuracy-weighted).'
  };
}

async function consensus(ctx) {
  const list = providerList();
  if (!list.length) {
    return {
      ok: true, available: false, providers: [], consensus: null,
      note: 'No AI provider keys are configured on the server, so no AI can be asked. Add keys on the AI setup page (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Sarvam, xAI Grok, OpenRouter, Groq, Together, Perplexity, Mistral, Qwen) to enable this panel.'
    };
  }
  const providers = await askAll(promptFor(ctx), 300);
  const good = providers.filter(p => p.ok);
  return {
    ok: true, available: true,
    providers,
    consensus: tallyVotes(providers),
    note: good.length
      ? 'AI opinions only. No guarantee of profit. The stop-loss and daily loss limit always win.'
      : 'All configured AI callers are cooling down after errors (key / credit / rate limit). They are retried automatically — no opinion right now.'
  };
}

/* ROUND 2 of the AI SABHA: every AI reads what the others said, replies to
   them directly (agree / disagree / warn) and may change its view. */
function debatePrompt(basePrompt, round1) {
  const table = (round1 || []).filter(p => p.ok).map(p => '- ' + p.name + ' → ' + p.view + ' ' + p.confidence + '% — ' + (p.reason || '')).join('\n');
  return [
    basePrompt,
    '',
    'ROUND 2 — LIVE COMMITTEE DEBATE. You just heard the other AIs (round 1):',
    table,
    'Talk to them directly: agree, disagree, or warn about a risk they missed. If their argument is stronger, change your view.',
    'Then give your FINAL answer to the same question.',
    'JSON only: {"view":"BUY|SELL|WAIT","confidence":0-100,"reason":"max 160 chars","reply":"max 140 chars — your message to the other AIs"}',
    'Never claim guaranteed profit. The stop-loss and daily loss limit always win.'
  ].join('\n');
}
function lightVote(p) {
  return { id: p.id, name: p.name, ok: !!p.ok, view: p.view || null, confidence: Number(p.confidence) || 0, reason: p.reason || '', reply: p.reply || '', error: p.error || '' };
}

/* Used by auto-pilot: the AIs hold a real committee before a trade.
   Round 1: every AI gives an independent view.
   Round 2 (when 2+ AIs answered): each AI reads the others, replies and gives
   its FINAL view — then the accuracy-weighted consensus is checked strictly.
   The full transcript is returned in `debate` so the app can show it. */
async function tradeGate(pick) {
  if (!providerList().length) return { ok: true, note: 'no AI keys', votes: [], debate: null };
  if (!activeProviders().length) {
    const h = healthSummary();
    return {
      ok: true, votes: [], debate: null,
      note: 'AI brains cooling down after errors (' + h.cooling + '/' + h.total + ') — quant rule applies',
      detail: h.providers.filter(p => p.state === 'cooling').map(p => p.name + ': ' + (p.lastError || p.label)).join(' · ').slice(0, 400)
    };
  }
  const ctx = {
    symbol: pick.symbol, exchange: pick.exchange, price: pick.price,
    decision: pick.decision, regime: pick.regime,
    score: pick.ai && pick.ai.score, confidence: pick.ai && pick.ai.confidence,
    vish: pick.ai && pick.ai.vishwajeet ? pick.ai.vishwajeet.signal + ' (' + pick.ai.vishwajeet.score + ')' : 'n/a',
    entry: pick.levels && pick.levels.entry, stop: pick.levels && pick.levels.stop, t1: pick.levels && pick.levels.t1,
    winRate: pick.backtest && pick.backtest.winRate, pf: pick.backtest && pick.backtest.profitFactor
  };
  const base = promptFor(ctx);
  const round1 = await askAll(base, 300);
  const good1 = round1.filter(p => p.ok);
  const debate = {
    at: Date.now(), symbol: pick.symbol, exchange: pick.exchange, decision: pick.decision,
    rounds: 1, round1: round1.map(lightVote), round2: [], final: [], consensus: null, changed: []
  };
  if (!good1.length) {
    const errs = round1.map(p => p.name + ': ' + (p.error || 'failed'));
    debate.errors = errs;
    return { ok: true, note: 'AI calls failed (gate skipped — quant rule applies)', detail: errs.join(' · ').slice(0, 320), votes: [], debate };
  }
  let final = round1;
  if (good1.length >= 2) {
    debate.rounds = 2;
    const r2 = await askAll(debatePrompt(base, round1), 360);
    debate.round2 = r2.map(lightVote);
    final = round1.map(p => {
      if (!p.ok) return p;
      const hit = r2.find(x => x.id === p.id);
      if (hit && hit.ok) {
        const changed = hit.view !== p.view || Math.abs(hit.confidence - p.confidence) >= 10;
        return Object.assign({}, p, { view: hit.view, confidence: hit.confidence, reason: hit.reason || p.reason, reply: hit.reply || '', changed, r2ok: true });
      }
      return Object.assign({}, p, { reply: '', changed: false, r2ok: false });
    });
  }
  const c = tallyVotes(final);
  const votes = final.filter(p => p.ok).map(p => {
    const r1 = round1.find(x => x.id === p.id) || {};
    return {
      id: p.id, name: p.name, view: p.view, confidence: p.confidence, weight: p.weight || 1,
      reason: p.reason || '', reply: p.reply || '', changed: !!p.changed,
      r1: r1.view || null, r1Confidence: r1.confidence == null ? null : r1.confidence
    };
  });
  debate.final = votes;
  debate.consensus = c;
  debate.changed = votes.filter(v => v.changed).map(v => v.name);
  const detail = votes.map(v => v.name + ' ' + v.view + ' ' + v.confidence + '%').join(' · ').slice(0, 500);
  if (!c) return { ok: true, note: 'AI gate skipped — no usable answer', detail, votes, debate };
  const want = pick.decision === 'LONG' ? 'BUY' : 'SELL';
  const opposite = (want === 'BUY' && c.view === 'SELL') || (want === 'SELL' && c.view === 'BUY');
  // The AIs must actually confirm the trade direction before the engine buys:
  // opposite view, a clear WAIT, or a different view with high confidence blocks it.
  if (opposite && c.confidence >= 55) return { ok: false, note: 'AI consensus is ' + c.view + ' ' + c.confidence + '% against ' + pick.decision, detail, votes, debate };
  if (c.view === 'WAIT' && c.confidence >= 55) return { ok: false, note: 'AIs are not convinced (WAIT ' + c.confidence + '%) — skipping this trade', detail, votes, debate };
  if (c.view !== want && c.confidence >= 60) return { ok: false, note: 'AI consensus ' + c.view + ' ' + c.confidence + '% does not confirm ' + pick.decision, detail, votes, debate };
  // STRICT CONFIRMATION: at least one AI must actually confirm the direction.
  if (!votes.some(v => v.view === want)) return { ok: false, note: 'No AI is confirming this trade (all WAIT or opposite) - skipping ' + pick.decision, detail, votes, debate };
  return { ok: true, note: 'AI consensus ' + c.view + ' ' + c.confidence + '%' + (debate.rounds > 1 ? ' after ' + debate.rounds + ' rounds of AI debate' : ''), detail, votes, debate };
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
  const providersAvail = activeProviders();
  if (!providersAvail.length) {
    const out = baseOut();
    out.available = false;
    out.providers = [];
    out.best = out.candidates[0] || null;
    out.bestSource = 'quant';
    out.note = providerList().length
      ? 'All ' + providerList().length + ' configured AI caller(s) are cooling down after errors (key / credit / rate limit) — the built-in quant engine ranked this list. They are retried automatically.'
      : 'No AI provider keys are configured, so only the built-in quant engine ranked this list. Add keys on the AI setup page (OpenRouter gives GPT-6.3 Astra, Claude Fable 5.2 / Opus 5.5, Gemini 4 Neon / Carbon, Grok and Llama with ONE key).';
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
    if (c.consensus) c.consensus.note = !n ? 'No AI gave a verdict for this one.'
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
async function askRawCall(p, prompt, maxTokens) {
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
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: maxOut, thinkingConfig: { thinkingBudget: 0 } } })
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

/* Health-guarded wrappers: every real provider call passes through here. */
async function askOne(p, prompt, maxTokens) {
  try {
    const v = await askOneCall(p, prompt, maxTokens);
    healthMark(p, true);
    return v;
  } catch (e) { healthMark(p, false, e); throw e; }
}
async function askRaw(p, prompt, maxTokens) {
  try {
    const t = await askRawCall(p, prompt, maxTokens);
    healthMark(p, true);
    return t;
  } catch (e) { healthMark(p, false, e); throw e; }
}

/* --------------------------------------------------------------------
   AI EXIT MANAGER: while a position is open, every configured AI is asked
   whether to HOLD or EXIT now. The mandate is dynamic: book an early 1-2%
   profit when momentum is weakening, or cut a loss early before the hard
   stop is hit. The hard stop-loss, daily loss cap and same-day close rules
   ALWAYS win — an AI can only ask for an EARLIER exit, never more risk.
   -------------------------------------------------------------------- */
function exitPrompt(pos) {
  const c = pos || {};
  const pct = Number(c.pct) || 0, peakPct = Number(c.peakPct) || 0;
  const kindLabel = c.kind === 'CRYPTO' ? 'a crypto spot' : c.kind === 'OPTION' ? 'a stock options (CE/PE long) trade' : 'an Indian stock trade';
  return [
    'You are the exit (trade manager) brain for ' + kindLabel + '. Decide: HOLD or EXIT now.',
    'Position: ' + c.symbol + (c.side ? ' · ' + c.side : '') + ' · entry ' + c.entry + ' · now ' + c.price,
    'Live P&L: ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% · best seen: ' + (peakPct >= 0 ? '+' : '') + peakPct.toFixed(2) + '% · give-back from peak: ' + (Number(c.giveBack) || 0).toFixed(2) + '%',
    'Stop-loss: ' + c.stop + ' · target: ' + c.target + ' · held: ' + (Number(c.heldMin) || 0) + ' min',
    'Momentum / signals now: ' + (c.momentum || 'not available'),
    c.note ? 'Context: ' + c.note : '',
    lessonsLine(),
    'Your mandate: PROTECT CAPITAL. If the trade is up +1% or more and momentum is weakening / fading / candles turning against it, EXIT now to book the 1-2% profit before it disappears. If the trade is losing and momentum is clearly against you, EXIT early to cut the loss before the hard stop. If the move still looks strong, HOLD and let it run toward the target.',
    'EXIT = close the position now. HOLD = keep it open (hard stop, target and trailing rules still apply automatically).',
    'Answer with ONE JSON object only, no markdown: {"action":"EXIT|HOLD","confidence":0-100,"reason":"max 140 chars"}',
    'Never claim guaranteed profit.'
  ].filter(Boolean).join('\n');
}
function parseExitVerdict(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return { action: 'HOLD', confidence: 0, reason: 'No clear JSON answer' };
  let j = null;
  try { j = JSON.parse(m[0]); } catch (e) { return { action: 'HOLD', confidence: 0, reason: 'Unreadable answer' }; }
  const a = String(j.action || j.view || j.decision || '').toUpperCase();
  const action = /EXIT|CLOSE|SELL|BOOK|OUT|CUT/.test(a) ? 'EXIT' : 'HOLD';
  const conf = Math.max(0, Math.min(100, Math.round(Number(j.confidence) || 0)));
  return { action, confidence: conf, reason: String(j.reason || '').slice(0, 200) };
}
async function exitAdvice(pos) {
  const list = activeProviders();
  if (!list.length) {
    return {
      ok: true, available: false, action: 'HOLD', confidence: 0, votes: [],
      note: providerList().length ? 'all AI providers are cooling down after errors (retried automatically)' : 'no AI keys configured'
    };
  }
  const prompt = exitPrompt(pos);
  const W = aiWeights();
  const settled = await Promise.allSettled(list.map(async p => {
    const text = await askRaw(p, prompt, 160);
    const v = parseExitVerdict(text);
    return {
      id: p.id, baseId: p.baseId || p.id, name: p.name, model: p.model, ok: true,
      action: v.action, confidence: v.confidence, reason: v.reason,
      weight: W[String(p.id).split(':')[0]] || 1
    };
  }));
  const votes = settled.map((r, i) => {
    const p = list[i];
    const w = W[String(p.id).split(':')[0]] || 1;
    return r.status === 'fulfilled'
      ? r.value
      : { id: p.id, baseId: p.baseId || p.id, name: p.name, model: p.model, weight: w, ok: false, action: 'HOLD', confidence: 0, reason: '', error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) };
  });
  const good = votes.filter(v => v.ok);
  if (!good.length) {
    return { ok: false, available: true, action: 'HOLD', confidence: 0, votes, note: 'all AI exit calls failed' };
  }
  let exitW = 0, holdW = 0, exitConf = 0, holdConf = 0;
  good.forEach(v => {
    const w = Number(v.weight) || 1;
    if (v.action === 'EXIT') { exitW += w; exitConf += (Number(v.confidence) || 0) * w; }
    else { holdW += w; holdConf += (Number(v.confidence) || 0) * w; }
  });
  const action = exitW > holdW ? 'EXIT' : 'HOLD';
  const confidence = Math.round(action === 'EXIT' ? (exitConf / (exitW || 1)) : (holdConf / (holdW || 1)));
  const backers = good.filter(v => v.action === action).sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0));
  const reason = backers.map(v => v.name + ': ' + (v.reason || action)).slice(0, 2).join(' · ').slice(0, 320);
  return {
    ok: true, available: true, action, confidence, votes,
    exitWeight: Math.round(exitW * 100) / 100, holdWeight: Math.round(holdW * 100) / 100,
    note: backers.length + ' of ' + good.length + ' AIs say ' + action + ' (' + confidence + '% avg confidence)',
    reason
  };
}

/* Ask EVERY configured AI for plain text and return all answers.
   v200: self-review / lessons no longer stop at the first provider — every
   configured AI is asked, and any provider that fails is reported. */
async function askTextAll(prompt, maxTokens) {
  const list = activeProviders();
  if (!list.length) return { ok: false, results: [], asked: 0, answered: 0, note: providerList().length ? 'all AI providers are cooling down after errors' : 'no AI keys configured' };
  const settled = await Promise.allSettled(list.map(async p => {
    const text = String(await askRaw(p, prompt, maxTokens) || '');
    return { p, text };
  }));
  const results = settled.map((r, i) => {
    const p = list[i];
    if (r.status === 'fulfilled') return { id: p.id, name: p.name, model: p.model, ok: true, text: String(r.value.text || '').slice(0, 900) };
    return { id: p.id, name: p.name, model: p.model, ok: false, text: '', error: String((r.reason && r.reason.message) || r.reason).slice(0, 180) };
  });
  const good = results.filter(r => r.ok && r.text.trim());
  return { ok: good.length > 0, results, asked: list.length, answered: good.length };
}

/* Daily self-review: v200 asks EVERY configured AI and combines their answers. */
async function selfReview(prompt) {
  const all = await askTextAll(prompt, 500);
  if (!all.asked) return { ok: false, note: 'no AI keys configured' };
  const good = all.results.filter(r => r.ok && r.text.trim());
  if (!good.length) {
    return {
      ok: false, provider: all.results.map(r => r.name).join(', '),
      error: all.results.map(r => r.name + ': ' + (r.error || 'empty reply')).join('; ').slice(0, 240),
      results: all.results.map(r => ({ name: r.name, ok: false, error: r.error || 'empty reply' })), at: Date.now()
    };
  }
  return {
    ok: true,
    provider: good.map(r => r.name).join(', '),
    model: good.map(r => r.model).join(', '),
    text: good.map(r => r.text.trim()).join('\n').slice(0, 1400),
    results: all.results.map(r => ({ name: r.name, model: r.model, ok: r.ok, text: r.ok ? r.text.slice(0, 400) : '', error: r.error || '' })),
    asked: all.asked, answered: good.length, at: Date.now()
  };
}

/* --------------------------------------------------------------------
   AI EVOLUTION SABHA (v200): the app asks EVERY configured AI for one
   concrete improvement idea (Round 1), shows all ideas to every AI so
   they can discuss and vote for the best one (Round 2), and returns the
   accuracy-weighted winner. The server decides what is safe to apply at
   runtime (safe tuning knobs / lesson) and what must stay as a roadmap
   advisory for the next code deploy. Nothing is guaranteed; safety rules
   (stop-loss, daily loss cap, no leverage/derivatives) are never up for
   a vote and the server rejects unsafe proposals.
   -------------------------------------------------------------------- */
function evolvePrompt(ctx) {
  const c = ctx || {};
  const t = c.tuning || {};
  const st = c.stats || {};
  const recent = Array.isArray(c.recent) ? c.recent.join(', ') : '';
  const lessons = Array.isArray(c.lessons) ? c.lessons.join(' | ') : '';
  const roadmap = Array.isArray(c.roadmap) ? c.roadmap.join(' | ') : '';
  return [
    'You are one of the AI brains inside "Stock Radar", an Indian stock + options + crypto spot trading app that updates itself by asking ALL its AIs for improvement ideas, letting them debate and vote, then auto-applying the winning idea safely at runtime.',
    'Current real state of the app:',
    '- tuning: minConf=' + (Number(t.minConf) || 0) + ' (0=off), trailGive=' + (Number(t.trailGive) || 0.35) + ', atrMin=' + (Number(t.atrMin) || 0.8) + ', stallMin=' + (Number(t.stallMin) || 30) + ', maxAtr=' + (Number(t.maxAtr) || 12),
    '- allowed runtime bounds: minConf 0 or 55-80; trailGive 0.25-0.45; atrMin 0.5-1.5; stallMin 20-60; maxAtr 8-15',
    '- closed trades: ' + (Number(st.n) || 0) + ', win rate ' + (Number(st.winRate) || 0) + '%, avg win ' + (Number(st.avgWin) || 0) + '%, avg loss ' + (Number(st.avgLoss) || 0) + '%',
    recent ? '- recent closed trades: ' + recent.slice(0, 220) : '- recent closed trades: none',
    lessons ? '- current lessons: ' + lessons.slice(0, 260) : '- current lessons: none yet',
    '- crypto auto: ' + (c.cryptoAutoOn ? 'ON' : 'OFF') + (c.cryptoOpen ? ' (a coin is open)' : '') + '; scan universe saved movers: ' + (Number(c.scanUniverse) || 0),
    '- stock desk: ' + (Number(c.openStocks) || 0) + ' open position(s); last scan best: ' + String(c.lastScanBest || 'none') + '; recent scan: ' + String(c.scanNote || 'normal'),
    '- if the desk has been sitting with 0 open positions and a win rate above 55%, a minConf near 80 is starving clean entries — consider lowering minConf toward 55-62 within the allowed bounds (never remove stop-loss, daily cap or other safety rules).',
    roadmap ? '- roadmap already saved (needs next code deploy — do not repeat these): ' + roadmap.slice(0, 240) : '',
    'Before answering, compare this app with world-class trading terminals and apps (TradingView, Zerodha Kite, Upstox, CoinDCX, Robinhood, Thinkorswim) and think about what the OTHER AIs in this council would each propose — pick the idea that would make the biggest real difference to UI/UX clarity or decision intelligence, not a cosmetic tweak.',
    'TASK: propose ONE concrete, useful improvement for the app. It can be:',
    '(a) a runtime-safe parameter change in "params" using any of minConf, trailGive, atrMin, stallMin, maxAtr within the allowed bounds,',
    '(b) a short lesson/rule all AIs should follow (in "lesson"),',
    '(c) a UI/UX improvement that makes the screens simpler, faster and clearer (layout, panels, labels, mobile ergonomics, accessibility) and needs the next code deploy, or',
    '(d) a code-level data/speed/AI-intelligence idea that needs the next code deploy (saved as roadmap, not self-applied; the scheduled release agent implements the winning roadmap items and deploys after tests).',
    'SAFETY RULES — never propose: removing/reducing stop-loss or daily loss cap, leverage/margin/futures/derivatives/options selling for crypto, holding overnight, guaranteeing profits or fixed daily returns, holding client funds, bypassing login or broker safety, trading with login ID/password only.',
    'Answer with ONE JSON object only, no markdown:',
    '{"title":"max 70 chars","area":"confidence|trailing|risk|scan|crypto|ai|ui|ux|speed|data|other","change":"max 200 chars — exact change","why":"max 160 chars","impact":"max 100 chars","risk":"low|medium|high","params":{},"lesson":"max 160 chars optional"}'
  ].join('\n');
}
function evolveRound2Prompt(ctx, proposals) {
  const lines = (proposals || []).map(p => p.pid + ' · by ' + p.by + ' · [' + p.area + '] ' + p.title + ' — ' + p.change + (p.why ? ' (why: ' + p.why + ')' : '') + (p.params && Object.keys(p.params).length ? ' · params: ' + JSON.stringify(p.params) : '') + ' · risk ' + p.risk).join('\n');
  return [
    'ROUND 2 — AI EVOLUTION COMMITTEE. You and the other AIs each proposed one improvement idea for the Stock Radar app. Read every proposal below.',
    lines,
    'Talk to the other AIs directly (agree, disagree, warn about a risk they missed). Compare the proposals against each other and against what world-class trading apps do for UI/UX and decision intelligence. Then vote for the ONE best proposal to adopt now. You may add a short "amend" to improve the winner.',
    'SAFETY: never vote for an idea that removes stop-loss / daily loss cap, adds leverage/futures/derivatives/options selling for crypto, holds overnight, guarantees profit, or bypasses login/safety.',
    'Answer with ONE JSON object only, no markdown:',
    '{"vote":"P#","confidence":0-100,"reply":"max 140 chars — message to the other AIs about the proposals","reason":"max 140 chars","amend":"max 120 chars optional"}'
  ].join('\n');
}
function parseProposal(text) {
  const s = String(text || '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j = null;
  try { j = JSON.parse(m[0]); } catch (e) { return null; }
  if (Array.isArray(j)) j = j[0];
  if (!j || typeof j !== 'object') return null;
  const pick = (...keys) => { for (const k of keys) { if (j[k] !== undefined && j[k] !== null && String(j[k]).trim() !== '') return j[k]; } return ''; };
  const title = String(pick('title', 'name', 'idea', 'improvement') || '').trim().slice(0, 90);
  const change = String(pick('change', 'suggestion', 'action', 'detail', 'description', 'proposal') || '').trim().slice(0, 240);
  if (!title && !change) return null;
  const area = String(pick('area', 'category', 'type', 'field') || 'other').toLowerCase().trim().slice(0, 24) || 'other';
  const riskRaw = String(pick('risk', 'risks') || 'low').toLowerCase();
  const risk = /high|unsafe/.test(riskRaw) ? 'high' : /med/.test(riskRaw) ? 'medium' : 'low';
  const params = (j.params && typeof j.params === 'object' && !Array.isArray(j.params)) ? j.params : {};
  // Some models put the knobs directly at the top level instead of under params.
  ['minConf', 'trailGive', 'atrMin', 'stallMin', 'maxAtr'].forEach(k => { if (params[k] === undefined && j[k] !== undefined && isFinite(Number(j[k]))) params[k] = Number(j[k]); });
  const cleanParams = {};
  Object.keys(params).forEach(k => { if (['minConf', 'trailGive', 'atrMin', 'stallMin', 'maxAtr'].includes(k) && isFinite(Number(params[k]))) cleanParams[k] = Number(params[k]); });
  const unsafeText = [title, change, String(pick('why', 'reason', 'benefit') || ''), String(pick('lesson', 'rule') || '')].join(' ');
  const UNSAFE = /(no|remove|skip|without|disable|bypass|ignore)\s+(the\s+)?(stop[\s-]?loss|daily\s+loss|loss\s+cap|risk\s+limit|safety|login|otp)/i;
  const UNSAFE2 = /\b(leverage|margin\s+trading|futures|derivatives?|option\s+selling|write\s+options|short\s+sell(ing)?\s+crypto|guarantee[ds]?\s+(profit|return|daily)|guaranteed|risk[\s-]?free\s+profit|fixed\s+daily\s+return|martingale|averag(e|ing)\s+down|hold\s+overnight|overnight\s+hold|client\s+funds?|pooled\s+funds?|withdraw\s+client|broker\s+password|api\s+secret|login\s+password|borrow(ed)?\s+money|loan\s+for\s+trading)\b/i;
  const unsafe = UNSAFE.test(unsafeText) || UNSAFE2.test(unsafeText);
  return {
    title: title || change.slice(0, 90), change: change || title,
    why: String(pick('why', 'reason', 'benefit', 'impact_note') || '').trim().slice(0, 200),
    impact: String(pick('impact', 'expected', 'benefit') || '').trim().slice(0, 140),
    area, risk, params: cleanParams,
    lesson: String(pick('lesson', 'rule', 'guidance') || '').trim().slice(0, 200),
    unsafe
  };
}
function parseEvolveVote(text, pids) {
  const raw = String(text || '');
  const m = raw.match(/\{[\s\S]*\}/);
  let j = null;
  try { j = m ? JSON.parse(m[0]) : null; } catch (e) { j = null; }
  const syms = (pids || []).map(p => String(p).toUpperCase());
  const norm = v => {
    const s = String(v == null ? '' : v).trim().toUpperCase();
    if (!s) return null;
    if (syms.includes(s)) return s;
    const mm = s.match(/\bP\s*[-_:]?\s*(\d{1,2})\b/);
    if (mm) { const k = 'P' + Number(mm[1]); if (syms.includes(k)) return k; }
    if (/^\d{1,2}$/.test(s)) { const k = 'P' + Number(s); if (syms.includes(k)) return k; }
    return null;
  };
  let vote = j ? norm(j.vote || j.pick || j.proposal || j.winner || j.pid || j.id) : null;
  if (!vote) { const mm = raw.match(/\bP\s*[-_:]?\s*(\d{1,2})\b/i); if (mm) vote = norm('P' + mm[1]); }
  const confidence = Math.max(0, Math.min(100, Math.round(Number(j && (j.confidence != null ? j.confidence : j.conf)) || (vote ? 60 : 0))));
  return {
    parsed: !!j, vote,
    confidence,
    reply: String((j && (j.reply || j.message || j.to_others || j.comment)) || '').trim().slice(0, 200),
    reason: String((j && (j.reason || j.why)) || '').trim().slice(0, 200),
    amend: String((j && (j.amend || j.improve || j.addition)) || '').trim().slice(0, 160)
  };
}
async function evolve(ctx) {
  const list = activeProviders();
  const at = Date.now();
  if (!list.length) {
    return { ok: true, available: false, at, proposals: [], votes: [], round1: [], round2: [], tally: [], winner: null, note: providerList().length
      ? 'All ' + providerList().length + ' configured AI callers are cooling down after errors (key / credit / rate limit) — nothing was changed. They are retried automatically.'
      : 'No AI keys configured — add keys on /aisetup so every AI can propose, discuss and vote on improvements. Nothing was applied.' };
  }
  const W = aiWeights();
  const weightOf = p => Number(W[String(p.baseId || p.id).split(':')[0]] || W[String(p.id).split(':')[0]] || 1) || 1;
  const basePrompt = evolvePrompt(ctx);
  const r1s = await Promise.allSettled(list.map(async p => ({ p, text: await askRaw(p, basePrompt, 520) })));
  const answered1 = [];
  const round1 = r1s.map((r, i) => {
    const p = list[i];
    if (r.status !== 'fulfilled') return { id: p.id, name: p.name, model: p.model, ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) };
    const prop = parseProposal(r.value.text);
    if (!prop) return { id: p.id, name: p.name, model: p.model, ok: false, error: 'no readable JSON proposal', text: String(r.value.text || '').slice(0, 200) };
    const pid = 'P' + (answered1.length + 1);
    const item = Object.assign({ pid, id: p.id, by: p.name, model: p.model, weight: weightOf(p) }, prop);
    answered1.push(item);
    return { id: p.id, name: p.name, model: p.model, ok: true, pid, title: prop.title, area: prop.area, risk: prop.risk, unsafe: prop.unsafe };
  });
  if (!answered1.length) {
    return { ok: true, available: true, at, asked: list.length, answered: 0, round1, round2: [], proposals: [], votes: [], tally: [], winner: null, note: 'Every AI call failed in round 1 — nothing was changed. Check keys/models on /aisetup.' };
  }
  const pids = answered1.map(p => p.pid);
  const round2Prompt = evolveRound2Prompt(ctx, answered1);
  const r2s = await Promise.allSettled(list.map(async p => ({ p, text: await askRaw(p, round2Prompt, 380) })));
  const round2 = r2s.map((r, i) => {
    const p = list[i];
    const w = weightOf(p);
    if (r.status !== 'fulfilled') return { id: p.id, name: p.name, model: p.model, weight: w, ok: false, vote: null, confidence: 0, reply: '', reason: '', amend: '', parsed: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 160) };
    const v = parseEvolveVote(r.value.text, pids);
    return Object.assign({ id: p.id, name: p.name, model: p.model, weight: w, ok: true }, v);
  });
  const votes = round2.map(v => ({
    id: v.id, name: v.name, model: v.model, weight: v.weight,
    ok: !!(v.ok && v.vote), vote: v.vote || null, confidence: Number(v.confidence) || 0,
    reply: v.reply || '', reason: v.reason || '', amend: v.amend || '', parsed: !!v.parsed,
    error: v.ok ? (v.vote ? '' : 'no valid P# vote') : (v.error || 'failed')
  }));
  const tally = answered1.map(prop => {
    const vs = votes.filter(v => v.ok && v.vote === prop.pid);
    const weight = Math.round(vs.reduce((s, v) => s + (Number(v.weight) || 1), 0) * 100) / 100;
    const confSum = Math.round(vs.reduce((s, v) => s + (Number(v.weight) || 1) * (Number(v.confidence) || 0), 0) * 10) / 10;
    return {
      pid: prop.pid, title: prop.title, by: prop.by, votes: vs.length, rawVotes: vs.length,
      weight, confSum, avgConfidence: vs.length ? Math.round(confSum / Math.max(0.01, weight)) : 0,
      voters: vs.map(v => v.name)
    };
  });
  let best = null;
  tally.forEach((t, i) => {
    if (!t.votes) return;
    if (!best || t.weight > best.t.weight || (t.weight === best.t.weight && t.avgConfidence > best.t.avgConfidence)) best = { t, i };
  });
  if (!best && answered1.length === 1) best = { t: tally[0], i: 0 };
  let winner = null;
  if (best) {
    const prop = answered1[best.i];
    const vs = votes.filter(v => v.ok && v.vote === prop.pid);
    const amends = vs.map(v => v.amend).filter(Boolean);
    winner = Object.assign({}, prop, {
      votes: vs.length, voteWeight: best.t.weight, avgConfidence: best.t.avgConfidence,
      voters: vs.map(v => v.name),
      amended: amends.length ? amends.join(' · ').slice(0, 220) : ''
    });
  }
  const goodR2 = votes.filter(v => v.ok && v.vote).length;
  const consensus = winner ? {
    winner: winner.pid, votes: winner.votes, voteWeight: winner.voteWeight,
    totalVotes: goodR2, totalWeight: Math.round(tally.reduce((s, t) => s + t.weight, 0) * 100) / 100,
    note: winner.votes + ' of ' + goodR2 + ' weighted vote(s) chose ' + winner.pid + ' (accuracy-weighted).'
  } : null;
  const errors = round1.filter(x => !x.ok).map(x => x.name + ': ' + x.error)
    .concat(round2.filter(x => !x.ok).map(x => x.name + ': ' + x.error));
  return {
    ok: true, available: true, at, asked: list.length, answered: answered1.length, votesCast: goodR2,
    round1: round1.map(x => { const p = answered1.find(y => y.id === x.id); return p ? { id: x.id, name: x.name, ok: true, pid: p.pid, title: p.title, area: p.area, risk: p.risk } : x; }),
    proposals: answered1.map(p => ({ pid: p.pid, id: p.id, by: p.by, model: p.model, title: p.title, area: p.area, change: p.change, why: p.why, impact: p.impact, risk: p.risk, params: p.params, lesson: p.lesson, unsafe: p.unsafe })),
    round2: round2.map(v => ({ id: v.id, name: v.name, ok: v.ok, vote: v.vote || null, confidence: v.confidence || 0, reply: v.reply || '', reason: v.reason || '', amend: v.amend || '', weight: v.weight, error: v.error || '' })),
    votes, tally, winner, consensus, errors,
    note: winner
      ? 'Winner ' + winner.pid + ' by ' + winner.by + ' chosen after ' + goodR2 + ' weighted vote(s). Opinions only — safety rules (stop-loss, daily loss cap, no leverage/derivatives, no guaranteed profit) stay in force.'
      : 'No usable proposal/vote came back — nothing was applied automatically.'
  };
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

/* v217: a model chosen by the owner (or pinned by an env var) is NEVER silently
   overwritten by the background "newest model" guess. Auto-upgrade still runs
   when the owner presses Test (force) or explicitly asks for it. */
const ENV_MODEL = {
  openai: 'OPENAI_MODEL', anthropic: 'ANTHROPIC_MODEL', gemini: 'GEMINI_MODEL', deepseek: 'DEEPSEEK_MODEL',
  sarvam: 'SARVAM_MODEL', xai: 'XAI_MODEL', openrouter: 'OPENROUTER_MODEL', groq: 'GROQ_MODEL',
  together: 'TOGETHER_MODEL', perplexity: 'PERPLEXITY_MODEL', mistral: 'MISTRAL_MODEL', qwen: 'QWEN_MODEL',
  cerebras: 'CEREBRAS_MODEL', sambanova: 'SAMBANOVA_MODEL', huggingface: 'HUGGINGFACE_MODEL',
  github: 'GITHUB_MODELS_MODEL', cohere: 'COHERE_MODEL', fireworks: 'FIREWORKS_MODEL', pollinations: 'POLLINATIONS_MODEL'
};
async function autoUpgradeModels(opts) {
  const o = opts || {};
  const f = fileCfg();
  const changes = [];
  let skipped = 0;
  const ids = Object.keys(f).filter(id => KNOWN.includes(id) && f[id] && f[id].key && (!o.only || o.only === id));
  for (const id of ids) {
    if (!o.force && (f[id].pinned || (ENV_MODEL[id] && process.env[ENV_MODEL[id]]))) { skipped++; changes.push({ id, ok: true, skipped: true, note: f[id].pinned ? 'model pinned by owner' : 'model pinned by env' }); continue; }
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
  return { ok: true, checked: ids.length, skipped, changed, changes };
}

module.exports = { available, consensus, tradeGate, exitAdvice, saveConfig, testProvider, search, PRESETS, selfReview, autoUpgradeModels, evolve, health: healthSummary };
