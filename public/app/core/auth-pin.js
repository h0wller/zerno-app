/* public/app/core/auth-pin.js — модалка задания и смены PIN */
(function () {
  'use strict';

  var setPinCtx = null;

  function armPinPasswords() {
    ['setPinInput', 'pinInput'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.type = 'password';
    });
  }

  function openSetPin(mode, phone) {
    armPinPasswords();
    setPinCtx = { mode: mode, phone: phone || '' };
    var inp = document.getElementById('setPinInput');
    if (inp) inp.value = '';

    var spm = document.getElementById('setPinModal');
    if (spm) {
      var msub = spm.querySelector('.msub');
      if (msub) {
        msub.innerHTML = mode === 'claim'
          ? 'Этот профиль создан до введения PIN.<br>Придумайте 4 цифры — это ваш ключ для входа.<br>Или запросите код в Telegram ниже.'
          : mode === 'activation'
            ? 'Профиль активирован. Прежний PIN сброшен.<br>Придумайте 4 цифры для следующего входа.'
            : mode === 'staff-role'
              ? 'Задайте PIN (4 цифры), затем снова введите код сотрудника.<br>После смены роли вход через Telegram нужно подтвердить заново.'
              : 'Придумайте или смените PIN (4 цифры).<br>Понадобится, если Telegram будет недоступен.';
      }
      var alt = document.getElementById('setPinOtp');
      if (alt) alt.style.display = mode === 'claim' ? '' : 'none';
      spm.classList.add('show');
    }

    if (typeof syncOverlay === 'function') syncOverlay();
    setTimeout(function () {
      var el = document.getElementById('setPinInput');
      if (el) el.focus();
    }, 150);
  }

  function closeSetPin() {
    setPinCtx = null;
    var spm = document.getElementById('setPinModal');
    if (spm) spm.classList.remove('show');
    if (typeof syncOverlay === 'function') syncOverlay();
  }

  document.addEventListener('DOMContentLoaded', function () {
    var setPinClose = document.getElementById('setPinClose');
    if (setPinClose) setPinClose.onclick = closeSetPin;

    var setPinGo = document.getElementById('setPinGo');
    if (!setPinGo) return;
    setPinGo.onclick = async function () {
      var pin = (document.getElementById('setPinInput') || {}).value.trim();
      if (!/^\d{4}$/.test(pin)) return toast('PIN — ровно 4 цифры', '🔐');
      try {
        if (setPinCtx && ['claim','activation','staff-role'].includes(setPinCtx.mode)) {
          var staffRole = setPinCtx.mode === 'staff-role';
          var r = await api('/auth/setup-pin', {
            method: 'POST',
            body: { pin: pin }
          });
          window.me = r.customer;
          closeSetPin();
          if (typeof window.renderProfile === 'function') window.renderProfile();
          if (staffRole && typeof window.openPin === 'function') window.openPin();
          else toast('PIN задан', '🔐');
        } else {
          var rSet = await api('/auth/set-pin', {
            method: 'POST',
            body: { pin: pin }
          });
          if (rSet.token) window.setUser(rSet.token,rSet.customer);
          else window.me = rSet.customer;
          if (typeof window.renderProfile === 'function') window.renderProfile();
          closeSetPin();
          toast(rSet.telegramRelinkRequired ? 'PIN сохранён. При следующем входе через Telegram подтвердите профиль новым PIN.' : 'PIN сохранён', '🔐');
        }
      } catch (e) {
        toast(e.message, '⚠️');
      }
    };
  });

  window.openSetPin = openSetPin;
  window.closeSetPin = closeSetPin;
})();
