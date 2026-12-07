/* public/app/core/ui.js */
(function () {
  'use strict';

  /* ── 1. Сетевые запросы: api() ── */
  async function api(path, opts = {}) {
    const base = (typeof API_BASE !== 'undefined' ? API_BASE : '').replace(/\/+$/, '');
    
    // Нормализация пути: добавляем /api, если его нет и это не абсолютный URL
    let url = path;
    if (!path.startsWith('http')) {
      const cleanPath = path.startsWith('/') ? path : '/' + path;
      const apiPath = cleanPath.startsWith('/api/') || cleanPath === '/api' ? cleanPath : '/api' + cleanPath;
      url = base + apiPath;
    }

    const token = (typeof USER_TOKEN !== 'undefined' && USER_TOKEN) || localStorage.getItem('zt_user');

    const sessionRevision = Number(window.__authSessionRevision) || 0;
    const headers = new Headers({
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    });
    new Headers(opts.headers || {}).forEach((value, key) => headers.set(key, value));
    const requestAuthorization = headers.get('authorization');

    const controller = new AbortController();
    const externalSignal = opts.signal;
    const timeoutMs = Number.isFinite(Number(opts.timeoutMs))
      ? Math.max(1000, Math.min(60000, Number(opts.timeoutMs)))
      : 20000;
    let timedOut = false;
    const timeoutId = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const abortFromCaller = function () {
      controller.abort(externalSignal.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) abortFromCaller();
      else externalSignal.addEventListener('abort', abortFromCaller, { once: true });
    }

    let res;
    try {
      res = await fetch(url, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
        signal: controller.signal
      });
    } catch (error) {
      if (timedOut) {
        const timeoutError = new Error('Сервер не ответил за ' + Math.round(timeoutMs / 1000) + ' с. Проверьте соединение и повторите попытку.');
        timeoutError.code = 'REQUEST_TIMEOUT';
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) externalSignal.removeEventListener('abort', abortFromCaller);
    }

    // An expired request (or an explicit alternate bearer) must never log out
    // a newer session. Compare both the token and the monotonic revision.
    const currentToken = window.USER_TOKEN || localStorage.getItem('zt_user');
    const currentAuthorization = currentToken ? 'Bearer ' + currentToken : null;
    if (res.status === 401 && (Number(window.__authSessionRevision) || 0) === sessionRevision &&
        token === currentToken && requestAuthorization === currentAuthorization) {
      window.__ztAuthDead = true;
      if (typeof window.setUser === 'function') {
        window.setUser(null, null);
      } else {
        // PR-92 review: fallback-ветка (bundle не загрузился) обязана чистить
        // и role-hint, иначе устаревший data-staff-role оставляет резерв рядов.
        localStorage.removeItem('zt_user');
        try { localStorage.removeItem('zt_role'); } catch (_) {}
        var rootEl = document.documentElement;
        rootEl.removeAttribute('data-staff-role');
        rootEl.setAttribute('data-staff-ready', '1');
        window.USER_TOKEN = null;
        window.me = null;
      }
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      const err = new Error(data.error || 'Ошибка ' + res.status);
      err.status = res.status;
      err.code = res.status;
      err.data = data;
      throw err;
    }

    return data;
  }
  /* ── 2. Системные уведомления: toast() ── */
  function toast(msg, icon, action) {
    if (!msg) return;

    let host = document.getElementById('toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toasts';
      host.className = 'toasts';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      host.setAttribute('aria-atomic', 'true');
      document.body.appendChild(host);
    }

    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    host.setAttribute('aria-atomic', 'true');
    const t = document.createElement('div');
    t.className = 'toast';
    t.style.pointerEvents = (typeof action === 'function') ? 'auto' : 'none';
    const ic = icon !== undefined ? icon : 'ℹ️';
    const safeMsg = typeof esc === 'function' ? esc(msg) : String(msg);

    t.innerHTML = (ic ? '<span style="font-size:18px">' + ic + '</span> ' : '') + '<span>' + safeMsg + '</span>';

    if (typeof action === 'function') {
      t.style.cursor = 'pointer';
      t.addEventListener('click', function () {
        try { action(); } catch (_) {}
        t.remove();
      });
    }

    host.appendChild(t);

    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () {
        t.remove();
      }, 300);
    }, Math.max(2200, Math.min(7000, 1800 + String(msg).length * 24)));

    return t;
  }

  /* ── 3. Индикатор даты обновления меню: renderUpd() ── */
  function renderUpd() {
    const u = document.getElementById('updWhen');
    const ud = document.getElementById('updWhenD');
    if (!u && !ud) return;

    const ts = (typeof meta !== 'undefined' && meta && meta.updatedAt) ? meta.updatedAt : Date.now();
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    const formatted = pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + ' в ' + pad(d.getHours()) + ':' + pad(d.getMinutes());

    if (u) u.textContent = formatted;
    if (ud) ud.textContent = formatted;
  }

  /* ── Экспорт в глобальную область видимости (контракт F1.3) ── */
  window.api = api;
  window.toast = toast;
  window.renderUpd = renderUpd;
})();

/* PERF-P0 v3: in-flight дедуп одинаковых GET (4× /api/orders/mine и т.п.) */
(function () {
  if (typeof api !== 'function' || api.__dedup) return;
  var orig = api;
  var inflight = {};
  var wrapped = function (path, opts) {
    var m = (opts && opts.method) || 'GET';
    // A caller-owned AbortSignal must never cancel another consumer's shared GET.
    if (m !== 'GET' || (opts && (opts.headers || opts.signal))) return orig.apply(this, arguments);
    var token = (typeof USER_TOKEN !== 'undefined' && USER_TOKEN) || localStorage.getItem('zt_user') || '';
    var k = String(Number(window.__authSessionRevision) || 0) + '|' + String(token) + '|' + String(path);
    if (inflight[k]) return inflight[k];
    var p = orig.apply(this, arguments);
    p.then(function () { delete inflight[k]; }, function () { delete inflight[k]; });
    inflight[k] = p;
    return p;
  };
  wrapped.__dedup = true;
  window.api = wrapped;
})();
