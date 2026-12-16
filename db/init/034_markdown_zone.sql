-- СОВ — зона уценки (У-01) как отдельный тип места хранения.
--
-- Кроме торгового зала, демостендов, складских ячеек и буфера возврата
-- появляется зона уценки/карантина. Товар из неё в возврат поставщику не
-- включается, но должен лежать в отдельной зоне с собственным кодом.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

ALTER TABLE storage_location
    DROP CONSTRAINT IF EXISTS storage_location_zone_type_check;

ALTER TABLE storage_location
    ADD CONSTRAINT storage_location_zone_type_check CHECK (zone_type IN (
        'sales_floor',
        'demo',
        'warehouse',
        'buffer',
        'markdown'
    ));

COMMENT ON COLUMN storage_location.zone_type IS
    'sales_floor — торговый зал, demo — демостенд/экспозиция, warehouse — складская ячейка, buffer — буфер возврата (Б-02), markdown — зона уценки (У-01).';

COMMIT;
