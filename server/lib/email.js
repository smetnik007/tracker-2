'use strict';
// Отправка email. В MVP используется файловый транспорт: письма сохраняются
// в data/outbox/*.eml (SMTP-транспорт подключается заменой transports.smtp).
const fs = require('fs');
const path = require('path');
const { OUTBOX_DIR, logEvent } = require('../db');

const TRANSPORT = process.env.MAIL_TRANSPORT || 'file';

function publicUrl() {
  return (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3010}`).replace(/\/$/, '');
}

function inviteLink(token) { return `${publicUrl()}/#/invite/${token}`; }
function resetLink(token) { return `${publicUrl()}/#/reset/${token}`; }

function sendEmail({ to, subject, text, link = null, userId = null }) {
  const date = new Date();
  const fileName = `${date.getTime()}-${String(to).replace(/[^\w.@-]/g, '_')}.eml`;
  const eml = [
    'From: Трекер привычек <no-reply@tracker.local>',
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${date.toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    link ? `\nСсылка: ${link}` : '',
    '',
  ].join('\r\n');

  const filePath = path.join(OUTBOX_DIR, fileName);
  fs.writeFileSync(filePath, eml, 'utf8');
  logEvent('email_sent', { userId, detail: `${subject} -> ${to}` });
  console.log(`[email] «${subject}» -> ${to} (${fileName})`);
  if (link) console.log(`[email]   ссылка: ${link}`);

  // TRANSPORT=smtp подключается здесь (см. docs/Техническая-документация.md)
  return { transport: TRANSPORT, file: filePath, link };
}

module.exports = { sendEmail, inviteLink, resetLink, publicUrl };
