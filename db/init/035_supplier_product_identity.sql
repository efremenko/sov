-- СОВ — артикул и штрихкод поставщика.
--
-- У каждого поставщика свои артикулы и штрихкоды: пересечений между
-- поставщиками быть не должно. Храним их в supplier_product.
--
-- product.sku и product.barcode остаются техническими полями для внутренних
-- join'ов, но в интерфейсах не используются — там только артикул поставщика.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

ALTER TABLE supplier_product
    ADD COLUMN IF NOT EXISTS barcode text;

COMMENT ON COLUMN supplier_product.barcode IS
    'Штрихкод (EAN-13) товара у конкретного поставщика. Уникален внутри поставщика.';

CREATE UNIQUE INDEX IF NOT EXISTS supplier_product_supplier_article_key
    ON supplier_product (supplier_id, supplier_article);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_product_supplier_barcode_key
    ON supplier_product (supplier_id, barcode)
    WHERE barcode IS NOT NULL;

-- Детерминированные демо-штрихкоды поставщика: уникальны по построению,
-- так как привязаны к product_id. Заполняем только пустые значения, чтобы
-- повторный накат не перезаписывал реальные данные.
UPDATE supplier_product
SET barcode = '46' || lpad(product_id::text, 11, '0')
WHERE barcode IS NULL;

COMMIT;
