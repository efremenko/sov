-- СОВ — статусы позиций возврата.
-- Позиция (партия) проходит путь:
--   Ожидает обработки -> Уточнение стока -> Ожидает подтверждения ->
--   Ожидает отправки на согласование поставщику -> На согласовании.
--
-- Статус хранится отдельно от фактического остатка: подтверждение остатков
-- и изменение статуса выполняются одной транзакцией в API кабинета.

BEGIN;

CREATE TABLE IF NOT EXISTS batch_status (
    batch_id    bigint PRIMARY KEY REFERENCES stock_batch (id) ON DELETE CASCADE,
    facility_id bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    status      text NOT NULL DEFAULT 'pending'
                CHECK (status IN (
                    'pending',
                    'stock_check',
                    'awaiting_confirmation',
                    'awaiting_submission',
                    'under_review'
                )),
    updated_by  text,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE batch_status IS
    'Статус позиции возврата. Отсутствие строки означает статус «Ожидает обработки».';
COMMENT ON COLUMN batch_status.status IS
    'pending — ожидает обработки; stock_check — уточнение стока; awaiting_confirmation — ожидает подтверждения; awaiting_submission — ожидает отправки на согласование поставщику; under_review — на согласовании.';

CREATE INDEX IF NOT EXISTS batch_status_facility_idx
    ON batch_status (facility_id);
CREATE INDEX IF NOT EXISTS batch_status_status_idx
    ON batch_status (status);

COMMIT;
