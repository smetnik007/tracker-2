/**
 * views/calendar.js — календарь выполнения: месячная сетка и обзор по годам,
 * цветовая индикация статусов, сводка по дню. Только просмотр прошлых дней.
 */

import { api, qs, monthStr } from '../api.js';
import {
  el, modal, spinner, emptyState, errorBox, statusBadge, fmtDate
} from '../ui.js';

const MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

/** Цвет дня по сводке {done, partial, missed, total}. */
function dayClass(summary) {
  if (!summary || !summary.total) return 'c-empty';
  if (Number(summary.missed) > 0) return 'c-missed';
  if (Number(summary.partial) > 0) return 'c-partial';
  if (Number(summary.done) > 0) return 'c-done';
  return 'c-empty';
}

function legend() {
  return el('div', { class: 'legend' },
    el('span', { class: 'legend-item' }, el('span', { class: 'swatch s-done' }), 'Выполнено'),
    el('span', { class: 'legend-item' }, el('span', { class: 'swatch s-partial' }), 'Частично выполнено'),
    el('span', { class: 'legend-item' }, el('span', { class: 'swatch s-missed' }), 'Не выполнено / пропуски'),
    el('span', { class: 'legend-item' }, el('span', { class: 'swatch s-empty' }), 'Нет отметок')
  );
}

function daySummaryCard(dateStr, summary, habits) {
  const body = [
    el('div', { class: 'banner-body' },
      el('div', { class: 'banner-title', text: fmtDate(dateStr, { year: true }) }),
      summary && summary.total
        ? el('p', { class: 'banner-text' },
          `Выполнено: ${summary.done} · Частично: ${summary.partial} · Пропущено: ${summary.missed} · Всего отметок: ${summary.total}`)
        : el('p', { class: 'banner-text', text: 'Нет данных за этот день.' }),
      el('p', { class: 'banner-text muted', text: dateStr > new Date().toISOString().slice(0, 10) ? 'Будущий день.' : 'Прошлые дни доступны только для просмотра.' })
    )
  ];

  const rows = [];
  for (const habit of habits || []) {
    const status = habit.marks ? habit.marks[dateStr] : null;
    if (!status) continue;
    rows.push(el('div', { class: 'row', style: { justifyContent: 'space-between' } },
      el('span', { text: habit.name }),
      statusBadge(status)
    ));
  }
  if (rows.length) {
    body.push(el('div', { class: 'grid', style: { gap: '6px', marginTop: '8px' } }, rows));
  }

  return { body };
}

/**
 * calendarBlock({ clientId, month }) — самостоятельный виджет календаря.
 */
export function calendarBlock(opts = {}) {
  const root = el('div', { class: 'card' });
  let mode = 'month';
  let current = opts.month || monthStr();
  let seq = 0;

  const toolbar = el('div', { class: 'cal-toolbar' });
  const content = el('div', {});
  root.append(toolbar, content);

  function shiftMonth(delta) {
    const [y, m] = current.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    current = monthStr(d);
    draw();
  }

  function buildToolbar(titleText) {
    toolbar.innerHTML = '';
    if (mode === 'month') {
      toolbar.append(
        el('button', { class: 'btn btn-secondary btn-icon btn-sm', type: 'button', text: '←', title: 'Предыдущий месяц', onClick: () => shiftMonth(-1) }),
        el('span', { class: 'cal-title', text: titleText }),
        el('button', { class: 'btn btn-secondary btn-icon btn-sm', type: 'button', text: '→', title: 'Следующий месяц', onClick: () => shiftMonth(1) }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'К сегодняшнему дню', onClick: () => { current = monthStr(); draw(); } }),
        el('span', { class: 'spacer' }),
        el('button', {
          class: 'btn btn-secondary btn-sm', type: 'button', text: 'Обзор по годам',
          onClick: () => { mode = 'year'; draw(); }
        })
      );
    } else {
      toolbar.append(
        el('span', { class: 'cal-title', text: `Обзор: ${current.slice(0, 4)}` }),
        el('span', { class: 'spacer' }),
        el('button', {
          class: 'btn btn-secondary btn-sm', type: 'button', text: 'Показать месяц',
          onClick: () => { mode = 'month'; draw(); }
        })
      );
    }
  }

  function renderMonthGrid(data) {
    const [year, month] = current.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();
    const firstDay = new Date(year, month - 1, 1).getDay(); // 0 = вс
    const offset = (firstDay + 6) % 7; // пн = 0
    const days = data.days || {};
    const habits = data.habits || [];
    const today = new Date().toISOString().slice(0, 10);

    const grid = el('div', { class: 'cal-grid' });
    for (const wd of WEEKDAYS) grid.appendChild(el('div', { class: 'cal-weekday', text: wd }));
    for (let i = 0; i < offset; i++) grid.appendChild(el('div', { class: 'cal-day blank' }));

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const summary = days[dateStr];
      const cls = dayClass(summary);
      const cell = el('button', {
        class: `cal-day ${cls} ${dateStr === today ? 'today' : ''} ${dateStr > today ? 'future' : ''}`.trim(),
        type: 'button',
        title: summary && summary.total
          ? `Выполнено ${summary.done}, частично ${summary.partial}, пропущено ${summary.missed}`
          : 'Нет отметок'
      },
        el('span', { class: 'd-num', text: String(day) }),
        summary && summary.total
          ? el('span', { class: 'd-sum', text: `${summary.done}/${summary.total}` })
          : el('span', { class: 'd-sum', text: '—' })
      );
      cell.addEventListener('click', () => {
        const { body } = daySummaryCard(dateStr, summary, habits);
        modal({
          title: `День: ${fmtDate(dateStr, { year: true })}`,
          body,
          actions: [{ label: 'Закрыть', kind: 'secondary' }]
        });
      });
      grid.appendChild(cell);
    }

    content.innerHTML = '';
    content.appendChild(grid);
    content.appendChild(legend());
    content.appendChild(el('p', { class: 'muted', style: { marginTop: '10px' } },
      'Прошлые дни открыты только для просмотра — отметки задним числом вносятся только за сегодня.'));
  }

  async function draw() {
    const mySeq = ++seq;
    buildToolbar('');
    content.innerHTML = '';
    content.appendChild(spinner('Загрузка календаря…'));

    try {
      if (mode === 'month') {
        const data = await api(`/marks/calendar${qs({ month: current, clientId: opts.clientId || null })}`);
        if (mySeq !== seq) return;
        const [y, m] = current.split('-').map(Number);
        buildToolbar(`${MONTHS_NOM[m - 1]} ${y}`);
        if (!data || (!data.days || !Object.keys(data.days).length)) {
          content.innerHTML = '';
          content.appendChild(emptyState('За этот месяц отметок нет', 'Выберите другой месяц или сделайте первую ежедневную отметку.'));
          content.appendChild(legend());
          return;
        }
        renderMonthGrid(data);
      } else {
        const year = Number(current.slice(0, 4));
        const requests = [];
        for (let m = 1; m <= 12; m++) {
          const monthStrVal = `${year}-${String(m).padStart(2, '0')}`;
          requests.push(
            api(`/marks/calendar${qs({ month: monthStrVal, clientId: opts.clientId || null })}`)
              .catch(() => ({ days: {} }))
          );
        }
        const results = await Promise.all(requests);
        if (mySeq !== seq) return;
        buildToolbar('');

        const cells = results.map((data, idx) => {
          const summary = { done: 0, partial: 0, missed: 0, total: 0 };
          for (const key of Object.keys(data.days || {})) {
            const d = data.days[key];
            summary.done += Number(d.done) || 0;
            summary.partial += Number(d.partial) || 0;
            summary.missed += Number(d.missed) || 0;
            summary.total += Number(d.total) || 0;
          }
          const pct = summary.total
            ? Math.round(((summary.done + 0.5 * summary.partial) / summary.total) * 100)
            : null;
          return el('div', {
            class: 'month-item',
            onClick: () => {
              mode = 'month';
              current = `${year}-${String(idx + 1).padStart(2, '0')}`;
              draw();
            }
          },
            el('div', { class: 'm-name', text: MONTHS_NOM[idx] }),
            el('div', { class: 'm-pct', text: pct === null ? '—' : `${pct}%` }),
            el('div', { class: 'm-sub', text: summary.total ? `отметок: ${summary.total} · пропусков: ${summary.missed}` : 'нет данных' })
          );
        });

        content.innerHTML = '';
        content.appendChild(el('div', { class: 'month-list' }, cells));
        content.appendChild(legend());
      }
    } catch (err) {
      if (mySeq !== seq) return;
      content.innerHTML = '';
      content.appendChild(errorBox(err.message || 'Не удалось загрузить календарь'));
    }
  }

  draw();
  return root;
}

/** Страница «Календарь». */
export async function calendarPage() {
  return el('div', { class: 'page' },
    el('div', { class: 'page-head' },
      el('div', { class: 'page-titles' },
        el('h1', { class: 'page-title', text: 'Календарь выполнения' }),
        el('p', { class: 'page-sub', text: 'Цвет дня показывает статус отметок. Нажмите на день, чтобы увидеть сводку.' })
      )
    ),
    calendarBlock({})
  );
}
