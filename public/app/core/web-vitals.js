import { onCLS, onINP, onLCP } from 'web-vitals';

const METRIC_NAMES = new Set(['LCP', 'INP', 'CLS']);
const AUDIT_QUERY = /(?:[?&])(?:lighthouse|clean)=1(?:&|$)/i;
const initialSearch = String(window.__initialSearch || location.search || '');
const isAutomation = typeof navigator !== 'undefined' && navigator.webdriver === true;
const isLighthouseAudit =
  (typeof document !== 'undefined' && document.documentElement.classList.contains('is-audit')) ||
  AUDIT_QUERY.test(initialSearch) ||
  AUDIT_QUERY.test(location.search) ||
  /Chrome-Lighthouse|Lighthouse/i.test(navigator.userAgent || '');

// A navigation's measurements belong to the brand that first rendered its
// storefront. Delayed callbacks must not read the mutable SPA brand.
// If the initial chooser is visible, splash.js commits this context once.
let pageBrand = window.__brandSplashPending === true
  ? null
  : (['coffee', 'delivery'].includes(window.brand) ? window.brand : null);

if (
  pageBrand === null &&
  window.__brandSplashPending === true &&
  window.ztBus &&
  typeof window.ztBus.on === 'function'
) {
  window.ztBus.on('brand:selected', selection => {
    if (pageBrand !== null || !selection || selection.source !== 'splash') return;
    if (selection.brand === 'coffee' || selection.brand === 'delivery') {
      pageBrand = selection.brand;
    }
  });
}

if (!isAutomation && !isLighthouseAudit) {
  function reportMetric(metric) {
    // A metric without a committed initial brand must not be misattributed.
    if (window.mode !== 'guest' || pageBrand === null) return;

    const brand = pageBrand;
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
    ) return;

    const device = window.matchMedia('(max-width: 1023px)').matches ? 'mobile' : 'desktop';
    const body = JSON.stringify({ v: 1, brand, device, metrics: [{ id, name, value }] });

    // No path, referrer, user ID, session token, user-agent or IP is added.
    try {
      if (
        typeof navigator.sendBeacon === 'function' &&
        typeof Blob === 'function' &&
        navigator.sendBeacon('/api/vitals', new Blob([body], { type: 'application/json' }))
      ) return;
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
