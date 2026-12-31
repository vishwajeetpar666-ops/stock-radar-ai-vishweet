/* v206: CoinDCX-style mobile OTP login.
   Flow: mobile number -> OTP (email + SMS) -> session.
   Alternatives: password login, forgot password (mobile OTP),
   change email ID (mobile OTP). */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const S = {
    status: null,
    challenge: '',          // login OTP challenge
    resetChallenge: '',
    resetStage: 1,
    emailChallenge: '',
    emailStage: 1
  };

  const show = (id, on) => { const el = $(id); if (el) el.classList.toggle('hidden', !on); };
  function msg(text, kind) {
    const el = $('msg');
    if (!el) return;
    el.className = 'msg' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
  }
  /* Each box is a screen - only one is visible at a time. */
  const SCREENS = ['setupBox', 'mobileBox', 'otpBox', 'passBox', 'resetBox', 'emailBox'];
  function screen(id) {
    SCREENS.forEach(s => show(s, s === id));
    if (id === 'mobileBox') {
      $('who').textContent = S.status && S.status.configured
        ? ('Registered mobile: ' + (S.status.mobile || '******') + ' · Email: ' + (S.status.email || '—'))
        : '';
    } else {
      $('who').textContent = '';
    }
  }
  async function get(url) {
    const r = await fetch(url, { cache: 'no-store' });
    const j = await r.json().catch(() => ({ error: 'Bad response' }));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  async function post(url, body) {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const j = await r.json().catch(() => ({ error: 'Bad response' }));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  function digits(s) { return String(s || '').replace(/\D/g, '').slice(-10); }

  async function init() {
    try {
      S.status = await get('/api/auth/status');
    } catch (e) {
      msg('Cannot reach the server: ' + e.message, 'err');
      return;
    }
    if (S.status.authenticated) { location.replace('/index.html#trade'); return; }
    if (!S.status.configured) { screen('setupBox'); return; }
    screen('mobileBox');
    if (S.status.otpEmailConfigured) {
      msg('The OTP will go to your email' +
        (S.status.otpSmsConfigured ? ' and to your mobile by SMS as well.' : '.'), 'note');
    } else if (S.status.otpSmsConfigured) {
      msg('The OTP will be sent to your mobile by SMS.', 'note');
    } else {
      msg('Email/SMS delivery is not configured yet - the OTP will be shown on screen.', 'note');
    }
  }

  /* ---------- FIRST-TIME SETUP ---------- */
  $('suBtn').addEventListener('click', async () => {
    const email = $('suEmail').value.trim();
    const mobile = digits($('suMobile').value);
    const p1 = $('suPass').value, p2 = $('suPass2').value;
    if (p1 !== p2) return msg('Passwords do not match', 'err');
    $('suBtn').disabled = true;
    try {
      await post('/api/auth/setup', { email, mobile, password: p1 });
      msg('Account created! Now log in with your mobile.', 'ok');
      S.status = await get('/api/auth/status');
      $('mbMobile').value = mobile;
      screen('mobileBox');
    } catch (e) { msg(e.message, 'err'); }
    finally { $('suBtn').disabled = false; }
  });

  /* ---------- MOBILE OTP LOGIN (main) ---------- */
  $('mbBtn').addEventListener('click', async () => {
    const mobile = digits($('mbMobile').value);
    if (mobile.length !== 10) return msg('Enter the full 10-digit mobile number', 'err');
    $('mbBtn').disabled = true;
    try {
      const r = await post('/api/auth/otp/start', { mobile });
      S.challenge = r.challenge;
      openOtp(r);
    } catch (e) { msg(e.message, 'err'); }
    finally { $('mbBtn').disabled = false; }
  });

  function renderFallback(r) {
    const box = $('otpFallback');
    if (!box) return;
    const codes = [];
    if (r.fallbackOtp) codes.push({ label: 'Email OTP', code: r.fallbackOtp, target: 'otpInput' });
    if (r.fallbackMobileOtp) codes.push({ label: 'Mobile OTP', code: r.fallbackMobileOtp, target: 'otpMobile' });
    if (codes.length) {
      box.classList.remove('hidden');
      box.innerHTML = '<span class="fb-lab">Delivery unavailable — your one-time codes (tap to fill)</span>' +
        codes.map(c => '<span class="fb-code" role="button" tabindex="0" data-target="' + c.target + '" data-code="' + c.code + '" title="Tap to fill ' + c.label + '">' + c.code + '</span>').join('') +
        '<span class="fb-tap">Tap a code to fill its box, then press VERIFY &amp; OPEN.</span>';
      box.querySelectorAll('.fb-code').forEach(el => {
        const fill = () => { const inp = $(el.getAttribute('data-target')); if (inp) { inp.value = el.getAttribute('data-code'); inp.focus(); } };
        el.addEventListener('click', fill);
        el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fill(); } });
      });
    } else if (r.channels && r.channels.mobileEmail) {
      box.classList.remove('hidden');
      box.innerHTML = '<span class="fb-lab">📧 Mobile code sent by EMAIL</span><span class="fb-mail">SMS is unavailable, so the 7-digit <b>mobile verification code</b> was sent to your registered email — open the email titled <b>“Stock Radar MOBILE verification code”</b> and type it in the Mobile OTP field below. Your normal email OTP arrives in a separate email.</span>';
    } else {
      box.classList.add('hidden'); box.innerHTML = '';
    }
  }

  function openOtp(r) {
    screen('otpBox');
    const totp = !!r.totp;
    show('otpEmailWrap', !totp);
    if (totp) $('otpInput').parentElement && ($('otpInput').placeholder = '______');
    $('otpInput').value = ''; $('otpMobile').value = '';
    const smsOk = !!(r.channels && r.channels.sms);
    const mobileEmailed = !!(r.channels && r.channels.mobileEmail);
    show('otpMobileWrap', !totp && (smsOk || mobileEmailed || !!r.fallbackMobileOtp));
    $('otpSub').textContent = totp
      ? 'Enter the 6-digit code from your authenticator app.'
      : (mobileEmailed ? 'Enter the EMAIL OTP and the MOBILE code we just emailed you (SMS unavailable).'
        : (r.fallbackMobileOtp && !r.fallbackOtp ? 'Enter the email OTP and the mobile OTP shown below.'
          : (r.fallbackOtp && r.fallbackMobileOtp ? 'Enter the OTPs shown below (email + mobile).'
            : r.fallbackOtp ? 'Enter the OTP shown below.'
            : (smsOk ? 'Enter the OTP sent to your email + the SMS mobile OTP too.' : 'Enter the OTP sent to your email.'))));
    renderFallback(r);
    msg(r.note || '', (r.channels && (r.channels.email || r.channels.sms || r.channels.mobileEmail)) ? 'ok' : 'note');
    setTimeout(() => $('otpInput').focus(), 60);
  }

  $('otpBtn').addEventListener('click', async () => {
    const otp = $('otpInput').value.trim();
    const mobileOtp = $('otpMobile') ? $('otpMobile').value.trim() : '';
    if (!/^\d{6,7}$/.test(otp)) return msg('Enter the full OTP (6-7 digits)', 'err');
    $('otpBtn').disabled = true;
    try {
      await post('/api/auth/verify', { challenge: S.challenge, otp, mobileOtp });
      msg('Verified! Opening…', 'ok');
      location.replace('/index.html#trade');
    } catch (e) { msg(e.message, 'err'); }
    finally { $('otpBtn').disabled = false; }
  });

  $('otpBack').addEventListener('click', () => { screen('mobileBox'); msg(''); });

  /* ---------- PASSWORD LOGIN (alternative) ---------- */
  $('pwLink').addEventListener('click', () => { screen('passBox'); msg(''); });
  $('pwBack').addEventListener('click', () => { screen('mobileBox'); msg(''); });

  $('lgBtn').addEventListener('click', async () => {
    const email = $('lgEmail').value.trim();
    const mobile = digits($('lgMobile').value);
    const password = $('lgPass').value;
    $('lgBtn').disabled = true;
    try {
      const r = await post('/api/auth/login', { email, mobile, password });
      S.challenge = r.challenge;
      openOtp(r);
    } catch (e) { msg(e.message, 'err'); }
    finally { $('lgBtn').disabled = false; }
  });

  /* ---------- FORGOT PASSWORD (reset with mobile OTP) ---------- */
  $('forgotBtn').addEventListener('click', () => {
    screen('resetBox');
    S.resetStage = 1; show('rsStep2', false);
    $('rsBtn').textContent = 'SEND OTP'; msg('');
  });
  $('rsBack').addEventListener('click', () => { screen('mobileBox'); msg(''); });

  $('rsBtn').addEventListener('click', async () => {
    const mobile = digits($('rsMobile').value);
    $('rsBtn').disabled = true;
    try {
      if (S.resetStage === 1) {
        if (mobile.length !== 10) throw new Error('Enter the full 10-digit mobile number');
        const r = await post('/api/auth/reset/start', { mobile });
        S.resetChallenge = r.challenge;
        S.resetStage = 2;
        show('rsStep2', true);
        show('rsEmailOtpWrap', !r.totp);
        show('rsMobileOtpWrap', !!(r.channels && r.channels.sms) || !!(r.fallbackMobileOtp));
        $('rsBtn').textContent = 'SET NEW PASSWORD';
        const fb = (r.fallbackOtp ? ' OTP (shown on screen): ' + r.fallbackOtp : '') + (r.fallbackMobileOtp ? ' · Mobile OTP: ' + r.fallbackMobileOtp : '');
        msg((r.note || '') + fb, 'ok');
        setTimeout(() => $(r.totp ? 'rsOtp' : 'rsOtp').focus(), 60);
      } else {
        const otp = $('rsOtp').value.trim();
        const mobileOtp = $('rsMobileOtp') ? $('rsMobileOtp').value.trim() : '';
        const password = $('rsPass').value;
        if (!/^\d{6,7}$/.test(otp)) throw new Error('Enter the full OTP');
        if (String(password || '').length < 8) throw new Error('The new password must be at least 8 characters');
        await post('/api/auth/reset/finish', { challenge: S.resetChallenge, otp, mobileOtp, password });
        msg('Password changed! Now log in with your mobile.', 'ok');
        screen('mobileBox');
        $('rsOtp').value = ''; $('rsPass').value = '';
        S.resetStage = 1; show('rsStep2', false); $('rsBtn').textContent = 'SEND OTP';
      }
    } catch (e) { msg(e.message, 'err'); }
    finally { $('rsBtn').disabled = false; }
  });

  /* ---------- CHANGE EMAIL ID (mobile verified first) ---------- */
  $('changeEmailBtn').addEventListener('click', () => {
    screen('emailBox');
    S.emailStage = 1; show('emStep2', false);
    $('emBtn').textContent = 'SEND OTP'; msg('');
  });
  $('emBack').addEventListener('click', () => { screen('mobileBox'); msg(''); });

  $('emBtn').addEventListener('click', async () => {
    const mobile = digits($('emMobile').value);
    $('emBtn').disabled = true;
    try {
      if (S.emailStage === 1) {
        if (mobile.length !== 10) throw new Error('Enter the full 10-digit mobile number');
        const r = await post('/api/auth/email/start', { mobile });
        S.emailChallenge = r.challenge;
        S.emailStage = 2;
        show('emStep2', true);
        show('emEmailOtpWrap', !r.totp);
        show('emMobileOtpWrap', !!(r.channels && r.channels.sms) || !!(r.fallbackMobileOtp));
        $('emBtn').textContent = 'CHANGE EMAIL NOW';
        const fb = (r.fallbackOtp ? ' OTP (shown on screen): ' + r.fallbackOtp : '') + (r.fallbackMobileOtp ? ' · Mobile OTP: ' + r.fallbackMobileOtp : '');
        msg((r.note || '') + fb, 'ok');
        setTimeout(() => $('emOtp').focus(), 60);
      } else {
        const otp = $('emOtp').value.trim();
        const mobileOtp = $('emMobileOtp') ? $('emMobileOtp').value.trim() : '';
        const newEmail = $('emNewEmail').value.trim();
        if (!/^\d{6,7}$/.test(otp)) throw new Error('Enter the full OTP');
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) throw new Error('Enter a valid new email (example@email.com)');
        await post('/api/auth/email/finish', { challenge: S.emailChallenge, otp, mobileOtp, newEmail });
        S.status = await get('/api/auth/status');
        msg('✓ Email changed! New email: ' + (S.status.email || ''), 'ok');
        screen('mobileBox');
        $('emOtp').value = ''; $('emNewEmail').value = '';
        S.emailStage = 1; show('emStep2', false); $('emBtn').textContent = 'SEND OTP';
      }
    } catch (e) { msg(e.message, 'err'); }
    finally { $('emBtn').disabled = false; }
  });

  init();
})();
