'use strict';
// Правила расчёта серий и процентов выполнения (ТЗ, разделы 7.4, 13, п.25.5).
// Формула процента: percent = round((done + 0.5*partial) / elapsedDays * 100),
// elapsedDays — календарные дни периода; дни без отметки входят в знаменатель.
const { addDays, diffDays } = require('./util');

const STREAK_KEEP = new Set(['done', 'partial']); // сохраняют серию
const ACHIEVEMENT_MILESTONES = [7, 14, 30, 100];

/** marks: [{date, status}] → Map<date, status> */
function marksToMap(marks) {
  const m = new Map();
  for (const x of marks) m.set(x.date, x.status);
  return m;
}

/**
 * Текущая и максимальная серия (календарные дни, включая выходные).
 * - «Выполнено»/«Частично выполнено» сохраняют серию;
 * - «Не выполнено» и отсутствие отметки прерывают;
 * - сегодняшний день без отметки НЕ прерывает серию (день ещё не закрыт).
 */
function calcStreaks(periodStart, marks /* Map */, today) {
  // --- текущая серия ---
  let current = 0;
  if (today >= periodStart) {
    let d = today;
    if (!STREAK_KEEP.has(marks.get(d))) d = addDays(d, -1); // сегодня ещё не закрыто
    while (d >= periodStart) {
      if (STREAK_KEEP.has(marks.get(d))) { current++; d = addDays(d, -1); } else break;
    }
  }
  // --- максимальная серия за историю ---
  let max = 0; let run = 0;
  for (let d = periodStart; d <= today; d = addDays(d, 1)) {
    if (STREAK_KEEP.has(marks.get(d))) { run++; if (run > max) max = run; }
    else run = 0;
  }
  return { current, max };
}

/**
 * Процент выполнения за период.
 * @param {string} habitStart дата начала (текущего периода)
 * @param {string} habitEnd   дата окончания
 * @param {Map} marks
 * @param {string} from левая граница окна
 * @param {string} to   правая граница окна
 * @param {string} today сегодняшняя дата (дни после сегодня не учитываются)
 */
function calcPercent(habitStart, habitEnd, marks, from, to, today) {
  const start = habitStart > from ? habitStart : from;
  const end = habitEnd < to ? habitEnd : to;
  const limit = today < end ? today : end;
  let done = 0; let partial = 0; let missed = 0;
  if (limit >= start) {
    for (let d = start; d <= limit; d = addDays(d, 1)) {
      const s = marks.get(d);
      if (s === 'done') done++;
      else if (s === 'partial') partial++;
      else missed++; // 'none' или пропуск
    }
  }
  const elapsed = limit >= start ? diffDays(start, limit) + 1 : 0;
  const percent = elapsed ? Math.round(((done + 0.5 * partial) / elapsed) * 100) : 0;
  return { percent, done, partial, missed, elapsed };
}

/** Процент строго по окну [from,to] внутри периода привычки */
function percentWindow(habitStart, habitEnd, marks, from, to, today) {
  return calcPercent(habitStart, habitEnd, marks, from, to, today).percent;
}

/** Динамика: текущее окно против предыдущего (неделя/месяц) */
function dynamics(habitStart, habitEnd, marks, today, windowDays) {
  const curFrom = addDays(today, -(windowDays - 1));
  const prevTo = addDays(curFrom, -1);
  const prevFrom = addDays(prevTo, -(windowDays - 1));
  return {
    current: percentWindow(habitStart, habitEnd, marks, curFrom, today, today),
    previous: percentWindow(habitStart, habitEnd, marks, prevFrom, prevTo, today),
  };
}

/** Достижения за серию: какие рубежи пересечены */
function milestoneReached(streak) {
  return ACHIEVEMENT_MILESTONES.filter(m => streak >= m);
}

module.exports = {
  marksToMap, calcStreaks, calcPercent, percentWindow, dynamics,
  ACHIEVEMENT_MILESTONES, milestoneReached,
};
