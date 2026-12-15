-- СОВ — уточнения по возврату: комментарий сотрудника к количеству к возврату,
-- момент подтверждения результатов подсчёта и данные сотрудника поставщика,
-- обработавшего заявку.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 028. Все инструкции идемпотентны, чтобы миграцию можно
-- было безопасно накатить и на уже развёрнутую базу.

BEGIN;

-- 1. Комментарий сотрудника магазина к количеству к возврату по партии.
--    Заполняется при ручном вводе результатов и при быстром подтверждении
--    расхождения в карточке задания на перемещение.
ALTER TABLE batch_count
    ADD COLUMN IF NOT EXISTS comment text;

COMMENT ON COLUMN batch_count.comment IS
    'Комментарий сотрудника к уточнённому количеству к возврату по партии.';

-- 2. Момент подтверждения результатов подсчёта, если партия требовала ручного
--    подтверждения (излишек, нулевой остаток, сомнение ИИ).
ALTER TABLE return_movement
    ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;

COMMENT ON COLUMN return_movement.confirmed_at IS
    'Когда сотрудник подтвердил расхождения по партиям задания. NULL — подтверждение не требовалось.';

-- 3. Сотрудник поставщика, обработавший заявку на возврат.
ALTER TABLE supplier_return_request
    ADD COLUMN IF NOT EXISTS decided_by_name text,
    ADD COLUMN IF NOT EXISTS decided_by_contact text;

COMMENT ON COLUMN supplier_return_request.decided_by_name IS
    'ФИО сотрудника поставщика, принявшего решение по заявке.';
COMMENT ON COLUMN supplier_return_request.decided_by_contact IS
    'Контактные данные сотрудника поставщика (телефон / e-mail).';

COMMIT;
