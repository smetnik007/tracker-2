# Контракт API — Трекер привычек для коуч-практики

Базовый URL: `/api`. Формат данных: JSON (`Content-Type: application/json`), кроме загрузки файлов (multipart/form-data) и скачивания вложений/отчётов.

## Общие правила

- Авторизация — cookie `sid` (httpOnly, SameSite=Lax). После `/api/auth/login` / `/api/auth/activate` cookie ставится автоматически.
- **CSRF**: на все изменяющие запросы (POST, PATCH, DELETE) клиент обязан отправлять заголовок `X-Requested-With: fetch`. Без него — 403.
- Все эндпоинты, кроме помеченных *(публичные)* и `/api/files/*`, требуют авторизацию; иначе `401 {error:'Требуется вход'}`.
- Ошибки: `{error: 'Текст ошибки на русском'}` + подходящий HTTP-код (400 валидация, 403 нет прав, 404 не найдено, 409 конфликт).
- Роли: `coach`, `client`. Клиент видит только свои данные; коуч — только закреплённых клиентов (иначе 403).

## Объекты

```jsonc
User: { id, name, email, role: 'coach'|'client', status: 'active'|'pending'|'deleted',
        timezone, coachId, createdAt }

Habit: {
  id, clientId, coachId, name, description,
  goalValue: number|null, unit: string|null,       // измеримая цель, напр. 20 / «страниц»
  priority: 'high'|'medium'|'low',
  durationDays: 21|30|60|90,
  startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD',
  status: 'pending'|'active'|'awaiting_decision'|'rejected'|'archived',
  createdBy: 'coach'|'client',
  order: number,                                   // порядок для текущего зрителя
  periodNumber: number,
  maxStreak: number,
  createdAt, updatedAt,
  // вычисляемые поля в списке/карточке:
  currentStreak, percent, daysLeft, todayStatus: 'done'|'partial'|'none'|null,
  todayMark: Mark|null, proposalPending: bool,
  canMark: bool,                       // клиент может поставить отметку сегодня
  doneCount, partialCount, missedCount // счётчики за период (для карточки)
}

Mark: { id, habitId, date:'YYYY-MM-DD', status:'done'|'partial'|'none',
        planValue: number|null, factValue: number|null,
        comment: string|null, photoUrl: string|null,
        createdAt,
        feedback: { comment, rating: 'excellent'|'good'|'attention', createdAt }|null }

Checkpoint: { id, habitId, name, goalValue, unit, dueDate:'YYYY-MM-DD',
              factValue: number|null,
              status: 'pending'|'active'|'rejected'|'done'|'overdue',
              proposedBy:'coach'|'client', createdAt }

Proposal: { id, habitId, type:'edit'|'priority'|'extension', payload:object,
            comment: string|null, status:'pending'|'approved'|'rejected',
            proposedBy:'coach'|'client', proposedByName, createdAt,
            decidedAt, decisionComment }

Notification: { id, type, title, body, link:'#/...', readAt:string|null, createdAt }

Achievement: { id, type:'7'|'14'|'30'|'100', habitId, habitName, createdAt }

ChatMessage: { id, senderId, text, createdAt,
               attachments:[{ id, name, size, mime, url }] }

ClientCard: { id, name, email, percent, currentStreak, missed, lastActivity:'YYYY-MM-DD'|null,
              activeHabits, activity:'high'|'normal'|'low', warning: string|null }
```

## Эндпоинты

### Авторизация *(частично публичные)*
| Метод | Путь | Доступ | Тело / параметры | Ответ |
|---|---|---|---|---|
| GET | `/api/auth/setup` *(публ.)* | — | — | `{needed:boolean}` — нужна первичная настройка |
| POST | `/api/auth/setup` *(публ.)* | — | `{name,email,password}` | `{user}` — создаёт **первого** коуча (только пока коучей нет) |
| POST | `/api/auth/login` *(публ.)* | — | `{email,password}` | `{user}` |
| POST | `/api/auth/logout` | auth | — | `{ok:true}` |
| GET | `/api/auth/me` | auth | — | `{user}` |
| POST | `/api/auth/invite` | coach | `{name,email}` | `{invite:{id,link,expiresAt}, message}` |
| GET | `/api/auth/invites` | coach | — | `{invites:[{id,name,email,expiresAt,usedAt,createdAt,link?}]}` |
| POST | `/api/auth/invite/:id/resend` | coach | — | `{invite:{...}}` |
| GET | `/api/auth/invite/:token` *(публ.)* | — | — | `{valid, name, email, expiresAt}` |
| POST | `/api/auth/activate` *(публ.)* | — | `{token,password}` | `{user}` |
| POST | `/api/auth/forgot` *(публ.)* | — | `{email}` | `{ok:true,message}` (всегда одинаковый ответ) |
| GET | `/api/auth/reset/:token` *(публ.)* | — | — | `{valid}` |
| POST | `/api/auth/reset` *(публ.)* | — | `{token,password}` | `{ok:true}` |
| POST | `/api/auth/password` | auth | `{oldPassword,newPassword}` | `{ok:true}` |
| PATCH | `/api/profile` | auth | `{name?,timezone?}` | `{user}` |

Ссылки-приглашения/восстановления: в dev-режиме (MAIL_TRANSPORT=file) возвращаются в ответе API и сохраняются в `data/outbox/*.eml`.

### Привычки
| Метод | Путь | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/habits` | client | — | `{habits:[Habit]}` (свои, все статусы кроме rejected) |
| GET | `/api/habits?clientId=` | coach | — | `{habits:[Habit]}` (привычки клиента) |
| GET | `/api/habits/:id` | owner | — | `{habit, checkpoints, versions, proposals, periods}` |
| POST | `/api/habits` | both | `{name,description,goalValue,unit,priority,durationDays,startDate}` | `{habit}` — статус `pending`, уведомление коучу |
| POST | `/api/habits/:id/approve` | coach | — | `{habit}` |
| POST | `/api/habits/:id/reject` | coach | `{comment}` | `{ok:true}` |
| POST | `/api/habits/:id/proposal` | both | `{type:'edit'\|'priority', payload, comment?}` | `{proposal}` |
| POST | `/api/habits/:id/order` | both | `{order:number}` | `{ok:true}` (без согласования) |
| POST | `/api/habits/:id/archive` | coach | — | `{habit}` |
| POST | `/api/habits/:id/restore` | coach | — | `{habit}` |
| POST | `/api/habits/:id/extension` | both | `{durationDays, comment?}` | `{proposal}` — тип `extension`, взаимное согласование |

### Предложения (согласования)
| Метод | Путь | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/proposals` | both | — | `{proposals:[Proposal]}` — входящие (ожидают решения текущей роли) |
| POST | `/api/proposals/:id/approve` | counterpart | — | `{ok:true, habit?}` |
| POST | `/api/proposals/:id/reject` | counterpart | `{comment?}` | `{ok:true}` |

Кто может решать: proposal от клиента → коуч; от коуча → клиент. Иначе 403.

### Ежедневные отметки
| Метод | Путь | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/marks?habitId=&from=&to=` | owner | — | `{marks:[Mark]}` — без `from`/`to` возвращается вся история привычки (просмотр прошлых дней) |
| POST | `/api/marks` | client | `{habitId,date,status,factValue?,comment?,photo? (file)}` | `{mark}` |
| POST | `/api/marks/:id/feedback` | coach | `{comment?,rating?}` | `{mark}` |
| GET | `/api/marks/calendar?month=YYYY-MM&clientId=` | both | — | `{days: {'YYYY-MM-DD': {'done':n,'partial':n,'missed':n,'total':n}}, habits:[{id,name,marks:{'YYYY-MM-DD':status}}]}` |

`date` должна совпадать с сегодняшней датой в часовом поясе клиента — иначе `400 {error:'Отметки задним числом запрещены'}`. Повторная отправка за сегодня — upsert.

**Статус выводится из фактического значения** (п.7 ТЗ, цель привычки всегда > 0):
`factValue ≥ goalValue` → `done`; `0 < factValue < goalValue` → `partial`;
`factValue = 0` → `none`. Если `factValue` не передан, сохраняется явно выбранный
`status`. Например, при цели 2 литра: факт `2.2` → «выполнено», факт `1.2` →
«частично выполнено».

### Статистика
| Метод | Путь | Доступ | Параметры | Ответ |
|---|---|---|---|---|
| GET | `/api/stats` | both | `clientId?&from?&to?` | см. `Stats` ниже |
| GET | `/api/stats/export` | both | `format=pdf\|excel&clientId?&from&to` | файл (Content-Disposition) |

```jsonc
Stats: {
  range: {from:'YYYY-MM-DD', to:'YYYY-MM-DD'},
  overall: { percent, done, partial, missed, currentStreak, maxStreak, activeHabits },
  habits: [{ habitId, name, priority, unit, goalValue,
             percent, done, partial, missed, currentStreak, maxStreak,
             weekPercent, prevWeekPercent, monthPercent, prevMonthPercent }],
  days: { 'YYYY-MM-DD': { done, partial, missed, total } }  // для календаря/графика
}
```

Формула процента: `percent = round((done + 0.5*partial) / elapsedDays * 100)`, где `elapsedDays` — календарные дни периода от `max(start, from)` до `min(today, to)`; дни без отметки входят в знаминатель как пропуски.

### Клиенты (коуч)
| Метод | Путь | Доступ | Параметры | Ответ |
|---|---|---|---|---|
| GET | `/api/clients` | coach | `q?` (поиск по имени, по мере ввода) | `{clients:[ClientCard]}` |
| GET | `/api/clients/:id` | coach | — | `{client:User, stats:Stats, habits:[Habit]}` |
| DELETE | `/api/clients/:id` | coach | заголовок `X-Confirm: delete` | `{ok:true}` — деактивация + отвязка |

### Промежуточные цели (контрольные точки)
| Метод | Путь | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/checkpoints?habitId=&clientId=` | owner | — | `{checkpoints:[Checkpoint]}` |
| POST | `/api/checkpoints` | both | `{habitId,name,goalValue,unit,dueDate}` | `{checkpoint}` (status `pending`, вторая сторона согласует) |
| POST | `/api/checkpoints/:id/approve` | counterpart | — | `{checkpoint}` |
| POST | `/api/checkpoints/:id/reject` | counterpart | `{comment?}` | `{ok:true}` |
| POST | `/api/checkpoints/:id/fact` | client | `{factValue}` | `{checkpoint}` — `done` только при `factValue ≥ goalValue`, иначе статус без изменения, факт сохранён |

### Чат
| Метод | Путь | Доступ | Тело | Ответ |
|---|---|---|---|---|
| GET | `/api/chat?clientId=` | coach | — | `{messages:[ChatMessage], peer:{id,name}}` |
| GET | `/api/chat` | client | — | `{messages, peer}` |
| POST | `/api/chat` | both | multipart: `text`, `clientId?`, `files` (до 3) | `{message}` |
| POST | `/api/chat/read` | both | — | `{ok:true}` |
| GET | `/api/chat/attachment/:id` | participant | — | скачивание файла |

Лимиты: файлы до 10 МБ, форматы jpg/png/webp/pdf/txt/csv/doc/docx/xls/xlsx/zip, до 3 вложений в сообщении.

### Уведомления
| Метод | Путь | Доступ | Ответ |
|---|---|---|---|
| GET | `/api/notifications` | both | `{items:[Notification], unread:n}` |
| POST | `/api/notifications/read` | both | тело `{ids?:[...], all?:true}` → `{ok:true, unread:n}` |

### Достижения
| Метод | Путь | Доступ | Ответ |
|---|---|---|---|
| GET | `/api/achievements` | both (+`clientId?` для коуча) | `{items:[Achievement]}` |

### Главные панели
| Метод | Путь | Доступ | Ответ |
|---|---|---|---|
| GET | `/api/dashboard/client` | client | `{greeting, motivation, date, habits:[Habit+карточка], checkpoints:[Checkpoint], achievements:[Achievement], unread:n, pendingProposals:[Proposal], pendingHabits:[{id,name,createdAt}], pendingCheckpoints:[Checkpoint]}` |
| GET | `/api/dashboard/coach` | coach | `{clientsCount, avgPercent, highActivity, lowActivity, unreadMessages, proposalsCount, proposals:[Proposal], newHabits:[{id,name,clientName,createdAt}], pendingCheckpoints:[...+clientName], clients:[ClientCard], recent:[Notification], date}` |

### Файлы
`GET /api/files/photos/:name` — фото ежедневных отметок (только владелец/коуч), `GET /api/files/chat/:name` — вложения чата (участники).

### Демо-режим (витрина)

| Метод | Путь | Доступ | Ответ |
|---|---|---|---|
| GET | `/api/demo/info` | публично | `{enabled:boolean, accounts:[{role,name,email,password}]}` — пустой список, если `DEMO_MODE` не включён |
| POST | `/api/demo/seed` | coach | `{created:boolean, reason?, clients?, password}` — заполняет коуча витринными данными; идемпотентно |

Активен только при `DEMO_MODE=1`. Тогда же:

* при старте сервера пустая база (нет ни одного коуча) заполняется автоматически;
* `POST /api/demo/seed` без флага → `404 Демо-режим отключён`, для клиента → `403`;
* в интерфейсе появляются чипы демо-доступов на входе и кнопка «Заполнить
  демо-данными» в панели коуча;
* набор данных формируется `server/lib/demoData.js` — он же использует `npm run seed`.

`GET /api/health` *(публ.)* — проверка живости сервера → `{ok:true, time}`.

## Статусы и правила (сводка)

- Серия: `done` и `partial` продолжают; `none` и пропуск дня прерывают; сегодня без отметки не прерывает (день ещё не закрыт). `maxStreak` не уменьшается.
- Закрытие дня: 23:59:59 по часовому поясу клиента. Напоминание в 23:00 местного времени (при отсутствии отметки).
- Достижения: серия 7/14/30/100 дней по конкретной привычке → значок + уведомление + запись в истории.
- Окончание периода (endDate < сегодня) → статус `awaiting_decision`, уведомление коучу; продление — предложение с согласованием, новый период = старый endDate+1 … +durationDays-1.
- Приоритет назначает коуч; клиент предлагает изменение (proposal `priority`).
- Архив: история и статистика сохраняются, напоминания/серии не считаются, можно восстановить.
