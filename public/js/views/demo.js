/**
 * views/demo.js — элементы демо-режима (DEMO_MODE=1) для витрины в портфолио:
 * подсказки с демо-доступами на экране входа и кнопка заполнения демо-данными
 * в панели коуча. Сведения о демо-режиме сервер отдаёт один раз при старте
 * приложения и кладёт в state.demo (app.js), поэтому хелперы синхронные.
 */

import { api } from '../api.js';
import { el, toast } from '../ui.js';
import { state } from '../app.js';

const ROLE_LABEL = { coach: 'Коуч', client: 'Клиент' };

function demoInfo() {
  return state.demo && state.demo.enabled ? state.demo : null;
}

/**
 * Блок с демо-доступами: клик по кнопке подставляет email и пароль в форму входа.
 * @param {(email: string, password: string) => void} onPick
 */
export function demoAccountsHint(onPick) {
  const info = demoInfo();
  if (!info || !info.accounts || !info.accounts.length) return null;

  return el('div', { class: 'demo-hint' },
    el('div', { class: 'demo-hint-title', text: 'Демо-доступы' }),
    el('div', { class: 'demo-chips' },
      info.accounts.map((a) => el('button', {
        class: 'demo-chip', type: 'button',
        title: `${ROLE_LABEL[a.role] || a.role}: ${a.email}`,
        onClick: () => onPick(a.email, a.password),
        text: `${ROLE_LABEL[a.role] || a.role} · ${a.email}`
      }))
    ),
    el('p', {
      class: 'demo-hint-note',
      text: 'Данные демонстрационные: их можно трогать, после переразвёртывания они восстанавливаются.'
    })
  );
}

/** Кнопка «Заполнить демо-данными» для коуча — видна только в демо-режиме. */
export function demoSeedButton({ onDone = null } = {}) {
  if (!demoInfo()) return null;

  const btn = el('button', {
    class: 'btn btn-secondary btn-sm', type: 'button', text: 'Заполнить демо-данными',
    onClick: async () => {
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Заполняем…';
      try {
        const r = await api('/demo/seed', { method: 'POST' });
        toast(r.created
          ? 'Демо-данные добавлены: клиенты, привычки, отметки, статистика'
          : (r.reason || 'Демо-данные уже есть'), r.created ? 'success' : 'info');
        if (onDone) onDone();
      } catch (err) {
        toast(err.message || 'Не удалось заполнить демо-данными', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  });
  return btn;
}
