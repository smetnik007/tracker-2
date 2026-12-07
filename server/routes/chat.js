'use strict';
// Внутренний чат коуча и клиента (ТЗ, раздел 15).
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, logEvent, UPLOADS_DIR } = require('../db');
const { nowIso, randomToken, safeFileName } = require('../lib/util');
const { requireAuth, assertClientOfCoach, httpError } = require('../lib/auth');
const { notify } = require('../lib/notify');

const router = express.Router();

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 МБ за файл (п.15.3)
const MAX_FILES = 3;                    // вложений в сообщении
const MAX_TEXT = 4000;

const ALLOWED = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES },
});

function bad(res, msg, status = 400) { return res.status(status).json({ error: msg }); }

function imageSignatureOk(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // jpg
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true; // png
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF'
      && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;
  return false;
}

/** Пара «коуч — клиент» для текущего пользователя */
function pairFor(req) {
  if (req.user.role === 'client') {
    if (!req.user.coach_id) throw httpError(400, 'У вас не закреплён коуч');
    return { coach_id: req.user.coach_id, client_id: req.user.id };
  }
  const clientId = Number(req.query.clientId || (req.body && req.body.clientId));
  if (!clientId) throw httpError(400, 'Укажите clientId');
  assertClientOfCoach(req, clientId);
  return { coach_id: req.user.id, client_id: clientId };
}

function peerOf(req, pair) {
  const id = req.user.role === 'client' ? pair.coach_id : pair.client_id;
  const u = db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(id);
  return u ? { id: u.id, name: u.name, role: u.role } : null;
}

function unreadCountFor(userId, role) {
  const last = db.prepare('SELECT last_read_id FROM chat_reads WHERE user_id = ?').get(userId);
  const lastId = last ? last.last_read_id : 0;
  const col = role === 'coach' ? 'coach_id' : 'client_id';
  const row = db.prepare(`SELECT COUNT(*) AS n FROM chat_messages
    WHERE ${col} = ? AND sender_id != ? AND id > ?`).get(userId, userId, lastId);
  return row ? row.n : 0;
}

function serializeMessage(m) {
  const atts = db.prepare('SELECT * FROM chat_attachments WHERE message_id = ?').all(m.id);
  return {
    id: m.id, senderId: m.sender_id, text: m.text, createdAt: m.created_at,
    attachments: atts.map(a => ({
      id: a.id, name: a.file_name, size: a.size, mime: a.mime,
      url: `/api/chat/attachment/${a.id}`,
    })),
  };
}

// ---------- Лента сообщений ----------
router.get('/', requireAuth, (req, res, next) => {
  try {
    const pair = pairFor(req);
    const rows = db.prepare(`SELECT * FROM chat_messages
      WHERE coach_id = ? AND client_id = ? ORDER BY id DESC LIMIT 200`)
      .all(pair.coach_id, pair.client_id);
    res.json({ messages: rows.reverse().map(serializeMessage), peer: peerOf(req, pair) });
  } catch (e) { next(e); }
});

// ---------- Отправка сообщения с вложениями ----------
router.post('/', requireAuth, (req, res, next) => {
  upload.array('files', MAX_FILES)(req, res, (err) => {
    if (err) {
      return bad(res, err.code === 'LIMIT_FILE_SIZE'
        ? `Файл больше ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} МБ`
        : `Максимум ${MAX_FILES} вложений в сообщении`);
    }
    try {
      const pair = pairFor(req);
      const text = String((req.body && req.body.text) || '').trim().slice(0, MAX_TEXT);
      const files = req.files || [];
      if (!text && !files.length) return bad(res, 'Пустое сообщение');

      const saved = [];
      const ts = nowIso();
      const r = db.prepare(`INSERT INTO chat_messages (coach_id, client_id, sender_id, text, created_at)
        VALUES (?,?,?,?,?)`).run(pair.coach_id, pair.client_id, req.user.id, text || null, ts);
      const messageId = Number(r.lastInsertRowid);

      try {
        for (const f of files) {
          const mime = String(f.mimetype || '').toLowerCase();
          if (!ALLOWED[mime]) throw httpError(400, `Недопустимый формат файла: ${f.originalname}`);
          if ((mime.startsWith('image/') && !imageSignatureOk(f.buffer))
              || (mime === 'application/pdf'
                  && f.buffer.slice(0, 5).toString('ascii') !== '%PDF-')) {
            throw httpError(400, `Файл повреждён или формат не соответствует содержимому: ${f.originalname}`);
          }
          const ext = ALLOWED[mime];
          const fileName = `${randomToken()}.${ext}`;
          const fullPath = path.join(UPLOADS_DIR, 'chat', fileName);
          fs.writeFileSync(fullPath, f.buffer);
          saved.push(fullPath);
          db.prepare(`INSERT INTO chat_attachments (message_id, file_path, file_name, size, mime)
            VALUES (?,?,?,?,?)`)
            .run(messageId, fullPath, safeFileName(f.originalname) || `вложение.${ext}`,
              f.size, mime);
        }
      } catch (e) {
        // откат сообщения при ошибке вложений
        db.prepare('DELETE FROM chat_messages WHERE id = ?').run(messageId);
        for (const p of saved) { try { fs.unlinkSync(p); } catch { /* ignore */ } }
        throw e;
      }

      const counterpart = req.user.role === 'client' ? pair.coach_id : pair.client_id;
      notify(counterpart, 'chat_message', 'Новое сообщение',
        { body: `${req.user.name}: ${(text || 'вложение').slice(0, 80)}`, link: '#/chat' });
      logEvent('chat_message', { userId: req.user.id, detail: `#${messageId}` });

      const msg = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(messageId);
      res.status(201).json({ message: serializeMessage(msg) });
    } catch (e) { next(e); }
  });
});

// ---------- Отметка о прочтении ----------
router.post('/read', requireAuth, (req, res, next) => {
  try {
    const col = req.user.role === 'coach' ? 'coach_id' : 'client_id';
    const row = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM chat_messages
      WHERE ${col} = ? AND sender_id != ?`).get(req.user.id, req.user.id);
    db.prepare(`INSERT INTO chat_reads (user_id, last_read_id) VALUES (?,?)
      ON CONFLICT(user_id) DO UPDATE SET last_read_id = excluded.last_read_id`)
      .run(req.user.id, row.m);
    res.json({ ok: true, unread: 0 });
  } catch (e) { next(e); }
});

// ---------- Скачивание вложения (только участники переписки) ----------
router.get('/attachment/:id', requireAuth, (req, res, next) => {
  try {
    const a = db.prepare('SELECT * FROM chat_attachments WHERE id = ?').get(Number(req.params.id));
    if (!a) throw httpError(404, 'Вложение не найдено');
    const m = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(a.message_id);
    const isParticipant = m
      && req.user.role === 'coach' && m.coach_id === req.user.id
      || m && req.user.role === 'client' && m.client_id === req.user.id;
    if (!isParticipant) throw httpError(403, 'Нет доступа к вложению');
    if (!fs.existsSync(a.file_path)) throw httpError(410, 'Файл удалён');
    res.setHeader('Content-Disposition',
      `attachment; filename="${encodeURIComponent(a.file_name)}"`);
    res.setHeader('Content-Type', a.mime || 'application/octet-stream');
    fs.createReadStream(a.file_path).pipe(res);
  } catch (e) { next(e); }
});

module.exports = router;
module.exports.unreadCountFor = unreadCountFor;
