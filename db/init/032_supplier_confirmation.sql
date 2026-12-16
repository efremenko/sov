-- СОВ — подтверждение включения в СОВ сотрудником и срок автосогласования.
--
-- Если поставщик согласовал меньше 70% плана по строке заявки, позиция
-- переходит в статус «Ожидает подтверждения» (batch_status.reason =
-- 'supplier_partial'). Сотрудник принимает одно из решений:
--   confirm_sov    — подтвердить включение в СОВ (статус agreed_in_sov);
--   return_to_sale — вернуть в продажу (статус returned_to_sale).
--
-- Для поставщика храним срок автосогласования: создание заявки + 3
-- календарных дня. «Крайний срок ответа» = автосогласование − 1 день.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

-- ---------------------------------------------------------------------------
-- Решение сотрудника по строке заявки
-- ---------------------------------------------------------------------------
ALTER TABLE supplier_return_request_item
    ADD COLUMN IF NOT EXISTS employee_decision text,
    ADD COLUMN IF NOT EXISTS employee_decided_at timestamptz,
    ADD COLUMN IF NOT EXISTS employee_comment text;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'supplier_return_item_employee_decision_check'
    ) THEN
        ALTER TABLE supplier_return_request_item
            ADD CONSTRAINT supplier_return_item_employee_decision_check
            CHECK (employee_decision IS NULL OR employee_decision IN (
                'confirm_sov',
                'return_to_sale'
            ));
    END IF;
END $$;

COMMENT ON COLUMN supplier_return_request_item.employee_decision IS
    'Решение сотрудника по позиции после согласования поставщиком: confirm_sov — подтвердить включение в СОВ, return_to_sale — вернуть в продажу.';
COMMENT ON COLUMN supplier_return_request_item.employee_decided_at IS
    'Когда сотрудник принял решение по позиции после согласования поставщиком.';
COMMENT ON COLUMN supplier_return_request_item.employee_comment IS
    'Комментарий сотрудника к решению по позиции.';

-- ---------------------------------------------------------------------------
-- Срок автосогласования заявки
-- ---------------------------------------------------------------------------
ALTER TABLE supplier_return_request
    ADD COLUMN IF NOT EXISTS auto_approve_at timestamptz;

UPDATE supplier_return_request
SET auto_approve_at = created_at + interval '3 days'
WHERE auto_approve_at IS NULL;

COMMENT ON COLUMN supplier_return_request.auto_approve_at IS
    'Момент автосогласования заявки: created_at + 3 календарных дня. «Крайний срок ответа» — минус один день.';

COMMIT;
