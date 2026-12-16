-- СОВ — разделение фактического количества на буфер возврата (Б-02)
-- и зону уценки (У-01).
--
-- При подсчёте задания сотрудник указывает два количества:
--   * факт в буфер возврата (Б-02) — участвует в возврате поставщику;
--   * факт в зону уценки (У-01) — не участвует в возврате, уходит в уценку.
-- Для строки с уценкой храним причину (свободный текст, разбирает ИИ-агент).
--
-- Поля добавляем как в учёт подсчёта (batch_count), так и в снимки строк
-- задания на перемещение (return_movement_item,
-- return_movement_item_supplier), чтобы UI и PDF работали без сложных join.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

-- ---------------------------------------------------------------------------
-- Фактические количества по партии
-- ---------------------------------------------------------------------------
ALTER TABLE batch_count
    ADD COLUMN IF NOT EXISTS qty_buffer integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS qty_markdown integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS markdown_reason text;

-- Для уже сохранённых подсчётов считаем, что всё фактическое количество —
-- это буфер возврата, уценки не было.
UPDATE batch_count
SET qty_buffer = qty_counted
WHERE qty_buffer = 0
  AND qty_counted > 0;

COMMENT ON COLUMN batch_count.qty_buffer IS
    'Фактическое количество в буфере возврата (Б-02). Участвует в возврате поставщику.';
COMMENT ON COLUMN batch_count.qty_markdown IS
    'Фактическое количество в зоне уценки (У-01). Не участвует в возврате поставщику.';
COMMENT ON COLUMN batch_count.markdown_reason IS
    'Причина отправки в уценку (свободный текст). Заполняется, если qty_markdown > 0.';

-- ---------------------------------------------------------------------------
-- Снимок по строке задания на перемещение
-- ---------------------------------------------------------------------------
ALTER TABLE return_movement_item
    ADD COLUMN IF NOT EXISTS fact_buffer_qty integer,
    ADD COLUMN IF NOT EXISTS fact_markdown_qty integer,
    ADD COLUMN IF NOT EXISTS markdown_reason text;

UPDATE return_movement_item
SET fact_buffer_qty = COALESCE(fact_buffer_qty, verified_qty, warehouse_actual_qty, 0),
    fact_markdown_qty = COALESCE(fact_markdown_qty, 0)
WHERE fact_buffer_qty IS NULL
   OR fact_markdown_qty IS NULL;

COMMENT ON COLUMN return_movement_item.fact_buffer_qty IS
    'Факт по строке задания: буфер возврата (Б-02).';
COMMENT ON COLUMN return_movement_item.fact_markdown_qty IS
    'Факт по строке задания: зона уценки (У-01).';
COMMENT ON COLUMN return_movement_item.markdown_reason IS
    'Причина отправки в уценку по строке задания.';

-- ---------------------------------------------------------------------------
-- Снимок по строке задания в разрезе поставщика
-- ---------------------------------------------------------------------------
ALTER TABLE return_movement_item_supplier
    ADD COLUMN IF NOT EXISTS fact_buffer_qty integer,
    ADD COLUMN IF NOT EXISTS fact_markdown_qty integer,
    ADD COLUMN IF NOT EXISTS markdown_reason text;

UPDATE return_movement_item_supplier
SET fact_buffer_qty = COALESCE(fact_buffer_qty, verified_qty, actual_qty, 0),
    fact_markdown_qty = COALESCE(fact_markdown_qty, 0)
WHERE fact_buffer_qty IS NULL
   OR fact_markdown_qty IS NULL;

COMMENT ON COLUMN return_movement_item_supplier.fact_buffer_qty IS
    'Факт по поставщику в строке задания: буфер возврата (Б-02).';
COMMENT ON COLUMN return_movement_item_supplier.fact_markdown_qty IS
    'Факт по поставщику в строке задания: зона уценки (У-01).';
COMMENT ON COLUMN return_movement_item_supplier.markdown_reason IS
    'Причина отправки в уценку по поставщику в строке задания.';

COMMIT;
