import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getWebVitalRating,
  summarizeWebVitals,
  webVitalsPayloadSchema,
} from '../../server/domain/web-vitals.js';

test('Core Web Vitals ratings use the published good and needs-improvement thresholds', () => {
  assert.equal(getWebVitalRating('LCP', 2500), 'good');
  assert.equal(getWebVitalRating('LCP', 2501), 'needs-improvement');
  assert.equal(getWebVitalRating('LCP', 4000), 'needs-improvement');
  assert.equal(getWebVitalRating('LCP', 4001), 'poor');

  assert.equal(getWebVitalRating('INP', 200), 'good');
  assert.equal(getWebVitalRating('INP', 201), 'needs-improvement');
  assert.equal(getWebVitalRating('INP', 500), 'needs-improvement');
  assert.equal(getWebVitalRating('INP', 501), 'poor');

  assert.equal(getWebVitalRating('CLS', 0.1), 'good');
  assert.equal(getWebVitalRating('CLS', 0.1001), 'needs-improvement');
  assert.equal(getWebVitalRating('CLS', 0.25), 'needs-improvement');
  assert.equal(getWebVitalRating('CLS', 0.2501), 'poor');
});

test('RUM ingestion schema accepts only the minimal anonymous metric contract', () => {
  const valid = {
    v: 1,
    brand: 'coffee',
    device: 'mobile',
    metrics: [{ id: 'v4-page-metric-1', name: 'LCP', value: 1820 }],
  };
  assert.equal(webVitalsPayloadSchema.safeParse(valid).success, true);

  assert.equal(webVitalsPayloadSchema.safeParse({ ...valid, customerId: 'guest-1' }).success, false);
  assert.equal(webVitalsPayloadSchema.safeParse({ ...valid, path: '/checkout?phone=secret' }).success, false);
  assert.equal(webVitalsPayloadSchema.safeParse({ ...valid, brand: 'unknown' }).success, false);
  assert.equal(webVitalsPayloadSchema.safeParse({ ...valid, device: 'tablet' }).success, false);
  assert.equal(webVitalsPayloadSchema.safeParse({
    ...valid,
    metrics: [{ id: 'x', name: 'CLS', value: 10.1 }],
  }).success, false);
  assert.equal(webVitalsPayloadSchema.safeParse({
    ...valid,
    metrics: [
      { id: 'same', name: 'LCP', value: 1000 },
      { id: 'same', name: 'LCP', value: 1200 },
    ],
  }).success, false);
});

test('summary groups by day, metric, brand and device and computes nearest-rank p75', () => {
  const rows = [1000, 2000, 3000, 5000].map((value, index) => ({
    name: 'LCP',
    value,
    rating: getWebVitalRating('LCP', value),
    brand: 'coffee',
    device: 'mobile',
    created_at: Date.parse('2026-11-30T08:00:00.000Z') + index,
  }));
  rows.push({
    name: 'LCP',
    value: 900,
    rating: 'good',
    brand: 'delivery',
    device: 'desktop',
    created_at: Date.parse('2026-11-30T08:30:00.000Z'),
  });

  const result = summarizeWebVitals(rows);
  assert.equal(result.length, 2);

  const coffee = result.find(row => row.brand === 'coffee');
  assert.deepEqual(coffee, {
    day: '2026-11-30',
    metric: 'LCP',
    brand: 'coffee',
    device: 'mobile',
    samples: 4,
    p75: 3000,
    ratingCounts: { good: 2, 'needs-improvement': 1, poor: 1 },
  });
});
