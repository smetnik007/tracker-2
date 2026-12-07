'use strict';
// Подключение к SQLite и создание схемы (node:sqlite, без внешних зависимостей).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
// Пути можно задать через окружение (DATA_DIR, UPLOADS_DIR) — требуется для платформ
// с эфемерной файловой системой (Railway, Fly.io), где постоянный диск
// монтируется отдельным Volume.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(ROOT, 'uploads');
const OUTBOX_DIR = path.join(DATA_DIR, 'outbox');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

for (const dir of [DATA_DIR, UPLOADS_DIR, OUTBOX_DIR, BACKUP_DIR,
  path.join(UPLOADS_DIR, 'photos'), path.join(UPLOADS_DIR, 'chat')]) {
  fs.mkdirSync(dir, { recursive: true });
}

const db = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'tracker.db'));
const DB_FILE = process.env.DB_PATH || path.join(DATA_DIR, 'tracker.db');
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT,
  password_salt TEXT,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('coach','client')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending','deleted')),
  coach_id      INTEGER REFERENCES users(id),
  timezone      TEXT NOT NULL DEFAULT 'Europe/Moscow',
  created_at    TEXT NOT NULL,
  deleted_at    TEXT,
  last_activity TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS invites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  coach_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  superseded INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS habits (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  coach_id      INTEGER NOT NULL REFERENCES users(id),
  client_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  goal_value    REAL,
  unit          TEXT,
  priority      TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  duration_days INTEGER NOT NULL DEFAULT 30,
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','active','awaiting_decision','rejected','archived')),
  created_by    TEXT NOT NULL CHECK (created_by IN ('coach','client')),
  order_client  INTEGER NOT NULL DEFAULT 0,
  order_coach   INTEGER NOT NULL DEFAULT 0,
  period_number INTEGER NOT NULL DEFAULT 1,
  max_streak    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS habit_periods (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id      INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  period_number INTEGER NOT NULL,
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  duration_days INTEGER NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS habit_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id   INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  snapshot   TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id         INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  type             TEXT NOT NULL CHECK (type IN ('edit','priority','extension')),
  payload          TEXT NOT NULL,
  comment          TEXT,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  proposed_by      TEXT NOT NULL CHECK (proposed_by IN ('coach','client')),
  decided_by       TEXT,
  decision_comment TEXT,
  created_at       TEXT NOT NULL,
  decided_at       TEXT
);

CREATE TABLE IF NOT EXISTS marks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id   INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('done','partial','none')),
  plan_value REAL,
  fact_value REAL,
  comment    TEXT,
  photo_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (habit_id, date)
);

CREATE TABLE IF NOT EXISTS mark_feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  mark_id    INTEGER NOT NULL UNIQUE REFERENCES marks(id) ON DELETE CASCADE,
  coach_id   INTEGER NOT NULL REFERENCES users(id),
  comment    TEXT,
  rating     TEXT CHECK (rating IN ('excellent','good','attention')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id     INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  goal_value   REAL,
  unit         TEXT,
  due_date     TEXT NOT NULL,
  fact_value   REAL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','active','rejected','done','overdue')),
  proposed_by  TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT,
  link       TEXT,
  dedupe     TEXT,
  read_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON notifications(user_id, dedupe) WHERE dedupe IS NOT NULL;

CREATE TABLE IF NOT EXISTS achievements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  habit_id   INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  type       TEXT NOT NULL CHECK (type IN ('7','14','30','100')),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, habit_id, type)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  coach_id   INTEGER NOT NULL REFERENCES users(id),
  client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id),
  text       TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  file_path  TEXT NOT NULL,
  file_name  TEXT NOT NULL,
  size       INTEGER NOT NULL,
  mime       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_reads (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS event_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  detail     TEXT,
  ip         TEXT,
  created_at TEXT NOT NULL
);
`);

/** Важное системное событие (п.18.12 ТЗ) */
function logEvent(action, { userId = null, detail = null, ip = null } = {}) {
  db.prepare('INSERT INTO event_log (user_id, action, detail, ip, created_at) VALUES (?,?,?,?,?)')
    .run(userId, action, detail, ip, new Date().toISOString().slice(0, 19).replace('T', ' '));
}

/** Транзакция: node:sqlite не предоставляет db.transaction() */
function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

module.exports = { db, tx, logEvent, DB_FILE, DATA_DIR, UPLOADS_DIR, OUTBOX_DIR, BACKUP_DIR };
