/**
 * api.js — тонкая обёртка над fetch для контракта /api (см. docs/api.md).
 * Авторизация — cookie sid; для изменяющих запросов обязателен
 * заголовок X-Requested-With: fetch (иначе сервер отвечает 403).
 */

const BASE = '/api';

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message || 'Ошибка запроса');
    this.name = 'ApiError';
    this.status = status || 0;
    this.data = data || null;
  }
}

let unauthorizedHandler = null;

/** Регистрирует обработчик 401 (сброс состояния + редирект на #/login). */
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

/** Сборка строки запроса: пропускает null/undefined/пустые значения. */
export function qs(params = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/**
 * Основной запрос к API.
 * @param {string} path  путь вида '/auth/login' (без /api — база добавляется)
 * @param {object} [options]
 * @param {string} [options.method]   GET/POST/PATCH/DELETE
 * @param {object} [options.body]      JSON-тело
 * @param {FormData} [options.formData] multipart-тело (Content-Type не трогаем)
 * @param {boolean} [options.raw]      вернуть Response (скачивание файлов)
 * @param {object} [options.headers]   дополнительные заголовки
 * @returns {Promise<any>}
 */
export async function api(path, options = {}) {
  const { method = 'GET', body, formData, raw = false, headers: extraHeaders = {} } = options;
  const upper = String(method).toUpperCase();
  const headers = { ...extraHeaders };

  if (upper !== 'GET') headers['X-Requested-With'] = 'fetch';

  let payload = null;
  if (formData) {
    payload = formData;
  } else if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(BASE + path, {
      method: upper,
      headers,
      body: payload,
      credentials: 'same-origin'
    });
  } catch (err) {
    throw new ApiError('Нет связи с сервером. Проверьте подключение.', 0, null);
  }

  if (res.status === 401) {
    if (typeof unauthorizedHandler === 'function') unauthorizedHandler();
    throw new ApiError('Требуется вход', 401, null);
  }

  if (raw) return res;

  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch (e) { data = null; }
  }

  if (!res.ok) {
    throw new ApiError((data && data.error) || `Ошибка сервера (${res.status})`, res.status, data);
  }
  return data;
}

/**
 * Открытие экспортов, вложений и файлов в новой вкладке.
 * Cookie-авторизация работает для GET-запросов, поэтому window.open достаточен.
 */
export function download(url) {
  window.open(url, '_blank', 'noopener');
}

/** Локальная сегодняшняя дата в формате YYYY-MM-DD. */
export function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** YYYY-MM-DD для указанного смещения в месяцах от сегодня. */
export function monthStr(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}
