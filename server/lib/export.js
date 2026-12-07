'use strict';
// Экспорт статистики в PDF и Excel (ТЗ, п.13.4).
// PDF использует встраиваемый TTF с кириллицей: закладывается DejaVu Sans из
// зависимости `dejavu-fonts-ttf`, поэтому отчёт не зависит от шрифтов ОС.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');

// Для кириллицы в PDF нужен встраиваемый TTF. Основной вариант — шрифт DejaVu Sans,
// который ставится вместе с зависимостью `dejavu-fonts-ttf`: так отчёт работает на
// любом хостинге (в лёгких образах Docker/systemd шрифтов обычно нет). Системные
// пути остались как запас, PDF_FONT_PATH — как переопределение.
function bundledFont() {
  try {
    return require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
  } catch (e) {
    return null; // пакет не установлен — идем дальше по системным путям
  }
}

const FONT_CANDIDATES = [
  process.env.PDF_FONT_PATH,
  bundledFont(),
  'C:\\Windows\\Fonts\\arial.ttf',
  'C:\\Windows\\Fonts\\calibri.ttf',
  'C:\\Windows\\Fonts\\times.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/Library/Fonts/Arial.ttf',
].filter(Boolean);

function findFont() {
  for (const p of FONT_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

const RATING_RU = { excellent: 'Отлично', good: 'Хорошо', attention: 'Требует внимания' };
const PRIORITY_RU = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };

function attachmentHeaders(res, ext, clientName) {
  const base = `otchet_${String(clientName || 'klient').replace(/[^\w-]+/g, '_')}`;
  const ascii = `${base}.${ext}`;
  const utf8 = encodeURIComponent(`${base}.${ext}`);
  res.setHeader('Content-Disposition',
    `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`);
}

// ---------- PDF ----------
function sendPdf(report, res) {
  const font = findFont();
  if (!font) {
    res.status(500).json({ error: 'Для PDF не найден TTF-шрифт с кириллицей. Установите зависимости (dejavu-fonts-ttf) или укажите PDF_FONT_PATH.' });
    return false;
  }
  attachmentHeaders(res, 'pdf', report.clientName);
  res.setHeader('Content-Type', 'application/pdf');

  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: 'Отчёт по привычкам' } });
  doc.pipe(res);
  doc.font(font);

  const M = 50;
  const W = doc.page.width - M * 2;

  doc.fontSize(20).text('Отчёт по привычкам', M, undefined, { width: W });
  doc.moveDown(0.3);
  doc.fontSize(11).fillColor('#444444')
    .text(`Клиент: ${report.clientName}`)
    .text(`Период: ${report.fromRu} — ${report.toRu}`)
    .text(`Сформирован: ${report.generatedAt}`)
    .fillColor('#000000');
  doc.moveDown(0.8);

  doc.fontSize(14).text('Общие показатели', M, undefined, { width: W });
  doc.moveDown(0.3);
  doc.fontSize(11);
  const o = report.overall;
  [
    `Процент выполнения: ${o.percent}%`,
    `Полных выполнений: ${o.done}   Частичных: ${o.partial}   Пропущенных дней: ${o.missed}`,
    `Текущая серия: ${o.currentStreak} дн.   Максимальная серия: ${o.maxStreak} дн.`,
    `Активных привычек: ${o.activeHabits}`,
  ].forEach(line => doc.text(line, M, undefined, { width: W }));

  doc.moveDown(0.8);
  doc.fontSize(14).text('Статистика по привычкам', M, undefined, { width: W });
  doc.moveDown(0.4);

  const cols = [
    { label: 'Привычка', w: 150 },
    { label: 'Цель', w: 70 },
    { label: '%', w: 40 },
    { label: 'Вып.', w: 45 },
    { label: 'Част.', w: 45 },
    { label: 'Проп.', w: 45 },
    { label: 'Серия', w: 65 },
    { label: 'Макс.', w: 45 },
  ];

  let y = doc.y;
  doc.fontSize(9).fillColor('#333333');
  let x = M;
  for (const c of cols) { doc.text(c.label, x, y, { width: c.w }); x += c.w; }
  y += 14;
  doc.moveTo(M, y).lineTo(M + W, y).strokeColor('#999999').stroke();
  y += 4;

  doc.fillColor('#000000');
  for (const h of report.habits) {
    if (y > doc.page.height - 80) { doc.addPage(); y = 50; }
    const row = [
      h.name, `${h.goalValue} ${h.unit}`, `${h.percent}%`,
      String(h.done), String(h.partial), String(h.missed),
      `${h.currentStreak}`, `${h.maxStreak}`,
    ];
    x = M;
    doc.fontSize(9);
    row.forEach((val, i) => {
      doc.text(String(val), x, y, { width: cols[i].w - 4, ellipsis: true, height: 12 });
      x += cols[i].w;
    });
    y += 16;
  }

  doc.moveDown(1);
  doc.fontSize(8).fillColor('#777777')
    .text('Формула процента: (полные + 0.5 × частичные) / дни периода × 100. '
      + 'Частичное выполнение сохраняет серию; неисполнение и пропуск прерывают её.',
      M, undefined, { width: W });

  doc.end();
  return true;
}

// ---------- Excel ----------
async function sendExcel(report, res) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Отчёт');

  ws.columns = [
    { width: 34 }, { width: 14 }, { width: 10 }, { width: 10 },
    { width: 10 }, { width: 10 }, { width: 12 }, { width: 12 }, { width: 14 },
  ];

  const title = ws.addRow(['Отчёт по привычкам']);
  title.font = { bold: true, size: 14 };
  ws.addRow([`Клиент: ${report.clientName}`]);
  ws.addRow([`Период: ${report.fromRu} — ${report.toRu}`]);
  ws.addRow([`Сформирован: ${report.generatedAt}`]);
  ws.addRow([]);

  const section = (text) => {
    const r = ws.addRow([text]);
    r.font = { bold: true, size: 12 };
    r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EAF6' } };
  };
  const header = (labels) => {
    const r = ws.addRow(labels);
    r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    r.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } }; });
  };

  section('Общие показатели');
  header(['Показатель', 'Значение']);
  const o = report.overall;
  ws.addRow(['Процент выполнения, %', o.percent]);
  ws.addRow(['Полных выполнений', o.done]);
  ws.addRow(['Частичных выполнений', o.partial]);
  ws.addRow(['Пропущенных дней', o.missed]);
  ws.addRow(['Текущая серия, дн.', o.currentStreak]);
  ws.addRow(['Максимальная серия, дн.', o.maxStreak]);
  ws.addRow(['Активных привычек', o.activeHabits]);
  ws.addRow([]);

  section('Статистика по привычкам');
  header(['Привычка', 'Приоритет', 'Цель', 'Ед.', '%', 'Выполнено',
    'Частично', 'Пропущено', 'Тек. серия / Макс.']);
  for (const h of report.habits) {
    ws.addRow([h.name, PRIORITY_RU[h.priority] || h.priority, h.goalValue, h.unit,
      h.percent, h.done, h.partial, h.missed, `${h.currentStreak} / ${h.maxStreak}`]);
  }

  const buf = await wb.xlsx.writeBuffer();
  attachmentHeaders(res, 'xlsx', report.clientName);
  res.setHeader('Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.end(Buffer.from(buf));
  return true;
}

module.exports = { sendPdf, sendExcel, findFont };
