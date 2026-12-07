'use strict';
// Тест демо-режима (DEMO_MODE=1): сервер на пустой базе сам заполняется витринными
// данными, доступы работают, повторное заполнение безопасно.
// Порты и временные каталоги отделены от tests/api.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const PORT = 3989;
const BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-demo-'));

let server;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Requested-With'] = 'fetch';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + pathname, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const sid = (setCookie.find(c => c.startsWith('sid=')) || '').split(';')[0];
  const data = await res.json().catch(() => null);
  return { status: res.status, data, sid };
}

async function login(email, password = 'Demo12345') {
  const r = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(r.status, 200, `вход ${email} должен проходить`);
  return r.sid;
}

before(async () => {
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(TMP, 'data'),
      UPLOADS_DIR: path.join(TMP, 'uploads'),
      DEMO_MODE: '1',
      MAIL_TRANSPORT: 'file'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', d => process.stdout.write(`[demo-server] ${d}`));
  server.stderr.on('data', d => process.stderr.write(`[demo-server:err] ${d}`));

  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    try {
      ready = (await fetch(`${BASE}/api/health`)).ok;
    } catch { await sleep(150); }
  }
  if (!ready) throw new Error('Демо-сервер не поднялся');
});

after(() => {
  if (server) server.kill();
  // на Windows каталог может быть кратко занят умирающим процессом — не считаем это ошибкой
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
  } catch { /* временная папка останется в %TEMP% */ }
});

test('1. Пустая база в демо-режиме заполняется сама', async () => {
  const info = await api('/api/demo/info');
  assert.equal(info.status, 200);
  assert.equal(info.data.enabled, true);
  assert.equal(info.data.accounts.length, 3, 'коуч и два клиента');

  const coach = await login('coach@demo.local');
  const clients = await api('/api/clients', { cookie: coach });
  assert.equal(clients.data.clients.length, 2);

  const byName = Object.fromEntries(clients.data.clients.map(c => [c.name, c]));
  assert.equal(byName['Иван Клиент'].activity, 'high');
  assert.equal(byName['Мария Клиент'].activity, 'low');
  assert.ok(byName['Иван Клиент'].percent >= 80);
  assert.ok(byName['Мария Клиент'].percent < 70);
  assert.match(byName['Мария Клиент'].warning, /без отметок/);

  const dash = await api('/api/dashboard/coach', { cookie: coach });
  assert.equal(dash.data.clientsCount, 2);
  assert.equal(dash.data.highActivity, 1);
  assert.equal(dash.data.lowActivity, 1);
  assert.ok(dash.data.proposalsCount >= 1, 'должно быть хотя бы одно согласование');
  assert.equal(dash.data.unreadMessages, 1, 'непрочитанное сообщение от второго клиента');
});

test('2. Витрина показывает фотоотметку, чекпоинты и обратную связь', async () => {
  const coach = await login('coach@demo.local');
  const habits = await api('/api/habits?clientId=2', { cookie: coach });
  assert.ok(habits.data.habits.length >= 3);

  let photoUrl = null;
  let withFeedback = null;
  for (const h of habits.data.habits) {
    const marks = await api(`/api/marks?habitId=${h.id}`, { cookie: coach });
    for (const m of marks.data.marks) {
      if (m.photoUrl) photoUrl = m.photoUrl;
      if (m.feedback) withFeedback = m.feedback;
    }
  }
  assert.ok(photoUrl, 'в демо есть отметка с фотографией');
  assert.ok(withFeedback, 'в демо есть обратная связь коуча');
  assert.equal(withFeedback.rating, 'excellent');

  const photo = await fetch(`${BASE}${photoUrl}`, { headers: { Cookie: coach } });
  assert.equal(photo.status, 200);
  assert.match(photo.headers.get('content-type') || '', /image\/png/);

  // выполненные точки — у первого клиента, ожидающие согласования — у второго
  const first = await api('/api/checkpoints?clientId=2', { cookie: coach });
  const second = await api('/api/checkpoints?clientId=3', { cookie: coach });
  const statuses = [
    ...first.data.checkpoints.map(c => c.status),
    ...second.data.checkpoints.map(c => c.status)
  ];
  assert.ok(statuses.includes('done'), 'выполненная контрольная точка');
  assert.ok(statuses.includes('pending'), 'точка, ожидающая согласования');
  assert.ok(statuses.includes('overdue'), 'просроченная контрольная точка');
});

test('3. Демо-клиент работает по правилам ТЗ: факт ниже цели — частичное выполнение', async () => {
  const client = await login('client@demo.local');
  const dash = await api('/api/dashboard/client', { cookie: client });
  assert.equal(dash.data.habits.length, 3);

  const water = dash.data.habits.find(h => h.goalValue === 2);
  assert.ok(water, 'привычка «2 литра воды»');

  await api('/api/marks', {
    method: 'POST', cookie: client,
    body: { habitId: water.id, date: today(), status: 'done', factValue: 1.2 }
  });
  let marks = await api(`/api/marks?habitId=${water.id}`, { cookie: client });
  assert.equal(marks.data.marks[0].status, 'partial', '1,2 из 2 литров — частично');

  await api('/api/marks', {
    method: 'POST', cookie: client,
    body: { habitId: water.id, date: today(), status: 'partial', factValue: 2.2 }
  });
  marks = await api(`/api/marks?habitId=${water.id}`, { cookie: client });
  assert.equal(marks.data.marks[0].status, 'done', '2,2 из 2 литров — выполнено');
});

test('4. Повторное заполнение не плодит дубликаты', async () => {
  const coach = await login('coach@demo.local');
  const r = await api('/api/demo/seed', { method: 'POST', cookie: coach });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, false);
  assert.match(r.data.reason, /уже есть клиенты/);

  const clients = await api('/api/clients', { cookie: coach });
  assert.equal(clients.data.clients.length, 2);
});

test('5. Коуч-клиент может заполнять витрину только в демо-режиме и только коуч', async () => {
  const client = await login('client@demo.local');
  const r = await api('/api/demo/seed', { method: 'POST', cookie: client });
  assert.equal(r.status, 403);
});

function today() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}
