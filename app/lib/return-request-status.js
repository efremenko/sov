// Модель статуса заявки на возврат (5 значений) и его пересчёт по позициям.
// Статус не хранит историю решений отдельно: он всегда выводится из решений
// поставщика и статусов партий (batch_status) с приоритетом правил.

const RETURN_REQUEST_STATUS_LABELS = {
  pending: 'Ожидает решения поставщика',
  in_work_retailer: 'В работе у ритейлера',
  awaiting_sov: 'Ожидает СОВ',
  completed: 'Завершена',
  cancelled: 'Отменена',
};

const RETURN_REQUEST_STATUS_ORDER = [
  'pending',
  'in_work_retailer',
  'awaiting_sov',
  'completed',
  'cancelled',
];

// items: [{ decision, batch_status }]
function deriveReturnRequestStatus(items) {
  const list = Array.isArray(items) ? items : [];

  // 1. Ни одна позиция ещё не обработана поставщиком.
  if (!list.some((item) => item && item.decision !== null && item.decision !== undefined)) {
    return 'pending';
  }

  // 2. Есть позиция, требующая решения сотрудника.
  if (list.some((item) => item && item.batch_status === 'awaiting_confirmation')) {
    return 'in_work_retailer';
  }

  // 3. Есть согласованная позиция, ожидающая формирования СОВ.
  if (
    list.some(
      (item) =>
        item &&
        (item.batch_status === 'supplier_approved' ||
          item.batch_status === 'agreed_in_sov')
    )
  ) {
    return 'awaiting_sov';
  }

  // 4. Есть позиция, уже включённая в СОВ.
  if (list.some((item) => item && item.batch_status === 'processing_completed')) {
    return 'completed';
  }

  // 5. Согласованных позиций нет.
  return 'cancelled';
}

// Пересчитывает и сохраняет статусы заявок в рамках переданного клиента
// (транзакции). requestIds можно не передавать — тогда пересчитываются все
// заявки, у которых есть позиции (нужно после формирования СОВ).
async function recalculateReturnRequestStatuses(client, requestIds) {
  const ids = Array.isArray(requestIds)
    ? [...new Set(requestIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : null;

  const { rows } = await client.query(
    `SELECT
       i.request_id,
       i.decision,
       COALESCE(bs.status, 'pending') AS batch_status
     FROM supplier_return_request_item i
     LEFT JOIN batch_status bs ON bs.batch_id = i.batch_id
     WHERE ($1::bigint[] IS NULL OR i.request_id = ANY($1::bigint[]))
     ORDER BY i.request_id, i.id`,
    [ids && ids.length ? ids : null]
  );

  if (!rows.length) return 0;

  const grouped = new Map();
  for (const row of rows) {
    const key = Number(row.request_id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }

  let changed = 0;
  for (const [requestId, items] of grouped) {
    const nextStatus = deriveReturnRequestStatus(items);
    const result = await client.query(
      `UPDATE supplier_return_request
       SET status = $2
       WHERE id = $1
         AND status IS DISTINCT FROM $2`,
      [requestId, nextStatus]
    );
    if (result.rowCount > 0) changed += 1;
  }

  return changed;
}

module.exports = {
  RETURN_REQUEST_STATUS_LABELS,
  RETURN_REQUEST_STATUS_ORDER,
  deriveReturnRequestStatus,
  recalculateReturnRequestStatuses,
};
