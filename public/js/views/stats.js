/**
 * views/stats.js — статистика: общие показатели, таблица по привычкам,
 * мини-график по дням, экспорт в PDF/Excel.
 */

import { api, qs, download, todayStr } from '../api.js';
import {
  el, spinner, emptyState, errorBox, badge, priorityBadge,
  fmtDate, plural, deltaBadge, metaItem, priorityMeta
} from '../ui.js';
import { isCoach, rerender } from '../app.js';

function rangeDefault() {
  return { from: todayStr(-29), to: todayStr() };
}

/**
 * statsPanel({ clientId, from, to }) — блок статистики с выбором периода
 * и кнопками экспорта. Используется и на странице «Статистика», и в профиле клиента.
 */
export function statsPanel(opts = {}) {
  const clientId = opts.clientId || null;
  let from = opts.from || rangeDefault().from;
  let to = opts.to || rangeDefault().to;

  const root = el('div', { class: 'page' });

  const fromInput = el('input', { type: 'date', class: 'input', value: from });
  const toInput = el('input', { type: 'date', class: 'input', value: to });
  const applyBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Применить' });
  const exportPdf = el('button', { class: 'btn btn-secondary btn-sm', type: 'button', text: 'Скачать PDF' });
  const exportExcel = el('button', { class: 'btn btn-secondary btn-sm', type: 'button', text: 'Скачать Excel' });

  const controls = el('div', { class: 'card row' },
    el('span', { class: 'field-label', text: 'Период:' }),
    el('div', { class: 'field', style: { margin: 0, minWidth: '150px' } },
      el('span', { class: 'field-label', text: 'с' }), fromInput),
    el('div', { class: 'field', style: { margin: 0, minWidth: '150px' } },
      el('span', { class: 'field-label', text: 'по' }), toInput),
    applyBtn,
    el('span', { class: 'spacer', style: { flex: 1 } }),
    exportPdf,
    exportExcel
  );

  const body = el('div', { class: 'grid' });

  function exportUrl(format) {
    return `/api/stats/export${qs({
      format,
      clientId: clientId || null,
      from,
      to
    })}`;
  }

  exportPdf.addEventListener('click', () => download(exportUrl('pdf')));
  exportExcel.addEventListener('click', () => download(exportUrl('excel')));

  applyBtn.addEventListener('click', () => {
    if (!fromInput.value || !toInput.value) { toastRange(); return; }
    if (fromInput.value > toInput.value) { toastRange(true); return; }
    from = fromInput.value;
    to = toInput.value;
    load();
  });

  function toastRange(inverted) {
    // Простая валидация периода без отдельного toast-импорта
    applyBtn.title = inverted ? 'Дата «с» позже даты «по»' : 'Укажите обе даты';
    setTimeout(() => { applyBtn.title = ''; }, 2500);
  }

  function renderStats(stats) {
    const overall = stats.overall || {};
    const days = stats.days || {};
    const habitRows = stats.habits || [];

    const tiles = el('div', { class: 'grid grid-4' },
      el('div', { class: 'tile accent' },
        el('span', { class: 'tile-label', text: 'Общий процент выполнения' }),
        el('span', { class: 'tile-value', text: `${Math.round(Number(overall.percent) || 0)}%` }),
        el('span', { class: 'tile-hint', text: `${fmtDate(stats.range.from)} — ${fmtDate(stats.range.to, { year: true })}` })
      ),
      metaItem('Полные выполнения', String(overall.done || 0), 'g-done'),
      metaItem('Частичные выполнения', String(overall.partial || 0)),
      metaItem('Пропуски', String(overall.missed || 0), 'g-none'),
      metaItem('Текущая серия', `${overall.currentStreak || 0} ${plural(overall.currentStreak, 'день', 'дня', 'дней')}`),
      metaItem('Максимальная серия', `${overall.maxStreak || 0} ${plural(overall.maxStreak, 'день', 'дня', 'дней')}`),
      metaItem('Активных привычек', String(overall.activeHabits || 0)),
      metaItem('Дней в периоде', String(Object.keys(days).length))
    );

    /* --- Мини-график по дням --- */
    const dayKeys = Object.keys(days).sort();
    let chart = null;
    if (dayKeys.length) {
      const bars = dayKeys.map((key) => {
        const d = days[key];
        const total = Number(d.total) || 0;
        const pct = total ? ((Number(d.done) || 0) + 0.5 * (Number(d.partial) || 0)) / total * 100 : 0;
        const cls = !total ? 'b-empty'
          : Number(d.missed) > 0 ? 'b-none'
            : Number(d.partial) > 0 ? 'b-partial' : '';
        const bar = el('div', {
          class: `bar ${cls}`.trim(),
          style: { height: `${Math.max(4, Math.min(100, pct))}%` },
          title: `${fmtDate(key, { year: true })}: ${d.done} выполнено, ${d.partial} частично, ${d.missed} пропущено`
        });
        return el('div', { class: 'bar-col' },
          bar,
          el('span', { class: 'bar-label', text: key.slice(8) })
        );
      });

      chart = el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('h2', { class: 'card-title', text: 'Выполнение по дням' }),
          el('span', { class: 'card-sub right', text: `${dayKeys.length} ${plural(dayKeys.length, 'день', 'дня', 'дней')}` })
        ),
        el('div', { class: 'bar-chart' }, bars)
      );
    }

    /* --- Таблица по привычкам --- */
    const tableCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Статистика по привычкам' }))
    );

    if (!habitRows.length) {
      tableCard.appendChild(emptyState('Нет данных по привычкам за выбранный период', 'Измените период или добавьте привычки.'));
    } else {
      const table = el('table', { class: 'table' },
        el('thead', {},
          el('tr', {},
            el('th', { text: 'Привычка' }),
            el('th', { text: 'Приоритет' }),
            el('th', { class: 'num', text: '%' }),
            el('th', { class: 'num', text: 'Выполнено' }),
            el('th', { class: 'num', text: 'Частично' }),
            el('th', { class: 'num', text: 'Пропуски' }),
            el('th', { class: 'num', text: 'Серия' }),
            el('th', { class: 'num', text: 'Макс.' }),
            el('th', { class: 'num', text: 'Неделя' }),
            el('th', { class: 'num', text: 'Месяц' })
          )
        ),
        el('tbody', {},
          habitRows.map((h) => el('tr', {},
            el('td', {}, el('a', { href: `#/habit/${h.habitId}`, text: h.name })),
            el('td', {}, priorityBadge(h.priority)),
            el('td', { class: 'num' }, el('strong', { text: `${Math.round(Number(h.percent) || 0)}%` })),
            el('td', { class: 'num', text: String(h.done || 0) }),
            el('td', { class: 'num', text: String(h.partial || 0) }),
            el('td', { class: 'num', text: String(h.missed || 0) }),
            el('td', { class: 'num', text: String(h.currentStreak || 0) }),
            el('td', { class: 'num', text: String(h.maxStreak || 0) }),
            el('td', { class: 'num' }, deltaBadge(h.weekPercent, h.prevWeekPercent)),
            el('td', { class: 'num' }, deltaBadge(h.monthPercent, h.prevMonthPercent))
          ))
        )
      );
      tableCard.appendChild(el('div', { class: 'table-wrap' }, table));
    }

    body.innerHTML = '';
    body.append(tiles, chart, tableCard);
  }

  async function load() {
    body.innerHTML = '';
    body.appendChild(spinner('Загрузка статистики…'));
    try {
      const stats = await api(`/stats${qs({ clientId, from, to })}`);
      body.innerHTML = '';
      renderStats(stats);
    } catch (err) {
      body.innerHTML = '';
      body.appendChild(errorBox(err.message || 'Не удалось загрузить статистику'));
    }
  }

  root.append(controls, body);
  load();
  return root;
}

/** Страница «Статистика». */
export async function statsPage(ctx) {
  const clientId = (ctx.query && ctx.query.get('clientId')) || null;
  const from = (ctx.query && ctx.query.get('from')) || rangeDefault().from;
  const to = (ctx.query && ctx.query.get('to')) || rangeDefault().to;

  return el('div', { class: 'page' },
    el('div', { class: 'page-head' },
      el('div', { class: 'page-titles' },
        el('h1', { class: 'page-title', text: 'Статистика' }),
        el('p', { class: 'page-sub', text: 'Процент выполнения, серии и динамика за неделю и месяц в сравнении с прошлым периодом.' })
      ),
      el('div', { class: 'page-actions' },
        el('a', { class: 'btn btn-secondary', href: '#/calendar', text: 'Календарь' }),
        el('a', { class: 'btn btn-secondary', href: '#/habits', text: 'Мои привычки' })
      )
    ),
    statsPanel({ clientId, from, to })
  );
}
