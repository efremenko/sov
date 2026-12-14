-- Убираем НДС из соглашений о возврате товаров (СОВ).
--
-- НДС в модели отсутствует: суммы заявок, кабинета, дашборда и соглашений
-- указывались без НДС (см. 013_supplier_returns.sql). Ставка и «сумма с НДС»
-- были добавлены в 019 ошибочно — только ради соглашения — и вводили
-- расхождение с остальными экранами. Колонки удаляем, а действующие
-- соглашения сбрасываем, чтобы ежедневная джоба перевыпустила PDF с суммами
-- без НДС.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 020.

BEGIN;

-- ---------------------------------------------------------------------------
-- Ставка НДС по договору с поставщиком больше не используется
-- ---------------------------------------------------------------------------
ALTER TABLE supplier DROP CONSTRAINT IF EXISTS supplier_vat_rate_check;
ALTER TABLE supplier DROP COLUMN IF EXISTS vat_rate;

-- ---------------------------------------------------------------------------
-- Суммы соглашения — только без НДС
-- ---------------------------------------------------------------------------
ALTER TABLE return_agreements DROP COLUMN IF EXISTS vat_rate;
ALTER TABLE return_agreements DROP COLUMN IF EXISTS total_vat;
ALTER TABLE return_agreements DROP COLUMN IF EXISTS total_gross;

COMMENT ON COLUMN return_agreements.amount_in_words IS
    'Итоговая сумма без НДС прописью на русском языке.';

-- ---------------------------------------------------------------------------
-- Сброс демонстрационных соглашений (перевыпуск джобой)
-- ---------------------------------------------------------------------------
UPDATE supplier_return_request_item
SET agreement_id = NULL
WHERE agreement_id IS NOT NULL;

DELETE FROM return_agreements;
DELETE FROM return_agreement_number_counters;

COMMIT;
