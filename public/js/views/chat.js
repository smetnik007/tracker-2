/**
 * views/chat.js — внутренний чат коуча и клиента.
 * Лента обновляется поллингом раз в 5 секунд вместе со счётчиком уведомлений.
 */

import { api, qs } from '../api.js';
import {
  el, toast, spinner, emptyState, errorBox, initials, fmtDateTime, debounce
} from '../ui.js';
import { state, isCoach, onCleanup, rerender, refreshUnread } from '../app.js';

const POLL_MS = 5000;
const MAX_FILES = 3;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_EXT = ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'zip'];
const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip'
];

function fileKindIcon(mime, name) {
  const m = String(mime || '');
  const ext = String(name || '').split('.').pop().toLowerCase();
  if (m.startsWith('image/')) return '🖼';
  if (ext === 'pdf') return '📕';
  if (['txt', 'csv'].includes(ext)) return '📄';
  if (['zip'].includes(ext)) return '🗜';
  return '📎';
}

function validateFiles(files) {
  for (const file of files) {
    const ext = String(file.name || '').split('.').pop().toLowerCase();
    if (!ALLOWED_MIME.includes(file.type) && !ALLOWED_EXT.includes(ext)) {
      return `Недопустимый формат файла: ${file.name}. Разрешены: ${ALLOWED_EXT.join(', ')}`;
    }
    if (file.size > MAX_FILE_SIZE) {
      return `Файл «${file.name}» больше 10 МБ`;
    }
  }
  return null;
}

export async function chatPage(ctx) {
  const coach = isCoach();
  let selectedId = ctx.query.get('client') || null;
  let clients = [];
  let messages = [];
  let peer = null;
  let files = [];
  let alive = true;

  const root = el('div', { class: 'page' });

  const head = el('div', { class: 'page-head' },
    el('div', { class: 'page-titles' },
      el('h1', { class: 'page-title', text: 'Чат' }),
      el('p', { class: 'page-sub', text: coach ? 'Выберите клиента — переписка открывается в правой колонке.' : 'Переписка с вашим коучем.' })
    )
  );
  root.appendChild(head);

  const layout = el('div', { class: 'chat-layout' });
  const listWrap = coach ? el('div', { class: 'chat-list' }) : null;
  const paneWrap = el('div', {});
  if (listWrap) layout.appendChild(listWrap);
  layout.appendChild(paneWrap);
  root.appendChild(layout);

  /* ---------- Список клиентов (коуч) ---------- */

  async function loadClients() {
    if (!coach) return;
    listWrap.innerHTML = '';
    listWrap.appendChild(el('div', { class: 'chat-list-head', text: 'Клиенты' }));
    listWrap.appendChild(spinner(''));
    try {
      const data = await api('/clients');
      clients = data.clients || [];
      if (!selectedId && clients.length) selectedId = String(clients[0].id);
      drawList();
      loadMessages();
    } catch (err) {
      listWrap.innerHTML = '';
      listWrap.appendChild(el('div', { class: 'chat-list-head', text: 'Клиенты' }));
      listWrap.appendChild(el('div', { class: 'bell-empty', text: 'Не удалось загрузить список' }));
    }
  }

  function drawList() {
    if (!coach) return;
    listWrap.innerHTML = '';
    listWrap.appendChild(el('div', { class: 'chat-list-head', text: 'Клиенты' }));
    if (!clients.length) {
      listWrap.appendChild(el('div', { class: 'bell-empty', text: 'Клиентов пока нет' }));
      return;
    }
    for (const client of clients) {
      const btn = el('button', {
        class: `chat-peer ${String(client.id) === String(selectedId) ? 'active' : ''}`.trim(),
        type: 'button',
        onClick: () => {
          selectedId = String(client.id);
          files = [];
          history.replaceState(null, '', `#/chat?client=${selectedId}`);
          drawList();
          loadMessages();
        }
      },
        el('span', { class: 'avatar', style: { width: '28px', height: '28px', fontSize: '12px' }, text: initials(client.name) }),
        el('span', { text: client.name })
      );
      listWrap.appendChild(btn);
    }
  }

  /* ---------- Лента сообщений ---------- */

  async function loadMessages() {
    if (!alive) return;
    if (coach && !selectedId) {
      paneWrap.innerHTML = '';
      paneWrap.appendChild(emptyState('Выберите клиента', 'Список слева — все ваши клиенты.'));
      return;
    }

    const hadMessages = Boolean(messages.length);
    try {
      const data = await api(`/chat${qs({ clientId: coach ? selectedId : null })}`);
      if (!alive) return;
      messages = data.messages || [];
      peer = data.peer || null;
      if (messages.length) {
        api('/chat/read', {
          method: 'POST',
          body: coach && selectedId ? { clientId: Number(selectedId) } : {}
        }).catch(() => {});
      }
      drawPane(hadMessages);
    } catch (err) {
      if (!alive) return;
      if (!hadMessages) {
        paneWrap.innerHTML = '';
        paneWrap.appendChild(errorBox(err.message || 'Не удалось загрузить переписку'));
      }
    }
  }

  function drawPane(keepScroll) {
    const scrollEl = paneWrap.querySelector('.chat-messages');
    const wasNearBottom = scrollEl
      ? scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 120
      : true;

    paneWrap.innerHTML = '';
    paneWrap.appendChild(buildPane());

    const newScroll = paneWrap.querySelector('.chat-messages');
    if (newScroll) {
      if (keepScroll && !wasNearBottom) newScroll.scrollTop = scrollEl ? scrollEl.scrollTop : 0;
      else newScroll.scrollTop = newScroll.scrollHeight;
    }
  }

  function buildPane() {
    const pane = el('div', { class: 'chat-pane' });
    const peerName = peer ? peer.name : (coach ? 'Клиент' : (state.user && state.user.name) || '');

    pane.appendChild(el('div', { class: 'chat-head' },
      el('span', { class: 'avatar', style: { width: '28px', height: '28px', fontSize: '12px' }, text: initials(peerName) }),
      el('span', { text: peerName || 'Переписка' })
    ));

    const feed = el('div', { class: 'chat-messages' });
    if (!messages.length) {
      feed.appendChild(emptyState('Сообщений пока нет', 'Напишите первое сообщение — оно появится у собеседника сразу.'));
    } else {
      const today = new Date().toISOString().slice(0, 10);
      for (const msg of messages) {
        const own = String(msg.senderId) === String(state.user ? state.user.id : '');
        const item = el('div', { class: `msg ${own ? 'own' : ''}`.trim() });
        if (msg.text) item.appendChild(el('div', { class: 'msg-text', text: msg.text }));
        const attachs = msg.attachments || [];
        if (attachs.length) {
          const box = el('div', { class: 'msg-attach' });
          for (const a of attachs) {
            box.appendChild(el('a', {
              class: 'attach-link',
              href: a.url || `/api/chat/attachment/${a.id}`,
              target: '_blank',
              rel: 'noopener',
              title: 'Скачать вложение'
            },
              fileKindIcon(a.mime, a.name),
              el('span', { text: a.name || 'файл' }),
              el('span', { class: 'muted', text: a.size ? `· ${Math.max(1, Math.round(a.size / 1024))} КБ` : '' })
            ));
          }
          item.appendChild(box);
        }
        item.appendChild(el('div', { class: 'msg-time', text: fmtDateTime(msg.createdAt) }));
        feed.appendChild(item);
      }
    }
    pane.appendChild(feed);

    /* ---------- Форма отправки ---------- */

    const textarea = el('textarea', {
      class: 'textarea',
      placeholder: 'Сообщение… (Enter — отправить, Shift+Enter — новая строка)'
    });
    const fileInput = el('input', { type: 'file', multiple: true, style: { display: 'none' } });
    const attachBtn = el('button', {
      class: 'btn btn-secondary btn-sm', type: 'button', text: '📎 Прикрепить файлы',
      onClick: () => fileInput.click()
    });
    const chips = el('div', { class: 'file-chips' });
    const sendBtn = el('button', { class: 'btn btn-primary', type: 'button', text: 'Отправить' });

    function drawChips() {
      chips.innerHTML = '';
      files.forEach((file, index) => {
        chips.appendChild(el('span', { class: 'file-chip' },
          el('span', { text: file.name }),
          el('button', {
            type: 'button', text: '✕', title: 'Убрать',
            onClick: () => { files.splice(index, 1); drawChips(); }
          })
        ));
      });
    }

    fileInput.addEventListener('change', () => {
      const picked = Array.from(fileInput.files || []);
      const next = [...files, ...picked];
      const error = validateFiles(picked);
      if (error) { toast(error, 'warning'); }
      if (next.length > MAX_FILES) {
        toast(`Можно прикрепить не более ${MAX_FILES} файлов`, 'warning');
      }
      files = next.slice(0, MAX_FILES);
      fileInput.value = '';
      drawChips();
    });

    async function send() {
      const text = textarea.value.trim();
      if (!text && !files.length) { toast('Введите сообщение или прикрепите файл', 'warning'); return; }
      sendBtn.disabled = true;
      try {
        const fd = new FormData();
        if (text) fd.append('text', text);
        if (coach && selectedId) fd.append('clientId', String(selectedId));
        for (const file of files) fd.append('files', file, file.name);
        await api('/chat', { method: 'POST', formData: fd });
        textarea.value = '';
        files = [];
        drawChips();
        await loadMessages();
        refreshUnread();
      } catch (err) {
        toast(err.message || 'Не удалось отправить сообщение', 'error');
      } finally {
        sendBtn.disabled = false;
      }
    }

    sendBtn.addEventListener('click', send);
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    const composer = el('div', { class: 'chat-composer' },
      chips,
      el('div', { class: 'row' }, textarea),
      el('div', { class: 'row' },
        attachBtn,
        fileInput,
        el('span', { class: 'chat-hint', text: `до ${MAX_FILES} файлов, не более 10 МБ: jpg/png/webp/pdf/txt/csv/doc(x)/xls(x)/zip` }),
        sendBtn
      )
    );
    pane.appendChild(composer);
    return pane;
  }

  /* ---------- Запуск ---------- */

  if (coach) {
    await loadClients();
    if (!clients.length) {
      paneWrap.innerHTML = '';
      paneWrap.appendChild(emptyState('Клиенты не найдены', 'Добавьте клиента в разделе «Мои клиенты».'));
    }
  } else {
    paneWrap.innerHTML = '';
    paneWrap.appendChild(spinner('Загрузка переписки…'));
    loadMessages();
  }

  const timer = setInterval(async () => {
    if (!alive) return;
    await loadMessages();
    await refreshUnread();
  }, POLL_MS);

  onCleanup(() => {
    alive = false;
    clearInterval(timer);
  });

  return root;
}
