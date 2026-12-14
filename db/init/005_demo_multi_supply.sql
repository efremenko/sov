-- СОВ — демонстрационный пример мёртвого стока из нескольких поставок
-- Один и тот же товар одного поставщика пришёл в магазин двумя поставками.
-- Каждая партия по отдельности дешевле 50 000 ₽, но суммарно они дают
-- ровно 50 000 ₽ и должны попасть в мёртвый сток обе.
-- ST-006, ООО «СтройБаза», STR-002 «Клей плиточный, 25 кг»:
--   поставка 1 — 5 шт × 2 000 ₽ = 10 000 ₽;
--   поставка 2 — 20 шт × 2 000 ₽ = 40 000 ₽;
--   продаж нет, обе поступили 120 дней назад.

BEGIN;

DO $$
DECLARE
    v_facility bigint;
    v_supplier bigint;
    v_product  bigint;
    v_supply   bigint;
    v_item     bigint;
    v_qty      integer;
    v_received timestamptz := now() - interval '120 days';
    v_cost     numeric(12, 2) := 2000;
    i          integer;
BEGIN
    SELECT id INTO v_facility FROM facility WHERE code = 'ST-006';
    SELECT id INTO v_supplier FROM supplier WHERE name = 'ООО «СтройБаза»';
    SELECT id INTO v_product FROM product WHERE sku = 'STR-002';

    FOR i IN 1..2 LOOP
        v_qty := CASE WHEN i = 1 THEN 5 ELSE 20 END;

        INSERT INTO supply
            (number, supplier_id, facility_id, status, planned_at,
             shipped_at, received_at, invoice_number, total_amount)
        VALUES
            ('П-0090' || i, v_supplier, v_facility, 'received',
             v_received - interval '2 days', v_received - interval '1 day',
             v_received, 'СФ-00900' || i, v_qty * v_cost)
        RETURNING id INTO v_supply;

        INSERT INTO supply_item
            (supply_id, product_id, qty_planned, qty_received, purchase_price)
        VALUES
            (v_supply, v_product, v_qty, v_qty, v_cost)
        RETURNING id INTO v_item;

        INSERT INTO stock_batch
            (supply_item_id, facility_id, product_id, qty_received, qty_sold,
             qty_reserved, unit_cost, received_at)
        VALUES
            (v_item, v_facility, v_product, v_qty, 0, 0, v_cost, v_received);
    END LOOP;

    -- Держим снимок остатков согласованным с партиями.
    INSERT INTO stock (facility_id, product_id, qty_on_hand, qty_reserved, min_stock)
    VALUES (v_facility, v_product, 25, 0, 4)
    ON CONFLICT (facility_id, product_id) DO UPDATE
    SET qty_on_hand = stock.qty_on_hand + EXCLUDED.qty_on_hand,
        updated_at = now();
END;
$$;

COMMIT;
