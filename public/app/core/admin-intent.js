/* Pending administrative writes are scoped to actor and tab. A retry must
   keep both the original UUID and payload; it is never dispatched automatically. */
(function () {
  'use strict';
  function key(scope) {
    return 'zt_admin_intent:' + JSON.stringify([window.me?.id ?? null, scope]);
  }
  function read(scope) {
    if (!window.me?.id) return null;
    const raw = sessionStorage.getItem(key(scope));
    if (raw === null) return null;
    const intent = JSON.parse(raw);
    if (!intent || typeof intent.payload !== 'object' || !intent.payload ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(intent.operation_id)) {
      throw new Error('Не удалось прочитать незавершённую операцию');
    }
    return intent;
  }
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
    return value;
  }
  const inFlight = new Set();
  async function send(scope, path, method, payload, validate) {
    if (window.me?.role !== 'admin' || !window.USER_TOKEN) throw new Error('Нужен доступ администратора');
    const storageKey = key(scope);
    if (inFlight.has(storageKey)) throw new Error('Дождитесь результата операции');
    let intent = read(scope);
    if (intent && JSON.stringify(canonical(intent.payload)) !== JSON.stringify(canonical(payload))) {
      throw new Error('Сначала повторите исходную операцию без изменений. Откройте форму заново.');
    }
    if (!intent) {
      intent = { operation_id: window.crypto.randomUUID(), payload };
      sessionStorage.setItem(storageKey, JSON.stringify(intent));
    }
    inFlight.add(storageKey);
    try {
      const result = await api(path, { method, body: { ...intent.payload, operation_id: intent.operation_id } });
      if (result?.ok !== true || (validate && !validate(result))) throw new Error('Некорректный ответ сервера');
      sessionStorage.removeItem(storageKey);
      return result;
    } catch (error) {
      if ([400,409].includes(error.status)) {
        sessionStorage.removeItem(storageKey);
        throw error;
      }
      throw new Error('Результат не подтверждён. Повторите исходную операцию с тем же ключом.', { cause: error });
    } finally { inFlight.delete(storageKey); }
  }
  window.adminIntent = { read, send };
})();
