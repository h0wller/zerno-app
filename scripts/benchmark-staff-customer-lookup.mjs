import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ph10 } from '../server/utils/phone.js';

const sizes = [1_882, 10_000, 100_000];
const targetPhone = '+7 900 123-45-67';
const targetDigits = ph10(targetPhone);
const repetitions = new Map([
  [1_882, 100],
  [10_000, 50],
  [100_000, 25]
]);

function percentile(samples, fraction) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function measure(fn, count) {
  for (let i = 0; i < 3; i += 1) fn();
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    const started = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  return {
    p50_ms: Number(percentile(samples, 0.5).toFixed(4)),
    p95_ms: Number(percentile(samples, 0.95).toFixed(4))
  };
}

function formatPhone(digits) {
  return `+7 ${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8, 10)}`;
}

function buildDatabase(size) {
  const database = new Database(':memory:');
  database.exec(`CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT,
    phone TEXT NOT NULL,
    phone10 TEXT,
    stamps INTEGER,
    free INTEGER,
    cups INTEGER,
    qr TEXT,
    created_at TEXT,
    role TEXT,
    tg TEXT,
    pin TEXT,
    verified INTEGER,
    welcome INTEGER,
    actcode TEXT,
    notify_tg INTEGER,
    notify_web INTEGER,
    consent TEXT,
    src TEXT,
    qr_done INTEGER
  )`);

  const insert = database.prepare(`
    INSERT INTO customers (
      name, phone, phone10, stamps, free, cups, qr, created_at, role, tg, pin,
      verified, welcome, actcode, notify_tg, notify_web, consent, src, qr_done
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertBatch = database.transaction((count) => {
    for (let i = 0; i < count - 1; i += 1) {
      const phone = formatPhone(String(2_000_000_000 + i));
      insert.run(
        `Synthetic Customer ${i}`, phone, ph10(phone),
        0, 0, 0, `Z-BENCH-${i}`, '2026-01-01T00:00:00.000Z', 'guest',
        null, '', 1, 0, null, 1, 1, '', '', 0
      );
    }
    insert.run(
      'Synthetic Target', targetPhone, targetDigits, 0, 0, 0, 'Z-BENCH-TARGET',
      '2026-01-01T00:00:00.000Z', 'guest', null, '', 1, 0, null, 1, 1, '', '', 0
    );
  });
  insertBatch(size);
  database.exec('CREATE INDEX idx_bench_customers_phone10 ON customers(phone10)');
  return database;
}

function verifyLegacyDuplicates() {
  const database = new Database(':memory:');
  try {
    database.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, phone TEXT NOT NULL, phone10 TEXT)');
    database.exec('CREATE INDEX idx_customers_phone10 ON customers(phone10)');
    const formats = [
      '+7 900 123-45-67',
      '8 (900) 123-45-67',
      '7 9001234567',
      '9001234567'
    ];
    const insert = database.prepare('INSERT INTO customers (phone,phone10) VALUES (?,?)');
    formats.forEach((phone, index) => insert.run(phone, index < 2 ? ph10(phone) : null));

    const indexed = database.prepare('SELECT id FROM customers WHERE phone10=? ORDER BY id').all(targetDigits);
    const legacy = database.prepare('SELECT id,phone FROM customers WHERE phone10 IS NULL')
      .all().filter(row => ph10(row.phone) === targetDigits);
    const matches = indexed.concat(legacy).sort((a, b) => a.id - b.id);
    assert.equal(matches.length, formats.length, 'indexed and legacy rows must all preserve canonical duplicates');
    const plan = database.prepare('EXPLAIN QUERY PLAN SELECT id FROM customers WHERE phone10=?')
      .all(targetDigits).map(row => row.detail);
    assert(plan.some(detail => detail.includes('idx_customers_phone10')), plan.join('; '));
    return {
      canonical_duplicates: matches.length,
      indexed_rows: indexed.length,
      legacy_null_fallback_rows: legacy.length,
      query_plan: plan
    };
  } finally {
    database.close();
  }
}

function benchmarkRouteEquivalentLookup() {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE customers (
        id TEXT PRIMARY KEY, name TEXT, phone TEXT NOT NULL, phone10 TEXT,
        stamps INTEGER DEFAULT 0, free INTEGER DEFAULT 0, cups INTEGER DEFAULT 0,
        qr TEXT, role TEXT DEFAULT 'guest', verified INTEGER DEFAULT 1,
        welcome INTEGER DEFAULT 0, tg TEXT, notify_tg INTEGER DEFAULT 1,
        notify_web INTEGER DEFAULT 1
      );
      CREATE TABLE history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, ts TEXT, a TEXT, by TEXT
      );
    `);
    const insertCustomer = database.prepare(`
      INSERT INTO customers
        (id,name,phone,phone10,stamps,free,cups,qr,role,verified,welcome,tg,notify_tg,notify_web)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const insertHistory = database.prepare(
      'INSERT INTO history(cid,ts,a,by) VALUES(?,?,?,?)'
    );
    const targetFormats = [
      '+7 900 123-45-67',
      '8 (900) 123-45-67',
      '7 9001234567'
    ];
    const seed = database.transaction(() => {
      for (let index = 0; index < 10_000; index += 1) {
        const id = `customer-${index}`;
        const phone = index < targetFormats.length
          ? targetFormats[index]
          : formatPhone(String(2_100_000_000 + index));
        insertCustomer.run(
          id, `Synthetic Customer ${index}`, phone, ph10(phone),
          index % 10, 0, index % 20, `QR-${index}`, 'guest', 1, 0, null, 1, 1
        );
        const historyCount = index < targetFormats.length ? 14 : 2;
        for (let row = 0; row < historyCount; row += 1) {
          insertHistory.run(id, `2026-01-01T00:00:${String(row).padStart(2, '0')}.000Z`, `Action ${row}`, 'Кассир');
        }
      }
    });
    seed();
    database.exec('CREATE INDEX idx_route_bench_customer_phone10 ON customers(phone10)');

    const allCustomers = database.prepare('SELECT * FROM customers ORDER BY rowid');
    const exactIndexed = database.prepare(
      'SELECT * FROM customers WHERE phone10=? ORDER BY rowid'
    );
    const historyForCustomer = database.prepare(
      'SELECT ts,a,by FROM history WHERE cid=? ORDER BY id DESC LIMIT 10'
    );
    const serializeCustomer = (customer, history) => ({
      id: customer.id,
      name: customer.name,
      phone: customer.phone,
      stamps: customer.stamps,
      free: customer.free,
      cups: customer.cups,
      qr: customer.qr,
      role: customer.role || 'guest',
      verified: customer.verified ? 1 : 0,
      welcome: customer.welcome ? 1 : 0,
      tg: customer.tg ? 1 : 0,
      notify_tg: customer.notify_tg !== 0 ? 1 : 0,
      notify_web: customer.notify_web !== 0 ? 1 : 0,
      history
    });

    const loadBatchedHistory = (ids) => {
      const grouped = new Map(ids.map(id => [id, []]));
      for (let offset = 0; offset < ids.length; offset += 500) {
        const batch = ids.slice(offset, offset + 500);
        if (!batch.length) continue;
        const placeholders = batch.map(() => '?').join(',');
        const rows = database.prepare(`
          SELECT cid,ts,a,by
          FROM (
            SELECT cid,ts,a,by,
              ROW_NUMBER() OVER (PARTITION BY cid ORDER BY id DESC) AS history_rank
            FROM history
            WHERE cid IN (${placeholders})
          )
          WHERE history_rank <= 10
          ORDER BY cid ASC,history_rank ASC
        `).all(...batch);
        for (const row of rows) grouped.get(row.cid).push({ ts: row.ts, a: row.a, by: row.by });
      }
      return grouped;
    };
    const legacyRoute = () => {
      const matches = allCustomers.all().filter(customer => ph10(customer.phone) === targetDigits);
      return matches.map(customer => serializeCustomer(
        customer, historyForCustomer.all(customer.id)
      ));
    };
    const scanWithBatchedHistory = () => {
      const matches = allCustomers.all().filter(customer => ph10(customer.phone) === targetDigits);
      const grouped = loadBatchedHistory(matches.map(customer => customer.id));
      return matches.map(customer => serializeCustomer(customer, grouped.get(customer.id)));
    };
    const optimizedCandidate = () => {
      const matches = exactIndexed.all(targetDigits);
      const grouped = loadBatchedHistory(matches.map(customer => customer.id));
      return matches.map(customer => serializeCustomer(customer, grouped.get(customer.id)));
    };

    const expected = legacyRoute();
    const batchOnly = scanWithBatchedHistory();
    const actual = optimizedCandidate();
    assert.deepEqual(batchOnly, expected, 'batched history must preserve the complete cust() response');
    assert.deepEqual(actual, expected, 'indexed exact-phone route must preserve complete cust() response');
    assert.equal(expected.length, targetFormats.length, 'all canonical duplicates must be preserved');
    assert.ok(expected.every(customer => customer.history.length === 10), 'history remains capped at ten newest rows');

    const legacyTiming = measure(legacyRoute, 30);
    const batchOnlyTiming = measure(scanWithBatchedHistory, 30);
    const candidateTiming = measure(optimizedCandidate, 100);
    const legacyHistoryQueries = expected.length;
    const optimizedHistoryQueries = expected.length ? 1 : 0;
    const queryPlan = database.prepare('EXPLAIN QUERY PLAN SELECT * FROM customers WHERE phone10=? ORDER BY rowid')
      .all(targetDigits).map(row => row.detail);
    assert(queryPlan.some(detail => detail.includes('idx_route_bench_customer_phone10')), queryPlan.join('; '));
    return {
      customer_rows: 10_000,
      exact_phone_matches: expected.length,
      history_rows_seeded_per_match: 14,
      history_rows_returned_per_match: 10,
      legacy_customer_scan: 'SELECT * + JavaScript ph10 filter',
      candidate_customer_lookup: 'indexed SQLite phone10 column',
      legacy_history_queries: legacyHistoryQueries,
      candidate_history_queries: optimizedHistoryQueries,
      legacy_full_route_n_plus_1: legacyTiming,
      full_scan_with_batched_history: batchOnlyTiming,
      indexed_and_batched_candidate: candidateTiming,
      history_batch_p50_speedup: Number((legacyTiming.p50_ms / batchOnlyTiming.p50_ms).toFixed(2)),
      combined_p50_speedup: Number((legacyTiming.p50_ms / candidateTiming.p50_ms).toFixed(2)),
      candidate_query_plan: queryPlan,
      equivalence: 'deepStrictEqual complete response objects'
    };
  } finally {
    database.close();
  }
}

function benchmarkStaffCreateReuseLookup() {
  const targetPhone = '+7 900 123-45-67';
  const targetDigits = ph10(targetPhone);
  const sizes = [1_882, 10_000, 100_000];
  const repetitions = new Map([[1_882, 75], [10_000, 40], [100_000, 20]]);
  const results = [];

  for (const size of sizes) {
    const database = new Database(':memory:');
    try {
      database.exec(`
        CREATE TABLE customers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          phone TEXT NOT NULL,
          phone10 TEXT,
          pin TEXT NOT NULL DEFAULT '',
          verified INTEGER NOT NULL DEFAULT 0
        );
      `);
      const insert = database.prepare(
        'INSERT INTO customers (id,name,phone,phone10,pin,verified) VALUES (?,?,?,?,?,?)'
      );
      const seed = database.transaction(() => {
        insert.run('target-indexed-first', 'Indexed first', targetPhone, targetDigits, 'pin-hash-1', 1);
        insert.run('target-legacy', 'Legacy duplicate', '8 (900) 123-45-67', null, '', 0);
        insert.run('target-indexed-third', 'Indexed third', '7 9001234567', targetDigits, 'pin-hash-3', 1);
        for (let index = 0; index < size - 3; index += 1) {
          const phone = formatPhone(String(2_200_000_000 + index));
          insert.run(
            `customer-${index}`,
            `Synthetic Customer ${index}`,
            phone,
            ph10(phone),
            '',
            1
          );
        }
      });
      seed();
      database.exec('CREATE INDEX idx_staff_create_phone10 ON customers(phone10)');

      const fullTable = database.prepare('SELECT * FROM customers');
      const indexedRows = database.prepare(
        'SELECT rowid AS __rowid, * FROM customers WHERE phone10=?'
      );
      const legacyRows = database.prepare(
        'SELECT rowid AS __rowid, * FROM customers WHERE phone10 IS NULL'
      );

      const fullScan = () => fullTable.all()
        .filter(customer => ph10(customer.phone) === targetDigits);
      const indexedWithLegacyFallback = () => {
        const indexed = indexedRows.all(targetDigits)
          .filter(customer => ph10(customer.phone) === targetDigits);
        const legacy = legacyRows.all()
          .filter(customer => ph10(customer.phone) === targetDigits);
        return indexed.concat(legacy)
          .sort((left, right) => left.__rowid - right.__rowid)
          .map(({ __rowid, ...customer }) => customer);
      };

      const expected = fullScan();
      const actual = indexedWithLegacyFallback();
      assert.deepEqual(actual, expected, 'indexed lookup must preserve all complete customer rows and row order');
      assert.equal(actual.length, 3, 'indexed and legacy duplicates must all be reported to the ambiguity guard');

      const reps = repetitions.get(size);
      const legacyTiming = measure(fullScan, reps);
      const candidateTiming = measure(indexedWithLegacyFallback, reps);
      const indexedPlan = database.prepare(
        'EXPLAIN QUERY PLAN SELECT rowid,* FROM customers WHERE phone10=?'
      ).all(targetDigits).map(row => row.detail);
      const legacyPlan = database.prepare(
        'EXPLAIN QUERY PLAN SELECT rowid,* FROM customers WHERE phone10 IS NULL'
      ).all().map(row => row.detail);
      assert(indexedPlan.some(detail => detail.includes('idx_staff_create_phone10')), indexedPlan.join('; '));
      assert(legacyPlan.some(detail => detail.includes('idx_staff_create_phone10')), legacyPlan.join('; '));

      results.push({
        rows: size,
        repetitions: reps,
        exact_phone_matches: expected.length,
        legacy_full_table_scan: legacyTiming,
        indexed_phone10_plus_null_fallback: candidateTiming,
        p50_speedup: Number((legacyTiming.p50_ms / candidateTiming.p50_ms).toFixed(1)),
        indexed_query_plan: indexedPlan,
        legacy_fallback_query_plan: legacyPlan,
        equivalence: 'deepStrictEqual complete customer rows and row order'
      });
    } finally {
      database.close();
    }
  }
  return results;
}

const results = [];
for (const size of sizes) {
  const database = buildDatabase(size);
  try {
    const scan = database.prepare('SELECT * FROM customers');
    const indexed = database.prepare('SELECT * FROM customers WHERE phone10=? ORDER BY id');
    const expected = scan.all().filter(row => ph10(row.phone) === targetDigits).map(row => row.id);
    const actual = indexed.all(targetDigits).map(row => row.id);
    assert.deepEqual(actual, expected, `indexed lookup must match full scan at ${size} rows`);
    assert.equal(actual.length, 1, 'the synthetic target must be unique');

    const queryPlan = database.prepare('EXPLAIN QUERY PLAN SELECT * FROM customers WHERE phone10=? ORDER BY id')
      .all(targetDigits)
      .map(row => row.detail);
    assert(
      queryPlan.some(detail => detail.includes('idx_bench_customers_phone10')),
      'SQLite must use the canonical phone index'
    );

    const reps = repetitions.get(size);
    const scanTiming = measure(() => {
      const rows = scan.all();
      return rows.filter(row => ph10(row.phone) === targetDigits);
    }, reps);
    const indexedTiming = measure(() => indexed.all(targetDigits), reps);

    results.push({
      rows: size,
      repetitions: reps,
      full_scan_js_filter: scanTiming,
      indexed_sql_lookup: indexedTiming,
      p50_speedup: Number((scanTiming.p50_ms / indexedTiming.p50_ms).toFixed(1)),
      query_plan: queryPlan
    });
  } finally {
    database.close();
  }
}

const legacyDuplicateMatches = verifyLegacyDuplicates();
console.log(JSON.stringify({
  benchmark: 'F-005 staff customer exact-phone lookup',
  note: 'Synthetic in-memory SQLite benchmark; excludes Express, application startup migration, HTTP, production storage and live customer data. Canonical digits are persisted in phone10; legacy/external rows with NULL phone10 are checked by the fallback path.',
  legacy_duplicate_verification: legacyDuplicateMatches,
  route_equivalent_lookup: benchmarkRouteEquivalentLookup(),
  staff_create_reuse_lookup: benchmarkStaffCreateReuseLookup(),
  results
}, null, 2));
