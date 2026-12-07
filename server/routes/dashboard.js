'use strict';
// Главные панели: клиента (п.4) и коуча (п.5).
const express = require('express');
const { db } = require('../db');
const { todayIn, hourIn, formatRu, addDays, WEEKDAYS_RU, weekdayIndex } = require('../lib/util');
const { requireAuth, httpError } = require('../lib/auth');
const { listHabits } = require('../lib/habits');
const { unreadOf } = require('./notifications');
const { unreadCountFor } = require('./chat');
const { clientCard } = require('./clients');
const { serializeProposal } = require('./habits');
const { serializeCheckpoint } = require('./checkpoints');

const router = express.Router();

const MOTIVATIONS = [
  'Маленький шаг каждый день важнее большого рывка раз в месяц.',
  'Привычка — это результат, который вы выбираете сегодня.',
  'Не ждите мотивации: действуйте, и мотивация придёт следом.',
  'Стабильность сильнее интенсивности.',
  'Каждая отметка — голос за ту версию себя, которой вы становитесь.',
  'Прогресс — это не идеальность, а последовательность.',
  'Дисциплина — это умение делать то, что нужно, когда нужно.',
  'День без пропуска стоит дороже двух дней вдвойне.',
  'Цель без ежедневного действия остаётся мечтой.',
  'Серия начинается с одного дня — продолжайте её.',
  'Забота о себе — тоже навык, который тренируется.',
  'Сегодняшний вы — результат вчерашних решений.',
];

function dayOfYear(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.round((d - start) / 86400000) + 1;
}

function greeting(hour) {
  if (hour >= 5 && hour < 12) return 'Доброе утро';
  if (hour >= 12 && hour < 18) return 'Добрый день';
  if (hour >= 18 && hour < 23) return 'Добрый вечер';
  return 'Доброй ночи';
}

// ---------- Главная клиента ----------
router.get('/client', requireAuth, (req, res, next) => {
  try {
    if (req.user.role !== 'client') throw httpError(403, 'Недостаточно прав');
    const tz = req.user.timezone;
    const today = todayIn(tz);
    const habits = listHabits(
      `client_id = ? AND status IN ('active','awaiting_decision')`,
      [req.user.id], 'client', tz);

    const checkpoints = db.prepare(`
      SELECT c.* FROM checkpoints c JOIN habits h ON h.id = c.habit_id
      WHERE h.client_id = ? AND c.status IN ('active','overdue')
        AND c.due_date >= ? AND c.due_date <= ?
      ORDER BY c.due_date LIMIT 6`)
      .all(req.user.id, addDays(today, -7), addDays(today, 30))
      .map(serializeCheckpoint);

    const achievements = db.prepare(`
      SELECT a.*, h.name AS habit_name FROM achievements a
      JOIN habits h ON h.id = a.habit_id WHERE a.user_id = ?
      ORDER BY a.id DESC LIMIT 6`).all(req.user.id)
      .map(a => ({
        id: a.id, type: a.type, habitId: a.habit_id, habitName: a.habit_name,
        createdAt: a.created_at,
      }));

    // входящие предложения, ждущие решения клиента
    const proposals = db.prepare(`
      SELECT p.*, h.name AS habit_name FROM proposals p
      JOIN habits h ON h.id = p.habit_id
      WHERE h.client_id = ? AND p.status = 'pending' AND p.proposed_by = 'coach'
      ORDER BY p.id DESC`).all(req.user.id)
      .map(p => serializeProposal(p, db.prepare('SELECT * FROM habits WHERE id = ?').get(p.habit_id)));

    // привычки, предложенные клиентом и ожидающие одобрения
    const pendingHabits = db.prepare(`
      SELECT id, name, created_at FROM habits
      WHERE client_id = ? AND status = 'pending' ORDER BY id DESC`).all(req.user.id);

    // контрольные точки, предложенные коучем и ждущие согласования клиента
    const pendingCheckpoints = db.prepare(`
      SELECT c.* FROM checkpoints c JOIN habits h ON h.id = c.habit_id
      WHERE h.client_id = ? AND c.status = 'pending' AND c.proposed_by = 'coach'
      ORDER BY c.due_date`).all(req.user.id).map(serializeCheckpoint);

    const weekday = WEEKDAYS_RU[weekdayIndex(today)];

    res.json({
      greeting: greeting(hourIn(tz)),
      motivation: MOTIVATIONS[dayOfYear(today) % MOTIVATIONS.length],
      date: `${formatRu(today)}, ${weekday}`,
      habits,
      checkpoints,
      achievements,
      unread: unreadOf(req.user.id),
      pendingProposals: proposals,
      pendingHabits,
      pendingCheckpoints,
    });
  } catch (e) { next(e); }
});

// ---------- Главная коуча ----------
router.get('/coach', requireAuth, (req, res, next) => {
  try {
    if (req.user.role !== 'coach') throw httpError(403, 'Недостаточно прав');
    const today = todayIn(req.user.timezone);

    const clients = db.prepare(`
      SELECT * FROM users WHERE coach_id = ? AND role = 'client' AND status = 'active'
      ORDER BY name COLLATE NOCASE`).all(req.user.id);
    const cards = clients.map(c => clientCard(c, today));
    const avgPercent = cards.length
      ? Math.round(cards.reduce((s, c) => s + c.percent, 0) / cards.length) : 0;

    const proposals = db.prepare(`
      SELECT p.*, h.name AS habit_name FROM proposals p
      JOIN habits h ON h.id = p.habit_id
      WHERE h.coach_id = ? AND p.status = 'pending' AND p.proposed_by = 'client'
      ORDER BY p.id DESC`).all(req.user.id)
      .map(p => serializeProposal(p, db.prepare('SELECT * FROM habits WHERE id = ?').get(p.habit_id)));

    // новые привычки клиентов, ожидающие одобрения
    const newHabits = db.prepare(`
      SELECT h.id, h.name, h.created_at, u.name AS client_name FROM habits h
      JOIN users u ON u.id = h.client_id
      WHERE h.coach_id = ? AND h.status = 'pending' ORDER BY h.id DESC`).all(req.user.id)
      .map(h => ({ id: h.id, name: h.name, clientName: h.client_name, createdAt: h.created_at }));

    // контрольные точки, предложенные клиентами
    const pendingCheckpoints = db.prepare(`
      SELECT c.*, h.name AS habit_name, u.name AS client_name FROM checkpoints c
      JOIN habits h ON h.id = c.habit_id JOIN users u ON u.id = h.client_id
      WHERE h.coach_id = ? AND c.status = 'pending' AND c.proposed_by = 'client'
      ORDER BY c.due_date`).all(req.user.id)
      .map(c => ({
        ...serializeCheckpoint(c), habitName: c.habit_name, clientName: c.client_name,
      }));

    const recent = db.prepare(`SELECT * FROM notifications WHERE user_id = ?
      ORDER BY id DESC LIMIT 15`).all(req.user.id)
      .map(n => ({
        id: n.id, type: n.type, title: n.title, body: n.body, link: n.link,
        readAt: n.read_at, createdAt: n.created_at,
      }));

    res.json({
      clientsCount: cards.length,
      avgPercent,
      highActivity: cards.filter(c => c.activity === 'high').length,
      lowActivity: cards.filter(c => c.activity === 'low').length,
      unreadMessages: unreadCountFor(req.user.id, 'coach'),
      proposalsCount: proposals.length + newHabits.length + pendingCheckpoints.length,
      proposals,
      newHabits,
      pendingCheckpoints,
      clients: cards,
      recent,
      date: `${formatRu(today)}, ${WEEKDAYS_RU[weekdayIndex(today)]}`,
    });
  } catch (e) { next(e); }
});

module.exports = router;
