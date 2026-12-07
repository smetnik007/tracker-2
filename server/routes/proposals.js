'use strict';
// Согласование предложений: изменения, приоритеты, продление (ТЗ, п.6.3, 6.4, 11.3).
const express = require('express');
const { db, logEvent } = require('../db');
const { nowIso, addDays } = require('../lib/util');
const { requireAuth, assertHabitAccess } = require('../lib/auth');
const { notify } = require('../lib/notify');
const { loadHabit, saveVersion, toCard } = require('../lib/habits');
const { serializeProposal } = require('./habits');

const router = express.Router();

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

// Входящие предложения, ожидающие решения текущей роли
router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT p.*, h.name AS habit_name, h.coach_id, h.client_id
    FROM proposals p JOIN habits h ON h.id = p.habit_id
    WHERE p.status = 'pending' AND p.proposed_by != ?
      AND (h.coach_id = ? OR h.client_id = ?)
    ORDER BY p.id DESC`)
    .all(req.user.role, req.user.id, req.user.id);

  const proposals = rows.map(p => serializeProposal(p, loadHabit(p.habit_id)));
  res.json({ proposals });
});

function loadDecidable(req, res) {
  const p = db.prepare('SELECT * FROM proposals WHERE id = ?').get(Number(req.params.id));
  if (!p) { bad(res, 'Предложение не найдено', 404); return null; }
  const habit = loadHabit(p.habit_id);
  try { assertHabitAccess(req, habit); } catch { bad(res, 'Нет доступа', 403); return null; }
  if (p.status !== 'pending') { bad(res, 'Предложение уже рассмотрено', 409); return null; }
  if (p.proposed_by === req.user.role) {
    bad(res, 'Решение принимает вторая сторона', 403); return null;
  }
  return { p, habit };
}

router.post('/:id/approve', requireAuth, (req, res) => {
  const ctx = loadDecidable(req, res);
  if (!ctx) return;
  const { p, habit } = ctx;
  const payload = JSON.parse(p.payload);
  const counterpart = p.proposed_by === 'coach' ? habit.coach_id : habit.client_id;
  let message = 'Предложение принято';

  if (p.type === 'edit') {
    saveVersion(habit, req.user.role, 'Изменение по согласованию');
    const sets = []; const vals = [];
    if (payload.name !== undefined) { sets.push('name = ?'); vals.push(payload.name); }
    if (payload.description !== undefined) { sets.push('description = ?'); vals.push(payload.description); }
    if (payload.goalValue !== undefined) { sets.push('goal_value = ?'); vals.push(payload.goalValue); }
    if (payload.unit !== undefined) { sets.push('unit = ?'); vals.push(payload.unit); }
    sets.push('updated_at = ?'); vals.push(nowIso());
    db.prepare(`UPDATE habits SET ${sets.join(', ')} WHERE id = ?`).run(...vals, habit.id);
    message = `Изменения привычки «${habit.name}» применены`;
  } else if (p.type === 'priority') {
    saveVersion(habit, req.user.role, 'Смена приоритета по согласованию');
    db.prepare(`UPDATE habits SET priority = ?, updated_at = ? WHERE id = ?`)
      .run(payload.priority, nowIso(), habit.id);
    const labels = { high: 'высокий', medium: 'средний', low: 'низкий' };
    message = `Приоритет привычки «${habit.name}» изменён на ${labels[payload.priority]}`;
  } else if (p.type === 'extension') {
    // Новый период: статистика предыдущего периода сохраняется отдельно (п.11.3)
    const marks = db.prepare('SELECT date, status FROM marks WHERE habit_id = ?').all(habit.id);
    const map = new Map(marks.map(m => [m.date, m.status]));
    const { calcStreaks } = require('../lib/stats');
    const oldMax = calcStreaks(habit.start_date, map, habit.end_date).max;
    if (oldMax > habit.max_streak) {
      db.prepare('UPDATE habits SET max_streak = ? WHERE id = ?').run(oldMax, habit.id);
    }
    saveVersion(habit, req.user.role, `Завершён период ${habit.period_number}`);
    const newStart = addDays(habit.end_date, 1);
    const newEnd = addDays(newStart, payload.durationDays - 1);
    db.prepare(`UPDATE habits SET start_date = ?, end_date = ?, duration_days = ?,
        period_number = period_number + 1, status = 'active', updated_at = ? WHERE id = ?`)
      .run(newStart, newEnd, payload.durationDays, nowIso(), habit.id);
    db.prepare(`INSERT INTO habit_periods (habit_id, period_number, start_date, end_date,
        duration_days, created_at) VALUES (?,?,?,?,?,?)`)
      .run(habit.id, habit.period_number + 1, newStart, newEnd, payload.durationDays, nowIso());
    message = `Привычка «${habit.name}» продлена до ${newEnd}`;
  }

  db.prepare(`UPDATE proposals SET status = 'approved', decided_by = ?, decision_comment = ?,
      decided_at = ? WHERE id = ?`)
    .run(req.user.role, null, nowIso(), p.id);
  notify(counterpart, 'proposal_approved', message,
    { body: `Привычка: «${habit.name}»`, link: `#/habit/${habit.id}` });
  logEvent('proposal_approved', { userId: req.user.id, detail: `${p.type} #${habit.id}` });

  const updated = loadHabit(habit.id);
  const tz = req.user.role === 'client'
    ? req.user.timezone
    : (db.prepare('SELECT timezone FROM users WHERE id=?').get(updated.client_id) || {}).timezone;
  res.json({ ok: true, message, habit: toCard(updated, { role: req.user.role, tz }) });
});

router.post('/:id/reject', requireAuth, (req, res) => {
  const ctx = loadDecidable(req, res);
  if (!ctx) return;
  const { p, habit } = ctx;
  const comment = String((req.body && req.body.comment) || '').trim().slice(0, 500) || null;
  const counterpart = p.proposed_by === 'coach' ? habit.coach_id : habit.client_id;

  db.prepare(`UPDATE proposals SET status = 'rejected', decided_by = ?, decision_comment = ?,
      decided_at = ? WHERE id = ?`)
    .run(req.user.role, comment, nowIso(), p.id);
  const titles = {
    edit: 'Предложение изменений отклонено',
    priority: 'Предложение смены приоритета отклонено',
    extension: 'Предложение продления отклонено',
  };
  notify(counterpart, 'proposal_rejected', titles[p.type] || 'Предложение отклонено',
    { body: comment ? `Комментарий: ${comment}` : `Привычка «${habit.name}»`, link: `#/habit/${habit.id}` });
  logEvent('proposal_rejected', { userId: req.user.id, detail: `${p.type} #${habit.id}` });
  res.json({ ok: true });
});

module.exports = router;
