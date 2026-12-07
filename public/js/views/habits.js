/**
 * views/habits.js — список привычек, карточка привычки, карточка-компонент
 * с ежедневной отметкой, контрольные точки, предложения (согласования).
 */

import { api, qs, todayStr } from '../api.js';
import {
  el, toast, modal, spinner, emptyState, errorBox, badge,
  priorityBadge, priorityMeta, statusBadge, statusMeta, habitStatusBadge, habitStatusMeta,
  fmtDate, fmtDateTime, plural, metaItem, field, safeParse, fileUrl, ratingMeta
} from '../ui.js';
import { isCoach, rerender } from '../app.js';

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const DURATIONS = [21, 30, 60, 90];
const PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const PHOTO_MAX_SIZE = 5 * 1024 * 1024;

const FIELD_LABELS = {
  name: 'Название',
  description: 'Описание',
  goalValue: 'Цель',
  unit: 'Единица измерения',
  priority: 'Приоритет',
  durationDays: 'Длительность',
  startDate: 'Дата начала',
  endDate: 'Дата окончания',
  status: 'Статус'
};

const PRIORITY_VALUE_RU = { high: 'высокий', medium: 'средний', low: 'низкий' };

const CP_STATUS_META = {
  pending: { label: 'Ожидает согласования', cls: 'st-pending' },
  active: { label: 'Ожидает выполнения', cls: 'st-await' },
  done: { label: 'Выполнена', cls: 'st-active' },
  overdue: { label: 'Просрочена', cls: 'st-rejected' },
  rejected: { label: 'Отклонена', cls: 'st-rejected' }
};

/* ============================== Утилиты ============================== */

/** Сортировка: приоритет (high→medium→low), затем порядок. */
export function sortHabits(list) {
  return [...(list || [])].sort((a, b) => {
    const ra = PRIORITY_RANK[a.priority] !== undefined ? PRIORITY_RANK[a.priority] : 3;
    const rb = PRIORITY_RANK[b.priority] !== undefined ? PRIORITY_RANK[b.priority] : 3;
    if (ra !== rb) return ra - rb;
    return (a.order || 0) - (b.order || 0);
  });
}

function nowLocalLabel() {
  return fmtDate(todayStr(), { year: true });
}

async function submitMark({ habit, status, factValue, comment, photo }) {
  const date = todayStr();
  const data = {
    habitId: habit.id,
    date,
    status
  };
  if (factValue !== '' && factValue !== null && factValue !== undefined) {
    data.factValue = Number(factValue);
  }
  if (comment) data.comment = comment;

  if (photo) {
    const fd = new FormData();
    fd.append('habitId', String(habit.id));
    fd.append('date', date);
    fd.append('status', status);
    if (data.factValue !== undefined && !Number.isNaN(data.factValue)) fd.append('factValue', String(data.factValue));
    if (data.comment) fd.append('comment', data.comment);
    fd.append('photo', photo, photo.name || 'photo.jpg');
    return api('/marks', { method: 'POST', formData: fd });
  }
  return api('/marks', { method: 'POST', body: data });
}

function validatePhoto(file) {
  if (!file) return null;
  if (!PHOTO_TYPES.includes(file.type)) return 'Фото должно быть в формате JPG, PNG или WebP';
  if (file.size > PHOTO_MAX_SIZE) return 'Фото больше 5 МБ';
  return null;
}

/* ============================== Предложения ============================== */

export function describeProposal(p) {
  const payload = p.payload || {};
  if (p.type === 'extension') {
    return `Новый период: ${payload.durationDays} ${plural(payload.durationDays, 'день', 'дня', 'дней')}`;
  }
  if (p.type === 'priority') {
    return `Новый приоритет: ${PRIORITY_VALUE_RU[payload.priority] || payload.priority}`;
  }
  const parts = [];
  for (const key of Object.keys(FIELD_LABELS)) {
    if (payload[key] === undefined || payload[key] === null || payload[key] === '') continue;
    let value = payload[key];
    if (key === 'priority') value = PRIORITY_VALUE_RU[value] || value;
    parts.push(`${FIELD_LABELS[key]}: ${value}`);
  }
  return parts.length ? parts.join(' · ') : 'Изменение параметров привычки';
}

const PROPOSAL_TYPE_LABEL = {
  edit: 'Предложение об изменении',
  priority: 'Предложение о приоритете',
  extension: 'Предложение о продлении'
};

function proposalItem(p, opts = {}) {
  const onChanged = opts.onChanged || (() => rerender());
  const mine = p.proposedBy === (isCoach() ? 'coach' : 'client');
  const pending = p.status === 'pending';

  const body = [
    el('div', { class: 'banner-body' },
      el('div', { class: 'banner-title' },
        `${PROPOSAL_TYPE_LABEL[p.type] || 'Предложение'} — ${p.proposedByName || (p.proposedBy === 'coach' ? 'коуч' : 'клиент')}`),
      el('p', { class: 'banner-text', text: describeProposal(p) }),
      p.comment ? el('p', { class: 'banner-text muted', text: `Комментарий: ${p.comment}` }) : null,
      p.status !== 'pending'
        ? el('p', { class: 'banner-text muted', text: `${p.status === 'approved' ? 'Принято' : 'Отклонено'}${p.decidedAt ? ` ${fmtDateTime(p.decidedAt)}` : ''}${p.decisionComment ? ` — ${p.decisionComment}` : ''}` })
        : null
    )
  ];

  if (pending && !mine) {
    body.push(el('div', { class: 'banner-actions' },
      el('button', {
        class: 'btn btn-success btn-sm', type: 'button', text: 'Принять',
        onClick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            await api(`/proposals/${p.id}/approve`, { method: 'POST' });
            toast('Предложение принято', 'success');
            onChanged();
          } catch (err) {
            toast(err.message || 'Ошибка', 'error');
            btn.disabled = false;
          }
        }
      }),
      el('button', {
        class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Отклонить',
        onClick: () => rejectProposalModal(p, onChanged)
      })
    ));
  } else if (pending && mine) {
    body.push(el('div', { class: 'banner-actions' },
      badge(isCoach() ? 'Ожидает решения клиента' : 'Ожидает решения коуча', 'st-pending')
    ));
  }

  return el('div', { class: `banner ${pending ? 'banner-info' : 'banner-success'}` }, body);
}

function rejectProposalModal(p, onChanged) {
  const comment = field('Причина отказа (необязательно)', { class: 'textarea', rows: '3', placeholder: 'Почему предложение отклоняется…' }, 'textarea');
  modal({
    title: 'Отклонить предложение',
    body: [comment.wrap],
    actions: [
      { label: 'Отмена', kind: 'secondary' },
      {
        label: 'Отклонить',
        kind: 'danger',
        onClick: async () => {
          await api(`/proposals/${p.id}/reject`, { method: 'POST', body: { comment: comment.input.value.trim() } });
          toast('Предложение отклонено', 'success');
          onChanged();
        }
      }
    ]
  });
}

export function proposalList(proposals, opts = {}) {
  const items = (proposals || []).filter(Boolean);
  if (!items.length) return null;
  return el('div', { class: 'proposal-list' }, items.map((p) => proposalItem(p, opts)));
}

/* ============================== Ежедневная отметка ============================== */

const MARK_OPTIONS = [
  { key: 'done', label: 'Выполнено', cls: 'm-done' },
  { key: 'partial', label: 'Частично выполнено', cls: 'm-partial' },
  { key: 'none', label: 'Не выполнено', cls: 'm-none' }
];

const MARK_STATUS_LABEL = Object.fromEntries(MARK_OPTIONS.map((o) => [o.key, o.label]));

/**
 * Статус по фактическому значению (п.7 ТЗ): факт ≥ цели — «выполнено»,
 * больше нуля и меньше цели — «частично выполнено», 0 — «не выполнено».
 * null — статус нельзя вывести (нет факта или измеримой цели).
 * Совпадает с расчётом на сервере (routes/marks.js).
 */
export function deriveStatus(fact, goal) {
  if (fact === null || fact === undefined || Number.isNaN(fact)) return null;
  if (goal === null || goal === undefined || !(goal > 0)) return null;
  if (fact >= goal) return 'done';
  if (fact > 0) return 'partial';
  return 'none';
}

function markButtons(habit, onChanged) {
  return el('div', { class: 'mark-row-btns' },
    MARK_OPTIONS.map((opt) => el('button', {
      class: `btn-mark ${opt.cls}`,
      type: 'button',
      dataset: { status: opt.key },
      'aria-pressed': String(habit.todayStatus === opt.key),
      text: opt.label,
      onClick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          // Если за сегодня уже введён факт, согласующийся с выбранной кнопкой,
          // сохраняем его вместе со статусом; иначе кнопка — явная отметка без факта.
          const existingFact = habit.todayMark ? habit.todayMark.factValue : null;
          const keepFact = existingFact !== null && existingFact !== undefined
            && deriveStatus(existingFact, habit.goalValue) === opt.key;
          await submitMark({ habit, status: opt.key, factValue: keepFact ? existingFact : undefined });
          toast('Отметка за сегодня сохранена', 'success');
          onChanged();
        } catch (err) {
          toast(err.message || 'Не удалось сохранить отметку', 'error');
          btn.disabled = false;
        }
      }
    }))
  );
}

function factRow(habit, onChanged, opts = {}) {
  if (habit.goalValue === null || habit.goalValue === undefined) return null;

  const mark = habit.todayMark;
  const hasFact = Boolean(mark && mark.factValue !== null && mark.factValue !== undefined);
  let collapsed = hasFact;

  const factInput = el('input', {
    type: 'number', step: 'any', class: 'input',
    value: hasFact ? String(mark.factValue) : '',
    placeholder: `Цель: ${habit.goalValue}${habit.unit ? ' ' + habit.unit : ''}`
  });
  const commentInput = el('input', {
    type: 'text', class: 'input',
    value: (mark && mark.comment) || '',
    placeholder: 'Комментарий (необязательно)'
  });
  const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  const hint = el('p', { class: 'fact-hint' });

  const goalLabel = `${habit.goalValue}${habit.unit ? ' ' + habit.unit : ''}`;
  function statusPreview() {
    const raw = String(factInput.value).trim();
    if (raw === '') return null;
    return deriveStatus(Number(raw), habit.goalValue);
  }
  function updateHint() {
    const preview = statusPreview();
    if (preview) {
      hint.textContent = `Статус по факту: «${MARK_STATUS_LABEL[preview]}» — ${factInput.value} из ${goalLabel}.`;
    } else if (habit.todayStatus) {
      hint.textContent = 'Факт сохраняется за сегодняшнюю дату. Статус определяется по факту: '
        + 'не меньше цели — «выполнено», больше нуля и меньше цели — «частично выполнено».';
    } else {
      hint.textContent = 'Введите факт — статус сохранится автоматически. '
        + 'Можно отметить статус и без числа — кнопками выше.';
    }
  }

  const saveBtn = el('button', {
    class: 'btn btn-primary btn-sm', type: 'button', text: 'Сохранить',
    disabled: !habit.todayStatus && !hasFact
  });

  factInput.addEventListener('input', () => {
    saveBtn.disabled = !habit.todayStatus && String(factInput.value).trim() === '';
    if (opts.onStatusPreview) opts.onStatusPreview(statusPreview());
    updateHint();
  });
  updateHint();

  const row = el('div', { class: 'fact-row', style: collapsed ? { display: 'none' } : {} },
    el('div', { class: 'field' },
      el('span', { class: 'field-label', text: `Фактическое значение${habit.unit ? `, ${habit.unit}` : ''}` }),
      factInput
    ),
    el('div', { class: 'field' },
      el('span', { class: 'field-label', text: 'Комментарий' }),
      commentInput
    ),
    el('div', { class: 'field' },
      el('span', { class: 'field-label', text: 'Фото (одно, jpg/png/webp)' }),
      fileInput
    ),
    saveBtn,
    hint
  );

  const toggle = el('button', {
    class: 'btn btn-ghost btn-sm', type: 'button',
    text: collapsed ? 'Факт, комментарий и фото' : 'Свернуть ввод факта',
    onClick: () => {
      const hidden = row.style.display === 'none';
      row.style.display = hidden ? '' : 'none';
      toggle.textContent = hidden ? 'Свернуть ввод факта' : 'Факт, комментарий и фото';
    }
  });

  saveBtn.addEventListener('click', async () => {
    const file = fileInput.files && fileInput.files[0];
    const fileError = validatePhoto(file);
    if (fileError) { toast(fileError, 'warning'); return; }

    const raw = String(factInput.value).trim();
    const hasFactInput = raw !== '';
    const factValue = hasFactInput ? Number(raw) : null;
    if (hasFactInput && (Number.isNaN(factValue) || factValue < 0)) {
      toast('Фактическое значение — неотрицательное число', 'warning');
      return;
    }
    // При введённом факте статус выводится из него; без факта — выбранный кнопкой.
    const derived = hasFactInput ? deriveStatus(factValue, habit.goalValue) : null;
    const status = derived || habit.todayStatus || (mark && mark.status);
    if (!status) { toast('Введите факт или отметьте статус за сегодня', 'warning'); return; }

    saveBtn.disabled = true;
    try {
      await submitMark({ habit, status, factValue: raw, comment: commentInput.value.trim(), photo: file });
      toast(derived ? `Сохранено: ${MARK_STATUS_LABEL[derived].toLowerCase()}` : 'Факт и комментарий сохранены', 'success');
      onChanged();
    } catch (err) {
      toast(err.message || 'Не удалось сохранить факт', 'error');
      saveBtn.disabled = false;
    }
  });

  return el('div', {}, toggle, row);
}

/** Блок ежедневной отметки (кнопки статуса + строка факта). */
export function markControls(habit, onChanged) {
  const btns = markButtons(habit, onChanged);
  const fact = factRow(habit, onChanged, {
    // Подсветка кнопки, соответствующей статусу по введённому факту.
    onStatusPreview: (preview) => {
      const active = preview || habit.todayStatus;
      btns.querySelectorAll('.btn-mark').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.status === active));
      });
    }
  });
  return el('div', { class: 'grid', style: { gap: '10px' } }, btns, fact);
}

/* ============================== Действия коуча над привычкой ============================== */

function approveHabit(habit, onChanged) {
  return async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api(`/habits/${habit.id}/approve`, { method: 'POST' });
      toast('Привычка одобрена и активирована', 'success');
      onChanged();
    } catch (err) {
      toast(err.message || 'Не удалось одобрить', 'error');
      btn.disabled = false;
    }
  };
}

function rejectHabitModal(habit, onChanged) {
  const comment = field('Комментарий (необязательно)', { class: 'textarea', rows: '3', placeholder: 'Почему привычка отклоняется…' }, 'textarea');
  modal({
    title: `Отклонить «${habit.name}»`,
    body: [comment.wrap],
    actions: [
      { label: 'Отмена', kind: 'secondary' },
      {
        label: 'Отклонить',
        kind: 'danger',
        onClick: async () => {
          await api(`/habits/${habit.id}/reject`, { method: 'POST', body: { comment: comment.input.value.trim() } });
          toast('Привычка отклонена', 'success');
          onChanged();
        }
      }
    ]
  });
}

/* ============================== Карточка-компонент привычки ============================== */

/**
 * habitCard(habit, opts)
 * opts: onChanged, order: {up, down, canUp, canDown}, showClientBanner
 */
export function habitCard(habit, opts = {}) {
  const onChanged = opts.onChanged || (() => rerender());
  const coach = isCoach();
  const canMark = !coach && habit.status === 'active';

  const head = el('div', { class: 'card-head' },
    el('div', { class: 'habit-title-row' },
      el('a', { class: 'card-title', href: `#/habit/${habit.id}`, text: habit.name }),
      priorityBadge(habit.priority),
      habitStatusBadge(habit.status)
    ),
    opts.order
      ? el('div', { class: 'card-actions' },
        el('button', {
          class: 'btn btn-secondary btn-icon btn-sm', type: 'button', title: 'Поднять выше',
          text: '↑', disabled: !opts.order.canUp, onClick: opts.order.up
        }),
        el('button', {
          class: 'btn btn-secondary btn-icon btn-sm', type: 'button', title: 'Опустить ниже',
          text: '↓', disabled: !opts.order.canDown, onClick: opts.order.down
        })
      )
      : null
  );

  const body = [head];
  if (habit.description) body.push(el('p', { class: 'habit-desc', text: habit.description }));

  if (habit.status === 'pending') {
    body.push(el('div', { class: 'banner banner-warning' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: coach ? 'Предложена клиентом' : 'Предложена, ожидает согласования коуча' }),
        el('p', {
          class: 'banner-text',
          text: coach
            ? 'Одобрите привычку, отклоните её или скорректируйте параметры.'
            : 'Коуч рассмотрит предложение — после одобрения привычка станет активной.'
        })
      ),
      coach
        ? el('div', { class: 'banner-actions' },
          el('button', { class: 'btn btn-success btn-sm', type: 'button', text: 'Одобрить', onClick: approveHabit(habit, onChanged) }),
          el('button', { class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Отклонить', onClick: () => rejectHabitModal(habit, onChanged) }),
          el('a', { class: 'btn btn-secondary btn-sm', href: `#/habit/${habit.id}`, text: 'Подробнее' })
        )
        : null
    ));
  }

  if (habit.status === 'awaiting_decision') {
    body.push(el('div', { class: 'banner banner-info' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: 'Ожидает решения: срок завершён' }),
        el('p', {
          class: 'banner-text',
          text: coach
            ? 'Предложите продление или отправьте привычку в архив.'
            : 'Коуч решит, продлить привычку или архивировать. Вы можете предложить продление.'
        })
      ),
      el('div', { class: 'banner-actions' },
        el('a', { class: 'btn btn-primary btn-sm', href: `#/habit/${habit.id}`, text: coach ? 'Продлить / архивировать' : 'Предложить продление' })
      )
    ));
  }

  if (habit.status === 'active' && habit.proposalPending) {
    body.push(el('div', { class: 'banner banner-warning' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: 'Есть предложение на согласование' }),
        el('p', { class: 'banner-text' }, el('a', { href: `#/habit/${habit.id}`, text: 'Открыть карточку привычки →' }))
      )
    ));
  }

  const todayMeta = statusMeta(habit.todayStatus);

  body.push(el('div', { class: 'meta-grid' },
    metaItem('План', habit.goalValue !== null && habit.goalValue !== undefined
      ? `${habit.goalValue}${habit.unit ? ' ' + habit.unit : ''}` : '—'),
    metaItem('Факт сегодня', habit.todayMark && habit.todayMark.factValue !== null && habit.todayMark.factValue !== undefined
      ? `${habit.todayMark.factValue}${habit.unit ? ' ' + habit.unit : ''}` : '—'),
    metaItem('Статус за сегодня', todayMeta.label, habit.todayStatus === 'done' ? 'g-done' : habit.todayStatus === 'partial' ? 'g-partial' : habit.todayStatus === 'none' ? 'g-none' : ''),
    metaItem('Выполнение', `${Math.round(Number(habit.percent) || 0)}%`),
    metaItem('Текущая серия', `${Number(habit.currentStreak) || 0} ${plural(habit.currentStreak, 'день', 'дня', 'дней')}`),
    metaItem('Макс. серия', `${Number(habit.maxStreak) || 0} ${plural(habit.maxStreak, 'день', 'дня', 'дней')}`),
    metaItem('Осталось дней', habit.daysLeft !== null && habit.daysLeft !== undefined ? String(habit.daysLeft) : '—'),
    metaItem('Срок', `${fmtDate(habit.startDate)} — ${fmtDate(habit.endDate, { year: true })}`)
  ));

  body.push(el('div', { class: 'progress', title: `${habit.percent || 0}%` },
    el('span', { style: { width: `${Math.min(100, Math.max(0, Number(habit.percent) || 0))}%` } })
  ));

  if (canMark) {
    body.push(markControls(habit, onChanged));
  } else if (coach && habit.todayMark) {
    body.push(el('p', { class: 'muted' },
      `Факт клиента за сегодня: ${habit.todayMark.factValue !== null && habit.todayMark.factValue !== undefined ? habit.todayMark.factValue : '—'}`
    ));
  }

  body.push(el('div', { class: 'card-foot' },
    el('a', { class: 'btn btn-secondary btn-sm', href: `#/habit/${habit.id}`, text: 'Открыть карточку →' }),
    habit.status === 'archived' ? badge('История и статистика сохранены', 'st-archived') : null
  ));

  return el('article', { class: `card habit-card ${habit.status === 'archived' ? 'archived' : ''}` }, body);
}

/** Сдвиг привычки вверх/вниз (обмен позициями с соседом, без согласования). */
export async function moveHabit(list, id, dir, onChanged) {
  const index = (list || []).findIndex((h) => h.id === id);
  if (index < 0) return;
  const otherIndex = index + dir;
  if (otherIndex < 0 || otherIndex >= list.length) return;
  const a = list[index];
  const b = list[otherIndex];
  try {
    await api(`/habits/${a.id}/order`, { method: 'POST', body: { order: b.order } });
    await api(`/habits/${b.id}/order`, { method: 'POST', body: { order: a.order } });
    toast('Порядок привычек обновлён', 'success');
    onChanged();
  } catch (err) {
    toast(err.message || 'Не удалось изменить порядок', 'error');
  }
}

/* ============================== Форма новой привычки ============================== */

/**
 * proposeHabitModal({ clientId, onDone })
 * Клиент — предложение (статус pending), коуч — создание для клиента.
 */
export function proposeHabitModal({ clientId = null, onDone = null } = {}) {
  const coach = isCoach();

  const fName = field('Название *', { class: 'input', required: true, placeholder: 'Например: 20 страниц книги' });
  const fDesc = field('Описание', { class: 'textarea', rows: '3', placeholder: 'Что именно нужно делать каждый день' }, 'textarea');
  const fGoal = field('Цель (измеримый результат)', { class: 'input', type: 'number', step: 'any', min: '0', placeholder: '20' });
  const fUnit = field('Единица измерения', { class: 'input', placeholder: 'страниц, минут, км…' });

  const fPriority = field('Приоритет',
    coach
      ? { class: 'select' }
      : { class: 'select', disabled: true },
    'select');
  fPriority.input.append(
    el('option', { value: 'high', text: 'Высокий' }),
    el('option', { value: 'medium', selected: true, text: 'Средний' }),
    el('option', { value: 'low', text: 'Низкий' })
  );

  const fDuration = field('Длительность', { class: 'select' }, 'select');
  for (const d of DURATIONS) {
    fDuration.input.appendChild(el('option', { value: String(d), text: `${d} дней`, selected: d === 21 }));
  }

  const fStart = field('Дата начала', { class: 'input', type: 'date', value: todayStr() });

  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: coach ? 'Создать привычку' : 'Предложить привычку' });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      const body = {
        name: fName.input.value.trim(),
        description: fDesc.input.value.trim(),
        goalValue: fGoal.input.value === '' ? null : Number(fGoal.input.value),
        unit: fUnit.input.value.trim() || null,
        priority: coach ? fPriority.input.value : 'medium',
        durationDays: Number(fDuration.input.value),
        startDate: fStart.input.value || todayStr()
      };
      if (coach && clientId) body.clientId = clientId;
      try {
        await api('/habits', { method: 'POST', body });
        toast(coach ? 'Привычка создана' : 'Привычка предложена коучу', 'success');
        m.close();
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        toast(err.message || 'Не удалось создать привычку', 'error');
        submit.disabled = false;
      }
    }
  },
    fName.wrap,
    fDesc.wrap,
    el('div', { class: 'form-row' }, fGoal.wrap, fUnit.wrap),
    el('div', { class: 'form-row' }, fPriority.wrap, fDuration.wrap),
    fStart.wrap,
    coach
      ? null
      : el('p', { class: 'field-hint', text: 'Приоритет назначает коуч — до его согласования привычка не появится среди активных.' }),
    el('div', { class: 'form-actions' }, submit)
  );

  const m = modal({
    title: coach ? 'Новая привычка' : 'Предложить привычку',
    body: [form],
    actions: [{ label: 'Отмена', kind: 'secondary' }]
  });
  return m;
}

/* ============================== Контрольные точки ============================== */

/**
 * checkpointsBlock({ habitId, clientId, habits, onChanged })
 */
export async function checkpointsBlock({ habitId = null, clientId = null, habits = [], onChanged = null } = {}) {
  const refresh = onChanged || (() => rerender());
  const root = el('div', {});
  let m = null; // текущее модальное окно добавления контрольной точки

  function renderList(items) {
    root.innerHTML = '';
    const head = el('div', { class: 'card-head' },
      el('h2', { class: 'card-title', text: 'Контрольные точки' }),
      el('div', { class: 'card-actions' },
        el('button', {
          class: 'btn btn-secondary btn-sm', type: 'button', text: '+ Добавить',
          onClick: () => addCheckpointModal()
        })
      )
    );
    root.appendChild(head);

    if (!items.length) {
      root.appendChild(emptyState('Контрольных точек пока нет', 'Промежуточные цели помогают отслеживать прогресс внутри периода привычки.'));
      return;
    }

    const list = el('div', { class: 'grid', style: { gap: '10px' } });
    for (const cp of items) {
      const meta = CP_STATUS_META[cp.status] || { label: cp.status, cls: '' };
      const mine = cp.proposedBy === (isCoach() ? 'coach' : 'client');
      const actions = [];

      if (cp.status === 'pending' && !mine) {
        actions.push(el('button', {
          class: 'btn btn-success btn-sm', type: 'button', text: 'Согласовать',
          onClick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api(`/checkpoints/${cp.id}/approve`, { method: 'POST' });
              toast('Контрольная точка согласована', 'success');
              refresh();
            } catch (err) { toast(err.message || 'Ошибка', 'error'); }
          }
        }));
        actions.push(el('button', {
          class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Отклонить',
          onClick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api(`/checkpoints/${cp.id}/reject`, { method: 'POST', body: {} });
              toast('Контрольная точка отклонена', 'success');
              refresh();
            } catch (err) { toast(err.message || 'Ошибка', 'error'); }
          }
        }));
      }

      if (!isCoach() && (cp.status === 'pending' || cp.status === 'active' || cp.status === 'overdue')
        && (cp.factValue === null || cp.factValue === undefined)) {
        const factInput = el('input', {
          type: 'number', step: 'any', class: 'input',
          style: { width: '140px' }, placeholder: `Факт${cp.unit ? ', ' + cp.unit : ''}`
        });
        actions.push(el('div', { class: 'cp-fact' },
          factInput,
          el('button', {
            class: 'btn btn-secondary btn-sm', type: 'button', text: 'Сохранить результат',
            onClick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                const r = await api(`/checkpoints/${cp.id}/fact`, { method: 'POST', body: { factValue: Number(factInput.value) } });
                toast(r.checkpoint && r.checkpoint.status === 'done'
                  ? 'Контрольная точка выполнена'
                  : `Результат сохранён: план ${cp.goalValue}${cp.unit ? ' ' + cp.unit : ''} пока не достигнут`, 'success');
                refresh();
              } catch (err) { toast(err.message || 'Ошибка', 'error'); e.currentTarget.disabled = false; }
            }
          })
        ));
      }

      list.appendChild(el('div', { class: 'cp-item' },
        el('div', { class: 'cp-body' },
          el('div', { class: 'cp-name' }, cp.name, ' ', badge(meta.label, meta.cls)),
          el('div', { class: 'cp-meta' },
            `Цель: ${cp.goalValue !== null && cp.goalValue !== undefined ? cp.goalValue : '—'}${cp.unit ? ' ' + cp.unit : ''}`),
          el('div', { class: 'cp-meta' },
            `Срок: ${fmtDate(cp.dueDate, { year: true })}` +
            (cp.factValue !== null && cp.factValue !== undefined ? ` · Факт: ${cp.factValue}` : '')),
          el('div', { class: 'cp-meta muted' },
            `${cp.proposedBy === 'coach' ? 'Предложил коуч' : 'Предложил клиент'}${cp.createdAt ? ` · ${fmtDateTime(cp.createdAt)}` : ''}`)
        ),
        actions.length ? el('div', { class: 'cp-actions' }, actions) : null
      ));
    }
    root.appendChild(list);
  }

  function addCheckpointModal() {
    const fName = field('Название контрольной точки *', { class: 'input', required: true, placeholder: 'Например: 7-й день — 140 страниц' });
    const fGoal = field('Плановое значение', { class: 'input', type: 'number', step: 'any', min: '0' });
    const fUnit = field('Единица измерения', { class: 'input', placeholder: 'страниц' });
    const fDue = field('Дата достижения *', { class: 'input', type: 'date', required: true, value: todayStr(7) });

    let fHabit = null;
    if (!habitId && habits.length) {
      fHabit = field('Привычка', { class: 'select' }, 'select');
      for (const item of habits) {
        fHabit.input.appendChild(el('option', { value: String(item.id), text: item.name }));
      }
    }

    const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Предложить' });
    const form = el('form', {
      onSubmit: async (e) => {
        e.preventDefault();
        const targetHabitId = habitId || (fHabit ? Number(fHabit.input.value) : null);
        if (!targetHabitId) { toast('Выберите привычку', 'warning'); return; }
        submit.disabled = true;
        try {
          await api('/checkpoints', {
            method: 'POST',
            body: {
              habitId: targetHabitId,
              name: fName.input.value.trim(),
              goalValue: fGoal.input.value === '' ? null : Number(fGoal.input.value),
              unit: fUnit.input.value.trim() || null,
              dueDate: fDue.input.value
            }
          });
          toast('Контрольная точка отправлена на согласование', 'success');
          m.close();
          refresh();
        } catch (err) {
          toast(err.message || 'Не удалось создать контрольную точку', 'error');
          submit.disabled = false;
        }
      }
    },
      fHabit ? fHabit.wrap : null,
      fName.wrap,
      el('div', { class: 'form-row' }, fGoal.wrap, fUnit.wrap),
      fDue.wrap,
      el('p', { class: 'field-hint', text: 'Вторая сторона согласует контрольную точку (коуч и клиент).' }),
      el('div', { class: 'form-actions' }, submit)
    );

    m = modal({ title: 'Новая контрольная точка', body: [form], actions: [{ label: 'Отмена', kind: 'secondary' }] });
  }

  root.appendChild(spinner('Загрузка контрольных точек…'));
  try {
    const data = await api('/checkpoints' + qs({ habitId, clientId }));
    renderList(data.checkpoints || []);
  } catch (err) {
    root.innerHTML = '';
    root.appendChild(errorBox(err.message || 'Не удалось загрузить контрольные точки'));
  }
  return root;
}

/* ============================== Экран: список привычек ============================== */

export async function habitListPage() {
  let habits = [];
  try {
    const data = await api('/habits');
    habits = data.habits || [];
  } catch (err) {
    return el('div', { class: 'page' }, errorBox(err.message || 'Не удалось загрузить привычки'));
  }

  const onChanged = () => rerender();
  const active = sortHabits(habits.filter((h) => h.status !== 'archived'));
  const archivedCount = habits.filter((h) => h.status === 'archived').length;

  const page = el('div', { class: 'page' },
    el('div', { class: 'page-head' },
      el('div', { class: 'page-titles' },
        el('h1', { class: 'page-title', text: 'Мои привычки' }),
        el('p', { class: 'page-sub', text: `${active.length} ${plural(active.length, 'активная привычка', 'активные привычки', 'активных привычек')} · порядок: приоритет, затем ручной порядок` })
      ),
      el('div', { class: 'page-actions' },
        el('button', {
          class: 'btn btn-primary', type: 'button', text: 'Предложить привычку',
          onClick: () => proposeHabitModal({ onDone: onChanged })
        })
      )
    )
  );

  if (!active.length) {
    page.appendChild(emptyState('Активных привычек пока нет', 'Нажмите «Предложить привычку», опишите цель — коуч согласует её, и она появится здесь.'));
  } else {
    const grid = el('div', { class: 'grid grid-2' });
    active.forEach((habit, index) => {
      grid.appendChild(habitCard(habit, {
        onChanged,
        order: {
          canUp: index > 0,
          canDown: index < active.length - 1,
          up: () => moveHabit(active, habit.id, -1, onChanged),
          down: () => moveHabit(active, habit.id, 1, onChanged)
        }
      }));
    });
    page.appendChild(grid);
  }

  if (archivedCount > 0) {
    page.appendChild(el('div', { class: 'card row' },
      el('span', { text: `В архиве: ${archivedCount} ${plural(archivedCount, 'привычка', 'привычки', 'привычек')}` }),
      el('a', { class: 'btn btn-secondary btn-sm right', href: '#/archive', text: 'Открыть архив →' })
    ));
  }

  return page;
}

/* ============================== Экран: карточка привычки ============================== */

export async function habitCardPage(ctx) {
  const id = ctx.params[0];
  if (!id) return emptyState('Привычка не найдена', 'Проверьте адрес страницы.');

  let detail;
  try {
    detail = await api(`/habits/${id}`);
  } catch (err) {
    return el('div', { class: 'page' }, errorBox(err.message || 'Не удалось загрузить привычку'));
  }
  const habit = detail.habit;

  const [incomingRes, listRes, marksRes] = await Promise.all([
    api('/proposals').catch(() => ({ proposals: [] })),
    (isCoach()
      ? api(`/habits${qs({ clientId: habit.clientId })}`)
      : api('/habits')).catch(() => ({ habits: [] })),
    api(`/marks${qs({ habitId: id, from: habit.startDate || undefined, to: todayStr() })}`).catch(() => ({ marks: [] }))
  ]);

  const habitProposals = detail.proposals || [];
  const incoming = (incomingRes.proposals || []).filter((p) => Number(p.habitId) === Number(id));
  const mergedProposals = [];
  const seen = new Set();
  for (const p of [...habitProposals, ...incoming]) {
    if (p && !seen.has(p.id)) { seen.add(p.id); mergedProposals.push(p); }
  }

  const marks = (marksRes.marks || []).slice().sort((a, b) => (a.date < b.date ? 1 : -1));
  const siblings = (listRes.habits || []).filter((h) => h.status !== 'archived');
  const sibIndex = siblings.findIndex((h) => h.id === habit.id);

  const onChanged = () => rerender();
  const coach = isCoach();

  const page = el('div', { class: 'page' },
    el('a', { class: 'back-link', href: '#/habits', text: '← Мои привычки' })
  );

  /* --- Шапка с параметрами и действиями --- */

  const metaGrid = el('div', { class: 'meta-grid' },
    metaItem('Приоритет', priorityMeta(habit.priority).short),
    metaItem('Цель', habit.goalValue !== null && habit.goalValue !== undefined ? String(habit.goalValue) : '—'),
    metaItem('Единица измерения', habit.unit || '—'),
    metaItem('Длительность', `${habit.durationDays} ${plural(habit.durationDays, 'день', 'дня', 'дней')}`),
    metaItem('Дата начала', fmtDate(habit.startDate, { year: true })),
    metaItem('Дата окончания', fmtDate(habit.endDate, { year: true })),
    metaItem('Период', habit.periodNumber ? `№ ${habit.periodNumber}` : '—'),
    metaItem('Статус', habitStatusMeta(habit.status).label),
    metaItem('Выполнение', `${Math.round(Number(habit.percent) || 0)}%`),
    metaItem('Текущая серия', `${Number(habit.currentStreak) || 0} ${plural(habit.currentStreak, 'день', 'дня', 'дней')}`),
    metaItem('Макс. серия', `${Number(habit.maxStreak) || 0} ${plural(habit.maxStreak, 'день', 'дня', 'дней')}`),
    metaItem('Осталось дней', habit.daysLeft !== null && habit.daysLeft !== undefined ? String(habit.daysLeft) : '—')
  );

  const headerActions = el('div', { class: 'card-actions' },
    el('button', {
      class: 'btn btn-secondary btn-sm', type: 'button', text: 'Изменить параметры',
      onClick: () => editHabitModal(habit, onChanged)
    }),
    el('button', {
      class: 'btn btn-secondary btn-sm', type: 'button', text: 'Изменить приоритет',
      onClick: () => priorityModal(habit, onChanged)
    }),
    el('button', {
      class: 'btn btn-primary btn-sm', type: 'button',
      text: habit.status === 'awaiting_decision' ? (coach ? 'Продлить' : 'Предложить продление') : 'Продлить',
      onClick: () => extensionModal(habit, onChanged)
    })
  );

  const orderActions = el('div', { class: 'card-actions' },
    el('button', {
      class: 'btn btn-secondary btn-icon btn-sm', type: 'button', title: 'Поднять выше', text: '↑',
      disabled: sibIndex <= 0,
      onClick: () => moveHabit(siblings, habit.id, -1, onChanged)
    }),
    el('button', {
      class: 'btn btn-secondary btn-icon btn-sm', type: 'button', title: 'Опустить ниже', text: '↓',
      disabled: sibIndex < 0 || sibIndex >= siblings.length - 1,
      onClick: () => moveHabit(siblings, habit.id, 1, onChanged)
    })
  );

  const header = el('div', { class: 'card' },
    el('div', { class: 'card-head' },
      el('div', { class: 'habit-title-row' },
        el('h1', { class: 'page-title', text: habit.name }),
        priorityBadge(habit.priority),
        habitStatusBadge(habit.status),
        habit.createdBy ? badge(habit.createdBy === 'coach' ? 'Создана коучем' : 'Предложена клиентом') : null
      ),
      orderActions
    ),
    habit.description ? el('p', { class: 'habit-desc', text: habit.description }) : null,
    metaGrid,
    el('div', { class: 'card-foot' }, headerActions)
  );
  page.appendChild(header);

  /* --- Баннеры статуса --- */

  if (habit.status === 'pending') {
    page.appendChild(el('div', { class: 'banner banner-warning' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: coach ? 'Предложена клиентом — требуется решение' : 'Предложена, ожидает согласования коуча' }),
        el('p', { class: 'banner-text' },
          coach ? 'Одобрите, отклоните или скорректируйте параметры привычки.' : 'До согласования привычка не отображается среди активных.')
      ),
      coach ? el('div', { class: 'banner-actions' },
        el('button', { class: 'btn btn-success btn-sm', type: 'button', text: 'Одобрить', onClick: approveHabit(habit, onChanged) }),
        el('button', { class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Отклонить', onClick: () => rejectHabitModal(habit, onChanged) })
      ) : null
    ));
  }

  if (habit.status === 'awaiting_decision') {
    page.appendChild(el('div', { class: 'banner banner-info' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: 'Ожидает решения: период завершён' }),
        el('p', { class: 'banner-text' },
          coach
            ? 'Продлите привычку (новый период согласуется с клиентом) или отправьте в архив.'
            : 'Предложите продление — после согласования с коучем начнётся новый период.')
      ),
      el('div', { class: 'banner-actions' },
        el('button', {
          class: 'btn btn-primary btn-sm', type: 'button',
          text: coach ? 'Продлить' : 'Предложить продление',
          onClick: () => extensionModal(habit, onChanged)
        }),
        coach ? el('button', {
          class: 'btn btn-outline-danger btn-sm', type: 'button', text: 'Архивировать',
          onClick: () => archiveHabit(habit, onChanged)
        }) : null
      )
    ));
  }

  if (habit.status === 'archived') {
    page.appendChild(el('div', { class: 'banner banner-success' },
      el('div', { class: 'banner-body' },
        el('div', { class: 'banner-title', text: 'В архиве' }),
        el('p', { class: 'banner-text', text: 'История и статистика сохранены, напоминания и серии не считаются.' })
      ),
      coach ? el('div', { class: 'banner-actions' },
        el('button', {
          class: 'btn btn-primary btn-sm', type: 'button', text: 'Восстановить',
          onClick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api(`/habits/${habit.id}/restore`, { method: 'POST' });
              toast('Привычка восстановлена', 'success');
              onChanged();
            } catch (err) { toast(err.message || 'Ошибка', 'error'); e.currentTarget.disabled = false; }
          }
        })
      ) : null
    ));
  }

  /* --- Предложения (согласования) --- */

  const proposalsBlock = proposalList(mergedProposals, { onChanged });
  if (proposalsBlock) {
    page.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Согласования и предложения' })),
      proposalsBlock
    ));
  }

  /* --- Ежедневная отметка (сегодня) --- */

  if (!coach && habit.status === 'active') {
    page.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { class: 'card-title', text: 'Отметка за сегодня' }),
        el('span', { class: 'card-sub right', text: nowLocalLabel() })
      ),
      markControls(habit, onChanged)
    ));
  }

  /* --- Контрольные точки --- */

  page.appendChild(await checkpointsBlock({ habitId: habit.id, onChanged }));

  /* --- История отметок --- */

  const historyCard = el('div', { class: 'card' },
    el('div', { class: 'card-head' },
      el('h2', { class: 'card-title', text: 'История отметок' }),
      el('span', { class: 'card-sub right', text: `${marks.length} ${plural(marks.length, 'запись', 'записи', 'записей')}` })
    )
  );

  if (!marks.length) {
    historyCard.appendChild(emptyState('Отметок пока нет', 'Ежедневные отметки появятся здесь после первого выполнения.'));
  } else {
    const list = el('div', { class: 'mark-list' });
    for (const mark of marks) list.appendChild(markItem(mark, { canFeedback: coach, onChanged }));
    historyCard.appendChild(list);
  }
  page.appendChild(historyCard);

  /* --- История изменений --- */

  const versions = detail.versions || [];
  if (versions.length) {
    const vCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'История изменений' }))
    );
    const vList = el('div', { class: 'grid', style: { gap: '10px' } });
    for (const v of versions) {
      const snapshot = safeParse(v.snapshot, null);
      const lines = [];
      if (snapshot && typeof snapshot === 'object') {
        for (const key of Object.keys(snapshot)) {
          const label = FIELD_LABELS[key] || key;
          let value = snapshot[key];
          if (key === 'priority') value = PRIORITY_VALUE_RU[value] || value;
          if (value === null || value === undefined || value === '') continue;
          lines.push(`${label}: ${value}`);
        }
      } else if (snapshot) {
        lines.push(String(snapshot));
      }
      vList.appendChild(el('div', { class: 'cp-item' },
        el('div', { class: 'cp-body' },
          el('div', { class: 'cp-name' }, fmtDateTime(v.createdAt || v.date)),
          el('div', { class: 'cp-meta', text: lines.join(' · ') || 'Снимок параметров' }),
          el('div', { class: 'cp-meta muted' },
            `${v.changedBy === 'coach' ? 'Изменил коуч' : v.changedBy === 'client' ? 'Изменил клиент' : (v.changedBy || '')}${v.note ? ` · ${v.note}` : ''}`)
        )
      ));
    }
    vCard.appendChild(vList);
    page.appendChild(vCard);
  }

  /* --- Управление (коуч) --- */

  if (coach && habit.status !== 'archived' && habit.status !== 'pending') {
    page.appendChild(el('div', { class: 'card row' },
      el('span', { class: 'muted', text: 'Физическое удаление не предусмотрено — привычка перемещается в архив с сохранением истории.' }),
      el('button', {
        class: 'btn btn-outline-danger btn-sm right', type: 'button', text: 'Архивировать',
        onClick: () => archiveHabit(habit, onChanged)
      })
    ));
  }

  return page;
}

/* ============================== Отдельные действия ============================== */

function archiveHabit(habit, onChanged) {
  return modal({
    title: `Архивировать «${habit.name}»?`,
    body: [el('p', { class: 'confirm-msg', text: 'Привычка перестанет участвовать в напоминаниях и расчёте серий, но вся история и статистика сохранятся. Её можно восстановить позже.' })],
    actions: [
      { label: 'Отмена', kind: 'secondary' },
      {
        label: 'В архив',
        kind: 'danger',
        onClick: async () => {
          await api(`/habits/${habit.id}/archive`, { method: 'POST' });
          toast('Привычка отправлена в архив', 'success');
          onChanged();
        }
      }
    ]
  });
}

function editHabitModal(habit, onChanged) {
  const fName = field('Название', { class: 'input', required: true, value: habit.name || '' });
  const fDesc = field('Описание', { class: 'textarea', rows: '3', value: habit.description || '' }, 'textarea');
  const fGoal = field('Цель', { class: 'input', type: 'number', step: 'any', min: '0', value: habit.goalValue !== null && habit.goalValue !== undefined ? String(habit.goalValue) : '' });
  const fUnit = field('Единица измерения', { class: 'input', value: habit.unit || '' });
  const fComment = field('Комментарий к предложению', { class: 'input', placeholder: 'Зачем нужно изменение' });

  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Предложить изменение' });
  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        await api(`/habits/${habit.id}/proposal`, {
          method: 'POST',
          body: {
            type: 'edit',
            payload: {
              name: fName.input.value.trim(),
              description: fDesc.input.value.trim(),
              goalValue: fGoal.input.value === '' ? null : Number(fGoal.input.value),
              unit: fUnit.input.value.trim() || null
            },
            comment: fComment.input.value.trim() || undefined
          }
        });
        toast('Изменение отправлено на согласование', 'success');
        m.close();
        onChanged();
      } catch (err) {
        toast(err.message || 'Не удалось отправить предложение', 'error');
        submit.disabled = false;
      }
    }
  },
    fName.wrap,
    fDesc.wrap,
    el('div', { class: 'form-row' }, fGoal.wrap, fUnit.wrap),
    fComment.wrap,
    el('p', { class: 'field-hint', text: 'Изменения применяются после согласования второй стороны.' }),
    el('div', { class: 'form-actions' }, submit)
  );

  const m = modal({ title: 'Изменение параметров', body: [form], actions: [{ label: 'Отмена', kind: 'secondary' }] });
  return m;
}

function priorityModal(habit, onChanged) {
  const fPriority = field('Новый приоритет', { class: 'select' }, 'select');
  fPriority.input.append(
    el('option', { value: 'high', selected: habit.priority === 'high', text: 'Высокий' }),
    el('option', { value: 'medium', selected: habit.priority === 'medium', text: 'Средний' }),
    el('option', { value: 'low', selected: habit.priority === 'low', text: 'Низкий' })
  );
  const fComment = field('Комментарий', { class: 'input', placeholder: 'Необязательно' });

  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Предложить' });
  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        await api(`/habits/${habit.id}/proposal`, {
          method: 'POST',
          body: {
            type: 'priority',
            payload: { priority: fPriority.input.value },
            comment: fComment.input.value.trim() || undefined
          }
        });
        toast('Предложение о приоритете отправлено', 'success');
        m.close();
        onChanged();
      } catch (err) {
        toast(err.message || 'Не удалось отправить предложение', 'error');
        submit.disabled = false;
      }
    }
  },
    fPriority.wrap,
    fComment.wrap,
    el('p', { class: 'field-hint', text: 'Приоритет назначает коуч; до согласования действует прежний приоритет.' }),
    el('div', { class: 'form-actions' }, submit)
  );

  const m = modal({ title: 'Изменение приоритета', body: [form], actions: [{ label: 'Отмена', kind: 'secondary' }] });
  return m;
}

function extensionModal(habit, onChanged) {
  const fDuration = field('Новый период', { class: 'select' }, 'select');
  for (const d of DURATIONS) {
    fDuration.input.appendChild(el('option', { value: String(d), text: `${d} дней` }));
  }
  const fComment = field('Комментарий', { class: 'input', placeholder: 'Необязательно' });

  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Отправить на согласование' });
  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        await api(`/habits/${habit.id}/extension`, {
          method: 'POST',
          body: {
            durationDays: Number(fDuration.input.value),
            comment: fComment.input.value.trim() || undefined
          }
        });
        toast('Предложение о продлении отправлено', 'success');
        m.close();
        onChanged();
      } catch (err) {
        toast(err.message || 'Не удалось предложить продление', 'error');
        submit.disabled = false;
      }
    }
  },
    fDuration.wrap,
    fComment.wrap,
    el('p', { class: 'field-hint', text: 'Продление требует взаимного согласования: новый период начнётся после одобрения второй стороной.' }),
    el('div', { class: 'form-actions' }, submit)
  );

  const m = modal({ title: `Продление «${habit.name}»`, body: [form], actions: [{ label: 'Отмена', kind: 'secondary' }] });
  return m;
}

/* ============================== История отметки + обратная связь ============================== */

function feedbackBlock(feedback) {
  const meta = ratingMeta(feedback.rating);
  return el('div', { class: 'mark-feedback' },
    el('span', { class: 'fb-rating', text: `Коуч: ` }),
    el('span', { text: feedback.comment || '—' }),
    meta.label ? el('span', { class: ` ${meta.cls}`.trim(), text: ` · Оценка: ${meta.label}` }) : null,
    feedback.createdAt ? el('span', { class: 'muted', text: ` (${fmtDateTime(feedback.createdAt)})` }) : null
  );
}

function markItem(mark, opts = {}) {
  const canFeedback = Boolean(opts.canFeedback);
  const onChanged = opts.onChanged || (() => rerender());
  const isToday = mark.date === todayStr();

  let feedbackForm = null;
  const head = el('div', { class: 'mark-head' },
    el('span', { class: 'mark-date', text: fmtDate(mark.date, { year: true }) }),
    statusBadge(mark.status),
    isToday ? badge('Сегодня', 'st-await') : null,
    mark.factValue !== null && mark.factValue !== undefined
      ? badge(`Факт: ${mark.factValue}`) : null,
    mark.planValue !== null && mark.planValue !== undefined
      ? badge(`План: ${mark.planValue}`) : null,
    !isToday ? el('span', { class: 'mark-readonly right', text: 'Только просмотр' }) : null
  );

  const item = el('div', { class: `mark-item ${isToday ? 'is-today' : ''}`.trim() }, head);

  if (mark.comment) {
    item.appendChild(el('div', { class: 'mark-comment', text: `Комментарий клиента: ${mark.comment}` }));
  }

  if (mark.photoUrl) {
    item.appendChild(el('a', {
      class: 'mark-photo', href: fileUrl(mark.photoUrl), target: '_blank', rel: 'noopener'
    }, '📎 Открыть фото'));
  }

  if (mark.feedback) item.appendChild(feedbackBlock(mark.feedback));

  if (canFeedback) {
    const toggle = el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button',
      text: mark.feedback ? 'Изменить обратную связь' : 'Оставить обратную связь',
      onClick: () => {
        feedbackForm.style.display = feedbackForm.style.display === 'none' ? 'block' : 'none';
      }
    });
    head.appendChild(toggle);

    const commentInput = el('textarea', {
      class: 'textarea', rows: '2',
      placeholder: 'Комментарий к отметке…',
      value: (mark.feedback && mark.feedback.comment) || ''
    });
    const ratingSelect = el('select', { class: 'select' },
      el('option', { value: '', text: 'Без оценки' }),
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
        toast(err.message || 'Не удалось сохранить обратную связь', 'error');
        saveBtn.disabled = false;
      }
    });

    feedbackForm = el('div', { class: 'grid', style: { display: 'none', gap: '8px', marginTop: '8px' } },
      commentInput,
      el('div', { class: 'row' }, ratingSelect, saveBtn)
    );
    item.appendChild(feedbackForm);
  }

  return item;
}

export { markItem, feedbackBlock, approveHabit, rejectHabitModal };
