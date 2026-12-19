/* Login page logic: owner-only account, password then OTP. */
'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const S = { status: null, challenge: '', resetChallenge: '', resetStage: 1 };

  const show = (id, on) => { const el = $(id); if (el) el.classList.toggle('hidden', !on); };
  function msg(text, kind) {
    const el = $('msg');
    if (!el) return;
    el.className = 'msg' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
  }
  function step(n) {
    [1, 2, 3].forEach(i => { const el = $('s' + i); if (el) el.classList.toggle('on', i <= n); });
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
    if (S.status.authenticated) { location.replace('/#trade'); return; }
    if (!S.status.configured) {
      show('setupBox', true); show('loginBox', false);
      step(1);
      return;
    }
    show('setupBox', false); show('loginBox', true);
    step(1);
    if (S.status.otpEmailConfigured) {
      const cloudSmtp = S.status.otpEmailProvider === 'smtp' && !/localhost|127\\.0\\.0\\.1/i.test(location.hostname);
      msg('Email OTP will be sent to ' + (S.status.email || 'your email') + '.' +
        (cloudSmtp ? ' If it does not arrive, this hosting may block SMTP — the OTP will then be shown on the next screen. Add a RESEND_API_KEY on the server for email delivery.' : '') +
        (S.status.otpSmsConfigured ? ' Mobile OTP will be sent by SMS.' : ''), 'note');
    } else if (S.status.otpSmsConfigured) {
      msg('Mobile OTP will be sent by SMS.', 'note');
    } else {
      msg('No OTP delivery is configured yet. On the server PC open http://127.0.0.1:4173/mailsetup to set email.', 'note');
    }
  }

  function bind() {
    $('suBtn').addEventListener('click', async () => {
      const email = $('suEmail').value.trim();
      const mobile = digits($('suMobile').value);
      const p1 = $('suPass').value, p2 = $('suPass2').value;
      if (p1 !== p2) return msg('Passwords do not match', 'err');
      $('suBtn').disabled = true;
      try {
        await post('/api/auth/setup', { email, mobile, password: p1 });
        msg('Account created. Now sign in.', 'ok');
        S.status = await get('/api/auth/status');
        $('suPass').value = ''; $('suPass2').value = '';
        show('setupBox', false); show('loginBox', true);
        $('lgEmail').value = email; $('lgMobile').value = mobile;
      } catch (e) { msg(e.message, 'err'); }
      finally { $('suBtn').disabled = false; }
    });

    $('lgBtn').addEventListener('click', async () => {
      const email = $('lgEmail').value.trim();
      const mobile = digits($('lgMobile').value);
      const password = $('lgPass').value;
      $('lgBtn').disabled = true;
      try {
        const r = await post('/api/auth/login', { email, mobile, password });
        S.challenge = r.challenge;
        show('loginBox', false); show('otpBox', true);
        step(2);
        const fb = r.fallbackOtp ? ' OTP (email/SMS delivery not available, shown here): ' + r.fallbackOtp + (r.fallbackMobileOtp ? ' · Mobile OTP: ' + r.fallbackMobileOtp : '') : '';
        $('otpSub').textContent = (r.note || 'Enter the OTP.') + fb;
        show('otpMobileWrap', !!(r.channels && r.channels.sms));
        msg((r.note || '') + fb, (r.channels && (r.channels.email || r.channels.sms)) ? 'ok' : 'note');
        setTimeout(() => $('otpInput').focus(), 50);
      } catch (e) { msg(e.message, 'err'); }
      finally { $('lgBtn').disabled = false; }
    });

    $('otpBtn').addEventListener('click', async () => {
      const otp = $('otpInput').value.trim();
      const mobileOtp = $('otpMobile') ? $('otpMobile').value.trim() : '';
      if (!/^\d{6,7}$/.test(otp)) return msg('Enter the 6-digit authenticator code or 7-digit email OTP', 'err');
      $('otpBtn').disabled = true;
      try {
        await post('/api/auth/verify', { challenge: S.challenge, otp, mobileOtp });
        step(3);
        location.replace('/#trade');
      } catch (e) { msg(e.message, 'err'); }
      finally { $('otpBtn').disabled = false; }
    });

    $('otpBack').addEventListener('click', () => {
      show('otpBox', false); show('loginBox', true); step(1); msg('');
      $('lgPass').value = '';
    });

    $('forgotBtn').addEventListener('click', () => {
      show('loginBox', false); show('resetBox', true); step(1);
      S.resetStage = 1; show('rsStep2', false); $('rsBtn').textContent = 'SEND OTP'; msg('');
    });
    $('rsBack').addEventListener('click', () => { show('resetBox', false); show('loginBox', true); step(1); msg(''); });

    $('rsBtn').addEventListener('click', async () => {
      const email = $('rsEmail').value.trim(), mobile = digits($('rsMobile').value);
      $('rsBtn').disabled = true;
      try {
        if (S.resetStage === 1) {
          const r = await post('/api/auth/reset/start', { email, mobile });
          S.resetChallenge = r.challenge;
          S.resetStage = 2;
          show('rsStep2', true);
          show('rsMobileOtpWrap', !!(r.channels && r.channels.sms));
          $('rsBtn').textContent = 'SET NEW PASSWORD';
          const fb = r.fallbackOtp ? ' OTP (email/SMS delivery not available, shown here): ' + r.fallbackOtp + (r.fallbackMobileOtp ? ' · Mobile OTP: ' + r.fallbackMobileOtp : '') : '';
          msg((r.note || '') + fb, 'ok');
          setTimeout(() => $('rsOtp').focus(), 50);
        } else {
          const otp = $('rsOtp').value.trim();
          const mobileOtp = $('rsMobileOtp') ? $('rsMobileOtp').value.trim() : '';
          const password = $('rsPass').value;
          if (!/^\d{6,7}$/.test(otp)) throw new Error('Enter the 6-digit authenticator code or 7-digit email OTP');
          await post('/api/auth/reset/finish', { challenge: S.resetChallenge, otp, mobileOtp, password });
          msg('Password changed. Sign in with the new password.', 'ok');
          show('resetBox', false); show('loginBox', true); step(1);
          $('rsOtp').value = ''; $('rsPass').value = '';
        }
      } catch (e) { msg(e.message, 'err'); }
      finally { $('rsBtn').disabled = false; }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { bind(); init(); });
  else { bind(); init(); }
})();
