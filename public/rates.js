/* ====================================================================
   COMMODITY + CURRENCY + FUEL RATES (Home and Market pages)
   - Gold 24K/22K/18K, silver: live spot (gold-api.com) → INR with live USDINR.
   - Copper: COMEX futures (Yahoo, ~10 min delayed).
   - Iron ore 62% / Coal: TradingEconomics daily close → INR.
   - Currency converter: live pair rate (/api/fx) refreshed every 2 seconds.
   - Fuel (petrol/diesel/LPG/CNG): OMC daily prices — revised once a day
     at 6 AM IST, so the card says "daily OMC price" honestly.
   - Auto refresh: live cards every 2 seconds, currency list every 60 s,
     fuel every 5 minutes. Nothing fake: missing feed = "unavailable".
   ==================================================================== */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const money = (v, d) => v == null || !isFinite(v) ? '—'
    : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 2 : d });
  const num = (v, d) => v == null || !isFinite(v) ? '—'
    : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 2 : d });
  const clock = at => { try { return new Date(at).toLocaleTimeString('en-IN', { hour12: false }); } catch (e) { return ''; } };
  const R = {
    comm: null, cur: null, fuel: null, world: null, fx: null, fxUsdInr: null,
    sel: 'USD|United States', sel2: 'INR|India', fuelSel: '', fuelCountry: 'India',
    lastVals: {}, lastCurAt: 0, lastFuelAt: 0, fxKey: '', fxAt: 0, liveBusy: false
  };

  function visible() {
    const v = document.body.dataset.view;
    return v === 'home' || v === 'board';
  }

  async function get(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  const grab = async u => { try { return await get(u); } catch (e) { return null; } };
  /* real intraday spark symbols available from /api/sparks (Yahoo 5m closes) */
  const SPARK_SYM = { gold24: 'GC=F', gold22: 'GC=F', gold18: 'GC=F', silver: 'SI=F', copper: 'HG=F' };

  /* ---------- live loop: commodities + USDINR + converter pair (2 s) ---------- */
  async function loadLive() {
    if (!visible() || R.liveBusy) return;
    R.liveBusy = true;
    try {
      const [comm, fx] = await Promise.all([grab('/api/commodities'), grab('/api/fx?from=USD&to=INR')]);
      if (comm) R.comm = comm;
      if (fx && fx.rate) R.fxUsdInr = fx;
      renderComm();
      const a = selected(), b = selected2();
      if (a && b) {
        const key = a.code + ':' + b.code;
        if (R.fxKey !== key || !R.fx || Date.now() - R.fxAt > 2000) {
          R.fxKey = key; R.fxAt = Date.now();
          const f = await grab('/api/fx?from=' + encodeURIComponent(a.code) + '&to=' + encodeURIComponent(b.code));
          if (f && f.rate) R.fx = f;
        }
      }
      renderCur();
      if (!comm && !R.comm) {
        const g = $('ratesGrid');
        if (g) g.innerHTML = '<div class="rate-card"><span>Rates</span><b>unavailable</b><em>no data from server</em></div>';
      }
    } finally { R.liveBusy = false; }
  }

  /* ---------- slow loop: currency list (60 s) + fuel (5 min) ---------- */
  async function loadSlow(force) {
    if (!visible()) return;
    const now = Date.now();
    const jobs = [];
    if (force || !R.cur || now - R.lastCurAt > 60000) {
      R.lastCurAt = now;
      jobs.push(grab('/api/currencies').then(d => { if (d) R.cur = d; }));
    }
    if (force || !R.fuel || now - R.lastFuelAt > 5 * 60 * 1000) {
      R.lastFuelAt = now;
      jobs.push(grab('/api/fuel').then(d => { if (d) R.fuel = d; }));
    }
    await Promise.all(jobs);
    renderCur(); renderFuel();
  }

  function chgOf(it) {
    const pct = it.dayPct != null && isFinite(it.dayPct) ? Number(it.dayPct) : (Number(it.chgPct) || 0);
    const dir = pct > 0.0001 ? 'up' : pct < -0.0001 ? 'down' : 'flat';
    return { pct, dir, arrow: dir === 'up' ? '▲' : dir === 'down' ? '▼' : '•' };
  }

  function renderComm() {
    const g = $('ratesGrid');
    if (!g) return;
    const c = R.comm;
    if (!c || !c.items) { g.innerHTML = ''; return; }
    const usdRow = ((R.cur && R.cur.rows) || []).find(x => x.code === 'USD');
    const usdLive = R.fxUsdInr && R.fxUsdInr.rate > 0 ? R.fxUsdInr : null;
    const usdVal = usdLive ? usdLive.rate : (usdRow ? usdRow.inr : null);
    const usdPct = c.usdInrDayPct != null ? Number(c.usdInrDayPct) : 0;
    const usdDir = usdPct > 0.0001 ? 'up' : usdPct < -0.0001 ? 'down' : 'flat';
    const usdArrow = usdDir === 'up' ? '▲' : usdDir === 'down' ? '▼' : '•';
    const dollarSpark = usdVal != null ? `<canvas class="rc-spark" data-spark="USDINR=X" data-px="${usdVal}" aria-hidden="true"></canvas>` : '';
    const dollarCard = usdVal != null ? `<div class="rate-card ${usdDir} has-spark">
        <span>Dollar (USD)</span>
        <b>${money(usdVal, 2)}</b>
        <em class="rate-chg ${usdDir}">${usdArrow} ${usdPct > 0 ? '+' : ''}${usdPct.toFixed(2)}% today</em>
        <em>1 USD in INR · ${usdLive ? 'live FX' : 'FX'}${usdLive ? ' · ' + clock(usdLive.at) : ''}</em>
        ${dollarSpark}
      </div>` : '';
    const cards = c.items.map(it => {
      if (it.value == null) {
        return `<div class="rate-card"><span>${E(it.name)}</span><b>${E(it.note || 'unavailable')}</b><em>honest: no free feed</em></div>`;
      }
      const ch = chgOf(it);
      const prev = R.lastVals[it.id];
      const flash = prev != null && Math.abs(prev - it.value) > 0.0001 ? (it.value > prev ? ' flash-up' : ' flash-down') : '';
      R.lastVals[it.id] = it.value;
      const sp = SPARK_SYM[it.id] || null;
      return `<div class="rate-card ${ch.dir}${flash}${sp ? ' has-spark' : ''}" data-rid="${E(it.id)}">
        <span>${E(it.name)}</span>
        ${sp ? `<canvas class="rc-spark" data-spark="${sp}" aria-hidden="true"></canvas>` : ''}
        <b>${money(it.value, 2)}</b>
        <em class="rate-chg ${ch.dir}">${ch.arrow} ${ch.pct > 0 ? '+' : ''}${ch.pct.toFixed(2)}%</em>
        <em>${E(it.unit)}${it.source ? ' · ' + E(it.source) : ''}</em>
      </div>`;
    }).join('');
    g.innerHTML = cards + dollarCard;
    if (typeof window.SRSparkRedraw === 'function') window.SRSparkRedraw();
    const m = $('ratesMeta');
    if (m) m.textContent = 'live · ' + clock(c.at) + ' IST · auto-refresh every 2s';
  }

  function selected() {
    const rows = (R.cur && R.cur.rows) || [];
    const [code, country] = String(R.sel || '').split('|');
    return rows.find(r => r.code === code && r.country === country) ||
      rows.find(r => r.code === code) ||
      rows.find(r => r.code === 'USD') || rows[0] || null;
  }

  function selected2() {
    const rows = (R.cur && R.cur.rows) || [];
    const [code, country] = String(R.sel2 || '').split('|');
    return rows.find(r => r.code === code && r.country === country) ||
      rows.find(r => r.code === code) ||
      rows.find(r => r.code === 'INR') || rows[0] || null;
  }

  function fillSel(sel, keep) {
    const rows = (R.cur && R.cur.rows) || [];
    if (!sel || !rows.length) return keep;
    const sig = rows.length + '|' + rows[0].code + '|' + rows[rows.length - 1].code;
    if (sel.dataset.sig !== sig) {
      sel.innerHTML = rows.map(r => `<option value="${E(r.code)}|${E(r.country)}">${E(r.country)} · ${E(r.code)}</option>`).join('');
      sel.dataset.sig = sig;
    }
    const want = [...rows].some(r => (r.code + '|' + r.country) === keep)
      ? keep
      : (rows.find(r => r.code === 'USD') || rows[0]);
    const val = typeof want === 'string' ? want : (want.code + '|' + want.country);
    if (sel.value !== val) sel.value = val;
    return val;
  }

  function pairRate(a, b) {
    if (R.fx && R.fx.from === a.code && R.fx.to === b.code && R.fx.rate > 0) {
      return { rate: R.fx.rate, live: true, at: R.fx.at, source: R.fx.source || 'live FX' };
    }
    return { rate: a.inr / b.inr, live: false, at: R.cur && R.cur.at, source: 'list rate' };
  }

  function renderCur() {
    R.sel = fillSel($('curSel'), R.sel || 'USD|United States');
    R.sel2 = fillSel($('curSel2'), R.sel2 || 'INR|India');
    const a = selected(), b = selected2();
    if ($('curCodeLbl') && a) $('curCodeLbl').textContent = a.code;
    if ($('curCodeLbl2') && b) $('curCodeLbl2').textContent = b.code;
    const amt = $('curAmt'), out = $('curInr');
    const pr = a && b ? pairRate(a, b) : null;
    if (a && b && amt && out && pr) {
      if (!amt.dataset.touched) amt.value = '1';
      if (document.activeElement !== out) out.value = (Number(amt.value || 0) * pr.rate).toFixed(4);
    }
    const note = $('curOut');
    if (note) {
      const miss = (R.cur && R.cur.missing) || [];
      note.innerHTML = a && b && pr
        ? `<em class="cur-note">1 ${E(a.code)} = ${num(pr.rate, 4)} ${E(b.code)} · ${pr.live ? 'live FX (' + E(pr.source) + ') · ' + clock(pr.at) + ' IST' : 'Market FX rate (close to the RBI reference rate)'} · auto-refresh every 2s · Official: rbi.org.in${miss.length ? ' · no free feed for ' + miss.length + ' countries: ' + E(miss.map(m => m.country).join(', ')) : ''}</em>`
        : 'unavailable';
    }
  }

  function renderFuel() {
    const g = $('fuelGrid');
    const f = R.fuel;
    const w = R.world;
    const worldOn = R.fuelCountry && R.fuelCountry !== 'India' && w && w.country === R.fuelCountry;
    let cards = [];
    if (worldOn) {
      const defs = [['petrol', 'Petrol'], ['diesel', 'Diesel'], ['lpg', 'LPG'], ['cng', 'CNG']];
      cards = defs.map(([k, n]) => {
        const it = w.items && w.items[k];
        return `<div class="rate-card"><span>${n}</span><b>${it ? it.value.toLocaleString('en-IN') + ' ' + E(it.unit.split('/')[0]) : 'unavailable'}</b><em>${it ? E(it.unit.replace('/', ' / ')) : ''} · ${E(w.country)}</em></div>`;
      });
    } else if (f && f.main) {
      const places = f.places || [];
      const sel = $('fuelSel');
      const p = places.find(x => x.place === (sel ? sel.value : R.fuelSel)) || places.find(x => x.place === 'Delhi') || places[0] || {};
      const val = k => p[k] != null ? p[k] : (f.main || {})[k];
      const defs = [['petrol', 'Petrol'], ['diesel', 'Diesel'], ['lpg', 'LPG'], ['cng', 'CNG']];
      cards = defs.map(([k, n]) => `
        <div class="rate-card">
          <span>${n}</span>
          <b>${val(k) == null ? 'unavailable' : money(val(k), 2)}</b>
          <em>${E((f.units || {})[k] || '')} · ${E(p.place || 'India average')}</em>
        </div>`);
    }
    if (g) g.innerHTML = cards.join('');
    const m = $('fuelMeta');
    if (m) m.textContent = f ? 'daily OMC price · updated ' + clock((worldOn ? w.at : f.at)) + ' IST · changes once a day at 6 AM IST · auto-refresh every 5 min · ' + (worldOn ? w.source : f.source || '') : '';

    const csel = $('fuelCountry');
    if (csel) {
      const rows = (R.cur && R.cur.rows) || [];
      if (!csel.options.length && rows.length) {
        const names = ['India', ...rows.map(r => r.country)];
        csel.innerHTML = [...new Set(names)].map(n => `<option value="${E(n)}">${E(n)}</option>`).join('');
        csel.value = 'India';
        R.fuelCountry = 'India';
      }
    }
    const sel = $('fuelSel');
    const places = (f && f.places) || [];
    const india = !R.fuelCountry || R.fuelCountry === 'India';
    if (sel) {
      sel.style.display = india ? '' : 'none';
      if (india && places.length) {
        // Rebuild when the list changes (so an old partial list does not stick).
        const sig = places.length + '|' + places[0].place + '|' + places[places.length - 1].place;
        if (sel.dataset.sig !== sig) {
          const keep = sel.value || R.fuelSel;
          sel.innerHTML = places.map(p => `<option value="${E(p.place)}">${E(p.place)}</option>`).join('');
          sel.dataset.sig = sig;
          if (keep && places.some(p => p.place === keep)) sel.value = keep;
          else {
            const del = places.find(p => /^Delhi$/.test(p.place));
            sel.value = del ? del.place : places[0].place;
          }
          R.fuelSel = sel.value;
        }
      } else if (india) {
        if (!sel.options.length) sel.innerHTML = '<option value="">India average</option>';
      } else {
        sel.innerHTML = '';
        sel.dataset.sig = '';
      }
    }
    const out = $('fuelOut');
    if (!out) return;
    if (!india) {
      out.innerHTML = w && w.country === R.fuelCountry
        ? `<em class="cur-note">${E(w.country)} · petrol/diesel/LPG/CNG from globalpetrolprices.com · ${new Date(w.at).toLocaleString('en-IN')}</em>`
        : `<em class="cur-note">Loading ${E(R.fuelCountry || '')} rate…</em>`;
      return;
    }
    const p = places.find(x => x.place === (sel ? sel.value : R.fuelSel)) || places[0];
    if (!p) { out.innerHTML = ''; return; }
    out.innerHTML = `<em class="cur-note">${E(p.place)} · petrol/diesel ₹/litre · LPG ₹/cylinder · CNG ₹/kg · government OMC daily prices (goodreturns.in) — revised once a day at 6 AM IST, not tick-by-tick</em>`;
  }

  function bind() {
    const reset = () => {
      const a = $('curAmt');
      if (a) { delete a.dataset.touched; a.value = '1'; }
    };
    const s1 = $('curSel'), s2 = $('curSel2');
    if (s1) s1.addEventListener('change', () => { R.sel = s1.value; R.fx = null; R.fxKey = ''; reset(); renderCur(); loadLive(); });
    if (s2) s2.addEventListener('change', () => { R.sel2 = s2.value; R.fx = null; R.fxKey = ''; reset(); renderCur(); loadLive(); });
    const fsel = $('fuelSel');
    if (fsel) fsel.addEventListener('change', () => { R.fuelSel = fsel.value; renderFuel(); });
    const fcountry = $('fuelCountry');
    if (fcountry) fcountry.addEventListener('change', async () => {
      R.fuelCountry = fcountry.value;
      const sel = $('fuelSel'); if (sel) sel.innerHTML = '';
      renderFuel();
      if (R.fuelCountry !== 'India') {
        try {
          const w = await get('/api/fuel/world?country=' + encodeURIComponent(R.fuelCountry));
          R.world = w;
        } catch (e) { R.world = { country: R.fuelCountry, items: {}, at: Date.now(), source: 'unavailable: ' + e.message }; }
        renderFuel();
      }
    });
    const amt = $('curAmt'), out = $('curInr');
    if (amt) amt.addEventListener('input', () => {
      amt.dataset.touched = '1';
      const a = selected(), b = selected2();
      if (a && b) out.value = (Number(amt.value || 0) * pairRate(a, b).rate).toFixed(4);
    });
    if (out) out.addEventListener('input', () => {
      const a = selected(), b = selected2();
      if (!a || !b) return;
      amt.dataset.touched = '1';
      amt.value = (Number(out.value || 0) / pairRate(a, b).rate).toFixed(4);
    });
    setInterval(() => { if (!document.hidden) loadLive(); }, 2000);
    setInterval(() => { if (!document.hidden) loadSlow(false); }, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadLive(); loadSlow(false); } });
    document.addEventListener('click', e => {
      if (e.target.closest('[data-view]')) setTimeout(() => { loadLive(); loadSlow(true); }, 400);
    }, true);
  }

  function mount() { bind(); loadLive(); loadSlow(true); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
