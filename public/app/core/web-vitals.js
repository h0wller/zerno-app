import { onCLS, onINP, onLCP } from 'web-vitals';

const METRIC_NAMES = new Set(['LCP', 'INP', 'CLS']);
const AUDIT_QUERY = /(?:[?&])(?:lighthouse|clean)=1(?:&|$)/i;

const initialSearch = String(window.__initialSearch || location.search || '');
const isAutomation = typeof navigator !== 'undefined' && navigator.webdriver === true;
const isLighthouseAudit = AUDIT_QUERY.test(initialSearch) ||
  AUDIT_QUERY.test(location.search) ||
  /Chrome-Lighthouse|Lighthouse|moto g power/i.test(navigator.userAgent || '');

if (!isAutomation && !isLighthouseAudit) {
  function reportMetric(metric) {
    // Only anonymous guest storefront measurements are included.
    if (window.mode !== 'guest' || window.__brandSplashPending === true) return;

    const brand = window.brand;
    const name = String(metric && metric.name || '');
    const id = String(metric && metric.id || '');
    const value = Number(metric && metric.value);

    if (
      !METRIC_NAMES.has(name) ||
      !['coffee', 'delivery'].includes(brand) ||
      !id ||
      id.length > 100 ||
      !Number.isFinite(value) ||
      value < 0 ||
      (name !== 'CLS' && value === 0)
    ) {
      return;
    }

    const device = window.matchMedia('(max-width: 1023px)').matches ? 'mobile' : 'desktop';
    const body = JSON.stringify({
      v: 1,
      brand,
      device,
      metrics: [{ id, name, value }],
    });

    // Keep the payload intentionally small. No path, referrer, user ID, session
    // token, user-agent, attribution entries or IP address is added to the body.
    try {
      if (
        typeof navigator.sendBeacon === 'function' &&
        typeof Blob === 'function' &&
        navigator.sendBeacon('/api/vitals', new Blob([body], { type: 'application/json' }))
      ) {
        return;
      }
    } catch {
      // Fall back to a keepalive request when the browser cannot queue a beacon.
    }

    try {
      fetch('/api/vitals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
      }).catch(() => {});
    } catch {
      // Performance reporting must never interfere with the storefront.
    }
  }

  onCLS(reportMetric);
  onINP(reportMetric);
  onLCP(reportMetric);
}
