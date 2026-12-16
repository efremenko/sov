-- СОВ — расширение статусной модели позиции возврата и история переходов.
--
-- Добавляем статусы:
--   agreed_in_sov         — согласовано в СОВ (после подтверждения сотрудником);
--   returned_to_sale      — возвращена в продажу;
--   processing_completed  — обработка завершена (позиция включена в СОВ).
--
-- Для статуса «Ожидает подтверждения» храним причину (reason):
--   count_excess     — излишек при подсчёте;
--   count_zero       — нулевой остаток;
--   ai_doubt         — сомнение ИИ-контролёра;
--   supplier_partial — поставщик согласовал меньше 70% плана.
--
-- История переходов нужна для статистики «сразу в СОВ / через подтверждение»
-- и для определения даты присвоения статуса.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

-- ---------------------------------------------------------------------------
-- Новые статусы
-- ---------------------------------------------------------------------------
ALTER TABLE batch_status
    DROP CONSTRAINT IF EXISTS batch_status_status_check;

ALTER TABLE batch_status
    ADD CONSTRAINT batch_status_status_check CHECK (status IN (
        'pending',
        'stock_check',
        'awaiting_confirmation',
        'awaiting_submission',
        'under_review',
        'supplier_approved',
        'supplier_rejected',
        'agreed_in_sov',
        'returned_to_sale',
        'processing_completed'
    ));

ALTER TABLE batch_status
    ADD COLUMN IF NOT EXISTS reason text;

COMMENT ON COLUMN batch_status.status IS
    'pending — ожидает обработки; stock_check — уточнение стока; awaiting_confirmation — ожидает подтверждения; awaiting_submission — ожидает отправки на согласование поставщику; under_review — на согласовании; supplier_approved — согласовано поставщиком (идёт в СОВ); supplier_rejected — отклонено поставщиком; agreed_in_sov — согласовано в СОВ после подтверждения сотрудником; returned_to_sale — возвращена в продажу; processing_completed — обработка завершена (включена в СОВ).';
COMMENT ON COLUMN batch_status.reason IS
    'Причина статуса awaiting_confirmation: count_excess, count_zero, ai_doubt, supplier_partial. Для остальных статусов NULL.';

-- ---------------------------------------------------------------------------
-- История переходов статуса
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS batch_status_history (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id    bigint NOT NULL REFERENCES stock_batch (id) ON DELETE CASCADE,
    facility_id bigint REFERENCES facility (id) ON DELETE SET NULL,
    from_status text,
    to_status   text NOT NULL,
    reason      text,
    changed_by  text,
    changed_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE batch_status_history IS
    'История переходов статуса позиции возврата. Нужна для статистики и аудита.';

CREATE INDEX IF NOT EXISTS batch_status_history_batch_idx
    ON batch_status_history (batch_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS batch_status_history_target_idx
    ON batch_status_history (to_status, changed_at DESC);

COMMIT;
