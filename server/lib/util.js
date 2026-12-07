'use strict';
// Общие утилиты: даты/часовые пояса, токены, пароли, валидация.
const crypto = require('crypto');

const DAY_MS = 86400000;

// ---------- Часовые пояса ----------
function tzParts(tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz || 'Europe/Moscow',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const p = {};
  for (const part of fmt.formatToParts(new Date())) p[part.type] = part.value;
  return p;
}

/** Сегодняшняя дата в часовом поясе клиента: 'YYYY-MM-DD' */
function todayIn(tz) {
  const p = tzParts(tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Текущий час в часовом поясе (0-23) */
function hourIn(tz) {
  return parseInt(tzParts(tz).hour, 10);
}

// ---------- Арифметика дат (строки 'YYYY-MM-DD') ----------
function toUTC(dateStr) { return new Date(dateStr + 'T12:00:00Z'); }
function fmtUTC(d) { return d.toISOString().slice(0, 10); }

function addDays(dateStr, n) {
  const d = toUTC(dateStr);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtUTC(d);
}

/** days = b - a (в календарных днях) */
function diffDays(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}

function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toUTC(s).getTime())
    && fmtUTC(toUTC(s)) === s;
}

/** 'YYYY-MM-DD' -> '5 декабря 2026' */
function formatRu(dateStr, opts) {
  if (!dateStr) return '';
  const d = toUTC(dateStr);
  return new Intl.DateTimeFormat('ru-RU', Object.assign(
    { day: 'numeric', month: 'long', year: 'numeric' }, opts)).format(d);
}

function formatRuShort(dateStr) {
  return formatRu(dateStr, { day: 'numeric', month: 'short' });
}

const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

/** Индекс дня недели (0=Пн) */
function weekdayIndex(dateStr) {
  const js = toUTC(dateStr).getUTCDay(); // 0=Вс
  return (js + 6) % 7;
}

// ---------- Токены и пароли ----------
function randomToken() { return crypto.randomBytes(32).toString('hex'); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  if (!salt || !hash) return false;
  let a, b;
  try {
    a = crypto.scryptSync(String(password), salt, 64);
    b = Buffer.from(hash, 'hex');
  } catch { return false; }
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Валидация ----------
function isEmail(s) {
  return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim()) && s.length <= 254;
}

function asNumber(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/** Безопасное имя файла: только допустимые символы */
function safeFileName(name) {
  return String(name || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

// ---------- Прочее ----------
function nowIso() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

module.exports = {
  DAY_MS, tzParts, todayIn, hourIn, toUTC, fmtUTC, addDays, diffDays, isValidDate,
  formatRu, formatRuShort, WEEKDAYS_RU, weekdayIndex,
  randomToken, hashToken, hashPassword, verifyPassword,
  isEmail, asNumber, safeFileName, nowIso, escapeHtml, clamp,
};
