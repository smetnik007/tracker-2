'use strict';
// Юнит-тесты правил расчёта серий и процентов (ТЗ, п.7.4, 13.1, 24.4).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  marksToMap, calcStreaks, calcPercent, dynamics, milestoneReached,
} = require('../server/lib/stats');

const m = (...pairs) => marksToMap(pairs.map(([date, status]) => ({ date, status })));

test('Серия: «Выполнено» и «Частично выполнено» сохраняют серию', () => {
  const marks = m(
    ['2026-12-01', 'done'],
    ['2026-12-02', 'partial'],
    ['2026-12-03', 'done'],
    ['2026-12-04', 'done'],
  );
  const { current, max } = calcStreaks('2026-12-01', marks, '2026-12-04');
  assert.equal(current, 4);
  assert.equal(max, 4);
});

test('Серия: «Не выполнено» прерывает серию', () => {
  const marks = m(
    ['2026-12-01', 'done'],
    ['2026-12-02', 'done'],
    ['2026-12-03', 'none'],
    ['2026-12-04', 'done'],
  );
  const { current, max } = calcStreaks('2026-12-01', marks, '2026-12-04');
  assert.equal(current, 1);
  assert.equal(max, 2); // максимальная серия не уменьшается
});

test('Серия: отсутствие отметки прерывает серию', () => {
  const marks = m(['2026-12-01', 'done'], ['2026-12-03', 'done'], ['2026-12-04', 'done']);
  const { current, max } = calcStreaks('2026-12-01', marks, '2026-12-04');
  assert.equal(current, 2); // 3 и 4 декабря
  assert.equal(max, 2);
});

test('Серия: сегодняшний день без отметки не прерывает серию (день ещё не закрыт)', () => {
  const marks = m(['2026-12-01', 'done'], ['2026-12-02', 'done'], ['2026-12-03', 'done']);
  const { current } = calcStreaks('2026-12-01', marks, '2026-12-04');
  assert.equal(current, 3);
});

test('Серия: сегодняшняя отметка «частично» продолжает вчерашнюю', () => {
  const marks = m(['2026-12-02', 'done'], ['2026-12-03', 'done'], ['2026-12-04', 'partial']);
  const { current } = calcStreaks('2026-12-01', marks, '2026-12-04');
  assert.equal(current, 3);
});

test('Серия не считается до даты начала привычки', () => {
  const marks = m(['2026-12-03', 'done'], ['2026-12-04', 'done']);
  const { current } = calcStreaks('2026-12-03', marks, '2026-12-04');
  assert.equal(current, 2);
  const { current: c2 } = calcStreaks('2026-12-05', marks, '2026-12-06');
  assert.equal(c2, 0); // будущая привычка
});

test('Процент: (полные + 0.5×частичные) / дни периода × 100', () => {
  const marks = m(
    ['2026-12-01', 'done'],
    ['2026-12-02', 'done'],
    ['2026-12-03', 'partial'],
    ['2026-12-04', 'none'], // пропуск — в знаменателе
  );
  // 4 дня: 2 done + 1 partial + 1 'none' → (2 + 0.5)/4 = 62.5% → 63%
  const r = calcPercent('2026-12-01', '2026-12-30', marks, '2026-12-01', '2026-12-04', '2026-12-04');
  assert.equal(r.done, 2);
  assert.equal(r.partial, 1);
  assert.equal(r.missed, 1); // 'none' — пропуск
  assert.equal(r.elapsed, 4);
  assert.equal(r.percent, 63);
});

test('Процент: дни после сегодня и после окончания не учитываются', () => {
  const marks = m(['2026-12-01', 'done']);
  // период уже закончился 2 декабря, «сегодня» 10-е
  const r = calcPercent('2026-12-01', '2026-12-02', marks, '2026-12-01', '2026-12-10', '2026-12-10');
  assert.equal(r.elapsed, 2); // 1-е выполнено, 2-е пропущено
  assert.equal(r.percent, 50);
});

test('Динамика: текущее окно против предыдущего', () => {
  const marks = {};
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.UTC(2026, 11, 7 - i));
    marks[d.toISOString().slice(0, 10)] = 'done';
  }
  const map = marksToMap(Object.entries(marks).map(([date, status]) => ({ date, status })));
  // «сегодня» 7 декабря: текущая неделя 1-7 (все done), предыдущая 24-30 ноября (нет отметок)
  const d = dynamics('2026-11-24', '2026-12-31', map, '2026-12-07', 7);
  assert.equal(d.current, 100);
  assert.equal(d.previous, 0);
});

test('Достижения: рубежи 7/14/30/100', () => {
  assert.deepEqual(milestoneReached(6), []);
  assert.deepEqual(milestoneReached(7), [7]);
  assert.deepEqual(milestoneReached(14), [7, 14]);
  assert.deepEqual(milestoneReached(35), [7, 14, 30]);
  assert.deepEqual(milestoneReached(120), [7, 14, 30, 100]);
});
