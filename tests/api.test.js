'use strict';
// Интеграционный тест: поднимает сервер на тестовом порту с временной БД
// и проверяет ключевые сценарии ТЗ (раздел 24 — критерии приёмки).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const PORT = 3987;
const BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-test-'));
const DB_PATH = path.join(TMP, 'test.db');

let server;
let coachCookie = null;
let clientCookie = null;
let clientId = null;
let habitId = null;
let markId = null;

function todayInMoscow() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

async function api(pathname, opts = {}) {
  const { method = 'GET', body, cookie, form, headers = {}, raw = false } = opts;
  const h = { ...headers };
  if (method !== 'GET') h['X-Requested-With'] = 'fetch';
  if (cookie) h.Cookie = cookie;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + pathname, { method, headers: h, body: payload });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (raw) return { status: res.status, res, setCookie };
  const data = await res.json().catch(() => null);
  return { status: res.status, data, setCookie };
}

function cookieOf(setCookie) {
  const sid = setCookie.find(c => c.startsWith('sid='));
  return sid ? sid.split(';')[0] : null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH, PUBLIC_URL: BASE, MAIL_TRANSPORT: 'file' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', d => process.stdout.write(`[server] ${d}`));
  server.stderr.on('data', d => process.stderr.write(`[server:err] ${d}`));

  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      ready = r.ok;
    } catch { await sleep(150); }
  }
  if (!ready) throw new Error('Сервер не поднялся');
});

after(() => { if (server) server.kill(); });

test('1. Первичная настройка: только один коуч, CSRF-защита', async () => {
  let r = await api('/api/auth/setup');
  assert.equal(r.status, 200);
  assert.equal(r.data.needed, true);

  // CSRF: изменяющий запрос без заголовка X-Requested-With отклоняется
  const res = await fetch(`${BASE}/api/auth/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'X', email: 'x@x.ru', password: '12345678' }),
  });
  assert.equal(res.status, 403);

  r = await api('/api/auth/setup', {
    method: 'POST',
    body: { name: 'Владислав', email: 'coach@test.ru', password: 'Coach12345' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'coach');
  coachCookie = cookieOf(r.setCookie);
  assert.ok(coachCookie);

  // повторная регистрация коуча закрыта
  r = await api('/api/auth/setup', {
    method: 'POST', body: { name: 'X', email: 'x@x.ru', password: '12345678' },
  });
  assert.equal(r.status, 409);

  // неверный пароль
  r = await api('/api/auth/login', { method: 'POST', body: { email: 'coach@test.ru', password: 'bad' } });
  assert.equal(r.status, 401);
});

test('2. Приглашение клиента и активация аккаунта', async () => {
  let r = await api('/api/auth/invite', {
    method: 'POST', cookie: coachCookie, body: { name: 'Иван Клиент', email: 'client@test.ru' },
  });
  assert.equal(r.status, 201);
  const link = r.data.invite.link;
  assert.ok(link.includes('/#/invite/'));
  const token = link.split('/#/invite/')[1];

  // письмо сохранено в outbox (п.16.1 — email только для приглашений)
  const outbox = path.join(ROOT, 'data', 'outbox');
  const files = fs.readdirSync(outbox).filter(f => f.endsWith('.eml'));
  assert.ok(files.length > 0, 'письмо должно быть сохранено');

  r = await api(`/api/auth/invite/${token}`);
  assert.equal(r.data.valid, true);
  assert.equal(r.data.email, 'client@test.ru');

  r = await api('/api/auth/activate', {
    method: 'POST', body: { token, password: 'Client12345' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'client');
  clientCookie = cookieOf(r.setCookie);
  clientId = r.data.user.id;

  // повторное использование ссылки запрещено (одноразовость)
  r = await api('/api/auth/invite/' + token);
  assert.equal(r.data.valid, false);

  // коуч получил уведомление об активации
  r = await api('/api/notifications', { cookie: coachCookie });
  assert.ok(r.data.unread >= 1);
  assert.ok(r.data.items.some(n => n.type === 'client_activated'));
});

test('3. Разграничение доступа и изоляция данных', async () => {
  // клиент не имеет доступа к списку клиентов и чужим данным
  let r = await api('/api/clients', { cookie: clientCookie });
  assert.equal(r.status, 403);
  r = await api('/api/clients/1', { cookie: clientCookie });
  assert.equal(r.status, 403);
  r = await api('/api/dashboard/coach', { cookie: clientCookie });
  assert.equal(r.status, 403);

  // без авторизации — 401
  r = await api('/api/dashboard/client');
  assert.equal(r.status, 401);
  r = await api('/api/habits');
  assert.equal(r.status, 401);
});

test('4. Создание привычки клиентом и согласование коучем', async () => {
  let r = await api('/api/habits', {
    method: 'POST', cookie: clientCookie,
    body: {
      name: 'Чтение 20 страниц', description: 'Каждый вечер перед сном',
      goalValue: 20, unit: 'страниц', durationDays: 30, startDate: todayInMoscow(),
    },
  });
  assert.equal(r.status, 201);
  habitId = r.data.habit.id;
  assert.equal(r.data.habit.status, 'pending'); // до одобрения не активна
  assert.equal(r.data.habit.priority, 'medium'); // приоритет назначает коуч

  // у коуча появилось предложение
  r = await api('/api/proposals', { cookie: coachCookie });
  // proposal создаётся не для новой привычки — проверяем уведомление и список
  r = await api('/api/dashboard/coach', { cookie: coachCookie });
  assert.equal(r.data.newHabits.length, 1);
  assert.equal(r.data.newHabits[0].name, 'Чтение 20 страниц');

  r = await api(`/api/habits/${habitId}/approve`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 200);
  assert.equal(r.data.habit.status, 'active');
  assert.equal(r.data.habit.daysLeft, 29);

  // у клиента появилась активная привычка на главной
  r = await api('/api/dashboard/client', { cookie: clientCookie });
  assert.equal(r.data.habits.length, 1);
  assert.equal(r.data.habits[0].canMark, true);
  assert.ok(r.data.greeting && r.data.motivation && r.data.date);
});

test('5. Ежедневные отметки: статусы, факт, запрет задним числом', async () => {
  const today = todayInMoscow();

  // отметка задним числом запрещена (п.7.3)
  let r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: '2020-01-01', status: 'done' },
  });
  assert.equal(r.status, 400);
  assert.ok(r.data.error.includes('задним числом'));

  // сегодняшняя отметка с фактическим значением
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'done', factValue: 22, comment: 'Успел больше' },
  });
  assert.equal(r.status, 201);
  markId = r.data.mark.id;
  assert.equal(r.data.mark.status, 'done');
  assert.equal(r.data.mark.factValue, 22);
  assert.equal(r.data.mark.planValue, 20);
  assert.equal(r.data.currentStreak, 1);

  // повторная отправка за сегодня — обновление (upsert), не дубль
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'partial', factValue: 12 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.status, 'partial');
  assert.equal(r.data.currentStreak, 1); // частичное выполнение сохраняет серию

  // коуч видит отметку и фактический результат
  r = await api(`/api/marks?habitId=${habitId}`, { cookie: coachCookie });
  assert.equal(r.data.marks.length, 1);
  assert.equal(r.data.marks[0].factValue, 12);

  // цель 20: факт 12 — частично выполнено, даже если клиент выбрал «выполнено»
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'done', factValue: 12 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.status, 'partial');

  // факт 25 ≥ цели — выполнено, даже если выбрано «частично»
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'partial', factValue: 25 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.status, 'done');

  // факт ровно 0 — не выполнено
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'done', factValue: 0 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.status, 'none');

  // и наоборот: явное «не выполнено» с фактом 12 становится «частично выполнено»
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'none', factValue: 12 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.status, 'partial');
  assert.equal(r.data.mark.factValue, 12);
});

test('6. Фото к ежедневной отметке: загрузка и защита доступа (п.9, 24.3)', async () => {
  const today = todayInMoscow();
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // сигнатура PNG
    Buffer.alloc(64, 1),
  ]);

  const form = new FormData();
  form.append('habitId', String(habitId));
  form.append('date', today);
  form.append('status', 'done');
  form.append('factValue', '25');
  form.append('photo', new Blob([png], { type: 'image/png' }), 'page.png');

  let r = await api('/api/marks', { method: 'POST', cookie: clientCookie, form });
  assert.equal(r.status, 200); // upsert существующей сегодняшней отметки
  assert.ok(r.data.mark.photoUrl, 'у отметки должна быть ссылка на фото');
  assert.ok(r.data.mark.photoUrl.startsWith('/api/files/photos/'));

  // коуч видит фото
  r = await api(r.data.mark.photoUrl, { cookie: coachCookie, raw: true });
  assert.equal(r.status, 200);
  assert.ok((r.res.headers.get('content-type') || '').includes('image/png'));

  // без авторизации доступ к фото закрыт
  const fileName = r.res.url.split('/').pop();
  const res2 = await fetch(`${BASE}/api/files/photos/${fileName}`);
  assert.equal(res2.status, 401);

  // неверный формат файла отклоняется (не jpg/png/webp)
  const badForm = new FormData();
  badForm.append('habitId', String(habitId));
  badForm.append('date', today);
  badForm.append('status', 'done');
  badForm.append('photo', new Blob([Buffer.from('MZ fake image')], { type: 'image/png' }), 'fake.png');
  r = await api('/api/marks', { method: 'POST', cookie: clientCookie, form: badForm });
  assert.equal(r.status, 400);
});

test('7. Согласование изменений и приоритетов (обе стороны)', async () => {
  // клиент предлагает изменение — коуч принимает
  let r = await api(`/api/habits/${habitId}/proposal`, {
    method: 'POST', cookie: clientCookie,
    body: { type: 'edit', payload: { name: 'Чтение 25 страниц' }, comment: 'Хочу сложнее' },
  });
  assert.equal(r.status, 201);
  const editId = r.data.proposal.id;
  assert.equal(r.data.proposal.status, 'pending');

  // до принятия действует прежняя версия
  r = await api(`/api/habits/${habitId}`, { cookie: clientCookie });
  assert.equal(r.data.habit.name, 'Чтение 20 страниц');

  r = await api(`/api/proposals/${editId}/approve`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 200);
  r = await api(`/api/habits/${habitId}`, { cookie: clientCookie });
  assert.equal(r.data.habit.name, 'Чтение 25 страниц');
  assert.ok(r.data.versions.length >= 1, 'история изменений сохраняется');

  // клиент предлагает приоритет — коуч решает
  r = await api(`/api/habits/${habitId}/proposal`, {
    method: 'POST', cookie: clientCookie, body: { type: 'priority', payload: { priority: 'high' } },
  });
  assert.equal(r.status, 201);
  const prioId = r.data.proposal.id;
  r = await api(`/api/proposals/${prioId}/approve`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 200);
  r = await api(`/api/habits/${habitId}`, { cookie: clientCookie });
  assert.equal(r.data.habit.priority, 'high');

  // порядок привычек меняется без согласования (п.6.5)
  r = await api(`/api/habits/${habitId}/order`, {
    method: 'POST', cookie: clientCookie, body: { order: 5 },
  });
  assert.equal(r.status, 200);

  // коуч не может принимать собственные предложения
  r = await api(`/api/habits/${habitId}/proposal`, {
    method: 'POST', cookie: coachCookie, body: { type: 'edit', payload: { description: 'x' } },
  });
  assert.equal(r.status, 201);
  r = await api(`/api/proposals/${r.data.proposal.id}/approve`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 403); // решение принимает вторая сторона
  r = await api('/api/proposals', { cookie: clientCookie });
  assert.equal(r.data.proposals.length, 1); // клиент видит входящее предложение
  r = await api(`/api/proposals/${r.data.proposals[0].id}/reject`, {
    method: 'POST', cookie: clientCookie, body: { comment: 'Не нужно' },
  });
  assert.equal(r.status, 200);
});

test('8. Промежуточные цели (контрольные точки)', async () => {
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  let r = await api('/api/checkpoints', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, name: 'Пройти первую неделю', goalValue: 140, unit: 'страниц', dueDate: due },
  });
  assert.equal(r.status, 201);
  const cpId = r.data.checkpoint.id;
  assert.equal(r.data.checkpoint.status, 'pending');

  r = await api(`/api/checkpoints/${cpId}/approve`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.data.checkpoint.status, 'active');

  // факт ниже плана (100 из 140) — цель ещё не достигнута, статус остаётся активным
  r = await api(`/api/checkpoints/${cpId}/fact`, {
    method: 'POST', cookie: clientCookie, body: { factValue: 100 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.checkpoint.status, 'active');
  assert.equal(r.data.checkpoint.factValue, 100);

  // факт ≥ плана — цель выполнена
  r = await api(`/api/checkpoints/${cpId}/fact`, {
    method: 'POST', cookie: clientCookie, body: { factValue: 150 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.checkpoint.status, 'done');
  assert.equal(r.data.checkpoint.factValue, 150);
});

test('9. Обратная связь коуча: комментарий и оценка', async () => {
  let r = await api(`/api/marks/${markId}/feedback`, {
    method: 'POST', cookie: coachCookie,
    body: { comment: 'Молодец, так держать!', rating: 'excellent' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.mark.feedback.rating, 'excellent');
  assert.equal(r.data.mark.feedback.comment, 'Молодец, так держать!');

  // клиент получил уведомление (п.10.2)
  r = await api('/api/notifications', { cookie: clientCookie });
  assert.ok(r.data.items.some(n => n.type === 'coach_feedback'));

  // история обратной связи сохраняется
  r = await api(`/api/marks?habitId=${habitId}`, { cookie: clientCookie });
  assert.equal(r.data.marks[0].feedback.rating, 'excellent');
});

test('10. Статистика, календарь и экспорт PDF/Excel', async () => {
  let r = await api(`/api/stats?clientId=${clientId}`, { cookie: coachCookie });
  assert.equal(r.status, 200);
  assert.ok(r.data.overall.percent >= 0);
  assert.equal(r.data.habits.length, 1);
  assert.equal(r.data.habits[0].name, 'Чтение 25 страниц');
  assert.ok(r.data.habits[0].currentStreak >= 1);
  assert.ok(r.data.habits[0].maxStreak >= 1);
  assert.ok(Object.keys(r.data.days).length >= 1);

  // календарь с цветовой индикацией (п.13.3)
  const month = todayInMoscow().slice(0, 7);
  r = await api(`/api/marks/calendar?month=${month}&clientId=${clientId}`, { cookie: coachCookie });
  assert.equal(r.status, 200);
  assert.ok(r.data.habits.length === 1);
  const today = todayInMoscow();
  assert.ok(['done', 'partial', 'none'].includes(r.data.habits[0].marks[today]));

  // экспорт в PDF
  r = await api(`/api/stats/export?format=pdf&clientId=${clientId}`, { cookie: coachCookie, raw: true });
  assert.equal(r.status, 200);
  assert.ok((r.res.headers.get('content-type') || '').includes('pdf'));
  const pdf = Buffer.from(await r.res.arrayBuffer());
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
  assert.ok(pdf.length > 500);

  // экспорт в Excel
  r = await api(`/api/stats/export?format=excel&clientId=${clientId}`, { cookie: coachCookie, raw: true });
  assert.equal(r.status, 200);
  assert.ok((r.res.headers.get('content-type') || '').includes('spreadsheetml'));
  const xls = Buffer.from(await r.res.arrayBuffer());
  assert.ok(xls.length > 500);
  // ZIP-заголовок XLSX
  assert.equal(xls.subarray(0, 2).toString('ascii'), 'PK');
});

test('11. Достижения за серию 7 дней', async () => {
  const db = new DatabaseSync(DB_PATH);
  const today = todayInMoscow();
  const start = new Date(today + 'T12:00:00Z');
  start.setUTCDate(start.getUTCDate() - 6);
  const startDate = start.toISOString().slice(0, 10);

  // готовим историю: 6 дней выполнения до сегодня (данные вносим напрямую в БД,
  // т.к. API запрещает отметки задним числом)
  db.prepare('UPDATE habits SET start_date = ? WHERE id = ?').run(startDate, habitId);
  const ins = db.prepare(`INSERT INTO marks (habit_id, client_id, date, status, plan_value,
      created_at, updated_at) VALUES (?,?,?,'done',20,datetime('now'),datetime('now'))`);
  for (let i = 6; i >= 1; i--) {
    const d = new Date(today + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - i);
    ins.run(habitId, clientId, d.toISOString().slice(0, 10));
  }
  db.close();

  // сегодняшняя отметка замыкает серию 7 → достижение
  // (upsert: отметка за сегодня уже существует после теста 5 — код 200)
  const r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: today, status: 'done', factValue: 20 },
  });
  assert.ok([200, 201].includes(r.status), `статус ${r.status}`);
  assert.equal(r.data.currentStreak, 7);

  const ach = await api('/api/achievements', { cookie: clientCookie });
  assert.ok(ach.data.items.some(a => a.type === '7'), 'достижение за 7 дней должно быть выдано');

  const notif = await api('/api/notifications', { cookie: clientCookie });
  assert.ok(notif.data.items.some(n => n.type === 'achievement'));
});

test('12. Внутренний чат: сообщения и вложения', async () => {
  let r = await api('/api/chat', {
    method: 'POST', cookie: clientCookie, body: { text: 'Добрый день! Отметился.' },
  });
  assert.equal(r.status, 201);

  // у коуча непрочитанное сообщение
  r = await api('/api/dashboard/coach', { cookie: coachCookie });
  assert.equal(r.data.unreadMessages, 1);

  r = await api('/api/chat/read', { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 200);
  r = await api('/api/dashboard/coach', { cookie: coachCookie });
  assert.equal(r.data.unreadMessages, 0);

  // коуч отправляет PDF-вложение
  const form = new FormData();
  form.append('text', 'Вот шаблон плана.');
  form.append('clientId', String(clientId));
  form.append('files', new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }), 'plan.pdf');
  r = await api('/api/chat', { method: 'POST', cookie: coachCookie, form });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.attachments.length, 1);
  const attId = r.data.message.attachments[0].id;

  // недопустимый формат отклоняется
  const badForm = new FormData();
  badForm.append('text', 'x');
  badForm.append('files', new Blob([Buffer.from('MZ executable')], { type: 'application/x-msdownload' }), 'evil.exe');
  r = await api('/api/chat', { method: 'POST', cookie: clientCookie, form: badForm });
  assert.equal(r.status, 400);

  // лента и скачивание вложения
  r = await api('/api/chat', { cookie: clientCookie });
  assert.equal(r.data.peer.name, 'Владислав');
  assert.equal(r.data.messages.length, 2);
  r = await api(`/api/chat/attachment/${attId}`, { cookie: clientCookie, raw: true });
  assert.equal(r.status, 200);
  // чужой пользователь доступ не получает (сессия коуча уже учтена — проверим неавторизованный доступ)
  const res2 = await fetch(`${BASE}/api/chat/attachment/${attId}`);
  assert.equal(res2.status, 401);
});

test('13. Сроки и продление привычки (п.11)', async () => {
  let r = await api(`/api/habits/${habitId}/extension`, {
    method: 'POST', cookie: coachCookie, body: { durationDays: 21, comment: 'Продлеваем' },
  });
  assert.equal(r.status, 201);
  const extId = r.data.proposal.id;
  assert.equal(r.data.proposal.type, 'extension');

  // клиент рассматривает предложение
  r = await api(`/api/proposals/${extId}/approve`, { method: 'POST', cookie: clientCookie });
  assert.equal(r.status, 200);

  r = await api(`/api/habits/${habitId}`, { cookie: clientCookie });
  assert.equal(r.data.habit.periodNumber, 2);
  assert.equal(r.data.periods.length, 2, 'история периодов сохраняется');
  assert.equal(r.data.periods[1].durationDays, 21);
  // статистика предыдущего периода сохранена отдельно
  assert.ok(r.data.versions.length >= 1);
});

test('14. Архивирование и восстановление (п.6.6)', async () => {
  let r = await api(`/api/habits/${habitId}/archive`, { method: 'POST', cookie: coachCookie });
  assert.equal(r.data.habit.status, 'archived');

  // в архиве привычка не участвует в новых отметках
  r = await api('/api/marks', {
    method: 'POST', cookie: clientCookie,
    body: { habitId, date: todayInMoscow(), status: 'done' },
  });
  assert.equal(r.status, 409);

  // история и статистика доступны в архиве
  r = await api(`/api/marks?habitId=${habitId}`, { cookie: clientCookie });
  assert.ok(r.data.marks.length >= 1);

  r = await api(`/api/habits/${habitId}/restore`, { method: 'POST', cookie: coachCookie });
  assert.ok(['active', 'awaiting_decision'].includes(r.data.habit.status));
});

test('15. Управление клиентами: поиск и удаление (п.17)', async () => {
  // поиск по имени с динамической выдачей
  let r = await api('/api/clients?q=Иван', { cookie: coachCookie });
  assert.equal(r.data.clients.length, 1);
  assert.equal(r.data.clients[0].name, 'Иван Клиент');
  assert.ok(typeof r.data.clients[0].percent === 'number');
  r = await api('/api/clients?q=Несуществующий', { cookie: coachCookie });
  assert.equal(r.data.clients.length, 0);

  // профиль клиента со статистикой
  r = await api(`/api/clients/${clientId}`, { cookie: coachCookie });
  assert.equal(r.status, 200);
  assert.equal(r.data.client.email, 'client@test.ru');
  assert.ok(r.data.stats.habits.length >= 1);

  // удаление без подтверждения невозможно
  r = await api(`/api/clients/${clientId}`, { method: 'DELETE', cookie: coachCookie });
  assert.equal(r.status, 400);

  // удаление с подтверждением
  r = await api(`/api/clients/${clientId}`, {
    method: 'DELETE', cookie: coachCookie, headers: { 'X-Confirm': 'delete' },
  });
  assert.equal(r.status, 200);

  // клиент теряет доступ к системе
  r = await api('/api/auth/me', { cookie: clientCookie });
  assert.equal(r.status, 401);
  r = await api('/api/dashboard/client', { cookie: clientCookie });
  assert.equal(r.status, 401);

  // коуч больше не видит клиента
  r = await api('/api/clients', { cookie: coachCookie });
  assert.equal(r.data.clients.length, 0);
});

test('16. Смена пароля и восстановление доступа (п.3.3)', async () => {
  let r = await api('/api/auth/password', {
    method: 'POST', cookie: coachCookie,
    body: { oldPassword: 'wrong', newPassword: 'NewPass12345' },
  });
  assert.equal(r.status, 403);

  r = await api('/api/auth/password', {
    method: 'POST', cookie: coachCookie,
    body: { oldPassword: 'Coach12345', newPassword: 'NewPass12345' },
  });
  assert.equal(r.status, 200);

  // восстановление через email: ссылка в outbox
  r = await api('/api/auth/forgot', { method: 'POST', body: { email: 'coach@test.ru' } });
  assert.equal(r.status, 200);
  assert.ok(r.data.ok);

  const outbox = path.join(ROOT, 'data', 'outbox');
  const newest = fs.readdirSync(outbox).filter(f => f.endsWith('.eml'))
    .map(f => ({ f, t: fs.statSync(path.join(outbox, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)[0];
  const eml = fs.readFileSync(path.join(outbox, newest.f), 'utf8');
  const m = eml.match(/#\/reset\/([a-f0-9]{64})/);
  assert.ok(m, 'в письме должна быть ссылка восстановления');
  const token = m[1];

  // одноразовое использование ссылки
  r = await api(`/api/auth/reset/${token}`);
  assert.equal(r.data.valid, true);
  r = await api('/api/auth/reset', { method: 'POST', body: { token, password: 'ResetPass1234' } });
  assert.equal(r.status, 200);
  r = await api('/api/auth/reset', { method: 'POST', body: { token, password: 'ResetPass1234' } });
  assert.equal(r.status, 400);

  // старые сессии отозваны, новый пароль работает
  r = await api('/api/auth/me', { cookie: coachCookie });
  assert.equal(r.status, 401);
  coachCookie = null;
  r = await api('/api/auth/login', {
    method: 'POST', body: { email: 'coach@test.ru', password: 'ResetPass1234' },
  });
  assert.equal(r.status, 200);
  coachCookie = cookieOf(r.setCookie);
});

test('17. Демо-режим выключен по умолчанию — приватный экземпляр закрыт', async () => {
  let r = await api('/api/demo/info');
  assert.equal(r.status, 200);
  assert.equal(r.data.enabled, false);
  assert.deepEqual(r.data.accounts, []);

  // без DEMO_MODE автозаполнение недоступно даже для коуча
  r = await api('/api/demo/seed', { method: 'POST', cookie: coachCookie });
  assert.equal(r.status, 404);
  assert.match(r.data.error, /Демо-режим отключён/);

  r = await api('/api/demo/seed', { method: 'POST' });
  assert.equal(r.status, 401);
});
