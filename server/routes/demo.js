'use strict';
// Демонстрационный режим (DEMO_MODE=1) — для витрины в портфолио.
//   GET  /api/demo/info — включён ли демо-режим и какие демо-доступы есть в базе;
//   POST /api/demo/seed — заполнить текущего коуча демо-данными (идемпотентно).
// Вне демо-режима оба маршрута закрыты, чтобы приватный экземпляр ничего не
// подсказывал и не позволял плодить тестовые данные.

const express = require('express');
const { requireAuth, httpError } = require('../lib/auth');
const demo = require('../lib/demoData');

const router = express.Router();

function assertEnabled() {
  if (!demo.demoEnabled()) throw httpError(404, 'Демо-режим отключён');
}

router.get('/info', (req, res, next) => {
  try {
    if (!demo.demoEnabled()) return res.json({ enabled: false, accounts: [] });
    res.json({ enabled: true, accounts: demo.demoAccounts() });
  } catch (e) { next(e); }
});

router.post('/seed', requireAuth, (req, res, next) => {
  try {
    assertEnabled();
    if (req.user.role !== 'coach') throw httpError(403, 'Заполнять демо-данные может только коуч');
    res.json(demo.seedDemoForCoach(req.user.id));
  } catch (e) { next(e); }
});

module.exports = router;
