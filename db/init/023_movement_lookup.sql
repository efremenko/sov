-- СОВ — задание на перемещение в буферную зону: ускорение поиска.
--
-- В личном кабинете в списке «Позиции для возврата» появляется столбец
-- «Задание на перемещение»: для каждой партии нужно найти последнее созданное
-- задание. Поиск идёт по массиву `return_movement_item.batch_ids`, поэтому
-- нужен GIN-индекс. Дополнительно ускоряем выборку заданий магазина.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 022.

BEGIN;

CREATE INDEX return_movement_item_batch_ids_idx
    ON return_movement_item USING GIN (batch_ids);

CREATE INDEX return_movement_facility_created_idx
    ON return_movement (facility_id, created_at DESC);

COMMIT;
