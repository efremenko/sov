-- СОВ — новая модель статуса заявки на возврат (5 значений).
--
-- Статус заявки вычисляется по статусам её позиций (batch_status) и решениям
-- поставщика, с приоритетом:
--   1. ни одна позиция ещё не обработана поставщиком  -> pending;
--   2. есть позиция, требующая решения сотрудника
--      (awaiting_confirmation)                        -> in_work_retailer;
--   3. есть согласованная позиция, ожидающая СОВ
--      (supplier_approved / agreed_in_sov)            -> awaiting_sov;
--   4. есть позиция в СОВ (processing_completed),
--      согласованных вне СОВ нет                      -> completed;
--   5. согласованных нет (все отклонены/возвращены
--      в продажу или смесь)                           -> cancelled.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

ALTER TABLE supplier_return_request
    DROP CONSTRAINT IF EXISTS supplier_return_request_status_check;

UPDATE supplier_return_request r
SET status = CASE
    WHEN NOT EXISTS (
        SELECT 1
        FROM supplier_return_request_item i
        WHERE i.request_id = r.id
          AND i.decision IS NOT NULL
    ) THEN 'pending'
    WHEN EXISTS (
        SELECT 1
        FROM supplier_return_request_item i
        LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
        WHERE i.request_id = r.id
          AND bs.status = 'awaiting_confirmation'
    ) THEN 'in_work_retailer'
    WHEN EXISTS (
        SELECT 1
        FROM supplier_return_request_item i
        LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
        WHERE i.request_id = r.id
          AND bs.status IN ('supplier_approved', 'agreed_in_sov')
    ) THEN 'awaiting_sov'
    WHEN EXISTS (
        SELECT 1
        FROM supplier_return_request_item i
        LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
        WHERE i.request_id = r.id
          AND bs.status = 'processing_completed'
    ) THEN 'completed'
    ELSE 'cancelled'
END;

ALTER TABLE supplier_return_request
    ADD CONSTRAINT supplier_return_request_status_check CHECK (status IN (
        'pending',
        'in_work_retailer',
        'awaiting_sov',
        'completed',
        'cancelled'
    ));

COMMENT ON COLUMN supplier_return_request.status IS
    'Статус заявки: pending — ожидает решения поставщика; in_work_retailer — в работе у ритейлера; awaiting_sov — ожидает СОВ; completed — завершена; cancelled — отменена.';

COMMIT;
