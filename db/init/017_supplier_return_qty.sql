-- СОВ — количество, согласованное поставщиком, и данные для карточки заявки.
--
-- Поставщик может уменьшить количество возвращаемого товара. Изменение
-- сохраняется в qty_approved до отправки решения; причина изменения
-- обязательна, если количество отличается от исходного.
--
-- Дополнительно:
--   * причина «Некорректное количество или кратность упаковки» больше не
--     используется — поставщик уменьшает количество, а не отклоняет позицию;
--   * в представления остатков добавляем согласованное количество, причину
--     и комментарий отказа, чтобы кабинет сотрудника мог показать подсказку
--     и колонку «Согласовано к возврату».
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 016.

BEGIN;

-- ---------------------------------------------------------------------------
-- Количество, согласованное поставщиком
-- ---------------------------------------------------------------------------
ALTER TABLE supplier_return_request_item
    ADD COLUMN qty_approved integer,
    ADD COLUMN qty_change_comment text,
    ADD COLUMN qty_changed_at timestamptz;

ALTER TABLE supplier_return_request_item
    ADD CONSTRAINT supplier_return_item_qty_approved_check CHECK (
        qty_approved IS NULL
        OR (qty_approved >= 0 AND qty_approved <= qty)
    );

-- Если поставщик изменил количество, он обязан объяснить причину.
ALTER TABLE supplier_return_request_item
    ADD CONSTRAINT supplier_return_item_qty_comment_check CHECK (
        qty_approved IS NULL
        OR qty_approved = qty
        OR (qty_change_comment IS NOT NULL AND btrim(qty_change_comment) <> '')
    );

ALTER TABLE supplier_return_request_item
    ADD CONSTRAINT supplier_return_item_qty_comment_length_check CHECK (
        qty_change_comment IS NULL OR char_length(qty_change_comment) <= 1000
    );

COMMENT ON COLUMN supplier_return_request_item.qty_approved IS
    'Количество, которое поставщик оставил к возврату. NULL — поставщик не менял количество.';
COMMENT ON COLUMN supplier_return_request_item.qty_change_comment IS
    'Причина изменения количества. Обязательна, если qty_approved отличается от qty.';
COMMENT ON COLUMN supplier_return_request_item.qty_changed_at IS
    'Когда поставщик последний раз менял количество к возврату.';

-- ---------------------------------------------------------------------------
-- Причина отказа «Некорректное количество или кратность упаковки» больше
-- не используется: для этого есть редактирование количества.
-- ---------------------------------------------------------------------------
UPDATE return_reject_reason
SET is_active = false
WHERE code = 'qty_or_pack';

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
    ri.decision AS return_request_decision,
    -- Дата последнего оформленного заказа по партии (из 016).
    (
        SELECT max(co.created_at)
        FROM customer_order_item coi
        JOIN customer_order co ON co.id = coi.order_id
        WHERE coi.batch_id = t.batch_id
          AND co.status <> 'cancelled'
    ) AS last_order_at,
    ri.request_id AS return_request_id,
    CASE
        WHEN ri.decision = 'approved'
        THEN COALESCE(ri.qty_approved, ri.qty)
    END AS return_request_qty_approved,
    ri.qty_change_comment AS return_request_qty_comment,
    ri.reject_reason_code AS return_request_reject_reason_code,
    rrc.name AS return_request_reject_reason_name,
    ri.reject_comment AS return_request_reject_comment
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
        GREATEST(sales.last_sale_at, orders.last_order_at) AS last_sale_at,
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
        SELECT max(co.created_at) AS last_order_at
        FROM customer_order_item coi
        JOIN customer_order co ON co.id = coi.order_id
        WHERE coi.batch_id = b.id
          AND co.status <> 'cancelled'
    ) orders
    CROSS JOIN LATERAL (
        SELECT (current_date - coalesce(
            GREATEST(sales.last_sale_at, orders.last_order_at)::date,
            b.received_at::date)) AS days_without_sale
    ) calc
    WHERE f.type_code = 'STORE'
) t
LEFT JOIN batch_status bs ON bs.batch_id = t.batch_id
-- Партия входит в одну заявку; при гипотетическом дубле берём последнюю.
LEFT JOIN LATERAL (
    SELECT
        sri.request_id,
        sri.decision,
        sri.qty,
        sri.qty_approved,
        sri.qty_change_comment,
        sri.reject_reason_code,
        sri.reject_comment
    FROM supplier_return_request_item sri
    WHERE sri.batch_id = t.batch_id
    ORDER BY sri.request_id DESC
    LIMIT 1
) ri ON true
LEFT JOIN supplier_return_request rr ON rr.id = ri.request_id
LEFT JOIN return_reject_reason rrc ON rrc.code = ri.reject_reason_code;

COMMENT ON VIEW v_store_batch_stock IS
    'Остатки по партиям в магазинах: номер СФ/заказа, последняя продажа, мёртвый сток, статус возврата, заявка на возврат и согласованное поставщиком количество. Порог 50 000 ₽ проверяется по суммарной стоимости непродающихся остатков одного товара одного поставщика в магазине (все партии этого SKU).';

-- v_dead_stock определён через SELECT *, поэтому его состав колонок нужно
-- пересобрать после изменения v_store_batch_stock.
CREATE OR REPLACE VIEW v_dead_stock AS
SELECT *
FROM v_store_batch_stock
WHERE is_dead;

COMMENT ON VIEW v_dead_stock IS
    'Только позиции мёртвого стока: доступно больше нуля, нет продаж 30 дней и суммарная стоимость остатка товара одного поставщика в магазине от 50 000 ₽ (по всем его партиям).';

COMMIT;
