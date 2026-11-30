const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 28;
const MAX_STORED_SAMPLES = 50_000;

export function maintainWebVitalsStorage(database, now = Date.now()) {
  const cutoff = now - RETENTION_DAYS * DAY_MS;
  database.prepare('DELETE FROM web_vitals WHERE created_at < ?').run(cutoff);

  const count = database.prepare('SELECT COUNT(*) AS count FROM web_vitals').get().count;
  const excess = Math.max(0, count - MAX_STORED_SAMPLES);
  if (excess > 0) {
    database.prepare(`
      DELETE FROM web_vitals
      WHERE rowid IN (
        SELECT rowid FROM web_vitals
        ORDER BY created_at ASC, rowid ASC
        LIMIT ?
      )
    `).run(excess);
  }

  return count - excess;
}

export function startWebVitalsMaintenance(database, options = {}) {
  const intervalMs = options.intervalMs ?? 60_000;
  const clock = options.clock || Date.now;
  const setIntervalFn = options.setIntervalFn || setInterval;
  const clearIntervalFn = options.clearIntervalFn || clearInterval;
  const logError = options.logError || (error => {
    console.error('[vitals] scheduled retention maintenance failed', error);
  });

  const runMaintenance = () => {
    try {
      maintainWebVitalsStorage(database, clock());
    } catch (error) {
      logError(error);
    }
  };

  // Sweep at startup, then independently of incoming measurement traffic.
  runMaintenance();
  const timer = setIntervalFn(runMaintenance, intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  return () => clearIntervalFn(timer);
}
