-- СОВ — задание на перемещение: разбивка позиции по поставщикам.
--
-- Позиция задания описывает «товар + место хранения». Внутри одного такого
-- места товар может лежать партиями разных поставщиков, и логисту нужно
-- считать каждую партию отдельно: иначе невозможно понять, по какому
-- поставщику недостача и кому можно оформлять СОВ, а кому — нет.
--
-- Поэтому строка задания остаётся прежней (для magic link, статусов и
-- контракта с ИИ-агентом), а поставщики выносятся в дочернюю таблицу.
-- Сумма plan_qty по поставщикам равна plan_qty строки задания.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 024.

BEGIN;

CREATE TABLE return_movement_item_supplier (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    item_id        bigint NOT NULL
                   REFERENCES return_movement_item (id) ON DELETE CASCADE,
    movement_id    bigint NOT NULL
                   REFERENCES return_movement (id) ON DELETE CASCADE,
    supplier_id    bigint NOT NULL REFERENCES supplier (id) ON DELETE RESTRICT,
    supplier_name  text NOT NULL,
    supply_numbers text,
    batch_ids      bigint[] NOT NULL DEFAULT '{}',
    plan_qty       integer NOT NULL CHECK (plan_qty > 0),
    actual_qty     integer
                   CHECK (actual_qty IS NULL OR actual_qty >= 0),
    comment        text,
    verified_qty   integer
                   CHECK (verified_qty IS NULL OR verified_qty >= 0),
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (item_id, supplier_id)
);

COMMENT ON TABLE return_movement_item_supplier IS
    'Разбивка позиции задания по поставщикам: что и сколько искать в конкретном месте хранения.';
COMMENT ON COLUMN return_movement_item_supplier.supplier_name IS
    'Снимок наименования поставщика на момент создания задания.';
COMMENT ON COLUMN return_movement_item_supplier.supply_numbers IS
    'Номера поставок через запятую — подсказка логисту при отборе партий.';
COMMENT ON COLUMN return_movement_item_supplier.batch_ids IS
    'Партии, из которых сложилось количество по этому поставщику в этом месте.';
COMMENT ON COLUMN return_movement_item_supplier.actual_qty IS
    'Фактическое количество в буфере по этому поставщику, введённое логистом.';
COMMENT ON COLUMN return_movement_item_supplier.verified_qty IS
    'Итоговое кондиционное количество по поставщику после проверки агентом.';

CREATE INDEX return_movement_item_supplier_movement_idx
    ON return_movement_item_supplier (movement_id, item_id);

CREATE INDEX return_movement_item_supplier_supplier_idx
    ON return_movement_item_supplier (supplier_id);

-- Восстанавливаем разбивку для уже созданных заданий: количество берём из
-- остатков по тому месту хранения, которое записано в строке задания.
INSERT INTO return_movement_item_supplier
    (item_id, movement_id, supplier_id, supplier_name, supply_numbers,
     batch_ids, plan_qty)
SELECT
    rmi.id,
    rmi.movement_id,
    s.supplier_id,
    sup.name,
    string_agg(DISTINCT s.number, ', ' ORDER BY s.number),
    array_agg(DISTINCT slb.batch_id),
    sum(slb.qty)::int
FROM return_movement_item rmi
JOIN stock_location_balance slb ON slb.batch_id = ANY (rmi.batch_ids)
JOIN storage_location sl
  ON sl.id = slb.location_id
 AND sl.code = rmi.location_code
JOIN stock_batch b ON b.id = slb.batch_id
JOIN supply_item si ON si.id = b.supply_item_id
JOIN supply s ON s.id = si.supply_id
JOIN supplier sup ON sup.id = s.supplier_id
GROUP BY rmi.id, rmi.movement_id, s.supplier_id, sup.name
HAVING sum(slb.qty) > 0;

COMMIT;
