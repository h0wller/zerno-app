import { z } from 'zod';

const ratingThresholds = Object.freeze({
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
});

const metricSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.enum(['LCP', 'INP', 'CLS']),
  value: z.number().finite().min(0).max(120000),
}).strict().superRefine((metric, context) => {
  if (metric.name === 'CLS' && metric.value > 10) {
    context.addIssue({
      code: 'custom',
      path: ['value'],
      message: 'CLS must be at most 10',
    });
  }
});

export const webVitalsPayloadSchema = z.object({
  v: z.literal(1),
  brand: z.enum(['coffee', 'delivery']),
  device: z.enum(['mobile', 'desktop']),
  metrics: z.array(metricSchema).min(1).max(3),
}).strict().superRefine((payload, context) => {
  const seen = new Set();
  payload.metrics.forEach((metric, index) => {
    const key = metric.id + ':' + metric.name;
    if (seen.has(key)) {
      context.addIssue({
        code: 'custom',
        path: ['metrics', index, 'id'],
        message: 'Duplicate metric identifier',
      });
    }
    seen.add(key);
  });
});

export function getWebVitalRating(name, value) {
  const thresholds = ratingThresholds[name];
  if (!thresholds || !Number.isFinite(value) || value < 0) {
    throw new TypeError('Unsupported Core Web Vital measurement');
  }
  if (value <= thresholds[0]) return 'good';
  if (value <= thresholds[1]) return 'needs-improvement';
  return 'poor';
}

export function summarizeWebVitals(rows) {
  const groups = new Map();

  for (const row of rows) {
    const day = new Date(row.created_at).toISOString().slice(0, 10);
    const key = [day, row.name, row.brand, row.device].join('|');
    let group = groups.get(key);
    if (!group) {
      group = {
        day,
        metric: row.name,
        brand: row.brand,
        device: row.device,
        values: [],
        ratingCounts: { good: 0, 'needs-improvement': 0, poor: 0 },
      };
      groups.set(key, group);
    }
    group.values.push(Number(row.value));
    if (Object.hasOwn(group.ratingCounts, row.rating)) {
      group.ratingCounts[row.rating] += 1;
    }
  }

  return [...groups.values()].map(group => {
    const values = group.values.sort((a, b) => a - b);
    const p75Index = Math.max(0, Math.ceil(values.length * 0.75) - 1);
    return {
      day: group.day,
      metric: group.metric,
      brand: group.brand,
      device: group.device,
      samples: values.length,
      p75: values[p75Index],
      ratingCounts: group.ratingCounts,
    };
  }).sort((a, b) =>
    a.day.localeCompare(b.day) ||
    a.brand.localeCompare(b.brand) ||
    a.device.localeCompare(b.device) ||
    a.metric.localeCompare(b.metric)
  );
}
