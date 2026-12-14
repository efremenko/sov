-- СОВ — схема базы данных логистики и остатков
-- Кодировка: UTF-8. Все денежные значения — рубли.

BEGIN;

-- ---------------------------------------------------------------------------
-- Справочник типов логистических объектов
-- ---------------------------------------------------------------------------
CREATE TABLE facility_type (
    code        text PRIMARY KEY,
    name        text NOT NULL,
    short_name  text NOT NULL
);

COMMENT ON TABLE facility_type IS 'Типы логистических объектов: РЦ, СЦ, ДС, магазин.';
COMMENT ON COLUMN facility_type.code IS 'RC — распределительный центр, SC — сортировочный центр, DS — даркстор, STORE — магазин.';

-- ---------------------------------------------------------------------------
-- Логистические объекты
-- ---------------------------------------------------------------------------
CREATE TABLE facility (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code              text NOT NULL UNIQUE,
    name              text NOT NULL,
    type_code         text NOT NULL REFERENCES facility_type (code),
    city              text NOT NULL,
    region            text NOT NULL,
    address           text NOT NULL,
    status            text NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'opening', 'closed')),
    parent_id         bigint REFERENCES facility (id) ON DELETE SET NULL,
    area_m2           numeric(10, 2) CHECK (area_m2 IS NULL OR area_m2 > 0),
    capacity_pallets  integer CHECK (capacity_pallets IS NULL OR capacity_pallets >= 0),
    latitude          numeric(9, 6),
    longitude         numeric(9, 6),
    opened_at         date,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (parent_id IS NULL OR parent_id <> id)
);

COMMENT ON TABLE facility IS 'Логистические объекты компании: РЦ, СЦ, дарксторы и магазины.';
COMMENT ON COLUMN facility.parent_id IS 'Источник пополнения: для магазина — СЦ или РЦ, для СЦ — РЦ, для даркстора — ближайший СЦ.';
COMMENT ON COLUMN facility.capacity_pallets IS 'Проектная ёмкость, паллетомест.';

CREATE INDEX facility_type_code_idx ON facility (type_code);
CREATE INDEX facility_city_idx ON facility (city);
CREATE INDEX facility_parent_idx ON facility (parent_id);
CREATE INDEX facility_status_idx ON facility (status);

-- ---------------------------------------------------------------------------
-- Поставщики
-- ---------------------------------------------------------------------------
CREATE TABLE supplier (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            text NOT NULL,
    inn             varchar(12) NOT NULL UNIQUE
                    CHECK (inn ~ '^[0-9]{10}$' OR inn ~ '^[0-9]{12}$'),
    contact_person  text,
    phone           text,
    email           text,
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE supplier IS 'Поставщики товаров.';
COMMENT ON COLUMN supplier.inn IS 'ИНН: 10 цифр для юрлица, 12 — для ИП.';

-- ---------------------------------------------------------------------------
-- Категории товаров
-- ---------------------------------------------------------------------------
CREATE TABLE product_category (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent_id  bigint REFERENCES product_category (id) ON DELETE SET NULL,
    name       text NOT NULL,
    slug       text NOT NULL UNIQUE
);

COMMENT ON TABLE product_category IS 'Иерархический справочник категорий товаров.';

-- ---------------------------------------------------------------------------
-- Товары
-- ---------------------------------------------------------------------------
CREATE TABLE product (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku             text NOT NULL UNIQUE,
    name            text NOT NULL,
    category_id     bigint NOT NULL REFERENCES product_category (id),
    brand           text,
    unit            text NOT NULL
                    CHECK (unit IN ('шт', 'уп', 'набор', 'м', 'м2', 'л', 'кг', 'лист')),
    pack_qty        integer NOT NULL DEFAULT 1 CHECK (pack_qty > 0),
    price_retail    numeric(12, 2) NOT NULL CHECK (price_retail >= 0),
    price_purchase  numeric(12, 2) NOT NULL CHECK (price_purchase >= 0),
    weight_kg       numeric(10, 3) CHECK (weight_kg IS NULL OR weight_kg >= 0),
    volume_m3       numeric(10, 4) CHECK (volume_m3 IS NULL OR volume_m3 >= 0),
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE product IS 'Карточки товаров.';
COMMENT ON COLUMN product.pack_qty IS 'Количество единиц в упаковке для цен и остатков.';

CREATE INDEX product_category_idx ON product (category_id);
CREATE INDEX product_active_idx ON product (is_active);

-- ---------------------------------------------------------------------------
-- Поставки
-- ---------------------------------------------------------------------------
CREATE TABLE supply (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number          text NOT NULL UNIQUE,
    supplier_id     bigint NOT NULL REFERENCES supplier (id),
    facility_id     bigint NOT NULL REFERENCES facility (id),
    status          text NOT NULL DEFAULT 'planned'
                    CHECK (status IN ('planned', 'in_transit', 'received', 'cancelled')),
    planned_at      timestamptz NOT NULL,
    shipped_at      timestamptz,
    received_at     timestamptz,
    invoice_number  text,
    total_amount    numeric(14, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    comment         text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (received_at IS NULL OR shipped_at IS NULL OR received_at >= shipped_at)
);

COMMENT ON TABLE supply IS 'Поставки товаров на логистические объекты.';
COMMENT ON COLUMN supply.total_amount IS 'Сумма по плановому количеству и закупочной цене.';
COMMENT ON COLUMN supply.status IS 'planned — запланирована, in_transit — в пути, received — принята целиком (без довозов), cancelled — отменена.';

CREATE INDEX supply_facility_planned_idx ON supply (facility_id, planned_at DESC);
CREATE INDEX supply_supplier_idx ON supply (supplier_id);
CREATE INDEX supply_status_idx ON supply (status);
CREATE INDEX supply_planned_idx ON supply (planned_at);

-- ---------------------------------------------------------------------------
-- Строки поставки
-- ---------------------------------------------------------------------------
CREATE TABLE supply_item (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supply_id       bigint NOT NULL REFERENCES supply (id) ON DELETE CASCADE,
    product_id      bigint NOT NULL REFERENCES product (id),
    qty_planned     integer NOT NULL CHECK (qty_planned > 0),
    qty_received    integer NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
    purchase_price  numeric(12, 2) NOT NULL CHECK (purchase_price > 0),
    UNIQUE (supply_id, product_id)
);

COMMENT ON TABLE supply_item IS 'Товарные строки поставки: план и факт приёмки.';

CREATE INDEX supply_item_product_idx ON supply_item (product_id);

-- ---------------------------------------------------------------------------
-- Актуальные остатки
-- ---------------------------------------------------------------------------
CREATE TABLE stock (
    facility_id    bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    product_id     bigint NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    qty_on_hand    integer NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
    qty_reserved   integer NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
    qty_available  integer GENERATED ALWAYS AS (qty_on_hand - qty_reserved) STORED,
    min_stock      integer NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (facility_id, product_id),
    CHECK (qty_reserved <= qty_on_hand)
);

COMMENT ON TABLE stock IS 'Текущий снимок остатков товара на объекте. Одна строка = товар на объекте.';
COMMENT ON COLUMN stock.qty_available IS 'Доступно к продаже/отгрузке: на складе минус резерв.';
COMMENT ON COLUMN stock.min_stock IS 'Минимальный страховой остаток для объекта.';

CREATE INDEX stock_product_idx ON stock (product_id);
CREATE INDEX stock_low_idx ON stock (facility_id, product_id)
    WHERE qty_on_hand - qty_reserved < min_stock;

-- ---------------------------------------------------------------------------
-- Автообновление updated_at
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER facility_updated_at
    BEFORE UPDATE ON facility
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER product_updated_at
    BEFORE UPDATE ON product
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER supply_updated_at
    BEFORE UPDATE ON supply
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER stock_updated_at
    BEFORE UPDATE ON stock
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Представления для отчётов
-- ---------------------------------------------------------------------------
CREATE VIEW v_facility AS
SELECT
    f.id,
    f.code,
    f.name,
    ft.short_name AS type_short,
    ft.name       AS type_name,
    f.city,
    f.region,
    f.status,
    p.code        AS parent_code,
    p.name        AS parent_name,
    f.area_m2,
    f.capacity_pallets,
    f.opened_at
FROM facility f
JOIN facility_type ft ON ft.code = f.type_code
LEFT JOIN facility p ON p.id = f.parent_id;

COMMENT ON VIEW v_facility IS 'Объекты с расшифровкой типа и источника пополнения.';

CREATE VIEW v_stock AS
SELECT
    s.facility_id,
    f.code        AS facility_code,
    f.name        AS facility_name,
    ft.short_name AS facility_type,
    f.city,
    s.product_id,
    p.sku,
    p.name        AS product_name,
    c.name        AS category_name,
    s.qty_on_hand,
    s.qty_reserved,
    s.qty_available,
    s.min_stock,
    (s.qty_available < s.min_stock) AS is_low_stock,
    s.updated_at
FROM stock s
JOIN facility f ON f.id = s.facility_id
JOIN facility_type ft ON ft.code = f.type_code
JOIN product p ON p.id = s.product_id
JOIN product_category c ON c.id = p.category_id;

COMMENT ON VIEW v_stock IS 'Остатки с названиями объекта, товара и категории.';

CREATE VIEW v_low_stock AS
SELECT *
FROM v_stock
WHERE is_low_stock;

COMMENT ON VIEW v_low_stock IS 'Позиции, где доступный остаток ниже минимального.';

CREATE VIEW v_supply_summary AS
SELECT
    s.id,
    s.number,
    s.status,
    s.planned_at,
    s.shipped_at,
    s.received_at,
    sup.name      AS supplier_name,
    f.code        AS facility_code,
    f.name        AS facility_name,
    ft.short_name AS facility_type,
    (SELECT count(*) FROM supply_item si WHERE si.supply_id = s.id) AS items_count,
    (SELECT coalesce(sum(si.qty_planned), 0) FROM supply_item si WHERE si.supply_id = s.id) AS qty_planned,
    (SELECT coalesce(sum(si.qty_received), 0) FROM supply_item si WHERE si.supply_id = s.id) AS qty_received,
    s.total_amount
FROM supply s
JOIN supplier sup ON sup.id = s.supplier_id
JOIN facility f ON f.id = s.facility_id
JOIN facility_type ft ON ft.code = f.type_code;

COMMENT ON VIEW v_supply_summary IS 'Поставки с количеством строк и итогами по плану и факту.';

COMMIT;
