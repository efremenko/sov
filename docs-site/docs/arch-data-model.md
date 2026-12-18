# Модель данных (CDM / LDM)

> Проектная модель данных системы «СОВ»: концептуальная модель домена (CDM),
> логическая ER-модель (LDM) и спецификация атрибутов. Документ описывает целевую
> схему хранения данных, передаваемую команде разработки.

## 1. Концептуальная модель (CDM)

### 1.1. Доменные сущности

| Домен | Доменные сущности | Назначение |
|---|---|---|
| Логистическая сеть и справочники | Логистический объект, Тип логистического объекта, Место хранения, Поставщик, Категория товара, Товар, Артикул поставщика | Магазины, распределительные и сортировочные центры, зоны хранения внутри магазина, поставщики, товары и их артикулы/штрихкоды |
| Поставки и партионный учёт | Поставка, Строка поставки, Партия товара, Остаток партии по месту хранения, Продажи и заказы | Приёмка товара, формирование партий, размещение по местам хранения и анализ спроса для выявления неликвида |
| Уточнение и статусы | Пересчёт партии, Статус позиции возврата, История статусов | Фиксация фактического остатка сотрудником, текущее состояние позиции и аудит переходов |
| Задание в буфер | Задание на перемещение в буфер, Строка задания, Распределение по поставщикам, Выделенные партии | План отбора неликвидных позиций в буферную зону, фактические данные склада, результат ИИ-аудита и Magic Link |
| Заявка поставщику | Заявка на возврат, Строка заявки, Причина отказа | Согласование возврата с поставщиком: запрошенное и одобренное количество, решение и причина отказа |
| Соглашение о возврате | Соглашение о возврате (СОВ), Прогон планировщика | Консолидированное соглашение по паре «поставщик × точка отгрузки», финансовый расчёт, PDF и журнал плановых выпусков |

### 1.2. Бизнес-связи и кардинальности

| Связь | Кардинальность | Доменное правило |
|---|---|---|
| Поставщик → Поставка | 1 : N | Один поставщик может иметь множество поставок |
| Поставка → Строка поставки | 1 : N | Поставка содержит одну или несколько строк товара |
| Строка поставки → Партия товара | 1 : 1 | Каждая принятая строка поставки образует ровно одну партию |
| Логистический объект → Место хранения | 1 : N | Магазин содержит зоны хранения: зал, демостенд, склад, буфер, уценку |
| Партия → Остаток по месту хранения | 1 : N | Партия может быть размещена в нескольких местах хранения |
| Партия → Пересчёт / Статус | 1 : 1 | У партии один актуальный пересчёт и один текущий статус |
| Партия → История статусов | 1 : N | Каждый переход статуса фиксируется отдельной записью |
| Магазин-источник → Задание в буфер | 1 : N | Сотрудник магазина формирует задания на перемещение неликвида |
| Задание → Строка задания | 1 : N | Задание состоит из строк «товар + место хранения» |
| Строка задания ↔ Партия | M : N | В одной строке могут быть объединены партии разных поставщиков; одна партия может входить в строку задания |
| Строка задания → Распределение по поставщикам | 1 : N | Строка задания детализируется по поставщикам и поставкам |
| Магазин-инициатор → Заявка на возврат | 1 : N | Заявка формируется магазином, инициировавшим возврат |
| Точка отгрузки → Заявка / Соглашение | 1 : N | Заявка и соглашение привязываются к точке, куда поставщик приезжает за товаром |
| Поставщик → Заявка / Соглашение | 1 : N | Заявка и соглашение принадлежат одному поставщику |
| Заявка → Строка заявки | 1 : N | Заявка содержит позиции с запрошенным и согласованным количеством |
| Строка заявки → Партия | N : 1 | Строка заявки ссылается на партию, по которой принято решение |
| Строка заявки → Соглашение | N : 1 | Строка заявки включается не более чем в одно соглашение о возврате |
| Прогон планировщика → Соглашение | 1 : N | Один прогон может выпустить несколько соглашений |

### 1.3. Жизненный цикл позиции возврата

1. **Приёмка и размещение.** Поставка от поставщика разбивается на строки, каждая
   строка образует партию. Партия размещается по местам хранения магазина.
2. **Выявление неликвида.** На дашборде отображаются партии с остатком, которые
   долго не продавались и имеют высокую стоимость стока. Сотрудник МТЗ выбирает
   партии и формирует задание на перемещение в буферную зону.
3. **Фактический подсчёт склада.** Логист склада открывает задание по одноразовой
   Magic Link-ссылке и вносит фактические количества: Б-02 (буфер возврата) и
   У-01 (уценка), а также комментарий при расхождении или уценке.
4. **ИИ-аудит расхождений.** Внешний ИИ-контролёр анализирует план, факт и
   комментарии, возвращает рекомендации по подтверждённому количеству и причинам
   расхождений. Доменное ядро валидирует результат и фиксирует подтверждённые
   значения и статусы партий.
5. **Заявка поставщику.** Сотрудник МТЗ формирует заявку на возврат. Поставщик
   согласовывает или отклоняет позиции и может скорректировать количество.
   Позиции с одобрением не ниже порога согласования (70 % запрошенного объёма)
   допускаются к включению в СОВ; при меньшей доле решение принимает сотрудник
   (подтвердить включение или вернуть товар в продажу).
6. **Выпуск СОВ.** Фоновый планировщик консолидирует подтверждённые позиции по
   паре «поставщик × точка отгрузки», рассчитывает суммы и НДС, формирует PDF и
   фиксирует соглашение. Включённые позиции получают терминальный статус
   «Обработка завершена».

## 2. Логическая модель (LDM)

### 2.1. Состав логической модели

| Домен LDM | Логические сущности | Назначение |
|---|---|---|
| Справочники и логистика | `facility_type`, `facility`, `storage_location`, `supplier`, `product_category`, `product`, `supplier_product` | Классификация объектов сети, мест хранения, поставщиков, товаров и артикулов |
| Поставки и партии | `supply`, `supply_item`, `stock_batch`, `stock_location_balance`, `batch_count`, `batch_status`, `batch_status_history` | Приёмка, партионный учёт, размещение остатков, пересчёт и статусы |
| Задание в буфер | `buffer_task`, `buffer_task_item`, `buffer_task_item_batch`, `buffer_task_item_supplier` | Задание, строки, выделенные партии, распределение по поставщикам, факт склада и ИИ-аудит |
| Заявки и соглашения | `return_reject_reason`, `return_request`, `return_request_item`, `return_agreement`, `agreement_run` | Заявки поставщикам, причины отказа, соглашения о возврате и прогоны планировщика |

### 2.2. ER-диаграмма

```mermaid
erDiagram
    FACILITY_TYPE ||--o{ FACILITY : "определяет тип"
    FACILITY ||--o{ FACILITY : "родительский объект"
    FACILITY ||--o{ STORAGE_LOCATION : "имеет места хранения"
    FACILITY ||--o{ STOCK_BATCH : "магазин-источник"
    FACILITY ||--o{ BUFFER_TASK : "магазин-источник задания"
    FACILITY ||--o{ RETURN_REQUEST : "магазин-инициатор"
    FACILITY ||--o{ RETURN_AGREEMENT : "точка отгрузки"

    SUPPLIER ||--o{ SUPPLY : "поставляет"
    SUPPLIER ||--o{ SUPPLIER_PRODUCT : "имеет артикулы"
    SUPPLIER ||--o{ RETURN_REQUEST : "получает заявки"
    SUPPLIER ||--o{ RETURN_AGREEMENT : "заключает соглашения"
    SUPPLIER ||--o{ BUFFER_TASK_ITEM_SUPPLIER : "участвует в задании"

    PRODUCT_CATEGORY ||--o{ PRODUCT : "классифицирует"
    PRODUCT ||--o{ SUPPLIER_PRODUCT : "имеет артикулы поставщиков"
    PRODUCT ||--o{ SUPPLY_ITEM : "поставляется"
    PRODUCT ||--o{ STOCK_BATCH : "учитывается в партии"
    PRODUCT ||--o{ RETURN_REQUEST_ITEM : "указывается в заявке"

    SUPPLY ||--o{ SUPPLY_ITEM : "содержит строки"
    SUPPLY_ITEM ||--|| STOCK_BATCH : "образует партию"

    STORAGE_LOCATION ||--o{ STOCK_LOCATION_BALANCE : "хранит остаток"
    STOCK_BATCH ||--o{ STOCK_LOCATION_BALANCE : "размещена в местах"
    STOCK_BATCH ||--o| BATCH_COUNT : "имеет пересчёт"
    STOCK_BATCH ||--o| BATCH_STATUS : "имеет текущий статус"
    STOCK_BATCH ||--o{ BATCH_STATUS_HISTORY : "имеет историю статусов"
    STOCK_BATCH ||--o{ BUFFER_TASK_ITEM_BATCH : "включается в строки задания"
    STOCK_BATCH ||--o{ RETURN_REQUEST_ITEM : "указывается в строке заявки"

    BUFFER_TASK ||--o{ BUFFER_TASK_ITEM : "содержит строки"
    BUFFER_TASK ||--o{ RETURN_REQUEST : "служит планом к отбору"
    BUFFER_TASK_ITEM ||--o{ BUFFER_TASK_ITEM_BATCH : "распределяет партии"
    BUFFER_TASK_ITEM ||--o{ BUFFER_TASK_ITEM_SUPPLIER : "распределяет по поставщикам"

    RETURN_REJECT_REASON ||--o{ RETURN_REQUEST_ITEM : "объясняет отказ"
    RETURN_REQUEST ||--o{ RETURN_REQUEST_ITEM : "содержит строки"
    AGREEMENT_RUN ||--o{ RETURN_AGREEMENT : "включает выпущенные соглашения"
    RETURN_AGREEMENT ||--o{ RETURN_REQUEST_ITEM : "включает позиции"

    FACILITY_TYPE {
        text code PK
        text name
    }
    FACILITY {
        bigint id PK
        text code
        text name
        text facility_type_code FK
        bigint parent_id FK
    }
    STORAGE_LOCATION {
        bigint id PK
        bigint facility_id FK
        text code
        text zone_type
    }
    SUPPLIER {
        bigint id PK
        text name
        text inn
        text return_method
    }
    PRODUCT_CATEGORY {
        bigint id PK
        text name
    }
    PRODUCT {
        bigint id PK
        text sku
        text name
        text unit
        bigint category_id FK
    }
    SUPPLIER_PRODUCT {
        bigint supplier_id PK
        bigint product_id PK
        text supplier_article
        text barcode
    }
    SUPPLY {
        bigint id PK
        bigint supplier_id FK
        text number
        timestamptz received_at
    }
    SUPPLY_ITEM {
        bigint id PK
        bigint supply_id FK
        bigint product_id FK
        integer qty_received
        numeric unit_cost
    }
    STOCK_BATCH {
        bigint id PK
        bigint supply_item_id FK
        bigint source_store_id FK
        bigint product_id FK
        integer qty_received
        integer qty_sold
        integer qty_reserved
        integer qty_available
        numeric unit_cost
    }
    STOCK_LOCATION_BALANCE {
        bigint storage_location_id PK
        bigint batch_id PK
        integer qty
    }
    BATCH_COUNT {
        bigint batch_id PK
        integer qty_counted
        integer qty_buffer
        integer qty_markdown
    }
    BATCH_STATUS {
        bigint batch_id PK
        text status
        text reason_code
    }
    BATCH_STATUS_HISTORY {
        bigint id PK
        bigint batch_id FK
        text from_status
        text to_status
        text reason_code
    }
    BUFFER_TASK {
        bigint id PK
        text number
        bigint source_store_id FK
        text magic_token
        text task_status
        timestamptz expires_at
        timestamptz audit_at
    }
    BUFFER_TASK_ITEM {
        bigint id PK
        bigint buffer_task_id FK
        bigint storage_location_id FK
        text location_code
        integer plan_qty
        integer fact_buffer_qty
        integer fact_markdown_qty
        integer warehouse_actual_qty
        integer verified_qty
    }
    BUFFER_TASK_ITEM_BATCH {
        bigint buffer_task_item_id PK
        bigint batch_id PK
        integer planned_qty
    }
    BUFFER_TASK_ITEM_SUPPLIER {
        bigint id PK
        bigint buffer_task_item_id FK
        bigint supplier_id FK
        integer plan_qty
        integer fact_buffer_qty
        integer fact_markdown_qty
        integer warehouse_actual_qty
        integer verified_qty
    }
    RETURN_REQUEST {
        bigint id PK
        text number
        bigint supplier_id FK
        bigint source_store_id FK
        bigint pickup_location_id FK
        text pickup_method
        bigint buffer_task_id FK
        text status
    }
    RETURN_REQUEST_ITEM {
        bigint id PK
        bigint request_id FK
        bigint batch_id FK
        bigint product_id FK
        integer qty
        integer qty_approved
        text decision
        bigint agreement_id FK
    }
    RETURN_REJECT_REASON {
        text code PK
        text name
        boolean requires_comment
    }
    RETURN_AGREEMENT {
        bigint id PK
        text number
        date agreement_date
        bigint supplier_id FK
        bigint pickup_location_id FK
        text pickup_method
        numeric total_net
        numeric vat_rate
        numeric total_vat
        numeric total_gross
        text file_path
        bigint run_id FK
    }
    AGREEMENT_RUN {
        bigint id PK
        timestamptz started_at
        timestamptz finished_at
        text status
        integer created_count
    }
```

### 2.3. Разделение ролей логистического объекта

Магазин-источник и точка отгрузки — разные роли одного логистического объекта
`facility`, поэтому в целевой модели используются отдельные внешние ключи.

| Атрибут | Где используется | Доменный смысл |
|---|---|---|
| `source_store_id` | `stock_batch`, `buffer_task`, `return_request` | Магазин-источник: где физически находится товар и кто инициирует возврат или задание |
| `pickup_location_id` | `return_request`, `return_agreement` | Точка отгрузки: магазин, РЦ или СЦ, куда поставщик приезжает за товаром; ключ консолидации СОВ вместе с поставщиком |
| `pickup_method` | `return_request`, `return_agreement` | Тип точки отгрузки: `store` (магазин), `rc` (распределительный центр), `sc` (сортировочный центр) |
| `storage_location_id` | `buffer_task_item`, `stock_location_balance` | Нормализованная ссылка на место хранения внутри магазина |
| `location_code` | `buffer_task_item` | Снимок кода места хранения на момент формирования задания для печатных форм и истории |

::: tip Почему это важно
Консолидация вывоза в СОВ выполняется по паре **«поставщик × точка отгрузки»**, а
не по магазину-источнику. Один и тот же магазин может отгружать возвраты в разные
точки в зависимости от договора поставщика, поэтому роли нельзя смешивать в одном
атрибуте.
:::

### 2.4. Фактические количества и результаты ИИ-аудита

| Атрибут | Где используется | Доменный смысл |
|---|---|---|
| `warehouse_actual_qty` | `buffer_task_item`, `buffer_task_item_supplier` | Итоговое фактическое количество по данным склада: сумма Б-02 и У-01; используется для сверки с планом и контроля полноты ввода |
| `fact_buffer_qty` | `buffer_task_item`, `buffer_task_item_supplier` | Фактически перемещено в буфер возврата (Б-02); участвует в возврате поставщику |
| `fact_markdown_qty` | `buffer_task_item`, `buffer_task_item_supplier` | Фактически перемещено в зону уценки (У-01); в возврат поставщику не входит |
| `verified_qty` | `buffer_task_item`, `buffer_task_item_supplier` | Количество, подтверждённое после ИИ-аудита; не превышает факт Б-02 и распределяется по поставщикам в пределах плана |
| `discrepancy_reason`, `ai_note`, `decoded_comment` | `buffer_task_item` | Причина расхождения, пояснение ИИ и расшифровка комментария склада |
| `requires_manual_check` | `buffer_task`, `buffer_task_item` | Признак необходимости ручного решения сотрудника по расхождению или сомнительному результату ИИ |
| `qty_counted`, `qty_buffer`, `qty_markdown` | `batch_count` | Уточнённый остаток партии после пересчёта сотрудником: всего, в буфере и в уценке |
| `qty`, `qty_approved` | `return_request_item` | Запрошенное к возврату и согласованное поставщиком количество |

## 3. Спецификация логических сущностей

### 3.1. Справочники и логистика

#### `facility_type`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `code` | `text` | <Badge type="pk" /> <Badge type="nn" /> | нет | Код типа объекта: `RC`, `SC`, `DS`, `STORE` |
| `name` | `text` | <Badge type="nn" /> | нет | Наименование типа логистического объекта |

#### `facility`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор логистического объекта |
| `code` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Уникальный код объекта сети |
| `name` | `text` | <Badge type="nn" /> | нет | Наименование объекта |
| `facility_type_code` | `text` | <Badge type="fk" /> → `facility_type.code` <Badge type="nn" /> | нет | Тип объекта: РЦ, СЦ, ДС или магазин |
| `city` | `text` | <Badge type="nn" /> | нет | Город |
| `region` | `text` | <Badge type="nn" /> | нет | Регион |
| `address` | `text` | <Badge type="nn" /> | нет | Адрес |
| `parent_id` | `bigint` | <Badge type="fk" /> → `facility.id` | да | Родительский объект — источник пополнения (СЦ или РЦ) |

#### `storage_location`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор места хранения |
| `facility_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="nn" /> | нет | Логистический объект, которому принадлежит место хранения |
| `code` | `text` | <Badge type="uq" /> (в паре с `facility_id`) <Badge type="nn" /> | нет | Код зоны: `А-1`…`А-3`, `№ 1`…`№ 2`, `А-01-01`…`А-01-05`, `Б-02`, `У-01` |
| `zone_type` | `text` | <Badge type="nn" /> | нет | Тип зоны: `sales_floor`, `demo`, `warehouse`, `buffer`, `markdown` |

#### `supplier`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор поставщика |
| `name` | `text` | <Badge type="nn" /> | нет | Наименование поставщика |
| `inn` | `varchar(12)` | <Badge type="uq" /> <Badge type="nn" /> | нет | ИНН поставщика |
| `return_method` | `text` | <Badge type="nn" /> | нет | Способ возврата по договору: `store`, `rc`, `sc` |
| `contact_person` | `text` | — | да | Контактное лицо |
| `phone` | `text` | — | да | Телефон |
| `email` | `text` | — | да | Электронная почта для уведомлений и ЭДО |

#### `product_category`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор категории |
| `name` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Наименование категории товара |

#### `product`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор товара |
| `sku` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Внутренний технический SKU товара |
| `name` | `text` | <Badge type="nn" /> | нет | Наименование товара |
| `unit` | `text` | <Badge type="nn" /> | нет | Единица измерения |
| `category_id` | `bigint` | <Badge type="fk" /> → `product_category.id` <Badge type="nn" /> | нет | Категория товара |

#### `supplier_product`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `supplier_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `supplier.id` | нет | Поставщик |
| `product_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `product.id` | нет | Товар |
| `supplier_article` | `text` | <Badge type="uq" /> (внутри поставщика) <Badge type="nn" /> | нет | Артикул поставщика — отображаемый SKU для заявок и документов |
| `barcode` | `text` | <Badge type="uq" /> (внутри поставщика при заполнении) | да | Штрихкод EAN-13 поставщика |

### 3.2. Поставки, партии и статусы

#### `supply`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор поставки |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` <Badge type="nn" /> | нет | Поставщик |
| `number` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Номер поставки |
| `invoice_number` | `text` | — | да | Номер счёта-фактуры или накладной поставщика |
| `received_at` | `timestamptz` | <Badge type="nn" /> | нет | Дата и время приёмки поставки |

#### `supply_item`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор строки поставки |
| `supply_id` | `bigint` | <Badge type="fk" /> → `supply.id` <Badge type="nn" /> | нет | Поставка |
| `product_id` | `bigint` | <Badge type="fk" /> → `product.id` <Badge type="nn" /> | нет | Товар |
| `qty_received` | `integer` | <Badge type="nn" /> | нет | Принятое количество, больше нуля |
| `unit_cost` | `numeric(12,2)` | <Badge type="nn" /> | нет | Закупочная цена единицы товара |

#### `stock_batch`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор партии |
| `supply_item_id` | `bigint` | <Badge type="uq" /> <Badge type="fk" /> → `supply_item.id` <Badge type="nn" /> | нет | Строка поставки, образовавшая партию (связь 1:1) |
| `source_store_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="nn" /> | нет | Магазин-источник, где хранится партия |
| `product_id` | `bigint` | <Badge type="fk" /> → `product.id` <Badge type="nn" /> | нет | Товар |
| `qty_received` | `integer` | <Badge type="nn" /> | нет | Принятое количество партии, больше нуля |
| `qty_sold` | `integer` | <Badge type="nn" /> | нет | Продано единиц |
| `qty_reserved` | `integer` | <Badge type="nn" /> | нет | Зарезервировано единиц |
| `qty_available` | `integer` | <Badge type="nn" /> | нет | Доступный остаток: `qty_received − qty_sold − qty_reserved` |
| `unit_cost` | `numeric(12,2)` | <Badge type="nn" /> | нет | Закупочная цена единицы товара |

#### `stock_location_balance`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `storage_location_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `storage_location.id` | нет | Место хранения |
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия |
| `qty` | `integer` | <Badge type="nn" /> | нет | Остаток партии в месте хранения, больше нуля |
| `updated_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент последнего обновления остатка |

#### `batch_count`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия (один актуальный пересчёт на партию) |
| `qty_counted` | `integer` | <Badge type="nn" /> | нет | Фактический остаток после пересчёта сотрудником |
| `qty_buffer` | `integer` | <Badge type="nn" /> | нет | Фактически перемещено в буфер (Б-02), по умолчанию 0 |
| `qty_markdown` | `integer` | <Badge type="nn" /> | нет | Фактически перемещено в уценку (У-01), по умолчанию 0 |
| `warehouse_comment` | `text` | — | да | Комментарий сотрудника к расхождению или уценке |
| `updated_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент пересчёта |

#### `batch_status`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Партия (один текущий статус на партию) |
| `status` | `text` | <Badge type="nn" /> | нет | Текущий статус позиции возврата; полный перечень — в разделе State Machine |
| `reason_code` | `text` | — | да | Причина перехода: `count_excess`, `count_zero`, `ai_doubt`, `supplier_partial` |
| `updated_by` | `text` | — | да | Автор последнего изменения статуса |
| `updated_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент изменения статуса |

#### `batch_status_history`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор записи истории |
| `batch_id` | `bigint` | <Badge type="fk" /> → `stock_batch.id` <Badge type="idx" /> | нет | Партия |
| `from_status` | `text` | — | да | Предыдущий статус |
| `to_status` | `text` | <Badge type="nn" /> | нет | Новый статус |
| `reason_code` | `text` | — | да | Причина перехода |
| `changed_by` | `text` | — | да | Инициатор перехода: сотрудник, планировщик или ИИ-контролёр |
| `changed_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент перехода |

### 3.3. Задание в буфер

#### `buffer_task`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор задания на перемещение в буфер |
| `number` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Человекочитаемый номер задания |
| `source_store_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Магазин-источник задания |
| `magic_token` | `text` | <Badge type="uq" /> | да | Одноразовый криптографический токен для доступа логиста склада |
| `expires_at` | `timestamptz` | — | да | Срок действия Magic Link-ссылки |
| `task_status` | `text` | <Badge type="idx" /> <Badge type="nn" /> | нет | Статус задания: `pending`, `completed`, `expired` |
| `assigned_executor_name` | `text` | — | да | Фиксированное имя исполнителя задания на складе |
| `assigned_at` | `timestamptz` | — | да | Момент закрепления исполнителя |
| `submitted_at` | `timestamptz` | — | да | Момент отправки фактических данных склада |
| `completed_manually` | `boolean` | <Badge type="nn" /> | нет | Задание завершено вручную из кабинета без ИИ-аудита |
| `audit_at` | `timestamptz` | — | да | Момент успешного применения результата ИИ-аудита; маркер идемпотентности callback |
| `ai_summary` | `text` | — | да | Текстовое резюме ИИ-аудита для сотрудника МТЗ |
| `has_discrepancies` | `boolean` | <Badge type="nn" /> | нет | Признак наличия расхождений по итогам аудита |
| `requires_manual_check` | `boolean` | <Badge type="nn" /> | нет | Признак необходимости ручной проверки |
| `created_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент создания задания |

#### `buffer_task_item`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор строки задания |
| `buffer_task_id` | `bigint` | <Badge type="fk" /> → `buffer_task.id` <Badge type="nn" /> | нет | Задание |
| `storage_location_id` | `bigint` | <Badge type="fk" /> → `storage_location.id` <Badge type="nn" /> | нет | Место хранения, из которого отбирается товар |
| `location_code` | `text` | <Badge type="nn" /> | нет | Снимок кода места хранения для печатных форм и истории |
| `line_no` | `integer` | <Badge type="uq" /> (в паре с `buffer_task_id`) <Badge type="nn" /> | нет | Номер строки в задании |
| `plan_qty` | `integer` | <Badge type="nn" /> | нет | План к отбору, больше нуля |
| `fact_buffer_qty` | `integer` | — | да | Факт Б-02: перемещено в буфер возврата |
| `fact_markdown_qty` | `integer` | — | да | Факт У-01: перемещено в зону уценки |
| `warehouse_actual_qty` | `integer` | — | да | Итоговый факт склада: `fact_buffer_qty + fact_markdown_qty` |
| `verified_qty` | `integer` | — | да | Подтверждённое количество после ИИ-аудита |
| `discrepancy_reason` | `varchar(32)` | — | да | Причина расхождения: `none`, `shortage`, `damaged_packaging`, `defect`, `typo_suspected`, `other` |
| `requires_manual_check` | `boolean` | <Badge type="nn" /> | нет | Признак ручной проверки позиции |
| `ai_note` | `text` | — | да | Пояснение ИИ по позиции |
| `decoded_comment` | `text` | — | да | Расшифровка комментария склада |
| `warehouse_comment` | `text` | — | да | Общий комментарий склада по позиции |

#### `buffer_task_item_batch`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `buffer_task_item_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `buffer_task_item.id` | нет | Строка задания |
| `batch_id` | `bigint` | <Badge type="pk" /> <Badge type="fk" /> → `stock_batch.id` | нет | Выделенная партия |
| `planned_qty` | `integer` | <Badge type="nn" /> | нет | Плановое количество по данной партии в строке задания |

#### `buffer_task_item_supplier`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор распределения по поставщику |
| `buffer_task_item_id` | `bigint` | <Badge type="fk" /> → `buffer_task_item.id` <Badge type="nn" /> | нет | Строка задания |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Поставщик |
| `plan_qty` | `integer` | <Badge type="nn" /> | нет | План по поставщику |
| `fact_buffer_qty` | `integer` | — | да | Факт Б-02 по поставщику |
| `fact_markdown_qty` | `integer` | — | да | Факт У-01 по поставщику |
| `warehouse_actual_qty` | `integer` | — | да | Итоговый факт склада по поставщику |
| `verified_qty` | `integer` | — | да | Подтверждённое после ИИ-аудита количество по поставщику, не более плана |
| `supplier_comment` | `text` | — | да | Комментарий склада по данному поставщику |

### 3.4. Заявки и соглашения

#### `return_reject_reason`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `code` | `text` | <Badge type="pk" /> | нет | Код причины отказа |
| `name` | `text` | <Badge type="nn" /> | нет | Наименование причины отказа для интерфейса и документов |
| `requires_comment` | `boolean` | <Badge type="nn" /> | нет | Требуется ли комментарий при выборе причины |

#### `return_request`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор заявки на возврат |
| `number` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Человекочитаемый номер заявки |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Поставщик |
| `source_store_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Магазин-инициатор заявки |
| `pickup_location_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Точка отгрузки, куда поставщик приезжает за товаром |
| `pickup_method` | `text` | <Badge type="nn" /> | нет | Тип точки отгрузки: `store`, `rc`, `sc` |
| `buffer_task_id` | `bigint` | <Badge type="fk" /> → `buffer_task.id` | да | Задание в буфер, послужившее планом к отбору |
| `status` | `text` | <Badge type="idx" /> <Badge type="nn" /> | нет | Статус заявки: `pending`, `in_work_retailer`, `awaiting_sov`, `completed`, `cancelled` |
| `auto_approve_at` | `timestamptz` | — | да | Срок автосогласования заявки по умолчанию (создание + 3 дня) |
| `created_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент создания заявки |
| `decided_at` | `timestamptz` | — | да | Момент финального решения по заявке |
| `decided_by_name` | `text` | — | да | Автор решения: сотрудник поставщика или автосогласование |

#### `return_request_item`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор строки заявки |
| `request_id` | `bigint` | <Badge type="fk" /> → `return_request.id` <Badge type="nn" /> | нет | Заявка |
| `line_no` | `integer` | <Badge type="uq" /> (в паре с `request_id`) <Badge type="nn" /> | нет | Номер строки в заявке |
| `batch_id` | `bigint` | <Badge type="fk" /> → `stock_batch.id` <Badge type="idx" /> | да | Партия; не более одной активной заявки на партию |
| `product_id` | `bigint` | <Badge type="fk" /> → `product.id` <Badge type="nn" /> | нет | Товар |
| `qty` | `integer` | <Badge type="nn" /> | нет | Запрошено к возврату, больше нуля |
| `qty_approved` | `integer` | — | да | Согласовано поставщиком: `0 ≤ qty_approved ≤ qty` |
| `decision` | `text` | — | да | Решение поставщика: `approved` или `rejected` |
| `reject_reason_code` | `text` | <Badge type="fk" /> → `return_reject_reason.code` | да | Причина отказа поставщика |
| `reject_comment` | `text` | — | да | Комментарий поставщика при отказе или изменении количества |
| `qty_change_comment` | `text` | — | да | Комментарий к скорректированному количеству |
| `employee_decision` | `text` | — | да | Решение сотрудника при одобрении ниже порога: `confirm_sov`, `return_to_sale` |
| `agreement_id` | `bigint` | <Badge type="fk" /> → `return_agreement.id` <Badge type="idx" /> | да | Соглашение о возврате, в которое включена строка |

#### `return_agreement`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор соглашения о возврате (СОВ) |
| `number` | `text` | <Badge type="uq" /> <Badge type="nn" /> | нет | Номер соглашения в формате `СВ-XXXXXX` |
| `agreement_date` | `date` | <Badge type="idx" /> <Badge type="nn" /> | нет | Дата формирования соглашения (Europe/Moscow) |
| `supplier_id` | `bigint` | <Badge type="fk" /> → `supplier.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Поставщик |
| `pickup_location_id` | `bigint` | <Badge type="fk" /> → `facility.id` <Badge type="idx" /> <Badge type="nn" /> | нет | Точка отгрузки |
| `pickup_method` | `text` | <Badge type="nn" /> | нет | Тип точки отгрузки: `store`, `rc`, `sc` |
| `total_sku` | `integer` | <Badge type="nn" /> | нет | Количество уникальных SKU в соглашении |
| `total_qty` | `integer` | <Badge type="nn" /> | нет | Общее количество единиц к возврату |
| `total_net` | `numeric(14,2)` | <Badge type="nn" /> | нет | Сумма без НДС |
| `vat_rate` | `numeric(5,2)` | <Badge type="nn" /> | нет | Ставка НДС, зафиксированная на дату формирования, % |
| `total_vat` | `numeric(14,2)` | <Badge type="nn" /> | нет | Сумма НДС |
| `total_gross` | `numeric(14,2)` | <Badge type="nn" /> | нет | Итоговая сумма с НДС: `total_net + total_vat` |
| `amount_in_words` | `text` | <Badge type="nn" /> | нет | Итоговая сумма прописью на русском языке |
| `file_path` | `text` | <Badge type="nn" /> | нет | Путь к PDF-документу в защищённом хранилище печатных форм |
| `run_id` | `bigint` | <Badge type="fk" /> → `agreement_run.id` | да | Прогон планировщика, в рамках которого выпущено соглашение |
| `created_at` | `timestamptz` | <Badge type="nn" /> | нет | Момент фиксации соглашения |

#### `agreement_run`

| Поле | Тип | Ключ и ограничения | Nullable | Описание |
|---|---|---|---|---|
| `id` | `bigint` | <Badge type="pk" /> | нет | Идентификатор прогона планировщика |
| `started_at` | `timestamptz` | <Badge type="idx" /> <Badge type="nn" /> | нет | Момент начала прогона |
| `finished_at` | `timestamptz` | — | да | Момент завершения прогона |
| `status` | `text` | <Badge type="nn" /> | нет | Статус прогона: `running`, `success`, `failed` |
| `groups_count` | `integer` | <Badge type="nn" /> | нет | Количество групп «поставщик × точка отгрузки» в прогоне |
| `created_count` | `integer` | <Badge type="nn" /> | нет | Количество успешно выпущенных соглашений |
| `failed_count` | `integer` | <Badge type="nn" /> | нет | Количество групп с ошибкой выпуска |
| `summary` | `jsonb` | <Badge type="nn" /> | нет | Структурированная сводка прогона: номера выпущенных соглашений и диагностика ошибок |

## 4. Инварианты и правила целостности

### 4.1. Структурные инварианты

1. **Поставка и партия.** Каждая строка поставки образует ровно одну партию:
   `supply_item.id` уникален в `stock_batch.supply_item_id`.
2. **Размещение остатков.** Первичный ключ `stock_location_balance` —
   `(storage_location_id, batch_id)`; количество в месте хранения строго больше нуля.
3. **Пересчёт и статус партии.** На партию приходится не более одного актуального
   пересчёта и одного текущего статуса; история статусов пополняется только новыми
   записями и не перезаписывается.
4. **Строки задания и партии.** Связь строки задания с выделенными партиями
   реализована нормализованной сущностью `buffer_task_item_batch` с внешними
   ключами на строку задания и партию; дублирование пары
   «строка задания — партия» запрещено первичным ключом.
5. **Место хранения в задании.** Строка задания ссылается на место хранения через
   `storage_location_id`; `location_code` сохраняет снимок кода на момент
   формирования задания.
6. **Одна активная заявка на партию.** Для партии допускается не более одной
   активной строки заявки на возврат; ограничение обеспечивается частичным
   уникальным индексом по `batch_id` для активных статусов заявки.
7. **Уникальность справочников.** Код логистического объекта, ИНН поставщика, SKU
   товара и номер соглашения уникальны; артикул и штрихкод поставщика уникальны в
   пределах поставщика.

### 4.2. Количественные и финансовые инварианты

1. **Неотрицательность фактов.** `fact_buffer_qty`, `fact_markdown_qty`,
   `warehouse_actual_qty`, `verified_qty`, `qty_counted`, `qty_buffer`,
   `qty_markdown` не могут быть отрицательными.
2. **Полнота факта склада.** `warehouse_actual_qty = fact_buffer_qty + fact_markdown_qty`
   на уровне строки задания и распределения по поставщику.
3. **Подтверждение ИИ.** `0 ≤ verified_qty ≤ fact_buffer_qty`; распределение
   `verified_qty` по поставщикам не превышает плановое количество по каждому
   поставщику.
4. **Комментарий при расхождении.** Если `warehouse_actual_qty ≠ plan_qty`
   (недостача или излишек) либо `fact_markdown_qty > 0`, комментарий склада
   обязателен. Факт склада может превышать учётный остаток — излишек фиксируется
   как расхождение и требует ручной проверки.
5. **Согласование заявки.** Для строки заявки `qty > 0`, при
   `decision = 'approved'` требуется `1 ≤ qty_approved ≤ qty`; при
   `decision = 'rejected'` обязательна причина отказа, а для причин с
   `requires_comment = true` — комментарий.
6. **Порог согласования и СОВ.** Позиция с одобрением не ниже 70 % запрошенного
   количества (`qty_approved × 10 ≥ qty × 7`) включается в СОВ напрямую; при
   меньшей доле требуется решение сотрудника `confirm_sov` либо `return_to_sale`.
   Строка заявки включается не более чем в одно соглашение.
7. **Финансовая точность СОВ.** `total_net`, `vat_rate`, `total_vat`, `total_gross`
   неотрицательны; `total_gross = total_net + total_vat`; арифметика выполняется
   в десятичных числах с округлением до копеек (ROUND_HALF_UP). Суммы и ставка НДС
   фиксируются на дату формирования соглашения и не пересчитываются при повторном
   открытии документа.
8. **Идемпотентность выпуска.** Позиция, включённая в соглашение, не может быть
   повторно включена в другое соглашение; повторный запуск планировщика после
   частичного сбоя обрабатывает только оставшиеся позиции.

### 4.3. Статусная модель и производные состояния

- **Статус заявки** (`return_request.status`) — производное состояние по решениям
  поставщика и статусам партий: `pending`, `in_work_retailer`, `awaiting_sov`,
  `completed`, `cancelled`.
- **Статус партии** (`batch_status.status`) отражает позицию в цепочке возврата:
  от `pending` до `processing_completed`. Переходы фиксируются в
  `batch_status_history` с указанием причины и инициатора.
- **Завершение соглашения.** После включения позиции в СОВ партия переходит в
  терминальный статус «Обработка завершена», а статус заявки пересчитывается.
- **Ручное и автоматическое согласование.** Если поставщик не принял решение до
  `auto_approve_at` (создание заявки + 3 дня), заявка автоматически согласуется в
  полном объёме с автором решения «Автосогласование».
