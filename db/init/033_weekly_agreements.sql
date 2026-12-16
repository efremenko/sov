-- СОВ — недельные прогоны формирования соглашений.
--
-- Формирование выполняется раз в неделю (понедельник 00:00 Europe/Moscow).
-- Таблица agreement_runs фиксирует каждый прогон крона, чтобы:
--   * показывать счётчик СОВ, сформированных последним запуском;
--   * делать догоняющий запуск только если с прошлого успешного прогона
--     прошло больше недели, а не при каждом старте приложения.
--
-- return_agreements.run_id связывает документ с прогоном.
--
-- Скрипт идемпотентен: безопасно накатывать повторно.

BEGIN;

CREATE TABLE IF NOT EXISTS agreement_runs (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    status        text NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'success', 'failed')),
    groups_count  integer NOT NULL DEFAULT 0,
    created_count integer NOT NULL DEFAULT 0,
    failed_count  integer NOT NULL DEFAULT 0,
    summary       jsonb NOT NULL DEFAULT '{}'::jsonb
);

COMMENT ON TABLE agreement_runs IS
    'Прогоны формирования соглашений о возврате. Счётчик новых СОВ — по последнему успешному прогону.';

CREATE INDEX IF NOT EXISTS agreement_runs_started_idx
    ON agreement_runs (started_at DESC);

ALTER TABLE return_agreements
    ADD COLUMN IF NOT EXISTS run_id bigint
        REFERENCES agreement_runs (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS return_agreements_run_idx
    ON return_agreements (run_id);

COMMENT ON COLUMN return_agreements.run_id IS
    'Прогон формирования, в рамках которого создано соглашение.';

COMMIT;
