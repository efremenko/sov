-- СОВ — задание в буферную зону: Magic Link и проверка ИИ-агентом.
--
-- Задача в буфер — это существующее «задание на перемещение» (return_movement).
-- Отдельную сущность не заводим: к заданию добавляем одноразовую ссылку
-- (token) и жизненный цикл проверки, а к позициям — фактические данные,
-- введённые логистом, и результат проверки внешним ИИ-агентом (n8n).
--
-- Дополнительно появляется лёгкий справочник сотрудников (staff), чтобы
-- фиксировать автора задания и его email для контракта с агентом.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 021.

BEGIN;

-- ---------------------------------------------------------------------------
-- Сотрудники магазина (автор задания, контакт для агента)
-- ---------------------------------------------------------------------------
CREATE TABLE staff (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    facility_id bigint NOT NULL REFERENCES facility (id) ON DELETE CASCADE,
    full_name   text NOT NULL,
    email       text NOT NULL,
    role        text NOT NULL DEFAULT 'mtz'
                CHECK (role IN ('mtz', 'logist')),
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE staff IS
    'Сотрудники магазина: автор задания (МТЗ) и логист. Источник email для magic link и контракта с агентом.';

CREATE INDEX staff_facility_idx ON staff (facility_id);
CREATE UNIQUE INDEX staff_facility_email_key ON staff (facility_id, lower(email));

-- Демонстрационный штат: по одному сотруднику МТЗ на каждый магазин.
INSERT INTO staff (facility_id, full_name, email, role)
SELECT f.id,
       'Сотрудник МТЗ ' || f.code,
       'mtz+' || lower(f.code) || '@local.test',
       'mtz'
FROM facility f
WHERE f.type_code = 'STORE';

-- ---------------------------------------------------------------------------
-- Задание на перемещение: magic link и результат проверки агентом
-- ---------------------------------------------------------------------------
ALTER TABLE return_movement
    ADD COLUMN token                 text UNIQUE,
    ADD COLUMN task_status           text NOT NULL DEFAULT 'pending'
        CHECK (task_status IN ('pending', 'completed', 'expired')),
    ADD COLUMN expires_at            timestamptz,
    ADD COLUMN completed_at          timestamptz,
    ADD COLUMN audit_at              timestamptz,
    ADD COLUMN created_by_staff_id   bigint REFERENCES staff (id) ON DELETE SET NULL,
    ADD COLUMN ai_summary            text,
    ADD COLUMN has_discrepancies     boolean NOT NULL DEFAULT false,
    ADD COLUMN requires_manual_check boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN return_movement.token IS
    'Одноразовый криптостойкий токен ссылки. NULL — задание без magic link.';
COMMENT ON COLUMN return_movement.task_status IS
    'Жизненный цикл ссылки: pending — ожидает логиста, completed — данные внесены, expired — срок истёк.';
COMMENT ON COLUMN return_movement.expires_at IS
    'Срок действия ссылки (72 часа с момента создания).';
COMMENT ON COLUMN return_movement.completed_at IS
    'Когда логист внёс фактические данные.';
COMMENT ON COLUMN return_movement.audit_at IS
    'Когда применён callback внешнего агента (маркер идемпотентности).';
COMMENT ON COLUMN return_movement.created_by_staff_id IS
    'Сотрудник МТЗ, создавший задание.';
COMMENT ON COLUMN return_movement.ai_summary IS
    'Текстовое резюме проверки от ИИ-агента.';
COMMENT ON COLUMN return_movement.has_discrepancies IS
    'Агент обнаружил расхождения.';
COMMENT ON COLUMN return_movement.requires_manual_check IS
    'Агент считает, что нужна ручная проверка сотрудника.';

CREATE INDEX return_movement_task_status_idx
    ON return_movement (facility_id, task_status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Позиции задания: факт от логиста и вердикт агента
-- ---------------------------------------------------------------------------
ALTER TABLE return_movement_item
    ADD COLUMN warehouse_actual_qty integer
        CHECK (warehouse_actual_qty IS NULL OR warehouse_actual_qty >= 0),
    ADD COLUMN warehouse_comment    text,
    ADD COLUMN verified_qty         integer
        CHECK (verified_qty IS NULL OR verified_qty >= 0),
    ADD COLUMN discrepancy_reason   varchar(32)
        CHECK (discrepancy_reason IS NULL OR discrepancy_reason IN
               ('none', 'shortage', 'damaged_packaging', 'defect',
                'typo_suspected', 'other')),
    ADD COLUMN ai_note              text;

COMMENT ON COLUMN return_movement_item.warehouse_actual_qty IS
    'Фактическое количество в буфере, введённое логистом.';
COMMENT ON COLUMN return_movement_item.warehouse_comment IS
    'Комментарий логиста по позиции.';
COMMENT ON COLUMN return_movement_item.verified_qty IS
    'Итоговое кондиционное количество после проверки агентом. По умолчанию равно факту логиста.';
COMMENT ON COLUMN return_movement_item.discrepancy_reason IS
    'Код расхождения от агента: none, shortage, damaged_packaging, defect, typo_suspected, other.';
COMMENT ON COLUMN return_movement_item.ai_note IS
    'Пояснение агента по позиции.';

COMMIT;
