import { initOrderStatusOutboxSchema } from './order-status-outbox-schema.js';
import { initOrderCreationOutboxSchema } from './order-creation-outbox-schema.js';
import { initChatMessageOperations } from '../domain/chat-message-operations.js';
import { initOrderEtaOutboxSchema } from './order-eta-outbox-schema.js';
import { db } from './connection.js';
import { USER_SESSION_TTL_MS } from '../utils/session-policy.js';
import { ph10 } from '../utils/phone.js';

export function ensureAuthSecuritySchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_rate_limits(
      key TEXT PRIMARY KEY,
      fails INTEGER NOT NULL DEFAULT 0,
      streak INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated ON auth_rate_limits(updated_at);

    CREATE TABLE IF NOT EXISTS auth_otp_send_limits(
      flow TEXT NOT NULL,
      phone_hash TEXT NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0,
      last_sent INTEGER NOT NULL,
      window_ends INTEGER NOT NULL,
      PRIMARY KEY(flow, phone_hash)
    );
  `);
}

export function initSchema() {
  ensureAuthSecuritySchema();
  db.exec(`
CREATE TABLE IF NOT EXISTS customers(
  id TEXT PRIMARY KEY, name TEXT, phone TEXT UNIQUE, phone10 TEXT,
  stamps INTEGER DEFAULT 0, free INTEGER DEFAULT 0, cups INTEGER DEFAULT 0,
  qr TEXT UNIQUE, created_at TEXT, role TEXT DEFAULT 'guest');
CREATE TABLE IF NOT EXISTS telegram_oidc_identities(
  issuer TEXT NOT NULL, client_id TEXT NOT NULL, subject TEXT NOT NULL,
  customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, PRIMARY KEY(issuer,client_id,subject));
CREATE TABLE IF NOT EXISTS history(
  id INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, ts TEXT, a TEXT, by TEXT);
CREATE TABLE IF NOT EXISTS menu(
  id TEXT PRIMARY KEY, cat TEXT, e TEXT, name TEXT, descr TEXT,
  comp TEXT, vol TEXT, price TEXT, tag TEXT, coffee INTEGER, is_on INTEGER DEFAULT 1, img TEXT);
CREATE TABLE IF NOT EXISTS tokens(
  token TEXT PRIMARY KEY, kind TEXT, ref TEXT, ts TEXT);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, w TEXT, a TEXT);
CREATE TABLE IF NOT EXISTS staff_loyalty_operations(
  operation_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  cid TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('stamp','redeem')),
  item TEXT NOT NULL DEFAULT '',
  ten INTEGER NOT NULL DEFAULT 0,
  msg TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_loyalty_actor ON staff_loyalty_operations(actor_id);
CREATE INDEX IF NOT EXISTS idx_staff_loyalty_customer ON staff_loyalty_operations(cid);
CREATE TABLE IF NOT EXISTS admin_operations(
  operation_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('menu-create','week-promo')),
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_operations_actor ON admin_operations(actor_id);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS promos(
  id TEXT PRIMARY KEY, code TEXT UNIQUE, kind TEXT, value INTEGER DEFAULT 1,
  active INTEGER DEFAULT 1, expires TEXT, maxuses INTEGER DEFAULT 0, uses INTEGER DEFAULT 0, created TEXT);
CREATE TABLE IF NOT EXISTS promo_use(
  id INTEGER PRIMARY KEY AUTOINCREMENT, promo TEXT, cid TEXT, ts TEXT);
CREATE TABLE IF NOT EXISTS subs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, sub TEXT UNIQUE, created TEXT);
CREATE TABLE IF NOT EXISTS chat(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT, who TEXT, text TEXT, ts TEXT,
  human INTEGER DEFAULT 0, read_g INTEGER DEFAULT 0, read_s INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS chat_meta(
  key TEXT PRIMARY KEY, closed INTEGER DEFAULT 0, staff_in INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS chat_access(
  key TEXT PRIMARY KEY, token_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_rate_limits(
  key TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0, window_started_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_chat_rate_limits_window ON chat_rate_limits(window_started_at);
CREATE TABLE IF NOT EXISTS web_vitals(
  metric_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(name IN ('LCP','INP','CLS')),
  value REAL NOT NULL CHECK(value >= 0),
  rating TEXT NOT NULL CHECK(rating IN ('good','needs-improvement','poor')),
  brand TEXT NOT NULL CHECK(brand IN ('coffee','delivery')),
  device TEXT NOT NULL CHECK(device IN ('mobile','desktop')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(metric_id, name)
);
CREATE INDEX IF NOT EXISTS idx_web_vitals_created_at ON web_vitals(created_at);
CREATE TABLE IF NOT EXISTS fcm(
  id INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, token TEXT UNIQUE, created TEXT);
  `);

  // Session expiry is additive and idempotent. Preserve the original issuance time
  // for legacy rows; malformed timestamps are treated as expired, never immortal.
  const tokenCols = db.prepare('PRAGMA table_info(tokens)').all().map(c => c.name);
  if (!tokenCols.includes('expires_at')) {
    db.exec('ALTER TABLE tokens ADD COLUMN expires_at INTEGER');
  }
  if (!tokenCols.includes('login_scope')) db.exec('ALTER TABLE tokens ADD COLUMN login_scope TEXT');
  const legacyTokens = db.prepare(
    'SELECT token, ts FROM tokens WHERE expires_at IS NULL'
  ).all();
  const backfillSessionExpiry = db.transaction(rows => {
    const updateExpiry = db.prepare('UPDATE tokens SET expires_at=? WHERE token=? AND expires_at IS NULL');
    for (const row of rows) {
      const issuedAt = Date.parse(row.ts);
      const expiresAt = Number.isFinite(issuedAt)
        ? issuedAt + USER_SESSION_TTL_MS
        : 0;
      updateExpiry.run(expiresAt, row.token);
    }
  });
  if (legacyTokens.length) backfillSessionExpiry(legacyTokens);
  db.exec('CREATE INDEX IF NOT EXISTS idx_tokens_expires_at ON tokens(expires_at)');

  /* миграции */
  const ccols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
  if (ccols.length && !ccols.includes('role')) db.exec(`ALTER TABLE customers ADD COLUMN role TEXT DEFAULT 'guest'`);
  if (ccols.length && !ccols.includes('phone10')) db.exec('ALTER TABLE customers ADD COLUMN phone10 TEXT');

  // Persist the exact canonicalization used by ph10(). NULL values are retained
  // as a safe fallback for external/legacy SQLite writes until they are backfilled.
  const legacyPhoneRows = db.prepare('SELECT id, phone FROM customers WHERE phone10 IS NULL').all();
  if (legacyPhoneRows.length) {
    const updatePhone10 = db.prepare('UPDATE customers SET phone10=? WHERE id=? AND phone10 IS NULL');
    db.transaction(rows => {
      for (const row of rows) updatePhone10.run(ph10(row.phone), row.id);
    })(legacyPhoneRows);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_customers_phone10 ON customers(phone10);
    CREATE TRIGGER IF NOT EXISTS trg_customers_phone10_invalidate
    AFTER UPDATE OF phone ON customers
    WHEN NEW.phone IS NOT OLD.phone
    BEGIN
      UPDATE customers SET phone10=NULL WHERE id=NEW.id;
    END;
  `);

  // Apply once across workers. Keep the prior configuration for rollback.
  db.transaction(() => {
    const key = 'new_year_pizza_2026';
    const read = db.prepare('SELECT value FROM meta WHERE key=?');
    if (read.get(key)) return;
    const week = read.get('week_promo')?.value;
    const previous = read.get('pizza_month')?.value;
    const put = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)');
    put.run(key, JSON.stringify({ week, previous }));
    if (week) {
      let offer;
      try { offer = JSON.parse(week); } catch { offer = null; }
      if (/(?:^|[^а-яё])пив[оауы](?:$|[^а-яё])|🍺/iu.test([offer?.text, offer?.gift].join(' '))) {
        db.prepare("DELETE FROM meta WHERE key='week_promo'").run();
      }
    }
    put.run('pizza_month', JSON.stringify({ name: 'Новогодняя', on: true }));
  }).immediate();

  const mcols = db.prepare('PRAGMA table_info(chat_meta)').all().map(c => c.name);
  if (mcols.length && !mcols.includes('staff_in')) db.exec('ALTER TABLE chat_meta ADD COLUMN staff_in INTEGER DEFAULT 0');
  if (mcols.length && !mcols.includes('ctx')) db.exec(`ALTER TABLE chat_meta ADD COLUMN ctx TEXT DEFAULT 'coffee'`);
  if (!mcols.includes('last_staff_notify_at')) db.exec('ALTER TABLE chat_meta ADD COLUMN last_staff_notify_at INTEGER NOT NULL DEFAULT 0');
  if (!mcols.includes('staff_ever')) {
    db.transaction(() => {
      db.exec('ALTER TABLE chat_meta ADD COLUMN staff_ever INTEGER NOT NULL DEFAULT 0');
      db.exec(`UPDATE chat_meta SET staff_ever=1 WHERE staff_in=1 OR closed=1 OR EXISTS(
        SELECT 1 FROM chat WHERE chat.key=chat_meta.key AND (human=1 OR who IN ('staff','system'))
      )`);
    }).immediate();
  }
  const accessCols = db.prepare('PRAGMA table_info(chat_access)').all().map(c => c.name);
  if (!accessCols.includes('last_activity_at')) {
    db.transaction(() => {
      db.exec("ALTER TABLE chat_access ADD COLUMN last_activity_at TEXT NOT NULL DEFAULT ''");
      db.exec(`UPDATE chat_access SET last_activity_at=COALESCE(
        (SELECT MAX(ts) FROM chat WHERE chat.key=chat_access.key), created_at
      )`);
    }).immediate();
  }

  if (!accessCols.includes('client_hash')) db.exec("ALTER TABLE chat_access ADD COLUMN client_hash TEXT NOT NULL DEFAULT ''");
  const rateCols = db.prepare('PRAGMA table_info(chat_rate_limits)').all().map(c=>c.name);
  if (!rateCols.includes('client_hash')) {
    db.transaction(()=>{
      db.exec("ALTER TABLE chat_rate_limits ADD COLUMN client_hash TEXT NOT NULL DEFAULT ''");
      // The old opaque keys have no recoverable client identity; these are only
      // minute-window counters, not conversation or customer data.
      db.exec('DELETE FROM chat_rate_limits');
    }).immediate();
  }

  const tcols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
  if (tcols.length && !tcols.includes('tg')) db.exec('ALTER TABLE customers ADD COLUMN tg TEXT');
  if (tcols.length && !tcols.includes('pin')) db.exec("ALTER TABLE customers ADD COLUMN pin TEXT DEFAULT ''");
  if (tcols.length && !tcols.includes('verified')) db.exec('ALTER TABLE customers ADD COLUMN verified INTEGER DEFAULT 0');
  if (tcols.length && !tcols.includes('welcome')) db.exec('ALTER TABLE customers ADD COLUMN welcome INTEGER DEFAULT 0');
  if (tcols.length && !tcols.includes('actcode')) db.exec('ALTER TABLE customers ADD COLUMN actcode TEXT');

  if (!tcols.includes('oidc_auth_revision')) db.exec('ALTER TABLE customers ADD COLUMN oidc_auth_revision INTEGER NOT NULL DEFAULT 0');

  // Legacy OIDC rows were issued only for guests. Never silently extend them
  // to a staff role. New links record the role proven by the existing login.
  const oidcCols = db.prepare('PRAGMA table_info(telegram_oidc_identities)').all().map(c => c.name);
  if (!oidcCols.includes('role_at_link')) db.exec("ALTER TABLE telegram_oidc_identities ADD COLUMN role_at_link TEXT NOT NULL DEFAULT 'guest'");
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_oidc_revoke_on_identity_change
    AFTER UPDATE OF role, phone, verified, tg, pin ON customers
    WHEN OLD.role IS NOT NEW.role OR OLD.phone IS NOT NEW.phone OR
      (OLD.verified=1 AND NEW.verified IS NOT 1) OR
      (COALESCE(OLD.tg,'')<>'' AND OLD.tg IS NOT NEW.tg) OR
      (COALESCE(OLD.pin,'')<>'' AND OLD.pin IS NOT NEW.pin)
    BEGIN
      UPDATE customers SET oidc_auth_revision=oidc_auth_revision+1 WHERE id=OLD.id;
      DELETE FROM tokens WHERE kind='user' AND ref=OLD.id AND
        (login_scope LIKE 'oidc:%' OR (login_scope IS NULL AND EXISTS
          (SELECT 1 FROM telegram_oidc_identities WHERE customer_id=OLD.id)));
      DELETE FROM telegram_oidc_identities WHERE customer_id=OLD.id;
    END;`);

  if (!db.prepare("SELECT 1 FROM meta WHERE key='verified_migrated'").get()) {
    db.exec('UPDATE customers SET verified=1');
    db.prepare("INSERT INTO meta(key,value) VALUES('verified_migrated','1')").run();
  }

  // Previous releases could retain a guest OIDC link after role promotion.
  // Its old tokens lack provenance. Remove only stale associations and their
  // unclassified/scoped sessions; unrelated and known normal sessions survive.
  db.transaction(() => {
    const stale = db.prepare(`SELECT i.customer_id FROM telegram_oidc_identities i
      LEFT JOIN customers c ON c.id=i.customer_id
      WHERE c.id IS NULL OR c.role IS NOT i.role_at_link OR c.verified IS NOT 1`).all();
    const revoke = db.prepare("DELETE FROM tokens WHERE kind='user' AND ref=? AND (login_scope IS NULL OR login_scope LIKE 'oidc:%')");
    const remove = db.prepare('DELETE FROM telegram_oidc_identities WHERE customer_id=?');
    for (const {customer_id} of stale) { revoke.run(customer_id); remove.run(customer_id); }
  }).immediate();

  /* ── доставка: колонки и таблицы ── */
  const menuCols = db.prepare('PRAGMA table_info(menu)').all().map(c => c.name);
  if (menuCols.length && !menuCols.includes('section')) db.exec(`ALTER TABLE menu ADD COLUMN section TEXT DEFAULT 'coffee'`);
  if (menuCols.length && !menuCols.includes('opts')) db.exec(`ALTER TABLE menu ADD COLUMN opts TEXT DEFAULT '[]'`);
  if (menuCols.length && !menuCols.includes('sort_order')) {
  db.exec(`ALTER TABLE menu ADD COLUMN sort_order INTEGER DEFAULT 0`);
  db.exec(`UPDATE menu SET sort_order = rowid`);
}

  const prCols = db.prepare('PRAGMA table_info(promos)').all().map(c => c.name);
  if (prCols.length && !prCols.includes('scope')) db.exec(`ALTER TABLE promos ADD COLUMN scope TEXT DEFAULT 'coffee'`);
  // owner: персональный промокод (бонус за регистрацию) действует только у своего владельца
  if (prCols.length && !prCols.includes('owner')) db.exec(`ALTER TABLE promos ADD COLUMN owner TEXT`);

  db.exec(`CREATE TABLE IF NOT EXISTS orders(
    id TEXT PRIMARY KEY, no INTEGER, cid TEXT, name TEXT, phone TEXT,
    method TEXT, place TEXT, addr TEXT, slot TEXT, pay TEXT, comment TEXT,
    items TEXT, total INTEGER, discount INTEGER, discount_label TEXT DEFAULT '', fee INTEGER, gifts TEXT,
    is_preorder INTEGER DEFAULT 0, preorder_date TEXT DEFAULT '',
    status TEXT DEFAULT 'new', created TEXT, updated TEXT, status_changed_at TEXT,
    client_order_id TEXT, request_hash TEXT DEFAULT '')`);

  const ocols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
  if (ocols.length && !ocols.includes('status_changed_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN status_changed_at TEXT');
    // Legacy rows cannot reveal the exact historical status transition after the fact.
    // Seed once from the last known update; subsequent ETA edits never alter this field.
    db.exec(`
      UPDATE orders
      SET status_changed_at=COALESCE(NULLIF(updated,''), created)
      WHERE status_changed_at IS NULL OR status_changed_at=''
    `);
  }
  if (ocols.length && !ocols.includes('promo')) db.exec(`ALTER TABLE orders ADD COLUMN promo TEXT DEFAULT ''`);
  if (ocols.length && !ocols.includes('promodiscount')) db.exec(`ALTER TABLE orders ADD COLUMN promodiscount INTEGER DEFAULT 0`);
  if (ocols.length && !ocols.includes('discount_label')) db.exec(`ALTER TABLE orders ADD COLUMN discount_label TEXT DEFAULT ''`);
  if (ocols.length && !ocols.includes('eta')) db.exec(`ALTER TABLE orders ADD COLUMN eta TEXT DEFAULT ''`);
  if (ocols.length && !ocols.includes('is_preorder')) db.exec(`ALTER TABLE orders ADD COLUMN is_preorder INTEGER DEFAULT 0`);
  if (ocols.length && !ocols.includes('preorder_date')) db.exec(`ALTER TABLE orders ADD COLUMN preorder_date TEXT DEFAULT ''`);
  /* Заказ сотрудника («свой»): снимок роли на момент заказа, а не JOIN по customers.role —
     иначе при понижении сотрудника его старые заказы переехали бы в гостевую выручку. */
  if (ocols.length && !ocols.includes('client_order_id')) db.exec('ALTER TABLE orders ADD COLUMN client_order_id TEXT');
  if (ocols.length && !ocols.includes('request_hash')) db.exec("ALTER TABLE orders ADD COLUMN request_hash TEXT DEFAULT ''");
  if (ocols.length && !ocols.includes('by_staff')) {
    db.exec(`ALTER TABLE orders ADD COLUMN by_staff INTEGER DEFAULT 0`);
    // Разовый бэкфилл: ALTER выполняется один раз, поэтому отдельный флаг в meta не нужен.
    db.exec(`UPDATE orders SET by_staff=1 WHERE cid IN
      (SELECT id FROM customers WHERE role IN ('cashier','dispatch','admin'))`);
  }

  const ncols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
  if (ncols.length && !ncols.includes('notify_tg')) db.exec(`ALTER TABLE customers ADD COLUMN notify_tg INTEGER DEFAULT 1`);
  if (ncols.length && !ncols.includes('notify_web')) db.exec(`ALTER TABLE customers ADD COLUMN notify_web INTEGER DEFAULT 1`);
  if (ncols.length && !ncols.includes('consent')) db.exec(`ALTER TABLE customers ADD COLUMN consent TEXT DEFAULT ''`);
  if (ncols.length && !ncols.includes('src')) db.exec(`ALTER TABLE customers ADD COLUMN src TEXT DEFAULT ''`);
  const scols = db.prepare('PRAGMA table_info(subs)').all().map(c => c.name);
  if (scols.length && !scols.includes('dev')) db.exec(`ALTER TABLE subs ADD COLUMN dev TEXT DEFAULT ''`);
  if (ncols.length && !ncols.includes('qr_done')) db.exec(`ALTER TABLE customers ADD COLUMN qr_done INTEGER DEFAULT 0`);

  // Telegram ID must identify at most one customer. Do not auto-merge legacy duplicates:
  // that could silently combine accounts, orders, history, or loyalty balances.
  const tgDuplicates = db.prepare(
    "SELECT tg, COUNT(*) AS n FROM customers WHERE tg IS NOT NULL AND TRIM(tg) <> '' GROUP BY tg HAVING COUNT(*) > 1"
  ).all();
  if (tgDuplicates.length === 0) {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_tg_unique ON customers(tg) WHERE tg IS NOT NULL AND TRIM(tg) <> ''");
  } else {
    console.error('[migration] Duplicate Telegram IDs found in customers; unique index was not created. Manual reconciliation is required.');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_cid ON orders(cid);
    CREATE INDEX IF NOT EXISTS idx_orders_active_no ON orders(no DESC, id DESC) WHERE status NOT IN ('done','cancel');
    CREATE INDEX IF NOT EXISTS idx_orders_active_cid ON orders(cid) WHERE status NOT IN ('done','cancel');
    CREATE INDEX IF NOT EXISTS idx_orders_status_no ON orders(status, no DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created);
    CREATE INDEX IF NOT EXISTS idx_orders_history_created ON orders(created, no DESC) WHERE status IN ('done', 'cancel');
    CREATE INDEX IF NOT EXISTS idx_orders_history_no ON orders(no DESC) WHERE status IN ('done', 'cancel');
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_client_order_id ON orders(cid, client_order_id) WHERE client_order_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_history_cid ON history(cid);
    CREATE INDEX IF NOT EXISTS idx_chat_key ON chat(key);
    CREATE INDEX IF NOT EXISTS idx_chat_waiting_key ON chat(key) WHERE who='guest' AND human=1;
    CREATE INDEX IF NOT EXISTS idx_chat_meta_active_ctx ON chat_meta(ctx, closed);
    CREATE INDEX IF NOT EXISTS idx_chat_access_activity ON chat_access(last_activity_at);
    CREATE INDEX IF NOT EXISTS idx_chat_access_client ON chat_access(client_hash);
    CREATE INDEX IF NOT EXISTS idx_chat_rate_limits_client ON chat_rate_limits(client_hash);
    CREATE TABLE IF NOT EXISTS bonus_grants(cid TEXT, kind TEXT, ts TEXT, PRIMARY KEY(cid, kind));
  `);


  initOrderStatusOutboxSchema(db);
  initOrderCreationOutboxSchema(db);
  initChatMessageOperations(db);
  initOrderEtaOutboxSchema(db);

  /* Order-linked feedback and its durable Telegram delivery ledger. */
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_reviews(
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      order_no INTEGER NOT NULL,
      customer_id TEXT NOT NULL,
      telegram_id TEXT,
      brand TEXT NOT NULL DEFAULT 'delivery' CHECK(brand IN ('coffee','delivery')),
      callback_token TEXT UNIQUE,
      rating INTEGER CHECK(rating IS NULL OR rating BETWEEN 1 AND 5),
      comment TEXT,
      state TEXT NOT NULL,
      is_valid INTEGER NOT NULL DEFAULT 1 CHECK(is_valid IN (0,1)),
      is_counted INTEGER NOT NULL DEFAULT 1 CHECK(is_counted IN (0,1)),
      expires_at INTEGER NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      lease_until INTEGER,
      message_id INTEGER,
      last_error_code TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      rating_at TEXT,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS order_review_attempts(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id TEXT NOT NULL REFERENCES order_reviews(id) ON DELETE CASCADE,
      attempt_no INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('started','accepted','rejected','unknown','skipped')),
      error_code TEXT,
      error_message TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE(review_id, attempt_no)
    );
    CREATE INDEX IF NOT EXISTS idx_order_reviews_outbox
      ON order_reviews(state, next_attempt_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_order_reviews_stats
      ON order_reviews(is_valid, is_counted, rating_at DESC);
    CREATE INDEX IF NOT EXISTS idx_order_reviews_customer
      ON order_reviews(customer_id, state);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_order_reviews_active_comment
      ON order_reviews(customer_id) WHERE state='comment_input';
    CREATE INDEX IF NOT EXISTS idx_order_review_attempts_review
      ON order_review_attempts(review_id, attempt_no DESC);
  `);

  /* Перевод карты лояльности с 10 на 9 оплаченных штампов.
     Исторические профили с уже собранными 9 штампами получают обещанный бесплатный кофе
     один раз; повторный запуск защищён маркером в meta. */
  if (!db.prepare("SELECT 1 FROM meta WHERE key='loyalty_nine_stamp_reward_v1'").get()) {
    const migrateLoyalty = db.transaction(() => {
      const rows = db.prepare('SELECT id, stamps FROM customers WHERE stamps>=9').all();
      const update = db.prepare('UPDATE customers SET stamps=?, free=free+? WHERE id=? AND stamps=?');
      const history = db.prepare('INSERT INTO history(cid,ts,a,by) VALUES(?,?,?,?)');
      const ts = new Date().toISOString();
      for (const row of rows) {
        const previousStamps = Number(row.stamps) || 0;
        const rewards = Math.floor(previousStamps / 9);
        const remainder = previousStamps % 9;
        if (rewards <= 0) continue;
        const result = update.run(remainder, rewards, row.id, previousStamps);
        if (result.changes) {
          history.run(row.id, ts, '🎁 Переход на карту 9/9: 9 штампов — бесплатный кофе начислен ×' + rewards, 'Система');
        }
      }
      db.prepare("INSERT INTO meta(key,value) VALUES('loyalty_nine_stamp_reward_v1',?)").run(ts);
    });
    migrateLoyalty();
  }

  /* ── Бэкфилл bonus_grants только для профилей с признаками уже использованного бонуса ──
     Нельзя помечать все профили: это блокирует приветственный бонус у неактивированных гостей.
     Для signup/qr достаточно одного из признаков использования профиля; install не блокируем
     без явной записи о соответствующем бонусе. Идемпотентно по meta + PK(cid, kind). */
  if (!db.prepare("SELECT 1 FROM meta WHERE key='bonus_grants_backfilled'").get()) {
    const ts = new Date().toISOString();
    const fill = db.prepare('INSERT OR IGNORE INTO bonus_grants(cid,kind,ts) VALUES(?,?,?)');
    const backfill = db.transaction(() => {
      const rows = db.prepare(`
        SELECT c.id,
          CASE WHEN c.cups > 0 OR c.stamps > 0 OR c.free > 0
            OR EXISTS (SELECT 1 FROM history h WHERE h.cid=c.id AND h.a LIKE '🎁 Бонус «%')
            OR EXISTS (SELECT 1 FROM promos p WHERE p.owner=c.id AND p.uses>0)
          THEN 1 ELSE 0 END AS has_bonus_evidence,
          EXISTS (SELECT 1 FROM history h WHERE h.cid=c.id AND h.a LIKE '%Установка приложения%')
            AS has_install_evidence
        FROM customers c
        WHERE c.verified=1
      `).all();
      for (const row of rows) {
        if (row.has_bonus_evidence) {
          fill.run(row.id, 'signup', ts);
          fill.run(row.id, 'qr', ts);
        }
        if (row.has_install_evidence) fill.run(row.id, 'install', ts);
      }
      db.prepare("INSERT INTO meta(key,value) VALUES('bonus_grants_backfilled',?)").run(ts);
    });
    backfill();
  }
}