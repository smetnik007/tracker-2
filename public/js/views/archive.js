/**
 * views/archive.js — архивные привычки: история и статистика сохранены,
 * восстановление доступно коучу.
 */

import { api, qs } from '../api.js';
import { el, toast, spinner, emptyState, errorBox, badge, fmtDate, plural, metaItem, priorityBadge } from '../ui.js';
import { state, isCoach, rerender } from '../app.js';

export async function archivePage(ctx) {
  const clientId = (ctx.query && ctx.query.get('clientId')) || null;
  const coach = isCoach();

  const page = el('div', { class: 'page' });
  page.appendChild(el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: 'Архив' }),
      el('p', { class: 'page-sub', text: 'Архивные привычки не участвуют в напоминаниях и расчёте серий, но вся история и статистика сохранены.' })
    ),
    el('div', { class: 'page-actions' },
      el('a', { class: 'btn btn-secondary', href: '#/habits', text: 'Активные привычки' })
    )
  ));

  const content = el('div', {});
  page.appendChild(content);
  content.appendChild(spinner('Загрузка архива…'));

  if (coach && !clientId) {
    content.innerHTML = '';
    content.appendChild(emptyState(
      'Укажите клиента',
      'Откройте архив из профиля клиента: #/client/ID → вкладка «Привычки», либо добавьте параметр ?clientId=.'
    ));
    return page;
  }

  try {
    const data = await api(`/habits${qs({ clientId })}`);
    const archived = (data.habits || []).filter((h) => h.status === 'archived');

    content.innerHTML = '';

    if (!archived.length) {
      content.appendChild(emptyState('Архив пуст', 'Здесь появятся привычки, отправленные в архив. Их всегда можно восстановить.'));
      return page;
    }

    const grid = el('div', { class: 'grid grid-2' });
    for (const habit of archived) {
      const card = el('article', { class: 'card habit-card archived' },
        el('div', { class: 'card-head' },
          el('div', { class: 'habit-title-row' },
            el('a', { class: 'card-title', href: `#/habit/${habit.id}`, text: habit.name }),
            priorityBadge(habit.priority),
            badge('В архиве', 'st-archived')
          )
        ),
        habit.description ? el('p', { class: 'habit-desc', text: habit.description }) : null,
        el('div', { class: 'meta-grid' },
          metaItem('Период', `${fmtDate(habit.startDate)} — ${fmtDate(habit.endDate, { year: true })}`),
          metaItem('Выполнение', `${Math.round(Number(habit.percent) || 0)}%`),
          metaItem('Макс. серия', `${Number(habit.maxStreak) || 0} ${plural(habit.maxStreak, 'день', 'дня', 'дней')}`),
          metaItem('Статус на момент архива', habit.status === 'archived' ? 'Архивная' : '—')
        ),
        el('div', { class: 'card-foot' },
          el('a', { class: 'btn btn-secondary btn-sm', href: `#/habit/${habit.id}`, text: 'История и статистика →' }),
          coach
            ? el('button', {
              class: 'btn btn-primary btn-sm', type: 'button', text: 'Восстановить',
              onClick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  await api(`/habits/${habit.id}/restore`, { method: 'POST' });
                  toast('Привычка восстановлена', 'success');
                  rerender();
                } catch (err) {
                  toast(err.message || 'Не удалось восстановить', 'error');
                  e.currentTarget.disabled = false;
                }
              }
            })
            : el('span', { class: 'muted', text: 'Восстановление выполняет коуч' })
        )
      );
      grid.appendChild(card);
    }

    content.appendChild(grid);
  } catch (err) {
    content.innerHTML = '';
    content.appendChild(errorBox(err.message || 'Не удалось загрузить архив'));
  }

  return page;
}
