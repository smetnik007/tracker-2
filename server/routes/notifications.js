'use strict';
// Центр уведомлений (ТЗ, раздел 16).
const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../lib/auth');

const router = express.Router();

function serialize(n) {
  return {
    id: n.id, type: n.type, title: n.title, body: n.body, link: n.link,
    readAt: n.read_at, createdAt: n.created_at,
  };
}

function unreadOf(userId) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .get(userId);
  return row ? row.n : 0;
}

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT * FROM notifications WHERE user_id = ?
    ORDER BY id DESC LIMIT 100`).all(req.user.id);
  res.json({ items: rows.map(serialize), unread: unreadOf(req.user.id) });
});

router.post('/read', requireAuth, (req, res) => {
  const ts = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const b = req.body || {};
  if (b.all) {
    db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
      .run(ts, req.user.id);
  } else if (Array.isArray(b.ids) && b.ids.length) {
    const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?');
    for (const id of b.ids) stmt.run(ts, Number(id), req.user.id);
  }
  res.json({ ok: true, unread: unreadOf(req.user.id) });
});

module.exports = router;
module.exports.unreadOf = unreadOf;
