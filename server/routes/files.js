'use strict';
// Выдача файлов с проверкой прав: фото отметок и вложения чата (ТЗ, п.9.2, 15.4).
const express = require('express');
const path = require('path');
const fs = require('fs');
const { db, UPLOADS_DIR } = require('../db');
const { requireAuth, assertHabitAccess, httpError } = require('../lib/auth');
const { loadHabit } = require('../lib/habits');

const router = express.Router();

const MIME = {
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
};

function serve(res, fullPath) {
  if (!fs.existsSync(fullPath)) throw httpError(404, 'Файл не найден');
  res.setHeader('Content-Type', MIME[path.extname(fullPath).toLowerCase()] || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(fullPath).pipe(res);
}

// Фото ежедневной отметки: владелец-клиент или его коуч
router.get('/photos/:name', requireAuth, (req, res, next) => {
  try {
    const name = path.basename(String(req.params.name)); // защита от path traversal
    const full = path.join(UPLOADS_DIR, 'photos', name);
    const mark = db.prepare('SELECT * FROM marks WHERE photo_path = ?').get(full);
    if (!mark) throw httpError(404, 'Фото не найдено');
    const habit = loadHabit(mark.habit_id);
    if (!habit) throw httpError(404, 'Фото не найдено');
    assertHabitAccess(req, habit);
    serve(res, full);
  } catch (e) { next(e); }
});

// Файл чата: только участники переписки
router.get('/chat/:name', requireAuth, (req, res, next) => {
  try {
    const name = path.basename(String(req.params.name));
    const full = path.join(UPLOADS_DIR, 'chat', name);
    const a = db.prepare('SELECT * FROM chat_attachments WHERE file_path = ?').get(full);
    if (!a) throw httpError(404, 'Файл не найден');
    const m = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(a.message_id);
    const allowed = m && (
      (req.user.role === 'coach' && m.coach_id === req.user.id)
      || (req.user.role === 'client' && m.client_id === req.user.id));
    if (!allowed) throw httpError(403, 'Нет доступа к файлу');
    serve(res, full);
  } catch (e) { next(e); }
});

module.exports = router;
