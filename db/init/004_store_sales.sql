-- СОВ — демонстрационные партии и продажи в магазинах
-- Запускается после 001–003. Пересоздаёт партии, продажи и остатки магазинов.

BEGIN;

TRUNCATE TABLE sale_item, sale, stock_batch RESTART IDENTITY CASCADE;

-- ---------------------------------------------------------------------------
-- Партии по принятым поставкам в магазины
-- Одна строка поставки = одна партия, без частичных приёмок.
-- ---------------------------------------------------------------------------
INSERT INTO stock_batch
    (supply_item_id, facility_id, product_id, qty_received, qty_sold,
     qty_reserved, unit_cost, received_at)
SELECT
    si.id,
    s.facility_id,
    si.product_id,
    si.qty_received,
    0,
    0,
    si.purchase_price,
    s.received_at
FROM supply_item si
JOIN supply s ON s.id = si.supply_id
JOIN facility f ON f.id = s.facility_id
WHERE f.type_code = 'STORE'
  AND s.status = 'received'
  AND si.qty_received > 0;

-- ---------------------------------------------------------------------------
-- Демонстрационные продажи и резервы
-- 20 % партий не продаются, 30 % продаются полностью, 50 % — частично.
-- Среди частично проданных половина имеет продажи за последние 30 дней,
-- половина — только старше 30 дней. Это и создаёт мёртвый сток.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    b record;
    v_h int;
    v_mode int;
    v_reserved int;
    v_sellable int;
    v_sold int;
    v_last_age int;
    v_last_at timestamptz;
    v_start timestamptz;
    v_sold_at timestamptz;
    v_events int;
    v_base int;
    v_extra int;
    v_qty int;
    v_price numeric(12, 2);
    v_sale_id bigint;
    j int;
BEGIN
    FOR b IN SELECT * FROM stock_batch ORDER BY id LOOP
        v_h := (hashtext('batch-' || b.id) & 2147483647);

        v_reserved := 0;
        IF v_h % 100 < 20 THEN
            v_reserved := (b.qty_received * (5 + v_h % 26)) / 100;
        END IF;

        v_sellable := b.qty_received - v_reserved;
        v_mode := (hashtext('mode-' || b.id) & 2147483647) % 100;

        IF v_mode < 20 THEN
            v_sold := 0;
        ELSIF v_mode < 50 THEN
            v_sold := v_sellable;
        ELSE
            v_sold := GREATEST(1, (v_sellable * (10 + v_h % 80)) / 100);
            v_sold := LEAST(v_sold, v_sellable);
        END IF;

        UPDATE stock_batch
        SET qty_reserved = v_reserved,
            qty_sold = v_sold
        WHERE id = b.id;

        CONTINUE WHEN v_sold = 0;

        IF v_mode < 50 THEN
            v_last_age := (hashtext('sold-age-' || b.id) & 2147483647) % 90;
        ELSIF v_mode < 75 THEN
            v_last_age := (hashtext('active-age-' || b.id) & 2147483647) % 30;
        ELSE
            v_last_age := 31 + ((hashtext('dead-age-' || b.id) & 2147483647) % 90);
        END IF;

        v_start := b.received_at + interval '2 hours';
        v_last_at := now()
            - (v_last_age || ' days')::interval
            - ((v_h % 12) || ' hours')::interval;

        IF v_last_at < v_start THEN
            v_last_at := v_start;
        END IF;
        IF v_last_at > now() THEN
            v_last_at := now();
        END IF;

        v_events := 1 + ((hashtext('events-' || b.id) & 2147483647) % 3);
        IF v_events > v_sold THEN
            v_events := v_sold;
        END IF;

        v_base := v_sold / v_events;
        v_extra := v_sold % v_events;

        FOR j IN 1..v_events LOOP
            v_qty := v_base + CASE WHEN j <= v_extra THEN 1 ELSE 0 END;
            CONTINUE WHEN v_qty <= 0;

            IF v_events = 1 THEN
                v_sold_at := v_last_at;
            ELSE
                v_sold_at := v_start + make_interval(
                    secs => (
                        extract(epoch FROM (v_last_at - v_start))
                        * (j - 1) / (v_events - 1)
                    )::double precision
                );
            END IF;

            IF v_sold_at < b.received_at THEN
                v_sold_at := b.received_at;
            END IF;
            IF v_sold_at > now() THEN
                v_sold_at := now();
            END IF;

            SELECT price_retail INTO v_price
            FROM product
            WHERE id = b.product_id;

            v_price := round(
                v_price * (0.90 + ((hashtext('price-' || b.id || '-' || j) & 2147483647) % 11) / 100.0),
                2
            );

            INSERT INTO sale (number, facility_id, sold_at, total_amount)
            VALUES (
                'S-' || lpad(b.id::text, 6, '0') || '-' || j::text,
                b.facility_id,
                v_sold_at,
                round(v_qty * v_price, 2)
            )
            RETURNING id INTO v_sale_id;

            INSERT INTO sale_item (sale_id, batch_id, qty, unit_price)
            VALUES (v_sale_id, b.id, v_qty, v_price);
        END LOOP;
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Остатки магазинов собираем из партий, чтобы stock и партии не расходились.
-- qty_available = qty_on_hand - qty_reserved, как и в основной таблице.
-- ---------------------------------------------------------------------------
DELETE FROM stock
WHERE facility_id IN (SELECT id FROM facility WHERE type_code = 'STORE');

INSERT INTO stock (facility_id, product_id, qty_on_hand, qty_reserved, min_stock)
SELECT
    s.facility_id,
    s.product_id,
    s.qty_on_hand,
    s.qty_reserved,
    2 + ((hashtext(s.facility_id::text || ':' || s.product_id::text || ':min')
          & 2147483647) % 6)
FROM (
    SELECT
        b.facility_id,
        b.product_id,
        sum(b.qty_received - b.qty_sold)::integer AS qty_on_hand,
        sum(b.qty_reserved)::integer              AS qty_reserved
    FROM stock_batch b
    GROUP BY b.facility_id, b.product_id
    HAVING sum(b.qty_received - b.qty_sold) > 0
) s;

COMMIT;

ANALYZE;
