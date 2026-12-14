-- Короткая нумерация заявок на возврат: ЗВ-XXXXXX.
--
-- Из номера убрана дата создания: последовательность и так уникальна, а дата
-- видна рядом в списке. Дополнительно сбрасываем демонстрационные соглашения
-- о возврате, чтобы ежедневная джоба перевыпустила PDF в новой (альбомной)
-- вёрстке и с актуальной нумерацией.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh)
-- и выполняется после 019.

BEGIN;

-- ---------------------------------------------------------------------------
-- Перенумерация существующих заявок: по порядку id → ЗВ-000001, ЗВ-000002, …
-- ---------------------------------------------------------------------------
WITH numbered AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
    FROM supplier_return_request
)
UPDATE supplier_return_request r
SET number = 'ЗВ-' || lpad(numbered.rn::text, 6, '0')
FROM numbered
WHERE r.id = numbered.id
  AND r.number <> 'ЗВ-' || lpad(numbered.rn::text, 6, '0');

-- Синхронизируем последовательность, чтобы следующая заявка продолжила ряд.
SELECT setval(
    'supplier_return_request_number_seq',
    GREATEST((SELECT count(*) FROM supplier_return_request), 1),
    (SELECT count(*) FROM supplier_return_request) > 0
);

-- ---------------------------------------------------------------------------
-- Сброс демонстрационных соглашений (перевыпуск джобой)
-- ---------------------------------------------------------------------------
UPDATE supplier_return_request_item
SET agreement_id = NULL
WHERE agreement_id IS NOT NULL;

DELETE FROM return_agreements;
DELETE FROM return_agreement_number_counters;

COMMIT;
