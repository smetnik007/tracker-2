/**
 * views/clients.js — список клиентов (коуч), профиль клиента с вкладками:
 * привычки, статистика, календарь, контрольные точки, обратная связь.
 */

import { api, qs, download, todayStr } from '../api.js';
import {
  el, toast, modal, confirmDialog, spinner, emptyState, errorBox, badge,
  activityMeta, fmtDate, fmtDateTime, plural, field, debounce, statusBadge, statusMeta
} from '../ui.js';
import { state, isCoach, rerender, navigate } from '../app.js';
import { habitCard, sortHabits, proposeHabitModal, checkpointsBlock } from './habits.js';
import { statsPanel } from './stats.js';
import { calendarBlock } from './calendar.js';
import { demoSeedButton } from './demo.js';

const ACTIVITY_ICON = { high: '●', normal: '●', low: '●' };

/* ============================== Карточка клиента ============================== */

export function clientCard(client) {
  const act = activityMeta(client.activity);
  const last = client.lastActivity ? fmtDate(client.lastActivity, { year: true }) : 'нет данных';

  return el('a', { class: 'card client-card', href: `#/client/${client.id}` },
    el('div', { class: 'client-top' },
      el('div', {},
        el('div', { class: 'client-name', text: client.name }),
        el('div', { class: 'client-email', text: client.email || '' })
      ),
      el('span', { class: `activity ${act.cls} right`, text: `${ACTIVITY_ICON[client.activity] || '●'} ${act.label}` })
    ),
    el('div', { class: 'meta-grid' },
      el('div', { class: 'meta' },
        el('span', { class: 'meta-label', text: 'Общий %' }),
        el('span', { class: 'meta-value', text: `${Math.round(Number(client.percent) || 0)}%` })
      ),
      el('div', { class: 'meta' },
        el('span', { class: 'meta-label', text: 'Текущая серия' }),
        el('span', { class: 'meta-value', text: `${Number(client.currentStreak) || 0} ${plural(client.currentStreak, 'день', 'дня', 'дней')}` })
      ),
      el('div', { class: 'meta' },
        el('span', { class: 'meta-label', text: 'Пропуски' }),
        el('span', { class: 'meta-value g-none', text: String(client.missed || 0) })
      ),
      el('div', { class: 'meta' },
        el('span', { class: 'meta-label', text: 'Активных привычек' }),
        el('span', { class: 'meta-value', text: String(client.activeHabits || 0) })
      )
    ),
    el('div', { class: 'muted', text: `Последняя активность: ${last}` }),
    client.warning
      ? el('div', { class: 'client-warning', text: `⚠ ${client.warning}` })
      : null
  );
}

/* ============================== Список клиентов ============================== */

export async function clientsPage() {
  const page = el('div', { class: 'page' });

  const listWrap = el('div', {});
  const invitesWrap = el('div', {});

  const searchInput = el('input', {
    type: 'search',
    class: 'input search-input',
    placeholder: 'Поиск по имени клиента…'
  });

  const pageHead = el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: 'Мои клиенты' }),
      el('p', { class: 'page-sub', text: 'Поиск выполняется по мере ввода. Выбор клиента открывает профиль.' })
    ),
    el('div', { class: 'page-actions' },
      searchInput,
      el('button', {
        class: 'btn btn-primary', type: 'button', text: '+ Добавить клиента',
        onClick: () => addClientModal()
      })
    )
  );

  async function loadList(query) {
    listWrap.innerHTML = '';
    listWrap.appendChild(spinner('Загрузка клиентов…'));
    try {
      const data = await api(`/clients${qs({ q: query || undefined })}`);
      const clients = data.clients || [];
      listWrap.innerHTML = '';
      if (!clients.length) {
        const emptyBlock = el('div', {}, emptyState(
          query ? 'Клиенты не найдены' : 'Клиентов пока нет',
          query ? 'Попробуйте изменить запрос.' : 'Нажмите «Добавить клиента», чтобы отправить приглашение по email.'
        ));
        const seedBtn = !query ? demoSeedButton({ onDone: () => loadList(query) }) : null;
        if (seedBtn) {
          emptyBlock.appendChild(el('div', {
            class: 'demo-seed-row', style: { textAlign: 'center', marginTop: '12px' }
          }, seedBtn));
        }
        listWrap.appendChild(emptyBlock);
        return;
      }
      const grid = el('div', { class: 'grid grid-3' });
      for (const client of clients) grid.appendChild(clientCard(client));
      listWrap.appendChild(grid);
    } catch (err) {
      listWrap.innerHTML = '';
      listWrap.appendChild(errorBox(err.message || 'Не удалось загрузить клиентов'));
    }
  }

  const onSearch = debounce(() => loadList(searchInput.value.trim()), 300);
  searchInput.addEventListener('input', onSearch);

  async function loadInvites() {
    try {
      const data = await api('/auth/invites');
      const invites = (data.invites || []).filter((i) => !i.usedAt);
      if (!invites.length) return;
      invitesWrap.innerHTML = '';
      const card = el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('h2', { class: 'card-title', text: 'Ожидают активации' }),
          badge(invites.length, 'st-pending')
        )
      );
      const grid = el('div', { class: 'grid', style: { gap: '8px' } });
      for (const invite of invites) {
        grid.appendChild(el('div', { class: 'cp-item' },
          el('div', { class: 'cp-body' },
            el('div', { class: 'cp-name', text: invite.name || 'Без имени' }),
            el('div', { class: 'cp-meta', text: invite.email || '' }),
            el('div', { class: 'cp-meta muted', text: `Создано: ${fmtDateTime(invite.createdAt)} · действует до ${fmtDateTime(invite.expiresAt)}` })
          ),
          el('div', { class: 'cp-actions' },
            el('button', {
              class: 'btn btn-secondary btn-sm', type: 'button', text: 'Отправить повторно',
              onClick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  await api(`/auth/invite/${invite.id}/resend`, { method: 'POST' });
                  toast('Приглашение отправлено повторно', 'success');
                } catch (err) {
                  toast(err.message || 'Не удалось отправить', 'error');
                }
                e.currentTarget.disabled = false;
              }
            })
          )
        ));
      }
      card.appendChild(grid);
      invitesWrap.appendChild(card);
    } catch (err) {
      /* список приглашений — вспомогательный, ошибки не показываем */
    }
  }

  page.append(pageHead, listWrap, invitesWrap);
  loadList('');
  loadInvites();
  return page;
}

/* ============================== Добавление клиента ============================== */

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve, reject) => {
    try {
      const input = document.createElement('textarea');
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
      resolve();
    } catch (e) {
      reject(e);
    }
  });
}

function addClientModal() {
  const fName = field('Имя клиента *', { class: 'input', required: true, placeholder: 'Анна Смирнова' });
  const fEmail = field('Email *', { class: 'input', type: 'email', required: true, placeholder: 'client@example.com' });
  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Создать приглашение' });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const data = await api('/auth/invite', {
          method: 'POST',
          body: { name: fName.input.value.trim(), email: fEmail.input.value.trim() }
        });
        const invite = data.invite || {};
        toast(data.message || 'Приглашение создано', 'success');
        m.close();
        showInviteModal(invite);
        rerender();
      } catch (err) {
        toast(err.message || 'Не удалось создать приглашение', 'error');
        submit.disabled = false;
      }
    }
  },
    fName.wrap,
    fEmail.wrap,
    el('p', { class: 'field-hint', text: 'Клиент получит письмо со ссылкой для установки пароля.' }),
    el('div', { class: 'form-actions' }, submit)
  );

  const m = modal({ title: 'Добавить клиента', body: [form], actions: [{ label: 'Отмена', kind: 'secondary' }] });
  return m;
}

function showInviteModal(invite) {
  const link = invite.link || '';
  const input = el('input', { class: 'input', type: 'text', readonly: true, value: link, onClick: (e) => e.currentTarget.select() });

  modal({
    title: 'Ссылка-приглашение готова',
    wide: true,
    body: [
      el('p', { class: 'muted', text: `Приглашение для ${invite.email || ''} действительно до ${fmtDateTime(invite.expiresAt)}.` }),
      el('label', { class: 'field' },
        el('span', { class: 'field-label', text: 'Ссылка для активации' }),
        input
      )
    ],
    actions: [
      {
        label: 'Копировать ссылку',
        kind: 'secondary',
        keepOpen: true,
        onClick: async () => {
          try {
            await copyText(link);
            toast('Ссылка скопирована в буфер обмена', 'success');
          } catch (e) {
            toast('Не удалось скопировать — выделите ссылку вручную', 'warning');
          }
          return false;
        }
      },
      {
        label: 'Отправить повторно',
        kind: 'secondary',
        keepOpen: true,
        onClick: async (ui) => {
          try {
            await api(`/auth/invite/${invite.id}/resend`, { method: 'POST' });
            toast('Приглашение отправлено повторно', 'success');
          } catch (e) {
            toast(e.message || 'Не удалось отправить повторно', 'error');
          }
          return false;
        }
      },
      { label: 'Готово', kind: 'primary' }
    ]
  });
}

/* ============================== Профиль клиента ============================== */

export async function clientProfilePage(ctx) {
  const clientId = ctx.params[0];
  if (!clientId) return emptyState('Клиент не найден', 'Проверьте адрес страницы.');

  let data;
  let card = null;
  try {
    const [profile, clientsList] = await Promise.all([
      api(`/clients/${clientId}`),
      api('/clients').catch(() => ({ clients: [] }))
    ]);
    data = profile;
    card = (clientsList.clients || []).find((c) => String(c.id) === String(clientId)) || null;
  } catch (err) {
    return el('div', { class: 'page' }, errorBox(err.message || 'Не удалось загрузить профиль клиента'));
  }

  const client = data.client || {};
  const habits = data.habits || [];
  const act = activityMeta(card ? card.activity : 'normal');

  const reloadTab = () => { renderTab(activeTab); };

  /* --- Шапка --- */
  const head = el('div', { class: 'card' },
    el('div', { class: 'card-head' },
      el('div', {},
        el('h1', { class: 'page-title', text: client.name || 'Клиент' }),
        el('p', { class: 'page-sub', text: client.email || '' })
      ),
      el('div', { class: 'card-actions' },
        el('span', { class: `activity ${act.cls}` }, `● ${act.label}`),
        card ? badge(`${Math.round(Number(card.percent) || 0)}% выполнения`, 'st-active') : null,
        card ? badge(`${Number(card.currentStreak) || 0} ${plural(card.currentStreak, 'день', 'дня', 'дней')} серии`) : null,
        el('button', {
          class: 'btn btn-secondary btn-sm', type: 'button', text: 'Чат',
          onClick: () => navigate(`#/chat?client=${clientId}`)
        }),
        el('button', {
          class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Удалить аккаунт',
          onClick: () => deleteClientModal(client, () => navigate('#/clients'))
        })
      )
    ),
    card && card.warning ? el('div', { class: 'client-warning', text: `⚠ ${card.warning}` }) : null
  );

  /* --- Вкладки --- */
  const tabDefs = [
    { key: 'habits', label: 'Привычки' },
    { key: 'stats', label: 'Статистика' },
    { key: 'calendar', label: 'Календарь' },
    { key: 'checkpoints', label: 'Контрольные точки' },
    { key: 'feedback', label: 'Обратная связь' }
  ];

  let activeTab = (ctx.query && ctx.query.get('tab')) || 'habits';
  if (!tabDefs.some((t) => t.key === activeTab)) activeTab = 'habits';

  const tabBar = el('div', { class: 'tabs' });
  const tabContent = el('div', {});

  function renderTab(key) {
    activeTab = key;
    tabBar.innerHTML = '';
    for (const t of tabDefs) {
      tabBar.appendChild(el('button', {
        class: `tab ${t.key === activeTab ? 'active' : ''}`.trim(),
        type: 'button',
        text: t.label,
        onClick: () => renderTab(t.key)
      }));
    }

    tabContent.innerHTML = '';
    tabContent.appendChild(spinner('Загрузка…'));

    (async () => {
      try {
        let node = null;
        if (activeTab === 'habits') node = await habitsTab(clientId, habits, reloadTab);
        else if (activeTab === 'stats') node = statsPanel({ clientId });
        else if (activeTab === 'calendar') node = calendarBlock({ clientId });
        else if (activeTab === 'checkpoints') {
          node = await checkpointsBlock({ clientId, habits, onChanged: reloadTab });
        } else if (activeTab === 'feedback') node = await feedbackPanel(clientId, habits, reloadTab);

        tabContent.innerHTML = '';
        if (node) tabContent.appendChild(node);
      } catch (err) {
        tabContent.innerHTML = '';
        tabContent.appendChild(errorBox(err.message || 'Ошибка загрузки вкладки'));
      }
    })();
  }

  renderTab(activeTab);

  return el('div', { class: 'page' },
    el('a', { class: 'back-link', href: '#/clients', text: '← Мои клиенты' }),
    head,
    tabBar,
    tabContent
  );
}

/* --- Вкладка «Привычки» --- */

async function habitsTab(clientId, habits, onChanged) {
  let list = habits;
  if (!list || !list.length) {
    try {
      const data = await api(`/habits${qs({ clientId })}`);
      list = data.habits || [];
    } catch (e) {
      list = [];
    }
  }

  const active = sortHabits((list || []).filter((h) => h.status !== 'archived'));
  const archived = (list || []).filter((h) => h.status === 'archived');

  const wrap = el('div', { class: 'page' },
    el('div', { class: 'section-title' },
      el('h2', { text: 'Привычки клиента' }),
      el('div', { class: 'card-actions' },
        el('button', {
          class: 'btn btn-primary btn-sm', type: 'button', text: '+ Создать привычку',
          onClick: () => proposeHabitModal({ clientId: Number(clientId), onDone: onChanged })
        })
      )
    )
  );

  if (!active.length) {
    wrap.appendChild(emptyState('У клиента нет активных привычек', 'Создайте привычку — она сразу станет активной, либо клиент предложит свою.'));
  } else {
    const grid = el('div', { class: 'grid grid-2' });
    for (const habit of active) grid.appendChild(habitCard(habit, { onChanged }));
    wrap.appendChild(grid);
  }

  if (archived.length) {
    wrap.appendChild(el('div', { class: 'card row' },
      el('span', { text: `В архиве: ${archived.length} ${plural(archived.length, 'привычка', 'привычки', 'привычек')}` }),
      el('a', { class: 'btn btn-secondary btn-sm right', href: `#/archive?clientId=${clientId}`, text: 'Открыть архив →' })
    ));
  }

  return wrap;
}

/* --- Вкладка «Обратная связь» --- */

async function feedbackPanel(clientId, habits, onChanged) {
  const wrap = el('div', { class: 'page' });
  const list = habits && habits.length ? habits : [];

  wrap.appendChild(el('div', { class: 'section-title' },
    el('h2', { text: 'Обратная связь по отметкам' }),
    el('span', { class: 'muted', text: 'Факт, комментарий, фото и оценка по каждому дню' })
  ));

  if (!list.length) {
    wrap.appendChild(emptyState('У клиента пока нет привычек', 'Обратная связь появится после первых отметок.'));
    return wrap;
  }

  const from = todayStr(-13);
  const to = todayStr();

  const grid = el('div', { class: 'grid' });

  for (const habit of list) {
    if (habit.status === 'archived' || habit.status === 'rejected') continue;
    const card = el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('a', { class: 'card-title', href: `#/habit/${habit.id}`, text: habit.name }),
        badge(habit.priority === 'high' ? 'Высокий' : habit.priority === 'medium' ? 'Средний' : 'Низкий',
          habit.priority === 'high' ? 'pri-high' : habit.priority === 'medium' ? 'pri-medium' : 'pri-low')
      )
    );

    const marksWrap = el('div', { class: 'mark-list' });
    marksWrap.appendChild(spinner('Загрузка отметок…'));
    card.appendChild(marksWrap);
    grid.appendChild(card);

    api(`/marks${qs({ habitId: habit.id, from, to })}`)
      .then((data) => {
        const marks = (data.marks || []).slice().sort((a, b) => (a.date < b.date ? 1 : -1));
        marksWrap.innerHTML = '';
        if (!marks.length) {
          marksWrap.appendChild(emptyState('За последние 14 дней отметок нет', ''));
          return;
        }
        for (const mark of marks) marksWrap.appendChild(coachFeedbackItem(mark, onChanged));
      })
      .catch((err) => {
        marksWrap.innerHTML = '';
        marksWrap.appendChild(errorBox(err.message || 'Не удалось загрузить отметки'));
      });
  }

  wrap.appendChild(grid);
  return wrap;
}

/** Строка отметки с просмотром факта/фото и формой комментария + оценки. */
function coachFeedbackItem(mark, onChanged) {
  const item = el('div', { class: `mark-item ${mark.date === todayStr() ? 'is-today' : ''}`.trim() });
  const meta = statusMeta(mark.status);

  item.appendChild(el('div', { class: 'mark-head' },
    el('span', { class: 'mark-date', text: fmtDate(mark.date, { year: true }) }),
    statusBadge(mark.status),
    mark.factValue !== null && mark.factValue !== undefined ? badge(`Факт: ${mark.factValue}`) : null,
    mark.date === todayStr() ? badge('Сегодня', 'st-await') : badge('Просмотр', 'st-archived')
  ));

  if (mark.planValue !== null && mark.planValue !== undefined) {
    item.appendChild(el('div', { class: 'mark-details', text: `План: ${mark.planValue} · Факт: ${mark.factValue !== null && mark.factValue !== undefined ? mark.factValue : 'не внесён'}` }));
  }
  if (mark.comment) {
    item.appendChild(el('div', { class: 'mark-comment', text: `Комментарий клиента: ${mark.comment}` }));
  }
  if (mark.photoUrl) {
    item.appendChild(el('a', { class: 'mark-photo', href: mark.photoUrl, target: '_blank', rel: 'noopener' }, '📎 Открыть фото'));
  }
  if (mark.feedback) {
    item.appendChild(el('div', { class: 'mark-feedback' },
      el('span', { text: `Коуч: ${mark.feedback.comment || '—'}` }),
      mark.feedback.rating
        ? el('span', { class: ` ${mark.feedback.rating === 'excellent' ? 'fb-excellent' : mark.feedback.rating === 'good' ? 'fb-good' : 'fb-attention'}`.trim(), text: ` · Оценка: ${mark.feedback.rating === 'excellent' ? 'Отлично' : mark.feedback.rating === 'good' ? 'Хорошо' : 'Требует внимания'}` })
        : null,
      mark.feedback.createdAt ? el('span', { class: 'muted', text: ` (${fmtDateTime(mark.feedback.createdAt)})` }) : null
    ));
  }

  const commentInput = el('textarea', {
    class: 'textarea', rows: '2',
    placeholder: 'Комментарий коуча…',
    value: (mark.feedback && mark.feedback.comment) || ''
  });
  const ratingSelect = el('select', { class: 'select' },
    el('option', { value: '', text: 'Оценка: не выставлять' }),
    el('option', { value: 'excellent', selected: mark.feedback && mark.feedback.rating === 'excellent', text: 'Отлично' }),
    el('option', { value: 'good', selected: mark.feedback && mark.feedback.rating === 'good', text: 'Хорошо' }),
    el('option', { value: 'attention', selected: mark.feedback && mark.feedback.rating === 'attention', text: 'Требует внимания' })
  );
  const saveBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Сохранить' });
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const body = {};
      if (commentInput.value.trim()) body.comment = commentInput.value.trim();
      if (ratingSelect.value) body.rating = ratingSelect.value;
      await api(`/marks/${mark.id}/feedback`, { method: 'POST', body });
      toast('Обратная связь сохранена', 'success');
      onChanged();
    } catch (err) {
      toast(err.message || 'Не удалось сохранить', 'error');
      saveBtn.disabled = false;
    }
  });

  item.appendChild(el('div', { class: 'grid', style: { gap: '8px', marginTop: '8px' } },
    commentInput,
    el('div', { class: 'row' }, ratingSelect, saveBtn)
  ));

  return item;
}

/* --- Удаление клиента --- */

function deleteClientModal(client, onDone) {
  confirmDialog(
    `Вы уверены, что хотите удалить аккаунт клиента «${client.name}»? Клиент потеряет доступ, связь с коучем будет прекращена, данные будут деактивированы.`,
    {
      title: 'Удаление аккаунта клиента',
      confirmLabel: 'Удалить аккаунт',
      danger: true,
      requireText: client.name
    }
  ).then(async (ok) => {
    if (!ok) return;
    try {
      await api(`/clients/${client.id}`, { method: 'DELETE', headers: { 'X-Confirm': 'delete' } });
      toast('Аккаунт клиента деактивирован', 'success');
      if (typeof onDone === 'function') onDone();
    } catch (err) {
      toast(err.message || 'Не удалось удалить аккаунт', 'error');
    }
  });
}

export { deleteClientModal };
