/**
 * views/achievements.js — полученные награды за серии 7/14/30/100 дней.
 */

import { api } from '../api.js';
import { el, spinner, emptyState, errorBox, fmtDate, plural } from '../ui.js';
import { rerender } from '../app.js';

const LEVELS = ['7', '14', '30', '100'];

export async function achievementsPage() {
  const page = el('div', { class: 'page' });
  page.appendChild(el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: 'Достижения' }),
      el('p', { class: 'page-sub', text: 'Значки выдаются за последовательное выполнение привычки: 7, 14, 30 и 100 дней подряд. Частичное выполнение сохраняет серию.' })
    ),
    el('div', { class: 'page-actions' },
      el('a', { class: 'btn btn-secondary', href: '#/habits', text: 'Мои привычки' })
    )
  ));

  const content = el('div', {});
  page.appendChild(content);
  content.appendChild(spinner('Загрузка достижений…'));

  try {
    const [achData, habitsData] = await Promise.all([
      api('/achievements'),
      api('/habits').catch(() => ({ habits: [] }))
    ]);

    const items = achData.items || [];
    const habits = habitsData.habits || [];

    const byHabit = new Map();
    const ensure = (id, name) => {
      if (!byHabit.has(id)) {
        byHabit.set(id, { habitId: id, habitName: name || 'Привычка', earned: {} });
      } else if (name && byHabit.get(id).habitName === 'Привычка') {
        byHabit.get(id).habitName = name;
      }
      return byHabit.get(id);
    };

    for (const habit of habits) ensure(habit.id, habit.name);
    for (const item of items) {
      const group = ensure(item.habitId, item.habitName);
      group.earned[item.type] = item.createdAt;
    }

    content.innerHTML = '';

    if (!byHabit.size) {
      content.appendChild(emptyState(
        'Достижений пока нет',
        'Держите серию: 7 дней — первый значок, дальше 14, 30 и 100 дней.'
      ));
      return page;
    }

    const grid = el('div', { class: 'ach-grid' });
    const groups = [...byHabit.values()].sort((a, b) => Object.keys(b.earned).length - Object.keys(a.earned).length);

    for (const group of groups) {
      const badges = LEVELS.map((level) => {
        const date = group.earned[level];
        return el('div', {
          class: `ach-badge ${date ? '' : 'dim'}`.trim(),
          title: date
            ? `${group.habitName}: серия ${level} дней — ${fmtDate(date, { year: true })}`
            : `${group.habitName}: серия ${level} дней пока не достигнута`
        },
          el('span', { class: 'ach-days', text: level }),
          el('span', { class: 'ach-unit', text: 'дней' })
        );
      });

      const dates = LEVELS
        .filter((level) => group.earned[level])
        .map((level) => `${level} дн. — ${fmtDate(group.earned[level])}`);

      grid.appendChild(el('div', { class: 'ach-habit' },
        el('div', { class: 'ach-habit-name', text: group.habitName }),
        el('div', { class: 'ach-row' }, badges),
        el('div', {
          class: 'ach-date',
          text: dates.length
            ? `Получено: ${dates.join(' · ')}`
            : 'Пока ни одного значка — начните выполнять серию.'
        })
      ));
    }

    content.appendChild(grid);
    content.appendChild(el('p', { class: 'muted', text: 'Сравнения и рейтинги между клиентами не предусмотрены — достижения личные.' }));
  } catch (err) {
    content.innerHTML = '';
    content.appendChild(errorBox(err.message || 'Не удалось загрузить достижения'));
  }

  return page;
}
