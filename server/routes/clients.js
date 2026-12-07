'use strict';
// Управление клиентами коучем: список, поиск, профиль, удаление (ТЗ, раздел 17).
const express = require('express');
const { db, logEvent } = require('../db');
const { todayIn, addDays, diffDays, nowIso } = require('../lib/util');
const { requireAuth, assertClientOfCoach } = require('../lib/auth');
const { marksToMap, calcStreaks, calcPercent } = require('../lib/stats');
const { listHabits } = require('../lib/habits');
const { buildReport } = require('./stats');

const router = express.Router();

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

const WINDOW = 30; // окно для сводных показателей списка

/** Карточка клиента для списка (п.5.2, п.17.1) */
function clientCard(client, today) {
  const habits = db.prepare(`
    SELECT * FROM habits WHERE client_id = ? AND status NOT IN ('pending','rejected')`)
    .all(client.id);
  const markRows = db.prepare('SELECT habit_id, date, status FROM marks WHERE client_id = ?')
    .all(client.id);
  const byHabit = new Map();
  for (const m of markRows) {
    if (!byHabit.has(m.habit_id)) byHabit.set(m.habit_id, new Map());
    byHabit.get(m.habit_id).set(m.date, m.status);
  }

  const from = addDays(today, -(WINDOW - 1));
  let weighted = 0; let elapsed = 0; let missed = 0;
  let currentStreak = 0; let activeHabits = 0;
  for (const h of habits) {
    const map = byHabit.get(h.id) || new Map();
    const pct = calcPercent(h.start_date, h.end_date, map, from, today, today);
    weighted += pct.done + 0.5 * pct.partial;
    elapsed += pct.elapsed;
    missed += pct.missed;
    if (h.status === 'active') activeHabits++;
    currentStreak = Math.max(currentStreak, calcStreaks(h.start_date, map, today).current);
  }

  let lastActivity = null;
  for (const m of markRows) if (!lastActivity || m.date > lastActivity) lastActivity = m.date;

  const percent = elapsed ? Math.round((weighted / elapsed) * 100) : 0;
  const daysWithout = lastActivity ? diffDays(lastActivity, today) : null;

  let activity = 'normal';
  let warning = null;
  if (activeHabits > 0) {
    if (lastActivity === today && percent >= 80) activity = 'high';
    else if (daysWithout === null || daysWithout >= 3 || percent < 40) {
      activity = 'low';
      warning = daysWithout === null || daysWithout >= 3
        ? `${daysWithout === null ? 'Нет отметок' : `${daysWithout} дн. без отметок`}`
        : `Низкий процент выполнения (${percent}%)`;
    }
  }

  return {
    id: client.id, name: client.name, email: client.email,
    percent, currentStreak, missed, lastActivity, activeHabits, activity, warning,
    daysWithout,
  };
}

function coachClients(req, q) {
  const today = todayIn(req.user.timezone);
  const rows = db.prepare(`
    SELECT * FROM users WHERE coach_id = ? AND role = 'client' AND status = 'active'
    ORDER BY name COLLATE NOCASE`).all(req.user.id);
  const needle = String(q || '').trim().toLowerCase();
  const cards = rows
    .filter(u => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle))
    .map(u => clientCard(u, today));
  return cards;
}

router.get('/', requireAuth, (req, res, next) => {
  try {
    if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
    res.json({ clients: coachClients(req, req.query.q) });
  } catch (e) { next(e); }
});

router.get('/:id', requireAuth, (req, res, next) => {
  try {
    const client = assertClientOfCoach(req, Number(req.params.id));
    const today = todayIn(client.timezone);
    const { from, to } = { from: addDays(today, -29), to: today };
    res.json({
      client: {
        id: client.id, name: client.name, email: client.email,
        timezone: client.timezone, createdAt: client.created_at,
      },
      stats: buildReport(client, from, to, today),
      habits: listHabits(`client_id = ? AND status != 'rejected'`, [client.id], 'coach', client.timezone),
      card: clientCard(client, today),
    });
  } catch (e) { next(e); }
});

// ---------- Удаление аккаунта клиента (п.17.3) ----------
router.delete('/:id', requireAuth, (req, res, next) => {
  try {
    if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
    if (String(req.headers['x-confirm'] || '').toLowerCase() !== 'delete') {
      return bad(res, 'Требуется подтверждение удаления (заголовок X-Confirm: delete)', 400);
    }
    const client = assertClientOfCoach(req, Number(req.params.id));

    // 1) аккаунт деактивируется, клиент теряет доступ, связь с коучем прекращается
    db.prepare(`UPDATE users SET status = 'deleted', deleted_at = ?, coach_id = NULL WHERE id = ?`)
      .run(nowIso(), client.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(client.id);
    // 2) данные из рабочей системы удаляются по политике хранения:
    //    полное удаление выполняется планировщиком через 30 дней (см. scheduler.js)
    logEvent('client_deleted', { userId: req.user.id, detail: `#${client.id} ${client.name}`, ip: req.ip });

    res.json({ ok: true, message: `Аккаунт ${client.name} деактивирован. Данные будут удалены окончательно через 30 дней.` });
  } catch (e) { next(e); }
});

module.exports = router;
module.exports.clientCard = clientCard;
