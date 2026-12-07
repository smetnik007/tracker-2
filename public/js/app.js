/**
 * app.js — точка входа: hash-роутинг, оболочка приложения (меню, шапка,
 * колокольчик уведомлений), состояние сессии и обработчики ошибок API.
 */

import { api, setUnauthorizedHandler } from './api.js';
import { el, toast, spinner, initials } from './ui.js';

import * as auth from './views/auth.js';
import * as dashboard from './views/dashboard.js';
import * as habits from './views/habits.js';
import * as calendar from './views/calendar.js';
import * as stats from './views/stats.js';
import * as clients from './views/clients.js';
import * as chat from './views/chat.js';
import * as notifications from './views/notifications.js';
import * as achievements from './views/achievements.js';
import * as archive from './views/archive.js';
import * as settings from './views/settings.js';

/* ============================== Состояние ============================== */

export const state = {
  user: null,
  unread: 0,
  demo: null // {enabled, accounts} — сведения о демо-режиме сервера
};

export function role() {
  return state.user ? state.user.role : null;
}

export function isCoach() {
  return state.user && state.user.role === 'coach';
}

let cleanups = [];

/** Регистрация очистки для текущего экрана (таймеры, слушатели). */
export function onCleanup(fn) {
  if (typeof fn === 'function') cleanups.push(fn);
}

function runCleanups() {
  for (const fn of cleanups) {
    try { fn(); } catch (e) { /* ignore */ }
  }
  cleanups = [];
}

/* ============================== Роутинг ============================== */

const PUBLIC_ROUTES = ['login', 'forgot', 'reset', 'invite', 'setup'];
const COACH_ONLY = ['clients', 'client'];
const CLIENT_ONLY = ['habits', 'achievements', 'calendar', 'stats'];

const ROUTES = {
  login: { title: 'Вход', view: auth.loginPage },
  forgot: { title: 'Восстановление пароля', view: auth.forgotPage },
  reset: { title: 'Новый пароль', view: auth.resetPage },
  invite: { title: 'Активация аккаунта', view: auth.invitePage },
  setup: { title: 'Первичная настройка', view: auth.setupPage },
  dashboard: { title: 'Главная', view: (ctx) => (isCoach() ? dashboard.coachDashboardPage(ctx) : dashboard.clientDashboardPage(ctx)) },
  habits: { title: 'Мои привычки', view: habits.habitListPage },
  habit: { title: 'Карточка привычки', view: habits.habitCardPage },
  calendar: { title: 'Календарь', view: calendar.calendarPage },
  stats: { title: 'Статистика', view: stats.statsPage },
  clients: { title: 'Мои клиенты', view: clients.clientsPage },
  client: { title: 'Профиль клиента', view: clients.clientProfilePage },
  chat: { title: 'Чат', view: chat.chatPage },
  notifications: { title: 'Уведомления', view: notifications.notificationsPage },
  achievements: { title: 'Достижения', view: achievements.achievementsPage },
  archive: { title: 'Архив', view: archive.archivePage },
  settings: { title: 'Настройки', view: settings.settingsPage }
};

const NAV = {
  coach: [
    { key: 'dashboard', href: '#/dashboard', label: 'Главная', icon: '⌂' },
    { key: 'clients', href: '#/clients', label: 'Мои клиенты', icon: '👥' },
    { key: 'chat', href: '#/chat', label: 'Чат', icon: '✉' },
    { key: 'notifications', href: '#/notifications', label: 'Уведомления', icon: '🔔' },
    { key: 'settings', href: '#/settings', label: 'Настройки', icon: '⚙' }
  ],
  client: [
    { key: 'dashboard', href: '#/dashboard', label: 'Главная', icon: '⌂' },
    { key: 'habits', href: '#/habits', label: 'Мои привычки', icon: '✓' },
    { key: 'calendar', href: '#/calendar', label: 'Календарь', icon: '▦' },
    { key: 'stats', href: '#/stats', label: 'Статистика', icon: '📊' },
    { key: 'chat', href: '#/chat', label: 'Чат', icon: '✉' },
    { key: 'achievements', href: '#/achievements', label: 'Достижения', icon: '★' },
    { key: 'notifications', href: '#/notifications', label: 'Уведомления', icon: '🔔' },
    { key: 'archive', href: '#/archive', label: 'Архив', icon: '🗄' },
    { key: 'settings', href: '#/settings', label: 'Настройки', icon: '⚙' }
  ]
};

function activeNavKey(routeName) {
  if (routeName === 'habit') return 'habits';
  if (routeName === 'client') return 'clients';
  return routeName;
}

export function parseHash() {
  const raw = String(location.hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  return {
    name: segments[0] || '',
    params: segments.slice(1),
    query: new URLSearchParams(queryPart || '')
  };
}

export function navigate(hash) {
  if (location.hash === hash) {
    render();
  } else {
    location.hash = hash;
  }
}

/** Повторная отрисовка текущего экрана (например, после изменения данных). */
export function rerender() {
  render();
}

/* ============================== Заголовки/меню ============================== */

function navList(routeName) {
  const items = NAV[isCoach() ? 'coach' : 'client'] || [];
  const active = activeNavKey(routeName);
  return el('nav', { class: 'nav' },
    items.map((item) => el('a', {
      class: `nav-link ${active === item.key ? 'active' : ''}`.trim(),
      href: item.href,
      onClick: () => closeSidebar()
    },
      el('span', { class: 'nav-icon', text: item.icon }),
      el('span', { class: 'nav-label', text: item.label }),
      item.key === 'notifications' && state.unread > 0
        ? el('span', { class: 'nav-badge', text: String(state.unread) })
        : null
    ))
  );
}

/* ============================== Колокольчик ============================== */

function updateUnreadUI() {
  const countEl = document.querySelector('.bell-count');
  if (countEl) {
    countEl.textContent = String(state.unread);
    countEl.style.display = state.unread > 0 ? '' : 'none';
  }
  const navBadge = document.querySelector('.nav-link[href="#/notifications"] .nav-badge');
  if (navBadge) {
    if (state.unread > 0) navBadge.textContent = String(state.unread);
    else navBadge.remove();
  } else if (state.unread > 0) {
    const link = document.querySelector('.nav-link[href="#/notifications"]');
    if (link) link.appendChild(el('span', { class: 'nav-badge', text: String(state.unread) }));
  }
}

export async function refreshUnread() {
  if (!state.user) return;
  try {
    const data = await api('/notifications');
    state.unread = Number(data.unread) || 0;
    updateUnreadUI();
  } catch (e) {
    /* тихо игнорируем фоновые ошибки */
  }
}

export async function markNotificationsRead(ids) {
  try {
    const body = Array.isArray(ids) && ids.length ? { ids } : { all: true };
    const data = await api('/notifications/read', { method: 'POST', body });
    if (typeof data.unread === 'number') state.unread = data.unread;
    updateUnreadUI();
  } catch (e) {
    toast(e.message || 'Не удалось обновить уведомления', 'error');
  }
}

function bellElement() {
  const countEl = el('span', {
    class: 'bell-count',
    text: String(state.unread),
    style: { display: state.unread > 0 ? '' : 'none' }
  });
  const btn = el('button', { class: 'bell', type: 'button', 'aria-label': 'Уведомления' },
    el('span', { text: '🔔' }),
    countEl
  );
  const menu = el('div', { class: 'bell-menu', style: { display: 'none' } });
  const wrap = el('div', { style: { position: 'relative' } }, btn, menu);

  async function openMenu() {
    menu.style.display = 'block';
    menu.innerHTML = '';
    menu.appendChild(spinner('Загрузка…'));
    try {
      const data = await api('/notifications');
      state.unread = Number(data.unread) || 0;
      updateUnreadUI();
      const items = (data.items || []).slice(0, 6);
      menu.innerHTML = '';
      menu.appendChild(el('div', { class: 'bell-head' },
        el('span', { text: 'Уведомления' }),
        el('a', { href: '#/notifications', text: 'Все →', onClick: () => closeMenu() })
      ));
      if (!items.length) {
        menu.appendChild(el('div', { class: 'bell-empty', text: 'Новых уведомлений нет' }));
      } else {
        for (const item of items) {
          const node = el('a', {
            class: `bell-item ${item.readAt ? '' : 'unread'}`.trim(),
            href: item.link || '#/notifications'
          },
            el('div', { class: 'n-title', text: item.title || '' }),
            item.body ? el('div', { class: 'n-body', text: item.body }) : null
          );
          node.addEventListener('click', () => {
            closeMenu();
            if (!item.readAt) markNotificationsRead([item.id]);
          });
          menu.appendChild(node);
        }
      }
      menu.appendChild(el('button', {
        class: 'btn btn-ghost btn-sm btn-block',
        type: 'button',
        text: 'Отметить все прочитанными',
        onClick: async (e) => {
          e.stopPropagation();
          await markNotificationsRead(null);
          toast('Все уведомления прочитаны', 'success');
          closeMenu();
        }
      }));
    } catch (e) {
      menu.innerHTML = '';
      menu.appendChild(el('div', { class: 'bell-empty', text: 'Не удалось загрузить уведомления' }));
    }
  }

  function closeMenu() {
    menu.style.display = 'none';
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.style.display === 'none') openMenu();
    else closeMenu();
  });

  const onDocClick = (e) => {
    if (!wrap.contains(e.target)) closeMenu();
  };
  document.addEventListener('click', onDocClick);
  onCleanup(() => document.removeEventListener('click', onDocClick));

  return wrap;
}

/* ============================== Оболочка ============================== */

function closeSidebar() {
  const sidebar = document.querySelector('.sidebar');
  const backdrop = document.querySelector('.sidebar-backdrop');
  if (sidebar) sidebar.classList.remove('open');
  if (backdrop) backdrop.classList.remove('show');
}

function toggleSidebar() {
  const sidebar = document.querySelector('.sidebar');
  const backdrop = document.querySelector('.sidebar-backdrop');
  if (!sidebar) return;
  const opened = sidebar.classList.toggle('open');
  if (backdrop) backdrop.classList.toggle('show', opened);
}

async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch (e) { /* игнорируем */ }
  state.user = null;
  state.unread = 0;
  toast('Вы вышли из аккаунта', 'success');
  navigate('#/login');
}

function buildShell(routeName, viewHost) {
  const user = state.user || {};
  const sidebar = el('aside', { class: 'sidebar' },
    el('div', { class: 'brand' },
      el('span', { class: 'brand-logo', text: '◎' }),
      el('span', { text: 'Трекер привычек' })
    ),
    navList(routeName),
    el('div', { class: 'sidebar-footer' },
      el('div', { class: 'user-chip' },
        el('span', { class: 'avatar', text: initials(user.name) }),
        el('div', {},
          el('div', { class: 'user-name', text: user.name || 'Пользователь' }),
          el('div', { class: 'user-role', text: isCoach() ? 'Коуч' : 'Клиент' })
        )
      ),
      el('button', { class: 'btn btn-secondary btn-sm btn-block', type: 'button', text: 'Выйти', onClick: logout })
    )
  );

  const backdrop = el('div', {
    class: 'sidebar-backdrop',
    onClick: () => closeSidebar()
  });

  const topbar = el('header', { class: 'topbar' },
    el('button', {
      class: 'hamburger',
      type: 'button',
      'aria-label': 'Открыть меню',
      text: '☰',
      onClick: toggleSidebar
    }),
    el('h1', { class: 'topbar-title', text: (ROUTES[routeName] || {}).title || '' }),
    el('div', { class: 'topbar-right' }, bellElement())
  );

  const main = el('div', { class: 'main' }, topbar, viewHost);
  return { shell: el('div', { class: 'app' }, backdrop, sidebar, main), sidebar };
}

function errorNode(message, retry) {
  return el('div', { class: 'card' },
    el('p', { class: 'error-text', text: message }),
    retry
      ? el('button', { class: 'btn btn-primary', type: 'button', text: 'Повторить', onClick: retry })
      : null
  );
}

/* ============================== Рендер ============================== */

let renderSeq = 0;

// Требуется ли первичная настройка (в системе ещё нет коуча). Значение кэшируется:
// проверяем один раз за сессию вкладки.
let setupRequiredCache = null;

async function setupRequired() {
  if (setupRequiredCache === null) {
    try {
      const s = await api('/auth/setup');
      setupRequiredCache = Boolean(s.needed);
    } catch (e) {
      setupRequiredCache = false; // сервер не ответил — не блокируем обычный вход
    }
  }
  return setupRequiredCache;
}

/** Вызывается после успешного создания первого коуча. */
export function markSetupCompleted() {
  setupRequiredCache = false;
}

async function render() {
  const seq = ++renderSeq;
  runCleanups();

  const route = parseHash();
  let routeName = route.name;

  if (!routeName) {
    location.hash = state.user ? '#/dashboard' : '#/login';
    return;
  }

  const isPublic = PUBLIC_ROUTES.includes(routeName);

  if (state.user && isPublic) {
    location.hash = '#/dashboard';
    return;
  }

  if (!state.user && !isPublic) {
    location.hash = '#/login';
    return;
  }

  if (state.user && COACH_ONLY.includes(routeName) && !isCoach()) {
    location.hash = '#/dashboard';
    return;
  }

  if (state.user && CLIENT_ONLY.includes(routeName) && isCoach()) {
    location.hash = '#/dashboard';
    return;
  }

  // Коуча ещё нет — вместо формы входа показываем первичную настройку
  if (!state.user && routeName === 'login' && await setupRequired()) {
    location.hash = '#/setup';
    return;
  }

  if (!ROUTES[routeName]) {
    location.hash = state.user ? '#/dashboard' : '#/login';
    return;
  }

  const app = document.getElementById('app');
  const scrollY = window.scrollY;
  const sameRoute = app.dataset.route === routeName;
  app.dataset.route = routeName;

  const ctx = {
    name: routeName,
    params: route.params,
    query: route.query,
    onCleanup,
    navigate
  };

  const ctxView = ROUTES[routeName].view;

  if (isPublic) {
    app.innerHTML = '';
    app.appendChild(spinner());
    try {
      const node = await ctxView(ctx);
      if (seq !== renderSeq) return;
      app.innerHTML = '';
      if (node) app.appendChild(node);
    } catch (e) {
      if (seq !== renderSeq) return;
      app.innerHTML = '';
      app.appendChild(errorNode(e && e.message ? e.message : 'Ошибка загрузки страницы', () => render()));
    }
    return;
  }

  // Авторизованная оболочка
  const viewHost = el('div', { class: 'content' }, spinner());
  const { shell } = buildShell(routeName, viewHost);
  app.innerHTML = '';
  app.appendChild(shell);

  try {
    const node = await ctxView(ctx);
    if (seq !== renderSeq) return;
    viewHost.innerHTML = '';
    if (node) viewHost.appendChild(node);
  } catch (e) {
    if (seq !== renderSeq) return;
    viewHost.innerHTML = '';
    if (e && e.status === 401) return;
    viewHost.appendChild(errorNode(e && e.message ? e.message : 'Ошибка загрузки данных', () => render()));
  }

  if (sameRoute) window.scrollTo(0, scrollY);
  else window.scrollTo(0, 0);

  refreshUnread();
}

/* ============================== Старт ============================== */

setUnauthorizedHandler(() => {
  const hadUser = Boolean(state.user);
  state.user = null;
  state.unread = 0;
  const current = parseHash().name;
  if (PUBLIC_ROUTES.includes(current)) {
    render();
  } else if (hadUser || location.hash !== '#/login') {
    location.hash = '#/login';
  }
});

window.addEventListener('hashchange', () => { render(); });

async function boot() {
  // Демо-режим (витрина): один запрос на сессию, ошибки не блокируют вход.
  try {
    state.demo = await api('/demo/info');
  } catch (e) {
    state.demo = { enabled: false, accounts: [] };
  }
  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    location.hash = '#/dashboard';
  }
  const route = parseHash();
  const isPublic = PUBLIC_ROUTES.includes(route.name);
  if (!isPublic) {
    try {
      const data = await api('/auth/me');
      state.user = data.user || null;
    } catch (e) {
      state.user = null;
    }
  }
  // Первичная настройка обрабатывается в render(): он видит и маршрут по умолчанию,
  // и редирект с защищённых маршрутов на #/login.
  await render();
}

boot();
