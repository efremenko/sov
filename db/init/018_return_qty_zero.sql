-- СОВ — нулевое количество к возврату означает отказ в согласовании.
--
-- Поставщик может уменьшить количество до 0. Такая позиция не считается
-- согласованной: при отправке решения API переводит её в отказ, а причина
-- изменения количества становится комментарием к отказу.
--
-- Ограничение не даёт записать согласованную позицию с qty_approved = 0
-- в обход API. Промежуточное состояние «ожидает решения» с нулём допустимо:
-- поставщик сохраняет количество до отправки решения.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 017.

BEGIN;

ALTER TABLE supplier_return_request_item
    ADD CONSTRAINT supplier_return_item_qty_zero_not_approved CHECK (
        decision IS DISTINCT FROM 'approved'
        OR qty_approved IS DISTINCT FROM 0
    );

COMMENT ON CONSTRAINT supplier_return_item_qty_zero_not_approved
    ON supplier_return_request_item IS
    'Согласованная позиция не может иметь количество 0: 0 означает отказ в согласовании.';

COMMIT;
