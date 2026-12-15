-- Строка поставщика внутри задания относится к конкретной партии (batch_id).
-- Если у одного поставщика в одной локации есть несколько партий одного SKU,
-- факт по ним вводится отдельными строками, поэтому уникальность по паре
-- (item_id, supplier_id) больше не требуется.
ALTER TABLE return_movement_item_supplier
  DROP CONSTRAINT IF EXISTS return_movement_item_supplier_item_id_supplier_id_key;

CREATE INDEX IF NOT EXISTS return_movement_item_supplier_item_supplier_idx
  ON return_movement_item_supplier (item_id, supplier_id);
