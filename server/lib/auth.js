'use strict';
// Сессии, cookie-авторизация, middleware проверки прав и CSRF.
const { db, logEvent } = require('../db');
const { randomToken, hashToken, hashPassword, verifyPassword, nowIso } = require('./util');

const SESSION_TTL_DAYS = 30;

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession(req, res, user) {
  const token = randomToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 86400000);
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent)
              VALUES (?,?,?,?,?,?)`)
    .run(hashToken(token), user.id, fmt(now), fmt(expires),
      req.ip || null, String(req.headers['user-agent'] || '').slice(0, 200));
  const maxAge = SESSION_TTL_DAYS * 86400;
  let cookie = `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
  if (req.secure || process.env.SECURE_COOKIES === '1') cookie += '; Secure';
  res.setHeader('Set-Cookie', cookie);
  return token;
}

function fmt(d) { return d.toISOString().slice(0, 19).replace('T', ' '); }

function destroySession(req, res) {
  const sid = parseCookies(req).sid;
  if (sid) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(sid));
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

function destroyAllSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/** Привязать req.user из cookie (без блокировки запроса) */
function attachUser(req, res, next) {
  req.user = null;
  const sid = parseCookies(req).sid;
  if (sid) {
    const row = db.prepare(`
      SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`)
      .get(hashToken(sid), fmt(new Date()));
    if (row && row.status === 'active') req.user = row;
    else res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Требуется вход в систему' });
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Требуется вход в систему' });
    if (req.user.role !== role) return res.status(403).json({ error: 'Недостаточно прав' });
    next();
  };
}

/** CSRF-защита: изменяющие запросы должны приходить из нашего приложения */
function csrfGuard(req, res, next) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      && req.headers['x-requested-with'] !== 'fetch') {
    return res.status(403).json({ error: 'Запрос отклонён (CSRF)' });
  }
  next();
}

/** Коуч, закреплённый за клиентом, либо null */
function coachOf(clientId, coachId) {
  return db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'client'
                     AND coach_id = ? AND status = 'active'`).get(clientId, coachId);
}

/** Проверка доступа коуча к клиенту; бросает HttpError */
function assertClientOfCoach(req, clientId) {
  if (!req.user || req.user.role !== 'coach') throw httpError(403, 'Недостаточно прав');
  const client = coachOf(clientId, req.user.id);
  if (!client) throw httpError(404, 'Клиент не найден');
  return client;
}

function assertHabitAccess(req, habit) {
  if (!req.user || !habit) throw httpError(404, 'Привычка не найдена');
  if (req.user.role === 'client' && habit.client_id !== req.user.id) throw httpError(403, 'Нет доступа');
  if (req.user.role === 'coach') {
    if (habit.coach_id !== req.user.id) throw httpError(403, 'Нет доступа');
    // клиент деактивирован — доступ к его данным закрыт
    const client = db.prepare('SELECT status FROM users WHERE id = ?').get(habit.client_id);
    if (!client || client.status !== 'active') throw httpError(404, 'Клиент не найден');
  }
  return habit;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function httpError(status, message) { return new HttpError(status, message); }

function asyncRoute(fn) {
  return (req, res, next) => {
    try { fn(req, res, next); } catch (e) { next(e); }
  };
}

module.exports = {
  SESSION_TTL_DAYS, parseCookies, createSession, destroySession, destroyAllSessions,
  attachUser, requireAuth, requireRole, csrfGuard,
  coachOf, assertClientOfCoach, assertHabitAccess, HttpError, httpError, asyncRoute,
  hashPassword, verifyPassword, logEvent, nowIso,
};
