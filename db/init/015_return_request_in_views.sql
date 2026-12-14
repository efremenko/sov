-- СОВ — заявка на возврат в представлениях остатков и статусы позиции
-- по решению поставщика.
--
-- 1. Позиция возврата получает два новых терминальных статуса:
--    supplier_approved — «Согласовано поставщиком»,
--    supplier_rejected — «Отклонено поставщиком».
--    Их ставит API портала поставщика при отправке решения по заявке.
--
-- 2. В представление остатков добавляем номер заявки на возврат, в рамках
--    которой рассматривается партия, чтобы в кабинете и на дашборде можно
--    было показать заявку и искать по её номеру. Колонки добавляются в конец,
--    чтобы существующие запросы и порядок колонок не изменились.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 013/014, когда таблицы заявок уже созданы.

BEGIN;

-- ---------------------------------------------------------------------------
-- Новые статусы позиции возврата
-- ---------------------------------------------------------------------------
ALTER TABLE batch_status
    DROP CONSTRAINT IF EXISTS batch_status_status_check;

ALTER TABLE batch_status
    ADD CONSTRAINT batch_status_status_check CHECK (status IN (
        'pending',
        'stock_check',
        'awaiting_confirmation',
        'awaiting_submission',
        'under_review',
        'supplier_approved',
        'supplier_rejected'
    ));

COMMENT ON COLUMN batch_status.status IS
    'pending — ожидает обработки; stock_check — уточнение стока; awaiting_confirmation — ожидает подтверждения; awaiting_submission — ожидает отправки на согласование поставщику; under_review — на согласовании; supplier_approved — согласовано поставщиком; supplier_rejected — отклонено поставщиком.';

-- ---------------------------------------------------------------------------
-- Заявка на возврат в представлении остатков
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_store_batch_stock AS
SELECT
    t.*,
    (t.qty_available > 0
        AND t.days_without_sale >= 30
        AND t.sku_stale_cost >= 50000) AS is_dead,
    CASE
        WHEN t.qty_available > 0
            AND t.days_without_sale >= 30
            AND t.sku_stale_cost >= 50000
        THEN t.available_cost
        ELSE 0
    END AS dead_cost,
    COALESCE(bs.status, 'pending') AS status,
    bs.updated_at AS status_updated_at,
    rr.number AS return_request_number,
    rr.status AS return_request_status,
    ri.decision AS return_request_decision
FROM (
    SELECT
        b.id              AS batch_id,
        s.id              AS supply_id,
        s.number          AS supply_number,
        s.received_at     AS supply_date,
        s.invoice_number,
        sup.id            AS supplier_id,
        sup.name          AS supplier_name,
        f.id              AS facility_id,
        f.code            AS facility_code,
        f.name            AS facility_name,
        f.address         AS facility_address,
        f.city,
        f.region,
        p.id              AS product_id,
        p.sku,
        p.name            AS product_name,
        c.id              AS category_id,
        c.name            AS category_name,
        b.qty_received,
        b.qty_sold,
        b.qty_reserved,
        b.qty_available,
        b.unit_cost,
        round(b.qty_available * b.unit_cost, 2) AS available_cost,
        sales.last_sale_at,
        calc.days_without_sale,
        (current_date - b.received_at::date) AS days_in_stock,
        -- Суммарная стоимость непродающихся остатков одного товара
        -- одного поставщика в магазине: учитываем все партии этого SKU,
        -- даже если товар пришёл несколькими поставками.
        coalesce(
            sum(
                CASE
                    WHEN b.qty_available > 0 AND calc.days_without_sale >= 30
                    THEN round(b.qty_available * b.unit_cost, 2)
                    ELSE 0
                END
            ) OVER (PARTITION BY b.facility_id, s.supplier_id, b.product_id),
            0
        ) AS sku_stale_cost,
        CASE
            WHEN b.qty_available = 0 THEN 'sold_out'
            WHEN calc.days_without_sale < 30 THEN 'active'
            WHEN calc.days_without_sale < 60 THEN '30-59'
            WHEN calc.days_without_sale < 90 THEN '60-89'
            ELSE '90+'
        END AS age_bucket
    FROM stock_batch b
    JOIN supply_item si ON si.id = b.supply_item_id
    JOIN supply s ON s.id = si.supply_id
    JOIN supplier sup ON sup.id = s.supplier_id
    JOIN facility f ON f.id = b.facility_id
    JOIN product p ON p.id = b.product_id
    JOIN product_category c ON c.id = p.category_id
    CROSS JOIN LATERAL (
        SELECT max(sa.sold_at) AS last_sale_at
        FROM sale_item sai
        JOIN sale sa ON sa.id = sai.sale_id
        WHERE sai.batch_id = b.id
    ) sales
    CROSS JOIN LATERAL (
        SELECT (current_date - coalesce(sales.last_sale_at::date, b.received_at::date))
            AS days_without_sale
    ) calc
    WHERE f.type_code = 'STORE'
) t
LEFT JOIN batch_status bs ON bs.batch_id = t.batch_id
-- Партия входит в одну заявку; при гипотетическом дубле берём последнюю.
LEFT JOIN LATERAL (
    SELECT sri.request_id, sri.decision
    FROM supplier_return_request_item sri
    WHERE sri.batch_id = t.batch_id
    ORDER BY sri.request_id DESC
    LIMIT 1
) ri ON true
LEFT JOIN supplier_return_request rr ON rr.id = ri.request_id;

COMMENT ON VIEW v_store_batch_stock IS
    'Остатки по партиям в магазинах: номер СФ/заказа, последняя продажа, мёртвый сток, статус возврата и заявка на возврат. Порог 50 000 ₽ проверяется по суммарной стоимости непродающихся остатков одного товара одного поставщика в магазине (все партии этого SKU).';

-- v_dead_stock определён через SELECT *, поэтому его состав колонок нужно
-- пересобрать после изменения v_store_batch_stock.
CREATE OR REPLACE VIEW v_dead_stock AS
SELECT *
FROM v_store_batch_stock
WHERE is_dead;

COMMENT ON VIEW v_dead_stock IS
    'Только позиции мёртвого стока: доступно больше нуля, нет продаж 30 дней и суммарная стоимость остатка товара одного поставщика в магазине от 50 000 ₽ (по всем его партиям).';

COMMIT;
