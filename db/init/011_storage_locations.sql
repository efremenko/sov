-- СОВ — места хранения, остатки по локациям и штрихкоды.
--
-- Задание на перемещение в зону возврата требует детализации по местам
-- хранения: торговый зал, демостенды, складские ячейки. Сумма остатков
-- по локациям для каждой партии равна stock_batch.qty_available.
--
-- Набор мест хранения одинаков для всех магазинов:
--   * торговый зал  — А-1, А-2, А-3;
--   * демостенды    — № 1, № 2;
--   * склад         — А-01-01 … А-01-05;
--   * буфер возврата — Б-02;
--   * зона уценки   — У-01.
--
-- Раскладка остатка партии по местам хранения распределяется детерминированно:
--   40 % — торговый зал + склад + демостенд;
--   10 % — только склад;
--   25 % — склад + торговый зал;
--   25 % — склад + демостенд.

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
                CHECK (zone_type IN ('sales_floor', 'demo', 'warehouse',
                                     'buffer', 'markdown')),
    sort_order  integer NOT NULL DEFAULT 100,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, code)
);

COMMENT ON TABLE storage_location IS
    'Места хранения товара внутри магазина: торговый зал, демостенд, складская ячейка, буфер возврата, зона уценки.';
COMMENT ON COLUMN storage_location.zone_type IS
    'sales_floor — торговый зал, demo — демостенд/экспозиция, warehouse — складская ячейка, buffer — буфер возврата, markdown — зона уценки.';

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
-- Штрихкоды товаров (техническое поле; в интерфейсах используется артикул
-- и штрихкод поставщика из supplier_product).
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
        ('А-1',     'Торговый зал · зона А-1',  'sales_floor', 10),
        ('А-2',     'Торговый зал · зона А-2',  'sales_floor', 11),
        ('А-3',     'Торговый зал · зона А-3',  'sales_floor', 12),
        ('№ 1',     'Демостенд № 1',            'demo',        20),
        ('№ 2',     'Демостенд № 2',            'demo',        21),
        ('А-01-01', 'Склад · ячейка А-01-01',   'warehouse',   30),
        ('А-01-02', 'Склад · ячейка А-01-02',   'warehouse',   31),
        ('А-01-03', 'Склад · ячейка А-01-03',   'warehouse',   32),
        ('А-01-04', 'Склад · ячейка А-01-04',   'warehouse',   33),
        ('А-01-05', 'Склад · ячейка А-01-05',   'warehouse',   34),
        ('Б-02',    'Буфер возврата Б-02',      'buffer',      60),
        ('У-01',    'Зона уценки У-01',         'markdown',    70)
) AS v(code, name, zone_type, sort_order)
WHERE f.type_code = 'STORE';

-- ---------------------------------------------------------------------------
-- Раскладка остатков партий по местам хранения
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    b record;
    v_qty integer;
    v_r integer;
    v_h integer;
    v_floor integer;
    v_demo integer;
    v_wh integer;
    v_fc text;
    v_dc text;
    v_wc text;
BEGIN
    FOR b IN
        SELECT sb.id, sb.facility_id, sb.product_id, sb.qty_available,
               row_number() OVER (ORDER BY sb.id) AS rn
        FROM stock_batch sb
        JOIN facility f ON f.id = sb.facility_id
        WHERE f.type_code = 'STORE'
          AND sb.qty_available > 0
        ORDER BY sb.id
    LOOP
        v_qty := b.qty_available;
        v_r := (b.rn - 1) % 100;
        v_h := hashtext('loc-' || b.id) & 2147483647;

        v_fc := 'А-' || (1 + (v_h % 3))::text;
        v_dc := '№ ' || (1 + (v_h % 2))::text;
        v_wc := 'А-01-0' || (1 + (v_h % 5))::text;

        IF v_r < 40 AND v_qty >= 3 THEN
            -- 40 % — торговый зал + склад + демостенд.
            v_floor := 1 + (v_h % (v_qty - 2));
            v_demo := 1;
            v_wh := v_qty - v_floor - v_demo;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_floor
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_fc;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_wh
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_demo
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_dc;

        ELSIF v_r < 50 THEN
            -- 10 % — только склад.
            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_qty
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;

        ELSIF v_r < 75 AND v_qty >= 2 THEN
            -- 25 % — склад + торговый зал.
            v_floor := 1 + (v_h % (v_qty - 1));
            v_wh := v_qty - v_floor;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_floor
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_fc;

            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_wh
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;

        ELSIF v_r < 75 THEN
            -- Мелкая партия: кладём в склад целиком.
            INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
            SELECT sl.id, b.id, b.product_id, v_qty
            FROM storage_location sl
            WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;

        ELSE
            -- 25 % — склад + демостенд.
            IF v_qty >= 2 THEN
                v_demo := 1 + (v_h % (v_qty - 1));
                v_wh := v_qty - v_demo;

                INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
                SELECT sl.id, b.id, b.product_id, v_demo
                FROM storage_location sl
                WHERE sl.facility_id = b.facility_id AND sl.code = v_dc;

                INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
                SELECT sl.id, b.id, b.product_id, v_wh
                FROM storage_location sl
                WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;
            ELSE
                INSERT INTO stock_location_balance (location_id, batch_id, product_id, qty)
                SELECT sl.id, b.id, b.product_id, v_qty
                FROM storage_location sl
                WHERE sl.facility_id = b.facility_id AND sl.code = v_wc;
            END IF;
        END IF;
    END LOOP;
END $$;

COMMIT;
