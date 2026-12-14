-- СОВ — фактический остаток, пересчитанный сотрудником магазина.
-- Сотрудник актуализирует остаток по партии после пересчёта на складе.
-- Пока остаток не подтверждён по всем выбранным позициям, отправить
-- возврат на согласование поставщику нельзя.

BEGIN;

CREATE TABLE batch_count (
    batch_id    bigint PRIMARY KEY REFERENCES stock_batch (id) ON DELETE CASCADE,
    facility_id bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    qty_counted integer NOT NULL CHECK (qty_counted >= 0),
    counted_by  text,
    counted_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE batch_count IS
    'Фактический остаток партии, введённый сотрудником магазина после пересчёта.';
COMMENT ON COLUMN batch_count.qty_counted IS
    'Пересчитанный остаток, шт. Может отличаться от учётного qty_available.';

CREATE INDEX batch_count_facility_idx ON batch_count (facility_id);

COMMIT;
