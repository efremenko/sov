-- СОВ — отказ от справочника сотрудников и выбор фиксированных ФИО.
--
-- Выбор сотрудника из справочника `staff` убран: в кабинете магазина работает
-- Иванов И.И., задание в буферной зоне выполняет Сидоров С.С. (исполнитель),
-- решения по заявкам в портале поставщика принимает Петров П.П.
--
-- Исполнитель задания теперь хранится текстом в
-- return_movement.assigned_staff_name, а связки на таблицу `staff`
-- (created_by_staff_id, assigned_staff_id) удаляются вместе с самой таблицей.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

-- ---------------------------------------------------------------------------
-- Имя исполнителя задания текстом
-- ---------------------------------------------------------------------------
ALTER TABLE return_movement
    ADD COLUMN IF NOT EXISTS assigned_staff_name text;

DO $$
BEGIN
    -- Переносим прежнего исполнителя из справочника, затем убираем FK-колонки.
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'return_movement'
          AND column_name = 'assigned_staff_id'
    ) THEN
        EXECUTE $sql$
            UPDATE return_movement
            SET assigned_staff_name = 'Сидоров С.С.'
            WHERE assigned_staff_id IS NOT NULL
              AND assigned_staff_name IS NULL
        $sql$;
        EXECUTE 'ALTER TABLE return_movement DROP COLUMN assigned_staff_id';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'return_movement'
          AND column_name = 'created_by_staff_id'
    ) THEN
        EXECUTE 'ALTER TABLE return_movement DROP COLUMN created_by_staff_id';
    END IF;
END $$;

DROP TABLE IF EXISTS staff;

COMMENT ON COLUMN return_movement.assigned_staff_name IS
    'ФИО исполнителя задания на перемещение. Фиксировано: Сидоров С.С.';

-- Автор задания в кабинете — фиксированное ФИО.
UPDATE return_movement
SET employee_name = 'Иванов И.И.'
WHERE employee_name IS DISTINCT FROM 'Иванов И.И.';

COMMENT ON COLUMN return_movement.employee_name IS
    'ФИО автора задания из кабинета. Фиксировано: Иванов И.И.';

COMMIT;
