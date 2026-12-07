'use strict';
// Юнит-тесты планировщика фоновых задач: напоминание в 23:00, завершение
// периода, просрочка контрольных точек, очистка удалённых аккаунтов,
// резервное копирование (ТЗ, п.11.2, 12.3, 16.4, 17.3, 19).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-sched-'));
process.env.DB_PATH = path.join(TMP, 'sched.db');

const { db, BACKUP_DIR } = require('../server/db');
const { addDays, nowIso } = require('../server/lib/util');
const scheduler = require('../server/lib/scheduler');

const TODAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

function insertUser(email, name, role, extra = {}) {
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, coach_id, timezone, created_at, deleted_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(email, name, role, extra.status || 'active', extra.coachId || null,
      'Europe/Moscow', nowIso(), extra.deletedAt || null).lastInsertRowid);
}

const coachId = insertUser('sched-coach@test.ru', 'Коуч Тест', 'coach');
const clientId = insertUser('sched-client@test.ru', 'Клиент Тест', 'client',
  { coachId });

function insertHabit(opts) {
  return Number(db.prepare(`
    INSERT INTO habits (coach_id, client_id, name, goal_value, unit, priority,
      duration_days, start_date, end_date, status, created_by,
      order_client, order_coach, created_at, updated_at)
    VALUES (?,?,?,?,?, 'medium', ?,?,?,?, 'client', 0, 0, ?, ?)`)
    .run(coachId, opts.clientId || clientId, opts.name, opts.goal || 10,
      opts.unit || 'раз', opts.duration || 30,
      opts.start, opts.end, opts.status || 'active', nowIso(), nowIso())
    .lastInsertRowid);
}

function notifCount(userId, type) {
  return db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?')
    .get(userId, type).n;
}

test('Планировщик: напоминание в 23:00 при отсутствии отметки (п.16.4)', () => {
  const habitId = insertHabit({
    name: 'Плавание', start: addDays(TODAY, -5), end: addDays(TODAY, 10),
  });

  // до 23:00 напоминания нет
  scheduler.checkReminders({ hour: 22, today: TODAY });
  assert.equal(notifCount(clientId, 'reminder'), 0);

  // в 23:00 — напоминание появляется
  scheduler.checkReminders({ hour: 23, today: TODAY });
  assert.equal(notifCount(clientId, 'reminder'), 1);
  const n = db.prepare(`SELECT * FROM notifications WHERE user_id = ? AND type = 'reminder'`)
    .get(clientId);
  assert.ok(n.body.includes('Плавание'));

  // повторный запуск не создаёт дублей (dedupe)
  scheduler.checkReminders({ hour: 23, today: TODAY });
  assert.equal(notifCount(clientId, 'reminder'), 1);

  // отметка есть — напоминание не требуется
  db.prepare(`INSERT INTO marks (habit_id, client_id, date, status, created_at, updated_at)
              VALUES (?,?,?, 'done', ?, ?)`).run(habitId, clientId, TODAY, nowIso(), nowIso());
  db.prepare('DELETE FROM notifications WHERE user_id = ? AND type = ?')
    .run(clientId, 'reminder');
  scheduler.checkReminders({ hour: 23, today: TODAY });
  assert.equal(notifCount(clientId, 'reminder'), 0);

  db.prepare('DELETE FROM marks WHERE habit_id = ?').run(habitId);
  db.prepare('DELETE FROM habits WHERE id = ?').run(habitId);
});

test('Планировщик: окончание периода → «ожидает решения» + уведомления (п.11.2)', () => {
  const endedId = insertHabit({
    name: 'Закаляться', start: addDays(TODAY, -35), end: addDays(TODAY, -1),
  });
  const futureId = insertHabit({
    name: 'Долгая привычка', start: addDays(TODAY, -2), end: addDays(TODAY, 30),
  });

  scheduler.checkPeriods({ today: TODAY });

  const ended = db.prepare('SELECT status FROM habits WHERE id = ?').get(endedId);
  assert.equal(ended.status, 'awaiting_decision');
  assert.equal(notifCount(coachId, 'habit_ended'), 1);
  assert.equal(notifCount(clientId, 'habit_ended'), 1);

  // незавершённая привычка не тронута
  const future = db.prepare('SELECT status FROM habits WHERE id = ?').get(futureId);
  assert.equal(future.status, 'active');

  // повторный запуск не создаёт дублей
  scheduler.checkPeriods({ today: TODAY });
  assert.equal(notifCount(coachId, 'habit_ended'), 1);

  db.prepare('DELETE FROM habits WHERE id IN (?, ?)').run(endedId, futureId);
  db.prepare('DELETE FROM notifications WHERE type = ?').run('habit_ended');
});

test('Планировщик: просрочка контрольной точки (п.12.3)', () => {
  const habitId = insertHabit({
    name: 'Бег', start: addDays(TODAY, -10), end: addDays(TODAY, 20),
  });
  const cpId = Number(db.prepare(`
    INSERT INTO checkpoints (habit_id, name, goal_value, unit, due_date,
      status, proposed_by, created_at, updated_at)
    VALUES (?,?,?,?,?, 'active', 'coach', ?, ?)`)
    .run(habitId, '10 км без остановок', 10, 'км', addDays(TODAY, -1),
      nowIso(), nowIso()).lastInsertRowid);

  scheduler.checkCheckpoints({ today: TODAY });

  const cp = db.prepare('SELECT status FROM checkpoints WHERE id = ?').get(cpId);
  assert.equal(cp.status, 'overdue');
  assert.equal(notifCount(clientId, 'checkpoint_overdue'), 1);

  // повторный запуск без дублей
  scheduler.checkCheckpoints({ today: TODAY });
  assert.equal(notifCount(clientId, 'checkpoint_overdue'), 1);

  db.prepare('DELETE FROM checkpoints WHERE id = ?').run(cpId);
  db.prepare('DELETE FROM habits WHERE id = ?').run(habitId);
  db.prepare('DELETE FROM notifications WHERE type = ?').run('checkpoint_overdue');
});

test('Планировщик: очистка данных удалённых аккаунтов через 30 дней (п.17.3)', () => {
  const oldId = insertUser('purge-old@test.ru', 'Давно удалён', 'client', {
    status: 'deleted', deletedAt: addDays(TODAY, -31) + ' 00:00:00',
  });
  const freshId = insertUser('purge-fresh@test.ru', 'Недавно удалён', 'client', {
    status: 'deleted', deletedAt: addDays(TODAY, -5) + ' 00:00:00',
  });

  scheduler.purgeDeleted();

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(oldId).n, 0,
    'аккаунт старше 30 дней должен быть удалён');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(freshId).n, 1,
    'свежие удаления хранятся до срока');

  db.prepare('DELETE FROM users WHERE id = ?').run(freshId);
});

test('Планировщик: ежедневное резервное копирование (п.19)', () => {
  scheduler.backupIfNeeded();
  const expected = `tracker-${new Date().toISOString().slice(0, 10)}.db`;
  assert.ok(fs.existsSync(path.join(BACKUP_DIR, expected)),
    `файл ${expected} должен быть создан`);
  const size = fs.statSync(path.join(BACKUP_DIR, expected)).size;
  assert.ok(size > 0, 'копия не должна быть пустой');
});
