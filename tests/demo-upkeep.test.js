'use strict';
// Ежедневная поддержка демо-витрины (DEMO_MODE=1): через несколько дней после
// деплоя «активный» клиент продолжает отмечать дни, и панель коуча не показывает
// «никто ничего не делает». Тест работает с отдельной временной базой, без HTTP.
const path = require('path');
const fs = require('fs');
const os = require('node:os');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-upkeep-'));
process.env.DATA_DIR = path.join(TMP, 'data');
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.DEMO_MODE = '1';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const demo = require('../server/lib/demoData');
const { db } = require('../server/db');
const { addDays } = require('../server/lib/util');
const { clientCard } = require('../server/routes/clients');

after(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
  } catch { /* временная папка останется в %TEMP% */ }
});

const markOn = (habitId, date) =>
  db.prepare('SELECT id, status FROM marks WHERE habit_id = ? AND date = ?').get(habitId, date);

const habitsOf = (email) => {
  const client = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  return {
    client,
    habits: db.prepare(`SELECT * FROM habits WHERE client_id = ? ORDER BY id`).all(client.id)
  };
};

test('1. Витрина остаётся «живой» через N дней после заполнения', () => {
  const coach = demo.ensureDemoCoach();
  const seeded = demo.seedDemoForCoach(coach.id);
  assert.equal(seeded.created, true);

  const today = demo.todayMoscow();
  const future = addDays(today, 4); // имитируем неделю показов без переразвёртывания

  const ivan = habitsOf('client@demo.local');
  const reading = ivan.habits.find(h => h.name === 'Чтение 20 страниц');
  const training = ivan.habits.find(h => h.name === 'Тренировка');
  const water = ivan.habits.find(h => h.name === '2 литра воды');

  const result = demo.upkeepDaily({ today: future });
  assert.ok(result.added >= 3, `должны появиться отметки за новый день, добавлено: ${result.added}`);

  // «пустой сегодня» сохраняется только для сегодняшнего дня: вчерашний закрыт
  assert.ok(markOn(reading.id, addDays(future, -1)), 'Чтение: отметка за вчера');
  assert.equal(markOn(reading.id, future), undefined, 'Чтение: сегодня по-прежнему пусто — есть что показать');

  // остальные привычки отмечены в новый день и выполнены (факт ≥ цели)
  const t = markOn(training.id, future);
  const w = markOn(water.id, future);
  assert.ok(t && t.status === 'done', 'Тренировка отмечена и выполнена');
  assert.ok(w && w.status === 'done', 'Вода отмечена и выполнена');

  // дыр в истории нет: каждый пропущенный день догоняется
  for (const h of [training, water]) {
    for (let d = addDays(today, 1); d <= future; d = addDays(d, 1)) {
      assert.ok(markOn(h.id, d), `${h.name}: не хватает отметки за ${d}`);
    }
  }

  // карточка клиента: прежние высокая активность и серия, а не «все всё бросили»
  const card = clientCard(ivan.client, future);
  assert.equal(card.activity, 'high');
  assert.equal(card.lastActivity, future);
  assert.ok(card.percent >= 80, `процент не должен падать (${card.percent}%)`);
  assert.ok(card.currentStreak >= 17, `серия должна расти (${card.currentStreak})`);

  // «молчаливый» клиент специально остаётся без отметок — это сценарий тревоги
  const maria = habitsOf('maria@demo.local');
  for (const h of maria.habits) {
    assert.equal(markOn(h.id, future), undefined, 'Мария не отмечает — задумано демо');
  }
  assert.equal(clientCard(maria.client, future).activity, 'low');
});

test('2. Повторный запуск за тот же день ничего не добавляет', () => {
  const today = demo.todayMoscow();
  const future = addDays(today, 4);
  const before = db.prepare('SELECT COUNT(*) AS n FROM marks').get().n;

  demo.upkeepDaily({ today: future });
  demo.upkeepDaily({ today: future });

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM marks').get().n, before,
    'отметки за уже закрытый день не дублируются');
});

test('3. Без DEMO_MODE поддержка не работает', () => {
  process.env.DEMO_MODE = '';
  const r = demo.upkeepDaily({ today: addDays(demo.todayMoscow(), 30) });
  assert.equal(r.skipped, 'DEMO_MODE выключен');
  process.env.DEMO_MODE = '1';
});
