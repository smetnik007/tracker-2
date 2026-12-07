'use strict';
// Наполнение демо-данными для показа и ручной проверки приложения.
// Запуск: npm run seed
const { db, logEvent } = require('../server/db');
const { hashPassword, addDays, nowIso, randomToken, hashToken } = require('../server/lib/util');

const COACH_EMAIL = 'coach@demo.local';
const CLIENT_EMAIL = 'client@demo.local';
const PASSWORD = 'Demo12345';

function today() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function main() {
  const exists = db.prepare(`SELECT id FROM users WHERE email = ?`).get(COACH_EMAIL);
  if (exists) {
    console.log('Демо-данные уже есть. Войдите:');
    console.log(`  коуч:   ${COACH_EMAIL} / ${PASSWORD}`);
    console.log(`  клиент: ${CLIENT_EMAIL} / ${PASSWORD}`);
    return;
  }

  const { salt, hash } = hashPassword(PASSWORD);
  const ts = nowIso();

  const coachId = Number(db.prepare(`
    INSERT INTO users (email, password_hash, password_salt, name, role, status, timezone, created_at)
    VALUES (?,?,?,?,'coach','active','Europe/Moscow',?)`)
    .run(COACH_EMAIL, hash, salt, 'Владислав', ts).lastInsertRowid);

  const clientId = Number(db.prepare(`
    INSERT INTO users (email, password_hash, password_salt, name, role, status, coach_id,
      timezone, created_at)
    VALUES (?,?,?,?,'client','active',?, 'Europe/Moscow',?)`)
    .run(CLIENT_EMAIL, hash, salt, 'Иван Клиент', coachId, ts).lastInsertRowid);

  const d0 = today();
  const start = addDays(d0, -13);

  const habits = [
    {
      name: 'Чтение 20 страниц', description: 'Художественная литература перед сном',
      goal: 20, unit: 'страниц', priority: 'high', duration: 30,
      // done 12 дней, partial 1, пропуск 1
      pattern: ['done', 'done', 'done', 'partial', 'done', 'done', 'done', 'done',
        'done', 'done', 'done', 'done', 'done', 'none'],
    },
    {
      name: 'Тренировка', description: 'Силовая тренировка или бег',
      goal: 30, unit: 'минут', priority: 'medium', duration: 30,
      pattern: ['done', 'done', 'none', 'done', 'done', 'done', 'none', 'done',
        'done', 'done', 'done', 'done', 'done', 'done'],
    },
    {
      name: '2 литра воды', description: 'Пить воду в течение дня',
      goal: 2, unit: 'литра', priority: 'low', duration: 21,
      pattern: ['partial', 'done', 'done', 'done', 'done', 'partial', 'done', 'done',
        'done', 'done', 'done', 'done', 'partial', 'done'],
    },
  ];

  // Факты согласованы со статусом (п.7): «выполнено» — не меньше цели,
  // «частично выполнено» — больше нуля и меньше цели.
  const facts = {
    'Чтение 20 страниц': { done: 22, partial: 12 },
    'Тренировка': { done: 35, partial: 15 },
    '2 литра воды': { done: 2.2, partial: 1.2 },
  };

  for (const h of habits) {
    const endDate = addDays(start, h.duration - 1);
    const habitId = Number(db.prepare(`
      INSERT INTO habits (coach_id, client_id, name, description, goal_value, unit, priority,
        duration_days, start_date, end_date, status, created_by, order_client, order_coach,
        period_number, max_streak, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,? ,?,?,'active','coach',0,0,1,0,?,?)`)
      .run(coachId, clientId, h.name, h.description, h.goal, h.unit, h.priority,
        h.duration, start, endDate, ts, ts).lastInsertRowid);

    db.prepare(`INSERT INTO habit_periods (habit_id, period_number, start_date, end_date,
        duration_days, created_at) VALUES (?,?,?,?,?,?)`)
      .run(habitId, 1, start, endDate, h.duration, ts);

    h.pattern.forEach((status, i) => {
      if (status === 'none' && i === 13 && h.name === 'Чтение 20 страниц') return; // сегодня без отметки
      const date = addDays(start, i);
      db.prepare(`INSERT INTO marks (habit_id, client_id, date, status, plan_value, fact_value,
          comment, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(habitId, clientId, date, status,
          h.goal, status === 'none' ? null : facts[h.name][status],
          status === 'partial' ? 'Не совсем получилось' : null, ts, ts);
    });

    // серия и достижения
    const { calcStreaks } = require('../server/lib/stats');
    const map = new Map(h.pattern.map((s, i) => [addDays(start, i), s]));
    const { current, max } = calcStreaks(start, map, d0);
    db.prepare('UPDATE habits SET max_streak = ? WHERE id = ?').run(max, habitId);
    for (const milestone of [7, 14, 30, 100]) {
      if (max >= milestone) {
        db.prepare(`INSERT OR IGNORE INTO achievements (user_id, habit_id, type, created_at)
            VALUES (?,?,?,?)`).run(clientId, habitId, String(milestone), ts);
      }
    }

    // контрольная точка на 7-й день: факт = план → цель достигнута, статус «выполнена»
    db.prepare(`INSERT INTO checkpoints (habit_id, name, goal_value, unit, due_date, fact_value,
        status, proposed_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,'done','coach',?,?)`)
      .run(habitId, 'Неделя без пропусков', h.goal * 7, h.unit,
        addDays(start, 6), h.goal * 7, ts, ts);
  }

  // обратная связь коуча к вчерашней отметке
  const yest = addDays(d0, -1);
  const mark = db.prepare('SELECT id FROM marks WHERE client_id = ? AND date = ? LIMIT 1')
    .get(clientId, yest);
  if (mark) {
    db.prepare(`INSERT INTO mark_feedback (mark_id, coach_id, comment, rating, created_at, updated_at)
        VALUES (?,?,?,?,?,?)`)
      .run(mark.id, coachId, 'Отличная серия, продолжай в том же духе!', 'excellent', ts, ts);
  }

  // чат
  const msgId = Number(db.prepare(`INSERT INTO chat_messages (coach_id, client_id, sender_id, text,
      created_at) VALUES (?,?,?,?,?)`)
    .run(coachId, clientId, coachId, 'Привет, Иван! Как идёт неделя?', ts).lastInsertRowid);
  db.prepare(`INSERT INTO chat_messages (coach_id, client_id, sender_id, text, created_at)
      VALUES (?,?,?,?,?)`)
    .run(coachId, clientId, clientId, 'Привет! Отмечаюсь каждый день, серия не рвётся.', ts);

  // уведомления
  const notify = (type, title, body, link) => db.prepare(`
    INSERT INTO notifications (user_id, type, title, body, link, created_at)
    VALUES (?,?,?,?,?,?)`).run(clientId, type, title, body, link, ts);
  notify('coach_feedback', 'Коуч оставил обратную связь',
    'Чтение 20 страниц — Отлично', '#/habits');
  notify('chat_message', 'Новое сообщение', 'Владислав: Привет, Иван! Как идёт неделя?', '#/chat');
  notify('checkpoint_done', 'Контрольная точка выполнена', 'Неделя без пропусков', '#/habits');

  db.prepare(`INSERT INTO chat_reads (user_id, last_read_id) VALUES (?,0)
      ON CONFLICT(user_id) DO NOTHING`).run(coachId);

  logEvent('seed', { detail: 'демо-данные созданы' });

  console.log('Демо-данные созданы.');
  console.log(`  коуч:   ${COACH_EMAIL} / ${PASSWORD}`);
  console.log(`  клиент: ${CLIENT_EMAIL} / ${PASSWORD}`);
}

main();
