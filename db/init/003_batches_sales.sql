-- СОВ — партионный учёт и продажи
-- Упрощённая модель: одна поставка = одна приёмка, без довозов и частичных приёмок.
-- Партии создаются только для принятых поставок в магазины.

BEGIN;

-- ---------------------------------------------------------------------------
-- Партии товара
-- ---------------------------------------------------------------------------
CREATE TABLE stock_batch (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supply_item_id bigint NOT NULL UNIQUE REFERENCES supply_item (id) ON DELETE CASCADE,
    facility_id    bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    product_id     bigint NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    qty_received   integer NOT NULL CHECK (qty_received > 0),
    qty_sold       integer NOT NULL DEFAULT 0 CHECK (qty_sold >= 0),
    qty_reserved   integer NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
    qty_available  integer GENERATED ALWAYS AS
                       (qty_received - qty_sold - qty_reserved) STORED,
    unit_cost      numeric(12, 2) NOT NULL CHECK (unit_cost > 0),
    received_at    timestamptz NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (qty_sold + qty_reserved <= qty_received)
);

COMMENT ON TABLE stock_batch IS
    'Партия товара из конкретной строки поставки. Одна строка поставки — одна партия.';
COMMENT ON COLUMN stock_batch.qty_reserved IS
    'Количество под клиентскими заказами. В дашборде считается проданным.';
COMMENT ON COLUMN stock_batch.qty_available IS
    'Свободный остаток: получено минус продано минус резерв.';

CREATE INDEX stock_batch_facility_idx ON stock_batch (facility_id);
CREATE INDEX stock_batch_product_idx ON stock_batch (product_id);
CREATE INDEX stock_batch_received_idx ON stock_batch (received_at);

-- ---------------------------------------------------------------------------
-- Продажи покупателям
-- ---------------------------------------------------------------------------
CREATE TABLE sale (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number       text NOT NULL UNIQUE,
    facility_id  bigint NOT NULL REFERENCES facility (id),
    sold_at      timestamptz NOT NULL,
    total_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    created_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE sale IS 'Продажа покупателю в магазине.';

CREATE INDEX sale_facility_sold_idx ON sale (facility_id, sold_at DESC);
CREATE INDEX sale_sold_idx ON sale (sold_at);

CREATE TABLE sale_item (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sale_id    bigint NOT NULL REFERENCES sale (id) ON DELETE CASCADE,
    batch_id   bigint NOT NULL REFERENCES stock_batch (id),
    qty        integer NOT NULL CHECK (qty > 0),
    unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
    UNIQUE (sale_id, batch_id)
);

COMMENT ON TABLE sale_item IS
    'Строка продажи. Ссылка на партию позволяет понять, из какой поставки продан товар.';

CREATE INDEX sale_item_batch_idx ON sale_item (batch_id);

-- ---------------------------------------------------------------------------
-- Детализация по партиям: остаток, последняя продажа, мёртвый сток
-- ---------------------------------------------------------------------------
CREATE VIEW v_store_batch_stock AS
SELECT
    t.*,
    (t.qty_available > 0
        AND t.days_without_sale >= 30
        AND t.sku_stale_cost >= 50000) AS is_dead,
    CASE
        WHEN t.qty_available > 0
            AND t.days_without_sale >= 30
            AND t.sku_stale_cost >= 50000
        THEN t.available_cost
        ELSE 0
    END AS dead_cost
FROM (
    SELECT
        b.id              AS batch_id,
        s.id              AS supply_id,
        s.number          AS supply_number,
        s.received_at     AS supply_date,
        s.invoice_number,
        sup.id            AS supplier_id,
        sup.name          AS supplier_name,
        f.id              AS facility_id,
        f.code            AS facility_code,
        f.name            AS facility_name,
        f.address         AS facility_address,
        f.city,
        f.region,
        p.id              AS product_id,
        p.sku,
        p.name            AS product_name,
        c.id              AS category_id,
        c.name            AS category_name,
        b.qty_received,
        b.qty_sold,
        b.qty_reserved,
        b.qty_available,
        b.unit_cost,
        round(b.qty_available * b.unit_cost, 2) AS available_cost,
        sales.last_sale_at,
        calc.days_without_sale,
        (current_date - b.received_at::date) AS days_in_stock,
        -- Суммарная стоимость непродающихся остатков одного товара
        -- одного поставщика в магазине: учитываем все партии этого SKU,
        -- даже если товар пришёл несколькими поставками.
        coalesce(
            sum(
                CASE
                    WHEN b.qty_available > 0 AND calc.days_without_sale >= 30
                    THEN round(b.qty_available * b.unit_cost, 2)
                    ELSE 0
                END
            ) OVER (PARTITION BY b.facility_id, s.supplier_id, b.product_id),
            0
        ) AS sku_stale_cost,
        CASE
            WHEN b.qty_available = 0 THEN 'sold_out'
            WHEN calc.days_without_sale < 30 THEN 'active'
            WHEN calc.days_without_sale < 60 THEN '30-59'
            WHEN calc.days_without_sale < 90 THEN '60-89'
            ELSE '90+'
        END AS age_bucket
    FROM stock_batch b
    JOIN supply_item si ON si.id = b.supply_item_id
    JOIN supply s ON s.id = si.supply_id
    JOIN supplier sup ON sup.id = s.supplier_id
    JOIN facility f ON f.id = b.facility_id
    JOIN product p ON p.id = b.product_id
    JOIN product_category c ON c.id = p.category_id
    CROSS JOIN LATERAL (
        SELECT max(sa.sold_at) AS last_sale_at
        FROM sale_item sai
        JOIN sale sa ON sa.id = sai.sale_id
        WHERE sai.batch_id = b.id
    ) sales
    CROSS JOIN LATERAL (
        SELECT (current_date - coalesce(sales.last_sale_at::date, b.received_at::date))
            AS days_without_sale
    ) calc
    WHERE f.type_code = 'STORE'
) t;

COMMENT ON VIEW v_store_batch_stock IS
    'Остатки по партиям в магазинах: номер СФ/заказа, последняя продажа и мёртвый сток. Порог 50 000 ₽ проверяется по суммарной стоимости непродающихся остатков одного товара одного поставщика в магазине (все партии этого SKU).';

-- ---------------------------------------------------------------------------
-- Сводка по поставке в магазин
-- ---------------------------------------------------------------------------
CREATE VIEW v_store_supply_stock AS
SELECT
    supply_id,
    supply_number,
    supply_date,
    supplier_id,
    supplier_name,
    facility_id,
    facility_code,
    facility_name,
    city,
    region,
    count(*)                                   AS items_count,
    sum(qty_received)                          AS qty_received,
    sum(qty_sold)                              AS qty_sold,
    sum(qty_reserved)                          AS qty_reserved,
    sum(qty_available)                         AS qty_available,
    sum(available_cost)                        AS available_cost,
    count(*) FILTER (WHERE last_sale_at IS NULL) AS never_sold_items,
    max(last_sale_at)                          AS last_sale_at,
    max(days_without_sale) FILTER (WHERE qty_available > 0) AS max_days_without_sale,
    count(*) FILTER (WHERE is_dead)            AS dead_items,
    sum(qty_available) FILTER (WHERE is_dead)  AS dead_qty,
    sum(dead_cost)                             AS dead_cost,
    (current_date - supply_date::date)         AS age_days,
    (sum(dead_cost) / NULLIF(sum(available_cost), 0)) AS dead_share,
    (sum(dead_cost) > 0)                       AS has_dead_stock
FROM v_store_batch_stock
GROUP BY supply_id, supply_number, supply_date, supplier_id, supplier_name,
         facility_id, facility_code, facility_name, city, region;

COMMENT ON VIEW v_store_supply_stock IS
    'Сводка по каждой поставке в магазин: остаток, последняя продажа, мёртвый сток.';

-- ---------------------------------------------------------------------------
-- Сводка по поставщику
-- ---------------------------------------------------------------------------
CREATE VIEW v_supplier_stock AS
SELECT
    supplier_id,
    supplier_name,
    count(DISTINCT supply_id)                  AS supplies_count,
    sum(items_count)                           AS items_count,
    sum(qty_received)                          AS qty_received,
    sum(qty_sold)                              AS qty_sold,
    sum(qty_available)                         AS qty_available,
    sum(available_cost)                        AS available_cost,
    sum(dead_qty)                              AS dead_qty,
    sum(dead_cost)                             AS dead_cost,
    (sum(dead_cost) / NULLIF(sum(available_cost), 0)) AS dead_share,
    count(*) FILTER (WHERE has_dead_stock)     AS supplies_with_dead_stock,
    max(supply_date)                           AS last_supply_at,
    max(last_sale_at)                          AS last_sale_at
FROM v_store_supply_stock
GROUP BY supplier_id, supplier_name;

COMMENT ON VIEW v_supplier_stock IS
    'Сводка по поставщикам: стоимость остатка и доля мёртвого стока.';

CREATE VIEW v_dead_stock AS
SELECT *
FROM v_store_batch_stock
WHERE is_dead;

COMMENT ON VIEW v_dead_stock IS
    'Только позиции мёртвого стока: доступно больше нуля, нет продаж 30 дней и суммарная стоимость остатка товара одного поставщика в магазине от 50 000 ₽ (по всем его партиям).';

COMMIT;
