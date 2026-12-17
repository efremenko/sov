const crypto = require('crypto');
const {
  loadMovementBatchStats,
  computeMovementBatchStatuses,
  applyMovementBatchStatuses,
  syncMovementBatchCounts,
} = require('./movement-batch-stats');

// ---------------------------------------------------------------------------
// Промежуточный слой между внутренними моделями БД и внешним ИИ-агентом (n8n).
//
// Внутренние таблицы не знают о формате внешнего сервиса: адаптер сам
// собирает исходящий JSON и разбирает входящий callback, маппя его обратно
// на реальные колонки. Ошибки общения с агентом не должны ломать основной
// процесс логиста — отправка выполняется «выстрелил и забыл».
// ---------------------------------------------------------------------------

const REASON_CODES = [
  'none',
  'shortage',
  'damaged_packaging',
  'defect',
  'typo_suspected',
  'other',
];

const REASON_LABELS = {
  none: 'Расхождений нет',
  shortage: 'Недостача',
  damaged_packaging: 'Повреждена упаковка',
  defect: 'Брак',
  typo_suspected: 'Похоже на опечатку',
  other: 'Другое',
};

const DEFAULT_EXPIRY_HOURS = 72;

function reasonLabel(code) {
  return REASON_LABELS[code] || REASON_LABELS.other;
}

function isKnownReason(code) {
  return REASON_CODES.includes(code);
}

function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// Сравнение секретов/токенов постоянного времени — без утечки по длине префикса.
function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function expiryFrom(now = new Date(), hours = DEFAULT_EXPIRY_HOURS) {
  return new Date(now.getTime() + hours * 60 * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Исходящий контракт
// ---------------------------------------------------------------------------
// Префикс названия поставщика в комментарии склада («ООО «СтройБаза»: текст»).
// Комментарии поставщиков передаются отдельно в suppliers[].comment, поэтому
// в общем комментарии позиции агент не должен видеть их названия.
const SUPPLIER_COMMENT_PREFIX =
  /^(?:ООО|ОАО|ЗАО|ПАО|АО|ИП)\s*«[^»]{1,80}»\s*:\s*/;

function stripSupplierPrefixes(text) {
  return String(text || '')
    .split(';')
    .map((part) => part.trim().replace(SUPPLIER_COMMENT_PREFIX, '').trim())
    .filter(Boolean)
    .join('; ');
}

// Комментарий склада для ИИ: без префиксов поставщиков. Если по поставщикам
// есть отдельные комментарии, склеиваем их без имён; иначе берём общий
// комментарий позиции. Системную подсказку `note` не подставляем: если
// сотрудник склада не оставил комментарий, уходит пустая строка.
function cleanWarehouseComment(line) {
  const supplierComments = [];
  for (const supplier of line.suppliers || []) {
    const text = String(supplier.comment || '').trim();
    if (text && !supplierComments.includes(text)) supplierComments.push(text);
  }
  if (supplierComments.length) return supplierComments.join('; ');
  return stripSupplierPrefixes(line.warehouse_comment || '');
}

// Фактическое количество с фолбэком на старые суммарные поля
// (warehouse_actual_qty/actual_qty), если раздельные факты ещё не заполнены.
function factQty(primary, fallbacks) {
  if (primary !== null && primary !== undefined) return Number(primary) || 0;
  for (const value of fallbacks) {
    if (value !== null && value !== undefined) return Number(value) || 0;
  }
  return 0;
}

function buildDispatchPayload(movement, callbackUrl) {
  return {
    task_id: movement.id,
    task_number: movement.number,
    store_name: movement.facility_name || movement.facility_code,
    mtz_email: movement.mtz_email || '',
    callback_url: callbackUrl,
    items: (movement.lines || []).map((line) => ({
      item_id: line.id,
      sku: line.sku,
      name: line.product_name,
      location_name: line.location_name || line.location_code || '',
      planned_qty: Number(line.plan_qty) || 0,
      // Факт раздельно: перемещено в буфер возврата (Б-02) и в уценку (У-01).
      fact_b02: factQty(line.fact_buffer_qty, [
        line.warehouse_actual_qty,
        line.plan_qty,
      ]),
      fact_u01: factQty(line.fact_markdown_qty, []),
      comment: cleanWarehouseComment(line),
      // Расшифровка по поставщикам: агент может указать, у кого именно
      // недостача, а не только «позиция № 3».
      suppliers: (line.suppliers || []).map((supplier) => ({
        supplier_id: supplier.supplier_id,
        supplier_name: supplier.name,
        supply_numbers: supplier.supply_numbers || '',
        planned_qty: Number(supplier.planned_qty) || 0,
        fact_b02: factQty(supplier.fact_buffer_qty, [
          supplier.actual_qty,
          supplier.planned_qty,
        ]),
        fact_u01: factQty(supplier.fact_markdown_qty, []),
        comment: supplier.comment || '',
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Входящий контракт: валидация
// ---------------------------------------------------------------------------
function parseCallbackPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw httpError(400, 'Некорректное тело callback');
  }

  const taskId = raw.task_id;
  if (
    taskId === null ||
    taskId === undefined ||
    String(taskId).trim() === ''
  ) {
    throw httpError(400, 'Не указан task_id');
  }

  const analysis = raw.analysis;
  if (!analysis || typeof analysis !== 'object' || Array.isArray(analysis)) {
    throw httpError(400, 'Не передан блок analysis');
  }

  const rawItems = Array.isArray(analysis.items_analysis)
    ? analysis.items_analysis
    : [];

  const items = rawItems.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw httpError(400, 'Некорректная строка items_analysis');
    }
    const itemId = entry.item_id;
    if (itemId === null || itemId === undefined || String(itemId).trim() === '') {
      throw httpError(400, 'В items_analysis не указан item_id');
    }

    const reason = entry.reason === undefined || entry.reason === null
      ? 'none'
      : String(entry.reason);
    if (!isKnownReason(reason)) {
      throw httpError(400, `Неизвестный код расхождения: ${reason}`);
    }

    let verifiedQty = null;
    if (entry.verified_qty !== undefined && entry.verified_qty !== null) {
      const value = Number(entry.verified_qty);
      if (!Number.isInteger(value) || value < 0) {
        throw httpError(400, 'verified_qty должен быть целым неотрицательным');
      }
      verifiedQty = value;
    }

    return {
      item_id: String(itemId),
      sku: entry.sku ? String(entry.sku) : null,
      verified_qty: verifiedQty,
      reason,
      requires_manual_check: Boolean(entry.requires_manual_check),
      note: entry.note ? String(entry.note).slice(0, 4000) : null,
      // Расшифровка комментария склада (например, после исправления
      // раскладки клавиатуры). Необязательное поле.
      decoded_comment:
        entry.decoded_comment && String(entry.decoded_comment).trim()
          ? String(entry.decoded_comment).trim().slice(0, 4000)
          : null,
    };
  });

  return {
    taskId: String(taskId),
    hasDiscrepancies: Boolean(analysis.has_discrepancies),
    requiresManualCheck: Boolean(analysis.requires_manual_check),
    summary: analysis.summary_for_mtz
      ? String(analysis.summary_for_mtz).slice(0, 8000)
      : null,
    items,
  };
}

// Позиция считается «чистой», если агент не нашёл расхождений и не просит
// ручную проверку. Такие позиции сразу уходят на согласование поставщику.
function itemIsClean(item, requiresManualCheck) {
  const reason = item.reason || 'none';
  return reason === 'none' && !requiresManualCheck;
}

// ИИ возвращает verified_qty на строку задания, а внутри неё может быть
// несколько поставщиков/партий. Фактическое количество распределяется
// «каскадом» по поставкам в порядке убывания плана: сначала закрывается
// самая крупная поставка, остаток — следующей. Пример: план 7 + 3, факт 8
// даёт 7 + 1. Сверх плана не распределяется.
async function distributeVerifiedQty(
  client,
  movementId,
  itemId,
  verifiedQty
) {
  const { rows } = await client.query(
    `SELECT id, plan_qty, actual_qty
     FROM return_movement_item_supplier
     WHERE movement_id = $1 AND item_id = $2
     ORDER BY plan_qty DESC, id`,
    [movementId, itemId]
  );
  if (!rows.length) return;

  let remaining = Math.max(0, Math.trunc(verifiedQty));

  for (const row of rows) {
    const plan = Math.max(0, Number(row.plan_qty) || 0);
    const qty = Math.min(remaining, plan);
    remaining -= qty;

    await client.query(
      `UPDATE return_movement_item_supplier
       SET verified_qty = $2
       WHERE id = $1 AND movement_id = $3`,
      [row.id, qty, movementId]
    );
  }
}

// ---------------------------------------------------------------------------
// Фабрика адаптера
// ---------------------------------------------------------------------------
function createBufferAuditAdapter(options = {}) {
  const pool = options.pool;
  if (!pool) throw new Error('BufferAuditAgentAdapter: не передан пул PostgreSQL');

  const logger = options.logger || console;
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const webhookUrl = (env.BUFFER_AGENT_WEBHOOK_URL || '').trim();
  const secret = env.BUFFER_AGENT_SECRET || '';
  const baseUrl = (env.APP_BASE_URL || '').replace(/\/+$/, '');
  const callbackUrl = `${baseUrl}/api/integrations/buffer-audit/callback`;

  // Исходящий вызов. Никогда не бросает исключение наружу: ошибка агента
  // логируется, но не блокирует сохранённые данные логиста.
  async function dispatchTaskForAudit(movement) {
    if (!webhookUrl) {
      logger.warn(
        '[buffer-agent] BUFFER_AGENT_WEBHOOK_URL не задан — отправка пропущена'
      );
      return { ok: false, skipped: true };
    }

    const payload = buildDispatchPayload(movement, callbackUrl);

    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Secret': secret,
        },
        body: JSON.stringify(payload),
      });

      if (!response || !response.ok) {
        logger.error(
          `[buffer-agent] вебхук ответил ${response ? response.status : 'нет ответа'} ` +
          `по заданию ${movement.number}`
        );
        return { ok: false, status: response ? response.status : null };
      }

      logger.log(
        `[buffer-agent] задание ${movement.number} отправлено на проверку ` +
        `(${payload.items.length} поз.)`
      );
      return { ok: true, status: response.status };
    } catch (error) {
      logger.error(
        `[buffer-agent] не удалось отправить задание ${movement.number}: ` +
        `${error.message}`
      );
      return { ok: false, error: error.message };
    }
  }

  // Входящий callback: маппинг analysis обратно на колонки и статусы позиций.
  async function handleAuditCallback(rawPayload) {
    const payload = parseCallbackPayload(rawPayload);
    const movementId = Number(payload.taskId);
    if (!Number.isInteger(movementId) || movementId <= 0) {
      throw httpError(400, 'Некорректный task_id');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: movementRows } = await client.query(
        `SELECT id, number, facility_id, task_status, completed_at, audit_at
         FROM return_movement
         WHERE id = $1
         FOR UPDATE`,
        [movementId]
      );
      const movement = movementRows[0];
      if (!movement) {
        throw httpError(404, 'Задание не найдено');
      }

      // Идемпотентность: повторный callback после обработки ничего не меняет.
      if (movement.audit_at) {
        await client.query('ROLLBACK');
        return { ok: true, alreadyProcessed: true, items: 0 };
      }

      // Проверку применяем только после того, как логист внёс факт: иначе
      // callback обогнал бы сабмит и заблокировал ссылку.
      if (!movement.completed_at) {
        throw httpError(
          409,
          'Логист ещё не внёс фактические данные',
          'NOT_SUBMITTED'
        );
      }

      const { rows: itemRows } = await client.query(
        `SELECT id, batch_ids, plan_qty, warehouse_actual_qty
         FROM return_movement_item
         WHERE movement_id = $1`,
        [movementId]
      );
      const itemById = new Map(itemRows.map((row) => [String(row.id), row]));

      const doubtItemIds = new Set();

      for (const item of payload.items) {
        const row = itemById.get(item.item_id);
        if (!row) continue;

        const reason = item.reason || 'none';
        // Ручная проверка нужна при явном флаге ИИ или подозрении на
        // опечатку. Обычная недостача/брак при уверенном ответе не блокируют
        // автоматическую отправку партии поставщику.
        const requiresManualCheck =
          Boolean(item.requires_manual_check) || reason === 'typo_suspected';
        if (requiresManualCheck) doubtItemIds.add(String(row.id));

        await client.query(
          `UPDATE return_movement_item
           SET verified_qty = COALESCE($2, verified_qty),
               discrepancy_reason = $3,
               ai_note = $4,
               decoded_comment = $5,
               requires_manual_check = $6
           WHERE id = $1 AND movement_id = $7`,
          [
            row.id,
            item.verified_qty,
            item.reason,
            item.note,
            item.decoded_comment,
            requiresManualCheck,
            movementId,
          ]
        );

        // Подтверждённое ИИ количество распределяем по строкам поставщиков,
        // чтобы batch_count по каждой партии получил именно verified_qty,
        // а не фактическое количество логиста.
        if (item.verified_qty !== null && item.verified_qty !== undefined) {
          await distributeVerifiedQty(
            client,
            movementId,
            row.id,
            Number(item.verified_qty) || 0
          );
        }
      }

      // Статусы и подтверждённый остаток считаем по каждой партии через все
      // места хранения задания тем же правилом, что и при ручном завершении.
      const { stats } = await loadMovementBatchStats(client, movementId);
      const statusByBatch = computeMovementBatchStatuses(stats, doubtItemIds);

      await applyMovementBatchStatuses(
        client,
        stats,
        statusByBatch,
        movement.facility_id,
        'ИИ-контролёр'
      );
      await syncMovementBatchCounts(
        client,
        stats,
        'ИИ-контролёр',
        movement.facility_id
      );

      await client.query(
        `UPDATE return_movement
         SET ai_summary = $2,
             has_discrepancies = $3,
             requires_manual_check = $4,
             task_status = 'completed',
             completed_at = COALESCE(completed_at, now()),
             audit_at = now()
         WHERE id = $1`,
        [
          movementId,
          payload.summary,
          payload.hasDiscrepancies,
          payload.requiresManualCheck,
        ]
      );

      await client.query('COMMIT');

      logger.log(
        `[buffer-agent] проверка задания ${movement.number}: позиций ` +
        `${payload.items.length}, расхождения ${payload.hasDiscrepancies ? 'есть' : 'нет'}`
      );

      return {
        ok: true,
        alreadyProcessed: false,
        items: payload.items.length,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    dispatchTaskForAudit,
    handleAuditCallback,
    webhookUrl,
    callbackUrl,
    hasWebhook: Boolean(webhookUrl),
  };
}

module.exports = {
  createBufferAuditAdapter,
  buildDispatchPayload,
  parseCallbackPayload,
  itemIsClean,
  generateToken,
  safeEqual,
  expiryFrom,
  reasonLabel,
  REASON_CODES,
  REASON_LABELS,
  DEFAULT_EXPIRY_HOURS,
};
