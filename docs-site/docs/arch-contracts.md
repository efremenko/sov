# Спецификация интеграций (API & Webhooks)

> Интеграционные контракты между системой «СОВ» и внешним ИИ-контролёром (n8n + LLM
> Gateway). Материал основан на фактической реализации: `app/lib/buffer-audit-agent.js`,
> `app/server.js`, `app/lib/movement-batch-stats.js`, миграциях `db/init/022_buffer_audit.sql`,
> `025_movement_suppliers.sql`, `039_buffer_audit_decoded_comment.sql`, `.env.example`
> и `Caddyfile`.

## 1. Обзор интеграции и Anti-Corruption Layer (ACL)

### 1.1. Назначение `BufferAuditAgentAdapter`

`BufferAuditAgentAdapter` реализован фабрикой `createBufferAuditAdapter({ pool, logger, env, fetchImpl })`
в `app/lib/buffer-audit-agent.js`. Это **Anti-Corruption Layer** между доменной моделью
«СОВ» и внешним воркфлоу n8n:

- **Исходящий поток**: адаптер собирает снимок задания из таблиц `return_movement`,
  `return_movement_item`, `return_movement_item_supplier`, `facility` и преобразует его
  во внешний JSON (`buildDispatchPayload`). Внутренние таблицы и их колонки не знают
  о формате n8n.
- **Входящий поток**: callback разбирается и валидируется (`parseCallbackPayload`),
  затем маппится обратно на реальные колонки БД и бизнес-статусы (`handleAuditCallback`).
- **Изоляция сбоев**: ошибки отправки в n8n логируются и не прерывают процесс логиста
  (отправка выполняется в фоне, «выстрелил и забыл»).
- **Санитизация данных**: адаптер очищает комментарий склада от префиксов поставщиков
  и не передаёт системную подсказку `note`, обрезает длину текстовых полей callback.

::: info Границы ответственности
Внешний контур не пишет в БД напрямую и не получает доступ к доменным таблицам.
Единственная точка входа для результатов ИИ — `POST /api/integrations/buffer-audit/callback`,
единственная точка выхода — webhook n8n, заданный переменной `BUFFER_AGENT_WEBHOOK_URL`.
:::

### 1.2. Сводная таблица эндпоинтов

| Направление | Метод + URL / путь | Формат | Механизм авторизации | Таймауты / Retry-политика |
|---|---|---|---|---|
| **Backend → n8n** (диспатч задания) | `POST {$BUFFER_AGENT_WEBHOOK_URL}` (пример из `.env.example`: `https://your-n8n.cloud/webhook/buffer-audit`) | `application/json` | Заголовок `X-Webhook-Secret: {$BUFFER_AGENT_SECRET}` | Явных таймаутов, `AbortController` и автоматических повторов в коде нет; используется `globalThis.fetch` без `signal`. Вызов фоновый, результат не блокирует ответ логисту |
| **n8n → Backend** (callback с результатами) | `POST {APP_BASE_URL}/api/integrations/buffer-audit/callback`; на сервере маршрут `POST /api/integrations/buffer-audit/callback` | `application/json` (лимит тела `512kb`) | Заголовок `X-Webhook-Secret`, сравнение с `BUFFER_AGENT_SECRET` через `safeEqual` (`crypto.timingSafeEqual`) | Явных таймаутов и встроенного retry нет. Повторная доставка безопасна: идемпотентность по `return_movement.audit_at` |
| **Триггер диспатча** (публичный Magic Link) | `POST /api/public/buffer-tasks/:token/submit` | `application/json` | Одноразовый токен в пути (`token`, 32 случайных байта `base64url`, срок 72 ч) | После `COMMIT` вызывается фоновый `dispatchBufferMovement(movement.id)`; ошибки агента не влияют на ответ |
| **Триггер диспатча** (кабинет) | `POST /api/cabinet/movements/:id/recheck` | `application/json` | На уровне Express отдельной авторизации нет; в production маршрут закрыт demo Basic Auth Caddy (если включён) | Ручной повтор отправки; в продакшене дополнительно защищён обратным прокси. Автоматических повторов внутри нет |
| **Смежный контур Magic Link** (не участвует в обмене с n8n) | `GET /api/public/buffer-tasks/:token`, `POST /api/public/buffer-tasks/:token/submit` | `application/json` | Токен в пути | Проверка срока и статуса ссылки в `assertBufferTaskUsable`; истёкшая ссылка → `410 LINK_EXPIRED` |

::: warning Важно про `callback_url`
`callbackUrl` вычисляется один раз при создании адаптера:
`${(APP_BASE_URL || '').replace(/\/+$/, '')}/api/integrations/buffer-audit/callback`.
Если `APP_BASE_URL` не задан, получится относительный путь
`/api/integrations/buffer-audit/callback`, непригодный для внешнего n8n. Для реального
цикла нужен публичный `APP_BASE_URL` (в production — `https://sov.tefremenko.ru`).
:::

## 2. Авторизация и безопасность взаимодействия

### 2.1. Общий секрет `X-Webhook-Secret`

| Направление | Где формируется / проверяется | Поведение в коде |
|---|---|---|
| Исходящий запрос в n8n | `createBufferAuditAdapter`: `const secret = env.BUFFER_AGENT_SECRET || ''` | В `fetchImpl` передаётся заголовок `'X-Webhook-Secret': secret` вместе с `'Content-Type': 'application/json'` |
| Входящий callback | `app.post('/api/integrations/buffer-audit/callback')` в `app/server.js` | `expected = process.env.BUFFER_AGENT_SECRET || ''`, `provided = req.headers['x-webhook-secret']`. Если `!expected` или `!safeEqual(provided, expected)` — `401` с кодом `INVALID_SECRET` |

Имя заголовка в HTTP регистронезависимо; Express приводит имена заголовков к нижнему
регистру, поэтому проверка идёт по `req.headers['x-webhook-secret']`. Один и тот же
секрет `BUFFER_AGENT_SECRET` должен быть настроен и в приложении, и в workflow n8n.

::: warning Пустой секрет
Если `BUFFER_AGENT_WEBHOOK_URL` задан, а `BUFFER_AGENT_SECRET` пуст, адаптер отправит
пустой заголовок `X-Webhook-Secret`, а входящий callback будет отклонять **любые**
запросы с `401 INVALID_SECRET`, пока секрет не задан. Пока `BUFFER_AGENT_WEBHOOK_URL`
не задан, отправка пропускается (`{ ok: false, skipped: true }`) с предупреждением в лог.
:::

### 2.2. Защита от timing-атак

В коде используется не HMAC-подпись, а сравнение общего секрета постоянного времени:

```js
// app/lib/buffer-audit-agent.js
function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
```

- Применяется Node.js `crypto.timingSafeEqual` (аналог `hmac.compare_digest` в Python),
  не `===`; предварительное сравнение длины исключает исключение `RangeError` и утечку
  по длине.
- HMAC-подписи тела, nonce, timestamp и отдельного заголовка с датой в коде **нет**.

### 2.3. Дополнительные меры защиты и проверки сущности

- **Лимит тела запроса**: `app.use(express.json({ limit: '512kb' }))` — слишком большое
  тело отклоняется Express (`413`).
- **Проверка существования задания**: в транзакции `SELECT … FROM return_movement WHERE id = $1 FOR UPDATE`;
  если строки нет — `404 «Задание не найдено»`.
- **Проверка готовности задания**: если `completed_at IS NULL` (логист ещё не внёс факт),
  callback возвращает `409 NOT_SUBMITTED` и не применяет изменения.
- **Идемпотентность**: при заполненном `audit_at` повторный callback возвращает `200`
  без изменений (подробно — в разделе 5).
- **Внешний периметр**: в `Caddyfile` маршрут `/api/integrations/buffer-audit/callback`
  исключён из demo Basic Auth (`not path … /api/integrations/buffer-audit/callback`),
  поэтому единственная защита на уровне приложения для него — `X-Webhook-Secret`.
- **Что НЕ проверяется в callback**: Magic Link-токен, `expires_at`, `task_status`
  (`pending` / `completed` / `expired`) и `completed_manually`. Эти проверки относятся
  к публичным Magic Link-маршрутам (`assertBufferTaskUsable`, `/submit`), а не к обмену
  с ИИ-агентом.

::: info Токен задания и срок жизни
Magic Link-токен генерируется как `crypto.randomBytes(32).toString('base64url')`,
срок по умолчанию — `DEFAULT_EXPIRY_HOURS = 72` часа. В AI-callback токен не передаётся
и не проверяется — корреляция идёт только по `task_id` (`return_movement.id`).
:::

## 3. Исходящий контракт: диспатч задания на ИИ-аудит (Backend → n8n)

### 3.1. HTTP-запрос

Метод: `POST`. URL: значение `BUFFER_AGENT_WEBHOOK_URL`. Выполняется из
`dispatchTaskForAudit(movement)` после `loadMovementForDispatch(movementId)`.

```http
POST /webhook/buffer-audit HTTP/1.1
Host: your-n8n.cloud
Content-Type: application/json
X-Webhook-Secret: <BUFFER_AGENT_SECRET>

{ ...JSON-тело из примера ниже... }
```

Ожидаемый ответ n8n: любой `2xx` (`response.ok === true`). n8n должен быстро принять
задание и отправить результат отдельным асинхронным запросом на `callback_url`.

### 3.2. Поля payload

#### Верхний уровень

| Путь к полю | Тип данных | Обязательность | Описание бизнес-смысла / источник |
|---|---|---|---|
| `task_id` | целое число / строка с цифрами (`return_movement.id`, bigint) | обязательно | Идентификатор задания на перемещение в буфер; используется для корреляции callback |
| `task_number` | строка | обязательно | Человекочитаемый номер задания (`return_movement.number`), например `ПЗ-20261214-000001` |
| `store_name` | строка | обязательно | Название магазина (`facility.name`), при отсутствии — код точки (`facility.code`) |
| `mtz_email` | строка | обязательно (может быть пустой) | Email сотрудника МТЗ для контракта. В `loadMovementForDispatch` сейчас выполняется `'' AS mtz_email`, поэтому фактически передаётся пустая строка |
| `callback_url` | строка (URL) | обязательно | Адрес, на который n8n должен отправить результат: `{APP_BASE_URL}/api/integrations/buffer-audit/callback` |
| `items` | массив объектов | обязательно | Позиции задания (`return_movement_item`), по строкам `line_no`; может быть пустым массивом |

#### Элемент `items[]`

| Путь к полю | Тип данных | Обязательность | Описание бизнес-смысла / источник |
|---|---|---|---|
| `items[].item_id` | целое число / строка с цифрами (`return_movement_item.id`, bigint) | обязательно | Идентификатор позиции задания; возвращается агентом в `items_analysis[].item_id` |
| `items[].sku` | строка | обязательно | Артикул товара (`return_movement_item.sku`) |
| `items[].name` | строка | обязательно | Наименование товара (`product_name`) |
| `items[].location_name` | строка | обязательно (может быть пустой) | Человекочитаемое место отбора (`location_name`, иначе `location_code`, иначе `''`): например, «Торговый зал · зона А-3» |
| `items[].planned_qty` | целое число (≥ 0) | обязательно | План по позиции (`plan_qty`); в БД `plan_qty > 0`, но адаптер приводит `Number(...) || 0` |
| `items[].fact_b02` | целое число (≥ 0) | обязательно | Фактически перемещено в буфер возврата (Б-02). Источник: `fact_buffer_qty`; если `null`/`undefined` — фолбэк на `warehouse_actual_qty`, затем на `plan_qty`; иначе `0` |
| `items[].fact_u01` | целое число (≥ 0) | обязательно | Фактически перемещено в уценку (У-01). Источник: `fact_markdown_qty`, иначе `0` |
| `items[].comment` | строка | обязательно (может быть пустой) | Очищенный комментарий склада для ИИ: без префиксов «ООО «…»:», без системной подсказки `note`. При наличии комментариев поставщиков склеиваются их уникальные тексты; иначе очищается `warehouse_comment`; пустой — `''` |
| `items[].suppliers` | массив объектов | обязательно (может быть пустым) | Разбивка позиции по поставщикам (`return_movement_item_supplier`), отсортированная по `plan_qty DESC, supplier_name` |

#### Элемент `items[].suppliers[]`

| Путь к полю | Тип данных | Обязательность | Описание бизнес-смысла / источник |
|---|---|---|---|
| `suppliers[].supplier_id` | целое число / строка с цифрами (`supplier.id`, bigint) | обязательно | Идентификатор поставщика |
| `suppliers[].supplier_name` | строка | обязательно | Наименование поставщика из снимка `supplier_name` |
| `suppliers[].supply_numbers` | строка | обязательно | Номера поставок через запятую (`supply_numbers`), иначе `''` |
| `suppliers[].planned_qty` | целое число (≥ 0) | обязательно | План по данному поставщику (`plan_qty` строки разбивки) |
| `suppliers[].fact_b02` | целое число (≥ 0) | обязательно | Факт Б-02 по поставщику: `fact_buffer_qty` → `actual_qty` → `planned_qty` |
| `suppliers[].fact_u01` | целое число (≥ 0) | обязательно | Факт У-01 по поставщику: `fact_markdown_qty`, иначе `0` |
| `suppliers[].comment` | строка | обязательно (может быть пустой) | Комментарий склада именно по этому поставщику (`comment`, иначе `''`) |

::: warning Суммарного `actual_qty` в контракте нет
В исходящем payload фактические количества передаются раздельно: `fact_b02`
(буфер возврата) и `fact_u01` (уценка). Внутренние поля `warehouse_actual_qty` /
`actual_qty` используются только как фолбэк при формировании `fact_b02`, но в JSON
не попадают.
:::

### 3.3. Пример исходящего JSON

```json
{
  "task_id": 42,
  "task_number": "ПЗ-20261214-000001",
  "store_name": "«Сделай сам» — Новосибирск",
  "mtz_email": "",
  "callback_url": "https://sov.tefremenko.ru/api/integrations/buffer-audit/callback",
  "items": [
    {
      "item_id": 7,
      "sku": "KUH-005",
      "name": "Смеситель с фильтром",
      "location_name": "Торговый зал · зона А-3",
      "planned_qty": 10,
      "fact_b02": 8,
      "fact_u01": 1,
      "comment": "Одна упаковка повреждена",
      "suppliers": [
        {
          "supplier_id": 4,
          "supplier_name": "ООО «АкваТерм»",
          "supply_numbers": "П-00403",
          "planned_qty": 7,
          "fact_b02": 6,
          "fact_u01": 1,
          "comment": "Одна упаковка повреждена"
        },
        {
          "supplier_id": 11,
          "supplier_name": "ООО «МеталлоФурнитура»",
          "supply_numbers": "П-00297",
          "planned_qty": 3,
          "fact_b02": 2,
          "fact_u01": 0,
          "comment": ""
        }
      ]
    },
    {
      "item_id": 8,
      "sku": "SAN-002",
      "name": "Душевая кабина",
      "location_name": "Склад · ячейка А-01-05",
      "planned_qty": 5,
      "fact_b02": 5,
      "fact_u01": 0,
      "comment": "",
      "suppliers": [
        {
          "supplier_id": 9,
          "supplier_name": "ООО «СантехПром»",
          "supply_numbers": "П-00312",
          "planned_qty": 5,
          "fact_b02": 5,
          "fact_u01": 0,
          "comment": ""
        }
      ]
    }
  ]
}
```

::: details JSON Schema (Outbound)
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://sov.tefremenko.ru/schemas/buffer-audit-outbound.schema.json",
  "title": "BufferAuditOutboundTask",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "task_id",
    "task_number",
    "store_name",
    "mtz_email",
    "callback_url",
    "items"
  ],
  "properties": {
    "task_id": {
      "$ref": "#/$defs/bigintId",
      "description": "Идентификатор задания return_movement.id"
    },
    "task_number": {
      "type": "string",
      "description": "Номер задания return_movement.number"
    },
    "store_name": {
      "type": "string",
      "description": "Название магазина (facility.name || facility.code)"
    },
    "mtz_email": {
      "type": "string",
      "description": "Email МТЗ; в текущем loadMovementForDispatch всегда пустая строка"
    },
    "callback_url": {
      "type": "string",
      "description": "URL callback: {APP_BASE_URL}/api/integrations/buffer-audit/callback"
    },
    "items": {
      "type": "array",
      "items": { "$ref": "#/$defs/item" }
    }
  },
  "$defs": {
    "bigintId": {
      "oneOf": [
        { "type": "integer", "minimum": 1 },
        { "type": "string", "pattern": "^[0-9]+$" }
      ]
    },
    "item": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "item_id",
        "sku",
        "name",
        "location_name",
        "planned_qty",
        "fact_b02",
        "fact_u01",
        "comment",
        "suppliers"
      ],
      "properties": {
        "item_id": { "$ref": "#/$defs/bigintId" },
        "sku": { "type": "string" },
        "name": { "type": "string" },
        "location_name": { "type": "string" },
        "planned_qty": { "type": "integer", "minimum": 0 },
        "fact_b02": { "type": "integer", "minimum": 0 },
        "fact_u01": { "type": "integer", "minimum": 0 },
        "comment": { "type": "string" },
        "suppliers": {
          "type": "array",
          "items": { "$ref": "#/$defs/supplier" }
        }
      }
    },
    "supplier": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "supplier_id",
        "supplier_name",
        "supply_numbers",
        "planned_qty",
        "fact_b02",
        "fact_u01",
        "comment"
      ],
      "properties": {
        "supplier_id": { "$ref": "#/$defs/bigintId" },
        "supplier_name": { "type": "string" },
        "supply_numbers": { "type": "string" },
        "planned_qty": { "type": "integer", "minimum": 0 },
        "fact_b02": { "type": "integer", "minimum": 0 },
        "fact_u01": { "type": "integer", "minimum": 0 },
        "comment": { "type": "string" }
      }
    }
  }
}
```
:::

::: info bigint-идентификаторы
В примерах и тестах `task_id`, `item_id`, `supplier_id` — целые числа. При чтении
из PostgreSQL тип `bigint` может прийти в Node.js строкой; адаптер передаёт значение
`id` как есть, а входящий парсер приводит `task_id` / `item_id` через `String(...)`
и `Number(...)`. Схема допускает обе формы.
:::

### 3.4. Обработка ошибок при отправке

`dispatchTaskForAudit` **никогда не выбрасывает исключение наружу**:

| Ситуация | Поведение кода | Влияние на сабмит логиста |
|---|---|---|
| `BUFFER_AGENT_WEBHOOK_URL` пуст | `logger.warn(...)`, возврат `{ ok: false, skipped: true }` | Нет: данные уже сохранены в БД |
| n8n недоступен / сетевая ошибка / исключение `fetch` | `logger.error(...)`, возврат `{ ok: false, error: error.message }` | Нет |
| n8n вернул не-2xx (`4xx`, `5xx`) | `logger.error(...)`, возврат `{ ok: false, status: response.status }` | Нет |
| Таймаут | Собственного таймаута в коде нет; ожидается поведение `globalThis.fetch` по умолчанию | Нет: запрос не блокирует ответ, так как вызов не ожидается (`await`) |

Последовательность при сабмите факта (`POST /api/public/buffer-tasks/:token/submit`):

1. Транзакция сохраняет факты, пересчитывает партии и фиксирует `completed_at`.
2. После `COMMIT` вызывается `dispatchBufferMovement(movement.id)` без `await`.
3. Клиент сразу получает `{ ok: true, movement_id, number }`. Ошибки n8n попадают
   только в серверный лог (внутри `dispatchBufferMovement` — `.catch(console.error)`,
   внутри адаптера — `logger.error`).

**Повторная отправка вручную**: `POST /api/cabinet/movements/:id/recheck`:

- `400 MANUAL_COMPLETION` — задание подсчитано вручную (`completed_manually = true`);
- `404` — задание не найдено;
- `409 NOT_COMPLETED` — ещё нет `completed_at`;
- `409 ALREADY_AUDITED` — уже есть `audit_at`;
- `503 AGENT_NOT_CONFIGURED` — пуст `BUFFER_AGENT_WEBHOOK_URL`;
- иначе запускает `dispatchBufferMovement(id)` и отвечает `200 { ok: true, movement_id, number }`.

::: tip Политика доставки
Автоматических повторов и очереди доставки в коде нет. Ответственность за повторную
отправку лежит на операторе (кнопка/эндпоинт `/recheck`) или на внешнем workflow n8n.
Ручное завершение подсчёта (`POST /api/cabinet/movements/:id/complete`) диспатч агенту
не выполняет.
:::

## 4. Входящий контракт: асинхронный callback с результатами аудита (n8n → Backend)

### 4.1. HTTP-запрос

Метод и путь роута в коде: `app.post('/api/integrations/buffer-audit/callback', …)`.
Полный URL берётся агентом из поля `callback_url` исходящего задания (генерируется
из `APP_BASE_URL`). Обязательные заголовки:

```http
POST /api/integrations/buffer-audit/callback HTTP/1.1
Host: sov.tefremenko.ru
Content-Type: application/json
X-Webhook-Secret: <BUFFER_AGENT_SECRET>

{ ...JSON-тело из примера ниже... }
```

Ограничение размера тела — `512kb` (`express.json({ limit: '512kb' })`).

### 4.2. Поля входящего JSON

#### Верхний уровень

| Путь к полю | Тип данных | Обязательность | Описание бизнес-смысла / маппинг в БД |
|---|---|---|---|
| `task_id` | целое положительное число или строка с цифрами | обязательно | Идентификатор задания `return_movement.id`; после `Number(taskId)` должен быть целым `> 0`, иначе `400 «Некорректный task_id»` |
| `analysis` | объект | обязательно | Блок результата ИИ-аудита; отсутствие или не-объект/массив → `400 «Не передан блок analysis»` |
| `analysis.has_discrepancies` | boolean | необязательно (по умолчанию `false`) | Привод к `Boolean`; пишется в `return_movement.has_discrepancies` |
| `analysis.requires_manual_check` | boolean | необязательно (по умолчанию `false`) | Общий флаг ручной проверки; привод к `Boolean`; пишется в `return_movement.requires_manual_check` |
| `analysis.summary_for_mtz` | строка или `null` | необязательно | Текстовое резюме для МТЗ; `String(...)` с обрезкой до **8000** символов; пишется в `return_movement.ai_summary`. Отсутствие → `null` |
| `analysis.items_analysis` | массив объектов | необязательно | Результат по позициям; если не массив — трактуется как `[]`. Элементы описаны ниже |

#### Элемент `analysis.items_analysis[]`

| Путь к полю | Тип данных | Обязательность | Описание бизнес-смысла / маппинг в БД |
|---|---|---|---|
| `item_id` | целое число или строка | обязательно | Идентификатор позиции `return_movement_item.id`; пустое значение → `400`. Если позиция не найдена в задании — элемент **молча пропускается** |
| `sku` | строка или `null` | необязательно | Артикул из запроса; парсер сохраняет его в нормализованный объект, но в БД при применении callback **не записывается** |
| `verified_qty` | целое число ≥ 0 или `null` | необязательно | Подтверждённое ИИ количество к возврату. Должно быть целым неотрицательным (иначе `400`). При `null`/отсутствии в БД остаётся прежнее значение (`COALESCE($2, verified_qty)`); `0` сохраняется как `0`. При числе — каскадно распределяется по `return_movement_item_supplier.verified_qty` |
| `reason` | строка, enum | необязательно (по умолчанию `none`) | Код расхождения: `none`, `shortage`, `damaged_packaging`, `defect`, `typo_suspected`, `other`. Неизвестный код → `400`. Пишется в `return_movement_item.discrepancy_reason` |
| `requires_manual_check` | boolean | необязательно (по умолчанию `false`) | Флаг ручной проверки по позиции. Итоговый `return_movement_item.requires_manual_check = Boolean(флаг) || reason === 'typo_suspected'` |
| `note` | строка или `null` | необязательно | Пояснение ИИ по позиции; обрезка до **4000** символов; пишется в `return_movement_item.ai_note` |
| `decoded_comment` | строка или `null` | необязательно | Расшифровка комментария склада (например, исправление раскладки клавиатуры); `trim()` и обрезка до **4000** символов; пустая строка → `null`; пишется в `return_movement_item.decoded_comment` |

#### Коды расхождений `reason`

| Код | Отображаемая метка (`REASON_LABELS`) |
|---|---|
| `none` | Расхождений нет |
| `shortage` | Недостача |
| `damaged_packaging` | Повреждена упаковка |
| `defect` | Брак |
| `typo_suspected` | Похоже на опечатку |
| `other` | Другое |

::: warning Допустимые значения и пропуски
`reason` проверяется по массиву `REASON_CODES`; неизвестный код отклоняется с `400`.
Неизвестные `item_id` и лишние поля JSON не вызывают ошибку: неизвестные позиции
пропускаются (`if (!row) continue`), а `analysis.items_analysis` может отсутствовать
целиком (будет `[]`). Поле `sku` принимается, но не влияет на данные в БД.
:::

### 4.3. Пример входящего JSON (расхождение + верификация)

```json
{
  "task_id": 42,
  "analysis": {
    "has_discrepancies": true,
    "requires_manual_check": true,
    "summary_for_mtz": "По позиции KUH-005 «Смеситель с фильтром» подтверждено 8 шт. в буфере (Б-02) и 1 шт. в уценке (У-01). Выявлена недостача 1 шт., требуется ручная проверка.",
    "items_analysis": [
      {
        "item_id": 7,
        "sku": "KUH-005",
        "verified_qty": 8,
        "reason": "shortage",
        "requires_manual_check": true,
        "note": "По плану 10 шт., в буфере 8 шт., в уценке 1 шт. Недостача 1 шт.",
        "decoded_comment": "Одна упаковка повреждена"
      },
      {
        "item_id": 8,
        "sku": "SAN-002",
        "verified_qty": 5,
        "reason": "none",
        "requires_manual_check": false,
        "note": null,
        "decoded_comment": null
      }
    ]
  }
}
```

::: details JSON Schema (Inbound Callback)
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://sov.tefremenko.ru/schemas/buffer-audit-callback.schema.json",
  "title": "BufferAuditCallback",
  "type": "object",
  "required": ["task_id", "analysis"],
  "properties": {
    "task_id": {
      "oneOf": [
        { "type": "integer", "minimum": 1 },
        { "type": "string", "pattern": "^[0-9]+$" }
      ],
      "description": "return_movement.id; после Number() должен быть целым > 0"
    },
    "analysis": {
      "type": "object",
      "properties": {
        "has_discrepancies": {
          "type": "boolean",
          "default": false
        },
        "requires_manual_check": {
          "type": "boolean",
          "default": false
        },
        "summary_for_mtz": {
          "type": ["string", "null"],
          "maxLength": 8000
        },
        "items_analysis": {
          "type": "array",
          "items": { "$ref": "#/$defs/item" }
        }
      }
    }
  },
  "$defs": {
    "item": {
      "type": "object",
      "required": ["item_id"],
      "properties": {
        "item_id": {
          "oneOf": [
            { "type": "integer", "minimum": 1 },
            { "type": "string", "pattern": "^[0-9]+$" }
          ],
          "description": "return_movement_item.id"
        },
        "sku": {
          "type": ["string", "null"],
          "description": "Принимается парсером, в БД не записывается"
        },
        "verified_qty": {
          "type": ["integer", "null"],
          "minimum": 0
        },
        "reason": {
          "type": "string",
          "enum": [
            "none",
            "shortage",
            "damaged_packaging",
            "defect",
            "typo_suspected",
            "other"
          ],
          "default": "none"
        },
        "requires_manual_check": {
          "type": "boolean",
          "default": false
        },
        "note": {
          "type": ["string", "null"],
          "maxLength": 4000
        },
        "decoded_comment": {
          "type": ["string", "null"],
          "maxLength": 4000
        }
      }
    }
  }
}
```
:::

### 4.4. Побочные эффекты применения callback

При успешной обработке в одной транзакции выполняются:

1. **Обновление позиций** `return_movement_item`:
   `verified_qty = COALESCE(присланное, текущее)`, `discrepancy_reason`, `ai_note`,
   `decoded_comment`, `requires_manual_check`.
2. **Распределение `verified_qty` по поставщикам**: при непустом `verified_qty`
   `distributeVerifiedQty` обновляет `return_movement_item_supplier.verified_qty`
   каскадом по строкам поставщиков в порядке `plan_qty DESC, id`: сначала закрывается
   самая крупная поставка, остаток — следующей; сверх плана не распределяется.
3. **Пересчёт партий**: `loadMovementBatchStats` → `computeMovementBatchStatuses(stats, doubtItemIds)`
   → `applyMovementBatchStatuses(..., 'ИИ-контролёр')` → `syncMovementBatchCounts(...)`.
   Партия получает `awaiting_confirmation`, если суммарный факт по партии больше плана
   (излишек), равен нулю или по любой локации партии ИИ поставил `requires_manual_check`
   либо `reason = 'typo_suspected'`; иначе — `awaiting_submission`.
4. **Обновление задания** `return_movement`: `ai_summary`, `has_discrepancies`,
   `requires_manual_check`, `task_status = 'completed'`, `completed_at = COALESCE(completed_at, now())`,
   `audit_at = now()`.

## 5. Матрица кодов ответов и политика идемпотентности

### 5.1. Коды ответов callback-эндпоинта

| HTTP-код | Условие в коде | Тело ответа | Комментарий |
|---|---|---|---|
| `200 OK` | Первичная успешная обработка; транзакция закоммичена | `{ "ok": true, "alreadyProcessed": false, "items": <число элементов в items_analysis> }` | `items` равен длине присланного `analysis.items_analysis`, включая пропущенные неизвестные `item_id` |
| `200 OK` | Идемпотентный повтор: у задания уже заполнен `audit_at` | `{ "ok": true, "alreadyProcessed": true, "items": 0 }` | Транзакция откатывается (`ROLLBACK`), данные не меняются |
| `400 Bad Request` | Некорректное тело: не объект/массив, нет `task_id`, нет `analysis`, некорректная строка `items_analysis`, нет `item_id`, неизвестный `reason`, `verified_qty` не целое ≥ 0, либо `Number(task_id)` не целое `> 0` | `{ "error": "<сообщение>" }` | `code` отсутствует; проверка выполняется до транзакции |
| `401 Unauthorized` | `BUFFER_AGENT_SECRET` пуст ИЛИ `X-Webhook-Secret` отсутствует/не совпадает (включая разную длину) | `{ "error": "Неверный секрет вебхука", "code": "INVALID_SECRET" }` | Самая первая проверка контроллера, до разбора тела |
| `404 Not Found` | Задание `return_movement` с переданным `task_id` не найдено | `{ "error": "Задание не найдено" }` | `code` отсутствует |
| `409 Conflict` | Задание найдено, `audit_at` пуст, но `completed_at` пуст (логист ещё не внёс фактические данные) | `{ "error": "Логист ещё не внёс фактические данные", "code": "NOT_SUBMITTED" }` | Транзакция откатывается; можно повторить позже после сабмита логиста |
| `413 Payload Too Large` | Тело запроса больше `512kb` (ограничение `express.json`) | `{ "error": "<сообщение Express>" }` | Обрабатывается общим error handler, не контроллером |
| `500 Internal Server Error` | Необработанная ошибка БД/транзакции | `{ "error": "Внутренняя ошибка сервера" }` | Детали пишутся в `console.error`, клиенту не раскрываются; транзакция откатывается |

::: warning `410 Gone` к callback не относится
В `POST /api/integrations/buffer-audit/callback` **нет ветки, возвращающей `410`**,
и нет проверки срока действия или терминального статуса задания. `410`:

- `410` с кодом `LINK_EXPIRED` и сообщением «Срок действия ссылки истёк» формируется
  только в `assertBufferTaskUsable(movement)` для публичных Magic Link-маршрутов
  (`GET /api/public/buffer-tasks/:token` и `POST /api/public/buffer-tasks/:token/submit`);
- точное условие: `task_status === 'expired'` **или**
  (`task_status === 'pending'` и `expires_at` задан и `new Date(expires_at).getTime() < Date.now()`);
  во втором случае код сначала выполняет `UPDATE return_movement SET task_status = 'expired'
  WHERE id = $1 AND task_status = 'pending'`, затем бросает `410 LINK_EXPIRED`;
- для callback задание с истёкшей ссылкой, но без `completed_at`, вернёт `409 NOT_SUBMITTED`
  (а не `410`); задание с `completed_at` и без `audit_at` будет обработано; задание
  с заполненным `audit_at` вернёт идемпотентный `200`.

`422 Unprocessable Entity` в контроллере отсутствует.
:::

### 5.2. Политика идемпотентности (Idempotency Policy)

**Ключ идемпотентности**: `task_id` (`return_movement.id`) + маркер применения
`return_movement.audit_at` (момент успешного применения callback). Отдельного
idempotency-ключа, nonce или хэша тела запроса нет.

**Алгоритм обработки**:

1. Проверка секрета (`401` при ошибке) и разбор/валидация тела (`400` при ошибке).
2. `BEGIN`; `SELECT id, number, facility_id, task_status, completed_at, audit_at
   FROM return_movement WHERE id = $1 FOR UPDATE` — блокировка строки задания
   сериализует одновременные callback-запросы по одному `task_id`.
3. Если строка не найдена — `404` (rollback).
4. Если `audit_at` уже заполнен — `ROLLBACK` и ответ
   `200 { ok: true, alreadyProcessed: true, items: 0 }`. Никакие строки не обновляются.
5. Если `completed_at` пуст — `409 NOT_SUBMITTED` (rollback).
6. Иначе применяются позиции, распределение `verified_qty`, пересчёт партий и обновление
   задания; в том же `UPDATE` выставляется `audit_at = now()`; `COMMIT`.
7. Ответ `200 { ok: true, alreadyProcessed: false, items: N }`.

**Что считается повтором и что происходит**:

| Сценарий | Условие | Действие системы | Ответ клиенту |
|---|---|---|---|
| Повторная доставка того же callback после успешной обработки | `audit_at IS NOT NULL` | `ROLLBACK`, ничего не меняется, повторной рассылки/пересчёта нет | `200 { ok: true, alreadyProcessed: true, items: 0 }` |
| Два одновременных callback по одному `task_id` | Оба прошли секрет и парсинг | Второй ждёт освобождения блокировки `FOR UPDATE`; после коммита первого видит `audit_at` и откатывается | Первый — `200 alreadyProcessed: false`; второй — `200 alreadyProcessed: true, items: 0` |
| Повтор с другим содержимым `analysis` по уже обработанному `task_id` | `audit_at IS NOT NULL` | Новый payload игнорируется, данные не перезаписываются | `200 alreadyProcessed: true` |
| Callback до сабмита логиста | `completed_at IS NULL`, `audit_at IS NULL` | `ROLLBACK`, ничего не применяется | `409 NOT_SUBMITTED` |
| Повторный callback с невалидным телом или неверным секретом по уже обработанному заданию | Проверки секрета и парсинга выполняются раньше проверки `audit_at` | Транзакция не начинается | `401 INVALID_SECRET` или `400` (не идемпотентный `200`) |
| Первый callback завершился ошибкой БД/исключением | Транзакция откатывается, `audit_at` не выставляется | Изменения не применены | `500`; повторная доставка может быть обработана как первая |

**Ответственность за повторы на стороне n8n**: в бэкенде нет автоматического
планировщика повторной доставки. Если n8n не получил `200` (сетевой таймаут, `5xx`,
`409` до сабмита логиста), он может повторить отправку того же тела; идемпотентность
гарантирует отсутствие повторного применения для уже обработанного задания.
Ошибки `400`, `401`, `404` повторять без исправления причины не имеет смысла.

::: tip Рекомендация для workflow n8n
Отвечайте на исходящий webhook `2xx` сразу после приёма задания и отправляйте
результат отдельным асинхронным `POST` на `callback_url` с тем же
`X-Webhook-Secret`, что пришёл в заголовке входящего webhook (или из настроек n8n).
При `409 NOT_SUBMITTED` — повторить позже; при `5xx`/сетевой ошибке — повтор с
ограниченным числом попыток; при `400`/`401`/`404` — зафиксировать ошибку без
бесконечного ретрая.
:::
