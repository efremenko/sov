-- СОВ — места хранения, остатки по локациям и штрихкоды.
--
-- Задание на перемещение в зону возврата требует детализации по местам
-- хранения: торговый зал, демостенды, складские ячейки. Сумма остатков
-- по локациям для каждой партии равна stock_batch.qty_available.
--
-- У всех магазинов одинаковый набор мест хранения: торговый зал, демостенд
-- и две складские ячейки. Остатки партий раскладываются по ним, поэтому
-- конфигурация любого магазина полная и одинаковая: магазинов без детальной
-- раскладки не бывает.

BEGIN;

-- ---------------------------------------------------------------------------
-- Места хранения
-- ---------------------------------------------------------------------------
CREATE TABLE storage_location (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    facility_id bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    code        text NOT NULL,
    name        text NOT NULL,
    zone_type   text NOT NULL
                CHECK (zone_type IN ('sales_floor', 'demo', 'warehouse', 'buffer')),
    sort_order  integer NOT NULL DEFAULT 100,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, code)
);

COMMENT ON TABLE storage_location IS
    'Места хранения товара внутри магазина: торговый зал, демостенд, складская ячейка, буфер возврата.';
COMMENT ON COLUMN storage_location.zone_type IS
    'sales_floor — торговый зал, demo — демостенд/экспозиция, warehouse — складская ячейка, buffer — зона возврата.';

CREATE INDEX storage_location_facility_idx
    ON storage_location (facility_id, zone_type, sort_order);

-- ---------------------------------------------------------------------------
-- Остатки по местам хранения
-- ---------------------------------------------------------------------------
CREATE TABLE stock_location_balance (
    location_id bigint NOT NULL REFERENCES storage_location (id) ON DELETE CASCADE,
    batch_id    bigint NOT NULL REFERENCES stock_batch (id) ON DELETE CASCADE,
    product_id  bigint NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    qty         integer NOT NULL CHECK (qty > 0),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (location_id, batch_id)
);

COMMENT ON TABLE stock_location_balance IS
    'Остаток партии в конкретном месте хранения. Сумма qty по партии равна stock_batch.qty_available.';

CREATE INDEX stock_location_balance_batch_idx
    ON stock_location_balance (batch_id);

-- ---------------------------------------------------------------------------
-- Штрихкоды товаров
-- ---------------------------------------------------------------------------
ALTER TABLE product ADD COLUMN barcode text;

COMMENT ON COLUMN product.barcode IS
    'Штрихкод товара для задания на перемещение. Если ШК нет — NULL.';

-- Детерминированные демо-ШК. Две позиции намеренно оставляем без ШК,
-- чтобы проверить прочерк в документе и блок предупреждений.
UPDATE product
SET barcode = '46' || lpad(id::text, 11, '0');

UPDATE product
SET barcode = NULL
WHERE id IN (
    SELECT id FROM product ORDER BY id LIMIT 2
);

-- ---------------------------------------------------------------------------
-- Единый набор мест хранения для всех магазинов
-- ---------------------------------------------------------------------------
INSERT INTO storage_location (facility_id, code, name, zone_type, sort_order)
SELECT f.id, v.code, v.name, v.zone_type, v.sort_order
FROM facility f
CROSS JOIN (
    VALUES
        ('ТЗ-01', 'Торговый зал · витрина', 'sales_floor', 10),
        ('ДЕМО-01', 'Демостенд', 'demo', 15),
        ('С-01-01', 'Стеллаж 1 · ячейка 1', 'warehouse', 21),
        ('С-01-02', 'Стеллаж 1 · ячейка 2', 'warehouse', 22)
) AS v(code, name, zone_type, sort_order)
WHERE f.type_code = 'STORE';

-- ---------------------------------------------------------------------------
-- Раскладка остатков партий по местам хранения
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    b record;
    v_qty integer;
    v_floor integer;
    v_rest integer;
    v_cell1 integer;
    v_cell2 integer;
BEGIN
    FOR b IN
        SELECT sb.id, sb.facility_id, sb.product_id, sb.qty_available
        FROM stock_batch sb
        JOIN facility f ON f.id = sb.facility_id
        WHERE f.type_code = 'STORE'
          AND sb.qty_available > 0
        ORDER BY sb.id
    LOOP
        v_qty := b.qty_available;

        IF v_qty = 1 THEN
            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, 1
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = 'С-01-01';
        ELSIF v_qty = 2 THEN
            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v.qty
            FROM storage_location sl
            JOIN (VALUES ('ТЗ-01', 1), ('С-01-01', 1)) AS v(code, qty)
              ON v.code = sl.code
            WHERE sl.facility_id = b.facility_id;
        ELSIF v_qty = 3 THEN
            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v.qty
            FROM storage_location sl
            JOIN (VALUES ('ТЗ-01', 1), ('ДЕМО-01', 1), ('С-01-01', 1)) AS v(code, qty)
              ON v.code = sl.code
            WHERE sl.facility_id = b.facility_id;
        ELSE
            v_floor := GREATEST(1, v_qty / 4);
            v_rest := v_qty - v_floor - 1;
            v_cell1 := (v_rest + 1) / 2;
            v_cell2 := v_rest / 2;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v.qty
            FROM storage_location sl
            JOIN (
                VALUES
                    ('ТЗ-01', v_floor),
                    ('ДЕМО-01', 1),
                    ('С-01-01', v_cell1),
                    ('С-01-02', v_cell2)
            ) AS v(code, qty) ON v.code = sl.code
            WHERE sl.facility_id = b.facility_id
              AND v.qty > 0;
        END IF;
    END LOOP;
END $$;

COMMIT;
