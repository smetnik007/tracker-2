'use strict';
// Промежуточные цели (контрольные точки), ТЗ раздел 12.
const express = require('express');
const { db, logEvent } = require('../db');
const { todayIn, isValidDate, nowIso, asNumber } = require('../lib/util');
const { requireAuth, assertClientOfCoach, assertHabitAccess } = require('../lib/auth');
const { notify } = require('../lib/notify');
const { loadHabit } = require('../lib/habits');

const router = express.Router();

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

function serializeCheckpoint(c) {
  return {
    id: c.id, habitId: c.habit_id, name: c.name,
    goalValue: c.goal_value, unit: c.unit, dueDate: c.due_date,
    factValue: c.fact_value, status: c.status, proposedBy: c.proposed_by,
    createdAt: c.created_at, updatedAt: c.updated_at,
  };
}

function counterpartOf(habit, role) {
  return role === 'coach' ? habit.client_id : habit.coach_id;
}

// ---------- Список контрольных точек ----------
router.get('/', requireAuth, (req, res) => {
  let rows;
  if (req.query.habitId) {
    const habit = loadHabit(Number(req.query.habitId));
    assertHabitAccess(req, habit);
    rows = db.prepare('SELECT * FROM checkpoints WHERE habit_id = ? ORDER BY due_date').all(habit.id);
  } else if (req.query.clientId) {
    if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
    assertClientOfCoach(req, Number(req.query.clientId));
    rows = db.prepare(`
      SELECT c.* FROM checkpoints c JOIN habits h ON h.id = c.habit_id
      WHERE h.client_id = ? ORDER BY c.due_date`).all(Number(req.query.clientId));
  } else if (req.user.role === 'client') {
    rows = db.prepare(`
      SELECT c.* FROM checkpoints c JOIN habits h ON h.id = c.habit_id
      WHERE h.client_id = ? ORDER BY c.due_date`).all(req.user.id);
  } else {
    return bad(res, 'Укажите habitId или clientId');
  }
  res.json({ checkpoints: rows.map(serializeCheckpoint) });
});

// ---------- Создание (вторая сторона согласует) ----------
router.post('/', requireAuth, (req, res) => {
  const b = req.body || {};
  const habit = loadHabit(Number(b.habitId));
  assertHabitAccess(req, habit);
  if (!['active', 'awaiting_decision'].includes(habit.status)) {
    return bad(res, 'Контрольные точки создаются для активной привычки', 409);
  }
  const name = String(b.name || '').trim();
  const goalValue = asNumber(b.goalValue);
  const unit = String(b.unit || '').trim();
  const dueDate = String(b.dueDate || '');
  const tz = req.user.role === 'client'
    ? req.user.timezone
    : (db.prepare('SELECT timezone FROM users WHERE id=?').get(habit.client_id) || {}).timezone;
  const today = todayIn(tz);

  if (name.length < 2 || name.length > 200) return bad(res, 'Укажите название (2–200 символов)');
  if (goalValue === null || Number.isNaN(goalValue) || goalValue <= 0) {
    return bad(res, 'Плановое значение — число больше нуля');
  }
  if (!unit || unit.length > 40) return bad(res, 'Укажите единицу измерения');
  if (!isValidDate(dueDate)) return bad(res, 'Некорректная дата достижения');
  if (dueDate < today) return bad(res, 'Дата контрольной точки не может быть в прошлом');
  if (dueDate < habit.start_date || dueDate > habit.end_date) {
    return bad(res, 'Дата должна попадать в период привычки');
  }
  const dup = db.prepare(`SELECT 1 FROM checkpoints WHERE habit_id = ? AND status = 'pending' AND name = ?`)
    .get(habit.id, name);
  if (dup) return bad(res, 'Такое предложение уже ожидает согласования', 409);

  const r = db.prepare(`INSERT INTO checkpoints (habit_id, name, goal_value, unit, due_date,
      status, proposed_by, created_at, updated_at) VALUES (?,?,?,?,?,'pending',?,?,?)`)
    .run(habit.id, name, goalValue, unit, dueDate, req.user.role, nowIso(), nowIso());

  notify(counterpartOf(habit, req.user.role), 'checkpoint_proposed',
    'Предложена промежуточная цель',
    { body: `${req.user.name}: «${name}» до ${dueDate}`, link: `#/habit/${habit.id}` });
  logEvent('checkpoint_created', { userId: req.user.id, detail: `#${r.lastInsertRowid}` });
  res.status(201).json({ checkpoint: serializeCheckpoint(
    db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(r.lastInsertRowid)) });
});

// ---------- Согласование / отклонение ----------
router.post('/:id/approve', requireAuth, (req, res) => {
  const c = db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(Number(req.params.id));
  if (!c) return bad(res, 'Контрольная точка не найдена', 404);
  const habit = loadHabit(c.habit_id);
  assertHabitAccess(req, habit);
  if (c.status !== 'pending') return bad(res, 'Уже согласовано или отклонено', 409);
  if (c.proposed_by === req.user.role) {
    return bad(res, 'Решение принимает вторая сторона', 403);
  }
  db.prepare(`UPDATE checkpoints SET status = 'active', updated_at = ? WHERE id = ?`)
    .run(nowIso(), c.id);
  notify(habit[c.proposed_by === 'coach' ? 'coach_id' : 'client_id'], 'checkpoint_approved',
    'Промежуточная цель согласована',
    { body: `«${c.name}» до ${c.due_date}`, link: `#/habit/${habit.id}` });
  logEvent('checkpoint_approved', { userId: req.user.id, detail: `#${c.id}` });
  res.json({ checkpoint: serializeCheckpoint(
    db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(c.id)) });
});

router.post('/:id/reject', requireAuth, (req, res) => {
  const c = db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(Number(req.params.id));
  if (!c) return bad(res, 'Контрольная точка не найдена', 404);
  const habit = loadHabit(c.habit_id);
  assertHabitAccess(req, habit);
  if (c.status !== 'pending') return bad(res, 'Уже согласовано или отклонено', 409);
  if (c.proposed_by === req.user.role) return bad(res, 'Решение принимает вторая сторона', 403);

  db.prepare(`UPDATE checkpoints SET status = 'rejected', updated_at = ? WHERE id = ?`)
    .run(nowIso(), c.id);
  notify(habit[c.proposed_by === 'coach' ? 'coach_id' : 'client_id'], 'checkpoint_rejected',
    'Промежуточная цель отклонена', { body: `«${c.name}»`, link: `#/habit/${habit.id}` });
  res.json({ ok: true });
});

// ---------- Фактический результат (клиент) ----------
router.post('/:id/fact', requireAuth, (req, res) => {
  if (req.user.role !== 'client') return bad(res, 'Недостаточно прав', 403);
  const c = db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(Number(req.params.id));
  if (!c) return bad(res, 'Контрольная точка не найдена', 404);
  const habit = loadHabit(c.habit_id);
  assertHabitAccess(req, habit);
  if (!['active', 'overdue'].includes(c.status)) {
    return bad(res, 'Факт вносится для согласованной цели', 409);
  }
  const factValue = asNumber(req.body && req.body.factValue);
  if (factValue === null || Number.isNaN(factValue) || factValue < 0) {
    return bad(res, 'Укажите фактическое значение (неотрицательное число)');
  }

  // Цель достигнута только при факте ≥ планового значения (тот же принцип, что у
  // ежедневных отметок, п.7 ТЗ). При недостижении цели факт сохраняется, статус не меняется.
  const reached = c.goal_value === null || c.goal_value === undefined || factValue >= c.goal_value;
  db.prepare(`UPDATE checkpoints SET fact_value = ?, status = ?, updated_at = ? WHERE id = ?`)
    .run(factValue, reached ? 'done' : c.status, nowIso(), c.id);
  if (reached) {
    notify(habit.coach_id, 'checkpoint_done', 'Контрольная точка выполнена',
      { body: `«${c.name}»: ${factValue} ${c.unit}`, link: `#/habit/${habit.id}` });
    logEvent('checkpoint_done', { userId: req.user.id, detail: `#${c.id}` });
  } else {
    logEvent('checkpoint_fact', { userId: req.user.id, detail: `#${c.id} ${factValue}/${c.goal_value}` });
  }
  res.json({ checkpoint: serializeCheckpoint(
    db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(c.id)) });
});

module.exports = router;
module.exports.serializeCheckpoint = serializeCheckpoint;
