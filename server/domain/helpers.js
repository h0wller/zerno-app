import crypto from 'crypto';
import { db } from '../db/connection.js';
import { nowISO } from '../utils/id-time.js';
import { USER_SESSION_TTL_MS } from '../utils/session-policy.js';

export const item = r => ({ id: r.id, cat: r.cat, e: r.e, name: r.name, desc: r.descr,
  comp: JSON.parse(r.comp || '[]'), vol: r.vol, price: r.price, tag: r.tag,
  coffee: r.coffee, on: r.is_on, img: r.img, section: r.section || 'coffee', opts: JSON.parse(r.opts || '[]') });

const customerView = (c, history) => ({
  id: c.id, name: c.name, phone: c.phone, stamps: c.stamps, free: c.free,
  cups: c.cups, qr: c.qr, role: c.role || 'guest',
  verified: c.verified ? 1 : 0, welcome: c.welcome ? 1 : 0,
  tg: c.tg ? 1 : 0,
  notify_tg: c.notify_tg !== 0 ? 1 : 0,
  notify_web: c.notify_web !== 0 ? 1 : 0,
  history
});

export const cust = c => customerView(
  c,
  db.prepare('SELECT ts,a,by FROM history WHERE cid=? ORDER BY id DESC LIMIT 10').all(c.id)
);

// Batch histories for search result sets. A window rank preserves the exact
// "10 newest rows per customer" contract without loading older history rows.
export const custMany = customers => {
  if (!customers.length) return [];

  const histories = new Map();
  const batchSize = 500; // Stay below SQLite's conservative 999 bind-parameter limit.

  for (let offset = 0; offset < customers.length; offset += batchSize) {
    const batch = customers.slice(offset, offset + batchSize);
    const ids = batch.map(customer => customer.id);
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT cid, ts, a, by
      FROM (
        SELECT cid, ts, a, by,
          ROW_NUMBER() OVER (PARTITION BY cid ORDER BY id DESC) AS history_rank
        FROM history
        WHERE cid IN (${placeholders})
      )
      WHERE history_rank <= 10
      ORDER BY cid ASC, history_rank ASC
    `).all(...ids);

    for (const row of rows) {
      let customerHistory = histories.get(row.cid);
      if (!customerHistory) {
        customerHistory = [];
        histories.set(row.cid, customerHistory);
      }
      customerHistory.push({ ts: row.ts, a: row.a, by: row.by });
    }
  }

  return customers.map(customer => customerView(customer, histories.get(customer.id) || []));
};

export const addHist = (cid, a, by) => db.prepare('INSERT INTO history(cid,ts,a,by) VALUES(?,?,?,?)').run(cid, nowISO(), a, by);

export const logEv = (w, a) => {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  db.prepare('INSERT INTO events(t,w,a) VALUES(?,?,?)')
    .run(`${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`, w, a);
};

export const getMeta = () => db.prepare("SELECT value FROM meta WHERE key='updatedAt'").get()?.value || nowISO();

export const touch = () => db.prepare("INSERT INTO meta(key,value) VALUES('updatedAt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(nowISO());

export const issueToken = (ref, oidcRole = null, afterSecurityChange = false) => {
  const t = crypto.randomUUID();
  const issuedAt = Date.now();
  db.prepare('INSERT INTO tokens(token,kind,ref,ts,expires_at,login_scope) VALUES(?,?,?,?,?,?)')
    .run(t, 'user', ref, new Date(issuedAt).toISOString(), issuedAt + USER_SESSION_TTL_MS, oidcRole === null ? 'legacy' : 'oidc:' + (afterSecurityChange ? 'action:' : '') + oidcRole);
  return t;
};
