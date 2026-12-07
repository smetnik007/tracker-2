/**
 * views/notifications.js — центр уведомлений: история, прочтение,
 * переход по ссылке уведомления.
 */

import { api } from '../api.js';
import { el, toast, spinner, emptyState, errorBox, badge, fmtDateTime, plural } from '../ui.js';
import { state, rerender, markNotificationsRead, navigate } from '../app.js';

const ICONS = {
  message: '✉',
  achievement: '★',
  proposal: 'ℹ',
  reminder: '⏰',
  feedback: '💬',
  habit: '✓',
  checkpoint: '◎',
  system: '⚙'
};

function iconFor(type) {
  return ICONS[type] || '🔔';
}

function notifItem(item) {
  const node = el('a', {
    class: `notif-item ${item.readAt ? '' : 'unread'}`.trim(),
    href: item.link || '#/notifications'
  },
    el('span', { class: 'notif-icon', text: iconFor(item.type) }),
    el('div', { class: 'notif-body' },
      el('div', { class: 'notif-title' },
        item.title || 'Уведомление',
        !item.readAt ? badge('Новое', 'st-await') : null
      ),
      item.body ? el('div', { class: 'notif-text', text: item.body }) : null
    ),
    el('span', { class: 'notif-date', text: fmtDateTime(item.createdAt) })
  );
  node.addEventListener('click', () => {
    if (!item.readAt) markNotificationsRead([item.id]);
    if (item.link) {
      // allow default anchor navigation for hash-links
    }
  });
  return node;
}

export async function notificationsPage() {
  const page = el('div', { class: 'page' });
  const listWrap = el('div', {});

  const markAllBtn = el('button', {
    class: 'btn btn-secondary btn-sm', type: 'button', text: 'Отметить все прочитанными',
    onClick: async () => {
      markAllBtn.disabled = true;
      await markNotificationsRead(null);
      toast('Все уведомления прочитаны', 'success');
      load();
    }
  });

  page.appendChild(el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: 'Уведомления' }),
      el('p', { class: 'page-sub', text: 'Все события системы в одном месте. Клик по уведомлению открывает связанный объект.' })
    ),
    el('div', { class: 'page-actions' }, markAllBtn)
  ));
  page.appendChild(listWrap);

  async function load() {
    listWrap.innerHTML = '';
    listWrap.appendChild(spinner('Загрузка уведомлений…'));
    try {
      const data = await api('/notifications');
      const items = data.items || [];
      state.unread = Number(data.unread) || 0;
      listWrap.innerHTML = '';

      if (!items.length) {
        listWrap.appendChild(emptyState('Уведомлений пока нет', 'Здесь появятся напоминания о отметках, сообщения коуча, решения по предложениям и достижения.'));
        return;
      }

      listWrap.appendChild(el('div', { class: 'row', style: { marginBottom: '4px' } },
        el('span', { class: 'muted', text: `${items.length} ${plural(items.length, 'уведомление', 'уведомления', 'уведомлений')} · непрочитанных: ${state.unread}` })
      ));

      const list = el('div', { class: 'grid', style: { gap: '8px' } });
      for (const item of items) list.appendChild(notifItem(item));
      listWrap.appendChild(list);
    } catch (err) {
      listWrap.innerHTML = '';
      listWrap.appendChild(errorBox(err.message || 'Не удалось загрузить уведомления'));
    }
  }

  await load();
  return page;
}
