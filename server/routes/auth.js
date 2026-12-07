'use strict';
// Регистрация по приглашению, авторизация, восстановление доступа (ТЗ, раздел 3).
const express = require('express');
const { db, logEvent } = require('../db');
const {
  isEmail, hashPassword, verifyPassword, randomToken, hashToken, nowIso, addDays,
} = require('../lib/util');
const {
  createSession, destroySession, destroyAllSessions, requireAuth, asyncRoute,
} = require('../lib/auth');
const { notify } = require('../lib/notify');
const { sendEmail, inviteLink, resetLink } = require('../lib/email');

const router = express.Router();

const INVITE_TTL_DAYS = 7;    // срок действия ссылки приглашения (п.25.3)
const RESET_TTL_HOURS = 24;   // одноразовая ссылка восстановления (п.3.3)
const MIN_PASSWORD = 8;

function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
    timezone: u.timezone, coachId: u.coach_id, createdAt: u.created_at,
  };
}

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

function validTimezone(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch { return false; }
}

// ---------- Первичная настройка: создание первого коуча ----------
// ТЗ не описывает регистрацию коуча; аккаунт создаётся один раз при первом
// запуске системы и закрыт для повторной регистрации (п.2.1, 18.1).
router.get('/setup', (req, res) => {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'coach'`).get();
  res.json({ needed: row.n === 0 });
});

router.post('/setup', (req, res) => {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'coach'`).get();
  if (row.n > 0) return bad(res, 'Аккаунт коуча уже создан', 409);
  const name = String((req.body && req.body.name) || '').trim();
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  if (name.length < 2 || name.length > 100) return bad(res, 'Укажите имя (2–100 символов)');
  if (!isEmail(email)) return bad(res, 'Укажите корректный email');
  if (password.length < MIN_PASSWORD) {
    return bad(res, `Пароль должен содержать не менее ${MIN_PASSWORD} символов`);
  }
  const { salt, hash } = hashPassword(password);
  const ts = nowIso();
  const r = db.prepare(`INSERT INTO users (email, password_hash, password_salt, name, role,
      status, timezone, created_at) VALUES (?,?,?,?,'coach','active','Europe/Moscow',?)`)
    .run(email, hash, salt, name, ts);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
  createSession(req, res, user);
  logEvent('coach_created', { userId: user.id, detail: email, ip: req.ip });
  res.status(201).json({ user: publicUser(user) });
});

// ---------- Вход ----------
router.post('/login', (req, res) => {
  const email = String((req.body && req.body.email) || '').trim();
  const password = String((req.body && req.body.password) || '');
  if (!isEmail(email) || !password) return bad(res, 'Укажите email и пароль');

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) {
    logEvent('login_failed', { detail: email, ip: req.ip });
    return bad(res, 'Неверный email или пароль', 401);
  }
  if (user.status === 'pending') {
    return bad(res, 'Аккаунт ещё не активирован. Перейдите по ссылке из письма-приглашения.', 403);
  }
  if (user.status === 'deleted') {
    logEvent('login_deleted', { userId: user.id, ip: req.ip });
    return bad(res, 'Аккаунт деактивирован и недоступен', 403);
  }
  createSession(req, res, user);
  logEvent('login', { userId: user.id, ip: req.ip });
  res.json({ user: publicUser(user) });
});

router.post('/logout', (req, res) => {
  if (req.user) logEvent('logout', { userId: req.user.id });
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// ---------- Приглашение клиента (коуч) ----------
router.post('/invite', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const name = String((req.body && req.body.name) || '').trim();
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  if (name.length < 2 || name.length > 100) return bad(res, 'Укажите имя клиента (2–100 символов)');
  if (!isEmail(email)) return bad(res, 'Укажите корректный адрес электронной почты');

  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (existing && existing.status === 'active') {
    return bad(res, 'Пользователь с таким email уже зарегистрирован', 409);
  }
  if (existing && existing.status === 'deleted') {
    return bad(res, 'Учётная запись с таким email деактивирована', 409);
  }
  if (existing && existing.coach_id && existing.coach_id !== req.user.id) {
    return bad(res, 'Этот клиент уже закреплён за другим коучем', 409);
  }

  // Учётная запись в статусе «Ожидает активации» (п.3.1, шаг 4)
  let client = existing;
  if (!client) {
    const r = db.prepare(`INSERT INTO users (email, name, role, status, coach_id, timezone, created_at)
                          VALUES (?,?,'client','pending',?, 'Europe/Moscow', ?)`)
      .run(email, name, req.user.id, nowIso());
    client = db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
  }

  const token = randomToken();
  const expiresAt = addDays(nowIso().slice(0, 10), INVITE_TTL_DAYS) + ' 23:59:59';
  const inv = db.prepare(`INSERT INTO invites (coach_id, name, email, token_hash, expires_at, created_at)
              VALUES (?,?,?,?,?,?)`)
    .run(req.user.id, name, email, hashToken(token), expiresAt, nowIso());

  const link = inviteLink(token);
  sendEmail({
    to: email,
    subject: 'Приглашение в «Трекер привычек»',
    text: `${req.user.name} приглашает вас в приложение для работы над привычками.\n\n`
      + `Имя: ${name}\nСрок действия ссылки: до ${expiresAt.slice(0, 10)}.\n\n`
      + 'Перейдите по ссылке и установите пароль, чтобы активировать аккаунт.',
    link, userId: client.id,
  });
  logEvent('invite_created', { userId: req.user.id, detail: email });

  res.status(201).json({
    invite: { id: Number(inv.lastInsertRowid), name, email, expiresAt, link },
    message: 'Приглашение отправлено. Ссылка также показана ниже — её можно скопировать и передать клиенту.',
  });
});

router.get('/invites', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const invites = db.prepare(`
    SELECT i.id, i.name, i.email, i.expires_at AS expiresAt, i.used_at AS usedAt,
           i.created_at AS createdAt, u.status AS userStatus
    FROM invites i LEFT JOIN users u ON u.email = i.email COLLATE NOCASE
    WHERE i.coach_id = ? AND i.superseded = 0
    ORDER BY i.id DESC LIMIT 100`).all(req.user.id);
  res.json({ invites });
});

router.post('/invite/:id/resend', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const invite = db.prepare('SELECT * FROM invites WHERE id = ? AND coach_id = ?')
    .get(req.params.id, req.user.id);
  if (!invite) return bad(res, 'Приглашение не найдено', 404);
  if (invite.used_at) return bad(res, 'Приглашение уже использовано', 409);

  db.prepare('UPDATE invites SET superseded = 1 WHERE id = ?').run(invite.id);
  const token = randomToken();
  const expiresAt = addDays(nowIso().slice(0, 10), INVITE_TTL_DAYS) + ' 23:59:59';
  db.prepare(`INSERT INTO invites (coach_id, name, email, token_hash, expires_at, created_at)
              VALUES (?,?,?,?,?,?)`)
    .run(invite.coach_id, invite.name, invite.email, hashToken(token), expiresAt, nowIso());

  const link = inviteLink(token);
  sendEmail({
    to: invite.email, subject: 'Повторное приглашение в «Трекер привычек»',
    text: `Ссылка для активации аккаунта ${invite.name} (действует до ${expiresAt.slice(0, 10)}).`,
    link,
  });
  res.json({ invite: { name: invite.name, email: invite.email, expiresAt, link } });
});

// ---------- Активация (публичная) ----------
router.get('/invite/:token', (req, res) => {
  const row = db.prepare(`
    SELECT * FROM invites WHERE token_hash = ?
      AND used_at IS NULL AND superseded = 0 AND expires_at > ?`)
    .get(hashToken(req.params.token), nowIso());
  if (!row) return res.json({ valid: false });
  res.json({ valid: true, name: row.name, email: row.email, expiresAt: row.expires_at });
});

router.post('/activate', (req, res) => {
  const token = String((req.body && req.body.token) || '');
  const password = String((req.body && req.body.password) || '');
  if (password.length < MIN_PASSWORD) {
    return bad(res, `Пароль должен содержать не менее ${MIN_PASSWORD} символов`);
  }
  const invite = db.prepare(`
    SELECT * FROM invites WHERE token_hash = ?
      AND used_at IS NULL AND superseded = 0 AND expires_at > ?`)
    .get(hashToken(token), nowIso());
  if (!invite) return bad(res, 'Ссылка недействительна или устарела', 400);

  const user = db.prepare(`SELECT * FROM users WHERE email = ? COLLATE NOCASE`).get(invite.email);
  if (!user) return bad(res, 'Учётная запись не найдена', 404);

  const { salt, hash } = hashPassword(password);
  db.prepare(`UPDATE users SET password_salt = ?, password_hash = ?, status = 'active'
              WHERE id = ?`).run(salt, hash, user.id);
  db.prepare('UPDATE invites SET used_at = ? WHERE id = ?').run(nowIso(), invite.id);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  createSession(req, res, updated);
  notify(invite.coach_id, 'client_activated', 'Клиент активировал аккаунт',
    { body: `${updated.name} (${updated.email})`, link: '#/clients' });
  logEvent('account_activated', { userId: user.id, ip: req.ip });
  res.json({ user: publicUser(updated) });
});

// ---------- Восстановление пароля (публичное) ----------
router.post('/forgot', (req, res) => {
  const email = String((req.body && req.body.email) || '').trim();
  const message = 'Если аккаунт с таким адресом существует, письмо с ссылкой для сброса пароля уже отправлено.';
  if (isEmail(email)) {
    const user = db.prepare(`SELECT * FROM users WHERE email = ? COLLATE NOCASE`).get(email);
    if (user && user.status === 'active' && user.password_hash) {
      const token = randomToken();
      const expiresAt = new Date(Date.now() + RESET_TTL_HOURS * 3600000)
        .toISOString().slice(0, 19).replace('T', ' ');
      db.prepare(`INSERT INTO password_resets (user_id, token_hash, expires_at, created_at)
                  VALUES (?,?,?,?)`).run(user.id, hashToken(token), expiresAt, nowIso());
      sendEmail({
        to: user.email, subject: 'Восстановление доступа — «Трекер привычек»',
        text: `Здравствуйте, ${user.name}! Запрошен сброс пароля. Ссылка одноразовая и действует ${RESET_TTL_HOURS} ч.`,
        link: resetLink(token), userId: user.id,
      });
      logEvent('password_reset_requested', { userId: user.id, ip: req.ip });
    }
  }
  res.json({ ok: true, message });
});

router.get('/reset/:token', (req, res) => {
  const row = db.prepare(`SELECT * FROM password_resets WHERE token_hash = ?
      AND used_at IS NULL AND expires_at > ?`)
    .get(hashToken(req.params.token), nowIso());
  res.json({ valid: !!row });
});

router.post('/reset', (req, res) => {
  const token = String((req.body && req.body.token) || '');
  const password = String((req.body && req.body.password) || '');
  if (password.length < MIN_PASSWORD) {
    return bad(res, `Пароль должен содержать не менее ${MIN_PASSWORD} символов`);
  }
  const row = db.prepare(`SELECT * FROM password_resets WHERE token_hash = ?
      AND used_at IS NULL AND expires_at > ?`).get(hashToken(token), nowIso());
  if (!row) return bad(res, 'Ссылка недействительна или устарела');

  const { salt, hash } = hashPassword(password);
  db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?')
    .run(salt, hash, row.user_id);
  db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
  destroyAllSessions(row.user_id);
  logEvent('password_reset', { userId: row.user_id, ip: req.ip });
  res.json({ ok: true, message: 'Пароль обновлён. Войдите в приложение.' });
});

// ---------- Смена пароля из личного кабинета ----------
router.post('/password', requireAuth, (req, res) => {
  const oldPassword = String((req.body && req.body.oldPassword) || '');
  const newPassword = String((req.body && req.body.newPassword) || '');
  if (!verifyPassword(oldPassword, req.user.password_salt, req.user.password_hash)) {
    return bad(res, 'Текущий пароль указан неверно', 403);
  }
  if (newPassword.length < MIN_PASSWORD) {
    return bad(res, `Новый пароль должен содержать не менее ${MIN_PASSWORD} символов`);
  }
  const { salt, hash } = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?')
    .run(salt, hash, req.user.id);
  logEvent('password_changed', { userId: req.user.id, ip: req.ip });
  res.json({ ok: true, message: 'Пароль изменён' });
});

module.exports = router;
module.exports.publicUser = publicUser;
module.exports.validTimezone = validTimezone;
