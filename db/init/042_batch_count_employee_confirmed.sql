-- СОВ — признак того, что количество к возврату по партии подтвердил
-- сотрудник магазина, а не автоматический расчёт (ИИ-контролёр/логист).
--
-- После подтверждения спорной партии статус становится awaiting_submission,
-- но строки с расхождениями остаются не «По плану». Карточке задания нужно
-- отличать такую партию от партии, которую awaiting_submission получила
-- автоматически и ещё ждёт решения сотрудника, иначе блок подтверждения
-- показывается повторно.
--
-- Скрипт идемпотентен: уже выставленный признак не сбрасывается, повторный
-- запуск безопасен.

BEGIN;

ALTER TABLE batch_count
    ADD COLUMN IF NOT EXISTS employee_confirmed boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN batch_count.employee_confirmed IS
    'true — количество к возврату подтвердил сотрудник магазина в кабинете; false — автоматический расчёт.';

-- Исторические подтверждения сотрудника: старые версии не заполняли признак,
-- но сохраняли ФИО сотрудника в counted_by / batch_status.updated_by.
UPDATE batch_count bc
SET employee_confirmed = true
WHERE bc.employee_confirmed = false
  AND (
      bc.counted_by = 'Иванов И.И.'
      OR EXISTS (
          SELECT 1
          FROM batch_status bs
          WHERE bs.batch_id = bc.batch_id
            AND bs.updated_by = 'Иванов И.И.'
      )
  );

COMMIT;
