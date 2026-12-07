/**
 * views/settings.js — настройки учётной записи: имя, часовой пояс,
 * смена пароля, выход.
 */

import { api } from '../api.js';
import { el, toast, emptyState, errorBox, field, spinner } from '../ui.js';
import { state, navigate } from '../app.js';

const TIMEZONES = [
  'Europe/Kaliningrad',
  'Europe/Moscow',
  'Europe/Minsk',
  'Europe/Kyiv',
  'Europe/Samara',
  'Asia/Yekaterinburg',
  'Asia/Omsk',
  'Asia/Novosibirsk',
  'Asia/Krasnoyarsk',
  'Asia/Irkutsk',
  'Asia/Yakutsk',
  'Asia/Vladivostok',
  'Asia/Kamchatka'
];

export async function settingsPage() {
  if (!state.user) return emptyState('Требуется вход', 'Авторизуйтесь, чтобы открыть настройки.');

  const user = state.user;

  const fName = field('Имя', { class: 'input', value: user.name || '', required: true });
  const fTz = field('Часовой пояс (закрытие дня и напоминания считаются по нему)', { class: 'select' }, 'select');
  const currentTz = user.timezone || 'Europe/Moscow';
  for (const tz of TIMEZONES) {
    fTz.input.appendChild(el('option', { value: tz, selected: tz === currentTz, text: tz.replace(/_/g, ' ') }));
  }
  if (!TIMEZONES.includes(currentTz)) {
    fTz.input.insertBefore(el('option', { value: currentTz, selected: true, text: currentTz.replace(/_/g, ' ') }), fTz.input.firstChild);
  }

  const saveProfileBtn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Сохранить изменения' });
  const profileForm = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      saveProfileBtn.disabled = true;
      try {
        const data = await api('/profile', {
          method: 'PATCH',
          body: { name: fName.input.value.trim(), timezone: fTz.input.value }
        });
        state.user = data.user || state.user;
        toast('Профиль обновлён', 'success');
      } catch (err) {
        toast(err.message || 'Не удалось сохранить профиль', 'error');
      } finally {
        saveProfileBtn.disabled = false;
      }
    }
  },
    fName.wrap,
    fTz.wrap,
    el('p', { class: 'field-hint', text: 'День закрывается в 23:59:59 по часовому поясу клиента, напоминание — в 23:00.' }),
    el('div', { class: 'form-actions' }, saveProfileBtn)
  );

  const fOld = field('Текущий пароль', { class: 'input', type: 'password', required: true, autocomplete: 'current-password' });
  const fNew = field('Новый пароль', { class: 'input', type: 'password', required: true, autocomplete: 'new-password', placeholder: 'Минимум 8 символов' });
  const fNew2 = field('Повторите новый пароль', { class: 'input', type: 'password', required: true, autocomplete: 'new-password' });

  const savePassBtn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Сменить пароль' });
  const passForm = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      if (fNew.input.value.length < 8) { toast('Новый пароль должен содержать не менее 8 символов', 'warning'); return; }
      if (fNew.input.value !== fNew2.input.value) { toast('Пароли не совпадают', 'warning'); return; }
      savePassBtn.disabled = true;
      try {
        await api('/auth/password', {
          method: 'POST',
          body: { oldPassword: fOld.input.value, newPassword: fNew.input.value }
        });
        toast('Пароль изменён', 'success');
        fOld.input.value = '';
        fNew.input.value = '';
        fNew2.input.value = '';
      } catch (err) {
        toast(err.message || 'Не удалось изменить пароль', 'error');
      } finally {
        savePassBtn.disabled = false;
      }
    }
  },
    fOld.wrap,
    el('div', { class: 'form-row' }, fNew.wrap, fNew2.wrap),
    el('div', { class: 'form-actions' }, savePassBtn)
  );

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (e) { /* игнорируем */ }
    state.user = null;
    state.unread = 0;
    toast('Вы вышли из аккаунта', 'success');
    navigate('#/login');
  }

  return el('div', { class: 'page' },
    el('div', { class: 'page-head' },
      el('div', { class: 'page-titles' },
        el('h1', { class: 'page-title', text: 'Настройки' }),
        el('p', { class: 'page-sub', text: `${user.email || ''} · ${user.role === 'coach' ? 'Коуч' : 'Клиент'}` })
      )
    ),
    el('div', { class: 'grid grid-2' },
      el('section', { class: 'card' },
        el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Профиль' })),
        profileForm
      ),
      el('section', { class: 'card' },
        el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Безопасность' })),
        passForm
      )
    ),
    el('section', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', { class: 'card-title', text: 'Сеанс' })),
      el('p', { class: 'muted', text: 'После выхода потребуется войти заново по email и паролю.' }),
      el('button', { class: 'btn btn-outline-danger', type: 'button', text: 'Выйти из аккаунта', onClick: logout })
    )
  );
}
