'use strict';
// Фоновые задачи: напоминания в 23:00 по поясу клиента, сроки привычек,
// просрочка контрольных точек, резервное копирование, очистка удалённых
// аккаунтов (ТЗ, п.7.5, 11.2, 12.3, 17.3, 19, 22.4).
const fs = require('fs');
const path = require('path');
const { db, logEvent, BACKUP_DIR, DB_FILE } = require('../db');
const { todayIn, hourIn, diffDays, addDays, nowIso } = require('./util');
const { notify } = require('./notify');
const demoData = require('./demoData');

const TICK_MS = 60 * 1000;
const DATA_RETENTION_DAYS = 30;   // хранение данных после удаления аккаунта (п.17.3)
const BACKUP_KEEP_DAYS = 14;      // глубина хранения резервных копий (п.25.9)

function activeClients() {
  return db.prepare(`SELECT * FROM users WHERE role = 'client' AND status = 'active'`).all();
}

function tzOf(userId, fallback) {
  const row = db.prepare('SELECT timezone FROM users WHERE id = ?').get(userId);
  return row ? row.timezone : fallback;
}

/** Напоминание о пропущенной отметке в 23:00 местного времени клиента (п.16.4).
 * @param {{hour?:number, today?:string}} [opts] — подстановка времени для тестов */
function checkReminders(opts = {}) {
  for (const c of activeClients()) {
    const today = opts.today || todayIn(c.timezone);
    const hour = opts.hour !== undefined ? opts.hour : hourIn(c.timezone);
    if (hour < 23) continue;
    const missing = db.prepare(`
      SELECT h.name FROM habits h
      WHERE h.client_id = ? AND h.status = 'active'
        AND h.start_date <= ? AND h.end_date >= ?
        AND NOT EXISTS (SELECT 1 FROM marks m WHERE m.habit_id = h.id AND m.date = ?)
      ORDER BY h.id`).all(c.id, today, today, today);
    if (missing.length) {
      notify(c.id, 'reminder', 'Не отмечены привычки за сегодня', {
        body: missing.map(m => `«${m.name}»`).join(', '),
        link: '#/dashboard',
        dedupe: `reminder_${c.id}_${today}`,
      });
    }
  }
}

/** Завершение и приближение окончания срока привычки (п.11.2).
 * @param {{today?:string}} [opts] — подстановка даты для тестов */
function checkPeriods(opts = {}) {
  const habits = db.prepare(
    `SELECT * FROM habits WHERE status IN ('active','awaiting_decision')`).all();
  for (const h of habits) {
    const today = opts.today || todayIn(tzOf(h.client_id));
    if (today > h.end_date && h.status === 'active') {
      db.prepare(`UPDATE habits SET status = 'awaiting_decision', updated_at = ? WHERE id = ?`)
        .run(nowIso(), h.id);
      notify(h.coach_id, 'habit_ended', 'Завершился срок привычки', {
        body: `«${h.name}» — требуется решение: продлить или архивировать`,
        link: `#/habit/${h.id}`, dedupe: `ended_${h.id}_${h.end_date}`,
      });
      notify(h.client_id, 'habit_ended', 'Срок привычки завершён', {
        body: `«${h.name}» — коуч предложит следующий шаг`,
        link: `#/habit/${h.id}`, dedupe: `ended_c_${h.id}_${h.end_date}`,
      });
    } else if (h.status === 'active') {
      const daysLeft = diffDays(today, h.end_date);
      if (daysLeft <= 3) {
        notify(h.client_id, 'habit_ending', 'Привычка скоро завершится', {
          body: `«${h.name}» — осталось ${daysLeft} дн.`,
          link: `#/habit/${h.id}`, dedupe: `ending_${h.id}_${h.end_date}`,
        });
        notify(h.coach_id, 'habit_ending', 'Привычка клиента скоро завершится', {
          body: `«${h.name}» — осталось ${daysLeft} дн.`,
          link: `#/habit/${h.id}`, dedupe: `ending_coach_${h.id}_${h.end_date}`,
        });
      }
    }
  }
}

/** Просрочка промежуточных целей (п.12.3).
 * @param {{today?:string}} [opts] — подстановка даты для тестов */
function checkCheckpoints(opts = {}) {
  for (const c of activeClients()) {
    const today = opts.today || todayIn(c.timezone);
    const overdue = db.prepare(`
      SELECT c.id, c.habit_id, c.name, c.due_date FROM checkpoints c
      JOIN habits h ON h.id = c.habit_id
      WHERE h.client_id = ? AND c.status = 'active' AND c.due_date < ?`).all(c.id, today);
    for (const cp of overdue) {
      db.prepare(`UPDATE checkpoints SET status = 'overdue', updated_at = ? WHERE id = ?`)
        .run(nowIso(), cp.id);
      notify(c.id, 'checkpoint_overdue', 'Просрочена промежуточная цель', {
        body: `«${cp.name}» — срок был ${cp.due_date}`,
        link: `#/habit/${cp.habit_id}`, dedupe: `cp_overdue_${cp.id}`,
      });
    }
  }
}

/** Очистка данных окончательно удалённых аккаунтов (спустя 30 дней, п.17.3) */
function purgeDeleted() {
  const cutoff = new Date(Date.now() - DATA_RETENTION_DAYS * 86400000)
    .toISOString().slice(0, 19).replace('T', ' ');
  const rows = db.prepare(
    `SELECT id, name FROM users WHERE status = 'deleted' AND deleted_at IS NOT NULL
     AND deleted_at < ?`).all(cutoff);
  for (const u of rows) {
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id); // каскадно: привычки, отметки, чат
    logEvent('account_purged', { detail: `#${u.id} ${u.name}` });
    console.log(`[scheduler] данные аккаунта #${u.id} (${u.name}) удалены окончательно`);
  }
}

/** Ежедневное резервное копирование, хранение 14 дней (п.19, 25.9) */
function backupIfNeeded() {
  const today = new Date().toISOString().slice(0, 10);
  const file = path.join(BACKUP_DIR, `tracker-${today}.db`);
  if (fs.existsSync(file)) return;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(DB_FILE, file);
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => /^tracker-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    while (files.length > BACKUP_KEEP_DAYS) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(BACKUP_DIR, old)); } catch { /* ignore */ }
    }
    logEvent('backup_created', { detail: path.basename(file) });
    console.log(`[backup] ${path.basename(file)}`);
  } catch (e) {
    console.error('[backup] ошибка:', e.message);
  }
}

function tick() {
  try {
    checkReminders();
    checkPeriods();
    checkCheckpoints();
    purgeDeleted();
    backupIfNeeded();
    demoData.upkeepDaily(); // работает только при DEMO_MODE=1
  } catch (e) {
    console.error('[scheduler] ошибка:', e);
  }
}

function start() {
  tick();
  const timer = setInterval(tick, TICK_MS);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = { start, tick, checkReminders, checkPeriods, checkCheckpoints, purgeDeleted, backupIfNeeded };
