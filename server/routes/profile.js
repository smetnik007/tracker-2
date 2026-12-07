'use strict';
// Профиль: имя и часовой пояс (п.25.4 — хранение IANA-пояса клиента).
const express = require('express');
const { db, logEvent } = require('../db');
const { requireAuth } = require('../lib/auth');
const { publicUser, validTimezone } = require('./auth');

const router = express.Router();

router.patch('/', requireAuth, (req, res) => {
  const b = req.body || {};
  const sets = []; const vals = [];

  if (b.name !== undefined) {
    const name = String(b.name).trim();
    if (name.length < 2 || name.length > 100) {
      return res.status(400).json({ error: 'Имя: 2–100 символов' });
    }
    sets.push('name = ?'); vals.push(name);
  }
  if (b.timezone !== undefined) {
    if (!validTimezone(b.timezone)) {
      return res.status(400).json({ error: 'Неизвестный часовой пояс' });
    }
    sets.push('timezone = ?'); vals.push(b.timezone);
  }
  if (!sets.length) return res.status(400).json({ error: 'Нет данных для изменения' });

  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, req.user.id);
  logEvent('profile_updated', { userId: req.user.id, detail: sets.join(', ') });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user) });
});

module.exports = router;
