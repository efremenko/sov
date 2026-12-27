// Расчёт плановых и фактических количеств по каждой партии задания на
// перемещение. Одна партия может встречаться в нескольких местах хранения,
// поэтому итог по batch_id всегда собирается суммированием всех локаций,
// а не выбором одной строки задания.

function toInt(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

function normalizeBatchIds(raw) {
  if (!Array.isArray(raw)) return [];
  const result = [];
  for (const value of raw) {
    const id = Number(value);
    if (Number.isInteger(id) && id > 0 && !result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

function nullableInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

// Строка «По плану» для автоматического подтверждения возврата: план равен
// сумме факта в буфере Б-02 и уценки У-01, а ИИ подтвердил весь факт Б-02.
// Уценка сама по себе не проблема. Наличие поясняющего ai_note или
// комментария склада не делает строку проблемной, если проверка ИИ вернула
// reason = 'none'.
function lineIsPlanClean(line) {
  if (!line) return false;
  const planned = nullableInt(
    line.planned_qty !== undefined ? line.planned_qty : line.plan_qty
  );
  if (planned === null || planned <= 0) return false;

  const bufferRaw =
    line.fact_buffer_qty !== null && line.fact_buffer_qty !== undefined
      ? line.fact_buffer_qty
      : line.actual_qty !== null && line.actual_qty !== undefined
        ? line.actual_qty
        : line.warehouse_actual_qty;
  const buffer = nullableInt(bufferRaw);
  if (buffer === null) return false;

  const markdown =
    line.fact_markdown_qty === null || line.fact_markdown_qty === undefined
      ? 0
      : nullableInt(line.fact_markdown_qty);
  if (markdown === null) return false;

  if (buffer + markdown !== planned) return false;

  if (line.verified_qty === null || line.verified_qty === undefined) {
    return true;
  }
  const verified = nullableInt(line.verified_qty);
  if (verified === null) return false;
  // ИИ не может подтвердить больше факта в буфере: эффективное значение
  // ограничивается Б-02, как и при отображении в карточке.
  return Math.min(verified, buffer) === buffer;
}

// Чистая строка места хранения/поставщика после проверки ИИ. Признак
// используется карточкой задания, чтобы не подсвечивать «По плану» и не
// предлагать повторно подтверждать такую партию.
function planCleanRow(item, supplier) {
  if (!item) return false;
  if (item.discrepancy_reason !== 'none' || item.requires_manual_check) {
    return false;
  }
  if (supplier) {
    return lineIsPlanClean({
      planned_qty: supplier.planned_qty,
      fact_buffer_qty: supplier.fact_buffer_qty,
      actual_qty: supplier.actual_qty,
      fact_markdown_qty: supplier.fact_markdown_qty,
      verified_qty: supplier.verified_qty,
    });
  }
  const suppliers = Array.isArray(item.suppliers) ? item.suppliers : [];
  if (suppliers.length) {
    return suppliers.every((entry) => planCleanRow(item, entry));
  }
  return lineIsPlanClean({
    planned_qty:
      item.planned_qty !== undefined ? item.planned_qty : item.plan_qty,
    fact_buffer_qty: item.fact_buffer_qty,
    actual_qty: item.actual_qty,
    warehouse_actual_qty: item.warehouse_actual_qty,
    fact_markdown_qty: item.fact_markdown_qty,
    verified_qty: item.verified_qty,
  });
}

// Делит итог по устаревшей строке на несколько партий, чтобы не записать
// одно и то же количество каждой из них. Для актуальных строк supplier
// всегда привязана ровно к одной партии, и деление не используется.
function splitEven(total, count) {
  if (count <= 0) return [];
  const base = Math.trunc(total / count);
  const remainder = total - base * count;
  return Array.from({ length: count }, (_, index) =>
    index === 0 ? base + remainder : base
  );
}

function aggregateMovementBatchStats(items, suppliers) {
  const stats = new Map();
  const itemById = new Map();

  function getStat(batchId) {
    const id = Number(batchId);
    if (!Number.isInteger(id) || id <= 0) return null;
    let stat = stats.get(id);
    if (!stat) {
      stat = {
        batchId: id,
        totalPlannedQty: 0,
        // totalActualQty — всё найденное количество (буфер + уценка).
        totalActualQty: 0,
        // totalVerifiedQty / totalBufferQty — количество к возврату (Б-02).
        totalVerifiedQty: 0,
        totalBufferQty: 0,
        // totalMarkdownQty — количество в зону уценки (У-01).
        totalMarkdownQty: 0,
        markdownReasons: [],
        locations: new Map(),
        itemIds: new Set(),
      };
      stats.set(id, stat);
    }
    return stat;
  }

  function getLocation(stat, itemId) {
    const key = String(itemId);
    let location = stat.locations.get(key);
    if (!location) {
      location = { itemId: key, plannedQty: 0, actualQty: 0, bufferQty: 0, markdownQty: 0 };
      stat.locations.set(key, location);
    }
    return location;
  }

  for (const item of items || []) {
    const itemId = item.id ?? item.item_id;
    if (itemId === null || itemId === undefined) continue;
    itemById.set(String(itemId), item);

    for (const batchId of normalizeBatchIds(item.batch_ids)) {
      const stat = getStat(batchId);
      if (!stat) continue;
      stat.itemIds.add(String(itemId));
      getLocation(stat, itemId);
    }
    if (
      item.batch_id !== null &&
      item.batch_id !== undefined &&
      item.batch_id !== ''
    ) {
      const stat = getStat(item.batch_id);
      if (stat) {
        stat.itemIds.add(String(itemId));
        getLocation(stat, itemId);
      }
    }
  }

  const suppliersByItem = new Map();
  for (const supplier of suppliers || []) {
    const key = String(supplier.item_id);
    if (!suppliersByItem.has(key)) suppliersByItem.set(key, []);
    suppliersByItem.get(key).push(supplier);
  }

  function addToItem(itemId, item, batchIds, planned, buffer, markdown, verified, reason) {
    if (!batchIds.length) return;
    const plans =
      batchIds.length === 1 ? [planned] : splitEven(planned, batchIds.length);
    const buffers =
      batchIds.length === 1 ? [buffer] : splitEven(buffer, batchIds.length);
    const markdowns =
      batchIds.length === 1
        ? [markdown]
        : splitEven(markdown, batchIds.length);
    const verifieds =
      batchIds.length === 1
        ? [verified]
        : splitEven(verified, batchIds.length);
    const reasonText = typeof reason === 'string' ? reason.trim() : '';
    batchIds.forEach((batchId, index) => {
      const stat = getStat(batchId);
      if (!stat) return;
      stat.itemIds.add(String(itemId));
      const location = getLocation(stat, itemId);
      location.plannedQty += plans[index];
      location.bufferQty += buffers[index];
      location.markdownQty += markdowns[index];
      location.actualQty += buffers[index] + markdowns[index];
      stat.totalVerifiedQty += verifieds[index];
      stat.totalBufferQty += buffers[index];
      stat.totalMarkdownQty += markdowns[index];
      if (reasonText && markdowns[index] > 0 && !stat.markdownReasons.includes(reasonText)) {
        stat.markdownReasons.push(reasonText);
      }
    });
  }

  for (const [itemKey, item] of itemById) {
    const itemId = item.id ?? item.item_id;
    const itemSuppliers = suppliersByItem.get(itemKey) || [];
    const fallbackBatchIds = normalizeBatchIds(item.batch_ids);

    if (itemSuppliers.length) {
      for (const supplier of itemSuppliers) {
        const planned = toInt(
          supplier.plan_qty !== undefined
            ? supplier.plan_qty
            : supplier.planned_qty
        );
        // Буфер (Б-02): fact_buffer_qty, иначе исторический actual_qty.
        const bufferRaw =
          supplier.fact_buffer_qty !== null &&
          supplier.fact_buffer_qty !== undefined
            ? supplier.fact_buffer_qty
            : supplier.actual_qty;
        const buffer =
          bufferRaw === null || bufferRaw === undefined ? 0 : toInt(bufferRaw);
        // Уценка (У-01): fact_markdown_qty.
        const markdownRaw =
          supplier.fact_markdown_qty === null ||
          supplier.fact_markdown_qty === undefined
            ? 0
            : toInt(supplier.fact_markdown_qty);
        const markdown = Math.max(0, markdownRaw);
        const verifiedRaw =
          supplier.verified_qty === null || supplier.verified_qty === undefined
            ? buffer
            : toInt(supplier.verified_qty);
        let batchIds = normalizeBatchIds(supplier.batch_ids);
        if (!batchIds.length) batchIds = fallbackBatchIds;
        addToItem(
          itemId,
          item,
          batchIds,
          planned,
          buffer,
          markdown,
          verifiedRaw,
          supplier.markdown_reason
        );
      }
      continue;
    }

    // Задания, созданные до появления разбивки по поставщикам.
    let batchIds = fallbackBatchIds;
    if (!batchIds.length && item.batch_id !== null && item.batch_id !== undefined) {
      batchIds = normalizeBatchIds([item.batch_id]);
    }
    const planned = toInt(
      item.plan_qty !== undefined ? item.plan_qty : item.planned_qty
    );
    const bufferRaw =
      item.fact_buffer_qty !== null && item.fact_buffer_qty !== undefined
        ? item.fact_buffer_qty
        : item.warehouse_actual_qty !== undefined
          ? item.warehouse_actual_qty
          : item.actual_qty;
    const buffer =
      bufferRaw === null || bufferRaw === undefined ? 0 : toInt(bufferRaw);
    const markdown =
      item.fact_markdown_qty === null || item.fact_markdown_qty === undefined
        ? 0
        : Math.max(0, toInt(item.fact_markdown_qty));
    const verifiedRaw =
      item.verified_qty === null || item.verified_qty === undefined
        ? buffer
        : toInt(item.verified_qty);
    addToItem(
      itemId,
      item,
      batchIds,
      planned,
      buffer,
      markdown,
      verifiedRaw,
      item.markdown_reason
    );
  }

  for (const stat of stats.values()) {
    let planned = 0;
    let actual = 0;
    let buffer = 0;
    let markdown = 0;
    for (const location of stat.locations.values()) {
      planned += location.plannedQty;
      buffer += location.bufferQty;
      markdown += location.markdownQty;
      actual += location.bufferQty + location.markdownQty;
    }
    stat.totalPlannedQty = planned;
    stat.totalBufferQty = buffer;
    stat.totalMarkdownQty = markdown;
    stat.totalActualQty = actual;
  }

  return stats;
}

async function loadMovementBatchStats(queryable, movementId) {
  const [itemsResult, suppliersResult] = await Promise.all([
    queryable.query(
      `SELECT id, batch_ids, plan_qty, warehouse_actual_qty, verified_qty,
              fact_buffer_qty, fact_markdown_qty, markdown_reason
       FROM return_movement_item
       WHERE movement_id = $1
       ORDER BY line_no, id`,
      [movementId]
    ),
    queryable.query(
      `SELECT id, item_id, batch_ids, plan_qty, actual_qty, verified_qty,
              fact_buffer_qty, fact_markdown_qty, markdown_reason
       FROM return_movement_item_supplier
       WHERE movement_id = $1
       ORDER BY id`,
      [movementId]
    ),
  ]);

  const items = itemsResult.rows;
  const suppliers = suppliersResult.rows;
  return {
    items,
    suppliers,
    stats: aggregateMovementBatchStats(items, suppliers),
  };
}

// Гибридное правило статусов по партии. Ручное подтверждение нужно только
// в трёх случаях:
//   1) излишек — суммарный факт больше плана;
//   2) нулевой остаток — суммарный факт равен нулю;
//   3) сомнения ИИ — по локациям партии пришёл requires_manual_check
//      или reason = 'typo_suspected'.
// Обычная недостача и вычет брака при уверенном ответе ИИ сразу уходят
// в awaiting_submission, чтобы сотрудник мог отправить партию поставщику.
function computeMovementBatchStatuses(stats, doubtItemIds) {
  const doubts =
    doubtItemIds instanceof Set
      ? new Set([...doubtItemIds].map((id) => String(id)))
      : new Set((doubtItemIds || []).map((id) => String(id)));

  const statuses = new Map();
  for (const [batchId, stat] of stats) {
    let hasAiDoubt = false;
    if (doubts.size) {
      for (const itemId of stat.itemIds) {
        if (doubts.has(String(itemId))) {
          hasAiDoubt = true;
          break;
        }
      }
    }

    const needsConfirmation =
      stat.totalActualQty > stat.totalPlannedQty ||
      stat.totalActualQty === 0 ||
      hasAiDoubt;

    statuses.set(
      batchId,
      needsConfirmation ? 'awaiting_confirmation' : 'awaiting_submission'
    );
  }
  return statuses;
}

// Количество к возврату поставщику по партии: подтверждённое ИИ (или факт
// Б-02, если проверки не было), но не больше факта в буфере (Б-02) и не
// больше планового остатка партии. Именно это число подставляется в быстрое
// решение сотрудника и пишется в batch_count.
function batchReturnableQty(stat) {
  if (!stat) return 0;
  return Math.min(
    Math.max(0, toInt(stat.totalPlannedQty)),
    Math.max(0, toInt(stat.totalBufferQty)),
    Math.max(0, toInt(stat.totalVerifiedQty))
  );
}

async function applyMovementBatchStatuses(
  queryable,
  stats,
  statusByBatch,
  facilityId,
  updatedBy
) {
  const batchIds = [];
  const statuses = [];
  for (const [batchId, status] of statusByBatch) {
    if (!stats.has(Number(batchId))) continue;
    batchIds.push(Number(batchId));
    statuses.push(status);
  }
  if (!batchIds.length) return;

  await queryable.query(
    `INSERT INTO batch_status (batch_id, facility_id, status, updated_by)
     SELECT v.batch_id, $3, v.status, NULLIF($4, '')
     FROM unnest($1::bigint[], $2::text[]) AS v(batch_id, status)
     JOIN stock_batch b ON b.id = v.batch_id
     WHERE b.facility_id = $3
     ON CONFLICT (batch_id) DO UPDATE SET
       facility_id = EXCLUDED.facility_id,
       status = EXCLUDED.status,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [batchIds, statuses, facilityId, updatedBy || '']
  );
}

// В batch_count пишем подтверждённое количество к возврату (Б-02) и количество
// в зону уценки (У-01) с причиной. qty_counted = Б-02 (к возврату поставщику),
// не выше документального количества партии qty_received.
async function syncMovementBatchCounts(
  queryable,
  stats,
  updatedBy,
  facilityId
) {
  const batchIds = [];
  const counted = [];
  const buffer = [];
  const markdown = [];
  const reasons = [];
  for (const [batchId, stat] of stats) {
    batchIds.push(Number(batchId));
    counted.push(toInt(stat.totalVerifiedQty));
    buffer.push(toInt(stat.totalBufferQty));
    markdown.push(toInt(stat.totalMarkdownQty));
    reasons.push((stat.markdownReasons || []).join('; ').slice(0, 2000));
  }
  if (!batchIds.length) return;

  await queryable.query(
    `INSERT INTO batch_count
       (batch_id, facility_id, qty_counted, qty_buffer, qty_markdown,
        markdown_reason, counted_by, employee_confirmed)
     SELECT v.batch_id, b.facility_id,
            LEAST(GREATEST(v.qty_counted, 0), b.qty_received),
            LEAST(GREATEST(v.qty_buffer, 0), b.qty_received),
            GREATEST(v.qty_markdown, 0),
            NULLIF(v.markdown_reason, ''),
            NULLIF($6, ''),
            false
     FROM unnest($1::bigint[], $2::int[], $3::int[], $4::int[], $5::text[])
          AS v(batch_id, qty_counted, qty_buffer, qty_markdown, markdown_reason)
     JOIN stock_batch b ON b.id = v.batch_id
     WHERE b.facility_id = $7
     ON CONFLICT (batch_id) DO UPDATE SET
       facility_id = EXCLUDED.facility_id,
       qty_counted = EXCLUDED.qty_counted,
       qty_buffer = EXCLUDED.qty_buffer,
       qty_markdown = EXCLUDED.qty_markdown,
       markdown_reason = EXCLUDED.markdown_reason,
       counted_by = EXCLUDED.counted_by,
       employee_confirmed = false,
       counted_at = now()`,
    [batchIds, counted, buffer, markdown, reasons, updatedBy || '', facilityId]
  );
}

// Сотрудник магазина при ручном вводе результатов уточняет итоговое
// количество к возврату по партии. Такое количество пишем в batch_count, а
// партию переводим в awaiting_submission — повторное подтверждение расхождения
// в карточке уже не требуется.
//
// Количество к возврату жёстко ограничено плановым остатком партии
// (totalPlannedQty). Всё, что выявлено сверх плана, в возврат не заявляется —
// излишки фиксируются в акте пересчёта отдельно.
async function applyMovementBatchOverrides(
  queryable,
  facilityId,
  updatedBy,
  overrides,
  stats
) {
  const batchIds = [];
  const qtys = [];
  const comments = [];
  const entries = Array.isArray(overrides)
    ? overrides
    : [...((overrides && overrides.entries) || [])].map(([batchId, value]) =>
        value && typeof value === 'object'
          ? { batchId, qty: value.qty, comment: value.comment }
          : { batchId, qty: value }
      );

  for (const entry of entries) {
    const batchId = Number(entry && entry.batchId);
    if (!Number.isInteger(batchId) || batchId <= 0) continue;
    const stat = stats ? stats.get(batchId) : null;
    const planned = stat ? Math.max(0, toInt(stat.totalPlannedQty)) : null;
    let qty = Math.max(0, toInt(entry && entry.qty));
    if (planned !== null && qty > planned) qty = planned;
    batchIds.push(batchId);
    qtys.push(qty);
    comments.push(
      typeof (entry && entry.comment) === 'string'
        ? entry.comment.trim().slice(0, 2000)
        : ''
    );
  }
  if (!batchIds.length) return;

  await queryable.query(
    `INSERT INTO batch_count
       (batch_id, facility_id, qty_counted, qty_buffer, qty_markdown,
        markdown_reason, counted_by, employee_confirmed, comment)
     SELECT v.batch_id, b.facility_id, v.qty_counted, v.qty_counted, 0,
            NULL, NULLIF($3, ''), true, NULLIF(v.comment, '')
     FROM unnest($1::bigint[], $2::int[], $5::text[])
          AS v(batch_id, qty_counted, comment)
     JOIN stock_batch b ON b.id = v.batch_id
     WHERE b.facility_id = $4
     ON CONFLICT (batch_id) DO UPDATE SET
       facility_id = EXCLUDED.facility_id,
       qty_counted = EXCLUDED.qty_counted,
       qty_buffer = EXCLUDED.qty_buffer,
       qty_markdown = EXCLUDED.qty_markdown,
       markdown_reason = EXCLUDED.markdown_reason,
       counted_by = EXCLUDED.counted_by,
       employee_confirmed = true,
       comment = EXCLUDED.comment,
       counted_at = now()`,
    [batchIds, qtys, updatedBy || '', facilityId, comments]
  );

  await queryable.query(
    `INSERT INTO batch_status (batch_id, facility_id, status, updated_by)
     SELECT v.batch_id, $2, 'awaiting_submission', NULLIF($3, '')
     FROM unnest($1::bigint[]) AS v(batch_id)
     JOIN stock_batch b ON b.id = v.batch_id
     WHERE b.facility_id = $2
     ON CONFLICT (batch_id) DO UPDATE SET
       facility_id = EXCLUDED.facility_id,
       status = EXCLUDED.status,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [batchIds, facilityId, updatedBy || '']
  );
}

module.exports = {
  aggregateMovementBatchStats,
  loadMovementBatchStats,
  computeMovementBatchStatuses,
  batchReturnableQty,
  planCleanRow,
  applyMovementBatchStatuses,
  syncMovementBatchCounts,
  applyMovementBatchOverrides,
};
