-- СОВ — приведение статусов позиций по уже сформированным соглашениям
-- к терминальному состоянию «Обработка завершена».
--
-- Соглашения, созданные до коммита dc80cfd (17.12), привязывали позиции
-- через agreement_id, но не переводили партию в processing_completed. В итоге
-- позиция одновременно входила в СОВ, а в кабинете отображалась как
-- «Согласовано поставщиком» (supplier_approved). Текущий agreement-runner
-- выполняет этот переход в completeBatches; миграция дозаполняет исторические
-- записи по тому же правилу: записывает переход в batch_status_history и
-- переводит партии в processing_completed, после чего пересчитывает статусы
-- заявок на возврат.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

-- 1. Партии, уже включённые в соглашение, но оставшиеся в статусе ожидания СОВ.
WITH outdated AS (
    SELECT DISTINCT
        bs.batch_id,
        bs.facility_id,
        bs.status AS from_status
    FROM batch_status bs
    JOIN supplier_return_request_item i ON i.batch_id = bs.batch_id
    WHERE i.agreement_id IS NOT NULL
      AND bs.status IN ('supplier_approved', 'agreed_in_sov')
)

-- 2. История перехода — как в completeBatches (agreement-runner.js).
INSERT INTO batch_status_history
    (batch_id, facility_id, from_status, to_status, reason, changed_by)
SELECT batch_id,
       facility_id,
       from_status,
       'processing_completed',
       'agreement',
       'СОВ'
FROM outdated;

-- 3. Терминальный статус для этих партий.
UPDATE batch_status bs
SET status = 'processing_completed',
    updated_by = 'СОВ',
    updated_at = now()
WHERE bs.status IN ('supplier_approved', 'agreed_in_sov')
  AND EXISTS (
      SELECT 1
      FROM supplier_return_request_item i
      WHERE i.batch_id = bs.batch_id
        AND i.agreement_id IS NOT NULL
  );

-- 4. Пересчёт статусов всех заявок по актуальным статусам партий и решениям
--    поставщика (та же модель, что в миграции 038 и return-request-status.js).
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

COMMIT;
