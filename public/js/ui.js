/**
 * ui.js — базовые UI-компоненты и форматтеры.
 * Весь интерфейс приложения — на русском языке.
 */

const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];

const MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];

const WEEKDAYS_FULL = [
  'воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'
];

/* ============================== DOM ============================== */

export function appendChildren(parent, items) {
  for (const item of items) {
    if (item === null || item === undefined || item === false || item === '') continue;
    if (Array.isArray(item)) {
      appendChildren(parent, item);
    } else if (item instanceof Node) {
      parent.appendChild(item);
    } else {
      parent.appendChild(document.createTextNode(String(item)));
    }
  }
}

/**
 * Создание DOM-элемента.
 * el('div', { class:'card', onClick: fn, text:'…' }, child1, child2)
 */
export function el(tag, props, ...children) {
  const node = document.createElement(tag);

  if (props && typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props)) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class' || key === 'className') {
        node.className = value;
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'html') {
        node.innerHTML = value;
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'dataset' && typeof value === 'object') {
        Object.assign(node.dataset, value);
      } else if (/^on[A-Z]/.test(key) && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (typeof value !== 'object' && key in node) {
        try { node[key] = value; } catch (e) { node.setAttribute(key, value); }
      } else {
        node.setAttribute(key, value);
      }
    }
  } else if (props !== undefined && props !== null) {
    children.unshift(props);
  }

  appendChildren(node, children);
  return node;
}

export const h = el;

/* ============================ Форматтеры ============================ */

/** 'YYYY-MM-DD' → «5 декабря» (с опцией года). */
export function fmtDate(value, opts = {}) {
  if (!value) return '—';
  const s = String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s;
  const out = `${Number(m[3])} ${MONTHS_GEN[Number(m[2]) - 1] || ''}`;
  return opts.year ? `${out} ${m[1]}` : out;
}

/** «5 декабря 2026» */
export function fmtDateFull(value) {
  return fmtDate(value, { year: true });
}

/** ISO-дата/время → «5 декабря 2026, 14:30» */
export function fmtDateTime(value) {
  if (!value) return '—';
  const s = String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return fmtDate(s, { year: true });
  return `${Number(m[3])} ${MONTHS_GEN[Number(m[2]) - 1]} ${m[1]}, ${m[4]}:${m[5]}`;
}

/** «5 декабря» для сегодняшней даты с указанием дня недели. */
export function fmtWeekday(date = new Date()) {
  return `${WEEKDAYS_FULL[date.getDay()]}, ${date.getDate()} ${MONTHS_GEN[date.getMonth()]}`;
}

/** Русская форма множественного числа: plural(5,'день','дня','дней') → «дней» */
export function plural(n, one, few, many) {
  const abs = Math.abs(Math.trunc(Number(n) || 0)) % 100;
  const rest = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (rest > 1 && rest < 5) return few;
  if (rest === 1) return one;
  return many;
}

export function fmtPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.round(n)}%` : '—';
}

export function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

/* ============================ Компоненты ============================ */

export function badge(text, kind = '') {
  return el('span', { class: `badge ${kind}`.trim(), text: String(text) });
}

const PRIORITY_META = {
  high: { label: 'Высокий приоритет', short: 'Высокий', cls: 'pri-high' },
  medium: { label: 'Средний приоритет', short: 'Средний', cls: 'pri-medium' },
  low: { label: 'Низкий приоритет', short: 'Низкий', cls: 'pri-low' }
};

export function priorityMeta(priority) {
  return PRIORITY_META[priority] || { label: 'Приоритет не задан', short: '—', cls: '' };
}

export function priorityBadge(priority) {
  const meta = PRIORITY_META[priority];
  if (!meta) return null;
  return badge(meta.short, meta.cls);
}

const STATUS_META = {
  done: { label: 'Выполнено', cls: 'status-done' },
  partial: { label: 'Частично выполнено', cls: 'status-partial' },
  none: { label: 'Не выполнено', cls: 'status-none' }
};

export function statusMeta(status) {
  return STATUS_META[status] || { label: 'Нет отметки', cls: 'status-empty' };
}

export function statusBadge(status) {
  const meta = statusMeta(status);
  return badge(meta.label, meta.cls);
}

const HABIT_STATUS_META = {
  pending: { label: 'Ожидает согласования', cls: 'st-pending' },
  active: { label: 'Активна', cls: 'st-active' },
  awaiting_decision: { label: 'Ожидает решения', cls: 'st-await' },
  rejected: { label: 'Отклонена', cls: 'st-rejected' },
  archived: { label: 'В архиве', cls: 'st-archived' }
};

export function habitStatusMeta(status) {
  return HABIT_STATUS_META[status] || { label: status || '—', cls: '' };
}

export function habitStatusBadge(status) {
  const meta = HABIT_STATUS_META[status];
  if (!meta || status === 'active') return null;
  return badge(meta.label, meta.cls);
}

const RATING_META = {
  excellent: { label: 'Отлично', cls: 'fb-excellent' },
  good: { label: 'Хорошо', cls: 'fb-good' },
  attention: { label: 'Требует внимания', cls: 'fb-attention' }
};

export function ratingMeta(rating) {
  return RATING_META[rating] || { label: rating || '—', cls: '' };
}

const ACTIVITY_META = {
  high: { label: 'Высокая активность', cls: 'act-high' },
  normal: { label: 'Обычная активность', cls: 'act-normal' },
  low: { label: 'Снижение активности', cls: 'act-low' }
};

export function activityMeta(activity) {
  return ACTIVITY_META[activity] || { label: 'Активность неизвестна', cls: 'act-normal' };
}

export function spinner(label = 'Загрузка…') {
  return el('div', { class: 'loading' },
    el('span', { class: 'spinner' }),
    el('span', { class: 'loading-text', text: label })
  );
}

export function emptyState(text, hint) {
  return el('div', { class: 'empty' },
    el('div', { class: 'empty-icon', text: '◌' }),
    el('div', { class: 'empty-text', text }),
    hint ? el('div', { class: 'empty-hint', text: hint }) : null
  );
}

export function errorBox(message) {
  return el('div', { class: 'error-text', text: message });
}

/** Поле формы: возвращает { wrap, input }. */
export function field(label, attrs = {}, tag = 'input') {
  const input = el(tag, attrs);
  const wrap = el('label', { class: 'field' },
    el('span', { class: 'field-label', text: label }),
    input
  );
  return { wrap, input };
}

/* ============================== Toast ============================== */

export function toast(message, type = 'info') {
  let root = document.getElementById('toasts');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toasts';
    document.body.appendChild(root);
  }
  const icons = { info: 'ℹ', success: '✓', error: '✕', warning: '⚠' };
  const node = el('div', { class: `toast toast-${type}` },
    el('span', { class: 'toast-icon', text: icons[type] || icons.info }),
    el('span', { class: 'toast-msg', text: String(message) })
  );
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add('toast-out');
    setTimeout(() => node.remove(), 320);
  }, 3600);
}

/* ============================== Modal ============================== */

/**
 * modal({ title, body, actions, onClose, wide })
 * actions: [{ label, kind, onClick: (close)=>bool|Promise, keepOpen }]
 * По умолчанию закрывает окно после действия, если onClick не вернул false.
 */
export function modal({ title, body, actions = [], onClose, wide = false } = {}) {
  const overlay = el('div', { class: 'modal-overlay' });
  const dialog = el('div', { class: wide ? 'modal modal-wide' : 'modal', role: 'dialog', 'aria-modal': 'true' });
  const bodyEl = el('div', { class: 'modal-body' });
  appendChildren(bodyEl, Array.isArray(body) ? body : [body]);

  function close() {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    if (typeof onClose === 'function') onClose();
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  const head = el('div', { class: 'modal-head' },
    el('h3', { class: 'modal-title', text: title || '' }),
    el('button', { class: 'modal-close', type: 'button', 'aria-label': 'Закрыть', text: '✕', onClick: close })
  );

  const actionsEl = el('div', { class: 'modal-actions' });
  const list = actions.length ? actions : [{ label: 'Закрыть', kind: 'secondary' }];

  for (const action of list) {
    actionsEl.appendChild(el('button', {
      type: 'button',
      class: `btn ${action.kind ? 'btn-' + action.kind : 'btn-primary'}`,
      text: action.label,
      disabled: Boolean(action.disabled),
      onClick: async () => {
        if (typeof action.onClick === 'function') {
          let result;
          try {
            result = await action.onClick({ close });
          } catch (e) {
            toast(e && e.message ? e.message : 'Ошибка', 'error');
            return;
          }
          if (result === false) return;
        }
        if (!action.keepOpen) close();
      }
    }));
  }

  dialog.append(head, bodyEl, actionsEl);
  overlay.appendChild(dialog);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);

  setTimeout(() => {
    const focusable = dialog.querySelector('input, textarea, select, button.modal-close');
    if (focusable) focusable.focus();
  }, 30);

  return { close, dialog, body: bodyEl, overlay };
}

/**
 * confirmDialog(message, opts) → Promise<boolean>
 * opts: { title, confirmLabel, cancelLabel, danger, requireText, checkboxLabel }
 * requireText — пользователь обязан ввести текст (например, имя клиента).
 */
export function confirmDialog(message, opts = {}) {
  const {
    title = 'Подтверждение действия',
    confirmLabel = 'Подтвердить',
    cancelLabel = 'Отмена',
    danger = true,
    requireText = null,
    checkboxLabel = null
  } = opts;

  return new Promise((resolve) => {
    let okBtn = null;
    let settled = false;
    const body = [el('p', { class: 'confirm-msg', text: message })];

    if (requireText) {
      const input = el('input', { type: 'text', class: 'input', placeholder: requireText, autocomplete: 'off' });
      body.push(el('label', { class: 'field' },
        el('span', { class: 'field-label', text: `Введите «${requireText}» для подтверждения` }),
        input
      ));
      input.addEventListener('input', () => {
        if (okBtn) okBtn.disabled = input.value.trim() !== requireText;
      });
    }

    if (checkboxLabel) {
      const cb = el('input', { type: 'checkbox' });
      body.push(el('label', { class: 'row', style: { gap: '8px', fontSize: '14px' } },
        cb,
        el('span', { text: checkboxLabel })
      ));
      cb.addEventListener('change', () => {
        if (okBtn) okBtn.disabled = !cb.checked;
      });
    }

    const actions = [
      {
        label: cancelLabel,
        kind: 'secondary',
        onClick: () => { settled = true; resolve(false); }
      },
      {
        label: confirmLabel,
        kind: danger ? 'danger' : 'primary',
        disabled: Boolean(requireText || checkboxLabel),
        onClick: () => { settled = true; resolve(true); }
      }
    ];

    const m = modal({ title, body, actions, onClose: () => { if (!settled) resolve(false); } });
    okBtn = m.dialog.querySelectorAll('.modal-actions .btn')[1];
    if (okBtn && !requireText && !checkboxLabel) okBtn.disabled = false;
  });
}

/* ============================== Прочее ============================== */

export function debounce(fn, ms = 300) {
  let timer = null;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), ms);
  };
}

/** Безопасный разбор JSON. */
export function safeParse(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
}

/**
 * Резолв URL файла отметки/вложения.
 * Абсолютные и корневые URL возвращаются как есть.
 */
export function fileUrl(url) {
  if (!url) return '';
  const s = String(url);
  if (/^https?:\/\//i.test(s) || s.startsWith('/')) return s;
  if (s.startsWith('files/')) return `/api/${s}`;
  if (s.startsWith('photos/') || s.startsWith('chat/')) return `/api/files/${s}`;
  return `/api/files/photos/${s}`;
}

/** Небольшой элемент «мета-строка» для карточек. */
export function metaItem(label, value, cls = '') {
  return el('div', { class: 'meta' },
    el('span', { class: 'meta-label', text: label }),
    el('span', { class: `meta-value ${cls}`.trim(), text: value === null || value === undefined || value === '' ? '—' : String(value) })
  );
}

/** Стрелка динамики: сравнение с прошлым периодом в %. */
export function deltaBadge(current, previous) {
  const c = Math.round(Number(current) || 0);
  const p = Math.round(Number(previous) || 0);
  const d = c - p;
  const arrow = d > 0 ? '↑' : d < 0 ? '↓' : '→';
  const cls = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
  const sign = d > 0 ? '+' : '';
  return el('span', {
    class: `delta ${cls}`,
    title: `Прошлый период: ${p}%`,
    text: `${arrow} ${sign}${d}%`
  });
}
