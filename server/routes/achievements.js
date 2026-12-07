'use strict';
// Достижения за серии 7/14/30/100 дней (ТЗ, раздел 14).
const express = require('express');
const { db } = require('../db');
const { requireAuth, assertClientOfCoach, httpError } = require('../lib/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res, next) => {
  try {
    let userId = req.user.id;
    if (req.query.clientId) {
      if (req.user.role !== 'coach') throw httpError(403, 'Недостаточно прав');
      userId = assertClientOfCoach(req, Number(req.query.clientId)).id;
    }
    const rows = db.prepare(`
      SELECT a.*, h.name AS habit_name FROM achievements a
      JOIN habits h ON h.id = a.habit_id
      WHERE a.user_id = ? ORDER BY a.id DESC`).all(userId);
    res.json({
      items: rows.map(a => ({
        id: a.id, type: a.type, habitId: a.habit_id, habitName: a.habit_name,
        createdAt: a.created_at,
      })),
    });
  } catch (e) { next(e); }
});

module.exports = router;
