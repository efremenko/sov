-- СОВ — решение поставщика по заявке на возврат.
--
-- Поставщик рассматривает заявку построчно: каждую позицию можно согласовать
-- или отклонить. У отклонённой позиции обязательна причина; для причин
-- «Неверный СФ/заказ» и «Другая причина» обязателен комментарий.
--
-- Статус заявки вычисляется по строкам при отправке решения:
--   approved            — согласованы все позиции;
--   rejected            — отклонены все позиции;
--   partially_approved  — часть согласована, часть отклонена.
--
-- Скрипт применяется только при создании пустой базы (./scripts/reset.sh).
-- Все существующие заявки создаются в 013_supplier_returns.sql и остаются
-- в статусе pending до решения поставщика.

BEGIN;

-- ---------------------------------------------------------------------------
-- Справочник причин отказа
-- ---------------------------------------------------------------------------
CREATE TABLE return_reject_reason (
    code                text PRIMARY KEY,
    name                text NOT NULL,
    requires_comment    boolean NOT NULL DEFAULT false,
    comment_placeholder text,
    sort_order          integer NOT NULL DEFAULT 100,
    is_active           boolean NOT NULL DEFAULT true
);

COMMENT ON TABLE return_reject_reason IS
    'Причины отказа поставщика по строке заявки на возврат.';
COMMENT ON COLUMN return_reject_reason.requires_comment IS
    'true — без комментария отклонить позицию нельзя (например, для неверной партии нужно указать корректный номер).';
COMMENT ON COLUMN return_reject_reason.comment_placeholder IS
    'Подсказка в поле комментария для выбранной причины.';

INSERT INTO return_reject_reason
    (code, name, requires_comment, comment_placeholder, sort_order)
VALUES
    ('wrong_batch', 'Неверный СФ/заказ', true,
     'Укажите корректный СФ/заказ', 10),
    ('contract_not_returnable',
     'Товар не подлежит возврату по условиям договора', false,
     'Дополнительный комментарий (необязательно)', 20),
    ('return_expired', 'Истёк срок возврата товара', false,
     'Дополнительный комментарий (необязательно)', 30),
    ('qty_or_pack', 'Некорректное количество или кратность упаковки', false,
     'Дополнительный комментарий (необязательно)', 40),
    ('other', 'Другая причина', true,
     'Опишите причину отказа...', 50);

-- ---------------------------------------------------------------------------
-- Статус заявки
-- ---------------------------------------------------------------------------
ALTER TABLE supplier_return_request
    ADD COLUMN status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'partially_approved', 'rejected')),
    ADD COLUMN decided_at timestamptz;

COMMENT ON COLUMN supplier_return_request.status IS
    'Статус рассмотрения: pending — ожидает согласования, approved — согласована, partially_approved — частично согласована, rejected — отклонена.';
COMMENT ON COLUMN supplier_return_request.decided_at IS
    'Момент отправки решения поставщиком. NULL, пока заявка ожидает согласования.';

CREATE INDEX supplier_return_request_status_idx
    ON supplier_return_request (status);

-- ---------------------------------------------------------------------------
-- Решение по строке заявки
-- ---------------------------------------------------------------------------
ALTER TABLE supplier_return_request_item
    ADD COLUMN decision text
        CHECK (decision IN ('approved', 'rejected')),
    ADD COLUMN reject_reason_code text
        REFERENCES return_reject_reason (code),
    ADD COLUMN reject_comment text
        CHECK (reject_comment IS NULL OR char_length(reject_comment) <= 1000);

COMMENT ON COLUMN supplier_return_request_item.decision IS
    'Решение по позиции: approved — согласована, rejected — отклонена. NULL, пока заявка не рассмотрена.';
COMMENT ON COLUMN supplier_return_request_item.reject_reason_code IS
    'Причина отказа из справочника return_reject_reason. Заполняется только для decision = rejected.';
COMMENT ON COLUMN supplier_return_request_item.reject_comment IS
    'Комментарий к отказу. Обязателен для причин с requires_comment = true.';

ALTER TABLE supplier_return_request_item
    ADD CONSTRAINT supplier_return_item_decision_consistent CHECK (
        (decision IS NOT NULL)
        OR (reject_reason_code IS NULL AND reject_comment IS NULL)
    ),
    ADD CONSTRAINT supplier_return_item_approved_clean CHECK (
        decision IS DISTINCT FROM 'approved'
        OR (reject_reason_code IS NULL AND reject_comment IS NULL)
    ),
    ADD CONSTRAINT supplier_return_item_rejected_reason CHECK (
        decision IS DISTINCT FROM 'rejected'
        OR reject_reason_code IS NOT NULL
    );

-- Проверка активной причины и обязательного комментария. Держим её в БД,
-- чтобы неверное решение нельзя было записать в обход API.
CREATE OR REPLACE FUNCTION check_supplier_return_item_decision()
RETURNS trigger AS $$
DECLARE
    v_requires_comment boolean;
    v_reason_name text;
BEGIN
    IF NEW.decision IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.decision = 'approved' THEN
        IF NEW.reject_reason_code IS NOT NULL OR NEW.reject_comment IS NOT NULL THEN
            RAISE EXCEPTION 'У согласованной позиции не может быть причины отказа';
        END IF;
        RETURN NEW;
    END IF;

    SELECT r.requires_comment, r.name
      INTO v_requires_comment, v_reason_name
    FROM return_reject_reason r
    WHERE r.code = NEW.reject_reason_code
      AND r.is_active;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Неизвестная или неактивная причина отказа: %',
            NEW.reject_reason_code;
    END IF;

    IF v_requires_comment
       AND (NEW.reject_comment IS NULL OR btrim(NEW.reject_comment) = '') THEN
        RAISE EXCEPTION 'Для причины «%» обязателен комментарий', v_reason_name;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER supplier_return_item_decision_check
BEFORE INSERT OR UPDATE OF decision, reject_reason_code, reject_comment
ON supplier_return_request_item
FOR EACH ROW
EXECUTE FUNCTION check_supplier_return_item_decision();

COMMIT;
