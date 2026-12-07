'use strict';
// Статистика и аналитика, экспорт отчётов (ТЗ, раздел 13).
const express = require('express');
const { db } = require('../db');
const { todayIn, addDays, diffDays, isValidDate, formatRu } = require('../lib/util');
const { requireAuth, assertClientOfCoach, httpError } = require('../lib/auth');
const { marksToMap, calcStreaks, calcPercent, dynamics } = require('../lib/stats');
const { sendPdf, sendExcel } = require('../lib/export');

const router = express.Router();

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

function resolveClient(req) {
  if (req.user.role === 'client') return req.user;
  const clientId = Number(req.query.clientId);
  if (!clientId) throw httpError(400, 'Укажите clientId');
  return assertClientOfCoach(req, clientId);
}

function resolveRange(req, client) {
  const today = todayIn(client.timezone);
  let from = isValidDate(req.query.from) ? req.query.from : addDays(today, -29);
  let to = isValidDate(req.query.to) ? req.query.to : today;
  if (from > to) [from, to] = [to, from];
  if (diffDays(from, to) > 731) throw httpError(400, 'Слишком большой период (максимум 2 года)');
  return { from, to, today };
}

/**
 * Построение отчёта по клиенту за период.
 * Процента: (полные + 0.5×частичные) / дни периода × 100 (п.25.5 ТЗ).
 */
function buildReport(client, from, to, today) {
  const habits = db.prepare(`
    SELECT * FROM habits WHERE client_id = ?
      AND status NOT IN ('pending','rejected')`).all(client.id);

  const days = {};
  for (let d = from; d <= to; d = addDays(d, 1)) days[d] = { done: 0, partial: 0, missed: 0, total: 0 };

  const list = [];
  let sumWeighted = 0; let sumElapsed = 0;
  let sumDone = 0; let sumPartial = 0; let sumMissed = 0;
  let bestCurrent = 0; let bestMax = 0; let activeHabits = 0;

  for (const h of habits) {
    const rows = db.prepare('SELECT date, status FROM marks WHERE habit_id = ?').all(h.id);
    const marks = marksToMap(rows);
    const pct = calcPercent(h.start_date, h.end_date, marks, from, to, today);
    const streaks = calcStreaks(h.start_date, marks, today);
    const maxStreak = Math.max(h.max_streak, streaks.max);
    const wk = dynamics(h.start_date, h.end_date, marks, today, 7);
    const mo = dynamics(h.start_date, h.end_date, marks, today, 30);

    // вклад в дневную сводку
    const start = h.start_date > from ? h.start_date : from;
    const end = h.end_date < to ? h.end_date : to;
    const limit = today < end ? today : end;
    for (let d = start; d <= limit; d = addDays(d, 1)) {
      const s = marks.get(d);
      if (s === 'done') days[d].done++;
      else if (s === 'partial') days[d].partial++;
      else days[d].missed++;
      days[d].total++;
    }

    sumWeighted += pct.done + 0.5 * pct.partial;
    sumElapsed += pct.elapsed;
    sumDone += pct.done; sumPartial += pct.partial; sumMissed += pct.missed;
    bestCurrent = Math.max(bestCurrent, streaks.current);
    bestMax = Math.max(bestMax, maxStreak);
    if (h.status === 'active') activeHabits++;

    list.push({
      habitId: h.id, name: h.name, priority: h.priority, status: h.status,
      unit: h.unit, goalValue: h.goal_value,
      percent: pct.percent, done: pct.done, partial: pct.partial, missed: pct.missed,
      currentStreak: streaks.current, maxStreak,
      weekPercent: wk.current, prevWeekPercent: wk.previous,
      monthPercent: mo.current, prevMonthPercent: mo.previous,
    });
  }

  list.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name, 'ru'));

  return {
    range: { from, to },
    overall: {
      percent: sumElapsed ? Math.round((sumWeighted / sumElapsed) * 100) : 0,
      done: sumDone, partial: sumPartial, missed: sumMissed,
      currentStreak: bestCurrent, maxStreak: bestMax, activeHabits,
    },
    habits: list,
    days,
  };
}

router.get('/', requireAuth, (req, res, next) => {
  try {
    const client = resolveClient(req);
    const { from, to, today } = resolveRange(req, client);
    res.json(buildReport(client, from, to, today));
  } catch (e) { next(e); }
});

// ---------- Экспорт отчёта: PDF / Excel ----------
router.get('/export', requireAuth, async (req, res, next) => {
  try {
    const client = resolveClient(req);
    const { from, to, today } = resolveRange(req, client);
    const report = buildReport(client, from, to, today);
    const full = {
      ...report,
      clientName: client.name,
      fromRu: formatRu(from), toRu: formatRu(to),
      generatedAt: new Intl.DateTimeFormat('ru-RU', {
        dateStyle: 'long', timeStyle: 'short',
      }).format(new Date()),
    };
    const format = String(req.query.format || 'pdf').toLowerCase();
    if (format === 'pdf') return sendPdf(full, res);
    if (format === 'excel') return await sendExcel(full, res);
    return bad(res, 'format: pdf или excel');
  } catch (e) { next(e); }
});

module.exports = router;
module.exports.buildReport = buildReport;
