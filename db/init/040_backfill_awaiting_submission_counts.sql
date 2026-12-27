-- СОВ — восстановление подтверждённого остатка для позиций, ожидающих
-- отправки на согласование поставщику.
--
-- Позиция может получить статус awaiting_submission при завершении задания
-- на перемещение, но без строки в batch_count — например, если задание было
-- завершено до того, как сохранение остатка стало выполняться в одной
-- транзакции со сменой статуса. В кабинете такая позиция выбирается, но
-- кнопка «Отправить на согласование поставщику» остаётся недоступной.
--
-- Скрипт восстанавливает batch_count из последнего завершённого задания,
-- содержащего партию, по тем же правилам, что и syncMovementBatchCounts:
-- qty_counted = подтверждённое ИИ количество (или факт Б-02), не больше
-- полученного количества партии; уценка У-01 хранится отдельно.
--
-- Скрипт идемпотентен: уже заполненные batch_count не изменяются.

BEGIN;

WITH targets AS (
    SELECT b.id AS batch_id,
           b.facility_id,
           b.qty_received
    FROM stock_batch b
    JOIN batch_status bs ON bs.batch_id = b.id
    LEFT JOIN batch_count bc ON bc.batch_id = b.id
    WHERE bs.status = 'awaiting_submission'
      AND bc.batch_id IS NULL
),
latest AS (
    SELECT t.batch_id,
           t.facility_id,
           t.qty_received,
           rm.id AS movement_id,
           rm.number AS movement_number,
           ROW_NUMBER() OVER (
               PARTITION BY t.batch_id
               ORDER BY rm.completed_at DESC NULLS LAST, rm.id DESC
           ) AS rn
    FROM targets t
    JOIN return_movement rm
      ON rm.facility_id = t.facility_id
     AND rm.task_status = 'completed'
    WHERE EXISTS (
        SELECT 1
        FROM return_movement_item rmi
        WHERE rmi.movement_id = rm.id
          AND t.batch_id = ANY (rmi.batch_ids)
    )
),
lines AS (
    -- Задания с разбивкой по поставщикам: количество берём из строк
    -- поставщиков, относящихся к этой партии (как в aggregateMovementBatchStats).
    SELECT lm.batch_id,
           lm.facility_id,
           lm.qty_received,
           lm.movement_number,
           s.plan_qty,
           COALESCE(s.fact_buffer_qty, s.actual_qty, 0) AS buffer_qty,
           COALESCE(
               s.verified_qty,
               COALESCE(s.fact_buffer_qty, s.actual_qty, 0)
           ) AS verified_qty,
           COALESCE(s.fact_markdown_qty, 0) AS markdown_qty
    FROM latest lm
    JOIN return_movement_item_supplier s
      ON s.movement_id = lm.movement_id
     AND lm.batch_id = ANY (s.batch_ids)
    WHERE lm.rn = 1
    UNION ALL
    -- Устаревшие задания без разбивки по поставщикам: считаем по строке задания.
    SELECT lm.batch_id,
           lm.facility_id,
           lm.qty_received,
           lm.movement_number,
           rmi.plan_qty,
           COALESCE(rmi.fact_buffer_qty, rmi.warehouse_actual_qty, 0) AS buffer_qty,
           COALESCE(
               rmi.verified_qty,
               COALESCE(rmi.fact_buffer_qty, rmi.warehouse_actual_qty, 0)
           ) AS verified_qty,
           COALESCE(rmi.fact_markdown_qty, 0) AS markdown_qty
    FROM latest lm
    JOIN return_movement_item rmi
      ON rmi.movement_id = lm.movement_id
     AND lm.batch_id = ANY (rmi.batch_ids)
    WHERE lm.rn = 1
      AND NOT EXISTS (
          SELECT 1
          FROM return_movement_item_supplier s
          WHERE s.item_id = rmi.id
      )
),
totals AS (
    SELECT batch_id,
           facility_id,
           qty_received,
           movement_number,
           SUM(plan_qty) AS plan_qty,
           SUM(buffer_qty) AS buffer_qty,
           SUM(verified_qty) AS verified_qty,
           SUM(markdown_qty) AS markdown_qty
    FROM lines
    GROUP BY batch_id, facility_id, qty_received, movement_number
)
INSERT INTO batch_count
    (batch_id, facility_id, qty_counted, qty_buffer, qty_markdown,
     markdown_reason, counted_by, comment, counted_at)
SELECT batch_id,
       facility_id,
       LEAST(GREATEST(verified_qty, 0), qty_received)::int AS qty_counted,
       LEAST(GREATEST(buffer_qty, 0), qty_received)::int AS qty_buffer,
       GREATEST(markdown_qty, 0)::int AS qty_markdown,
       NULL,
       'Восстановлено по заданию ' || movement_number,
       'Количество восстановлено миграцией 040 из завершённого задания',
       now()
FROM totals
ON CONFLICT (batch_id) DO NOTHING;

COMMIT;
