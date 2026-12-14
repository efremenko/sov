-- СОВ — сохранённые задания на перемещение в зону возврата.
--
-- Документ заменил прежний реестр позиций на возврат поставщику. Шапка,
-- построчный снимок и готовый PDF сохраняются в PostgreSQL. Статус
-- «Уточнение стока» присваивается в той же транзакции, что и документ.

BEGIN;

CREATE SEQUENCE return_movement_number_seq;

CREATE TABLE return_movement (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number         text NOT NULL UNIQUE,
    facility_id    bigint NOT NULL REFERENCES facility (id) ON DELETE RESTRICT,
    employee_name  text,
    basis          text NOT NULL DEFAULT 'Возврат поставщику',
    target_zone    text NOT NULL DEFAULT 'БУФЕР-ВОЗВРАТ-01',
    created_at     timestamptz NOT NULL DEFAULT now(),
    total_sku      integer NOT NULL DEFAULT 0 CHECK (total_sku >= 0),
    total_qty      integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
    display_qty    integer NOT NULL DEFAULT 0 CHECK (display_qty >= 0),
    warnings       jsonb NOT NULL DEFAULT '[]'::jsonb,
    pdf            bytea,
    pdf_size       integer,
    pdf_created_at timestamptz
);

COMMENT ON TABLE return_movement IS
    'Задание на перемещение товара в зону возврата: шапка сохранённого документа.';
COMMENT ON COLUMN return_movement.warnings IS
    'Предупреждения на момент формирования: товары без ШК, отсутствие данных о размещении.';
COMMENT ON COLUMN return_movement.pdf IS
    'Готовый PDF документа. Позже можно заменить на storage_key внешнего хранилища.';

CREATE INDEX return_movement_facility_idx
    ON return_movement (facility_id, created_at DESC);

CREATE TABLE return_movement_item (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    movement_id    bigint NOT NULL REFERENCES return_movement (id) ON DELETE CASCADE,
    line_no        integer NOT NULL CHECK (line_no > 0),
    location_code  text NOT NULL,
    location_name  text NOT NULL,
    zone_type      text NOT NULL
                   CHECK (zone_type IN ('sales_floor', 'demo', 'warehouse', 'buffer')),
    sku            text NOT NULL,
    barcode        text,
    product_name   text NOT NULL,
    batch_ids      bigint[] NOT NULL DEFAULT '{}',
    batch_numbers  text,
    plan_qty       integer NOT NULL CHECK (plan_qty > 0),
    is_display     boolean NOT NULL DEFAULT false,
    note           text,
    UNIQUE (movement_id, line_no)
);

COMMENT ON TABLE return_movement_item IS
    'Построчный снимок задания: место хранения, товар, план к отбору и подсказка.';

CREATE INDEX return_movement_item_movement_idx
    ON return_movement_item (movement_id, line_no);

COMMIT;
