-- СОВ — заявки на возврат товаров для портала поставщика.
--
-- Концептуальная цепочка:
--   позиция на возврат (партия из конкретной поставки, попавшая в мёртвый сток)
--     -> план к отбору (return_movement — внутреннее задание магазина)
--       -> заявка на согласование (supplier_return_request) — создаётся
--          действием сотрудника «Отправить на согласование поставщику» из
--          позиций в статусе awaiting_submission. Товар при этом остаётся в
--          реальных местах хранения: иначе задание на перемещение не сможет
--          показать, откуда его забирать.
--
-- Инвариант: у позиции в статусе «Ожидает обработки» не может быть заявки.
-- При создании заявки позиция переходит в under_review, поэтому заявку нельзя
-- завести на необработанную позицию.
--
-- Скрипт создаёт только структуру, справочники и базу для сценария; заявки в
-- демо-данных не генерируются — они появляются из действий в кабинете.
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh).

BEGIN;

-- ---------------------------------------------------------------------------
-- Справочник артикулов поставщика
-- ---------------------------------------------------------------------------
CREATE TABLE supplier_product (
    supplier_id       bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    product_id        bigint NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    supplier_article  text NOT NULL,
    PRIMARY KEY (supplier_id, product_id)
);

COMMENT ON TABLE supplier_product IS
    'Справочник товаров поставщика: поставщик × товар -> артикул и штрихкод поставщика. Каждый товар принадлежит ровно одному поставщику.';
COMMENT ON COLUMN supplier_product.supplier_article IS
    'Артикул товара в учёте поставщика (отображаемый SKU). Уникален внутри поставщика.';

-- ---------------------------------------------------------------------------
-- Цепочки поставок: поставщик × магазин -> точка забора
-- ---------------------------------------------------------------------------
CREATE TABLE supplier_supply_chain (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplier_id         bigint NOT NULL REFERENCES supplier (id) ON DELETE CASCADE,
    facility_id         bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    pickup_facility_id  bigint NOT NULL REFERENCES facility (id),
    pickup_method       text NOT NULL CHECK (pickup_method IN ('store', 'rc', 'sc')),
    UNIQUE (supplier_id, facility_id)
);

COMMENT ON TABLE supplier_supply_chain IS
    'Цепочка поставок «поставщик × магазин». Определяет, откуда поставщик забирает возврат: из магазина, РЦ или СЦ.';
COMMENT ON COLUMN supplier_supply_chain.facility_id IS
    'Магазин — начало цепочки (куда поставщик поставляет товар).';
COMMENT ON COLUMN supplier_supply_chain.pickup_facility_id IS
    'Точка забора возврата: конкретный РЦ/СЦ в субъекте РФ магазина либо сам магазин, если подходящего объекта нет.';
COMMENT ON COLUMN supplier_supply_chain.pickup_method IS
    'Тип точки забора: store — магазин, rc — РЦ, sc — СЦ.';

CREATE INDEX supplier_supply_chain_facility_idx
    ON supplier_supply_chain (facility_id, supplier_id);

-- ---------------------------------------------------------------------------
-- Заявка на возврат товаров (для поставщика)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE supplier_return_request_number_seq;

CREATE TABLE supplier_return_request (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number                text NOT NULL UNIQUE,
    created_at            timestamptz NOT NULL DEFAULT now(),
    supplier_id           bigint NOT NULL REFERENCES supplier (id),
    facility_id           bigint NOT NULL REFERENCES facility (id) ON DELETE RESTRICT,
    return_movement_id    bigint REFERENCES return_movement (id) ON DELETE SET NULL,
    shipping_method       text NOT NULL
                          CHECK (shipping_method IN ('store', 'rc', 'sc')),
    shipping_facility_id  bigint NOT NULL REFERENCES facility (id),
    total_sku             integer NOT NULL DEFAULT 0 CHECK (total_sku >= 0),
    total_qty             integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
    total_amount          numeric(14, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0)
);

COMMENT ON TABLE supplier_return_request IS
    'Заявка на согласование возврата для поставщика. Собирается из позиций на возврат (по «плану к отбору»), у которых подтверждён остаток; товар остаётся в местах хранения до отбора.';
COMMENT ON COLUMN supplier_return_request.facility_id IS
    'Магазин-инициатор: магазин, где товар снят с остатков и собран.';
COMMENT ON COLUMN supplier_return_request.return_movement_id IS
    'План к отбору (внутреннее задание магазина), из которого сформирована заявка.';
COMMENT ON COLUMN supplier_return_request.shipping_method IS
    'Тип точки забора по цепочке поставок: store — магазин, rc — РЦ, sc — СЦ.';
COMMENT ON COLUMN supplier_return_request.shipping_facility_id IS
    'Объект, откуда поставщик забирает товар (магазин / РЦ / СЦ), с адресом. Копируется из цепочки поставок supplier_supply_chain по паре «магазин × поставщик».';
-- TODO: НДС в модели отсутствует. Суммы указаны как в источнике (без НДС).
-- Статусная модель заявки и решения по строкам — в 014_return_decisions.sql.

CREATE INDEX supplier_return_request_facility_idx
    ON supplier_return_request (facility_id, created_at DESC);
CREATE INDEX supplier_return_request_supplier_idx
    ON supplier_return_request (supplier_id);
CREATE INDEX supplier_return_request_shipping_idx
    ON supplier_return_request (shipping_method);

-- ---------------------------------------------------------------------------
-- Строки заявки: позиции на возврат
-- ---------------------------------------------------------------------------
CREATE TABLE supplier_return_request_item (
    id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id              bigint NOT NULL
                            REFERENCES supplier_return_request (id) ON DELETE CASCADE,
    line_no                 integer NOT NULL CHECK (line_no > 0),
    return_movement_item_id bigint REFERENCES return_movement_item (id) ON DELETE SET NULL,
    batch_id                bigint REFERENCES stock_batch (id) ON DELETE SET NULL,
    product_id              bigint NOT NULL REFERENCES product (id),
    supplier_article        text,
    sku                     text NOT NULL,
    product_name            text NOT NULL,
    qty                     integer NOT NULL CHECK (qty > 0),
    unit_price              numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
    amount                  numeric(14, 2) NOT NULL CHECK (amount >= 0),
    UNIQUE (request_id, line_no)
);

COMMENT ON TABLE supplier_return_request_item IS
    'Строка заявки на возврат. Одна строка — одна партия, поэтому цена за единицу не смешивается между поставками.';
COMMENT ON COLUMN supplier_return_request_item.qty IS
    'Количество к возврату, шт. — подтверждённый сотрудником остаток (batch_count).';
COMMENT ON COLUMN supplier_return_request_item.unit_price IS
    'Закупочная цена партии (stock_batch.unit_cost). TODO: НДС не хранится.';

CREATE INDEX supplier_return_request_item_request_idx
    ON supplier_return_request_item (request_id, line_no);
CREATE INDEX supplier_return_request_item_batch_idx
    ON supplier_return_request_item (batch_id);

-- ---------------------------------------------------------------------------
-- Демонстрационные данные: доводим позиции до состояния заявки.
-- ---------------------------------------------------------------------------

-- 1. Артикулы поставщика по фактическим парам «поставщик × товар».
-- Так как поставки формируются только из товаров самого поставщика, каждая
-- пара уникальна: товар принадлежит ровно одному поставщику.
INSERT INTO supplier_product (supplier_id, product_id, supplier_article)
SELECT DISTINCT
    s.supplier_id,
    si.product_id,
    'АРТ-' || lpad(s.supplier_id::text, 3, '0') || '-' || lpad(si.product_id::text, 4, '0')
FROM supply_item si
JOIN supply s ON s.id = si.supply_id;

-- 2. Цепочки поставок для всех пар «магазин × поставщик» с принятыми
-- поставками. Тип точки забора берётся из договора (supplier.return_method),
-- конкретный объект — из того же субъекта РФ, что и магазин. Москва и
-- Московская область считаются одной агломерацией. Если подходящего РЦ/СЦ
-- в субъекте нет, возврат забирается прямо из магазина. При нескольких
-- объектах одного типа поставщики распределяются между ними по кругу.
CREATE TEMP TABLE seed_pickup_hubs ON COMMIT DROP AS
SELECT
    CASE
        WHEN f.region IN ('Москва', 'Московская область') THEN 'Московская область'
        ELSE f.region
    END AS subject,
    CASE f.type_code WHEN 'RC' THEN 'rc' WHEN 'SC' THEN 'sc' END AS method,
    f.id AS facility_id
FROM facility f
WHERE f.type_code IN ('RC', 'SC');

DO $$
DECLARE
    p         record;
    v_subject text;
    v_method  text;
    v_hubs    bigint[];
    v_pickup  bigint;
    v_out     text;
BEGIN
    FOR p IN
        SELECT DISTINCT
               s.facility_id AS store_id,
               s.supplier_id,
               sup.return_method
        FROM supply s
        JOIN facility f ON f.id = s.facility_id
        JOIN supplier sup ON sup.id = s.supplier_id
        WHERE f.type_code = 'STORE'
          AND s.status = 'received'
        ORDER BY s.facility_id, s.supplier_id
    LOOP
        SELECT CASE
                   WHEN f.region IN ('Москва', 'Московская область')
                   THEN 'Московская область'
                   ELSE f.region
               END
          INTO v_subject
        FROM facility f
        WHERE f.id = p.store_id;

        v_method := coalesce(p.return_method, 'store');
        v_pickup := p.store_id;
        v_out := 'store';

        IF v_method IN ('rc', 'sc') THEN
            SELECT array_agg(h.facility_id ORDER BY h.facility_id)
              INTO v_hubs
            FROM seed_pickup_hubs h
            WHERE h.subject = v_subject
              AND h.method = v_method;

            IF v_hubs IS NOT NULL AND array_length(v_hubs, 1) > 0 THEN
                v_pickup := v_hubs[1 + ((p.supplier_id - 1) % array_length(v_hubs, 1))::int];
                v_out := v_method;
            END IF;
        END IF;

        INSERT INTO supplier_supply_chain
            (supplier_id, facility_id, pickup_facility_id, pickup_method)
        VALUES
            (p.supplier_id, p.store_id, v_pickup, v_out)
        ON CONFLICT (supplier_id, facility_id) DO UPDATE
        SET pickup_facility_id = EXCLUDED.pickup_facility_id,
            pickup_method = EXCLUDED.pickup_method;
    END LOOP;
END $$;

-- 3. Буфер возврата (Б-02) и зона уценки (У-01) создаются в
-- 011_storage_locations.sql вместе с остальными местами хранения.

-- 4. Демонстрационные задания на перемещение больше не создаются.
--
-- Действует правило «каждая позиция на возврат входит только в одно задание»:
-- сотрудник формирует задание сам — и только для позиций, которые ещё не
-- закреплены за другим заданием. Если seed заранее закрепит все позиции,
-- на экране сотрудника не останется ничего доступного для выбора. Поэтому
-- колонка «Задание на перемещение» заполняется по мере реального создания
-- заданий из кабинета.

-- 5. Заявки в демо-данных не генерируются. Их создаёт реальный сценарий
-- кабинета: сотрудник уточняет сток, считает и подтверждает остатки, затем
-- нажимает «Отправить на согласование поставщику». Это действие в API
-- создаёт заявку из позиций в статусе awaiting_submission и переводит их в
-- under_review. Так не появляется заявок у необработанных позиций.

COMMIT;
