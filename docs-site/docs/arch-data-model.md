# Модель данных (ERD)

> Концептуальная и логическая модель данных системы «СОВ». Источник — фактические
> DDL-миграции `db/init/001_schema.sql … 039_buffer_audit_decoded_comment.sql` и бизнес-логика
> `app/server.js`, `app/lib/agreement-runner.js`, `app/lib/movement-batch-stats.js`.
> В таблицах атрибутов используются бейджи ключей и ограничений.

## 1. Концептуальная модель (Domain Overview)

### 1.1. Бизнес-сущности

| Домен | Сущности | Назначение |
|---|---|---|
| Справочники | `facility_type`, `facility`, `storage_location`, `supplier`, `product_category`, `product`, `supplier_product` | Логистические объекты (РЦ/СЦ/ДС/магазин), места хранения внутри магазина, поставщики, товары, артикул и штрихкод поставщика |
| Поставки и учёт | `supply`, `supply_item`, `stock_batch`, `stock_location_balance`, `stock`, `sale`, `sale_item`, `customer_order`, `customer_order_item` | Партионный учёт: поставка → строка поставки → партия → остаток по местам хранения; продажи и заказы для расчёта «дней без продаж» |
| Уточнение остатка | `batch_count`, `batch_status`, `batch_status_history` | Пересчёт партии сотрудником, статус позиции возврата и история переходов |
| Задание в буфер | `return_movement`, `return_movement_item`, `return_movement_item_supplier` | Задание (`buffer_tasks`), строки «товар + место хранения», разбивка по поставщикам и партиям, Magic Link, факт склада, проверка ИИ |
| Заявка поставщику | `supplier_return_request`, `supplier_return_request_item`, `return_reject_reason` | Заявка на возврат: запрошенное и согласованное количество, отказ с причиной, решение сотрудника |
| Соглашение (СОВ) | `return_agreements`, `agreement_runs` | СОВ по «поставщик × точка отгрузки», PDF-файл, привязка строк заявок, прогоны крона |

### 1.2. Жизненный цикл позиции

```text
Поставка принята → stock_batch (партия) → размещение по storage_location (зал / демостенд / склад)
   │
   ├─ Дашборд: v_dead_stock (≥ 30 дней без продаж и заказов, стоимость SKU в магазине ≥ 50 000 ₽)
   │
   ▼
Кабинет: выбор партии → return_movement (задание, plan_qty по местам хранения) + item(+_supplier)
   │
   ▼
Логист (Magic Link / кабинет): факт Б-02 (fact_buffer_qty) и У-01 (fact_markdown_qty), комментарий
   → ИИ-контролёр (webhook → callback): verified_qty, discrepancy_reason, decoded_comment
   → batch_count (qty_counted = Б-02) → batch_status = awaiting_submission
   │
   ▼
«Отправить на согласование» → supplier_return_request + items → under_review
   → поставщик: decision, qty_approved (≤ qty) → supplier_approved / supplier_rejected
        ├─ согласовано ≥ 70 % (qty_approved × 10 ≥ qty × 7) → идёт в СОВ
        └─ < 70 % → awaiting_confirmation (reason = supplier_partial) → agreed_in_sov / returned_to_sale
   │
   ▼
Крон (пн 00:00 МСК): agreement_runs → return_agreements (поставщик × точка отгрузки, PDF)
   → supplier_return_request_item.agreement_id → batch_status = processing_completed
```

## 2. Логическая ERD

### 2.1. ER-диаграмма (ключевые сущности)

```mermaid
erDiagram
    FACILITY ||--o{ STORAGE_LOCATION : "зоны магазина"
    FACILITY ||--o{ STOCK_BATCH : "магазин-источник"
    FACILITY ||--o{ RETURN_MOVEMENT : "задание из магазина"
    FACILITY ||--o{ SUPPLIER_RETURN_REQUEST : "заявка магазина-инициатора"
    FACILITY ||--o{ RETURN_AGREEMENTS : "точка отгрузки"

    STORAGE_LOCATION ||--o{ STOCK_LOCATION_BALANCE : "остаток в зоне"
    STOCK_BATCH ||--o{ STOCK_LOCATION_BALANCE : "остаток партии"
    STOCK_BATCH ||--o| BATCH_COUNT : "пересчёт"
    STOCK_BATCH ||--o| BATCH_STATUS : "статус позиции"

    RETURN_MOVEMENT ||--o{ RETURN_MOVEMENT_ITEM : "строки задания"
    RETURN_MOVEMENT_ITEM ||--o{ RETURN_MOVEMENT_ITEM_SUPPLIER : "разбивка по поставщикам"
    RETURN_MOVEMENT ||--o{ SUPPLIER_RETURN_REQUEST : "план к отбору"

    SUPPLIER ||--o{ SUPPLIER_RETURN_REQUEST : "заявки"
    SUPPLIER ||--o{ RETURN_AGREEMENTS : "соглашения"
    SUPPLIER ||--o{ SUPPLIER_PRODUCT : "артикулы"

    SUPPLIER_RETURN_REQUEST ||--o{ SUPPLIER_RETURN_REQUEST_ITEM : "строки заявки"
    SUPPLIER_RETURN_REQUEST_ITEM }o--|| STOCK_BATCH : "партия"
    SUPPLIER_RETURN_REQUEST_ITEM }o--o| RETURN_AGREEMENTS : "включена в СОВ"

    PRODUCT ||--o{ STOCK_BATCH : "товар"
    PRODUCT ||--o{ SUPPLIER_PRODUCT : "товар"

    STOCK_BATCH {
        bigint id PK
        bigint facility_id FK
        bigint product_id FK
        int qty_received
        int qty_sold
        int qty_reserved
        int qty_available
    }
    STOCK_LOCATION_BALANCE {
        bigint location_id PK
        bigint batch_id PK
        int qty
    }
    BATCH_COUNT {
        bigint batch_id PK
        int qty_counted
        int qty_buffer
        int qty_markdown
    }
    BATCH_STATUS {
        bigint batch_id PK
        text status
        text reason
    }
    RETURN_MOVEMENT {
        bigint id PK
        text number
        bigint facility_id FK
        text token
        text task_status
        timestamptz audit_at
    }
    RETURN_MOVEMENT_ITEM {
        bigint id PK
        bigint movement_id FK
        text location_code
        bigint[] batch_ids
        int plan_qty
        int fact_buffer_qty
        int fact_markdown_qty
        int verified_qty
    }
    SUPPLIER_RETURN_REQUEST {
        bigint id PK
        text number
        bigint supplier_id FK
        bigint facility_id FK
        bigint shipping_facility_id FK
        text status
    }
    SUPPLIER_RETURN_REQUEST_ITEM {
        bigint id PK
        bigint request_id FK
        bigint batch_id FK
        int qty
        int qty_approved
        text decision
        bigint agreement_id FK
    }
    RETURN_AGREEMENTS {
        bigint id PK
        text number
        bigint supplier_id FK
        bigint shipping_facility_id FK
        numeric total_net
        text file_path
    }
```

### 2.2. Логическая схема (DBML)

```dbml
// СОВ — логическая ERD (ключевые сущности)

Table facility {
  id bigint [pk, increment]
  code text [unique, not null]
  name text [not null]
  type_code text [not null, note: 'RC | SC | DS | STORE']
  city text [not null]
  region text [not null]
  address text [not null]
  parent_id bigint [ref: > facility.id, null]
}

Table storage_location {
  id bigint [pk, increment]
  facility_id bigint [not null, ref: > facility.id]
  code text [not null, note: 'А-1..А-3, № 1..№ 2, А-01-01..А-01-05, Б-02, У-01']
  zone_type text [not null, note: 'sales_floor | demo | warehouse | buffer | markdown']
  indexes { (facility_id, code) [unique] }
}

Table supplier {
  id bigint [pk, increment]
  name text [not null]
  inn varchar(12) [unique, not null]
  return_method text [not null, note: 'store | rc | sc']
}

Table product {
  id bigint [pk, increment]
  sku text [unique, not null, note: 'Технический SKU; в интерфейсах не выводится']
  name text [not null]
  unit text [not null]
}

Table supplier_product {
  supplier_id bigint [not null, ref: > supplier.id]
  product_id bigint [not null, ref: > product.id]
  supplier_article text [not null, note: 'Артикул поставщика — отображаемый SKU']
  barcode text [null, note: 'EAN-13 поставщика']
  indexes { (supplier_id, product_id) [pk] }
}

Table stock_batch {
  id bigint [pk, increment]
  supply_item_id bigint [unique, not null, note: '1:1 с supply_item']
  facility_id bigint [not null, ref: > facility.id]
  product_id bigint [not null, ref: > product.id]
  qty_received integer [not null]
  qty_sold integer [not null, default: 0]
  qty_reserved integer [not null, default: 0]
  qty_available integer [note: 'GENERATED']
  unit_cost "numeric(12,2)" [not null]
}

Table stock_location_balance {
  location_id bigint [not null, ref: > storage_location.id]
  batch_id bigint [not null, ref: > stock_batch.id]
  qty integer [not null, note: 'CHECK > 0']
  indexes { (location_id, batch_id) [pk] }
}

Table batch_count {
  batch_id bigint [pk, ref: > stock_batch.id]
  qty_counted integer [not null]
  qty_buffer integer [not null, default: 0, note: 'Факт Б-02']
  qty_markdown integer [not null, default: 0, note: 'Факт У-01']
  comment text [null]
}

Table batch_status {
  batch_id bigint [pk, ref: > stock_batch.id]
  status text [not null, default: 'pending']
  reason text [null, note: 'count_excess | count_zero | ai_doubt | supplier_partial']
}

Table return_movement {
  id bigint [pk, increment]
  number text [unique, not null]
  facility_id bigint [not null, ref: > facility.id, note: 'Магазин-источник (source_store)']
  token text [unique, null]
  task_status text [not null, default: 'pending']
  audit_at timestamptz [null, note: 'Идемпотентность callback ИИ']
}

Table return_movement_item {
  id bigint [pk, increment]
  movement_id bigint [not null, ref: > return_movement.id]
  location_code text [not null, note: 'ЛОГИЧЕСКАЯ связь со storage_location по (facility_id, code)']
  batch_ids "bigint[]" [not null, note: 'ЛОГИЧЕСКАЯ связь M:N со stock_batch (без FK)']
  plan_qty integer [not null]
  fact_buffer_qty integer [null]
  fact_markdown_qty integer [null]
  verified_qty integer [null]
}

Table supplier_return_request {
  id bigint [pk, increment]
  number text [unique, not null]
  supplier_id bigint [not null, ref: > supplier.id]
  facility_id bigint [not null, ref: > facility.id, note: 'Магазин-инициатор (source_store)']
  shipping_facility_id bigint [not null, ref: > facility.id, note: 'Точка отгрузки (pickup_location)']
  return_movement_id bigint [null, ref: > return_movement.id]
  status text [not null, default: 'pending']
  auto_approve_at timestamptz [null]
}

Table supplier_return_request_item {
  id bigint [pk, increment]
  request_id bigint [not null, ref: > supplier_return_request.id]
  batch_id bigint [null, ref: > stock_batch.id]
  product_id bigint [not null, ref: > product.id]
  qty integer [not null, note: 'Запрошено к возврату']
  qty_approved integer [null, note: 'Согласовано: 0..qty']
  decision text [null, note: 'approved | rejected']
  agreement_id bigint [null, ref: > return_agreements.id]
  employee_decision text [null, note: 'confirm_sov | return_to_sale']
}

Table return_agreements {
  id bigint [pk, increment]
  number text [unique, not null, note: 'СВ-XXXXXX']
  supplier_id bigint [not null, ref: > supplier.id]
  shipping_facility_id bigint [not null, ref: > facility.id, note: 'Точка отгрузки']
  shipping_method text [not null, note: 'store | rc | sc']
  total_net "numeric(14,2)" [not null, note: 'Сумма без НДС']
  file_path text [not null, note: 'PDF на томе agreements']
}

Ref: return_movement_item.batch_ids <> stock_batch.id
```

## 3. Ключевые архитектурные решения в схеме

### 3.1. Разделение «магазин-источник» и «точка выдачи/отгрузки»

Магазин (откуда физически забирают товар) и точка выдачи/приёмки соглашения — это **разные роли**
одной сущности `facility`, поэтому в схеме используются два разных внешних ключа.

| Логическое имя (ТЗ) | Физическая колонка | Смысл |
|---|---|---|
| `source_store_id` | `return_movement.facility_id`, `supplier_return_request.facility_id`, `stock_batch.facility_id` | Магазин-источник: где лежит товар и кто инициирует возврат |
| `pickup_location_id` | `supplier_return_request.shipping_facility_id`, `return_agreements.shipping_facility_id`, `supplier_supply_chain.pickup_facility_id` | Точка выдачи/отгрузки: магазин, РЦ или СЦ, куда поставщик приезжает за товаром |
| `pickup_method` / `shipping_method` | одноимённые `text`-колонки | Тип точки: `store` (магазин), `rc` (РЦ), `sc` (СЦ) |
| `location_code` | `return_movement_item.location_code` | Место хранения внутри магазина (зал / демостенд / склад), откуда отбирают товар |

::: tip Почему это важно
Консолидация вывоза в СОВ выполняется по паре **«поставщик × точка отгрузки»**, а не по магазину.
Один и тот же магазин-источник может отгружать возвраты в разные точки в зависимости от договора
поставщика — эти роли нельзя смешивать в одном поле.
:::

### 3.2. Привязка позиций к заданию в буфер (`buffer_tasks`) и к СОВ

| Логическое имя (ТЗ) | Физическая таблица | Связь |
|---|---|---|
| `buffer_tasks` | `return_movement` + `return_movement_item` (+ `return_movement_item_supplier`) | `1:N` (задание → строки) и `1:N` (строка → поставщики/партии) |
| Позиция в задании ↔ партия | `return_movement_item.batch_ids` (`bigint[]`) | **M:N без физического FK** (логическая связь, GIN-индекс) |
| `return_requests` | `supplier_return_request` + `supplier_return_request_item` | `1:N`; строка заявки ссылается на партию и на строку задания |
| `return_agreements` | `return_agreements` | Строка заявки содержит `agreement_id` (`N:1`) — позиция включается не более чем в одну СОВ |

### 3.3. Хранение фактических количеств и результатов проверки ИИ

| Атрибут | Где хранится | Смысл |
|---|---|---|
| `warehouse_actual_qty` | `return_movement_item`, `return_movement_item_supplier.actual_qty` | Фактическое количество по данным склада (итоговое, legacy-поле до разделения факта) |
| `fact_buffer_qty` | `return_movement_item`, `return_movement_item_supplier` | Факт в буфер возврата **Б-02** — участвует в возврате поставщику |
| `fact_markdown_qty` | `return_movement_item`, `return_movement_item_supplier` | Факт в зону уценки **У-01** — в возврат не входит |
| `verified_qty` | `return_movement_item`, `return_movement_item_supplier` | Количество, подтверждённое после проверки ИИ-контролёром (ограничено фактом Б-02) |
| `discrepancy_reason`, `ai_note`, `decoded_comment` | `return_movement_item` | Причина расхождения, пояснение ИИ и расшифровка комментария склада |
| `qty_counted`, `qty_buffer`, `qty_markdown` | `batch_count` | Уточнённый остаток партии после пересчёта сотрудником |
| `qty`, `qty_approved` | `supplier_return_request_item` | Запрошено и согласовано поставщиком |

## 4. Спецификация ключевых таблиц

### 4.1. Локации

#### `facility`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор объекта |
| `code` | `text` | <Badge type="uq" /> | нет | Код объекта |
| `name` | `text` | — | нет | Наименование |
| `type_code` | `text` | <Badge type="fk" /> → `facility_type.code` | нет | Тип: `RC`, `SC`, `DS`, `STORE` |
| `city`, `region`, `address` | `text` | — | нет | География и адрес |
| `parent_id` | `bigint` | <Badge type="fk" /> → `facility.id` | да | Источник пополнения (СЦ/РЦ) |

#### `storage_location`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Место хранения |
| `facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Магазин |
| `code` | `text` | <Badge type="uq" /> (`facility_id`, `code`) | нет | Код зоны: `А-1`…`А-3`, `№ 1`…`№ 2`, `А-01-01`…`А-01-05`, `Б-02`, `У-01` |
| `zone_type` | `text` | — | нет | `sales_floor` / `demo` / `warehouse` / `buffer` / `markdown` |

#### `stock_location_balance`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `location_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `storage_location.id` | нет | Место хранения |
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия |
| `qty` | `integer` | — | нет | Остаток партии в месте, CHECK `> 0` |
| `updated_at` | `timestamptz` | — | нет | Когда обновлён |

### 4.2. Партии и пересчёт

#### `stock_batch`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Партия |
| `supply_item_id` | `bigint` | <Badge type="uq" /> <Badge type="fk" /> → `supply_item.id` | нет | Строка поставки (1:1) |
| `facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Магазин-источник |
| `product_id` | `bigint` | <Badge type="fk" /> → `product.id` | нет | Товар |
| `qty_received` | `integer` | — | нет | Принято, CHECK `> 0` |
| `qty_sold`, `qty_reserved` | `integer` | — | нет | Продано и зарезервировано |
| `qty_available` | `integer` | — | — | Генерируемое: `received − sold − reserved` |
| `unit_cost` | `numeric(12,2)` | — | нет | Закупочная цена |

#### `batch_count`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия (один пересчёт на партию) |
| `qty_counted` | `integer` | — | нет | Фактический остаток после пересчёта |
| `qty_buffer` | `integer` | — | нет | Факт Б-02 (по умолчанию 0) |
| `qty_markdown` | `integer` | — | нет | Факт У-01 (по умолчанию 0) |
| `comment` | `text` | — | да | Комментарий сотрудника к количеству |

#### `batch_status`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия |
| `status` | `text` | — | нет | `pending` … `processing_completed` (10 значений) |
| `reason` | `text` | — | да | `count_excess` / `count_zero` / `ai_doubt` / `supplier_partial` |

### 4.3. Задание в буфер (`buffer_tasks`)

#### `return_movement`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Задание |
| `number` | `text` | <Badge type="uq" /> | нет | Номер задания |
| `facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Магазин-источник |
| `token` | `text` | <Badge type="uq" /> | да | Токен Magic Link |
| `task_status` | `text` | — | нет | `pending` / `completed` / `expired` |
| `audit_at` | `timestamptz` | — | да | Маркер идемпотентности callback ИИ |
| `has_discrepancies`, `requires_manual_check` | `boolean` | — | нет | Итоги проверки ИИ |

#### `return_movement_item`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Строка задания |
| `movement_id` | `bigint` | <Badge type="fk" /> → `return_movement.id` | нет | Задание |
| `location_code` | `text` | — | нет | Снимок места хранения (логическая связь со `storage_location`) |
| `batch_ids` | `bigint[]` | <Badge type="idx" /> GIN | нет | Партии (логическая связь M:N, без FK) |
| `plan_qty` | `integer` | — | нет | План к отбору, CHECK `> 0` |
| `fact_buffer_qty`, `fact_markdown_qty` | `integer` | — | да | Факт Б-02 и У-01 |
| `verified_qty` | `integer` | — | да | Подтверждено после проверки ИИ |
| `discrepancy_reason` | `varchar(32)` | — | да | `none` / `shortage` / `damaged_packaging` / `defect` / `typo_suspected` / `other` |

#### `return_movement_item_supplier`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Строка поставщика |
| `item_id` | `bigint` | <Badge type="fk" /> → `return_movement_item.id` | нет | Строка задания |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` | нет | Поставщик |
| `batch_ids` | `bigint[]` | — | нет | Партии (логическая связь, без FK) |
| `plan_qty` | `integer` | — | нет | План по поставщику / партии |
| `fact_buffer_qty`, `fact_markdown_qty`, `verified_qty` | `integer` | — | да | Факт и подтверждение по поставщику |

### 4.4. Заявка и соглашение

#### `supplier_return_request`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Заявка |
| `number` | `text` | <Badge type="uq" /> | нет | Номер `ЗВ-XXXXXX` |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` | нет | Поставщик |
| `facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Магазин-инициатор (`source_store`) |
| `shipping_facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Точка отгрузки (`pickup_location`) |
| `status` | `text` | — | нет | `pending` / `in_work_retailer` / `awaiting_sov` / `completed` / `cancelled` |
| `auto_approve_at` | `timestamptz` | — | да | `created_at + 3 дня` |

#### `supplier_return_request_item`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Строка заявки |
| `request_id` | `bigint` | <Badge type="fk" /> → `supplier_return_request.id` | нет | Заявка |
| `batch_id` | `bigint` | <Badge type="fk" /> → `stock_batch.id` | да | Партия (логически одна активная заявка на партию) |
| `qty` | `integer` | — | нет | Запрошено к возврату, CHECK `> 0` |
| `qty_approved` | `integer` | — | да | Согласовано поставщиком, `0 ≤ qty_approved ≤ qty` |
| `decision` | `text` | — | да | `approved` / `rejected` |
| `agreement_id` | `bigint` | <Badge type="fk" /> → `return_agreements.id` | да | СОВ, в которую включена строка |
| `employee_decision` | `text` | — | да | `confirm_sov` / `return_to_sale` |

#### `return_agreements`

| Поле | Тип | Ключ | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | СОВ |
| `number` | `text` | <Badge type="uq" /> | нет | Номер `СВ-XXXXXX` |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` | нет | Поставщик |
| `shipping_facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` | нет | Точка отгрузки |
| `shipping_method` | `text` | — | нет | `store` / `rc` / `sc` |
| `total_net` | `numeric(14,2)` | — | нет | Итоговая сумма без НДС |
| `file_path` | `text` | — | нет | Путь к PDF на томе `agreements` |

## 5. Инварианты и ограничения целостности

### 5.1. Обеспечены на уровне БД

1. `supply_item` ↔ `stock_batch` — строго **1:1** (`UNIQUE(supply_item_id)`).
2. `stock_batch`: `qty_sold + qty_reserved ≤ qty_received`; `qty_available` — генерируемое поле.
3. `storage_location`: `UNIQUE(facility_id, code)`; `zone_type` ограничен пятью значениями.
4. `stock_location_balance`: `qty > 0`; PK `(location_id, batch_id)`.
5. `batch_count` и `batch_status`: PK `batch_id` — один пересчёт и один статус на партию.
6. `return_movement_item`: `UNIQUE(movement_id, line_no)`, `plan_qty > 0`.
7. `supplier_return_request_item`: `qty > 0`, `0 ≤ qty_approved ≤ qty`, `qty_approved = 0` запрещено
   при `decision = 'approved'`; для `rejected` обязательна причина; триггер проверяет
   обязательность комментария для причин с `requires_comment = true`.
8. `return_agreements`: `UNIQUE(number)`, неотрицательные суммы.
9. `supplier_product`: уникальность артикула и штрихкода внутри поставщика.

### 5.2. Декларативные инварианты (в коде и комментариях)

- **Σ `stock_location_balance.qty` по партии = `stock_batch.qty_available`** — заявлено в
  комментарии к таблице; физического триггера нет, факты перемещения в Б-02/У-01 в балансы зон
  не записываются.
- Любое расхождение `Б-02 + У-01 ≠ plan_qty` (недостача и излишек) и `У-01 > 0` требует
  комментария склада — проверяется на уровне API.
- Факт склада может превышать учётный остаток (излишек фиксируется как расхождение);
  для `batch_count.qty_counted` API ограничивает значение плановым остатком партии.
- `verified_qty` (подтверждено ИИ) ≤ `fact_buffer_qty`.
- **Одна партия — одна активная заявка**: в БД `UNIQUE(batch_id)` отсутствует, инвариант
  поддерживается кодом (read-model берёт последнюю заявку через `LATERAL … LIMIT 1`).
- Статус заявки (`supplier_return_request.status`) — вычисляемый по статусам партий и решениям.

### 5.3. Выявленные разрывы целостности (рекомендации)

| Разрыв | Риск | Рекомендация |
|---|---|---|
| Нет `UNIQUE(batch_id)` на строке заявки | Дубль партии в разных заявках | Частичный уникальный индекс либо триггер |
| `batch_ids bigint[]` без FK | Ссылки на удалённые партии | Таблица связи `return_movement_item_batch` |
| `return_movement_item.location_code` без FK | Рассинхрон со справочником зон | Хранить `location_id` рядом со снимком |
| Факт перемещения не отражается в `stock_location_balance` | Расхождение учёта и факта | Журнал движений `stock_movement` |
| Нет CHECK на `qty_buffer` / `qty_markdown` | Отрицательные значения | CHECK `≥ 0` и согласованность с `qty_counted` |
