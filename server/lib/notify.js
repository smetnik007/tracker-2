'use strict';
// Внутренние уведомления (email в ТЗ используется только для приглашений
// и восстановления доступа — раздел 16.1).
const { db } = require('../db');

/**
 * Создать уведомление.
 * @param {number} userId
 * @param {string} type  тип события
 * @param {string} title заголовок
 * @param {{body?:string, link?:string, dedupe?:string}} [opts]
 * @returns {boolean} false, если дубликат (dedupe) уже существует
 */
function notify(userId, type, title, opts = {}) {
  const { body = null, link = null, dedupe = null } = opts;
  try {
    db.prepare(`INSERT INTO notifications (user_id, type, title, body, link, dedupe, created_at)
                VALUES (?,?,?,?,?,?,?)`)
      .run(userId, type, title, body, link, dedupe,
        new Date().toISOString().slice(0, 19).replace('T', ' '));
    return true;
  } catch (e) {
    if (String(e.message || '').includes('UNIQUE')) return false; // уже отправлено
    throw e;
  }
}

function unreadCount(userId) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .get(userId);
  return row ? row.n : 0;
}

module.exports = { notify, unreadCount };
