-- СОВ — закрепление задания на перемещение за сотрудником магазина (magic link)
-- и признак ручного завершения подсчёта без проверки ИИ-контролёром.

BEGIN;

ALTER TABLE return_movement
    ADD COLUMN IF NOT EXISTS assigned_staff_id  bigint REFERENCES staff (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS assigned_at        timestamptz,
    ADD COLUMN IF NOT EXISTS completed_manually boolean NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN return_movement.assigned_staff_id IS
    'Сотрудник магазина, взявший задание по magic link в работу. NULL — не назначен.';
COMMENT ON COLUMN return_movement.assigned_at IS
    'Когда сотрудник взял задание в работу по magic link.';
COMMENT ON COLUMN return_movement.completed_manually IS
    'TRUE — подсчёт завершён вручную из кабинета, проверка ИИ-контролёром не запускалась.';

-- Тип bigint, а не integer: staff.id — bigint, FK integer → bigint в PostgreSQL
-- создать нельзя.
CREATE INDEX IF NOT EXISTS return_movement_assigned_staff_idx
    ON return_movement (assigned_staff_id);

COMMIT;
