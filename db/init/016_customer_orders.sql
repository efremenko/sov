-- СОВ — клиентские заказы и резерв под них.
--
-- Резерв партии (`stock_batch.qty_reserved`) — это товар под уже оформленный
-- клиентский заказ, который пока не доехал до покупателя. Для магазина такой
-- товар считается проданным: заказ оформлен, деньги за ним закреплены.
--
-- Чтобы резерв не был «безымянным» числом без даты, вводим сущность заказа:
-- customer_order + customer_order_item. Каждая позиция с резервом
-- объясняется строкой открытого заказа, а дата оформления заказа становится
-- датой активности: она учитывается в «последней продаже» и в мёртвом стоке
-- наравне с фактическими продажами.
--
-- Инвариант: суммарное количество по открытым заказам партии равно её
-- qty_reserved (в демо-данных это выполняется при генерации заказов).
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 004 (там проставлены резервы) и 015.

BEGIN;

-- ---------------------------------------------------------------------------
-- Заказы покупателей
-- ---------------------------------------------------------------------------
CREATE TABLE customer_order (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number       text NOT NULL UNIQUE,
    facility_id  bigint NOT NULL REFERENCES facility (id),
    created_at   timestamptz NOT NULL,
    status       text NOT NULL DEFAULT 'placed'
                     CHECK (status IN ('placed', 'shipped', 'cancelled')),
    shipped_at   timestamptz,
    total_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    CONSTRAINT customer_order_shipped_check CHECK (
        (status = 'shipped') = (shipped_at IS NOT NULL)
    )
);

COMMENT ON TABLE customer_order IS
    'Клиентский заказ (интернет-заказ или заказ в магазине). Открытый заказ (placed) держит товар в резерве и считается проданным.';
COMMENT ON COLUMN customer_order.created_at IS
    'Дата оформления заказа. Считается датой активности наравне с продажей.';

CREATE INDEX customer_order_facility_idx ON customer_order (facility_id, created_at DESC);
CREATE INDEX customer_order_created_idx ON customer_order (created_at);
CREATE INDEX customer_order_status_idx ON customer_order (status);

CREATE TABLE customer_order_item (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id   bigint NOT NULL REFERENCES customer_order (id) ON DELETE CASCADE,
    batch_id   bigint NOT NULL REFERENCES stock_batch (id),
    product_id bigint NOT NULL REFERENCES product (id),
    qty        integer NOT NULL CHECK (qty > 0),
    unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
    UNIQUE (order_id, batch_id)
);

COMMENT ON TABLE customer_order_item IS
    'Строка заказа. Резервирует товар из конкретной партии (batch_id); qty — сколько единиц держит открытый заказ.';

CREATE INDEX customer_order_item_order_idx ON customer_order_item (order_id);
CREATE INDEX customer_order_item_batch_idx ON customer_order_item (batch_id);

-- ---------------------------------------------------------------------------
-- Демонстрационные заказы: объясняем каждый резерв открытым заказом.
-- Заказ оформлен недавно (открытый заказ ждёт доставки), поэтому позиция
-- с резервом не является мёртвым стоком — по ней есть недавняя активность.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    b          record;
    v_h        int;
    v_age      int;
    v_created  timestamptz;
    v_order_id bigint;
    v_price    numeric(12, 2);
BEGIN
    FOR b IN
        SELECT sb.id,
               sb.facility_id,
               sb.product_id,
               sb.qty_reserved,
               sb.received_at,
               p.price_retail
        FROM stock_batch sb
        JOIN product p ON p.id = sb.product_id
        WHERE sb.qty_reserved > 0
        ORDER BY sb.id
    LOOP
        v_h := (hashtext('order-' || b.id) & 2147483647);

        -- 0..24 дней назад — открытые заказы, которые ещё не отгружены.
        v_age := v_h % 25;
        v_created := now()
            - (v_age || ' days')::interval
            - ((v_h % 12) || ' hours')::interval;

        IF v_created < b.received_at + interval '2 hours' THEN
            v_created := b.received_at + interval '2 hours';
        END IF;
        IF v_created > now() THEN
            v_created := now();
        END IF;

        v_price := round(
            b.price_retail * (0.90 + ((v_h % 11) / 100.0)),
            2
        );

        INSERT INTO customer_order
            (number, facility_id, created_at, status, total_amount)
        VALUES
            ('ЗК-' || lpad(b.id::text, 6, '0'), b.facility_id, v_created,
             'placed', round(b.qty_reserved * v_price, 2))
        RETURNING id INTO v_order_id;

        INSERT INTO customer_order_item
            (order_id, batch_id, product_id, qty, unit_price)
        VALUES
            (v_order_id, b.id, b.product_id, b.qty_reserved, v_price);
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Представление остатков: дата активности = последняя продажа или заказ.
-- Добавляем last_order_at; last_sale_at считаем как более позднее из продажи
-- и оформленного заказа (GREATEST игнорирует NULL, поэтому если активности нет
-- вовсе, остаётся NULL).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_store_batch_stock AS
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
    END AS dead_cost,
    COALESCE(bs.status, 'pending') AS status,
    bs.updated_at AS status_updated_at,
    rr.number AS return_request_number,
    rr.status AS return_request_status,
    ri.decision AS return_request_decision,
    -- Дата последнего оформленного заказа по партии. Новая колонка добавляется
    -- в конец, чтобы CREATE OR REPLACE VIEW не менял порядок существующих.
    (
        SELECT max(co.created_at)
        FROM customer_order_item coi
        JOIN customer_order co ON co.id = coi.order_id
        WHERE coi.batch_id = t.batch_id
          AND co.status <> 'cancelled'
    ) AS last_order_at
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
        GREATEST(sales.last_sale_at, orders.last_order_at) AS last_sale_at,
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
        SELECT max(co.created_at) AS last_order_at
        FROM customer_order_item coi
        JOIN customer_order co ON co.id = coi.order_id
        WHERE coi.batch_id = b.id
          AND co.status <> 'cancelled'
    ) orders
    CROSS JOIN LATERAL (
        SELECT (current_date - coalesce(
            GREATEST(sales.last_sale_at, orders.last_order_at)::date,
            b.received_at::date)) AS days_without_sale
    ) calc
    WHERE f.type_code = 'STORE'
) t
LEFT JOIN batch_status bs ON bs.batch_id = t.batch_id
-- Партия входит в одну заявку; при гипотетическом дубле берём последнюю.
LEFT JOIN LATERAL (
    SELECT sri.request_id, sri.decision
    FROM supplier_return_request_item sri
    WHERE sri.batch_id = t.batch_id
    ORDER BY sri.request_id DESC
    LIMIT 1
) ri ON true
LEFT JOIN supplier_return_request rr ON rr.id = ri.request_id;

COMMENT ON VIEW v_store_batch_stock IS
    'Остатки по партиям в магазинах: номер СФ/заказа, последняя продажа (с учётом оформленных заказов), мёртвый сток, статус возврата и заявка на возврат. Порог 50 000 ₽ проверяется по суммарной стоимости непродающихся остатков одного товара одного поставщика в магазине (все партии этого SKU).';

-- v_dead_stock определён через SELECT *, поэтому его состав колонок нужно
-- пересобрать после изменения v_store_batch_stock.
CREATE OR REPLACE VIEW v_dead_stock AS
SELECT *
FROM v_store_batch_stock
WHERE is_dead;

COMMENT ON VIEW v_dead_stock IS
    'Только позиции мёртвого стока: доступно больше нуля, нет продаж и заказов 30 дней и суммарная стоимость остатка товара одного поставщика в магазине от 50 000 ₽ (по всем его партиям).';

COMMIT;

ANALYZE;
