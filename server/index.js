'use strict';
// Точка входа: Express-сервер «Трекер привычек для коуч-практики».
const path = require('path');
const express = require('express');
const { attachUser, csrfGuard, HttpError } = require('./lib/auth');
const scheduler = require('./lib/scheduler');

const app = express();
const PORT = Number(process.env.PORT || 3010);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

app.disable('x-powered-by');
app.set('trust proxy', true);

// ---- Безопасность (ТЗ, раздел 18) ----
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

app.use(express.json({ limit: '256kb' }));
app.use(attachUser);
app.use(csrfGuard);

// ---- API ----
app.use('/api/auth', require('./routes/auth'));
app.use('/api/profile', require('./routes/profile'));
app.use('/api/habits', require('./routes/habits'));
app.use('/api/proposals', require('./routes/proposals'));
app.use('/api/marks', require('./routes/marks'));
app.use('/api/stats', require('./routes/stats'));
app.use('/api/clients', require('./routes/clients'));
app.use('/api/checkpoints', require('./routes/checkpoints'));
app.use('/api/chat', require('./routes/chat'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/achievements', require('./routes/achievements'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/files', require('./routes/files'));
app.use('/api/demo', require('./routes/demo'));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Эндпоинт не найден' }));

// ---- Статика и SPA-fallback ----
// Статика: в production кэшируется на час, в dev — всегда перепроверяется (ETag/304),
// чтобы изменения JS подхватывались сразу после правок.
const STATIC_MAX_AGE = process.env.NODE_ENV === 'production' ? '1h' : 0;
app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: STATIC_MAX_AGE }));
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ---- Ошибки ----
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Некорректный JSON в запросе' });
  }
  if (err && err.name === 'MulterError') {
    return res.status(400).json({ error: 'Ошибка загрузки файла' });
  }
  console.error('[error]', req.method, req.url, err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

app.listen(PORT, () => {
  console.log(`«Трекер привычек» запущен: http://localhost:${PORT}`);
  // Демо-режим (DEMO_MODE=1): пустая база сразу заполняется витринными данными.
  const demo = require('./lib/demoData');
  if (demo.demoEnabled()) {
    try {
      const seeded = demo.autobootIfEmpty();
      if (seeded.seeded) console.log('[demo] база заполнена демо-данными');
    } catch (e) {
      console.error('[demo] не удалось заполнить базу:', e);
    }
  }
  scheduler.start();
});
