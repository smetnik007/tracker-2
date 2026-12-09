'use strict';
// Демо-данные для витринного экземпляра (портфолио, показы, реклама).
//
// Используется в двух местах:
//   • scripts/seed.js           — ручной запуск `npm run seed`;
//   • демо-режим сервера        — DEMO_MODE=1 (автозаполнение пустой базы при старте
//     и кнопка «Заполнить демо-данными» в панели коуча, POST /api/demo/seed).
//
// Набор подобран так, чтобы в интерфейсе сразу были видны все ключевые сценарии ТЗ:
// клиент с высокой активностью и клиент со снижением активности, согласования от
// клиента, просроченная и ожидающая согласования контрольные точки, фотоотметка,
// обратная связь коуча, переписка в чате (в том числе непрочитанная), достижения,
// привычка в статусе «Ожидает решения» и неполная отметка за сегодня.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { db, tx, UPLOADS_DIR, logEvent } = require('../db');
const { hashPassword, addDays, nowIso, randomToken } = require('./util');
const { notify } = require('./notify');
const { calcStreaks, marksToMap } = require('./stats');

const DEMO_PASSWORD = 'Demo12345';
const DEMO_EMAILS = {
  coach: 'coach@demo.local',
  activeClient: 'client@demo.local',
  quietClient: 'maria@demo.local'
};

function demoEnabled() {
  return ['1', 'true', 'on', 'yes'].includes(String(process.env.DEMO_MODE || '').trim().toLowerCase());
}

function todayMoscow() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

/* ============================== PNG без внешних зависимостей ============================== */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Генерирует настоящий PNG (24 бита) — иллюстрация «страница с заметкой». */
function makePng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 2; // truecolor

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // фильтр «нет»
    for (let x = 0; x < width; x++) {
      const o = rowStart + 1 + x * 3;
      // фон — мягкий градиент, «страница» — светлый блок, «строки» — тёмные полосы
      const inPage = x > width * 0.12 && x < width * 0.88 && y > height * 0.15 && y < height * 0.85;
      const line = inPage && (y % 16) < 3 && x > width * 0.2 && x < width * 0.8;
      let r; let g; let b;
      if (line) {
        r = 96; g = 104; b = 128;
      } else if (inPage) {
        r = 248; g = 249; b = 252;
      } else {
        const t = (x + y) / (width + height);
        r = Math.round(60 + 40 * t);
        g = Math.round(70 + 90 * t);
        b = Math.round(150 + 60 * t);
      }
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/** Сохраняет демо-фото так же, как это делает обычная отметка (routes/marks.js). */
function saveDemoPhoto() {
  const dir = path.join(UPLOADS_DIR, 'photos');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${randomToken()}.png`;
  fs.writeFileSync(path.join(dir, name), makePng(480, 320));
  return path.join(dir, name);
}

/* ============================== Пользователи ============================== */

function ensureUser({ email, name, role, coachId = null }, ts) {
  const found = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email);
  if (found) return { id: found.id, created: false, user: found };
  const { hash, salt } = hashPassword(DEMO_PASSWORD);
  const r = db.prepare(`
    INSERT INTO users (email, password_hash, password_salt, name, role, status, coach_id,
      timezone, created_at, last_activity)
    VALUES (?,?,?,?,?,'active',?,?,?,?)`)
    .run(email, hash, salt, name, role, coachId, 'Europe/Moscow', ts, ts);
  const id = Number(r.lastInsertRowid);
  db.prepare(`INSERT INTO chat_reads (user_id, last_read_id) VALUES (?,0)
              ON CONFLICT(user_id) DO NOTHING`).run(id);
  return { id, created: true, user: { id, email, name, role } };
}

/* ============================== Привычки и отметки ============================== */

/**
 * Пересчёт серии и выдача достижений по привычке. Общая функция для первичного
 * заполнения и для ежедневной поддержки витрины, поэтому демо не «протухает».
 */
function syncStreaksAndAchievements(habit, today, ts) {
  const rows = db.prepare('SELECT date, status FROM marks WHERE habit_id = ?').all(habit.id);
  const { current, max } = calcStreaks(habit.start_date, marksToMap(rows), today);
  if (max > habit.max_streak) {
    db.prepare('UPDATE habits SET max_streak = ? WHERE id = ?').run(max, habit.id);
    habit.max_streak = max;
  }
  for (const milestone of [7, 14, 30, 100]) {
    if (max < milestone) continue;
    const r = db.prepare(`INSERT OR IGNORE INTO achievements (user_id, habit_id, type, created_at)
                          VALUES (?,?,?,?)`).run(habit.client_id, habit.id, String(milestone), ts);
    if (Number(r.changes) > 0) {
      notify(habit.client_id, 'achievement', `Достижение: серия ${milestone} дней!`,
        { body: `Привычка «${habit.name}» — ${milestone} дней подряд`, link: '#/achievements' });
    }
  }
  return { current, max };
}

/** Отметка в стиле демо-набора; повторный вызов за тот же день ничего не меняет. */
function insertDemoMark(habit, clientId, date, markStatus, spec, ts) {
  const factValue = markStatus === 'none' ? null : spec.facts[markStatus];
  const r = db.prepare(`INSERT OR IGNORE INTO marks (habit_id, client_id, date, status, plan_value,
      fact_value, comment, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(habit.id, clientId, date, markStatus, habit.goal_value, factValue,
      markStatus === 'partial' ? (spec.partialComment || 'Не совсем получилось') : null, ts, ts);
  return Number(r.changes) > 0;
}

function seedHabit(coachId, clientId, spec, today, ts, extras = {}) {
  const start = addDays(today, -spec.historyDays);
  const end = addDays(start, spec.duration - 1);
  const status = spec.status || 'active';

  const habitId = Number(db.prepare(`
    INSERT INTO habits (coach_id, client_id, name, description, goal_value, unit, priority,
      duration_days, start_date, end_date, status, created_by, order_client, order_coach,
      period_number, max_streak, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,'coach',0,0,1,0,?,?)`)
    .run(coachId, clientId, spec.name, spec.description, spec.goal, spec.unit, spec.priority,
      spec.duration, start, end, status, ts, ts).lastInsertRowid);

  db.prepare(`INSERT INTO habit_periods (habit_id, period_number, start_date, end_date,
      duration_days, created_at) VALUES (?,?,?,?,?,?)`)
    .run(habitId, 1, start, end, spec.duration, ts);

  let photoUsed = !spec.photo;
  spec.pattern.forEach((markStatus, i) => {
    if (spec.todayWithoutMark && i === spec.pattern.length - 1) return; // сегодня пусто — есть что показать
    if (markStatus === 'skip') return;                                  // день без отметки
    const date = addDays(start, i);
    if (date > end) return;
    const factValue = markStatus === 'none' ? null : spec.facts[markStatus];
    const wantPhoto = !photoUsed && i === spec.pattern.lastIndexOf('done');
    const photoPath = wantPhoto ? (extras.photoPath || (extras.photoPath = saveDemoPhoto())) : null;
    if (wantPhoto) photoUsed = true;

    db.prepare(`INSERT INTO marks (habit_id, client_id, date, status, plan_value, fact_value,
        comment, photo_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(habitId, clientId, date, markStatus, spec.goal, factValue,
        markStatus === 'partial' ? (spec.partialComment || 'Не совсем получилось') : null,
        photoPath, ts, ts);

    if (wantPhoto && spec.feedback) {
      const mark = db.prepare('SELECT id FROM marks WHERE habit_id = ? AND date = ?').get(habitId, date);
      db.prepare(`INSERT INTO mark_feedback (mark_id, coach_id, comment, rating, created_at, updated_at)
                  VALUES (?,?,?,?,?,?)`)
        .run(mark.id, coachId, spec.feedback.comment, spec.feedback.rating, ts, ts);
      notify(clientId, 'coach_feedback', 'Коуч оставил обратную связь',
        { body: `${spec.name} — ${spec.feedback.comment}`, link: `#/habit/${habitId}` });
    }
  });

  // серии и достижения
  const habit = db.prepare('SELECT * FROM habits WHERE id = ?').get(habitId);
  const { current, max } = syncStreaksAndAchievements(habit, today, ts);

  return { habitId, current, max };
}

/* ============================== Демо-набор ============================== */

const DEMO_CLIENTS = [
  {
    email: DEMO_EMAILS.activeClient,
    name: 'Иван Клиент',
    // отметки за новые дни подставляет ежедневная поддержка витрины (upkeepDaily)
    dailyMarks: true,
    habits: [
      {
        name: 'Чтение 20 страниц',
        description: 'Художественная литература перед сном',
        goal: 20, unit: 'страниц', priority: 'high', duration: 30, historyDays: 13,
        facts: { done: 22, partial: 12 },
        todayWithoutMark: true,
        photo: true,
        feedback: { comment: 'Отличная серия, продолжай в том же духе!', rating: 'excellent' },
        pattern: ['done', 'done', 'done', 'partial', 'done', 'done', 'done', 'done',
          'done', 'done', 'done', 'done', 'done', 'none']
      },
      {
        name: 'Тренировка',
        description: 'Силовая тренировка или бег',
        goal: 30, unit: 'минут', priority: 'medium', duration: 30, historyDays: 13,
        facts: { done: 35, partial: 15 },
        pattern: ['done', 'done', 'none', 'done', 'done', 'done', 'none', 'done',
          'done', 'done', 'done', 'done', 'done', 'done']
      },
      {
        name: '2 литра воды',
        description: 'Пить воду в течение дня',
        goal: 2, unit: 'литра', priority: 'low', duration: 21, historyDays: 13,
        facts: { done: 2.2, partial: 1.2 },
        pattern: ['partial', 'done', 'done', 'done', 'done', 'partial', 'done', 'done',
          'done', 'done', 'done', 'done', 'partial', 'done']
      }
    ],
    checkpoints: [
      { habitIndex: 0, name: 'Неделя без пропусков', factor: 7, status: 'done', withFact: true }
    ],
    chat: [
      { from: 'coach', text: 'Привет, Иван! Как идёт неделя?' },
      { from: 'client', text: 'Привет! Отмечаюсь каждый день, серия не рвётся.' }
    ]
  },
  {
    email: DEMO_EMAILS.quietClient,
    name: 'Мария Клиент',
    habits: [
      {
        name: 'Медитация 10 минут',
        description: 'Утром, до работы',
        goal: 10, unit: 'минут', priority: 'medium', duration: 30, historyDays: 13,
        facts: { done: 12, partial: 5 },
        // последние 5 дней — ни одной отметки: карточка клиента покажет «Снижение активности»
        pattern: ['done', 'done', 'partial', 'done', 'done', 'none', 'done', 'done', 'partial']
      },
      {
        name: 'Прогулка 30 минут',
        description: 'Вечерний маршрут без телефона',
        goal: 30, unit: 'минут', priority: 'low', duration: 21, historyDays: 26,
        status: 'awaiting_decision',
        facts: { done: 40, partial: 18 },
        pattern: ['done', 'done', 'done', 'partial', 'done', 'done', 'none', 'done',
          'done', 'partial', 'done', 'done']
      }
    ],
    checkpoints: [
      { habitIndex: 0, name: 'Месяц без пропусков', goal: 300, unit: 'минут', dueInDays: 12, status: 'pending', proposedBy: 'client' },
      { habitIndex: 1, name: 'Неделя без пропусков', factor: 7, status: 'overdue', dueDaysAgo: 6, withFact: false }
    ],
    proposals: [
      {
        habitIndex: 0, type: 'edit', proposedBy: 'client', status: 'pending',
        payload: { goalValue: 15 },
        comment: 'Хочу поднимать планку медленнее — 15 минут вместо 10'
      }
    ],
    chat: [
      { from: 'client', text: 'Здравствуйте! Сорвалась на несколько дней, не могу начать заново.' }
    ]
  }
];

/**
 * Заполняет демо-данными для конкретного коуча. Идемпотентен: если у коуча уже
 * есть клиенты — ничего не меняет (чтобы кнопка в интерфейсе не плодила дубли).
 */
function seedDemoForCoach(coachId) {
  const coach = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'coach'`).get(coachId);
  if (!coach) throw new Error('Коуч не найден');

  const hasClients = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE coach_id = ? AND role = 'client'`)
    .get(coachId).n > 0;
  if (hasClients) {
    return { created: false, reason: 'У коуча уже есть клиенты — демо-данные не добавлялись' };
  }

  const ts = nowIso();
  const today = todayMoscow();
  const extras = {};
  const accounts = [];

  return tx(() => {
    for (const spec of DEMO_CLIENTS) {
      const client = ensureUser({ email: spec.email, name: spec.name, role: 'client', coachId }, ts);
      const habitIds = [];

      for (const habitSpec of spec.habits) {
        const res = seedHabit(coachId, client.id, habitSpec, today, ts, extras);
        habitIds.push(res.habitId);
      }

      for (const cp of spec.checkpoints || []) {
        const habitId = habitIds[cp.habitIndex];
        const habit = db.prepare('SELECT * FROM habits WHERE id = ?').get(habitId);
        const goalValue = cp.goal !== undefined ? cp.goal : habit.goal_value * (cp.factor || 1);
        const dueDate = cp.dueDaysAgo
          ? addDays(today, -cp.dueDaysAgo)
          : addDays(today, cp.dueInDays !== undefined ? cp.dueInDays : 7);
        const factValue = cp.withFact ? goalValue : null;
        db.prepare(`
          INSERT INTO checkpoints (habit_id, name, goal_value, unit, due_date, fact_value,
            status, proposed_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(habitId, cp.name, goalValue, cp.unit || habit.unit, dueDate, factValue,
            cp.status, cp.proposedBy || 'coach', ts, ts);

        if (cp.status === 'pending' && cp.proposedBy === 'client') {
          notify(coachId, 'checkpoint_proposed', 'Предложена промежуточная цель',
            { body: `${spec.name}: «${cp.name}» до ${dueDate}`, link: `#/habit/${habitId}` });
        } else if (cp.status === 'done') {
          notify(client.id, 'checkpoint_done', 'Контрольная точка выполнена',
            { body: `${cp.name}: ${factValue} ${cp.unit || habit.unit}`, link: `#/habit/${habitId}` });
        } else if (cp.status === 'overdue') {
          notify(client.id, 'checkpoint_overdue', 'Просрочена промежуточная цель',
            { body: `${cp.name} — срок ${dueDate}`, link: `#/habit/${habitId}`, dedupe: null });
        }
      }

      for (const p of spec.proposals || []) {
        const habitId = habitIds[p.habitIndex];
        db.prepare(`INSERT INTO proposals (habit_id, type, payload, comment, status, proposed_by,
            created_at) VALUES (?,?,?,?,?,?,?)`)
          .run(habitId, p.type, JSON.stringify(p.payload), p.comment || null, p.status,
            p.proposedBy, ts);
        notify(coachId, 'proposal_created', 'Клиент предложил изменение привычки',
          { body: `${spec.name}: ${p.comment || 'изменение параметров'}`, link: `#/habit/${habitId}` });
      }

      // переписка: сообщения добавляются в общем порядке, чтобы «непрочитанное»
      // у коуча осталось только на последней клиентской истории
      for (const msg of spec.chat || []) {
        db.prepare(`INSERT INTO chat_messages (coach_id, client_id, sender_id, text, created_at)
                    VALUES (?,?,?,?,?)`).run(coachId, client.id, msg.from === 'coach' ? coachId : client.id, msg.text, ts);
        notify(msg.from === 'coach' ? client.id : coachId, 'chat_message', 'Новое сообщение',
          { body: `${msg.from === 'coach' ? coach.name : spec.name}: ${msg.text}`, link: '#/chat' });
      }

      accounts.push({ role: 'client', name: spec.name, email: spec.email });
    }

    // коуч «прочитал» переписку первого клиента: непрочитанным остаётся последнее сообщение
    const lastReadTarget = db.prepare(`
      SELECT COALESCE(MAX(id), 0) AS id FROM chat_messages
      WHERE coach_id = ? AND client_id <> (
        SELECT id FROM users WHERE coach_id = ? AND role = 'client' ORDER BY id DESC LIMIT 1
      )`).get(coachId, coachId).id;
    db.prepare(`INSERT INTO chat_reads (user_id, last_read_id) VALUES (?,?)
                ON CONFLICT(user_id) DO UPDATE SET last_read_id = excluded.last_read_id`)
      .run(coachId, lastReadTarget);

    logEvent('demo_seeded', { userId: coachId, detail: `клиентов: ${DEMO_CLIENTS.length}` });

    return {
      created: true,
      clients: accounts,
      photo: Boolean(extras.photoPath),
      password: DEMO_PASSWORD
    };
  });
}

/** Активные демо-доступы, которые действительно есть в базе. */
function demoAccounts() {
  const rows = db.prepare(`
    SELECT email, name, role FROM users
    WHERE status = 'active' AND email IN (?, ?, ?)
    ORDER BY CASE role WHEN 'coach' THEN 0 ELSE 1 END, id`)
    .all(DEMO_EMAILS.coach, DEMO_EMAILS.activeClient, DEMO_EMAILS.quietClient);
  return rows.map(r => ({ role: r.role, name: r.name, email: r.email, password: DEMO_PASSWORD }));
}

/** Демо-коуч: берётся первый существующий, иначе создаётся витринный. */
function ensureDemoCoach() {
  const existing = db.prepare(`SELECT * FROM users WHERE role = 'coach' ORDER BY id LIMIT 1`).get();
  if (existing) return { id: existing.id, email: existing.email, name: existing.name, created: false };
  const coach = ensureUser({ email: DEMO_EMAILS.coach, name: 'Владислав', role: 'coach' }, nowIso());
  return { id: coach.id, email: DEMO_EMAILS.coach, name: 'Владислав', created: true };
}

/**
 * Автозаполнение при старте демо-режима: если в базе нет ни одного коуча —
 * создаёт демо-коуча и весь витринный набор данных.
 */
function autobootIfEmpty() {
  const anyCoach = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'coach'`).get().n;
  if (anyCoach > 0) return { seeded: false, reason: 'в системе уже есть коуч' };

  const coach = ensureDemoCoach();
  const result = seedDemoForCoach(coach.id);
  logEvent('demo_autoboot', { userId: coach.id, detail: 'демо-режим: база заполнена при старте' });
  return { seeded: result.created, coach: DEMO_EMAILS.coach, accounts: demoAccounts() };
}

/**
 * Ежедневная поддержка витрины: «активный» демо-клиент продолжает отмечать дни,
 * поэтому через неделю-месяц после деплоя панель не превращается в «все всё
 * бросили». Отметки за пропущенные дни догоняются (актуально для платформ,
 * где контейнер засыпает без трафика). Идемпотентно: за один день задача
 * выполняется один раз, повторные вызовы ничего не добавляют, а «пустой сегодня»
 * у привычки-витрины остаётся пустым — что показать на демонстрации.
 */
let lastUpkeepDay = null;

function upkeepDaily(opts = {}) {
  if (!demoEnabled()) return { skipped: 'DEMO_MODE выключен' };
  const today = opts.today || todayMoscow();
  if (!opts.today && lastUpkeepDay === today) return { skipped: 'уже выполнено сегодня', today };
  lastUpkeepDay = today;

  const ts = nowIso();
  let added = 0;

  for (const spec of DEMO_CLIENTS) {
    if (!spec.dailyMarks) continue;
    const client = db.prepare(
      `SELECT * FROM users WHERE email = ? AND role = 'client' AND status = 'active'`).get(spec.email);
    if (!client) continue;

    for (const habitSpec of spec.habits) {
      const habit = db.prepare(
        `SELECT * FROM habits WHERE client_id = ? AND name = ? AND status = 'active'`)
        .get(client.id, habitSpec.name);
      if (!habit) continue; // период закончился — на витрине это сценарий «Ожидает решения»

      // Догоняем пропущенные дни: важно, когда контейнер «спал» несколько дней
      // (Railway останавливает сервис без трафика) — иначе в истории образуются дыры.
      const last = db.prepare('SELECT MAX(date) AS d FROM marks WHERE habit_id = ?').get(habit.id).d;
      const from = last ? addDays(last, 1) : habit.start_date;
      // «Пустой сегодня» сохраняется только у привычки-витрины: вчерашние дни закрываем,
      // сегодняшний оставляем свободным — есть что отметить прямо во время показа.
      const target = habitSpec.todayWithoutMark ? addDays(today, -1) : today;

      for (let d = from; d <= target && d <= habit.end_date; d = addDays(d, 1)) {
        if (d < habit.start_date) continue;
        if (insertDemoMark(habit, client.id, d, 'done', habitSpec, ts)) added++;
      }

      syncStreaksAndAchievements(habit, today, ts);
    }
  }

  if (added) logEvent('demo_upkeep', { detail: `отметок добавлено: ${added}` });
  return { today, added };
}

module.exports = {
  demoEnabled,
  seedDemoForCoach,
  ensureDemoCoach,
  demoAccounts,
  autobootIfEmpty,
  upkeepDaily,
  todayMoscow,
  DEMO_PASSWORD,
  DEMO_EMAILS
};
