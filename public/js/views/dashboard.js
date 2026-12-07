/**
 * views/dashboard.js — главная панель клиента и главная панель коуча.
 */

import { api, qs, todayStr } from '../api.js';
import {
  el, toast, spinner, emptyState, errorBox, badge, fmtDate, fmtWeekday,
  plural, metaItem, statusBadge, activityMeta, fmtDateTime, ratingMeta
} from '../ui.js';
import { state, isCoach, rerender, navigate, markNotificationsRead } from '../app.js';
import { habitCard, sortHabits, proposeHabitModal, proposalList, approveHabit } from './habits.js';
import { clientCard } from './clients.js';
import { demoSeedButton } from './demo.js';

/* ============================== Клиент ============================== */

export async function clientDashboardPage(ctx) {
  let data;
  try {
    data = await api('/dashboard/client');
  } catch (err) {
    return el('div', { class: 'page' }, errorBox(err.message || 'Не удалось загрузить главную страницу'));
  }

  const onChanged = () => rerender();
  const habits = sortHabits(data.habits || []);
  const checkpoints = (data.checkpoints || []).slice()
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  const achievements = data.achievements || [];
  const pendingProposals = data.pendingProposals || [];

  const page = el('div', { class: 'page' });

  /* --- Приветствие --- */
  page.appendChild(el('section', { class: 'hero card' },
    el('span', { class: 'hero-date', text: fmtWeekday() }),
    el('h1', { text: data.greeting || 'Добрый день!' }),
    data.motivation ? el('p', { class: 'hero-motivation', text: data.motivation }) : null,
    el('div', { class: 'hero-meta' },
      el('span', { class: 'hero-chip', text: `${fmtDate(data.date || todayStr(), { year: true })}` }),
      el('span', { class: 'hero-chip', text: `${habits.length} ${plural(habits.length, 'привычка', 'привычки', 'привычек')} сегодня` }),
      data.unread > 0
        ? el('a', {
          class: 'hero-chip', href: '#/notifications',
          text: `🔔 ${data.unread} ${plural(data.unread, 'новое уведомление', 'новых уведомления', 'новых уведомлений')}`
        })
        : el('span', { class: 'hero-chip', text: 'Нет новых уведомлений' })
    )
  ));

  /* --- Согласования --- */
  if (pendingProposals.length) {
    page.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { class: 'card-title', text: 'Требуют вашего решения' }),
        badge(pendingProposals.length, 'st-pending')
      ),
      proposalList(pendingProposals, { onChanged })
    ));
  }

  /* --- Привычки --- */
  const habitsSection = el('div', { class: 'page' });
  habitsSection.appendChild(el('div', { class: 'section-title' },
    el('h2', { text: 'Привычки на сегодня' }),
    el('div', { class: 'card-actions' },
      el('button', {
        class: 'btn btn-primary btn-sm', type: 'button', text: 'Предложить привычку',
        onClick: () => proposeHabitModal({ onDone: onChanged })
      })
    )
  ));

  if (!habits.length) {
    habitsSection.appendChild(emptyState(
      'Активных привычек пока нет',
      'Нажмите «Предложить привычку» — коуч согласует её, и она появится в этом списке.'
    ));
  } else {
    const grid = el('div', { class: 'grid grid-2' });
    for (const habit of habits) grid.appendChild(habitCard(habit, { onChanged }));
    habitsSection.appendChild(grid);
  }
  page.appendChild(habitsSection);

  /* --- Контрольные точки и достижения --- */
  const lower = el('div', { class: 'grid grid-2' });

  const cpCard = el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Ближайшие контрольные точки' }))
  );
  if (!checkpoints.length) {
    cpCard.appendChild(emptyState('Контрольных точек нет', 'Промежуточные цели добавляют коуч или вы.'));
  } else {
    const list = el('div', { class: 'grid', style: { gap: '8px' } });
    for (const cp of checkpoints.slice(0, 4)) {
      list.appendChild(el('div', { class: 'cp-item' },
        el('div', { class: 'cp-body' },
          el('div', { class: 'cp-name', text: cp.name }),
          el('div', { class: 'cp-meta', text: `Срок: ${fmtDate(cp.dueDate, { year: true })}` }),
          el('div', { class: 'cp-meta muted', text: `Цель: ${cp.goalValue !== null && cp.goalValue !== undefined ? cp.goalValue : '—'}${cp.unit ? ' ' + cp.unit : ''}` })
        ),
        badge(cp.status === 'done' ? 'Выполнена' : cp.status === 'overdue' ? 'Просрочена' : cp.status === 'pending' ? 'Ожидает согласования' : 'Ожидает выполнения',
          cp.status === 'done' ? 'st-active' : cp.status === 'overdue' ? 'st-rejected' : 'st-pending')
      ));
    }
    cpCard.appendChild(list);
    cpCard.appendChild(el('div', { class: 'card-foot' },
      el('a', { class: 'btn btn-secondary btn-sm', href: '#/habits', text: 'Все в карточках привычек →' })
    ));
  }
  lower.appendChild(cpCard);

  const achCard = el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Достижения' }))
  );
  if (!achievements.length) {
    achCard.appendChild(emptyState('Значков пока нет', 'Серии в 7, 14, 30 и 100 дней принесут первые награды.'));
  } else {
    achCard.appendChild(el('div', { class: 'ach-row' },
      achievements.slice(0, 8).map((a) => el('div', { class: 'ach-badge', title: `${a.habitName || ''} · ${fmtDate(a.createdAt, { year: true })}` },
        el('span', { class: 'ach-days', text: a.type }),
        el('span', { class: 'ach-unit', text: 'дней' })
      ))
    ));
    achCard.appendChild(el('div', { class: 'card-foot' },
      el('a', { class: 'btn btn-secondary btn-sm', href: '#/achievements', text: 'Все достижения →' })
    ));
  }
  lower.appendChild(achCard);

  page.appendChild(lower);
  return page;
}

/* ============================== Коуч ============================== */

export async function coachDashboardPage() {
  let data;
  try {
    data = await api('/dashboard/coach');
  } catch (err) {
    return el('div', { class: 'page' }, errorBox(err.message || 'Не удалось загрузить главную страницу'));
  }

  const onChanged = () => rerender();
  const proposals = data.proposals || [];
  const newHabits = data.newHabits || [];
  const pendingCps = data.pendingCheckpoints || [];
  const clients = data.clients || [];
  const recent = data.recent || [];
  const pendingCount = Number.isFinite(data.proposalsCount)
    ? data.proposalsCount
    : proposals.length + newHabits.length + pendingCps.length;

  const page = el('div', { class: 'page' });

  page.appendChild(el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: `Добрый день, ${state.user ? state.user.name : ''}` }),
      el('p', { class: 'page-sub', text: fmtWeekday() })
    ),
    el('div', { class: 'page-actions' },
      el('a', { class: 'btn btn-primary', href: '#/clients', text: 'Мои клиенты' })
    )
  ));

  /* --- Показатели --- */
  page.appendChild(el('div', { class: 'grid grid-4' },
    el('a', { class: 'tile accent', href: '#/clients' },
      el('span', { class: 'tile-label', text: 'Активных клиентов' }),
      el('span', { class: 'tile-value', text: String(data.clientsCount || 0) })
    ),
    el('div', { class: 'tile teal' },
      el('span', { class: 'tile-label', text: 'Средний % выполнения' }),
      el('span', { class: 'tile-value', text: `${Math.round(Number(data.avgPercent) || 0)}%` }),
      el('span', { class: 'tile-hint', text: 'по всем клиентам' })
    ),
    el('div', { class: 'tile' },
      el('span', { class: 'tile-label', text: 'Высокая активность' }),
      el('span', { class: 'tile-value', text: String(data.highActivity || 0) }),
      el('span', { class: 'tile-hint', text: 'клиентов вовлечены' })
    ),
    el('div', { class: 'tile' },
      el('span', { class: 'tile-label', text: 'Снижение активности' }),
      el('span', { class: 'tile-value', text: String(data.lowActivity || 0) }),
      el('span', { class: 'tile-hint', text: 'требуют внимания' })
    ),
    el('a', { class: 'tile', href: '#/chat' },
      el('span', { class: 'tile-label', text: 'Непрочитанных сообщений' }),
      el('span', { class: 'tile-value', text: String(data.unreadMessages || 0) })
    ),
    el('div', { class: 'tile' },
      el('span', { class: 'tile-label', text: 'Новые предложения и согласования' }),
      el('span', { class: 'tile-value', text: String(pendingCount) }),
      pendingCount ? el('span', { class: 'tile-hint', text: 'см. ниже' }) : el('span', { class: 'tile-hint', text: 'всё согласовано' })
    )
  ));

  /* --- Предложения (согласования) --- */
  if (pendingCount) {
    const body = [];
    if (proposals.length) body.push(proposalList(proposals, { onChanged }));
    if (newHabits.length) {
      body.push(el('div', { class: 'section-title' },
        el('h3', { text: 'Предложенные привычки' })));
      body.push(el('div', { class: 'grid', style: { gap: '10px' } },
        newHabits.map((h) => el('div', { class: 'cp-item' },
          el('div', { class: 'cp-body' },
            el('div', { class: 'cp-name' }, h.name, ' ', badge('Ожидает согласования', 'st-pending')),
            el('div', { class: 'cp-meta', text: `Клиент: ${h.clientName || ''}` }),
            el('div', { class: 'cp-meta muted', text: `Предложена ${fmtDateTime(h.createdAt)}` })
          ),
          el('div', { class: 'cp-actions' },
            el('button', {
              class: 'btn btn-success btn-sm', type: 'button', text: 'Одобрить',
              onClick: approveHabit({ id: h.id, name: h.name }, onChanged)
            }),
            el('a', { class: 'btn btn-secondary btn-sm', href: `#/habit/${h.id}`, text: 'Подробнее' })
          )
        ))
      ));
    }
    if (pendingCps.length) {
      body.push(el('div', { class: 'section-title' },
        el('h3', { text: 'Контрольные точки на согласовании' })));
      body.push(el('div', { class: 'grid', style: { gap: '10px' } },
        pendingCps.map((cp) => el('div', { class: 'cp-item' },
          el('div', { class: 'cp-body' },
            el('div', { class: 'cp-name' }, cp.name, ' ', badge('Ожидает согласования', 'st-pending')),
            el('div', { class: 'cp-meta', text: `Привычка: ${cp.habitName || ''} · Клиент: ${cp.clientName || ''}` }),
            el('div', { class: 'cp-meta', text: `Срок: ${fmtDate(cp.dueDate, { year: true })}` }),
            el('div', { class: 'cp-meta muted', text: `Предложил клиент · ${fmtDateTime(cp.createdAt)}` })
          ),
          el('div', { class: 'cp-actions' },
            el('button', {
              class: 'btn btn-success btn-sm', type: 'button', text: 'Согласовать',
              onClick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  await api(`/checkpoints/${cp.id}/approve`, { method: 'POST' });
                  toast('Контрольная точка согласована', 'success');
                  onChanged();
                } catch (err) { toast(err.message || 'Ошибка', 'error'); }
              }
            }),
            el('button', {
              class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Отклонить',
              onClick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  await api(`/checkpoints/${cp.id}/reject`, { method: 'POST', body: {} });
                  toast('Контрольная точка отклонена', 'success');
                  onChanged();
                } catch (err) { toast(err.message || 'Ошибка', 'error'); }
              }
            })
          )
        ))
      ));
    }
    page.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { class: 'card-title', text: 'Предложения и запросы на согласование' }),
        badge(pendingCount, 'st-pending')
      ),
      ...body
    ));
  }

  /* --- Клиенты --- */
  page.appendChild(el('div', { class: 'section-title' },
    el('h2', { text: 'Клиенты' }),
    el('a', { class: 'btn btn-ghost btn-sm right', href: '#/clients', text: 'Все клиенты →' })
  ));

  if (!clients.length) {
    const emptyBlock = el('div', {},
      emptyState('Клиентов пока нет',
        'Добавьте клиента в разделе «Мои клиенты» — он получит приглашение по email.'));
    const seedBtn = demoSeedButton({ onDone: onChanged });
    if (seedBtn) {
      emptyBlock.appendChild(el('div', {
        class: 'demo-seed-row', style: { textAlign: 'center', marginTop: '12px' }
      }, seedBtn));
    }
    page.appendChild(emptyBlock);
  } else {
    const grid = el('div', { class: 'grid grid-3' });
    for (const client of clients.slice(0, 9)) grid.appendChild(clientCard(client));
    page.appendChild(grid);
  }

  /* --- Последние уведомления --- */
  if (recent.length) {
    const notifCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { class: 'card-title', text: 'Последние уведомления' }),
        el('button', {
          class: 'btn btn-ghost btn-sm right', type: 'button', text: 'Отметить все прочитанными',
          onClick: async () => {
            await markNotificationsRead(null);
            toast('Все уведомления прочитаны', 'success');
            rerender();
          }
        })
      )
    );
    const list = el('div', { class: 'grid', style: { gap: '8px' } });
    for (const item of recent) {
      list.appendChild(el('a', {
        class: `notif-item ${item.readAt ? '' : 'unread'}`.trim(),
        href: item.link || '#/notifications',
        onClick: () => { if (!item.readAt) markNotificationsRead([item.id]); }
      },
        el('span', { class: 'notif-icon', text: '🔔' }),
        el('div', { class: 'notif-body' },
          el('div', { class: 'notif-title', text: item.title || '' }),
          item.body ? el('div', { class: 'notif-text', text: item.body }) : null
        ),
        el('span', { class: 'notif-date', text: fmtDateTime(item.createdAt) })
      ));
    }
    notifCard.appendChild(list);
    page.appendChild(notifCard);
  }

  return page;
}
