import { createHash } from 'node:crypto';

const RETENTION_MS = 24 * 60 * 60_000;
const MAX_THREAD_OPERATIONS = 1000;
const MAX_OPERATIONS = 100_000;

export function initChatMessageOperations(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chat_message_operations (
      thread_key TEXT NOT NULL REFERENCES chat_meta(key) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(thread_key,actor,operation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_message_operations_created
      ON chat_message_operations(created_at);
  `);
}

export function validChatOperationId(value) {
  return value === undefined || (typeof value === 'string' && /^[a-f0-9]{32}$/.test(value));
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only after authorization, within the message write transaction.
export function beginChatMessageOperation(database, key, actor, id, payload, now = Date.now()) {
  if (!database.inTransaction) throw new Error('Chat operation requires a transaction');
  if (id === undefined) return null;
  database.prepare('DELETE FROM chat_message_operations WHERE created_at<=?').run(now - RETENTION_MS);
  const scope = hash(actor);
  const fingerprint = hash(payload);
  const old = database.prepare('SELECT fingerprint,message_id FROM chat_message_operations WHERE thread_key=? AND actor=? AND operation_id=?').get(key, scope, id);
  if (old) {
    return old.fingerprint === fingerprint
      ? { replayed: true, messageId: old.message_id }
      : { status: 409, code: 'CHAT_MESSAGE_CONFLICT', error: 'Ключ уже использован для другого сообщения' };
  }
  if (database.prepare('SELECT 1 FROM chat_message_operations WHERE thread_key=? LIMIT 1 OFFSET ?').get(key, MAX_THREAD_OPERATIONS - 1)
      || database.prepare('SELECT 1 FROM chat_message_operations LIMIT 1 OFFSET ?').get(MAX_OPERATIONS - 1)) {
    return { status: 503, code: 'CHAT_MESSAGE_CAPACITY', error: 'Не удалось сохранить операцию. Повторите позже.' };
  }
  return { key, scope, id, fingerprint, now };
}

export function commitChatMessageOperation(database, operation, messageId) {
  if (!operation) return;
  if (!database.inTransaction) throw new Error('Chat operation requires a transaction');
  database.prepare('INSERT INTO chat_message_operations(thread_key,actor,operation_id,fingerprint,message_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(operation.key, operation.scope, operation.id, operation.fingerprint, messageId, operation.now);
}
