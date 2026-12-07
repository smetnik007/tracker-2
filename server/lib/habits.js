'use strict';
// Загрузка и сериализация привычек (карточка для клиента и коуча).
const path = require('path');
const { db } = require('../db');
const { todayIn, diffDays, addDays } = require('./util');
const { marksToMap, calcStreaks, calcPercent, dynamics } = require('./stats');

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

function loadHabit(id) {
  return db.prepare('SELECT * FROM habits WHERE id = ?').get(id);
}

function habitMarks(habitId) {
  return db.prepare('SELECT * FROM marks WHERE habit_id = ? ORDER BY date').all(habitId);
}

function photoUrl(photoPath) {
  return photoPath ? '/api/files/photos/' + path.basename(photoPath) : null;
}

function withFeedback(mark) {
  if (!mark) return null;
  const fb = db.prepare('SELECT * FROM mark_feedback WHERE mark_id = ?').get(mark.id);
  return {
    id: mark.id, habitId: mark.habit_id, date: mark.date, status: mark.status,
    planValue: mark.plan_value, factValue: mark.fact_value, comment: mark.comment,
    photoUrl: photoUrl(mark.photo_path), createdAt: mark.created_at,
    feedback: fb ? {
      comment: fb.comment, rating: fb.rating,
      createdAt: fb.updated_at || fb.created_at,
    } : null,
  };
}

function hasPendingProposal(habitId) {
  return !!db.prepare(`SELECT 1 FROM proposals WHERE habit_id = ? AND status = 'pending'`).get(habitId);
}

/**
 * Карточка привычки со всеми вычисляемыми полями (ТЗ, п.4.2).
 * @param {object} habit строка привычки
 * @param {{role:'client'|'coach', tz?:string, today?:string, marks?:Map}} opts
 */
function toCard(habit, opts = {}) {
  const role = opts.role || 'client';
  const tz = opts.tz || 'Europe/Moscow';
  const today = opts.today || todayIn(tz);
  const marks = opts.marks || marksToMap(habitMarks(habit.id));

  const { current, max: periodMax } = calcStreaks(habit.start_date, marks, today);
  const maxStreak = Math.max(habit.max_streak, periodMax);
  const pct = calcPercent(habit.start_date, habit.end_date, marks, habit.start_date, today, today);
  const daysLeft = Math.max(0, diffDays(today, habit.end_date));
  const inPeriod = today >= habit.start_date && today <= habit.end_date;
  const todayMarkRow = inPeriod ? marks.get(today) : undefined;
  const markRow = inPeriod && todayMarkRow !== undefined
    ? db.prepare('SELECT * FROM marks WHERE habit_id = ? AND date = ?').get(habit.id, today)
    : null;

  const canMark = role === 'client' && habit.status === 'active' && inPeriod;

  return {
    id: habit.id, clientId: habit.client_id, coachId: habit.coach_id,
    name: habit.name, description: habit.description,
    goalValue: habit.goal_value, unit: habit.unit,
    priority: habit.priority, durationDays: habit.duration_days,
    startDate: habit.start_date, endDate: habit.end_date,
    status: habit.status, createdBy: habit.created_by,
    order: role === 'client' ? habit.order_client : habit.order_coach,
    periodNumber: habit.period_number, maxStreak,
    createdAt: habit.created_at, updatedAt: habit.updated_at,
    // вычисляемые:
    currentStreak: current, percent: pct.percent, daysLeft,
    todayStatus: markRow ? markRow.status : null,
    todayMark: withFeedback(markRow),
    proposalPending: habit.status === 'pending' || hasPendingProposal(habit.id),
    canMark,
    doneCount: pct.done, partialCount: pct.partial, missedCount: pct.missed,
  };
}

/** Список привычек: сортировка по приоритету, затем по порядку пользователя */
function listHabits(where, params, role, tz) {
  const rows = db.prepare(`SELECT * FROM habits WHERE ${where} ORDER BY id`).all(...params);
  const today = todayIn(tz);
  const cards = rows.map(h => toCard(h, { role, tz, today }));
  cards.sort((a, b) =>
    (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]) || (a.order - b.order) || (a.id - b.id));
  return cards;
}

function nextOrder(clientId, scope) {
  const col = scope === 'coach' ? 'order_coach' : 'order_client';
  const row = db.prepare(`SELECT COALESCE(MAX(${col}), -1) AS m FROM habits WHERE client_id = ?`)
    .get(clientId);
  return (row ? row.m : -1) + 1;
}

/** Сохранить снимок изменений в историю */
function saveVersion(habit, changedBy, note) {
  const snapshot = JSON.stringify({
    name: habit.name, description: habit.description, goalValue: habit.goal_value,
    unit: habit.unit, priority: habit.priority, durationDays: habit.duration_days,
    startDate: habit.start_date, endDate: habit.end_date, status: habit.status,
  });
  db.prepare(`INSERT INTO habit_versions (habit_id, snapshot, changed_by, note, created_at)
              VALUES (?,?,?,?,?)`)
    .run(habit.id, snapshot, changedBy, note || null, now());
}

function now() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

/** Текущая серия привычки (для дашборда коуча) */
function currentStreakOf(habit, today) {
  const marks = marksToMap(habitMarks(habit.id));
  return calcStreaks(habit.start_date, marks, today).current;
}

/** Общий процент за окно (для карточки клиента) */
function percentOf(habit, from, to, today) {
  const marks = marksToMap(habitMarks(habit.id));
  return calcPercent(habit.start_date, habit.end_date, marks, from, to, today);
}

module.exports = {
  PRIORITY_ORDER, loadHabit, habitMarks, photoUrl, withFeedback, toCard, listHabits,
  nextOrder, saveVersion, currentStreakOf, percentOf, now, dynamics, addDays,
};
