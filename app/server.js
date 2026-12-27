const express = require('express');
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { Pool } = require('pg');

const { runAgreements, agreementsDir, lastSuccessfulRunAt } = require('./lib/agreement-runner');
const { checkAgreementAccess, meetsShareThreshold } = require('./lib/agreement-rules');
const { buildReturnRequestNumber } = require('./lib/return-request-number');
const {
  RETURN_REQUEST_STATUS_LABELS,
  recalculateReturnRequestStatuses,
} = require('./lib/return-request-status');
const {
  createBufferAuditAdapter,
  generateToken,
  safeEqual,
  expiryFrom,
  reasonLabel,
} = require('./lib/buffer-audit-agent');
const {
  loadMovementBatchStats,
  computeMovementBatchStatuses,
  batchReturnableQty,
  planCleanRow,
  applyMovementBatchStatuses,
  syncMovementBatchCounts,
  applyMovementBatchOverrides,
} = require('./lib/movement-batch-stats');
const { buildMovementAiSummary } = require('./lib/movement-ai-summary');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : new Pool();

// Промежуточный слой для общения с внешним ИИ-агентом (n8n): внутренние
// модели не зависят от формата внешнего сервиса.
const bufferAgent = createBufferAuditAdapter({ pool, logger: console });

// Общий адрес почты смены магазина, на который уходит magic link.
// По требованию — единый адрес для всех магазинов; можно переопределить
// переменной окружения DEFAULT_WAREHOUSE_EMAIL.
const BUFFER_LINK_EMAIL =
  (process.env.DEFAULT_WAREHOUSE_EMAIL || '').trim() || 'sklad@local.test';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const FONT_REGULAR = path.join(
  __dirname,
  'assets',
  'fonts',
  'PT_Sans-Web-Regular.ttf'
);
const FONT_BOLD = path.join(
  __dirname,
  'assets',
  'fonts',
  'PT_Sans-Web-Bold.ttf'
);
const LOGO_PATH = path.join(__dirname, 'public', 'assets', 'logo.png');

const RETURN_STATUSES = {
  pending: 'Ожидает обработки',
  stock_check: 'Уточнение стока',
  awaiting_confirmation: 'Ожидает подтверждения',
  awaiting_submission: 'Ожидает отправки на согласование поставщику',
  under_review: 'На согласовании',
  supplier_approved: 'Согласовано поставщиком',
  supplier_rejected: 'Отклонено поставщиком',
  agreed_in_sov: 'Согласовано в СОВ',
  returned_to_sale: 'Возвращена в продажу',
  processing_completed: 'Обработка завершена',
};

function statusLabel(status) {
  return RETURN_STATUSES[status] || RETURN_STATUSES.pending;
}

// Подпись статуса позиции заявки в карточках заявок (кабинет, дашборд,
// портал поставщика). Зависит от решения поставщика и статуса партии.
function requestItemStatusLabel(item) {
  if (!item || !item.decision) return 'Ожидает решения поставщика';
  switch (item.batch_status) {
    case 'awaiting_confirmation':
      return 'В работе у ритейлера';
    case 'supplier_approved':
    case 'agreed_in_sov':
      return 'Ожидает включения в СОВ';
    case 'processing_completed':
      return 'Включено в СОВ';
    case 'supplier_rejected':
      return 'Отклонено поставщиком';
    case 'returned_to_sale':
      return 'Отменено (возвращена в продажу)';
    default:
      return item.decision === 'rejected'
        ? 'Отклонено поставщиком'
        : 'Ожидает включения в СОВ';
  }
}

// Фиксированные ФИО. Справочник сотрудников и выбор исполнителя убраны:
// в кабинете магазина работает Иванов И.И., задание в буферной зоне выполняет
// Сидоров С.С., решения по заявкам в портале поставщика принимает Петров П.П.
const CABINET_EMPLOYEE = 'Иванов И.И.';
const TASK_EXECUTOR = 'Сидоров С.С.';
const SUPPLIER_EMPLOYEE = 'Петров П.П.';

// Реквизиты возврата по договору. В модели нет отдельной сущности договора,
// поэтому это фиксированные демонстрационные значения — так же, как ФИО.
const RETURN_METHOD_LABEL = 'Самовывоз поставщиком';
const RETURN_REASON_LABEL =
  'Ротация ассортимента / Возврат неликвидного остатка ' +
  '(надлежащего качества, в заводской упаковке)';
const SUPPLY_CONTRACT_LABEL = 'Договор поставки № 142 от 12.01.2025';
const RETURN_ITEM_UNIT = 'шт';

// Имя сотрудника кабинета из тела запроса; при отсутствии — фиксированное.
function cabinetEmployeeName(body) {
  const raw = body && typeof body.employee_name === 'string'
    ? body.employee_name.trim().slice(0, 120)
    : '';
  return raw || CABINET_EMPLOYEE;
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Moscow',
});

const numberFormat = new Intl.NumberFormat('ru-RU');

app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function normalizeBatchIds(rawIds) {
  if (!Array.isArray(rawIds) || !rawIds.length) {
    throw httpError(400, 'Не выбрано ни одной позиции');
  }

  const ids = [];
  const seen = new Set();
  for (const raw of rawIds) {
    const id = parseId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }

  if (!ids.length) {
    throw httpError(400, 'Не выбрано ни одной позиции');
  }
  if (ids.length > 200) {
    throw httpError(400, 'За один раз можно обработать не более 200 позиций');
  }

  return ids;
}

function statusRows(rows) {
  return rows.map((row) => ({
    batch_id: row.batch_id,
    status: row.status,
    status_label: statusLabel(row.status),
    status_updated_at: row.status_updated_at,
  }));
}

// Меняет статус партий и пишет историю перехода. Используется в решениях
// поставщика и сотрудника, при автосогласовании и формировании СОВ.
// entries: [{ batchId, facilityId, status, reason }].
async function setBatchStatuses(client, entries, changedBy) {
  const batchIds = [];
  const facilityIds = [];
  const statuses = [];
  const reasons = [];

  for (const entry of entries || []) {
    const id = Number(entry && entry.batchId);
    if (!Number.isInteger(id) || id <= 0) continue;
    batchIds.push(id);
    facilityIds.push(Number(entry.facilityId) || null);
    statuses.push(entry.status);
    reasons.push(entry.reason || null);
  }
  if (!batchIds.length) return 0;

  await client.query(
    `INSERT INTO batch_status_history
       (batch_id, facility_id, from_status, to_status, reason, changed_by)
     SELECT bs.batch_id, bs.facility_id, bs.status, v.to_status, v.reason,
            NULLIF($4, '')
     FROM unnest($1::bigint[], $2::text[], $3::text[])
          AS v(batch_id, to_status, reason)
     JOIN batch_status bs ON bs.batch_id = v.batch_id
     WHERE bs.status IS DISTINCT FROM v.to_status`,
    [batchIds, statuses, reasons, changedBy || '']
  );

  await client.query(
    `INSERT INTO batch_status
       (batch_id, facility_id, status, reason, updated_by)
     SELECT v.batch_id, v.facility_id, v.status, v.reason, NULLIF($5, '')
     FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::text[])
          AS v(batch_id, facility_id, status, reason)
     JOIN stock_batch b ON b.id = v.batch_id
     ON CONFLICT (batch_id) DO UPDATE SET
       facility_id = EXCLUDED.facility_id,
       status = EXCLUDED.status,
       reason = EXCLUDED.reason,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [batchIds, facilityIds, statuses, reasons, changedBy || '']
  );

  return batchIds.length;
}

async function listBatchStatuses(facilityId, batchIds) {
  const { rows } = await pool.query(
    `SELECT
       b.id AS batch_id,
       COALESCE(bs.status, 'pending') AS status,
       bs.updated_at AS status_updated_at
     FROM stock_batch b
     JOIN facility f ON f.id = b.facility_id
     LEFT JOIN batch_status bs ON bs.batch_id = b.id
     WHERE b.id = ANY($1::bigint[])
       AND b.facility_id = $2
       AND f.type_code = 'STORE'
     ORDER BY b.id`,
    [batchIds, facilityId]
  );

  return statusRows(rows);
}

function formatDate(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function formatNumber(value) {
  return numberFormat.format(Number(value) || 0);
}

function agreementPdfUrl(agreementId, context = {}) {
  if (!agreementId) return null;
  const params = new URLSearchParams();
  if (context.supplierId) params.set('supplier_id', String(context.supplierId));
  if (context.facilityId) params.set('facility', String(context.facilityId));
  const query = params.toString();
  return `/api/agreements/${agreementId}/pdf${query ? `?${query}` : ''}`;
}

function buildWhere(query, includeDead = false) {
  const conditions = [];
  const values = [];

  const supplier = parseId(query.supplier);
  if (supplier) {
    values.push(supplier);
    conditions.push(`supplier_id = $${values.length}`);
  }

  const facility = parseId(query.facility);
  if (facility) {
    values.push(facility);
    conditions.push(`facility_id = $${values.length}`);
  }

  const category = parseId(query.category);
  if (category) {
    values.push(category);
    conditions.push(`category_id = $${values.length}`);
  }

  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q) {
    values.push(`%${q}%`);
    conditions.push(
      `(product_name ILIKE $${values.length} OR supplier_article ILIKE $${values.length} ` +
      `OR supplier_name ILIKE $${values.length} OR facility_name ILIKE $${values.length} ` +
      `OR return_request_number ILIKE $${values.length})`
    );
  }

  const status = typeof query.status === 'string' ? query.status : '';
  if (status && Object.prototype.hasOwnProperty.call(RETURN_STATUSES, status)) {
    values.push(status);
    conditions.push(`status = $${values.length}`);
  }

  if (includeDead && query.only_dead !== 'false' && query.only_dead !== '0') {
    conditions.push('is_dead');
  }

  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  };
}

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (error) {
    res.status(503).json({ status: 'error' });
  }
});

function statusOptions(rows) {
  return rows.map((row) => ({
    id: row.status,
    name: statusLabel(row.status),
  }));
}

function statusOrderClause() {
  return "ORDER BY CASE status WHEN 'pending' THEN 1 WHEN 'stock_check' THEN 2 " +
    "WHEN 'awaiting_confirmation' THEN 3 WHEN 'awaiting_submission' THEN 4 " +
    "WHEN 'under_review' THEN 5 WHEN 'supplier_approved' THEN 6 " +
    "WHEN 'supplier_rejected' THEN 7 WHEN 'agreed_in_sov' THEN 8 " +
    "WHEN 'returned_to_sale' THEN 9 WHEN 'processing_completed' THEN 10 END";
}

app.get('/api/filters', async (req, res, next) => {
  try {
    const [suppliers, facilities, categories, statuses] = await Promise.all([
      pool.query(
        `SELECT DISTINCT supplier_id AS id, supplier_name AS name
         FROM v_dead_stock
         ORDER BY name`
      ),
      pool.query(
        `SELECT DISTINCT facility_id AS id, facility_code AS code,
                facility_name AS name, facility_address, city
         FROM v_dead_stock
         ORDER BY name`
      ),
      pool.query(
        `SELECT DISTINCT category_id AS id, category_name AS name
         FROM v_dead_stock
         ORDER BY name`
      ),
      pool.query(
        `SELECT status
         FROM v_dead_stock
         GROUP BY status
         ${statusOrderClause()}`
      ),
    ]);

    res.json({
      suppliers: suppliers.rows,
      facilities: facilities.rows,
      categories: categories.rows,
      statuses: statusOptions(statuses.rows),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/summary', async (req, res, next) => {
  try {
    const { where, values } = buildWhere(req.query);
    const deadWhere = where ? `${where} AND is_dead` : 'WHERE is_dead';

    const [summary, bySupplier, byCategory, byAge, byStore] = await Promise.all([
      pool.query(
        `SELECT
           count(*) FILTER (WHERE is_dead)::int AS dead_batches,
           count(DISTINCT facility_id) FILTER (WHERE is_dead)::int AS stores_with_dead,
           count(DISTINCT supplier_id) FILTER (WHERE is_dead)::int AS suppliers_with_dead,
           COALESCE(sum(qty_available) FILTER (WHERE is_dead), 0)::int AS dead_qty,
           COALESCE(sum(dead_cost), 0)::float8 AS dead_cost,
           COALESCE(sum(available_cost), 0)::float8 AS available_cost,
           COALESCE(round(avg(days_without_sale) FILTER (WHERE is_dead)), 0)::int
             AS avg_days_without_sale
         FROM v_store_batch_stock
         ${where}`,
        values
      ),
      pool.query(
        `SELECT
           supplier_id,
           supplier_name,
           COALESCE(sum(dead_cost), 0)::float8 AS dead_cost,
           COALESCE(sum(available_cost), 0)::float8 AS available_cost,
           COALESCE(sum(qty_available) FILTER (WHERE is_dead), 0)::int AS dead_qty
         FROM v_store_batch_stock
         ${where}
         GROUP BY supplier_id, supplier_name
         HAVING sum(dead_cost) > 0
         ORDER BY dead_cost DESC, supplier_name
         LIMIT 12`,
        values
      ),
      pool.query(
        `SELECT
           category_id,
           category_name,
           COALESCE(sum(dead_cost), 0)::float8 AS dead_cost,
           COALESCE(sum(qty_available) FILTER (WHERE is_dead), 0)::int AS dead_qty
         FROM v_store_batch_stock
         ${where}
         GROUP BY category_id, category_name
         HAVING sum(dead_cost) > 0
         ORDER BY dead_cost DESC, category_name
         LIMIT 10`,
        values
      ),
      pool.query(
        `SELECT
           age_bucket,
           count(*)::int AS dead_batches,
           COALESCE(sum(dead_cost), 0)::float8 AS dead_cost
         FROM v_store_batch_stock
         ${deadWhere}
         GROUP BY age_bucket
         ORDER BY age_bucket`,
        values
      ),
      pool.query(
        `SELECT
           facility_id,
           facility_code,
           facility_name,
           city,
           COALESCE(sum(dead_cost), 0)::float8 AS dead_cost,
           COALESCE(sum(qty_available) FILTER (WHERE is_dead), 0)::int AS dead_qty
         FROM v_store_batch_stock
         ${where}
         GROUP BY facility_id, facility_code, facility_name, city
         HAVING sum(dead_cost) > 0
         ORDER BY dead_cost DESC, facility_name
         LIMIT 10`,
        values
      ),
    ]);

    res.json({
      summary: summary.rows[0],
      by_supplier: bySupplier.rows,
      by_category: byCategory.rows,
      by_age: byAge.rows,
      by_store: byStore.rows,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/items', async (req, res, next) => {
  try {
    const { where, values } = buildWhere(req.query, true);

    const limitRaw = Number(req.query.limit);
    const offsetRaw = Number(req.query.offset);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0
      ? Math.min(limitRaw, 200)
      : 50;
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    const totalResult = await pool.query(
      `SELECT count(*)::int AS total FROM v_store_batch_stock ${where}`,
      values
    );

    const itemsResult = await pool.query(
      `SELECT
         batch_id,
         supply_number,
         supply_date,
         supplier_id,
         supplier_name,
         facility_code,
         facility_name,
         facility_address,
         city,
         product_name,
         supplier_article,
         supplier_barcode,
         category_name,
         qty_counted,
         counted_at,
         qty_available,
         unit_cost::float8 AS unit_cost,
         available_cost,
         dead_cost,
         last_sale_at,
         days_without_sale,
         days_in_stock,
         is_dead,
         return_method,
         status,
         status_updated_at,
         return_request_number,
         return_request_id,
         return_request_qty_approved,
         return_request_qty_comment,
         return_request_decision,
         return_request_item_id,
         return_request_agreement_eligible,
         agreement_id,
         agreement_number,
         agreement_date
       FROM (
         SELECT d.*,
                COALESCE(s.return_method, 'store') AS return_method,
                bc.qty_counted,
                bc.counted_at,
                ra.agreement_date
         FROM v_store_batch_stock d
         LEFT JOIN supplier s ON s.id = d.supplier_id
         LEFT JOIN batch_count bc ON bc.batch_id = d.batch_id
         LEFT JOIN return_agreements ra ON ra.id = d.agreement_id
       ) v
       ${where}
       ORDER BY is_dead DESC, dead_cost DESC, days_without_sale DESC,
                supplier_name, product_name
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
    );

    res.json({
      items: itemsResult.rows.map((row) => ({
        ...row,
        status_label: statusLabel(row.status),
        agreement_pdf_url: agreementPdfUrl(row.agreement_id, {
          supplierId: row.supplier_id,
        }),
      })),
      total: totalResult.rows[0].total,
      limit,
      offset,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Личный кабинет магазина
// ---------------------------------------------------------------------------

app.get('/api/cabinet/stores', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         facility_id AS id,
         facility_code AS code,
         facility_address AS address,
         facility_name AS name,
         city,
         count(*)::int AS dead_batches,
         COALESCE(sum(qty_available), 0)::int AS dead_qty,
         COALESCE(sum(dead_cost), 0)::float8 AS dead_cost
       FROM v_dead_stock
       GROUP BY facility_id, facility_code, facility_address, facility_name, city
       ORDER BY facility_address`
    );

    res.json({ stores: rows });
  } catch (error) {
    next(error);
  }
});

app.get('/api/cabinet/filters', async (req, res, next) => {
  try {
    const facility = parseId(req.query.facility);
    if (!facility) {
      throw httpError(400, 'Не указан магазин');
    }

    const [suppliers, categories, statuses] = await Promise.all([
      pool.query(
        `SELECT DISTINCT supplier_id AS id, supplier_name AS name
         FROM v_dead_stock
         WHERE facility_id = $1
         ORDER BY name`,
        [facility]
      ),
      pool.query(
        `SELECT DISTINCT category_id AS id, category_name AS name
         FROM v_dead_stock
         WHERE facility_id = $1
         ORDER BY name`,
        [facility]
      ),
      pool.query(
        `SELECT status
         FROM v_dead_stock
         WHERE facility_id = $1
         GROUP BY status
         ${statusOrderClause()}`,
        [facility]
      ),
    ]);

    res.json({
      suppliers: suppliers.rows,
      categories: categories.rows,
      statuses: statusOptions(statuses.rows),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/cabinet/items', async (req, res, next) => {
  try {
    const facility = parseId(req.query.facility);
    if (!facility) {
      throw httpError(400, 'Не указан магазин');
    }

    const conditions = ['facility_id = $1'];
    const values = [facility];

    const supplier = parseId(req.query.supplier);
    if (supplier) {
      values.push(supplier);
      conditions.push(`supplier_id = $${values.length}`);
    }

    const category = parseId(req.query.category);
    if (category) {
      values.push(category);
      conditions.push(`category_id = $${values.length}`);
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) {
      values.push(`%${q}%`);
      conditions.push(
        `(product_name ILIKE $${values.length} OR supplier_article ILIKE $${values.length} ` +
        `OR supplier_name ILIKE $${values.length} OR supply_number ILIKE $${values.length} ` +
        `OR invoice_number ILIKE $${values.length} ` +
        `OR return_request_number ILIKE $${values.length})`
      );
    }

    const status = typeof req.query.status === 'string' ? req.query.status : '';
    if (status && Object.prototype.hasOwnProperty.call(RETURN_STATUSES, status)) {
      values.push(status);
      conditions.push(`status = $${values.length}`);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const limitRaw = Number(req.query.limit);
    const offsetRaw = Number(req.query.offset);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0
      ? Math.min(limitRaw, 200)
      : 50;
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    const [totalResult, itemsResult] = await Promise.all([
      pool.query(
        `SELECT count(*)::int AS total FROM v_dead_stock ${where}`,
        values
      ),
      pool.query(
        `SELECT
           batch_id,
           supply_number,
           supply_date,
           invoice_number,
           supplier_id,
           supplier_name,
           supplier_email,
           facility_id,
           facility_code,
           facility_name,
           facility_address,
           city,
           product_name,
           supplier_article,
           supplier_barcode,
           category_name,
           qty_received,
           qty_sold,
           qty_reserved,
           qty_available,
           unit_cost::float8 AS unit_cost,
           available_cost,
           dead_cost,
           last_sale_at,
           days_without_sale,
           qty_counted,
           counted_at,
           qty_buffer,
           return_method,
           status,
           status_updated_at,
           return_request_number,
           return_request_status,
           return_request_decision,
           return_request_id,
           return_request_qty_approved,
           return_request_qty_comment,
           return_request_reject_reason_code,
           return_request_reject_reason_name,
           return_request_reject_comment,
           return_request_item_id,
           return_request_agreement_eligible,
           agreement_id,
           agreement_number,
           agreement_date,
           movement_id,
           movement_number,
           movement_task_status,
           status_reason
         FROM (
           SELECT d.*, bc.qty_counted, bc.counted_at, bc.qty_buffer,
                  COALESCE(s.return_method, 'store') AS return_method,
                  s.email AS supplier_email,
                  ra.agreement_date,
                  lm.id AS movement_id,
                  lm.number AS movement_number,
                  lm.task_status AS movement_task_status,
                  bsr.reason AS status_reason
           FROM v_dead_stock d
           LEFT JOIN batch_count bc ON bc.batch_id = d.batch_id
           LEFT JOIN batch_status bsr ON bsr.batch_id = d.batch_id
           LEFT JOIN supplier s ON s.id = d.supplier_id
           LEFT JOIN return_agreements ra ON ra.id = d.agreement_id
           LEFT JOIN LATERAL (
             SELECT rm.id, rm.number, rm.task_status
             FROM return_movement_item rmi
             JOIN return_movement rm ON rm.id = rmi.movement_id
             WHERE d.batch_id = ANY(rmi.batch_ids)
             ORDER BY rm.created_at DESC, rm.id DESC
             LIMIT 1
           ) lm ON true
         ) v
         ${where}
         ORDER BY dead_cost DESC, days_without_sale DESC,
                  supplier_name, product_name
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset]
      ),
    ]);

    res.json({
      items: itemsResult.rows.map((row) => ({
        ...row,
        status_label: statusLabel(row.status),
        // Причина awaiting_confirmation: после частичного согласования
        // поставщиком (< 70 %) сотрудник может подтвердить включение в СОВ.
        supplier_partial: row.status_reason === 'supplier_partial',
        agreement_pdf_url: agreementPdfUrl(row.agreement_id, {
          facilityId: row.facility_id,
        }),
      })),
      total: totalResult.rows[0].total,
      limit,
      offset,
    });
  } catch (error) {
    next(error);
  }
});

app.put('/api/cabinet/items/:batchId/remainder', async (req, res, next) => {
  try {
    const batchId = parseId(req.params.batchId);
    const facilityId = parseId((req.body || {}).facility_id);
    const qtyRaw = (req.body || {}).qty_counted;
    const qty = Number(qtyRaw);

    if (!batchId) {
      throw httpError(400, 'Не указана позиция');
    }
    if (!facilityId) {
      throw httpError(400, 'Не указан магазин');
    }
    if (!Number.isInteger(qty) || qty < 0) {
      throw httpError(400, 'Остаток должен быть целым неотрицательным числом');
    }

    const { rows } = await pool.query(
      `SELECT b.id, b.qty_received
       FROM stock_batch b
       JOIN facility f ON f.id = b.facility_id
       WHERE b.id = $1 AND b.facility_id = $2 AND f.type_code = 'STORE'`,
      [batchId, facilityId]
    );

    const batch = rows[0];
    if (!batch) {
      throw httpError(404, 'Позиция не найдена в вашем магазине');
    }
    if (qty > batch.qty_received) {
      throw httpError(
        400,
        `Остаток не может превышать полученное количество (${formatNumber(batch.qty_received)} шт.)`
      );
    }

    const employeeName = cabinetEmployeeName(req.body);

    const { rows: saved } = await pool.query(
      `INSERT INTO batch_count
         (batch_id, facility_id, qty_counted, counted_by, employee_confirmed)
       VALUES ($1, $2, $3, NULLIF($4, ''), true)
       ON CONFLICT (batch_id) DO UPDATE SET
         facility_id = EXCLUDED.facility_id,
         qty_counted = EXCLUDED.qty_counted,
         counted_by = EXCLUDED.counted_by,
         employee_confirmed = true,
         counted_at = now()
       RETURNING batch_id, qty_counted, counted_at`,
      [batchId, facilityId, qty, employeeName]
    );

    res.json({
      batch_id: saved[0].batch_id,
      qty_counted: saved[0].qty_counted,
      counted_at: saved[0].counted_at,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/cabinet/remainders', async (req, res, next) => {
  try {
    const body = req.body || {};
    const facilityId = parseId(body.facility_id);
    if (!facilityId) {
      throw httpError(400, 'Не указан магазин');
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) {
      throw httpError(400, 'Не выбрано ни одной позиции');
    }
    if (rawItems.length > 200) {
      throw httpError(400, 'За один раз можно подтвердить не более 200 позиций');
    }

    const items = [];
    const seen = new Set();
    for (const raw of rawItems) {
      const batchId = parseId(raw && raw.batch_id);
      const qty = Number(raw && raw.qty_counted);
      if (!batchId || seen.has(batchId)) continue;
      if (!Number.isInteger(qty) || qty < 0) {
        throw httpError(
          400,
          'Остаток должен быть целым неотрицательным числом'
        );
      }
      seen.add(batchId);
      items.push({ batchId, qty });
    }

    if (!items.length) {
      throw httpError(400, 'Не выбрано ни одной позиции');
    }

    const ids = items.map((item) => item.batchId);
    const employeeName = cabinetEmployeeName(body);

    const client = await pool.connect();
    let saved = [];

    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `SELECT
           b.id,
           b.qty_received,
           p.name AS product_name,
           COALESCE(bs.status, 'pending') AS status
         FROM stock_batch b
         JOIN facility f ON f.id = b.facility_id
         JOIN product p ON p.id = b.product_id
         LEFT JOIN batch_status bs ON bs.batch_id = b.id
         WHERE b.id = ANY($1::bigint[])
           AND b.facility_id = $2
           AND f.type_code = 'STORE'
         FOR UPDATE OF b`,
        [ids, facilityId]
      );

      if (rows.length !== items.length) {
        throw httpError(
          400,
          'Часть выбранных позиций уже недоступна. Обновите список и попробуйте снова'
        );
      }

      const byId = new Map(rows.map((row) => [String(row.id), row]));
      for (const item of items) {
        const batch = byId.get(String(item.batchId));
        if (!batch) {
          throw httpError(
            400,
            'Часть выбранных позиций уже недоступна. Обновите список и попробуйте снова'
          );
        }
        if (batch.status !== 'awaiting_confirmation') {
          throw httpError(
            400,
            `Позиция «${batch.product_name}» находится в статусе ` +
              `«${statusLabel(batch.status)}». Сначала завершите уточнение стока.`
          );
        }
        if (item.qty > batch.qty_received) {
          throw httpError(
            400,
            `Остаток по позиции «${batch.product_name}» не может превышать ` +
              `полученное количество (${formatNumber(batch.qty_received)} шт.)`
          );
        }
      }

      const result = await client.query(
        `INSERT INTO batch_count
           (batch_id, facility_id, qty_counted, counted_by, employee_confirmed)
         SELECT v.batch_id, $2, v.qty_counted, NULLIF($3, ''), true
         FROM unnest($1::bigint[], $4::int[]) AS v(batch_id, qty_counted)
         ON CONFLICT (batch_id) DO UPDATE SET
           facility_id = EXCLUDED.facility_id,
           qty_counted = EXCLUDED.qty_counted,
           counted_by = EXCLUDED.counted_by,
           employee_confirmed = true,
           counted_at = now()
         RETURNING batch_id, qty_counted, counted_at`,
        [ids, facilityId, employeeName, items.map((item) => item.qty)]
      );
      saved = result.rows;

      await client.query(
        `INSERT INTO batch_status (batch_id, facility_id, status, updated_by)
         SELECT v.batch_id, $2, 'awaiting_submission', NULLIF($3, '')
         FROM unnest($1::bigint[]) AS v(batch_id)
         ON CONFLICT (batch_id) DO UPDATE SET
           facility_id = EXCLUDED.facility_id,
           status = EXCLUDED.status,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
        [ids, facilityId, employeeName]
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    const statuses = await listBatchStatuses(facilityId, ids);
    const statusById = new Map(
      statuses.map((row) => [String(row.batch_id), row])
    );

    res.json({
      items: saved.map((row) => {
        const status = statusById.get(String(row.batch_id)) || {};
        return {
          ...row,
          status: status.status || 'awaiting_submission',
          status_label: statusLabel(status.status || 'awaiting_submission'),
          status_updated_at: status.status_updated_at || null,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// Создаёт заявки на возврат из позиций, отправленных на согласование.
// Одна заявка — на пару «магазин × поставщик». Работает на переданном
// клиенте, чтобы попасть в общую транзакцию со сменой статуса позиций.
async function createReturnRequests(client, facilityId, batchIds) {
  const { rows } = await client.query(
    `SELECT
       b.id AS batch_id,
       s.supplier_id,
       sup.name AS supplier_name,
       p.id AS product_id,
       p.sku,
       p.name AS product_name,
       b.unit_cost,
       bc.qty_counted,
       sp.supplier_article
     FROM stock_batch b
     JOIN product p ON p.id = b.product_id
     JOIN supply_item si ON si.id = b.supply_item_id
     JOIN supply s ON s.id = si.supply_id
     JOIN supplier sup ON sup.id = s.supplier_id
     LEFT JOIN batch_count bc ON bc.batch_id = b.id
     LEFT JOIN supplier_product sp
            ON sp.supplier_id = s.supplier_id AND sp.product_id = p.id
     WHERE b.id = ANY($1::bigint[]) AND b.facility_id = $2
     ORDER BY s.supplier_id, p.name, b.id`,
    [batchIds, facilityId]
  );

  const groups = new Map();
  for (const row of rows) {
    const qty = Number(row.qty_counted);
    if (!Number.isInteger(qty) || qty <= 0) continue;
    const key = String(row.supplier_id);
    if (!groups.has(key)) {
      groups.set(key, {
        supplierId: row.supplier_id,
        supplierName: row.supplier_name,
        items: [],
      });
    }
    groups.get(key).items.push({ ...row, qty });
  }

  const created = [];

  for (const group of groups.values()) {
    const { rows: chainRows } = await client.query(
      `SELECT pickup_facility_id, pickup_method
       FROM supplier_supply_chain
       WHERE facility_id = $1 AND supplier_id = $2`,
      [facilityId, group.supplierId]
    );
    const shippingFacility = chainRows[0]
      ? chainRows[0].pickup_facility_id
      : facilityId;
    const shippingMethod = chainRows[0] ? chainRows[0].pickup_method : 'store';

    const groupBatchIds = group.items.map((item) => item.batch_id);
    const { rows: movementRows } = await client.query(
      `SELECT rm.id
       FROM return_movement rm
       WHERE rm.facility_id = $1
         AND EXISTS (
           SELECT 1 FROM return_movement_item rmi
           WHERE rmi.movement_id = rm.id
             AND rmi.batch_ids && $2::bigint[]
         )
       ORDER BY rm.created_at DESC
       LIMIT 1`,
      [facilityId, groupBatchIds]
    );
    const movementId = movementRows[0] ? movementRows[0].id : null;

    const { rows: numberRows } = await client.query(
      `SELECT nextval('supplier_return_request_number_seq') AS value`
    );
    const number = buildReturnRequestNumber(numberRows[0].value);

    const { rows: requestRows } = await client.query(
      `INSERT INTO supplier_return_request
         (number, supplier_id, facility_id, return_movement_id,
          shipping_method, shipping_facility_id, auto_approve_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + interval '3 days')
       RETURNING id`,
      [
        number,
        group.supplierId,
        facilityId,
        movementId,
        shippingMethod,
        shippingFacility,
      ]
    );
    const requestId = requestRows[0].id;

    let lineNo = 0;
    for (const item of group.items) {
      lineNo += 1;
      await client.query(
        `INSERT INTO supplier_return_request_item
           (request_id, line_no, batch_id, product_id, supplier_article,
            sku, product_name, qty, unit_price, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                 round($8::int * $9::numeric, 2))`,
        [
          requestId,
          lineNo,
          item.batch_id,
          item.product_id,
          item.supplier_article,
          item.sku,
          item.product_name,
          item.qty,
          item.unit_cost,
        ]
      );
    }

    await client.query(
      `UPDATE supplier_return_request sr SET
         total_sku = (SELECT count(DISTINCT sku) FROM supplier_return_request_item
                      WHERE request_id = sr.id),
         total_qty = (SELECT coalesce(sum(qty), 0) FROM supplier_return_request_item
                      WHERE request_id = sr.id),
         total_amount = (SELECT coalesce(sum(amount), 0) FROM supplier_return_request_item
                         WHERE request_id = sr.id)
       WHERE sr.id = $1`,
      [requestId]
    );

    created.push({
      id: requestId,
      number,
      supplier_id: group.supplierId,
      supplier_name: group.supplierName,
    });
  }

  return created;
}

app.post('/api/cabinet/items/status', async (req, res, next) => {
  try {
    const body = req.body || {};
    const facilityId = parseId(body.facility_id);
    if (!facilityId) {
      throw httpError(400, 'Не указан магазин');
    }

    const action = body.action;
    const transitions = {
      submit_approval: {
        from: 'awaiting_submission',
        to: 'under_review',
        message:
          'Нет выбранных позиций в статусе «Ожидает отправки на согласование поставщику»',
      },
    };

    const transition = transitions[action];
    if (!transition) {
      throw httpError(400, 'Неизвестное действие со статусом');
    }

    const ids = normalizeBatchIds(body.batch_ids);
    const employeeName = cabinetEmployeeName(body);

    const client = await pool.connect();
    let createdRequests = [];

    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `SELECT
           b.id,
           p.name AS product_name,
           COALESCE(bs.status, 'pending') AS status
         FROM stock_batch b
         JOIN facility f ON f.id = b.facility_id
         JOIN product p ON p.id = b.product_id
         LEFT JOIN batch_status bs ON bs.batch_id = b.id
         WHERE b.id = ANY($1::bigint[])
           AND b.facility_id = $2
           AND f.type_code = 'STORE'
         FOR UPDATE OF b`,
        [ids, facilityId]
      );

      if (rows.length !== ids.length) {
        throw httpError(
          400,
          'Часть выбранных позиций уже недоступна. Обновите список и попробуйте снова'
        );
      }

      const wrong = rows.find((row) => row.status !== transition.from);
      if (wrong) {
        throw httpError(
          400,
          `Позиция «${wrong.product_name}» находится в статусе ` +
            `«${statusLabel(wrong.status)}». ${transition.message}.`
        );
      }

      if (action === 'submit_approval') {
        const { rows: counted } = await client.query(
          `SELECT batch_id
           FROM batch_count
           WHERE batch_id = ANY($1::bigint[])
             AND facility_id = $2`,
          [ids, facilityId]
        );

        if (counted.length !== ids.length) {
          throw httpError(
            400,
            'Сначала подтвердите остатки по всем выбранным позициям',
            'COUNT_REQUIRED'
          );
        }
      }

      await setBatchStatuses(
        client,
        rows.map((row) => ({
          batchId: row.id,
          facilityId,
          status: transition.to,
        })),
        employeeName
      );

      // Отправка на согласование не только меняет статус позиций, но и
      // создаёт саму заявку: связь «позиция ↔ заявка» появляется здесь же,
      // в одной транзакции со сменой статуса.
      if (action === 'submit_approval') {
        createdRequests = await createReturnRequests(client, facilityId, ids);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    const statuses = await listBatchStatuses(facilityId, ids);
    res.json({ items: statuses, requests: createdRequests });
  } catch (error) {
    next(error);
  }
});

// Загрузка строк заявки для решения сотрудника: вместе с партией, статусом
// и причиной статуса.
async function loadEmployeeDecisionItems(client, itemIds) {
  if (!itemIds.length) return [];
  const { rows } = await client.query(
    `SELECT
       i.id,
       i.request_id,
       i.batch_id,
       i.product_name,
       i.employee_decision,
       b.facility_id,
       COALESCE(bs.status, 'pending') AS status,
       bs.reason
     FROM supplier_return_request_item i
     JOIN stock_batch b ON b.id = i.batch_id
     LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
     WHERE i.id = ANY($1::bigint[])`,
    [itemIds]
  );
  return rows;
}

function assertFacility(items, facilityId) {
  const foreign = items.find(
    (row) => Number(row.facility_id) !== Number(facilityId)
  );
  if (foreign) {
    throw httpError(400, 'Позиция принадлежит другому магазину');
  }
}

// Сотрудник подтверждает включение позиции в СОВ после того, как поставщик
// согласовал меньше 70 % (статус awaiting_confirmation, причина
// supplier_partial). Позиция получает статус agreed_in_sov.
app.post('/api/cabinet/return-request-items/confirm-sov', async (req, res, next) => {
  try {
    const body = req.body || {};
    const facilityId = parseId(body.facility_id);
    if (!facilityId) throw httpError(400, 'Не указан магазин');

    const itemIds = normalizeBatchIds(body.item_ids);
    const employeeName = cabinetEmployeeName(body);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const items = await loadEmployeeDecisionItems(client, itemIds);
      if (items.length !== itemIds.length) {
        throw httpError(400, 'Часть позиций недоступна. Обновите список');
      }
      assertFacility(items, facilityId);

      const wrong = items.find(
        (row) =>
          row.status !== 'awaiting_confirmation' ||
          row.reason !== 'supplier_partial'
      );
      if (wrong) {
        throw httpError(
          400,
          `Позиция «${wrong.product_name}» не может быть подтверждена в СОВ`
        );
      }

      await setBatchStatuses(
        client,
        items.map((row) => ({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'agreed_in_sov',
        })),
        employeeName
      );

      await client.query(
        `UPDATE supplier_return_request_item
         SET employee_decision = 'confirm_sov', employee_decided_at = now()
         WHERE id = ANY($1::bigint[])`,
        [items.map((row) => Number(row.id))]
      );

      await recalculateReturnRequestStatuses(
        client,
        items.map((row) => row.request_id)
      );

      await client.query('COMMIT');
      res.json({ ok: true, status: 'agreed_in_sov' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
});

// Возврат выбранных позиций в продажу. Доступен для позиций, ожидающих
// отправки, и для позиций, ожидающих подтверждения (любая причина).
app.post('/api/cabinet/return-request-items/return-to-sale', async (req, res, next) => {
  try {
    const body = req.body || {};
    const facilityId = parseId(body.facility_id);
    if (!facilityId) throw httpError(400, 'Не указан магазин');

    const batchIds = normalizeBatchIds(body.batch_ids || body.item_ids);
    const employeeName = cabinetEmployeeName(body);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: items } = await client.query(
        `SELECT
           b.id AS batch_id,
           b.facility_id,
           p.name AS product_name,
           COALESCE(bs.status, 'pending') AS status
         FROM stock_batch b
         JOIN product p ON p.id = b.product_id
         LEFT JOIN batch_status bs ON bs.batch_id = b.id
         WHERE b.id = ANY($1::bigint[])
           AND b.facility_id = $2
         FOR UPDATE OF b`,
        [batchIds, facilityId]
      );
      if (items.length !== batchIds.length) {
        throw httpError(400, 'Часть позиций недоступна. Обновите список');
      }

      const allowed = new Set(['awaiting_submission', 'awaiting_confirmation']);
      const wrong = items.find((row) => !allowed.has(row.status));
      if (wrong) {
        throw httpError(
          400,
          `Позиция «${wrong.product_name}» не может быть возвращена в продажу`
        );
      }

      await setBatchStatuses(
        client,
        items.map((row) => ({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'returned_to_sale',
        })),
        employeeName
      );

      // Позиции, уже включённые в заявку (awaiting_confirmation после
      // частичного согласования), фиксируют решение сотрудника.
      await client.query(
        `UPDATE supplier_return_request_item
         SET employee_decision = 'return_to_sale', employee_decided_at = now()
         WHERE batch_id = ANY($1::bigint[])`,
        [batchIds]
      );

      const { rows: requestRows } = await client.query(
        `SELECT DISTINCT request_id
         FROM supplier_return_request_item
         WHERE batch_id = ANY($1::bigint[])`,
        [batchIds]
      );
      await recalculateReturnRequestStatuses(
        client,
        requestRows.map((row) => row.request_id)
      );

      await client.query('COMMIT');
      res.json({ ok: true, status: 'returned_to_sale' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
});

// Возврат в продажу прямо из карточки задания: после сохранения результатов
// сотрудник может вернуть выбранные позиции, не открывая задание повторно.
app.post('/api/cabinet/movements/:id/return-to-sale', async (req, res, next) => {
  const movementId = parseId(req.params.id);
  if (!movementId) return next(httpError(400, 'Некорректный номер задания'));

  try {
    const body = req.body || {};
    const batchIds = normalizeBatchIds(body.batch_ids);
    const employeeName = cabinetEmployeeName(body);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: movementRows } = await client.query(
        `SELECT id, facility_id FROM return_movement WHERE id = $1 FOR UPDATE`,
        [movementId]
      );
      const movement = movementRows[0];
      if (!movement) throw httpError(404, 'Задание не найдено');

      const { rows: items } = await client.query(
        `SELECT b.id AS batch_id, b.facility_id, p.name AS product_name,
                COALESCE(bs.status, 'pending') AS status
         FROM stock_batch b
         JOIN product p ON p.id = b.product_id
         LEFT JOIN batch_status bs ON bs.batch_id = b.id
         WHERE b.id = ANY($1::bigint[])
           AND b.facility_id = $2`,
        [batchIds, movement.facility_id]
      );
      if (items.length !== batchIds.length) {
        throw httpError(400, 'Часть позиций недоступна. Обновите список');
      }

      const allowed = new Set(['awaiting_submission', 'awaiting_confirmation']);
      const wrong = items.find((row) => !allowed.has(row.status));
      if (wrong) {
        throw httpError(
          400,
          `Позиция «${wrong.product_name}» не может быть возвращена в продажу`
        );
      }

      await setBatchStatuses(
        client,
        items.map((row) => ({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'returned_to_sale',
        })),
        employeeName
      );

      await client.query(
        `UPDATE supplier_return_request_item
         SET employee_decision = 'return_to_sale', employee_decided_at = now()
         WHERE batch_id = ANY($1::bigint[])`,
        [items.map((row) => Number(row.batch_id))]
      );

      // Заявки, в которые входят эти партии, пересчитывают статус.
      const { rows: requestRows } = await client.query(
        `SELECT DISTINCT request_id
         FROM supplier_return_request_item
         WHERE batch_id = ANY($1::bigint[])`,
        [items.map((row) => Number(row.batch_id))]
      );
      await recalculateReturnRequestStatuses(
        client,
        requestRows.map((row) => row.request_id)
      );

      await client.query('COMMIT');
      res.json({ ok: true, status: 'returned_to_sale' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
});

const TARGET_ZONE = 'Б-02';

const ZONE_PRIORITY = {
  sales_floor: 0,
  demo: 1,
  warehouse: 2,
  buffer: 3,
};

const ZONE_LABELS = {
  sales_floor: 'Торговый зал',
  demo: 'Демостенд',
  warehouse: 'Склад',
  buffer: 'Буфер возврата',
};

const dateTimeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Moscow',
});

function formatDateTime(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTimeFormat.format(date);
}

function normalizeReturnItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) {
    throw httpError(400, 'Не выбрано ни одной позиции');
  }

  const items = [];
  const seen = new Set();

  for (const raw of rawItems) {
    const batchId = parseId(raw && raw.batch_id);
    if (!batchId || seen.has(batchId)) continue;

    seen.add(batchId);
    items.push({ batch_id: batchId });
  }

  if (!items.length) {
    throw httpError(400, 'Не выбрано ни одной позиции');
  }

  if (items.length > 200) {
    throw httpError(400, 'За один раз можно вернуть не более 200 позиций');
  }

  return items;
}

async function loadMovementSource(body) {
  const facilityId = parseId(body.facility_id);
  if (!facilityId) {
    throw httpError(400, 'Не указан магазин');
  }

  const requested = normalizeReturnItems(body.items);
  const batchIds = requested.map((item) => item.batch_id);

  const [batchesResult, locationsResult] = await Promise.all([
    pool.query(
      `SELECT
         d.batch_id,
         d.supply_number,
         d.supply_date,
         d.invoice_number,
         d.supplier_id,
         d.supplier_name,
         d.product_name,
         d.sku,
         d.category_name,
         d.qty_available,
         d.facility_code,
         d.facility_name,
         d.facility_address,
         d.city,
         p.barcode,
         COALESCE(bs.status, 'pending') AS status
       FROM v_dead_stock d
       JOIN product p ON p.id = d.product_id
       LEFT JOIN batch_status bs ON bs.batch_id = d.batch_id
       WHERE d.facility_id = $1
         AND d.batch_id = ANY($2::bigint[])`,
      [facilityId, batchIds]
    ),
    pool.query(
      `SELECT
         slb.batch_id,
         slb.qty,
         sl.code,
         sl.name,
         sl.zone_type,
         sl.sort_order
       FROM stock_location_balance slb
       JOIN storage_location sl ON sl.id = slb.location_id
       WHERE slb.batch_id = ANY($1::bigint[])
         AND sl.is_active
       ORDER BY
         slb.batch_id,
         CASE sl.zone_type
           WHEN 'sales_floor' THEN 0
           WHEN 'demo' THEN 1
           WHEN 'warehouse' THEN 2
           ELSE 3
         END,
         sl.code`,
      [batchIds]
    ),
  ]);

  if (batchesResult.rows.length !== requested.length) {
    throw httpError(
      400,
      'Часть выбранных позиций уже недоступна. Обновите список и попробуйте снова'
    );
  }

  const locationsByBatch = new Map();
  for (const location of locationsResult.rows) {
    const key = String(location.batch_id);
    if (!locationsByBatch.has(key)) locationsByBatch.set(key, []);
    locationsByBatch.get(key).push(location);
  }

  return {
    facilityId,
    batchIds,
    batches: batchesResult.rows,
    locationsByBatch,
    facility: batchesResult.rows[0],
  };
}

function buildMovementLines(source) {
  const grouped = new Map();
  const barcodeWarnings = new Map();
  const locationWarnings = new Map();

  for (const batch of source.batches) {
    if (!batch.barcode) {
      barcodeWarnings.set(batch.sku, {
        type: 'barcode',
        sku: batch.sku,
        product_name: batch.product_name,
      });
    }

    const locations = source.locationsByBatch.get(String(batch.batch_id)) || [];
    if (!locations.length) {
      locationWarnings.set(batch.sku, {
        type: 'location',
        sku: batch.sku,
        product_name: batch.product_name,
      });
      continue;
    }

    for (const location of locations) {
      const key = `${batch.sku}|${location.code}`;
      let line = grouped.get(key);

      if (!line) {
        const isDisplay =
          location.zone_type === 'sales_floor' || location.zone_type === 'demo';
        line = {
          location_code: location.code,
          location_name: location.name,
          zone_type: location.zone_type,
          zone_priority: ZONE_PRIORITY[location.zone_type] ?? 9,
          sku: batch.sku,
          barcode: batch.barcode,
          product_name: batch.product_name,
          batch_ids: [],
          batch_numbers: [],
          supplierMap: new Map(),
          plan_qty: 0,
          is_display: isDisplay,
          note: isDisplay ? 'Проверить комплектность и упаковку' : '',
        };
        grouped.set(key, line);
      }

      const qty = Number(location.qty) || 0;
      line.plan_qty += qty;

      if (!line.batch_ids.includes(batch.batch_id)) {
        line.batch_ids.push(batch.batch_id);
      }
      if (
        batch.supply_number &&
        !line.batch_numbers.includes(batch.supply_number)
      ) {
        line.batch_numbers.push(batch.supply_number);
      }

      // Разбивка по поставщикам внутри места хранения: логисту нужно считать
      // партии каждого поставщика отдельно, иначе расхождение не отнести
      // к конкретному поставщику и нельзя понять, кому оформлять СОВ.
      if (qty > 0) {
        // Строка поставщика всегда относится к конкретной партии: если у
        // одного поставщика в локации несколько партий одного SKU, факт по
        // ним вводится отдельно и потом суммируется по batch_id.
        const supplierKey = `${batch.supplier_id ?? batch.supplier_name}|${batch.batch_id}`;
        let supplier = line.supplierMap.get(supplierKey);
        if (!supplier) {
          supplier = {
            supplier_id: batch.supplier_id,
            name: batch.supplier_name || 'Поставщик не указан',
            supply_numbers: new Set(),
            batch_ids: [],
            planned_qty: 0,
            actual_qty: null,
            comment: '',
          };
          line.supplierMap.set(supplierKey, supplier);
        }
        supplier.planned_qty += qty;
        if (!supplier.batch_ids.includes(batch.batch_id)) {
          supplier.batch_ids.push(batch.batch_id);
        }
        if (batch.supply_number) {
          supplier.supply_numbers.add(batch.supply_number);
        }
      }
    }
  }

  const lines = [...grouped.values()]
    .filter((line) => line.plan_qty > 0)
    .map((line) => {
      const suppliers = [...line.supplierMap.values()]
        .map((supplier) => ({
          ...supplier,
          supply_numbers: [...supplier.supply_numbers].join(', '),
        }))
        .sort(
          (a, b) =>
            b.planned_qty - a.planned_qty ||
            a.name.localeCompare(b.name, 'ru') ||
            String(a.supply_numbers).localeCompare(
              String(b.supply_numbers),
              'ru'
            )
        );
      delete line.supplierMap;
      return { ...line, suppliers };
    })
    .sort((a, b) => {
      if (a.zone_priority !== b.zone_priority) {
        return a.zone_priority - b.zone_priority;
      }
      const byLocation = a.location_code.localeCompare(b.location_code, 'ru');
      if (byLocation !== 0) return byLocation;
      return a.product_name.localeCompare(b.product_name, 'ru');
    });

  lines.forEach((line, index) => {
    line.line_no = index + 1;
    line.batch_numbers = line.batch_numbers.join(', ');
    delete line.zone_priority;
  });

  const warnings = [
    ...barcodeWarnings.values(),
    ...locationWarnings.values(),
  ];

  const skus = new Set(lines.map((line) => line.sku));
  const totalQty = lines.reduce((sum, line) => sum + line.plan_qty, 0);
  const displayQty = lines.reduce(
    (sum, line) => sum + (line.is_display ? line.plan_qty : 0),
    0
  );

  return {
    lines,
    warnings,
    totalSku: skus.size,
    totalQty,
    displayQty,
  };
}

// Перевод партий в статус «Уточнение стока». Зовётся только «отправляющими»
// действиями (magic link или письмо с заданием); скачивание и печать статус
// не меняют.
async function markBatchesStockCheck(client, facilityId, batchIds, updatedBy) {
  if (!batchIds || !batchIds.length) return;
  await client.query(
    `INSERT INTO batch_status (batch_id, facility_id, status, updated_by)
     SELECT b.id, $2, 'stock_check', NULLIF($3, '')
     FROM stock_batch b
     JOIN facility f ON f.id = b.facility_id
     LEFT JOIN batch_status bs ON bs.batch_id = b.id
     WHERE b.id = ANY($1::bigint[])
       AND b.facility_id = $2
       AND f.type_code = 'STORE'
       AND COALESCE(bs.status, 'pending') = 'pending'
     ON CONFLICT (batch_id) DO UPDATE SET
       status = EXCLUDED.status,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [batchIds, facilityId, updatedBy]
  );
}

async function createMovement(body, options = {}) {
  const markStockCheck = Boolean(options.markStockCheck);
  const createLink = Boolean(options.createLink);
  const source = await loadMovementSource(body);
  const { lines, warnings, totalSku, totalQty, displayQty } =
    buildMovementLines(source);

  if (!lines.length) {
    throw httpError(
      400,
      'Для выбранных позиций нет данных о размещении. Обновите остатки и попробуйте снова'
    );
  }

  const employeeName = cabinetEmployeeName(body);

  // Одноразовую ссылку получают только задания, отправленные логисту;
  // обычные PDF-задания токена не имеют и в блок буфера не попадают.
  const token = createLink ? generateToken() : null;
  const expiresAt = createLink ? expiryFrom(new Date()) : null;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Каждая позиция может входить только в одно задание. Если выбранная
    // партия уже закреплена за ранее созданным заданием — не создаём дубль.
    const { rows: conflicts } = await client.query(
      `SELECT DISTINCT rm.number
       FROM return_movement_item rmi
       JOIN return_movement rm ON rm.id = rmi.movement_id
       WHERE rmi.batch_ids && $1::bigint[]
       ORDER BY rm.number
       LIMIT 5`,
      [source.batchIds]
    );
    if (conflicts.length) {
      throw httpError(
        400,
        'Часть позиций уже включена в задание: ' +
          `${conflicts.map((row) => row.number).join(', ')}. ` +
          'Уберите их из выбора и попробуйте снова'
      );
    }

    const { rows: numberRows } = await client.query(
      `SELECT nextval('return_movement_number_seq') AS value`
    );
    const sequence = String(numberRows[0].value).padStart(6, '0');
    const number = `ПЗ-${sequence}`;

    const { rows: headerRows } = await client.query(
      `INSERT INTO return_movement
         (number, facility_id, employee_name, basis, target_zone,
          total_sku, total_qty, display_qty, warnings,
          token, task_status, expires_at)
       VALUES ($1, $2, NULLIF($3, ''), $4, $5, $6, $7, $8, $9::jsonb,
               $10, 'pending', $11)
       RETURNING id, number, created_at, token, expires_at, task_status`,
      [
        number,
        source.facilityId,
        employeeName,
        OPERATION_BASIS,
        TARGET_ZONE,
        totalSku,
        totalQty,
        displayQty,
        JSON.stringify(warnings),
        token,
        expiresAt,
      ]
    );

    const header = headerRows[0];

    const movementLines = [];
    for (const line of lines) {
      const { rows: lineRows } = await client.query(
        `INSERT INTO return_movement_item
           (movement_id, line_no, location_code, location_name, zone_type,
            sku, barcode, product_name, batch_ids, batch_numbers,
            plan_qty, is_display, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::bigint[], $10, $11, $12, NULLIF($13, ''))
         RETURNING id`,
        [
          header.id,
          line.line_no,
          line.location_code,
          line.location_name,
          line.zone_type,
          line.sku,
          line.barcode,
          line.product_name,
          line.batch_ids,
          line.batch_numbers,
          line.plan_qty,
          line.is_display,
          line.note,
        ]
      );
      const itemId = lineRows[0].id;

      for (const supplier of line.suppliers || []) {
        await client.query(
          `INSERT INTO return_movement_item_supplier
             (item_id, movement_id, supplier_id, supplier_name,
              supply_numbers, batch_ids, plan_qty)
           VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6::bigint[], $7)`,
          [
            itemId,
            header.id,
            supplier.supplier_id,
            supplier.name,
            supplier.supply_numbers,
            supplier.batch_ids,
            supplier.planned_qty,
          ]
        );
      }

      movementLines.push({ ...line, id: itemId });
    }

    const movement = {
      id: header.id,
      number: header.number,
      created_at: header.created_at,
      token: header.token,
      expires_at: header.expires_at,
      task_status: header.task_status,
      facility_id: source.facilityId,
      facility_code: source.facility.facility_code,
      facility_name: source.facility.facility_name,
      facility_address: source.facility.facility_address,
      city: source.facility.city,
      employee_name: employeeName,
      batch_ids: source.batchIds,
      basis: OPERATION_BASIS,
      target_zone: TARGET_ZONE,
      total_sku: totalSku,
      total_qty: totalQty,
      display_qty: displayQty,
      warnings,
      lines: movementLines,
    };

    const pdf = await buildMovementPdf(movement);

    await client.query(
      `UPDATE return_movement
       SET pdf = $2, pdf_size = $3, pdf_created_at = now()
       WHERE id = $1`,
      [header.id, pdf, pdf.length]
    );

    if (markStockCheck) {
      await markBatchesStockCheck(
        client,
        source.facilityId,
        source.batchIds,
        employeeName
      );
    }

    await client.query('COMMIT');
    movement.pdf_size = pdf.length;

    return { movement, pdf };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function movementFilename(movement) {
  return `zadanie-v-bufernuyu-zonu-${movement.facility_code}-${movement.id}.pdf`;
}

// Вид операции, приоритет, основание и зоны задания — фиксированные
// значения из ТЗ.
const OPERATION_TITLE = 'Сбор мертвого стока (Возврат / Уценка)';
const OPERATION_PRIORITY = 'Стандартный';
const OPERATION_BASIS =
  'Распоряжение коммерческого отдела № 08-Р от 15.12.2026 ' +
  '(ротация ассортимента / возврат неликвидов)';
const SOURCE_ZONES_LABEL = 'Торговый зал, Демостенды, Склад';
const TARGET_ZONE_BUFFER_NOTE =
  'Буферная зона подготовки возвратов (Б-02): целая заводская коробка, ' +
  'полная комплектность, товарный вид.';
const TARGET_ZONE_MARKDOWN_NOTE =
  'Зона уценки / карантина (У-01): отсутствует или порвана коробка, ' +
  'нет паспорта/крепежа, есть царапины или следы стендового монтажа.';

// Срок исполнения — дата и время формирования + 1 календарный день.
function movementDueAt(createdAt) {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

function pdfRowBlock(doc, line, widths) {
  doc.font('PT').fontSize(7.2);
  const nameHeight = doc.heightOfString(line.product_name, {
    width: widths.product - 8,
    lineGap: 0,
  });

  doc.font('PT').fontSize(6.4);
  const locationHeight = doc.heightOfString(line.location_name, {
    width: widths.location - 8,
    lineGap: 0,
  });

  const commentHeight = doc.heightOfString(line.warehouse_comment || '', {
    width: widths.comment - 8,
    lineGap: 0,
  });

  const suppliers = Array.isArray(line.suppliers) ? line.suppliers : [];
  const productHeight =
    nameHeight +
    (line.is_display ? 10 : 0) +
    (suppliers.length
      ? suppliers.length * 8
      : line.batch_numbers
        ? 9
        : 0);

  return Math.max(
    30,
    productHeight + 10,
    locationHeight + 20,
    commentHeight + 10
  );
}

function buildMovementPdf(movement) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'portrait',
      margin: 36,
      bufferPages: true,
      info: {
        Title: `Задание на перемещение в буферную зону № ${movement.number}`,
        Author: 'СОВ · Сделай сам',
        Subject: `Магазин ${movement.facility_code}`,
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    doc.registerFont('PT', FONT_REGULAR);
    doc.registerFont('PT-Bold', FONT_BOLD);

    const left = doc.page.margins.left;
    const top = doc.page.margins.top;
    const contentWidth = doc.page.width - left - doc.page.margins.right;
    const pageBottom = doc.page.height - doc.page.margins.bottom;

    // -----------------------------------------------------------------
    // Шапка
    // -----------------------------------------------------------------
    try {
      doc.image(LOGO_PATH, left, top, { height: 36 });
    } catch (error) {
      // Логотип не критичен для документа.
    }

    doc
      .font('PT-Bold')
      .fontSize(14)
      .fillColor('#143d25')
      .text(
        'ЗАДАНИЕ НА ПЕРЕМЕЩЕНИЕ В БУФЕРНУЮ ЗОНУ',
        left + 84,
        top,
        { width: contentWidth - 84 - 170, lineGap: -1 }
      );

    doc
      .font('PT')
      .fontSize(8.5)
      .fillColor('#5d6f63')
      .text('СОВ · Сделай сам · личный кабинет магазина', left + 84, top + 35);

    doc
      .font('PT-Bold')
      .fontSize(9)
      .fillColor('#143d25')
      .text(`№ ${movement.number}`, left + contentWidth - 170, top + 2, {
        width: 170,
        align: 'right',
      });

    doc
      .font('PT')
      .fontSize(8)
      .fillColor('#5d6f63')
      .text(`от ${formatDateTime(movement.created_at)}`, left + contentWidth - 170, top + 17, {
        width: 170,
        align: 'right',
      });

    let y = top + 56;
    const infoHeight = 162;
    const dueAt = movementDueAt(movement.created_at);
    const formationAt = formatDateTime(movement.created_at);

    doc
      .roundedRect(left, y, contentWidth, infoHeight, 6)
      .fillAndStroke('#f4f8f1', '#dce7da');

    const infoRow = (rowY, label, value, x, width, labelWidth = 88) => {
      doc.font('PT-Bold').fontSize(7.5).fillColor('#405a48');
      doc.text(label, x, rowY, { width: labelWidth, lineBreak: false });
      if (value === undefined || value === null || value === '') return;
      doc.font('PT').fontSize(8).fillColor('#1d2a22');
      doc.text(value, x + labelWidth, rowY, {
        width: width - labelWidth,
        lineBreak: false,
        ellipsis: true,
      });
    };

    infoRow(y + 8, 'Магазин:', `${movement.facility_code} · ${movement.facility_address}`, left + 10, contentWidth - 20, 60);
    infoRow(y + 26, 'Вид операции:', OPERATION_TITLE, left + 10, contentWidth - 20, 86);
    infoRow(y + 44, 'Дата и время формирования:', formationAt, left + 10, 250, 118);
    infoRow(y + 44, 'Срок исполнения:', `до ${formatDateTime(dueAt)}`, left + 268, contentWidth - 278, 86);
    infoRow(y + 62, 'Приоритет:', OPERATION_PRIORITY, left + 10, 150, 66);
    infoRow(y + 62, 'Позиций в задании:', String(movement.lines.length), left + 170, 190, 96);
    infoRow(y + 62, 'Задание сформировал:', CABINET_EMPLOYEE, left + 350, contentWidth - 360, 98);
    infoRow(y + 80, 'Зоны отбора:', SOURCE_ZONES_LABEL, left + 10, contentWidth - 20, 76);
    infoRow(y + 98, 'Зона-получатель:', '', left + 10, contentWidth - 20, 86);

    doc.font('PT').fontSize(6.8).fillColor('#1d2a22');
    doc.text(`1. ${TARGET_ZONE_BUFFER_NOTE}`, left + 24, y + 109, {
      width: contentWidth - 34,
      lineGap: 0,
    });
    doc.text(`2. ${TARGET_ZONE_MARKDOWN_NOTE}`, left + 24, y + 121, {
      width: contentWidth - 34,
      lineGap: 0,
    });
    infoRow(y + 142, 'Основание:', OPERATION_BASIS, left + 10, contentWidth - 20, 70);

    y += infoHeight + 12;

    // -----------------------------------------------------------------
    // KPI
    // -----------------------------------------------------------------
    doc
      .roundedRect(left, y, contentWidth, 30, 5)
      .fillAndStroke('#eef6e8', '#dce7da');

    const kpiWidth = contentWidth / 3;
    [
      ['Всего артикулов (SKU)', formatNumber(movement.total_sku)],
      ['Всего единиц к отбору', `${formatNumber(movement.total_qty)} шт.`],
      ['С витрин / демостендов', `${formatNumber(movement.display_qty)} шт.`],
    ].forEach(([label, value], index) => {
      const x = left + 10 + kpiWidth * index;
      doc.font('PT').fontSize(6.8).fillColor('#5d6f63');
      doc.text(label, x, y + 6, { width: kpiWidth - 16, lineBreak: false });
      doc.font('PT-Bold').fontSize(9.5).fillColor('#143d25');
      doc.text(value, x, y + 15, { width: kpiWidth - 16, lineBreak: false });
    });

    y += 40;

    // -----------------------------------------------------------------
    // Предупреждения
    // -----------------------------------------------------------------
    if (movement.warnings.length) {
      const warningHeight = 20 + movement.warnings.length * 11;
      if (y + warningHeight > pageBottom - 40) {
        doc.addPage({ size: 'A4', layout: 'portrait', margin: 36 });
        y = doc.page.margins.top;
      }

      doc
        .roundedRect(left, y, contentWidth, warningHeight, 4)
        .fillAndStroke('#fdf4e7', '#e0b27c');

      doc
        .font('PT-Bold')
        .fontSize(7.5)
        .fillColor('#a35a0d')
        .text('ВНИМАНИЕ', left + 8, y + 5);

      movement.warnings.forEach((warning, index) => {
        const text =
          warning.type === 'barcode'
            ? `ШК не указан: ${warning.sku} · ${warning.product_name}`
            : `Нет данных о размещении: ${warning.sku} · ${warning.product_name}`;
        doc
          .font('PT')
          .fontSize(6.8)
          .fillColor('#7a4d19')
          .text(`• ${text}`, left + 8, y + 16 + index * 11, {
            width: contentWidth - 16,
            lineBreak: false,
            ellipsis: true,
          });
      });

      y += warningHeight + 10;
    }

    // -----------------------------------------------------------------
    // Таблица
    // -----------------------------------------------------------------
    const columns = [
      { key: 'index', label: '№', width: 16, align: 'center' },
      { key: 'sku', label: 'SKU', width: 46 },
      { key: 'barcode', label: 'Штрихкод', width: 46 },
      { key: 'product', label: 'Наименование', width: 120 },
      { key: 'plan', label: 'Плановое\nкол-во, шт.', width: 38, align: 'center' },
      { key: 'fact', label: 'Факт\nБ-02, шт.', width: 44, align: 'center' },
      { key: 'markdown', label: 'Факт\nУ-01, шт.', width: 42, align: 'center' },
      { key: 'comment', label: 'Комментарий\nсклада', width: 81 },
      { key: 'location', label: 'Место отбора', width: 90 },
    ];

    const widths = Object.fromEntries(
      columns.map((column) => [column.key, column.width])
    );
    const tableWidth = columns.reduce((sum, column) => sum + column.width, 0);
    const startX = left + Math.max(0, (contentWidth - tableWidth) / 2);
    const headerHeight = 34;
    const borderColor = '#d6e1d5';
    const rowsBottomLimit = pageBottom - 42;

    const drawTableHeader = (atY) => {
      doc
        .rect(startX, atY, tableWidth, headerHeight)
        .fillAndStroke('#e9f3e3', borderColor);

      doc.font('PT-Bold').fontSize(6.4).fillColor('#405a48');
      let columnX = startX;
      columns.forEach((column) => {
        doc.text(column.label, columnX + 3, atY + 5, {
          width: column.width - 6,
          height: headerHeight - 6,
          align: column.align || 'left',
          lineGap: -1,
        });
        columnX += column.width;
      });

      return atY + headerHeight;
    };

    y = drawTableHeader(y);

    movement.lines.forEach((line) => {
      const suppliers = Array.isArray(line.suppliers) ? line.suppliers : [];
      const rowHeight = pdfRowBlock(doc, line, widths);

      if (y + rowHeight > rowsBottomLimit) {
        doc.addPage({ size: 'A4', layout: 'portrait', margin: 36 });
        y = doc.page.margins.top;
        doc
          .font('PT')
          .fontSize(7.5)
          .fillColor('#5d6f63')
          .text(
            `Продолжение · ${movement.facility_code} · № ${movement.number}`,
            left,
            y,
            { width: contentWidth }
          );
        y = drawTableHeader(y + 14);
      }

      doc
        .rect(startX, y, tableWidth, rowHeight)
        .fillAndStroke(line.line_no % 2 === 0 ? '#fbfdf9' : '#ffffff', borderColor);

      let columnX = startX;

      // №
      doc
        .font('PT')
        .fontSize(7.2)
        .fillColor('#5d6f63')
        .text(String(line.line_no), columnX + 3, y + 8, {
          width: widths.index - 6,
          align: 'center',
        });
      columnX += widths.index;

      // SKU
      doc
        .font('PT-Bold')
        .fontSize(7.1)
        .fillColor('#1d2a22')
        .text(line.sku, columnX + 4, y + 6, {
          width: widths.sku - 8,
          lineBreak: false,
          ellipsis: true,
        });
      columnX += widths.sku;

      // Штрихкод
      doc
        .font('PT')
        .fontSize(6.6)
        .fillColor('#5d6f63')
        .text(line.barcode || '—', columnX + 4, y + 6, {
          width: widths.barcode - 8,
          lineBreak: false,
          ellipsis: true,
        });
      columnX += widths.barcode;

      // Наименование
      doc.font('PT').fontSize(7.2);
      const nameHeight = doc.heightOfString(line.product_name, {
        width: widths.product - 8,
        lineGap: 0,
      });
      doc
        .fillColor('#1d2a22')
        .text(line.product_name, columnX + 4, y + 5, {
          width: widths.product - 8,
          lineGap: 0,
        });

      let productY = y + 5 + nameHeight + 2;
      if (line.is_display) {
        doc
          .font('PT-Bold')
          .fontSize(6.1)
          .fillColor('#b85f08')
          .text('[ВИТРИНА / ДЕМО]', columnX + 4, productY, {
            width: widths.product - 8,
            lineBreak: false,
          });
        productY += 9;
      }
      if (suppliers.length) {
        // Расшифровка: сколько единиц какого поставщика искать в этом месте.
        suppliers.forEach((supplier) => {
          const supply = supplier.supply_numbers
            ? ` · ${supplier.supply_numbers}`
            : '';
          doc
            .font('PT')
            .fontSize(5.6)
            .fillColor('#7a8a7f')
            .text(
              `${supplier.name}${supply} — ${formatNumber(supplier.planned_qty)} шт.`,
              columnX + 4,
              productY,
              {
                width: widths.product - 8,
                lineBreak: false,
                ellipsis: true,
              }
            );
          productY += 8;
        });
      } else if (line.batch_numbers) {
        doc
          .font('PT')
          .fontSize(5.8)
          .fillColor('#7a8a7f')
          .text(`Партии: ${line.batch_numbers}`, columnX + 4, productY, {
            width: widths.product - 8,
            lineBreak: false,
            ellipsis: true,
          });
      }
      columnX += widths.product;

      // Плановое количество к перемещению
      doc
        .font('PT-Bold')
        .fontSize(8.5)
        .fillColor('#143d25')
        .text(formatNumber(line.plan_qty), columnX + 3, y + 8, {
          width: widths.plan - 6,
          align: 'center',
        });
      columnX += widths.plan;

      // Факт в буфер возврата (Б-02): заполнено — печатаем, иначе графа для отметки
      const bufferValue =
        line.fact_buffer_qty !== null && line.fact_buffer_qty !== undefined
          ? Number(line.fact_buffer_qty)
          : line.warehouse_actual_qty;
      const hasFact = bufferValue !== null && bufferValue !== undefined;
      if (hasFact) {
        doc
          .font('PT-Bold')
          .fontSize(8.5)
          .fillColor('#143d25')
          .text(formatNumber(bufferValue), columnX + 3, y + 8, {
            width: widths.fact - 6,
            align: 'center',
          });
      } else {
        doc
          .rect(columnX + 5, y + 6, widths.fact - 10, rowHeight - 12)
          .lineWidth(0.5)
          .strokeColor('#c8d6c6')
          .stroke();
      }
      columnX += widths.fact;

      // Факт в зону уценки (У-01)
      const markdownValue = Number(line.fact_markdown_qty) || 0;
      if (
        line.fact_markdown_qty !== null &&
        line.fact_markdown_qty !== undefined
      ) {
        doc
          .font('PT-Bold')
          .fontSize(8.5)
          .fillColor(markdownValue > 0 ? '#b85f08' : '#143d25')
          .text(formatNumber(markdownValue), columnX + 3, y + 8, {
            width: widths.markdown - 6,
            align: 'center',
          });
      } else {
        doc
          .rect(columnX + 5, y + 6, widths.markdown - 10, rowHeight - 12)
          .lineWidth(0.5)
          .strokeColor('#c8d6c6')
          .stroke();
      }
      columnX += widths.markdown;

      // Комментарий склада — полем-рамкой для записи при расхождении/уценке
      doc
        .rect(columnX + 3, y + 4, widths.comment - 6, rowHeight - 8)
        .lineWidth(0.5)
        .strokeColor('#c8d6c6')
        .stroke();
      doc
        .font('PT')
        .fontSize(6.2)
        .fillColor('#5d6f63')
        .text(line.warehouse_comment || '', columnX + 6, y + 7, {
          width: widths.comment - 12,
          height: rowHeight - 14,
          lineGap: 0,
        });
      columnX += widths.comment;

      // Место отбора
      doc
        .font('PT-Bold')
        .fontSize(7.6)
        .fillColor('#143d25')
        .text(line.location_code, columnX + 4, y + 5, {
          width: widths.location - 8,
          lineBreak: false,
        });
      doc
        .font('PT')
        .fontSize(6.1)
        .fillColor('#5d6f63')
        .text(line.location_name, columnX + 4, y + 16, {
          width: widths.location - 8,
          lineGap: 0,
        });

      y += rowHeight;
    });

    // -----------------------------------------------------------------
    // Подписи
    // -----------------------------------------------------------------
    if (y + 96 > pageBottom) {
      doc.addPage({ size: 'A4', layout: 'portrait', margin: 36 });
      y = doc.page.margins.top;
    }

    doc
      .font('PT')
      .fontSize(7.2)
      .fillColor('#6b7a70')
      .text(
        'Графы «Факт Б-02, шт.» (буфер возврата) и «Факт У-01, шт.» (зона уценки) ' +
          'заполняются сотрудником вручную при отборе товара.',
        startX,
        y + 10,
        { width: tableWidth }
      );

    doc
      .font('PT')
      .fontSize(8.2)
      .fillColor('#1d2a22')
      .text(
        `Задание сформировал: ${CABINET_EMPLOYEE} / ____________________ /`,
        startX,
        y + 30,
        { width: tableWidth }
      )
      .text(
        `Сбор и приём по качеству и количеству выполнил: ${TASK_EXECUTOR} / ____________________ /`,
        startX,
        y + 46,
        { width: tableWidth }
      )
      .text(
        'Дата и время закрытия задания: ' +
          (movement.completed_at
            ? formatDateTime(movement.completed_at)
            : '____________________'),
        startX,
        y + 62,
        { width: tableWidth }
      );

    // -----------------------------------------------------------------
    // Колонтитулы
    // -----------------------------------------------------------------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const oldBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;

      doc
        .font('PT')
        .fontSize(7)
        .fillColor('#7a8a7f')
        .text(
          'СОВ · Задание на перемещение в буферную зону · графа «Факт Б-02 / У-01» заполняется вручную',
          left,
          doc.page.height - 24,
          { width: contentWidth - 92, lineBreak: false }
        )
        .text(
          `Страница ${i - range.start + 1} из ${range.count}`,
          left,
          doc.page.height - 24,
          { width: contentWidth, align: 'right', lineBreak: false }
        );

      doc.page.margins.bottom = oldBottom;
    }

    doc.end();
  });
}

function smtpTransport() {
  const host = process.env.SMTP_HOST;
  if (!host) return null;

  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  return nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: user ? { user, pass } : undefined,
  });
}

function sendMovementHeaders(res, movement) {
  res.setHeader('X-Movement-Id', String(movement.id));
  res.setHeader(
    'X-Movement-Number',
    encodeURIComponent(movement.number)
  );
}

app.post('/api/cabinet/movement/pdf', async (req, res, next) => {
  try {
    const { movement, pdf } = await createMovement(req.body || {});
    const disposition =
      req.query.disposition === 'inline' ? 'inline' : 'attachment';

    sendMovementHeaders(res, movement);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${movementFilename(movement)}"`
    );
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

app.post('/api/cabinet/movement/email', async (req, res, next) => {
  try {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw httpError(400, 'Укажите корректный адрес электронной почты');
    }

    const transport = smtpTransport();

    if (!transport) {
      const { movement } = await createMovement(body, { markStockCheck: true });
      res.status(503).json({
        error:
          'Отправка почты не настроена. Скачайте сохранённое задание и прикрепите его к письму.',
        code: 'SMTP_NOT_CONFIGURED',
        movement_id: movement.id,
        number: movement.number,
        pdf_url: `/api/cabinet/movements/${movement.id}/pdf`,
      });
      return;
    }

    const { movement, pdf } = await createMovement(body, { markStockCheck: true });
    const message =
      typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';

    try {
      await transport.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER || 'sov@localhost',
        to: email,
        subject:
          `Задание на перемещение в буферную зону № ${movement.number} · ` +
          movement.facility_code,
        text: [
          `Направляю задание на перемещение в буферную зону № ${movement.number}.`,
          `Магазин: ${movement.facility_code} · ${movement.facility_address}`,
          `Куда переместить: ${movement.target_zone}`,
          `Позиций: ${formatNumber(movement.lines.length)} · единиц: ${formatNumber(movement.total_qty)}`,
          message ? `\nКомментарий: ${message}` : '',
          '\nPDF приложен к письму.',
        ]
          .filter(Boolean)
          .join('\n'),
        attachments: [
          {
            filename: movementFilename(movement),
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      });
    } catch (error) {
      console.error('SMTP send error:', error);
      res.status(502).json({
        error:
          'Не удалось отправить письмо. Задание сохранено, PDF можно скачать.',
        code: 'SMTP_SEND_FAILED',
        movement_id: movement.id,
        number: movement.number,
        pdf_url: `/api/cabinet/movements/${movement.id}/pdf`,
      });
      return;
    }

    res.json({
      ok: true,
      movement_id: movement.id,
      number: movement.number,
      pdf_url: `/api/cabinet/movements/${movement.id}/pdf`,
    });
  } catch (error) {
    next(error);
  }
});

async function serveMovementPdf(req, res, next) {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер документа');
    }

    const refresh =
      req.query.refresh === '1' || req.query.refresh === 'true';
    let movement = null;

    if (refresh) {
      // Пересобираем PDF из актуальных данных: после подсчёта в документе
      // появляются «Фактически перемещено» и «Комментарий склада».
      const card = await loadMovementForCard(id);
      if (card) {
        const pdf = await buildMovementPdf(card);
        await pool.query(
          `UPDATE return_movement
           SET pdf = $2, pdf_size = $3, pdf_created_at = now()
           WHERE id = $1`,
          [id, pdf, pdf.length]
        );
        movement = {
          id,
          number: card.number,
          pdf,
          facility_code: card.facility_code,
        };
      }
    } else {
      const { rows } = await pool.query(
        `SELECT r.id, r.number, r.pdf, f.code AS facility_code
         FROM return_movement r
         JOIN facility f ON f.id = r.facility_id
         WHERE r.id = $1`,
        [id]
      );
      movement = rows[0];
    }

    if (!movement || !movement.pdf) {
      throw httpError(404, 'Документ не найден');
    }

    const disposition =
      req.query.disposition === 'inline' ? 'inline' : 'attachment';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${movementFilename(movement)}"`
    );
    res.setHeader('Content-Length', movement.pdf.length);
    res.send(movement.pdf);
  } catch (error) {
    next(error);
  }
}

app.get('/api/cabinet/movements/:id/pdf', serveMovementPdf);
app.get('/api/cabinet/movements/:id.pdf', serveMovementPdf);

// Отправка сохранённого задания по почте из карточки (drawer). PDF пересобирается
// из актуальных данных, чтобы в письме были фактические количества и комментарии.
app.post('/api/cabinet/movements/:id/email', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер задания');
    }

    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw httpError(400, 'Укажите корректный адрес электронной почты');
    }
    const message =
      typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';

    const movement = await loadMovementForCard(id);
    if (!movement) {
      throw httpError(404, 'Задание не найдено');
    }

    const pdf = await buildMovementPdf(movement);
    await pool.query(
      `UPDATE return_movement
       SET pdf = $2, pdf_size = $3, pdf_created_at = now()
       WHERE id = $1`,
      [id, pdf, pdf.length]
    );

    const transport = smtpTransport();
    if (!transport) {
      res.status(503).json({
        error:
          'Отправка почты не настроена. Скачайте задание и прикрепите файл к письму.',
        code: 'SMTP_NOT_CONFIGURED',
        movement_id: id,
        number: movement.number,
        pdf_url: `/api/cabinet/movements/${id}/pdf`,
      });
      return;
    }

    try {
      await transport.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER || 'sov@localhost',
        to: email,
        subject:
          `Задание на перемещение в буферную зону № ${movement.number} · ` +
          movement.facility_code,
        text: [
          `Направляю задание на перемещение в буферную зону № ${movement.number}.`,
          `Магазин: ${movement.facility_code} · ${movement.facility_address}`,
          `Куда переместить: ${movement.target_zone}`,
          `Позиций: ${formatNumber(movement.lines.length)} · единиц: ${formatNumber(movement.total_qty)}`,
          message ? `\nКомментарий: ${message}` : '',
          '\nPDF приложен к письму.',
        ]
          .filter(Boolean)
          .join('\n'),
        attachments: [
          {
            filename: movementFilename(movement),
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      });
    } catch (error) {
      console.error('SMTP send error:', error);
      res.status(502).json({
        error:
          'Не удалось отправить письмо. Задание сохранено, PDF можно скачать.',
        code: 'SMTP_SEND_FAILED',
        movement_id: id,
        number: movement.number,
        pdf_url: `/api/cabinet/movements/${id}/pdf`,
      });
      return;
    }

    // Фактическая отправка логисту — момент, когда позиции переходят
    // в «Уточнение стока» (печать и скачивание статус не меняют).
    const batchIds = movement.lines.flatMap((line) =>
      Array.isArray(line.batch_ids) ? line.batch_ids.map(Number) : []
    );
    const client = await pool.connect();
    try {
      await markBatchesStockCheck(
        client,
        movement.facility_id,
        batchIds,
        movement.employee_name
      );
    } finally {
      client.release();
    }

    res.json({
      ok: true,
      movement_id: id,
      number: movement.number,
      email_to: email,
      pdf_url: `/api/cabinet/movements/${id}/pdf`,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Задание в буферную зону: magic link, публичная страница и проверка агентом
// ---------------------------------------------------------------------------
function bufferTaskUrl(token) {
  const base = (process.env.APP_BASE_URL || '').replace(/\/+$/, '');
  return `${base}/buffer-task/${token}`;
}

const BUFFER_TASK_COLUMNS = `
  rm.id, rm.number, rm.created_at, rm.token, rm.task_status, rm.expires_at,
  rm.completed_at, rm.audit_at, rm.ai_summary, rm.has_discrepancies,
  rm.requires_manual_check, rm.total_sku, rm.total_qty,
  rm.facility_id,
  rm.assigned_staff_name, rm.assigned_at, rm.completed_manually,
  f.code AS facility_code, f.name AS facility_name, f.address AS facility_address
`;

async function findMovementByToken(token) {
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT ${BUFFER_TASK_COLUMNS}
     FROM return_movement rm
     JOIN facility f ON f.id = rm.facility_id
     WHERE rm.token = $1`,
    [token]
  );
  return rows[0] || null;
}

// Разбивка позиций задания по поставщикам, сгруппированная по item_id.
async function loadMovementSuppliers(queryable, movementId) {
  const { rows } = await queryable.query(
    `SELECT
       id AS supplier_item_id, item_id, supplier_id, supplier_name,
       supply_numbers, batch_ids, plan_qty, actual_qty, comment, verified_qty,
       fact_buffer_qty, fact_markdown_qty, markdown_reason
     FROM return_movement_item_supplier
     WHERE movement_id = $1
     ORDER BY plan_qty DESC, supplier_name`,
    [movementId]
  );

  const byItem = new Map();
  for (const row of rows) {
    const key = String(row.item_id);
    if (!byItem.has(key)) byItem.set(key, []);
    byItem.get(key).push({
      supplier_item_id: row.supplier_item_id,
      supplier_id: row.supplier_id,
      name: row.supplier_name,
      supply_numbers: row.supply_numbers || '',
      batch_ids: Array.isArray(row.batch_ids) ? row.batch_ids : [],
      planned_qty: Number(row.plan_qty) || 0,
      actual_qty:
        row.actual_qty === null ? null : Number(row.actual_qty),
      comment: row.comment || '',
      verified_qty:
        row.verified_qty === null ? null : Number(row.verified_qty),
      fact_buffer_qty:
        row.fact_buffer_qty === null ? null : Number(row.fact_buffer_qty),
      fact_markdown_qty:
        row.fact_markdown_qty === null ? null : Number(row.fact_markdown_qty),
      markdown_reason: row.markdown_reason || '',
    });
  }
  return byItem;
}

async function loadBufferTaskItems(movementId) {
  const [itemsResult, suppliersByItem] = await Promise.all([
    pool.query(
      `SELECT
         id AS item_id, line_no, location_code, location_name, sku, barcode,
         product_name, plan_qty, batch_ids, warehouse_actual_qty,
         warehouse_comment, verified_qty, fact_buffer_qty, fact_markdown_qty,
         markdown_reason, discrepancy_reason, ai_note, decoded_comment,
         requires_manual_check
       FROM return_movement_item
       WHERE movement_id = $1
       ORDER BY line_no`,
      [movementId]
    ),
    loadMovementSuppliers(pool, movementId),
  ]);

  return itemsResult.rows.map((row) => ({
    ...row,
    suppliers: suppliersByItem.get(String(row.item_id)) || [],
  }));
}

function bufferItemView(row) {
  const batchIds = Array.isArray(row.batch_ids)
    ? row.batch_ids.map((id) => Number(id))
    : [];
  const suppliers = (Array.isArray(row.suppliers) ? row.suppliers : []).map(
    (supplier) => ({
      ...supplier,
      plan_clean: planCleanRow(row, supplier),
    })
  );
  const planClean = suppliers.length
    ? suppliers.every((supplier) => supplier.plan_clean)
    : planCleanRow(row, null);
  return {
    item_id: row.item_id,
    batch_id: batchIds.length ? batchIds[0] : null,
    batch_ids: batchIds,
    sku: row.sku,
    barcode: row.barcode,
    name: row.product_name,
    location_code: row.location_code || '',
    location: row.location_name,
    planned_qty: Number(row.plan_qty) || 0,
    actual_qty:
      row.warehouse_actual_qty === null ? null : Number(row.warehouse_actual_qty),
    comment: row.warehouse_comment || '',
    verified_qty: row.verified_qty === null ? null : Number(row.verified_qty),
    fact_buffer_qty:
      row.fact_buffer_qty === null ? null : Number(row.fact_buffer_qty),
    fact_markdown_qty:
      row.fact_markdown_qty === null ? null : Number(row.fact_markdown_qty),
    markdown_reason: row.markdown_reason || '',
    discrepancy_reason: row.discrepancy_reason || null,
    discrepancy_label: row.discrepancy_reason
      ? reasonLabel(row.discrepancy_reason)
      : null,
    ai_note: row.ai_note || null,
    decoded_comment: row.decoded_comment || null,
    requires_manual_check: Boolean(row.requires_manual_check),
    plan_clean: planClean,
    suppliers,
  };
}

// Разбор фактического количества из строки запроса. Поддерживает новый формат
// (fact_buffer_qty / fact_markdown_qty) и старый (actual_qty / qty): старое
// количество трактуем как буфер возврата (Б-02), уценки не было.
function readFactQty(raw, bufferKey, fallbackKeys, label, defaultValue) {
  let found = false;
  let value;
  if (raw && raw[bufferKey] !== undefined && raw[bufferKey] !== null) {
    value = raw[bufferKey];
    found = true;
  } else if (Array.isArray(fallbackKeys)) {
    for (const key of fallbackKeys) {
      if (raw && raw[key] !== undefined && raw[key] !== null) {
        value = raw[key];
        found = true;
        break;
      }
    }
  }
  if (!found) {
    if (defaultValue !== undefined) return defaultValue;
    throw httpError(400, `${label} должно быть целым неотрицательным`);
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw httpError(400, `${label} должно быть целым неотрицательным`);
  }
  return number;
}

function readFactText(raw, key) {
  return raw && typeof raw[key] === 'string'
    ? raw[key].trim().slice(0, 2000)
    : '';
}

// Проверки строки задания: любое расхождение факта с планом (и излишек,
// и недостача), а также уценка (У-01 > 0) требуют комментария склада.
// Отдельного поля «Причина уценки» больше нет.
function assertFactLine(label, planQty, buffer, markdown, comment) {
  const mismatch = buffer + markdown !== planQty;
  if ((mismatch || markdown > 0) && !comment) {
    throw httpError(
      400,
      `Заполните комментарий склада по позиции ${label}: ` +
        'факт не совпадает с планом или есть уценка',
      'COMMENT_REQUIRED'
    );
  }
}

// Сохраняет фактические данные логиста по позициям задания (общий сценарий для
// публичной ссылки и ручного завершения в кабинете). По каждой позиции
// фиксируются два факта: в буфер возврата (Б-02) и в зону уценки (У-01), а для
// уценки — причина. Если у позиции есть разбивка по поставщикам, факты
// принимаются по каждой строке поставщика, а итог позиции считается суммой.
async function saveMovementActuals(client, movementId, rawItems) {
  const [itemsResult, suppliersByItem] = await Promise.all([
    client.query(
      `SELECT id, product_name, plan_qty
       FROM return_movement_item
       WHERE movement_id = $1`,
      [movementId]
    ),
    loadMovementSuppliers(client, movementId),
  ]);
  const validIds = new Set(itemsResult.rows.map((row) => String(row.id)));
  const itemById = new Map(
    itemsResult.rows.map((row) => [String(row.id), row])
  );

  for (const raw of rawItems) {
    const itemId = parseId(raw && raw.item_id);
    if (!itemId || !validIds.has(String(itemId))) {
      throw httpError(400, 'В задании нет такой позиции');
    }

    const itemRow = itemById.get(String(itemId)) || {};
    const productName = itemRow.product_name || 'позиция';
    const planQty = Number(itemRow.plan_qty) || 0;
    const supplierRows = suppliersByItem.get(String(itemId)) || [];

    if (!supplierRows.length) {
      // Задание создано до появления разбивки: работаем по строке целиком.
      const buffer = readFactQty(
        raw,
        'fact_buffer_qty',
        ['actual_qty', 'qty'],
        'Фактическое количество'
      );
      const markdown = readFactQty(
        raw,
        'fact_markdown_qty',
        [],
        'Количество в уценку',
        0
      );
      const comment = readFactText(raw, 'comment');
      assertFactLine(
        `«${productName}»`,
        planQty,
        buffer,
        markdown,
        comment
      );

      await client.query(
        `UPDATE return_movement_item
         SET warehouse_actual_qty = $2,
             fact_buffer_qty = $3,
             fact_markdown_qty = $4,
             markdown_reason = NULLIF($5, ''),
             warehouse_comment = NULLIF($6, ''),
             verified_qty = $3
         WHERE id = $1 AND movement_id = $7`,
        [
          itemId,
          buffer + markdown,
          buffer,
          markdown,
          // Для совместимости храним комментарий склада в markdown_reason.
          comment,
          comment,
          movementId,
        ]
      );
      continue;
    }

    const rawSuppliers = Array.isArray(raw.suppliers) ? raw.suppliers : [];
    const provided = new Map();
    for (const entry of rawSuppliers) {
      const supplierItemId = parseId(entry && entry.supplier_item_id);
      if (!supplierItemId) continue;
      provided.set(String(supplierItemId), entry);
    }

    // Обратная совместимость: старый клиент прислал один итог по позиции,
    // а поставщик в ней один — относим количество к нему.
    if (!provided.size && supplierRows.length === 1) {
      const legacyQty = Number(raw && (raw.actual_qty ?? raw.qty));
      if (Number.isInteger(legacyQty) && legacyQty >= 0) {
        provided.set(String(supplierRows[0].supplier_item_id), {
          actual_qty: legacyQty,
          comment: '',
        });
      }
    }

    const knownSupplierIds = new Set(
      supplierRows.map((supplier) => String(supplier.supplier_item_id))
    );
    for (const key of provided.keys()) {
      if (!knownSupplierIds.has(key)) {
        throw httpError(400, 'В задании нет такого поставщика');
      }
    }

    let totalBuffer = 0;
    let totalMarkdown = 0;
    const reasons = [];
    const supplierComments = [];

    for (const supplier of supplierRows) {
      const entry = provided.get(String(supplier.supplier_item_id));
      if (!entry) {
        throw httpError(
          400,
          'Заполните фактическое количество по каждому поставщику'
        );
      }

      const label = `«${productName}» (${supplier.name})`;
      const buffer = readFactQty(
        entry,
        'fact_buffer_qty',
        ['actual_qty', 'qty'],
        'Фактическое количество'
      );
      const markdown = readFactQty(
        entry,
        'fact_markdown_qty',
        [],
        'Количество в уценку',
        0
      );
      const comment = readFactText(entry, 'comment');

      const supplierPlan = Number(supplier.planned_qty) || 0;
      assertFactLine(label, supplierPlan, buffer, markdown, comment);

      await client.query(
        `UPDATE return_movement_item_supplier
         SET actual_qty = $2,
             fact_buffer_qty = $3,
             fact_markdown_qty = $4,
             markdown_reason = NULLIF($5, ''),
             comment = NULLIF($6, ''),
             verified_qty = $3
         WHERE id = $1 AND item_id = $7 AND movement_id = $8`,
        [
          supplier.supplier_item_id,
          buffer + markdown,
          buffer,
          markdown,
          // Для совместимости храним комментарий склада в markdown_reason.
          comment,
          comment,
          itemId,
          movementId,
        ]
      );

      totalBuffer += buffer;
      totalMarkdown += markdown;
      if (comment) {
        if (!reasons.includes(comment)) reasons.push(comment);
        supplierComments.push(`${supplier.name}: ${comment}`);
      }
    }

    const itemComment =
      typeof raw.comment === 'string' && raw.comment.trim()
        ? raw.comment.trim().slice(0, 2000)
        : supplierComments.join('; ').slice(0, 2000);

    await client.query(
      `UPDATE return_movement_item
       SET warehouse_actual_qty = $2,
           fact_buffer_qty = $3,
           fact_markdown_qty = $4,
           markdown_reason = NULLIF($5, ''),
           warehouse_comment = NULLIF($6, ''),
           verified_qty = $3
       WHERE id = $1 AND movement_id = $7`,
      [
        itemId,
        totalBuffer + totalMarkdown,
        totalBuffer,
        totalMarkdown,
        reasons.join('; ').slice(0, 2000),
        itemComment,
        movementId,
      ]
    );
  }
}

// Полный снимок задания для карточки кабинета и для пересборки PDF.
async function loadMovementForCard(movementId) {
  const { rows } = await pool.query(
    `SELECT
       rm.id, rm.number, rm.created_at, rm.employee_name, rm.basis,
       rm.target_zone, rm.total_sku, rm.total_qty, rm.display_qty,
       rm.warnings, rm.token, rm.task_status, rm.expires_at,
       rm.completed_at, rm.audit_at, rm.confirmed_at, rm.ai_summary,
       rm.has_discrepancies, rm.requires_manual_check,
       rm.facility_id,
       rm.assigned_staff_name, rm.assigned_at, rm.completed_manually,
       f.code AS facility_code, f.name AS facility_name,
       f.address AS facility_address
     FROM return_movement rm
     JOIN facility f ON f.id = rm.facility_id
     WHERE rm.id = $1`,
    [movementId]
  );
  const movement = rows[0];
  if (!movement) return null;

  const [linesResult, suppliersByItem] = await Promise.all([
    pool.query(
      `SELECT
         id AS item_id, line_no, location_code, location_name, zone_type,
         sku, barcode, product_name, batch_ids, batch_numbers,
         plan_qty, is_display, note,
         warehouse_actual_qty, warehouse_comment, verified_qty,
         fact_buffer_qty, fact_markdown_qty, markdown_reason,
         discrepancy_reason, ai_note, decoded_comment, requires_manual_check
       FROM return_movement_item
       WHERE movement_id = $1
       ORDER BY line_no`,
      [movementId]
    ),
    loadMovementSuppliers(pool, movementId),
  ]);
  const lines = linesResult.rows;

  movement.warnings = Array.isArray(movement.warnings) ? movement.warnings : [];
  movement.lines = lines.map((line) => ({
    ...line,
    plan_qty: Number(line.plan_qty) || 0,
    warehouse_actual_qty:
      line.warehouse_actual_qty === null
        ? null
        : Number(line.warehouse_actual_qty),
    verified_qty:
      line.verified_qty === null ? null : Number(line.verified_qty),
    suppliers: suppliersByItem.get(String(line.item_id)) || [],
  }));

  // Статусы и подтверждённые остатки партий нужны карточке для быстрых
  // решений по строкам «Ожидает подтверждения».
  const { stats } = await loadMovementBatchStats(pool, movementId);
  const batchIds = [...stats.keys()];
  if (batchIds.length) {
    const { rows: batchRows } = await pool.query(
      `SELECT b.id, b.qty_received, b.qty_available,
              bs.status, bc.qty_counted, bc.employee_confirmed
       FROM stock_batch b
       LEFT JOIN batch_status bs ON bs.batch_id = b.id
       LEFT JOIN batch_count bc ON bc.batch_id = b.id
       WHERE b.id = ANY($1::bigint[])
       ORDER BY b.id`,
      [batchIds]
    );
    movement.batchMeta = batchRows.map((row) => {
      const stat = stats.get(Number(row.id));
      return {
        batch_id: Number(row.id),
        status: row.status || null,
        status_label: row.status ? statusLabel(row.status) : null,
        qty_received: Number(row.qty_received) || 0,
        qty_available: Number(row.qty_available) || 0,
        qty_counted:
          row.qty_counted === null ? null : Number(row.qty_counted),
        employee_confirmed: Boolean(row.employee_confirmed),
        total_planned_qty: stat ? stat.totalPlannedQty : 0,
        total_actual_qty: stat ? stat.totalActualQty : 0,
        total_verified_qty: stat ? stat.totalVerifiedQty : 0,
        qty_to_return: batchReturnableQty(stat),
      };
    });
  } else {
    movement.batchMeta = [];
  }

  return movement;
}

// Резюме собираем из структурированных данных проверки, а не из свободного
// текста агента. Сохранённый ai_summary остаётся запасным вариантом для
// старых заданий без загруженных позиций.
function resolveMovementAiSummary(movement, items) {
  if (movement.audit_at && Array.isArray(items) && items.length) {
    const built = buildMovementAiSummary(items);
    if (built) {
      return { text: built.text, has_discrepancies: built.has_discrepancies };
    }
  }
  return {
    text: movement.ai_summary || null,
    has_discrepancies: Boolean(movement.has_discrepancies),
  };
}

function movementCardView(movement) {
  const ai = resolveMovementAiSummary(movement, movement.lines);
  return {
    id: movement.id,
    number: movement.number,
    title: `Задание на перемещение в буферную зону № ${movement.number}`,
    store_name: movement.facility_name || movement.facility_code,
    store_code: movement.facility_code,
    store_address: movement.facility_address || '',
    employee_name: CABINET_EMPLOYEE,
    created_at: movement.created_at,
    due_at: movementDueAt(movement.created_at),
    operation: OPERATION_TITLE,
    priority: OPERATION_PRIORITY,
    status: movement.task_status,
    expires_at: movement.expires_at,
    completed_at: movement.completed_at,
    confirmed_at: movement.confirmed_at || null,
    audited: Boolean(movement.audit_at),
    audit_at: movement.audit_at,
    link_url: movement.token ? bufferTaskUrl(movement.token) : null,
    has_discrepancies: ai.has_discrepancies,
    requires_manual_check: Boolean(movement.requires_manual_check),
    ai_summary: ai.text,
    assigned_staff_name: TASK_EXECUTOR,
    assigned_at: movement.assigned_at || null,
    completed_manually: Boolean(movement.completed_manually),
  };
}

function bufferTaskView(movement, items) {
  const ai = resolveMovementAiSummary(movement, items);
  return {
    id: movement.id,
    number: movement.number,
    store_name: movement.facility_name || movement.facility_code,
    store_code: movement.facility_code,
    store_address: movement.facility_address || '',
    created_at: movement.created_at,
    due_at: movementDueAt(movement.created_at),
    operation: OPERATION_TITLE,
    priority: OPERATION_PRIORITY,
    status: movement.task_status,
    expires_at: movement.expires_at,
    completed_at: movement.completed_at,
    read_only: movement.task_status !== 'pending',
    expired: movement.task_status === 'expired',
    link_url: movement.token ? bufferTaskUrl(movement.token) : null,
    audited: Boolean(movement.audit_at),
    audit_at: movement.audit_at,
    has_discrepancies: ai.has_discrepancies,
    requires_manual_check: Boolean(movement.requires_manual_check),
    ai_summary: ai.text,
    assigned_staff_name: TASK_EXECUTOR,
  };
}

// Маркируем просроченные ссылки и сообщаем вызывающему, что она недействительна.
async function assertBufferTaskUsable(movement) {
  if (movement.task_status === 'expired') {
    throw httpError(410, 'Срок действия ссылки истёк', 'LINK_EXPIRED');
  }
  if (
    movement.task_status === 'pending' &&
    movement.expires_at &&
    new Date(movement.expires_at).getTime() < Date.now()
  ) {
    await pool.query(
      `UPDATE return_movement
       SET task_status = 'expired'
       WHERE id = $1 AND task_status = 'pending'`,
      [movement.id]
    );
    throw httpError(410, 'Срок действия ссылки истёк', 'LINK_EXPIRED');
  }
}

// Исходящее задание для агента: собираем снимок из БД после сабмита логиста.
async function loadMovementForDispatch(movementId) {
  const { rows } = await pool.query(
    `SELECT
       rm.id, rm.number, rm.facility_id,
       f.code AS facility_code, f.name AS facility_name,
       f.address AS facility_address,
       '' AS mtz_email
     FROM return_movement rm
     JOIN facility f ON f.id = rm.facility_id
     WHERE rm.id = $1`,
    [movementId]
  );
  const movement = rows[0];
  if (!movement) return null;

  const [linesResult, suppliersByItem] = await Promise.all([
    pool.query(
      `SELECT id, sku, barcode, product_name, plan_qty, location_code,
              location_name, warehouse_actual_qty, warehouse_comment, note,
              fact_buffer_qty, fact_markdown_qty, markdown_reason
       FROM return_movement_item
       WHERE movement_id = $1
       ORDER BY line_no`,
      [movementId]
    ),
    loadMovementSuppliers(pool, movementId),
  ]);
  movement.lines = linesResult.rows.map((line) => ({
    ...line,
    suppliers: suppliersByItem.get(String(line.id)) || [],
  }));
  return movement;
}

// Отправка агенту не блокирует ответ логисту: ошибки только логируются.
function dispatchBufferMovement(movementId) {
  loadMovementForDispatch(movementId)
    .then((movement) => {
      if (movement) return bufferAgent.dispatchTaskForAudit(movement);
      return null;
    })
    .catch((error) => {
      console.error('[buffer-agent] ошибка отправки задания', error);
    });
}

// Отправка magic link логисту с общую почту смены магазина.
app.post('/api/cabinet/movement/magic-link', async (req, res, next) => {
  try {
    const body = req.body || {};
    const { movement } = await createMovement(body, {
      markStockCheck: true,
      createLink: true,
    });
    const url = bufferTaskUrl(movement.token);

    const transport = smtpTransport();
    let emailSent = false;
    let emailError = null;

    if (transport) {
      try {
        await transport.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER || 'sov@localhost',
          to: BUFFER_LINK_EMAIL,
          subject:
            `Задание на перемещение в буферную зону № ${movement.number} · ` +
            movement.facility_code,
          text: [
            `Здравствуйте!`,
            '',
            `Сформировано задание на перемещение в буферную зону ` +
            `№ ${movement.number}.`,
            `Магазин: ${movement.facility_code} · ${movement.facility_address}`,
            `Куда переместить: ${movement.target_zone}`,
            `Позиций: ${formatNumber(movement.lines.length)} · ` +
            `единиц: ${formatNumber(movement.total_qty)}`,
            '',
            'Внесите фактическое количество по ссылке:',
            url,
            '',
            `Ссылка действует до ${formatDateTime(movement.expires_at)}.`,
          ].join('\n'),
        });
        emailSent = true;
      } catch (error) {
        emailError = error.message;
        console.error('SMTP magic-link send error:', error);
      }
    } else {
      emailError = 'SMTP_NOT_CONFIGURED';
    }

    res.json({
      ok: true,
      movement_id: movement.id,
      number: movement.number,
      token: movement.token,
      url,
      expires_at: movement.expires_at,
      email_to: BUFFER_LINK_EMAIL,
      email_sent: emailSent,
      email_error: emailError,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/public/buffer-tasks/:token', async (req, res, next) => {
  try {
    const token = String(req.params.token || '');
    const movement = await findMovementByToken(token);
    if (!movement) {
      throw httpError(404, 'Задание не найдено');
    }

    await assertBufferTaskUsable(movement);

    // Выбора сотрудника больше нет: активное задание сразу закрепляем за
    // fixed-исполнителем, если оно ещё ни за кем не закреплено.
    if (movement.task_status === 'pending' && !movement.assigned_staff_name) {
      await pool.query(
        `UPDATE return_movement
         SET assigned_staff_name = $2, assigned_at = now()
         WHERE id = $1 AND assigned_staff_name IS NULL`,
        [movement.id, TASK_EXECUTOR]
      );
      movement.assigned_staff_name = TASK_EXECUTOR;
      movement.assigned_at = new Date();
    }

    const rows = await loadBufferTaskItems(movement.id);
    res.json({
      task: bufferTaskView(movement, rows),
      items: rows.map(bufferItemView),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/public/buffer-tasks/:token/submit', async (req, res, next) => {
  try {
    const token = String(req.params.token || '');
    const body = req.body || {};
    const movement = await findMovementByToken(token);
    if (!movement) {
      throw httpError(404, 'Задание не найдено');
    }

    if (movement.task_status === 'completed') {
      throw httpError(409, 'Задание уже обработано', 'ALREADY_COMPLETED');
    }
    await assertBufferTaskUsable(movement);

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) {
      throw httpError(400, 'Не переданы позиции задания');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: lockedRows } = await client.query(
        `SELECT rm.id, rm.task_status, rm.completed_at, rm.expires_at,
                rm.facility_id, rm.assigned_staff_name
         FROM return_movement rm
         WHERE rm.id = $1
         FOR UPDATE OF rm`,
        [movement.id]
      );
      const locked = lockedRows[0];
      if (!locked) {
        throw httpError(404, 'Задание не найдено');
      }
      if (locked.completed_at || locked.task_status === 'completed') {
        throw httpError(409, 'Задание уже обработано', 'ALREADY_COMPLETED');
      }

      await saveMovementActuals(client, movement.id, rawItems);

      // Факты логиста сразу раскладываем по партиям: подтверждённое количество
      // к возврату (Б-02) попадает в batch_count, а партия получает статус
      // «ожидает отправки» или «ожидает подтверждения» (излишек/ноль).
      const { stats } = await loadMovementBatchStats(client, movement.id);
      const statusByBatch = computeMovementBatchStatuses(stats);
      await applyMovementBatchStatuses(
        client,
        stats,
        statusByBatch,
        locked.facility_id,
        TASK_EXECUTOR
      );
      await syncMovementBatchCounts(
        client,
        stats,
        TASK_EXECUTOR,
        locked.facility_id
      );

      await client.query(
        `UPDATE return_movement
         SET task_status = 'completed', completed_at = now(),
             assigned_staff_name = COALESCE(assigned_staff_name, $2),
             assigned_at = COALESCE(assigned_at, now())
         WHERE id = $1`,
        [movement.id, TASK_EXECUTOR]
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    // Не блокируем ответ: отправляем задание агенту в фоне.
    dispatchBufferMovement(movement.id);

    res.json({
      ok: true,
      movement_id: movement.id,
      number: movement.number,
    });
  } catch (error) {
    next(error);
  }
});

// Входящий callback от агента. Заголовок X-Webhook-Secret без учёта регистра
// имени: Express приводит имена к нижнему регистру.
app.post('/api/integrations/buffer-audit/callback', async (req, res, next) => {
  try {
    const expected = process.env.BUFFER_AGENT_SECRET || '';
    const provided = req.headers['x-webhook-secret'];

    if (!expected || !safeEqual(provided, expected)) {
      throw httpError(401, 'Неверный секрет вебхука', 'INVALID_SECRET');
    }

    const result = await bufferAgent.handleAuditCallback(req.body || {});
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Список заданий в буфер для кабинета МТЗ.
app.get('/api/cabinet/buffer-tasks', async (req, res, next) => {
  try {
    const facility = parseId(req.query.facility);
    if (!facility) {
      throw httpError(400, 'Не указан магазин');
    }

    const { rows: tasks } = await pool.query(
      `SELECT ${BUFFER_TASK_COLUMNS}
       FROM return_movement rm
       JOIN facility f ON f.id = rm.facility_id
       WHERE rm.facility_id = $1
         AND rm.token IS NOT NULL
         AND rm.created_at > now() - interval '30 days'
       ORDER BY rm.created_at DESC
       LIMIT 20`,
      [facility]
    );

    const ids = tasks.map((task) => task.id);
    const itemsByMovement = new Map();

    if (ids.length) {
      const { rows: items } = await pool.query(
        `SELECT
           id AS item_id, movement_id, line_no, sku, barcode, product_name,
           plan_qty, warehouse_actual_qty, warehouse_comment, verified_qty,
           fact_buffer_qty, fact_markdown_qty, markdown_reason,
           discrepancy_reason, ai_note, requires_manual_check
         FROM return_movement_item
         WHERE movement_id = ANY($1::bigint[])
         ORDER BY line_no`,
        [ids]
      );
      for (const row of items) {
        const key = String(row.movement_id);
        if (!itemsByMovement.has(key)) itemsByMovement.set(key, []);
        itemsByMovement.get(key).push(bufferItemView(row));
      }
    }

    res.json({
      tasks: tasks.map((task) => {
        const items = itemsByMovement.get(String(task.id)) || [];
        return {
          ...bufferTaskView(task, items),
          items,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// Карточка задания на перемещение в буферную зону (выдвижная панель кабинета).
app.get('/api/cabinet/movements/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер задания');
    }

    const movement = await loadMovementForCard(id);
    if (!movement) {
      throw httpError(404, 'Задание не найдено');
    }

    res.json({
      movement: movementCardView(movement),
      items: movement.lines.map(bufferItemView),
      batches: movement.batchMeta || [],
    });
  } catch (error) {
    next(error);
  }
});

// Ручное завершение подсчёта из кабинета: сценарий задания, отправленного
// почтой или распечатанного (без одноразовой ссылки).
app.post('/api/cabinet/movements/:id/complete', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер задания');
    }

    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) {
      throw httpError(400, 'Не переданы позиции задания');
    }

    // Уточнённое сотрудником количество к возврату по конкретным партиям.
    // Если оно передано, партия сразу уходит в awaiting_submission, и
    // повторное подтверждение расхождения в карточке не требуется.
    const rawBatches = Array.isArray(body.batches) ? body.batches : [];
    const batchOverrides = new Map();
    for (const raw of rawBatches) {
      const batchId = parseId(raw && raw.batch_id);
      if (!batchId) continue;
      const qty = Number(raw && (raw.qty_counted ?? raw.qty));
      if (!Number.isInteger(qty) || qty < 0) {
        throw httpError(
          400,
          'Количество к возврату должно быть целым неотрицательным'
        );
      }
      if (
        raw.comment !== undefined &&
        raw.comment !== null &&
        typeof raw.comment !== 'string'
      ) {
        throw httpError(400, 'Комментарий сотрудника должен быть текстом');
      }
      const comment =
        typeof raw.comment === 'string' ? raw.comment.trim().slice(0, 2000) : '';
      batchOverrides.set(batchId, { qty, comment });
    }

    const client = await pool.connect();
    let number = null;
    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `SELECT id, number, facility_id, employee_name, task_status, completed_at
         FROM return_movement
         WHERE id = $1
         FOR UPDATE`,
        [id]
      );
      const movement = rows[0];
      if (!movement) {
        throw httpError(404, 'Задание не найдено');
      }
      if (movement.completed_at || movement.task_status === 'completed') {
        throw httpError(409, 'Задание уже завершено', 'ALREADY_COMPLETED');
      }

      await saveMovementActuals(client, id, rawItems);

      // Считаем итоги по каждой партии через все места хранения задания.
      // Ручное подтверждение нужно только при излишке, нулевом остатке или
      // сомнении ИИ; обычная недостача сразу уходит в ожидание отправки.
      const { stats } = await loadMovementBatchStats(client, id);
      const statusByBatch = computeMovementBatchStatuses(stats);

      // Исполнитель задания фиксирован: Сидоров С.С.
      const updatedBy = TASK_EXECUTOR;

      await applyMovementBatchStatuses(
        client,
        stats,
        statusByBatch,
        movement.facility_id,
        updatedBy
      );
      await syncMovementBatchCounts(
        client,
        stats,
        updatedBy,
        movement.facility_id
      );

      // Уточнённое сотрудником количество к возврату применяем поверх
      // автоматического расчёта: партия уходит в awaiting_submission.
      if (batchOverrides.size) {
        const overrides = [];
        for (const [batchId, value] of batchOverrides) {
          if (!stats.has(Number(batchId))) {
            throw httpError(400, 'Партия не входит в это задание');
          }
          overrides.push({ batchId, qty: value.qty, comment: value.comment });
        }
        await applyMovementBatchOverrides(
          client,
          movement.facility_id,
          cabinetEmployeeName(body),
          overrides,
          stats
        );
      }

      await client.query(
        `UPDATE return_movement
         SET task_status = 'completed', completed_at = now(),
             completed_manually = TRUE,
             assigned_staff_name = COALESCE(assigned_staff_name, $2),
             assigned_at = COALESCE(assigned_at, now()),
             confirmed_at = CASE
               WHEN $3 THEN now()
               ELSE confirmed_at
             END
         WHERE id = $1`,
        [id, TASK_EXECUTOR, batchOverrides.size > 0]
      );
      number = movement.number;

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    res.json({ ok: true, movement_id: id, number });
  } catch (error) {
    next(error);
  }
});

// Быстрое решение сотрудника по партии, ожидающей подтверждения:
// принять факт, оставить план или указать своё количество. Значение
// записывается в batch_count, партия уходит в awaiting_submission.
app.post(
  '/api/cabinet/movements/:id/batches/:batchId/confirm',
  async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const batchId = parseId(req.params.batchId);
      if (!id || !batchId) {
        throw httpError(400, 'Некорректный номер задания или партии');
      }

      const body = req.body || {};
      const mode = String(body.mode || 'actual');
      if (!['actual', 'planned', 'custom'].includes(mode)) {
        throw httpError(400, 'Неизвестный режим подтверждения');
      }

      const client = await pool.connect();
      let result;
      try {
        await client.query('BEGIN');

        const { rows: movementRows } = await client.query(
          `SELECT id, number, facility_id, employee_name, task_status
           FROM return_movement
           WHERE id = $1
           FOR UPDATE`,
          [id]
        );
        const movement = movementRows[0];
        if (!movement) {
          throw httpError(404, 'Задание не найдено');
        }

        const { stats } = await loadMovementBatchStats(client, id);
        const stat = stats.get(Number(batchId));
        if (!stat) {
          throw httpError(400, 'Партия не входит в это задание');
        }

        const { rows: batchRows } = await client.query(
          `SELECT id, facility_id, qty_received
           FROM stock_batch
           WHERE id = $1`,
          [batchId]
        );
        const batch = batchRows[0];
        if (!batch || Number(batch.facility_id) !== Number(movement.facility_id)) {
          throw httpError(400, 'Партия не относится к магазину задания');
        }

        let qty;
        if (mode === 'actual') {
          // «Принять факт» — количество к возврату по Б-02 (при проверке ИИ —
          // подтверждённое), а не весь найденный объём вместе с уценкой.
          qty = batchReturnableQty(stat);
        } else if (mode === 'planned') {
          qty = stat.totalPlannedQty;
        } else {
          qty = Number(body.qty);
          if (!Number.isInteger(qty) || qty < 0) {
            throw httpError(
              400,
              'Количество должно быть целым неотрицательным'
            );
          }
        }

        // Количество к возврату не может превышать плановый остаток партии.
        const plannedQty = Math.max(0, Math.trunc(Number(stat.totalPlannedQty) || 0));
        const qtyCounted = Math.min(Math.max(Math.trunc(qty), 0), plannedQty);

        if (
          body.comment !== undefined &&
          body.comment !== null &&
          typeof body.comment !== 'string'
        ) {
          throw httpError(400, 'Комментарий сотрудника должен быть текстом');
        }
        const comment =
          typeof body.comment === 'string'
            ? body.comment.trim().slice(0, 2000)
            : '';

        const updatedBy = cabinetEmployeeName(body);

        await client.query(
          `INSERT INTO batch_count
             (batch_id, facility_id, qty_counted, qty_buffer, counted_by,
              employee_confirmed, comment)
           VALUES ($1, $2, $3, $3, $4, true, NULLIF($5, ''))
           ON CONFLICT (batch_id) DO UPDATE SET
             facility_id = EXCLUDED.facility_id,
             qty_counted = EXCLUDED.qty_counted,
             qty_buffer = EXCLUDED.qty_buffer,
             counted_by = EXCLUDED.counted_by,
             employee_confirmed = true,
             comment = EXCLUDED.comment,
             counted_at = now()`,
          [batchId, movement.facility_id, qtyCounted, updatedBy, comment]
        );

        await client.query(
          `INSERT INTO batch_status
             (batch_id, facility_id, status, updated_by)
           VALUES ($1, $2, 'awaiting_submission', $3)
           ON CONFLICT (batch_id) DO UPDATE SET
             facility_id = EXCLUDED.facility_id,
             status = EXCLUDED.status,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [batchId, movement.facility_id, updatedBy]
        );

        // Фиксируем момент подтверждения расхождения и исполнителя задания.
        await client.query(
          `UPDATE return_movement
           SET confirmed_at = now(),
               assigned_staff_name = COALESCE(assigned_staff_name, $2),
               assigned_at = COALESCE(assigned_at, now())
           WHERE id = $1`,
          [id, TASK_EXECUTOR]
        );

        await client.query('COMMIT');
        result = {
          ok: true,
          movement_id: id,
          batch_id: batchId,
          qty_counted: qtyCounted,
          status: 'awaiting_submission',
          status_label: statusLabel('awaiting_submission'),
        };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

// Повторная отправка завершённого задания на проверку агенту: пригодится,
// когда вебхук подключили позже или первый вызов не дошёл.
app.post('/api/cabinet/movements/:id/recheck', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер задания');
    }

    const { rows } = await pool.query(
      `SELECT id, number, completed_at, audit_at, completed_manually
       FROM return_movement
       WHERE id = $1`,
      [id]
    );
    const movement = rows[0];
    if (!movement) {
      throw httpError(404, 'Задание не найдено');
    }
    if (movement.completed_manually) {
      throw httpError(
        400,
        'Задание подсчитано вручную — проверка ИИ-контролёром не предусмотрена',
        'MANUAL_COMPLETION'
      );
    }
    if (!movement.completed_at) {
      throw httpError(409, 'Сначала завершите подсчёт', 'NOT_COMPLETED');
    }
    if (movement.audit_at) {
      throw httpError(409, 'Проверка уже выполнена', 'ALREADY_AUDITED');
    }
    if (!(process.env.BUFFER_AGENT_WEBHOOK_URL || '').trim()) {
      throw httpError(503, 'ИИ-агент не подключён', 'AGENT_NOT_CONFIGURED');
    }

    dispatchBufferMovement(id);

    res.json({ ok: true, movement_id: id, number: movement.number });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Соглашения о возврате: выдача сохранённого PDF
// ---------------------------------------------------------------------------
async function serveAgreementPdf(req, res, next) {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер соглашения');
    }

    const supplierId = parseId(req.query.supplier_id);
    const facilityId = parseId(req.query.facility);

    if (!supplierId && !facilityId) {
      throw httpError(400, 'Не указан контекст доступа к соглашению');
    }

    const { rows } = await pool.query(
      `SELECT
         a.id,
         a.number,
         a.supplier_id,
         a.shipping_facility_id,
         a.file_path,
         EXISTS (
           SELECT 1
           FROM supplier_return_request_item i
           JOIN supplier_return_request r ON r.id = i.request_id
           WHERE i.agreement_id = a.id
             AND r.facility_id = $2::bigint
         ) AS store_participates
       FROM return_agreements a
       WHERE a.id = $1`,
      [id, facilityId]
    );

    const agreement = rows[0];
    if (!agreement) {
      throw httpError(404, 'Соглашение не найдено');
    }

    const access = checkAgreementAccess(agreement, { supplierId, facilityId });
    if (!access.ok) {
      throw httpError(access.status, access.message);
    }

    const absolutePath = path.join(agreementsDir(), agreement.file_path);
    let pdf;
    try {
      pdf = await fs.promises.readFile(absolutePath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw httpError(404, 'Файл соглашения не найден');
      }
      throw error;
    }

    const disposition =
      req.query.disposition === 'inline' ? 'inline' : 'attachment';
    const filename = `${agreement.number}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
}

app.get('/api/agreements/:id/pdf', serveAgreementPdf);


// ---------------------------------------------------------------------------
// Портал поставщика: заявки на возврат товаров
// ---------------------------------------------------------------------------

const SHIPPING_METHOD_LABELS = {
  store: 'Магазин',
  rc: 'РЦ',
  sc: 'СЦ',
};

// Статусы заявки поставщику. Не путать с RETURN_STATUSES — это статусы
// позиций в кабинете магазина. Значения и подписи — в общем модуле.
const SUPPLIER_REQUEST_STATUS_LABELS = RETURN_REQUEST_STATUS_LABELS;

const SUPPLIER_DECISION_LABELS = {
  approved: 'Согласовано',
  rejected: 'Отклонено',
};

function supplierRequestStatusLabel(status) {
  return SUPPLIER_REQUEST_STATUS_LABELS[status] || SUPPLIER_REQUEST_STATUS_LABELS.pending;
}

// Крайний срок ответа поставщика — день, предшествующий дате автосогласования
// (auto_approve_at). Отдаём как ISO-строку, форматирует клиент.
function autoApproveDeadline(autoApproveAt) {
  if (!autoApproveAt) return null;
  const date = new Date(autoApproveAt);
  if (Number.isNaN(date.getTime())) return null;
  date.setDate(date.getDate() - 1);
  return date.toISOString();
}

// Реквизиты возврата в шапке заявки — общие для порталов поставщика и
// кабинета сотрудника.
function returnHeaderLabels() {
  return {
    return_method: RETURN_METHOD_LABEL,
    return_reason: RETURN_REASON_LABEL,
    contract: SUPPLY_CONTRACT_LABEL,
    unit: RETURN_ITEM_UNIT,
  };
}

// Строка-основание заявки: приходные документы (УПД/ТОРГ-12) по её позициям.
// В модели это supply.invoice_number — счёт-фактура/заказ из поставки.
const BASIS_DOCUMENT_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT string_agg(DISTINCT s.invoice_number, ', ') AS invoice_numbers,
           min(s.received_at) AS basis_date
    FROM supplier_return_request_item i
    JOIN stock_batch b ON b.id = i.batch_id
    JOIN supply_item si ON si.id = b.supply_item_id
    JOIN supply s ON s.id = si.supply_id
    WHERE i.request_id = r.id
  ) basis ON true`;

app.get('/api/supplier/returns/filters', async (req, res, next) => {
  try {
    const [pointsResult, facilitiesResult, suppliersResult, statusesResult] =
      await Promise.all([
      pool.query(
        `SELECT shipping_method
         FROM (
           SELECT DISTINCT shipping_method
           FROM supplier_return_request
         ) AS methods
         ORDER BY CASE shipping_method
           WHEN 'store' THEN 0
           WHEN 'rc' THEN 1
           ELSE 2
         END`
      ),
      // Конкретные точки отгрузки, которые реально встречаются в заявках.
      // По ним поставщик видит, из какого магазина/РЦ/СЦ можно забрать
      // сразу несколько возвратов одним выездом.
      pool.query(
        `SELECT
           sf.id,
           sf.code,
           sf.name,
           sf.address,
           sf.city,
           CASE sf.type_code
             WHEN 'RC' THEN 'rc'
             WHEN 'SC' THEN 'sc'
             ELSE 'store'
           END AS method,
           count(*)::int AS requests
         FROM supplier_return_request r
         JOIN facility sf ON sf.id = r.shipping_facility_id
         GROUP BY sf.id, sf.code, sf.name, sf.address, sf.city, sf.type_code
         ORDER BY
           CASE sf.type_code WHEN 'STORE' THEN 0 WHEN 'RC' THEN 1 ELSE 2 END,
           sf.code`
      ),
      // Поставщики, у которых есть заявки на возврат — для входа в портал.
      pool.query(
        `SELECT s.id, s.name,
                count(*)::int AS requests
         FROM supplier_return_request r
         JOIN supplier s ON s.id = r.supplier_id
         GROUP BY s.id, s.name
         ORDER BY s.name`
      ),
      // Статусы, которые реально встречаются в заявках — для фильтра.
      pool.query(
        `SELECT status, count(*)::int AS requests
         FROM supplier_return_request
         GROUP BY status
         ORDER BY CASE status
           WHEN 'pending' THEN 0
           WHEN 'in_work_retailer' THEN 1
           WHEN 'awaiting_sov' THEN 2
           WHEN 'completed' THEN 3
           ELSE 4
         END`
      ),
    ]);

    res.json({
      shipping_labels: SHIPPING_METHOD_LABELS,
      shipping_points: pointsResult.rows.map((row) => ({
        id: row.shipping_method,
        name: SHIPPING_METHOD_LABELS[row.shipping_method] || row.shipping_method,
      })),
      shipping_facilities: facilitiesResult.rows,
      suppliers: suppliersResult.rows,
      statuses: statusesResult.rows.map((row) => ({
        id: row.status,
        name: supplierRequestStatusLabel(row.status),
        count: row.requests,
      })),
      status_labels: SUPPLIER_REQUEST_STATUS_LABELS,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/supplier/returns', async (req, res, next) => {
  try {
    const shippingPoint = Object.prototype.hasOwnProperty.call(
      SHIPPING_METHOD_LABELS,
      req.query.shipping_point
    )
      ? req.query.shipping_point
      : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const shippingFacility = parseId(req.query.shipping_facility);

    const limitRaw = Number(req.query.limit);
    const offsetRaw = Number(req.query.offset);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0
      ? Math.min(limitRaw, 200)
      : 50;
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    const status = Object.prototype.hasOwnProperty.call(
      SUPPLIER_REQUEST_STATUS_LABELS,
      req.query.status
    )
      ? req.query.status
      : null;
    const supplierId = parseId(req.query.supplier);

    const params = [
      shippingPoint,
      q ? `%${q}%` : null,
      shippingFacility,
      status,
      supplierId,
    ];
    const where = `
      WHERE ($1::text IS NULL OR r.shipping_method = $1)
        AND ($3::bigint IS NULL OR r.shipping_facility_id = $3)
        AND ($4::text IS NULL OR r.status = $4)
        AND ($5::bigint IS NULL OR r.supplier_id = $5)
        AND ($2::text IS NULL OR (
          r.number ILIKE $2 OR f.code ILIKE $2 OR f.name ILIKE $2
          OR f.address ILIKE $2 OR sf.code ILIKE $2 OR sf.address ILIKE $2
          OR EXISTS (
            SELECT 1
            FROM supplier_return_request_item i
            JOIN stock_batch b ON b.id = i.batch_id
            JOIN supply_item si ON si.id = b.supply_item_id
            JOIN supply s ON s.id = si.supply_id
            WHERE i.request_id = r.id
              AND (s.invoice_number ILIKE $2 OR s.number ILIKE $2)
          )
        ))`;

    const totalResult = await pool.query(
      `SELECT count(*)::int AS total
       FROM supplier_return_request r
       JOIN facility f ON f.id = r.facility_id
       JOIN facility sf ON sf.id = r.shipping_facility_id
       ${where}`,
      params
    );

    const itemsResult = await pool.query(
      `SELECT
         r.id,
         r.number,
         r.created_at,
         r.status,
         r.decided_at,
         r.auto_approve_at,
         r.supplier_id,
         r.shipping_method,
         r.total_sku,
         r.total_qty,
         r.total_amount::float8 AS total_amount,
         (SELECT count(DISTINCT i.sku)::int
            FROM supplier_return_request_item i
           WHERE i.request_id = r.id AND i.decision = 'approved') AS approved_sku,
         (SELECT COALESCE(sum(COALESCE(i.qty_approved, i.qty)), 0)::int
            FROM supplier_return_request_item i
           WHERE i.request_id = r.id AND i.decision = 'approved') AS approved_qty,
         (SELECT COALESCE(sum(round(COALESCE(i.qty_approved, i.qty) * i.unit_price, 2)), 0)::float8
            FROM supplier_return_request_item i
           WHERE i.request_id = r.id AND i.decision = 'approved') AS approved_amount,
         f.id AS facility_id,
         f.code AS facility_code,
         f.name AS facility_name,
         f.address AS facility_address,
         f.city,
         sf.id AS shipping_id,
         sf.code AS shipping_code,
         sf.name AS shipping_name,
         sf.address AS shipping_address,
         sf.city AS shipping_city,
         agr.agreement_id,
         agr.agreement_number,
         agr.agreement_date,
         basis.invoice_numbers,
         basis.basis_date
       FROM supplier_return_request r
       JOIN facility f ON f.id = r.facility_id
       JOIN facility sf ON sf.id = r.shipping_facility_id
       ${BASIS_DOCUMENT_LATERAL}
       LEFT JOIN LATERAL (
         SELECT i.agreement_id, a.number AS agreement_number,
                a.agreement_date
         FROM supplier_return_request_item i
         JOIN return_agreements a ON a.id = i.agreement_id
         WHERE i.request_id = r.id
         ORDER BY i.agreement_id
         LIMIT 1
       ) agr ON true
       ${where}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT $6 OFFSET $7`,
      [...params, limit, offset]
    );

    res.json({
      items: itemsResult.rows.map((row) => ({
        ...row,
        status_label: supplierRequestStatusLabel(row.status),
        deadline_at: autoApproveDeadline(row.auto_approve_at),
        agreement_pdf_url: agreementPdfUrl(row.agreement_id, {
          supplierId: row.supplier_id,
        }),
      })),
      total: totalResult.rows[0].total,
      limit,
      offset,
      shipping_labels: SHIPPING_METHOD_LABELS,
      status_labels: SUPPLIER_REQUEST_STATUS_LABELS,
      decision_labels: SUPPLIER_DECISION_LABELS,
    });
  } catch (error) {
    next(error);
  }
});

function summarizeSupplierReturnItems(items) {
  const summary = {
    total_count: items.length,
    total_qty: 0,
    total_amount: 0,
    approved_count: 0,
    approved_qty: 0,
    approved_amount: 0,
    rejected_count: 0,
    rejected_qty: 0,
    rejected_amount: 0,
    pending_count: 0,
    pending_qty: 0,
    pending_amount: 0,
  };

  for (const item of items) {
    const qty = Number(item.qty) || 0;
    const amount = Number(item.amount) || 0;
    summary.total_qty += qty;
    summary.total_amount += amount;

    if (item.decision === 'approved') {
      // По согласованной позиции поставщик мог уменьшить количество.
      const approvedQty = Number(item.qty_effective ?? item.qty) || 0;
      const approvedAmount = Number(item.amount_effective ?? item.amount) || 0;
      summary.approved_count += 1;
      summary.approved_qty += approvedQty;
      summary.approved_amount += approvedAmount;
    } else if (item.decision === 'rejected') {
      summary.rejected_count += 1;
      summary.rejected_qty += qty;
      summary.rejected_amount += amount;
    } else {
      summary.pending_count += 1;
      summary.pending_qty += Number(item.qty_effective ?? item.qty) || 0;
      summary.pending_amount += Number(item.amount_effective ?? item.amount) || 0;
    }
  }

  for (const key of [
    'total_amount',
    'approved_amount',
    'rejected_amount',
    'pending_amount',
  ]) {
    summary[key] = Math.round(summary[key] * 100) / 100;
  }

  return summary;
}

async function loadSupplierReturnDetail(id) {
  const { rows } = await pool.query(
    `SELECT
       r.id,
       r.number,
       r.created_at,
       r.status,
       r.decided_at,
       r.auto_approve_at,
       r.decided_by_name,
       r.decided_by_contact,
       r.supplier_id,
       sup.contact_person AS supplier_contact_person,
       sup.phone AS supplier_phone,
       sup.email AS supplier_email,
       r.shipping_method,
       r.total_sku,
       r.total_qty,
       r.total_amount::float8 AS total_amount,
       f.id AS facility_id,
       f.code AS facility_code,
       f.name AS facility_name,
       f.address AS facility_address,
       f.city,
       sf.id AS shipping_id,
       sf.code AS shipping_code,
       sf.name AS shipping_name,
       sf.address AS shipping_address,
       sf.city AS shipping_city,
       agr.agreement_id,
       agr.agreement_number,
       agr.agreement_date,
       basis.invoice_numbers,
       basis.basis_date,
       (
         SELECT max(i.employee_decided_at)
         FROM supplier_return_request_item i
         WHERE i.request_id = r.id
           AND i.employee_decision = 'confirm_sov'
       ) AS confirmed_sov_at
     FROM supplier_return_request r
     JOIN facility f ON f.id = r.facility_id
     JOIN facility sf ON sf.id = r.shipping_facility_id
     LEFT JOIN supplier sup ON sup.id = r.supplier_id
     ${BASIS_DOCUMENT_LATERAL}
     LEFT JOIN LATERAL (
       SELECT i.agreement_id, a.number AS agreement_number,
              a.agreement_date
       FROM supplier_return_request_item i
       JOIN return_agreements a ON a.id = i.agreement_id
       WHERE i.request_id = r.id
       ORDER BY i.agreement_id
       LIMIT 1
     ) agr ON true
     WHERE r.id = $1`,
    [id]
  );

  const request = rows[0];
  if (!request) return null;

  const itemsResult = await pool.query(
    `SELECT
       i.id,
       i.line_no,
       i.batch_id,
       i.sku,
       i.supplier_article,
       spx.barcode AS supplier_barcode,
       i.product_name,
       i.qty,
       COALESCE(i.qty_approved, i.qty) AS qty_effective,
       i.qty_approved,
       i.qty_change_comment,
       i.qty_changed_at,
       i.unit_price::float8 AS unit_price,
       i.amount::float8 AS amount,
       round(COALESCE(i.qty_approved, i.qty) * i.unit_price, 2)::float8
         AS amount_effective,
       i.decision,
       i.reject_reason_code,
       i.reject_comment,
       i.agreement_id,
       a.number AS agreement_number,
       a.agreement_date,
       CASE
         WHEN i.decision = 'approved'
         THEN (COALESCE(i.qty_approved, i.qty) * 10 >= i.qty * 7)
       END AS agreement_eligible,
       rr.name AS reject_reason_name,
       COALESCE(bs.status, 'pending') AS batch_status,
       bs.reason AS batch_status_reason,
       s.invoice_number,
       s.number AS supply_number,
       s.received_at AS supply_date
     FROM supplier_return_request_item i
     JOIN supplier_return_request sr ON sr.id = i.request_id
     LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
     LEFT JOIN supplier_product spx
            ON spx.supplier_id = sr.supplier_id AND spx.product_id = i.product_id
     LEFT JOIN return_reject_reason rr ON rr.code = i.reject_reason_code
     LEFT JOIN return_agreements a ON a.id = i.agreement_id
     LEFT JOIN stock_batch b ON b.id = i.batch_id
     LEFT JOIN supply_item si ON si.id = b.supply_item_id
     LEFT JOIN supply s ON s.id = si.supply_id
     WHERE i.request_id = $1
     ORDER BY i.line_no`,
    [id]
  );

  const reasonsResult = await pool.query(
    `SELECT code, name, requires_comment, comment_placeholder
     FROM return_reject_reason
     WHERE is_active
     ORDER BY sort_order, code`
  );

  request.status_label = supplierRequestStatusLabel(request.status);
  request.agreement_pdf_url = agreementPdfUrl(request.agreement_id, {
    supplierId: request.supplier_id,
  });
  request.deadline_at = autoApproveDeadline(request.auto_approve_at);
  Object.assign(request, returnHeaderLabels());
  request.planned_amount = Number(request.total_amount) || 0;

  const items = itemsResult.rows.map((item) => ({
    ...item,
    unit: RETURN_ITEM_UNIT,
    item_status_label: requestItemStatusLabel(item),
    agreement_pdf_url: agreementPdfUrl(item.agreement_id, {
      supplierId: request.supplier_id,
    }),
  }));

  const summary = summarizeSupplierReturnItems(items);
  // Итоговая сумма заявки — по согласованным и ещё не рассмотренным позициям
  // (отклонённые не в счёт).
  request.final_amount =
    summary.approved_amount + summary.pending_amount;

  return {
    request,
    items,
    summary,
    reject_reasons: reasonsResult.rows,
    shipping_labels: SHIPPING_METHOD_LABELS,
    status_labels: SUPPLIER_REQUEST_STATUS_LABELS,
    decision_labels: SUPPLIER_DECISION_LABELS,
    header_labels: returnHeaderLabels(),
  };
}

app.get('/api/supplier/returns/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      throw httpError(400, 'Некорректный номер заявки');
    }

    const data = await loadSupplierReturnDetail(id);
    if (!data) {
      throw httpError(404, 'Заявка не найдена');
    }

    res.json(data);
  } catch (error) {
    next(error);
  }
});

// Раздел «Соглашение о возврате» портала поставщика: сформированные СОВ
// поставщика плюс счётчик новых документов последнего успешного прогона крона.
app.get('/api/supplier/agreements', async (req, res, next) => {
  try {
    const supplierId = parseId(req.query.supplier);
    if (!supplierId) {
      throw httpError(400, 'Не указан поставщик');
    }

    const [itemsResult, counterResult] = await Promise.all([
      pool.query(
        `SELECT
           a.id,
           a.number,
           a.agreement_date,
           a.supplier_id,
           a.shipping_facility_id,
           a.shipping_method,
           a.total_sku,
           a.total_qty,
           a.total_net::float8 AS total_net,
           a.run_id,
           f.code AS shipping_code,
           f.name AS shipping_name,
           f.address AS shipping_address,
           f.city AS shipping_city,
           (
             SELECT string_agg(DISTINCT r.number, ', ' ORDER BY r.number)
             FROM supplier_return_request_item i
             JOIN supplier_return_request r ON r.id = i.request_id
             WHERE i.agreement_id = a.id
           ) AS request_numbers
         FROM return_agreements a
         JOIN facility f ON f.id = a.shipping_facility_id
         WHERE a.supplier_id = $1
         ORDER BY a.agreement_date DESC, a.id DESC`,
        [supplierId]
      ),
      pool.query(
        `SELECT count(*)::int AS new_count
         FROM return_agreements
         WHERE supplier_id = $1
           AND run_id = (
             SELECT id
             FROM agreement_runs
             WHERE status = 'success'
             ORDER BY finished_at DESC NULLS LAST
             LIMIT 1
           )`,
        [supplierId]
      ),
    ]);

    res.json({
      items: itemsResult.rows.map((row) => ({
        ...row,
        method_label: SHIPPING_METHOD_LABELS[row.shipping_method]
          || row.shipping_method,
        pdf_url: agreementPdfUrl(row.id, { supplierId: row.supplier_id }),
      })),
      new_count: counterResult.rows[0].new_count,
      shipping_labels: SHIPPING_METHOD_LABELS,
    });
  } catch (error) {
    next(error);
  }
});

// Поставщик может уменьшить количество возвращаемого товара. Изменение
// сохраняется до отправки решения; причина обязательна, только если новое
// количество отличается от изначально запрошенного. Нулевое количество
// означает отказ в согласовании: при отправке решения такая позиция не может
// быть согласована. Возврат к исходному количеству снимает изменение.
app.put('/api/supplier/returns/:id/items/:itemId/qty', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) {
    return next(httpError(400, 'Некорректный номер заявки'));
  }

  const itemId = parseId(req.params.itemId);
  if (!itemId) {
    return next(httpError(400, 'Некорректный идентификатор позиции'));
  }

  const body = req.body || {};
  const qty = Number(body.qty);
  if (!Number.isInteger(qty) || qty < 0) {
    return next(httpError(400, 'Количество должно быть целым неотрицательным числом'));
  }

  if (
    body.comment !== undefined &&
    body.comment !== null &&
    typeof body.comment !== 'string'
  ) {
    return next(httpError(400, 'Причина изменения должна быть текстом'));
  }

  const comment = typeof body.comment === 'string'
    ? body.comment.trim()
    : '';
  if (comment.length > 1000) {
    return next(httpError(400, 'Причина изменения не должна превышать 1000 символов'));
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { rows: requestRows } = await client.query(
      `SELECT id, status
       FROM supplier_return_request
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const request = requestRows[0];
    if (!request) {
      throw httpError(404, 'Заявка не найдена');
    }
    if (request.status !== 'pending') {
      throw httpError(409, 'Заявка уже обработана. Количество нельзя изменить.');
    }

    const { rows: itemRows } = await client.query(
      `SELECT id, qty, qty_approved
       FROM supplier_return_request_item
       WHERE id = $1 AND request_id = $2
       FOR UPDATE`,
      [itemId, id]
    );

    const item = itemRows[0];
    if (!item) {
      throw httpError(404, 'Позиция не найдена в этой заявке');
    }
    if (qty > item.qty) {
      throw httpError(
        400,
        `Количество не может превышать исходное (${item.qty} шт.)`
      );
    }

    const originalQty = Number(item.qty);
    const currentQty = item.qty_approved === null
      ? originalQty
      : Number(item.qty_approved);

    if (qty === originalQty) {
      // Возврат к исходному количеству не является изменением: причина
      // не нужна, а ранее сохранённое изменение снимается.
      await client.query(
        `UPDATE supplier_return_request_item
         SET qty_approved = NULL,
             qty_change_comment = NULL,
             qty_changed_at = NULL
         WHERE id = $1`,
        [itemId]
      );
    } else if (qty !== currentQty) {
      if (!comment) {
        throw httpError(400, 'Укажите причину изменения количества');
      }

      await client.query(
        `UPDATE supplier_return_request_item
         SET qty_approved = $2,
             qty_change_comment = $3,
             qty_changed_at = now()
         WHERE id = $1`,
        [itemId, qty, comment]
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }

  try {
    const data = await loadSupplierReturnDetail(id);
    res.json(data);
  } catch (error) {
    next(error);
  }
});

app.post('/api/supplier/returns/:id/decision', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) {
    return next(httpError(400, 'Некорректный номер заявки'));
  }

  const rawItems = req.body && Array.isArray(req.body.items)
    ? req.body.items
    : null;

  if (!rawItems || !rawItems.length) {
    return next(httpError(400, 'Не передано решение ни по одной позиции'));
  }

  // Сотрудник поставщика, принявший решение. Выбор сотрудника убран:
  // в портале фиксировано Петров П.П.
  const employeeName =
    typeof req.body.employee_name === 'string' && req.body.employee_name.trim()
      ? req.body.employee_name.trim().slice(0, 160)
      : SUPPLIER_EMPLOYEE;

  const decisions = new Map();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') {
      return next(httpError(400, 'Некорректное решение по позиции'));
    }

    const itemId = parseId(raw.item_id);
    if (!itemId) {
      return next(httpError(400, 'Некорректный идентификатор позиции'));
    }
    if (decisions.has(itemId)) {
      return next(httpError(400, 'Решение по позиции передано несколько раз'));
    }
    if (raw.decision !== 'approved' && raw.decision !== 'rejected') {
      return next(
        httpError(400, 'Решение по позиции должно быть approved или rejected')
      );
    }

    let reasonCode = null;
    let comment = null;

    if (raw.decision === 'rejected') {
      reasonCode = typeof raw.reason_code === 'string'
        ? raw.reason_code.trim()
        : '';
      if (!reasonCode) {
        return next(
          httpError(400, 'Укажите причину отказа для каждой отклонённой позиции')
        );
      }

      if (
        raw.comment !== undefined &&
        raw.comment !== null &&
        typeof raw.comment !== 'string'
      ) {
        return next(
          httpError(400, 'Комментарий к причине отказа должен быть текстом')
        );
      }

      if (typeof raw.comment === 'string') {
        if (raw.comment.length > 1000) {
          return next(
            httpError(400, 'Комментарий не должен превышать 1000 символов')
          );
        }
        comment = raw.comment.trim() || null;
      }
    }

    decisions.set(itemId, {
      decision: raw.decision,
      reasonCode: raw.decision === 'rejected' ? reasonCode : null,
      comment: raw.decision === 'rejected' ? comment : null,
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { rows: requestRows } = await client.query(
      `SELECT id, status, supplier_id
       FROM supplier_return_request
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );

    const request = requestRows[0];
    if (!request) {
      throw httpError(404, 'Заявка не найдена');
    }
    if (request.status !== 'pending') {
      throw httpError(409, 'Заявка уже обработана. Решение нельзя изменить.');
    }

    const { rows: supplierRows } = await client.query(
      `SELECT contact_person, phone, email
       FROM supplier
       WHERE id = $1`,
      [request.supplier_id]
    );
    const supplier = supplierRows[0] || {};
    const decidedByName = employeeName || supplier.contact_person || null;
    const decidedByContact =
      [supplier.phone, supplier.email].filter(Boolean).join(' · ') || null;

    const { rows: itemRows } = await client.query(
      `SELECT i.id, i.batch_id, i.qty, i.qty_approved, i.qty_change_comment,
              b.facility_id
       FROM supplier_return_request_item i
       LEFT JOIN stock_batch b ON b.id = i.batch_id
       WHERE i.request_id = $1
       ORDER BY i.id`,
      [id]
    );

    if (!itemRows.length) {
      throw httpError(400, 'В заявке нет позиций');
    }
    if (itemRows.length !== decisions.size) {
      throw httpError(
        400,
        'Решение должно быть передано по всем позициям заявки'
      );
    }

    const requestItemIds = new Set(itemRows.map((row) => String(row.id)));
    for (const itemId of decisions.keys()) {
      if (!requestItemIds.has(String(itemId))) {
        throw httpError(400, 'Позиция не принадлежит этой заявке');
      }
    }

    const itemById = new Map(itemRows.map((row) => [String(row.id), row]));

    // Если поставщик уменьшил количество до нуля, позиция считается
    // не согласованной. Причина изменения количества становится
    // комментарием к отказу, а в справочнике используется «Другая причина».
    // Важно: NULL в qty_approved означает «количество не меняли» — это не ноль,
    // поэтому приведение Number(null) === 0 нельзя использовать для проверки.
    for (const [itemId, decision] of decisions) {
      const row = itemById.get(String(itemId));
      const approvedQty =
        row && row.qty_approved !== null && row.qty_approved !== undefined
          ? Number(row.qty_approved)
          : null;
      if (approvedQty !== 0) continue;

      if (decision.decision === 'approved') {
        decision.decision = 'rejected';
        decision.reasonCode = 'other';
        decision.comment = row.qty_change_comment
          || 'Поставщик не согласовал возврат';
      } else if (!decision.comment && row.qty_change_comment) {
        // Даже если поставщик выбрал причину без обязательного комментария,
        // объяснение нулевого количества не теряем.
        decision.comment = row.qty_change_comment;
      }
    }

    const reasonCodes = [
      ...new Set(
        [...decisions.values()]
          .filter((decision) => decision.decision === 'rejected')
          .map((decision) => decision.reasonCode)
      ),
    ];

    let reasonMap = new Map();
    if (reasonCodes.length) {
      const { rows: reasonRows } = await client.query(
        `SELECT code, name, requires_comment
         FROM return_reject_reason
         WHERE code = ANY($1::text[])
           AND is_active`,
        [reasonCodes]
      );
      reasonMap = new Map(reasonRows.map((row) => [row.code, row]));
    }

    for (const decision of decisions.values()) {
      if (decision.decision !== 'rejected') continue;

      const reason = reasonMap.get(decision.reasonCode);
      if (!reason) {
        throw httpError(
          400,
          `Неизвестная причина отказа: ${decision.reasonCode}`
        );
      }
      if (reason.requires_comment && !decision.comment) {
        throw httpError(
          400,
          `Для причины «${reason.name}» обязателен комментарий`
        );
      }
    }

    for (const [itemId, decision] of decisions) {
      await client.query(
        `UPDATE supplier_return_request_item
         SET decision = $2,
             qty_approved = CASE
               WHEN $2 = 'approved' THEN COALESCE(qty_approved, qty)
               ELSE NULL
             END,
             qty_change_comment = CASE
               WHEN $2 = 'approved' THEN qty_change_comment
               ELSE NULL
             END,
             qty_changed_at = CASE
               WHEN $2 = 'approved' THEN qty_changed_at
               ELSE NULL
             END,
             reject_reason_code = $3,
             reject_comment = $4
         WHERE id = $1 AND request_id = $5`,
        [
          itemId,
          decision.decision,
          decision.decision === 'rejected' ? decision.reasonCode : null,
          decision.decision === 'rejected' ? decision.comment : null,
          id,
        ]
      );
    }

    // Решение поставщика становится статусом позиции:
    //   * согласовано не менее 70 % запрошенного — supplier_approved,
    //     позиция сразу уходит в ближайшее СОВ, решение сотрудника не нужно;
    //   * согласовано меньше 70 % — awaiting_confirmation с причиной
    //     supplier_partial: сотрудник подтвердит включение или вернёт в продажу;
    //   * отказ — supplier_rejected.
    const statusEntries = [];
    for (const [itemId, decision] of decisions) {
      const row = itemById.get(String(itemId));
      if (!row || !row.batch_id || !row.facility_id) continue;

      if (decision.decision !== 'approved') {
        statusEntries.push({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'supplier_rejected',
          reason: null,
        });
        continue;
      }

      const requested = Number(row.qty) || 0;
      const approved =
        row.qty_approved !== null && row.qty_approved !== undefined
          ? Number(row.qty_approved)
          : requested;

      if (meetsShareThreshold(requested, approved)) {
        statusEntries.push({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'supplier_approved',
          reason: null,
        });
      } else {
        statusEntries.push({
          batchId: row.batch_id,
          facilityId: row.facility_id,
          status: 'awaiting_confirmation',
          reason: 'supplier_partial',
        });
      }
    }

    if (statusEntries.length) {
      await setBatchStatuses(client, statusEntries, 'Поставщик');
    }

    await client.query(
      `UPDATE supplier_return_request
       SET decided_at = now(),
           decided_by_name = COALESCE($3, decided_by_name),
           decided_by_contact = COALESCE($4, decided_by_contact)
       WHERE id = $1`,
      [id, decidedByName, decidedByContact]
    );

    await recalculateReturnRequestStatuses(client, [id]);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }

  try {
    const data = await loadSupplierReturnDetail(id);
    res.json(data);
  } catch (error) {
    next(error);
  }
});

app.get('/supplier', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'supplier.html'));
});

app.get('/cabinet', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'cabinet.html'));
});

// Публичная страница логиста по одноразовой ссылке.
app.get('/buffer-task/:token', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'buffer-task.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) {
    return next(error);
  }

  const status = error.status || 500;
  const message = status === 500
    ? 'Внутренняя ошибка сервера'
    : error.message;

  res.status(status).json({ error: message, code: error.code });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`СОВ dashboard: http://localhost:${PORT}`);
});

// ---------------------------------------------------------------------------
// Формирование соглашений о возврате (недельный прогон) и автосогласование
// ---------------------------------------------------------------------------
const AGREEMENTS_CRON = process.env.AGREEMENTS_CRON || '0 0 * * 1';
const AGREEMENTS_CRON_ENABLED =
  (process.env.AGREEMENTS_CRON_ENABLED || 'true').toLowerCase() !== 'false';
const AGREEMENTS_TIMEZONE = process.env.AGREEMENTS_TIMEZONE || 'Europe/Moscow';
const AUTO_APPROVE_CRON = process.env.AUTO_APPROVE_CRON || '10 * * * *';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

async function generateAgreementsSafely(reason) {
  try {
    const summary = await runAgreements({ pool, logger: console });
    console.log(
      `[agreements] ${reason}: групп ${summary.groups}, создано ` +
      `${summary.created}, ошибок ${summary.failed}`
    );
  } catch (error) {
    console.error(`[agreements] ${reason}: запуск не удался`, error);
  }
}

// Автосогласование заявок: если поставщик не принял решение за 3 календарных
// дня (auto_approve_at), заявка считается согласованной в полном объёме, а
// партии переходят в статус «Согласовано поставщиком»: согласовано 100 %,
// что выше порога 70 %.
async function autoApproveReturnRequests(db = pool, logger = console) {
  const { rows: requests } = await db.query(
    `SELECT id, facility_id
     FROM supplier_return_request
     WHERE status = 'pending'
       AND auto_approve_at IS NOT NULL
       AND auto_approve_at <= now()
     ORDER BY id`
  );

  let approved = 0;

  for (const request of requests) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');

      const { rows: locked } = await client.query(
        `SELECT id FROM supplier_return_request
         WHERE id = $1 AND status = 'pending'
         FOR UPDATE`,
        [request.id]
      );
      if (!locked.length) {
        await client.query('ROLLBACK');
        continue;
      }

      const { rows: items } = await client.query(
        `SELECT batch_id
         FROM supplier_return_request_item
         WHERE request_id = $1 AND decision IS NULL`,
        [request.id]
      );

      await client.query(
        `UPDATE supplier_return_request_item
         SET decision = 'approved',
             qty_approved = qty,
             qty_changed_at = now()
         WHERE request_id = $1 AND decision IS NULL`,
        [request.id]
      );

      const entries = items
        .filter((item) => item.batch_id)
        .map((item) => ({
          batchId: Number(item.batch_id),
          facilityId: Number(request.facility_id),
          status: 'supplier_approved',
        }));
      if (entries.length) {
        await setBatchStatuses(client, entries, 'Автосогласование');
      }

      await client.query(
        `UPDATE supplier_return_request
         SET decided_at = now(),
             decided_by_name = 'Автосогласование'
         WHERE id = $1`,
        [request.id]
      );

      await recalculateReturnRequestStatuses(client, [request.id]);

      await client.query('COMMIT');
      approved += 1;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      logger.error(
        `[agreements] автосогласование заявки ${request.id} не удалось`,
        error
      );
    } finally {
      client.release();
    }
  }

  return approved;
}

async function autoApproveSafely(reason) {
  try {
    const approved = await autoApproveReturnRequests(pool, console);
    if (approved > 0) {
      console.log(`[agreements] ${reason}: автосогласовано заявок ${approved}`);
    }
  } catch (error) {
    console.error(`[agreements] ${reason}: автосогласование не удалось`, error);
  }
}

// Ежечасная проверка срока автосогласования.
if (cron.validate(AUTO_APPROVE_CRON)) {
  cron.schedule(
    AUTO_APPROVE_CRON,
    () => {
      autoApproveSafely('по расписанию');
    },
    { timezone: AGREEMENTS_TIMEZONE }
  );
  setTimeout(() => {
    autoApproveSafely('при старте');
  }, 20_000);
}

if (AGREEMENTS_CRON_ENABLED && cron.validate(AGREEMENTS_CRON)) {
  cron.schedule(
    AGREEMENTS_CRON,
    () => {
      generateAgreementsSafely('по расписанию');
    },
    { timezone: AGREEMENTS_TIMEZONE }
  );
  console.log(
    `[agreements] расписание: «${AGREEMENTS_CRON}» (${AGREEMENTS_TIMEZONE})`
  );

  // Догоняющий запуск после старта: если приложение было выключено в момент
  // планового запуска, соглашения всё равно будут сформированы. Повторяем не
  // чаще, чем раз в неделю, иначе СОВ формировался бы при каждом старте.
  setTimeout(async () => {
    try {
      const last = await lastSuccessfulRunAt(pool);
      if (last && Date.now() - new Date(last).getTime() < SEVEN_DAYS_MS) {
        console.log('[agreements] догоняющий запуск не нужен: недавний прогон');
        return;
      }
      await generateAgreementsSafely('догоняющий запуск');
    } catch (error) {
      console.error('[agreements] проверка догоняющего запуска не удалась', error);
    }
  }, 15_000);
} else if (AGREEMENTS_CRON_ENABLED) {
  console.error(
    `[agreements] некорректное расписание «${AGREEMENTS_CRON}», автозапуск отключён`
  );
}

process.on('SIGTERM', () => {
  server.close(() => pool.end());
});
