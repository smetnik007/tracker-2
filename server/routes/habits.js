'use strict';
// Привычки: создание, согласование, изменения, приоритеты, порядок, архив,
// продление (ТЗ, разделы 6, 11, 12).
const express = require('express');
const { db, tx, logEvent } = require('../db');
const {
  todayIn, addDays, diffDays, isValidDate, nowIso, asNumber,
} = require('../lib/util');
const {
  requireAuth, assertClientOfCoach, assertHabitAccess, httpError,
} = require('../lib/auth');
const { notify } = require('../lib/notify');
const {
  loadHabit, toCard, listHabits, nextOrder, saveVersion, PRIORITY_ORDER,
} = require('../lib/habits');
const { serializeCheckpoint } = require('./checkpoints');

const router = express.Router();

const DURATIONS = [21, 30, 60, 90];
const PRIORITIES = ['high', 'medium', 'low'];

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

function viewer(req, habit) {
  return req.user.role === 'coach'
    ? { role: 'coach', tz: (db.prepare('SELECT timezone FROM users WHERE id=?').get(habit.client_id) || {}).timezone }
    : { role: 'client', tz: req.user.timezone };
}

function serializeProposal(p, habit) {
  const names = habit
    ? {
      coach: (db.prepare('SELECT name FROM users WHERE id=?').get(habit.coach_id) || {}).name,
      client: (db.prepare('SELECT name FROM users WHERE id=?').get(habit.client_id) || {}).name,
    }
    : {};
  return {
    id: p.id, habitId: p.habit_id, habitName: habit ? habit.name : null,
    type: p.type, payload: JSON.parse(p.payload), comment: p.comment,
    status: p.status, proposedBy: p.proposed_by,
    proposedByName: names[p.proposed_by] || null,
    createdAt: p.created_at, decidedAt: p.decided_at, decisionComment: p.decision_comment,
  };
}

// ---------- Список привычек ----------
router.get('/', requireAuth, (req, res) => {
  if (req.user.role === 'client') {
    const habits = listHabits(
      `client_id = ? AND status != 'rejected'`,
      [req.user.id], 'client', req.user.timezone);
    return res.json({ habits });
  }
  const clientId = Number(req.query.clientId);
  if (!clientId) return bad(res, 'Укажите clientId');
  const client = assertClientOfCoach(req, clientId);
  const habits = listHabits(
    `client_id = ? AND status != 'rejected'`,
    [client.id], 'coach', client.timezone);
  res.json({ habits });
});

// ---------- Карточка привычки ----------
router.get('/:id', requireAuth, (req, res) => {
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  const v = viewer(req, habit);
  const card = toCard(habit, { role: v.role, tz: v.tz });

  const checkpoints = db.prepare('SELECT * FROM checkpoints WHERE habit_id = ? ORDER BY due_date')
    .all(habit.id).map(serializeCheckpoint);
  const versions = db.prepare('SELECT * FROM habit_versions WHERE habit_id = ? ORDER BY id DESC')
    .all(habit.id).map(x => ({
      id: x.id, snapshot: JSON.parse(x.snapshot), changedBy: x.changed_by,
      note: x.note, createdAt: x.created_at,
    }));
  const proposals = db.prepare('SELECT * FROM proposals WHERE habit_id = ? ORDER BY id DESC')
    .all(habit.id).map(p => serializeProposal(p, habit));
  const periods = db.prepare('SELECT * FROM habit_periods WHERE habit_id = ? ORDER BY period_number')
    .all(habit.id).map(x => ({
      periodNumber: x.period_number, startDate: x.start_date, endDate: x.end_date,
      durationDays: x.duration_days,
    }));

  res.json({ habit: card, checkpoints, versions, proposals, periods });
});

// ---------- Создание привычки ----------
router.post('/', requireAuth, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const description = String(b.description || '').trim() || null;
  const goalValue = asNumber(b.goalValue);
  const unit = String(b.unit || '').trim();
  const durationDays = Number(b.durationDays);
  const startDate = b.startDate ? String(b.startDate) : todayIn(req.user.timezone);

  if (name.length < 2 || name.length > 100) return bad(res, 'Укажите название привычки (2–100 символов)');
  if (description && description.length > 1000) return bad(res, 'Описание — не более 1000 символов');
  if (goalValue === null || Number.isNaN(goalValue) || goalValue <= 0) {
    return bad(res, 'Укажите измеримую цель (число больше нуля) — п.8 ТЗ');
  }
  if (!unit || unit.length > 40) return bad(res, 'Укажите единицу измерения (до 40 символов)');
  if (!DURATIONS.includes(durationDays)) return bad(res, 'Длительность: 21, 30, 60 или 90 дней');
  if (!isValidDate(startDate)) return bad(res, 'Некорректная дата начала');
  const today = todayIn(req.user.timezone);
  if (startDate < today) return bad(res, 'Отметки и старт привычки задним числом запрещены');
  if (startDate > addDays(today, 365)) return bad(res, 'Слишком далёкая дата начала');

  // Приоритет назначает коуч (п.6.4) — у клиента по умолчанию «средний»
  const priority = req.user.role === 'coach' && PRIORITIES.includes(b.priority)
    ? b.priority : 'medium';

  // Коуч может работать только с закреплёнными клиентами (п.2.1)
  const clientId = req.user.role === 'coach'
    ? assertClientOfCoach(req, Number(b.clientId)).id
    : req.user.id;
  if (req.user.role === 'client' && !req.user.coach_id) {
    return bad(res, 'За вами не закреплён коуч', 409);
  }

  const endDate = addDays(startDate, durationDays - 1);
  const status = req.user.role === 'coach' ? 'active' : 'pending';
  const createdAt = nowIso();

  const habitId = tx(() => {
    const r = db.prepare(`
      INSERT INTO habits (coach_id, client_id, name, description, goal_value, unit,
        priority, duration_days, start_date, end_date, status, created_by,
        order_client, order_coach, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        req.user.role === 'coach' ? req.user.id : req.user.coach_id,
        clientId,
        name, description, goalValue, unit, priority, durationDays,
        startDate, endDate, status, req.user.role,
        nextOrder(clientId, 'client'),
        nextOrder(clientId, 'coach'),
        createdAt, createdAt);
    const habitId = Number(r.lastInsertRowid);
    db.prepare(`INSERT INTO habit_periods (habit_id, period_number, start_date, end_date,
                 duration_days, created_at) VALUES (?,?,?,?,?,?)`)
      .run(habitId, 1, startDate, endDate, durationDays, createdAt);
    return habitId;
  });

  const habit = loadHabit(habitId);
  if (status === 'pending') {
    notify(habit.coach_id, 'habit_proposed', 'Клиент предложил новую привычку',
      { body: `${req.user.name}: «${name}»`, link: `#/habit/${habitId}`, dedupe: `habit_new_${habitId}` });
  } else {
    notify(habit.client_id, 'habit_created', 'Новая привычка от коуча',
      { body: `«${name}» — ${goalValue} ${unit}, ${durationDays} дней`, link: `#/habit/${habitId}` });
  }
  logEvent('habit_created', { userId: req.user.id, detail: `#${habitId} ${name}` });
  res.status(201).json({ habit: toCard(habit, viewer(req, habit)) });
});

// ---------- Одобрение / отклонение новой привычки (коуч) ----------
router.post('/:id/approve', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (habit.status !== 'pending') return bad(res, 'Привычка уже не ожидает согласования', 409);

  db.prepare(`UPDATE habits SET status = 'active', updated_at = ? WHERE id = ?`)
    .run(nowIso(), habit.id);
  notify(habit.client_id, 'habit_approved', 'Привычка одобрена коучем',
    { body: `«${habit.name}» можно начинать отмечать`, link: `#/habit/${habit.id}` });
  logEvent('habit_approved', { userId: req.user.id, detail: `#${habit.id}` });
  const updated = loadHabit(habit.id);
  res.json({ habit: toCard(updated, viewer(req, updated)) });
});

router.post('/:id/reject', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (habit.status !== 'pending') return bad(res, 'Привычка уже не ожидает согласования', 409);
  const comment = String((req.body && req.body.comment) || '').trim().slice(0, 500);

  db.prepare(`UPDATE habits SET status = 'rejected', updated_at = ? WHERE id = ?`)
    .run(nowIso(), habit.id);
  notify(habit.client_id, 'habit_rejected', 'Предложение привычки отклонено',
    { body: comment ? `Коуч: ${comment}` : `«${habit.name}»`, link: '#/habits' });
  logEvent('habit_rejected', { userId: req.user.id, detail: `#${habit.id}` });
  res.json({ ok: true });
});

// ---------- Предложение об изменении (обе стороны, согласование обязательно) ----------
router.post('/:id/proposal', requireAuth, (req, res) => {
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (!['active', 'awaiting_decision'].includes(habit.status)) {
    return bad(res, 'Изменения возможны только для активной привычки', 409);
  }
  const b = req.body || {};
  const type = String(b.type || '');
  const comment = String(b.comment || '').trim().slice(0, 500) || null;
  let payload;

  if (type === 'edit') {
    payload = {};
    if (b.payload && typeof b.payload === 'object') {
      if (b.payload.name !== undefined) {
        const n = String(b.payload.name).trim();
        if (n.length < 2 || n.length > 100) return bad(res, 'Название: 2–100 символов');
        payload.name = n;
      }
      if (b.payload.description !== undefined) {
        payload.description = String(b.payload.description || '').trim().slice(0, 1000) || null;
      }
      if (b.payload.goalValue !== undefined) {
        const g = asNumber(b.payload.goalValue);
        if (g === null || Number.isNaN(g) || g <= 0) return bad(res, 'Цель — число больше нуля');
        payload.goalValue = g;
      }
      if (b.payload.unit !== undefined) {
        const u = String(b.payload.unit).trim();
        if (!u || u.length > 40) return bad(res, 'Единица измерения: до 40 символов');
        payload.unit = u;
      }
    }
    if (!Object.keys(payload).length) return bad(res, 'Нет изменений для согласования');
  } else if (type === 'priority') {
    const p = String(b.payload && b.payload.priority);
    if (!PRIORITIES.includes(p)) return bad(res, 'Некорректный приоритет');
    if (req.user.role === 'coach') return bad(res, 'Приоритет назначается коучем', 403);
    payload = { priority: p };
  } else {
    return bad(res, 'Неизвестный тип предложения');
  }

  const duplicate = db.prepare(`SELECT 1 FROM proposals WHERE habit_id = ? AND status='pending'`)
    .get(habit.id);
  if (duplicate) return bad(res, 'По этой привычке уже есть предложение на согласовании', 409);

  const r = db.prepare(`INSERT INTO proposals (habit_id, type, payload, comment, proposed_by, created_at)
                        VALUES (?,?,?,?,?,?)`)
    .run(habit.id, type, JSON.stringify(payload), comment, req.user.role, nowIso());

  const counterpart = req.user.role === 'coach' ? habit.client_id : habit.coach_id;
  const titles = {
    edit: 'Предложение изменить привычку',
    priority: 'Предложение изменить приоритет',
  };
  notify(counterpart, `proposal_${type}`, titles[type],
    { body: `${req.user.name}: «${habit.name}»${comment ? ` — ${comment}` : ''}`,
      link: `#/habit/${habit.id}` });
  logEvent('proposal_created', { userId: req.user.id, detail: `${type} #${habit.id}` });
  res.status(201).json({ proposal: serializeProposal(
    db.prepare('SELECT * FROM proposals WHERE id = ?').get(r.lastInsertRowid), habit) });
});

// ---------- Порядок привычек (без согласования, п.6.5) ----------
router.post('/:id/order', requireAuth, (req, res) => {
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  const order = Math.max(0, Math.min(999, Number(req.body && req.body.order) || 0));
  const col = req.user.role === 'coach' ? 'order_coach' : 'order_client';
  db.prepare(`UPDATE habits SET ${col} = ?, updated_at = ? WHERE id = ?`)
    .run(order, nowIso(), habit.id);
  res.json({ ok: true }); // порядок не влияет на статистику, серии и сроки
});

// ---------- Архивирование и восстановление (коуч) ----------
router.post('/:id/archive', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (!['active', 'awaiting_decision', 'pending'].includes(habit.status)) {
    return bad(res, 'Привычка уже в архиве', 409);
  }
  db.prepare(`UPDATE habits SET status = 'archived', updated_at = ? WHERE id = ?`)
    .run(nowIso(), habit.id);
  notify(habit.client_id, 'habit_archived', 'Привычка перемещена в архив',
    { body: `«${habit.name}» — история и статистика сохранены`, link: '#/archive' });
  logEvent('habit_archived', { userId: req.user.id, detail: `#${habit.id}` });
  const updated = loadHabit(habit.id);
  res.json({ habit: toCard(updated, viewer(req, updated)) });
});

router.post('/:id/restore', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (habit.status !== 'archived') return bad(res, 'Привычка не в архиве', 409);
  const status = habit.end_date >= todayIn(req.user.timezone) ? 'active' : 'awaiting_decision';
  db.prepare(`UPDATE habits SET status = ?, updated_at = ? WHERE id = ?`)
    .run(status, nowIso(), habit.id);
  notify(habit.client_id, 'habit_restored', 'Привычка восстановлена из архива',
    { body: `«${habit.name}»`, link: `#/habit/${habit.id}` });
  const updated = loadHabit(habit.id);
  res.json({ habit: toCard(updated, viewer(req, updated)) });
});

// ---------- Продление: предложение нового периода (п.11.3) ----------
router.post('/:id/extension', requireAuth, (req, res) => {
  const habit = loadHabit(Number(req.params.id));
  assertHabitAccess(req, habit);
  if (!['active', 'awaiting_decision'].includes(habit.status)) {
    return bad(res, 'Продление возможно только для активной привычки', 409);
  }
  const durationDays = Number(req.body && req.body.durationDays);
  if (!DURATIONS.includes(durationDays)) return bad(res, 'Период: 21, 30, 60 или 90 дней');
  const duplicate = db.prepare(`SELECT 1 FROM proposals WHERE habit_id = ? AND status='pending'`)
    .get(habit.id);
  if (duplicate) return bad(res, 'По этой привычке уже есть предложение на согласовании', 409);

  const comment = String((req.body && req.body.comment) || '').trim().slice(0, 500) || null;
  const r = db.prepare(`INSERT INTO proposals (habit_id, type, payload, comment, proposed_by, created_at)
                        VALUES (?,?,?,?,?,?)`)
    .run(habit.id, 'extension', JSON.stringify({ durationDays }), comment, req.user.role, nowIso());

  const counterpart = req.user.role === 'coach' ? habit.client_id : habit.coach_id;
  notify(counterpart, 'proposal_extension', 'Предложение продлить привычку',
    { body: `${req.user.name}: «${habit.name}» — ещё ${durationDays} дней${comment ? ` (${comment})` : ''}`,
      link: `#/habit/${habit.id}` });
  logEvent('extension_proposed', { userId: req.user.id, detail: `#${habit.id} +${durationDays}` });
  res.status(201).json({ proposal: serializeProposal(
    db.prepare('SELECT * FROM proposals WHERE id = ?').get(r.lastInsertRowid), habit) });
});

module.exports = router;
module.exports.serializeProposal = serializeProposal;
