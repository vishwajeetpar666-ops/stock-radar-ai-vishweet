#!/usr/bin/env node
/* ====================================================================
   STOCK RADAR — SAFE DEPLOY PIPELINE (v256)

   Verified cloud update pipeline with automatic rollback:
     1. node --check every changed JS file
     2. optional test command (--test "node run-all-tests.js")
     3. snapshot current GitHub file contents (sha + bytes)
     4. push all files via Contents API (one commit each)
     5. poll /api/health + expected service-worker version
     6. on failure: restore every previous file (and delete new files),
        which triggers the host's auto-deploy of the last-known-good state

   No secrets are stored here. Token comes from the GH_TOKEN env var.
   Usage:
     set GH_TOKEN=ghp_...
     node tools/deploy-safe.js --manifest deploy-v256.json \
       --repo vishwajeetpar666-ops/stock-radar-ai-vishweet \
       --health https://...railway.app --expect stockradar-v256 \
       [--test "node C:/.../run-all-tests.js"] [--timeout 240]
   ==================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  return process.argv[i + 1] != null && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true;
}
const log = (...a) => console.log('[deploy-safe]', ...a);
const fail = (m) => { console.error('[deploy-safe] FATAL:', m); process.exit(1); };

const manifestPath = arg('manifest');
if (!manifestPath || manifestPath === true) fail('--manifest <file.json> is required');
const repo = arg('repo', process.env.GH_REPO || '');
if (!repo) fail('--repo owner/name (or GH_REPO) is required');
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
if (!token) fail('GH_TOKEN env var is required');
const healthUrl = arg('health', '');
const expectVer = arg('expect', '');
const testCmd = arg('test', '');
const timeoutS = Number(arg('timeout', 240));
const branch = arg('branch', 'main');
const SR_ROOT = path.resolve(__dirname, '..');

let manifest;
try { manifest = JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8')); }
catch (e) { fail('cannot read manifest: ' + e.message); }
if (!Array.isArray(manifest) || !manifest.length) fail('manifest must be a non-empty array of {local, repo}');

async function gh(method, urlPath, body) {
  const r = await fetch('https://api.github.com' + urlPath, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'User-Agent': 'stock-radar-deploy-safe',
      Accept: 'application/vnd.github+json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch (e) {}
  return { status: r.status, j, text };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function runSyntaxChecks() {
  for (const f of manifest) {
    if (!/\.js$/i.test(f.local)) continue;
    const abs = path.isAbsolute(f.local) ? f.local : path.join(SR_ROOT, f.local);
    try {
      execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
      log('syntax OK', f.local);
    } catch (e) {
      fail('node --check failed for ' + f.local + '\n' + String(e.stderr || e.message).slice(0, 800));
    }
  }
}
function runTests() {
  if (!testCmd || testCmd === true) return;
  log('running tests:', testCmd);
  try {
    execFileSync(testCmd.split(/\s+/)[0], testCmd.split(/\s+/).slice(1), { stdio: 'inherit', shell: true, cwd: SR_ROOT, timeout: 600000 });
    log('tests passed');
  } catch (e) { fail('test command failed — deploy aborted before any push'); }
}

async function snapshotAndPush() {
  const prev = [];
  for (const f of manifest) {
    const abs = path.isAbsolute(f.local) ? f.local : path.join(SR_ROOT, f.local);
    if (!fs.existsSync(abs)) fail('local file missing: ' + abs);
    const content = fs.readFileSync(abs);
    const g = await gh('GET', '/repos/' + repo + '/contents/' + encodeURI(f.repo) + '?ref=' + branch);
    let sha = null, oldB64 = null;
    if (g.status === 200 && g.j) { sha = g.j.sha; oldB64 = g.j.content ? g.j.content.replace(/\n/g, '') : null; }
    else if (g.status !== 404) fail('snapshot GET failed for ' + f.repo + ': ' + g.status + ' ' + g.text.slice(0, 200));
    prev.push({ repo: f.repo, sha, oldB64, existed: !!sha });
    const body = {
      message: 'deploy-safe: ' + (f.message || ('update ' + f.repo)),
      content: content.toString('base64'),
      branch
    };
    if (sha) body.sha = sha;
    const p = await gh('PUT', '/repos/' + repo + '/contents/' + encodeURI(f.repo), body);
    if (p.status !== 200 && p.status !== 201) {
      await rollback(prev);
      fail('push failed for ' + f.repo + ': ' + p.status + ' ' + p.text.slice(0, 300) + ' — rollback attempted');
    }
    log('pushed', f.repo, sha ? '(update)' : '(create)', p.status);
  }
  return prev;
}

async function rollback(prev) {
  log('ROLLBACK started — restoring previous contents…');
  for (let i = prev.length - 1; i >= 0; i--) {
    const f = prev[i];
    try {
      const g = await gh('GET', '/repos/' + repo + '/contents/' + encodeURI(f.repo) + '?ref=' + branch);
      const curSha = g.j && g.j.sha;
      if (!f.existed) {
        if (curSha) await gh('DELETE', '/repos/' + repo + '/contents/' + encodeURI(f.repo), { message: 'deploy-safe rollback: remove new file ' + f.repo, sha: curSha, branch });
        log('rollback deleted new file', f.repo);
      } else if (f.oldB64) {
        await gh('PUT', '/repos/' + repo + '/contents/' + encodeURI(f.repo), {
          message: 'deploy-safe rollback: restore ' + f.repo, content: f.oldB64, sha: curSha, branch
        });
        log('rollback restored', f.repo);
      }
    } catch (e) { log('rollback item failed (manual check needed):', f.repo, e.message); }
  }
  log('ROLLBACK finished — host should redeploy the last-known-good state.');
}

async function verifyHealth() {
  if (!healthUrl) { log('no --health URL; skipping live verification'); return true; }
  const deadline = Date.now() + timeoutS * 1000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(healthUrl + (healthUrl.includes('?') ? '&' : '?') + 'z=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        if (!expectVer) { log('health 200 — deploy verified'); return true; }
        const swUrl = new URL('/sw.js', healthUrl).toString() + '?z=' + Date.now();
        const sw = await (await fetch(swUrl, { cache: 'no-store' })).text();
        if (sw.includes(expectVer)) { log('health 200 + version', expectVer, '— deploy verified'); return true; }
        last = 'version mismatch (waiting for ' + expectVer + ')';
      } else last = 'health HTTP ' + r.status;
    } catch (e) { last = e.message; }
    process.stdout.write('.');
    await sleep(8000);
  }
  console.log('');
  log('verification timed out:', last);
  return false;
}

(async () => {
  runSyntaxChecks();
  runTests();
  const prev = await snapshotAndPush();
  const ok = await verifyHealth();
  if (!ok) {
    await rollback(prev);
    fail('deploy verification failed; automatic rollback pushed. Watch the host dashboard.');
  }
  log('DEPLOY SAFE COMPLETE ✅');
})().catch(e => fail(e.stack || e.message));
