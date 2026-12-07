/* Durable deduplication for admin writes. The mutation and its receipt commit
   atomically; external delivery is deliberately outside this transaction. */
import { createHash } from 'node:crypto';
import { db } from '../db/connection.js';
import { nowISO } from '../utils/id-time.js';

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]));
  }
  return value;
}

export function runAdminOperation(actorId, kind, body, mutate) {
  const { operation_id: key, ...payload } = body;
  if (key !== undefined && (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key))) {
    return { status: 400, body: { error: 'Некорректный идентификатор операции', code: 'INVALID_ADMIN_OPERATION_ID' } };
  }
  const hash = key === undefined ? null : createHash('sha256').update(JSON.stringify(canonicalJson(payload))).digest('hex');
  return db.transaction(() => {
    if (key !== undefined) {
      const row = db.prepare('SELECT * FROM admin_operations WHERE operation_id=?').get(key);
      if (row) {
        if (row.actor_id !== actorId || row.kind !== kind || row.request_hash !== hash) {
          return { status: 409, body: { error: 'Ключ уже использован для другой операции', code: 'ADMIN_OPERATION_CONFLICT' } };
        }
        return { status: 200, body: { ...JSON.parse(row.response_json), replayed: true } };
      }
    }
    const result = mutate(payload);
    if (key !== undefined) {
      db.prepare('INSERT INTO admin_operations(operation_id,actor_id,kind,request_hash,response_json,created_at) VALUES(?,?,?,?,?,?)')
        .run(key, actorId, kind, hash, JSON.stringify(result), nowISO());
    }
    return { status: 200, body: result, committed: true };
  }).immediate();
}
