-- Расшифрованный ИИ-контролёром комментарий склада (например, когда текст
-- набран в неверной раскладке клавиатуры). Исходный комментарий остаётся
-- в warehouse_comment, расшифровка хранится отдельно и показывается в
-- карточке задания на перемещение.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

ALTER TABLE return_movement_item
  ADD COLUMN IF NOT EXISTS decoded_comment text;

COMMENT ON COLUMN return_movement_item.decoded_comment IS
  'Расшифровка комментария склада от ИИ-контролёра (исходный текст — в warehouse_comment).';

COMMIT;
