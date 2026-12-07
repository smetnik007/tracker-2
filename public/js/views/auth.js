/**
 * views/auth.js — публичные экраны: вход, восстановление пароля,
 * новый пароль по ссылке, активация аккаунта по приглашению.
 */

import { api } from '../api.js';
import { el, toast, field, emptyState, spinner } from '../ui.js';
import { state, navigate, markSetupCompleted } from '../app.js';
import { demoAccountsHint } from './demo.js';

function authShell(title, subtitle, children) {
  return el('div', { class: 'auth-wrap' },
    el('div', { class: 'auth-card' },
      el('div', { class: 'auth-brand' },
        el('span', { class: 'brand-logo', text: '◎' }),
        el('span', { text: 'Трекер привычек' })
      ),
      el('h1', { class: 'auth-title', text: title }),
      subtitle ? el('p', { class: 'auth-sub', text: subtitle }) : null,
      children
    )
  );
}

function passwordChecks(password) {
  if (!password || password.length < 8) {
    return 'Пароль должен содержать не менее 8 символов';
  }
  return null;
}

function busy(btn, text, busyText) {
  btn.disabled = true;
  btn.textContent = busyText;
  return () => {
    btn.disabled = false;
    btn.textContent = text;
  };
}

/* ============================== Вход ============================== */

export function loginPage() {
  const email = field('Email', {
    type: 'email', class: 'input', required: true,
    autocomplete: 'email', placeholder: 'you@example.com'
  });
  const password = field('Пароль', {
    type: 'password', class: 'input', required: true,
    autocomplete: 'current-password', placeholder: '••••••••'
  });

  const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Войти' });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      const restore = busy(submit, 'Войти', 'Входим…');
      try {
        const data = await api('/auth/login', {
          method: 'POST',
          body: { email: email.input.value.trim(), password: password.input.value }
        });
        state.user = data.user;
        toast('Добро пожаловать!', 'success');
        navigate('#/dashboard');
      } catch (err) {
        toast(err.message || 'Не удалось войти', 'error');
        restore();
      }
    }
  },
    email.wrap,
    password.wrap,
    submit,
    el('div', { class: 'auth-links' },
      el('a', { href: '#/forgot', text: 'Забыли пароль?' }),
      el('a', { href: '#/invite', text: 'Есть приглашение?' })
    ),
    el('div', { class: 'auth-note', text: 'Ещё нет аккаунта? Попросите коуча отправить приглашение на ваш email — ссылка из письма позволит установить пароль.' })
  );

  const hint = demoAccountsHint((demoEmail, demoPassword) => {
    email.input.value = demoEmail;
    password.input.value = demoPassword;
    submit.focus();
  });

  return authShell('Вход', 'Войдите в свой кабинет по email и паролю',
    hint ? [form, hint] : form);
}

/* ============================== Первичная настройка коуча ============================== */

export async function setupPage() {
  // Проверяем, нужна ли настройка (нет ни одного коуча)
  let needed = false;
  try {
    const data = await api('/auth/setup');
    needed = Boolean(data.needed);
  } catch (e) {
    needed = false;
  }

  if (!needed) {
    return authShell('Настройка уже выполнена', null, [
      emptyState('Аккаунт коуча в системе уже создан',
        'Войдите в свой кабинет или попросите коуча пригласить вас по email.'),
      el('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } },
        el('a', { class: 'btn btn-primary', href: '#/login', text: 'Ко входу' })
      )
    ]);
  }

  const name = field('Ваше имя', {
    type: 'text', class: 'input', required: true,
    autocomplete: 'name', placeholder: 'Например: Владислав'
  });
  const email = field('Email', {
    type: 'email', class: 'input', required: true,
    autocomplete: 'email', placeholder: 'you@example.com'
  });
  const pass1 = field('Пароль', {
    type: 'password', class: 'input', required: true,
    autocomplete: 'new-password', placeholder: 'Минимум 8 символов'
  });
  const pass2 = field('Повторите пароль', {
    type: 'password', class: 'input', required: true,
    autocomplete: 'new-password'
  });

  const submit = el('button', {
    class: 'btn btn-primary btn-block', type: 'submit', text: 'Создать аккаунт'
  });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      const p1 = pass1.input.value;
      const p2 = pass2.input.value;
      const err = passwordChecks(p1);
      if (err) { toast(err, 'warning'); return; }
      if (p1 !== p2) { toast('Пароли не совпадают', 'warning'); return; }
      const restore = busy(submit, 'Создать аккаунт', 'Создаём…');
      try {
        const data = await api('/auth/setup', {
          method: 'POST',
          body: {
            name: name.input.value.trim(),
            email: email.input.value.trim(),
            password: p1
          }
        });
        state.user = data.user;
        markSetupCompleted();
        toast('Аккаунт коуча создан. Добро пожаловать!', 'success');
        navigate('#/dashboard');
      } catch (err2) {
        toast(err2.message || 'Не удалось создать аккаунт', 'error');
        restore();
      }
    }
  },
    name.wrap,
    email.wrap,
    pass1.wrap,
    pass2.wrap,
    submit,
    el('div', { class: 'auth-note', text: 'Первичная настройка: создаётся единственный аккаунт коуча. Дальнейшая регистрация коучей закрыта — клиентов добавлять будете через приглашения.' })
  );

  return authShell('Создание аккаунта коуча',
    'Заполните данные — это единственный аккаунт коуча в системе', form);
}

/* ============================== Восстановление пароля ============================== */

export function forgotPage() {
  const email = field('Email', {
    type: 'email', class: 'input', required: true,
    autocomplete: 'email', placeholder: 'you@example.com'
  });
  const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Отправить инструкцию' });
  const result = el('div', {});

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      const restore = busy(submit, 'Отправить инструкцию', 'Отправляем…');
      try {
        await api('/auth/forgot', { method: 'POST', body: { email: email.input.value.trim() } });
      } catch (err) {
        // Ответ всегда одинаковый — ошибки не показываем, чтобы не раскрывать email
      }
      restore();
      form.style.display = 'none';
      result.appendChild(el('div', { class: 'auth-success', text: 'Если аккаунт с таким email существует, инструкция по восстановлению пароля отправлена. Проверьте почту.' }));
      result.appendChild(el('p', { class: 'muted', style: { marginTop: '14px' } },
        el('a', { href: '#/login', text: '← Вернуться ко входу' })
      ));
    }
  },
    email.wrap,
    submit
  );

  return authShell('Восстановление пароля', 'Укажите email — мы отправим ссылку для создания нового пароля', [form, result]);
}

/* ============================== Новый пароль по ссылке ============================== */

export async function resetPage(ctx) {
  const token = ctx.params[0] || '';
  const invalid = () => authShell('Ссылка недействительна', null, [
    emptyState('Ссылка для сброса пароля недействительна или уже использована', 'Запросите новую ссылку на странице восстановления пароля.'),
    el('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } },
      el('a', { class: 'btn btn-primary', href: '#/forgot', text: 'Запросить новую ссылку' })
    )
  ]);

  if (!token) return invalid();

  let valid = false;
  try {
    const data = await api(`/auth/reset/${encodeURIComponent(token)}`);
    valid = Boolean(data.valid);
  } catch (e) {
    valid = false;
  }
  if (!valid) return invalid();

  const pass1 = field('Новый пароль', { type: 'password', class: 'input', required: true, autocomplete: 'new-password', placeholder: 'Минимум 8 символов' });
  const pass2 = field('Повторите пароль', { type: 'password', class: 'input', required: true, autocomplete: 'new-password' });
  const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Сохранить пароль' });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      const p1 = pass1.input.value;
      const p2 = pass2.input.value;
      const err = passwordChecks(p1);
      if (err) { toast(err, 'warning'); return; }
      if (p1 !== p2) { toast('Пароли не совпадают', 'warning'); return; }
      const restore = busy(submit, 'Сохранить пароль', 'Сохраняем…');
      try {
        await api('/auth/reset', { method: 'POST', body: { token, password: p1 } });
        toast('Пароль обновлён. Теперь можно войти.', 'success');
        navigate('#/login');
      } catch (err2) {
        toast(err2.message || 'Не удалось обновить пароль', 'error');
        restore();
      }
    }
  },
    pass1.wrap,
    pass2.wrap,
    submit,
    el('p', { class: 'muted', style: { textAlign: 'center' } }, el('a', { href: '#/login', text: '← Ко входу' }))
  );

  return authShell('Новый пароль', 'Придумайте новый пароль для входа в кабинет', form);
}

/* ============================== Активация по приглашению ============================== */

export async function invitePage(ctx) {
  const token = (ctx.params[0] || '').trim();

  const invalid = (message) => authShell('Приглашение', null, [
    emptyState(message, 'Попросите коуча отправить приглашение повторно.'),
    el('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } },
      el('a', { class: 'btn btn-secondary', href: '#/login', text: 'Ко входу' })
    )
  ]);

  if (!token) return invalid('Приглашение не указано в ссылке');

  let info = null;
  try {
    info = await api(`/auth/invite/${encodeURIComponent(token)}`);
  } catch (e) {
    info = null;
  }

  if (!info || !info.valid) return invalid('Приглашение недействительно или срок его действия истёк');

  const pass1 = field('Пароль', { type: 'password', class: 'input', required: true, autocomplete: 'new-password', placeholder: 'Минимум 8 символов' });
  const pass2 = field('Повторите пароль', { type: 'password', class: 'input', required: true, autocomplete: 'new-password' });
  const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Активировать аккаунт' });

  const form = el('form', {
    onSubmit: async (e) => {
      e.preventDefault();
      const p1 = pass1.input.value;
      const p2 = pass2.input.value;
      const err = passwordChecks(p1);
      if (err) { toast(err, 'warning'); return; }
      if (p1 !== p2) { toast('Пароли не совпадают', 'warning'); return; }
      const restore = busy(submit, 'Активировать аккаунт', 'Активируем…');
      try {
        const data = await api('/auth/activate', { method: 'POST', body: { token, password: p1 } });
        state.user = data.user;
        toast('Аккаунт активирован. Добро пожаловать!', 'success');
        navigate('#/dashboard');
      } catch (err2) {
        toast(err2.message || 'Не удалось активировать аккаунт', 'error');
        restore();
      }
    }
  },
    pass1.wrap,
    pass2.wrap,
    submit
  );

  return authShell(
    'Активация аккаунта',
    `Приглашение для ${info.name || 'клиента'}${info.email ? ` (${info.email})` : ''}. Установите пароль, чтобы войти в кабинет.`,
    form
  );
}
