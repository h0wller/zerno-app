/* public/app/core/notify.js — единое управление каналами уведомлений профиля. */
(function () {
    'use strict';
    let pending = null, unknown = false, notifyRevision = 0;
    const sessionKey = () => JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null]);
    let session = sessionKey();
    function isCurrent(operation) {
        return pending === operation && operation.session === sessionKey();
    }
    function syncNotifyAll() {
        const telegram = document.getElementById('ntTg2');
        const browser = document.getElementById('ntWeb2');
        const status = document.getElementById('notifySettingsStatus');
        const retry = document.getElementById('notifySettingsRetry');
        const busy = pending?.session === sessionKey();
        const disabled = !window.me || !window.USER_TOKEN || busy || unknown;
        if (telegram) {
            telegram.disabled = disabled;
            if (!busy) telegram.checked = !!window.me && window.me.notify_tg !== 0;
        }
        if (browser) {
            browser.disabled = disabled;
            if (!busy) browser.checked = !!window.me && window.me.notify_web !== 0;
        }
        if (status) {
            status.hidden = !busy && !unknown;
            status.textContent = busy ? 'Проверяем настройки…' : unknown ? 'Не удалось подтвердить настройки. Показаны последние известные значения.' : '';
        }
        if (retry) {
            retry.hidden = !unknown;
            retry.disabled = busy || !window.me || !window.USER_TOKEN;
        }
    }
    function acceptPreferences(response, operation) {
        const customer = response?.customer;
        if (!isCurrent(operation) || !customer || String(customer.id) !== String(window.me?.id)) return false;
        if (![0, 1, true, false].includes(customer.notify_tg) || ![0, 1, true, false].includes(customer.notify_web)) return false;
        window.me.notify_tg = Number(customer.notify_tg);
        window.me.notify_web = Number(customer.notify_web);
        unknown = false;
        return true;
    }
    async function readPreferences(operation) {
        const response = await api('/me', { headers: {} });
        if (!acceptPreferences(response, operation) && isCurrent(operation)) throw new Error('Некорректный ответ настроек');
    }
    async function refreshNotifySettings() {
        if (!window.me || !window.USER_TOKEN || pending?.session === sessionKey()) return;
        const operation = { session: sessionKey() };
        pending = operation;
        notifyRevision++;
        syncNotifyAll();
        try {
            await readPreferences(operation);
        } catch (error) {
            if (isCurrent(operation)) {
                unknown = true;
                toast(error.message, '⚠️');
            }
        } finally {
            if (isCurrent(operation)) {
                pending = null;
                notifyRevision++;
                syncNotifyAll();
                if (!unknown && typeof window.refreshPushBtn === 'function') window.refreshPushBtn();
            }
        }
    }
    async function applyNotify(telegram, browser) {
        if (!window.me || !window.USER_TOKEN || unknown || pending?.session === sessionKey()) return;
        const operation = { session: sessionKey() };
        pending = operation;
        notifyRevision++;
        syncNotifyAll();
        try {
            const response = await api('/me/notify', {
                method: 'PUT', body: { tg: telegram ? 1 : 0, web: browser ? 1 : 0 }
            });
            if (!isCurrent(operation)) return;
            if (!acceptPreferences(response, operation)) throw new Error('Некорректный ответ настроек');
            const channels = window.me.notify_tg && window.me.notify_web ? 'Telegram и браузер'
                : window.me.notify_tg ? 'Telegram' : window.me.notify_web ? 'браузер' : 'ни один канал';
            toast('Настройки уведомлений сохранены: ' + channels + '.', '🔔');
        } catch (error) {
            if (!isCurrent(operation)) return;
            unknown = true;
            toast('Не удалось подтвердить сохранение: ' + error.message, '⚠️');
            try { await readPreferences(operation); } catch (_) {}
        } finally {
            if (isCurrent(operation)) {
                pending = null;
                notifyRevision++;
                syncNotifyAll();
                if (!unknown && typeof window.refreshPushBtn === 'function') window.refreshPushBtn();
            }
        }
    }
    window.ztBus?.on('auth:user-changed', () => {
        if (session === sessionKey()) return;
        session = sessionKey();
        notifyRevision++;
        pending = null;
        unknown = false;
        syncNotifyAll();
    });
    window.getNotifyRevision = () => notifyRevision;
    window.syncNotifyAll = syncNotifyAll;
    window.syncNotifyUI = syncNotifyAll;
    window.applyNotify = applyNotify;
    window.refreshNotifySettings = refreshNotifySettings;
    setTimeout(syncNotifyAll, 400);
})();
