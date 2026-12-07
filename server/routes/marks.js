'use strict';
// Ежедневные отметки, фото, комментарии, обратная связь коуча,
// календарь (ТЗ, разделы 7, 8, 9, 10, 13.3).
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, logEvent, UPLOADS_DIR } = require('../db');
const { todayIn, isValidDate, nowIso, asNumber, randomToken, addDays } = require('../lib/util');
const {
  requireAuth, assertClientOfCoach, assertHabitAccess, httpError,
} = require('../lib/auth');
const { notify } = require('../lib/notify');
const { loadHabit, withFeedback } = require('../lib/habits');
const { marksToMap, calcStreaks, milestoneReached } = require('../lib/stats');

const router = express.Router();

const STATUSES = ['done', 'partial', 'none'];
const RATINGS = ['excellent', 'good', 'attention'];
const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 МБ (п.25.2)

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1 },
});

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

/** Определение формата по сигнатуре файла (JPG/PNG/WebP) */
function detectImageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF'
      && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function savePhoto(buf) {
  const ext = detectImageType(buf);
  if (!ext) throw httpError(400, 'Фото должно быть в формате JPG, PNG или WebP');
  const name = `${randomToken()}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, 'photos', name), buf);
  return path.join(UPLOADS_DIR, 'photos', name);
}

function deleteFileIfExists(fullPath) {
  try { if (fullPath && fs.existsSync(fullPath)) fs.unlinkSync(fullPath); } catch { /* ignore */ }
}

/** Сохранить серию и достижения после отметки */
function updateStreaksAndAchievements(habit, today) {
  const rows = db.prepare('SELECT date, status FROM marks WHERE habit_id = ?').all(habit.id);
  const map = marksToMap(rows);
  const { current, max } = calcStreaks(habit.start_date, map, today);
  if (max > habit.max_streak) {
    db.prepare('UPDATE habits SET max_streak = ? WHERE id = ?').run(max, habit.id);
    habit.max_streak = max;
  }
  const reached = milestoneReached(current);
  for (const type of reached) {
    // type — строка: колонка TEXT с CHECK, числовое значение молча игнорируется
    const r = db.prepare(`INSERT OR IGNORE INTO achievements (user_id, habit_id, type, created_at)
                          VALUES (?,?,?,?)`).run(habit.client_id, habit.id, String(type), nowIso());
    if (Number(r.changes) > 0) {
      notify(habit.client_id, 'achievement', `Достижение: серия ${type} дней!`,
        { body: `Привычка «${habit.name}» — ${type} дней подряд`, link: '#/achievements' });
      logEvent('achievement_earned', { userId: habit.client_id, detail: `${type}d #${habit.id}` });
    }
  }
  return { current, max };
}

// ---------- Список отметок ----------
router.get('/', requireAuth, (req, res) => {
  const habit = loadHabit(Number(req.query.habitId));
  assertHabitAccess(req, habit);
  // без from/to — вся история привычки (включая прошлые периоды, только просмотр)
  const from = isValidDate(req.query.from) ? req.query.from : null;
  const to = isValidDate(req.query.to) ? req.query.to : null;
  let sql = 'SELECT * FROM marks WHERE habit_id = ?';
  const params = [habit.id];
  if (from) { sql += ' AND date >= ?'; params.push(from); }
  if (to) { sql += ' AND date <= ?'; params.push(to); }
  sql += ' ORDER BY date DESC';
  res.json({ marks: db.prepare(sql).all(...params).map(withFeedback) });
});

// ---------- Ежедневная отметка (клиент) ----------
router.post('/', requireAuth, (req, res) => {
  if (req.user.role !== 'client') return bad(res, 'Отметки ставит клиент', 403);
  upload.single('photo')(req, res, (err) => {
    if (err) {
      return bad(res, err.code === 'LIMIT_FILE_SIZE'
        ? `Фото больше ${Math.round(MAX_PHOTO_BYTES / 1024 / 1024)} МБ`
        : 'Ошибка загрузки файла');
    }
    let photoPath = null;
    try {
      const b = req.body || {};
      const habit = loadHabit(Number(b.habitId));
      assertHabitAccess(req, habit);
      if (habit.client_id !== req.user.id) return bad(res, 'Нет доступа', 403);
      if (habit.status !== 'active') return bad(res, 'Привычка не активна', 409);

      const tz = req.user.timezone;
      const today = todayIn(tz);
      if (today < habit.start_date || today > habit.end_date) {
        return bad(res, 'Период выполнения привычки не идёт', 409);
      }
      const date = String(b.date || '');
      if (!isValidDate(date)) return bad(res, 'Некорректная дата');
      if (date !== today) return bad(res, 'Отметки задним числом запрещены', 400);

      const status = String(b.status || '');
      if (!STATUSES.includes(status)) return bad(res, 'Статус: done, partial или none');

      let factValue = asNumber(b.factValue);
      if (factValue === undefined) factValue = null;
      if (factValue !== null && (Number.isNaN(factValue) || factValue < 0)) {
        return bad(res, 'Фактическое значение — неотрицательное число');
      }

      // Статус выводится из фактического значения (п.7 ТЗ):
      // факт ≥ цели — «выполнено», больше нуля и меньше цели — «частично
      // выполнено», 0 — «не выполнено». Без факта действует выбор клиента.
      let finalStatus = status;
      if (factValue !== null && habit.goal_value !== null && habit.goal_value > 0) {
        if (factValue >= habit.goal_value) finalStatus = 'done';
        else if (factValue > 0) finalStatus = 'partial';
        else finalStatus = 'none';
      }

      const comment = String(b.comment || '').trim().slice(0, 500) || null;

      if (req.file && req.file.buffer && req.file.buffer.length) {
        photoPath = savePhoto(req.file.buffer);
      }

      const existing = db.prepare('SELECT * FROM marks WHERE habit_id = ? AND date = ?')
        .get(habit.id, date);
      const ts = nowIso();

      if (existing) {
        const newPhoto = photoPath || existing.photo_path;
        db.prepare(`UPDATE marks SET status = ?, plan_value = ?, fact_value = ?, comment = ?,
            photo_path = ?, updated_at = ? WHERE id = ?`)
          .run(finalStatus, habit.goal_value, factValue, comment, newPhoto, ts, existing.id);
        if (photoPath && existing.photo_path && existing.photo_path !== photoPath) {
          deleteFileIfExists(existing.photo_path); // старое фото заменено
        }
      } else {
        db.prepare(`INSERT INTO marks (habit_id, client_id, date, status, plan_value, fact_value,
            comment, photo_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(habit.id, req.user.id, date, finalStatus, habit.goal_value, factValue,
            comment, photoPath, ts, ts);
      }

      const streaks = updateStreaksAndAchievements(habit, today);
      logEvent('mark_saved', { userId: req.user.id, detail: `${habit.id} ${date} ${finalStatus}` });

      const row = db.prepare('SELECT * FROM marks WHERE habit_id = ? AND date = ?')
        .get(habit.id, date);
      res.status(existing ? 200 : 201).json({ mark: withFeedback(row), currentStreak: streaks.current });
    } catch (e) {
      if (photoPath) deleteFileIfExists(photoPath); // не оставляем файл при ошибке
      if (e && e.status) return bad(res, e.message, e.status);
      console.error(e);
      res.status(500).json({ error: 'Не удалось сохранить отметку' });
    }
  });
});

// ---------- Обратная связь коуча: комментарий и оценка (п.10) ----------
router.post('/:id/feedback', requireAuth, (req, res) => {
  if (req.user.role !== 'coach') return bad(res, 'Недостаточно прав', 403);
  const mark = db.prepare('SELECT * FROM marks WHERE id = ?').get(Number(req.params.id));
  if (!mark) return bad(res, 'Отметка не найдена', 404);
  const habit = loadHabit(mark.habit_id);
  assertHabitAccess(req, habit);

  const b = req.body || {};
  const comment = String(b.comment || '').trim().slice(0, 1000) || null;
  const rating = b.rating ? String(b.rating) : null;
  if (rating && !RATINGS.includes(rating)) return bad(res, 'Оценка: отлично, хорошо или требует внимания');
  if (!comment && !rating) return bad(res, 'Укажите комментарий или оценку');

  const ts = nowIso();
  db.prepare(`INSERT INTO mark_feedback (mark_id, coach_id, comment, rating, created_at, updated_at)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT(mark_id) DO UPDATE SET comment = excluded.comment, rating = excluded.rating,
        coach_id = excluded.coach_id, updated_at = excluded.updated_at`)
    .run(mark.id, req.user.id, comment, rating, ts, ts);

  const ratingLabels = { excellent: 'Отлично', good: 'Хорошо', attention: 'Требует внимания' };
  notify(mark.client_id, 'coach_feedback', 'Коуч оставил обратную связь',
    { body: `${habit.name} (${mark.date}): ${rating ? ratingLabels[rating] : ''}`
        + `${comment ? ` — ${comment}` : ''}`,
      link: `#/habit/${habit.id}` });
  logEvent('feedback_given', { userId: req.user.id, detail: `mark #${mark.id}` });

  const row = db.prepare('SELECT * FROM marks WHERE id = ?').get(mark.id);
  res.json({ mark: withFeedback(row) });
});

// ---------- Календарь выполнения (п.13.3) ----------
router.get('/calendar', requireAuth, (req, res) => {
  const month = String(req.query.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return bad(res, 'month в формате YYYY-MM');
  const clientId = req.user.role === 'client'
    ? req.user.id
    : assertClientOfCoach(req, Number(req.query.clientId)).id;

  const first = `${month}-01`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .getUTCDate();
  const last = `${month}-${String(lastDay).padStart(2, '0')}`;

  const habits = db.prepare(`
    SELECT * FROM habits WHERE client_id = ?
      AND status IN ('active','awaiting_decision','archived')`).all(clientId);

  const days = {};
  for (let d = first; d <= last; d = addDays(d, 1)) {
    days[d] = { done: 0, partial: 0, missed: 0, total: 0 };
  }

  const habitViews = habits.map(h => {
    const rows = db.prepare('SELECT date, status FROM marks WHERE habit_id = ? AND date >= ? AND date <= ?')
      .all(h.id, first, last);
    const marks = {};
    for (const r of rows) {
      marks[r.date] = r.status;
      if (r.status === 'done') days[r.date].done++;
      else if (r.status === 'partial') days[r.date].partial++;
      else days[r.date].missed++;
    }
    if (h.status !== 'archived') {
      for (let d = first; d <= last; d = addDays(d, 1)) {
        if (d >= h.start_date && d <= h.end_date) days[d].total++;
      }
    }
    return { id: h.id, name: h.name, priority: h.priority, status: h.status, marks };
  });

  // пропущенные дни: ожидаемые дни без полной отметки
  for (const d of Object.keys(days)) {
    const x = days[d];
    x.missed = Math.max(0, x.total - x.done - x.partial);
  }

  res.json({ days, habits: habitViews });
});

module.exports = router;
