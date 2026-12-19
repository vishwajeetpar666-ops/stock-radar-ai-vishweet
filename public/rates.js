/* ====================================================================
   COMMODITY + CURRENCY RATES (Home and Market pages)
   - Gold 24K/22K/18K, silver, coal, iron ore: live international prices
     converted to INR (server does the maths, see /api/commodities).
   - Currency: choose any country, see 1 unit in INR and the reverse.
   - Auto refreshes every 30 seconds. Nothing fake: if a feed has no
     value, the card says so.
   ==================================================================== */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const money = (v, d) => v == null || !isFinite(v) ? '—'
    : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 2 : d });
  const num = (v, d) => v == null || !isFinite(v) ? '—'
    : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 2 : d });
  const R = { comm: null, cur: null, fuel: null, world: null, sel: 'USD|United States', sel2: 'INR|India', fuelSel: '', fuelCountry: 'India' };

  function visible() {
    const v = document.body.dataset.view;
    return v === 'home' || v === 'board';
  }

  async function get(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function load() {
    if (!visible()) return;
    const grab = async u => { try { return await get(u); } catch (e) { return null; } };
    const [comm, cur, fuel] = await Promise.all([grab('/api/commodities'), grab('/api/currencies'), grab('/api/fuel')]);
    if (comm) R.comm = comm;
    if (cur) R.cur = cur;
    if (fuel) R.fuel = fuel;
    renderComm(); renderCur(); renderFuel();
    if (!comm && !cur && !fuel) {
      const g = $('ratesGrid');
      if (g) g.innerHTML = '<div class="rate-card"><span>Rates</span><b>unavailable</b><em>no data from server</em></div>';
    }
  }

  function renderComm() {
    const g = $('ratesGrid');
    if (!g) return;
    const c = R.comm;
    if (!c || !c.items) { g.innerHTML = ''; return; }
    const usd = ((R.cur && R.cur.rows) || []).find(x => x.code === 'USD');
    const dollarCard = usd ? `<div class="rate-card">
        <span>Dollar (USD)</span>
        <b>${money(usd.inr, 2)}</b>
        <em>1 USD in INR · live FX</em>
      </div>` : '';
    g.innerHTML = c.items.map(it => `
      <div class="rate-card">
        <span>${E(it.name)}</span>
        <b>${it.value == null ? E(it.note || 'unavailable') : money(it.value, 0)}</b>
        <em>${it.value == null ? 'honest: no free feed' : E(it.unit) + (it.source ? ' · ' + E(it.source) : '')}</em>
      </div>`).join('') + dollarCard;
    const m = $('ratesMeta');
    if (m) m.textContent = 'live · ' + new Date(c.at).toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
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
    sel.innerHTML = rows.map(r => `<option value="${E(r.code)}|${E(r.country)}">${E(r.country)} · ${E(r.code)}</option>`).join('');
    const want = [...rows].some(r => (r.code + '|' + r.country) === keep)
      ? keep
      : (rows.find(r => r.code === 'USD') || rows[0]);
    const val = typeof want === 'string' ? want : (want.code + '|' + want.country);
    sel.value = val;
    return val;
  }

  function renderCur() {
    R.sel = fillSel($('curSel'), R.sel || 'USD|United States');
    R.sel2 = fillSel($('curSel2'), R.sel2 || 'INR|India');
    const a = selected(), b = selected2();
    if ($('curCodeLbl') && a) $('curCodeLbl').textContent = a.code;
    if ($('curCodeLbl2') && b) $('curCodeLbl2').textContent = b.code;
    const amt = $('curAmt'), out = $('curInr');
    if (a && b && amt && out) {
      if (!amt.dataset.touched) amt.value = '1';
      out.value = (Number(amt.value || 0) * (a.inr / b.inr)).toFixed(4);
    }
    const note = $('curOut');
    if (note) {
      const miss = (R.cur && R.cur.missing) || [];
      note.innerHTML = a && b
        ? `<em class="cur-note">1 ${E(a.code)} = ${num(a.inr / b.inr, 4)} ${E(b.code)} · Market FX rate (close to the RBI reference rate). Official: rbi.org.in${miss.length ? ' · no free feed for ' + miss.length + ' countries: ' + E(miss.map(m => m.country).join(', ')) : ''}</em>`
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
    if (m) m.textContent = f ? 'live · ' + new Date((worldOn ? w.at : f.at)).toLocaleTimeString('en-IN', { hour12: false }) + ' IST · ' + (worldOn ? w.source : f.source || '') : '';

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
        // List badle to dobara banao (pehli adhoori list chipki na rahe).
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
    out.innerHTML = `<em class="cur-note">${E(p.place)} · petrol/diesel ₹/litre · LPG ₹/cylinder · CNG ₹/kg · government OMC prices (goodreturns.in)</em>`;
  }

  function bind() {
    const reset = () => {
      const a = $('curAmt');
      if (a) { delete a.dataset.touched; a.value = '1'; }
    };
    const s1 = $('curSel'), s2 = $('curSel2');
    if (s1) s1.addEventListener('change', () => { R.sel = s1.value; reset(); renderCur(); });
    if (s2) s2.addEventListener('change', () => { R.sel2 = s2.value; reset(); renderCur(); });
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
      if (a && b) out.value = (Number(amt.value || 0) * (a.inr / b.inr)).toFixed(4);
    });
    if (out) out.addEventListener('input', () => {
      const a = selected(), b = selected2();
      if (!a || !b) return;
      amt.dataset.touched = '1';
      amt.value = (Number(out.value || 0) / (a.inr / b.inr)).toFixed(4);
    });
    setInterval(() => { if (!document.hidden) load(); }, 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    document.addEventListener('click', e => {
      if (e.target.closest('[data-view]')) setTimeout(load, 400);
    }, true);
  }

  function mount() { bind(); load(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
