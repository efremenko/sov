// Сборка резюме ИИ-контролёра на стороне сервиса.
//
// Модель отдаёт только классификацию позиций (reason, verified_qty,
// requires_manual_check). Группировку по SKU, счётчики, приоритеты и
// формулировки определяет сервис, чтобы резюме не расходилось с логикой
// заданий и не зависело от формулировок в промпте.

const GROUP_ORDER = ['damaged', 'discrepancy', 'data_error', 'unknown'];

const GROUP_LABELS = {
  damaged:
    'Повреждённые позиции, возврат поставщику по договору невозможен',
  discrepancy:
    'Выявлены расхождения (недостача, излишек или подтверждено меньше факта)',
  data_error: 'Возможна ошибка в данных',
  unknown: 'ИИ-контролёр не смог определить проблему',
};

// Приоритет при разных статусах у одного SKU в нескольких местах хранения:
// конкретная проблема важнее более общей.
const GROUP_RANK = {
  damaged: 4,
  discrepancy: 3,
  data_error: 2,
  unknown: 1,
  clean: 0,
};

function nullableInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

// «для 1 позиции», «для 2 позиций», «для 21 позиции».
function positionsGenitive(count) {
  return count % 10 === 1 && count % 100 !== 11 ? 'позиции' : 'позиций';
}

// Статус одной строки (места хранения). Приоритет внутри одной строки:
// конкретная причина от ИИ → расхождение по фактам → флаг ручной проверки.
function classifyRow(row) {
  const rawReason = row.discrepancy_reason;
  const reason =
    rawReason === null || rawReason === undefined || rawReason === ''
      ? 'none'
      : String(rawReason);

  if (reason === 'defect' || reason === 'damaged_packaging') return 'damaged';
  if (reason === 'shortage') return 'discrepancy';
  if (reason === 'typo_suspected') return 'data_error';
  if (reason === 'other') return 'unknown';
  if (reason !== 'none') return 'unknown';

  const planned =
    nullableInt(row.plan_qty) ?? nullableInt(row.planned_qty) ?? 0;
  const buffer =
    nullableInt(row.fact_buffer_qty) ??
    nullableInt(row.warehouse_actual_qty) ??
    nullableInt(row.actual_qty) ??
    0;
  const markdown = nullableInt(row.fact_markdown_qty) ?? 0;
  const found = buffer + markdown;

  // Недостача (включая нулевой факт) и излишек.
  if (found !== planned) return 'discrepancy';

  // Подтверждено меньше фактического объёма в буфере.
  const verified = nullableInt(row.verified_qty);
  if (verified !== null && verified < buffer) return 'discrepancy';

  // Ручная проверка без конкретной причины.
  if (row.requires_manual_check) return 'data_error';

  return 'clean';
}

function buildMovementAiSummary(items) {
  if (!Array.isArray(items) || !items.length) return null;

  // Строки задания сортируем по line_no; при равных/незаданных номерах
  // сохраняем исходный порядок.
  const ordered = items
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = Number(left.row.line_no);
      const b = Number(right.row.line_no);
      if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return a - b;
      return left.index - right.index;
    })
    .map((entry) => entry.row);

  const bySku = new Map();
  let order = 0;

  for (const row of ordered) {
    const rawSku = String(row.sku || '').trim();
    const sku =
      rawSku || `#${row.item_id !== undefined ? row.item_id : order + 1}`;
    const group = classifyRow(row);
    const existing = bySku.get(sku);
    if (!existing) {
      bySku.set(sku, { sku, group, order: order++ });
    } else if (GROUP_RANK[group] > GROUP_RANK[existing.group]) {
      existing.group = group;
    }
  }

  const grouped = new Map(GROUP_ORDER.map((group) => [group, []]));
  const clean = [];
  for (const entry of bySku.values()) {
    if (entry.group === 'clean') clean.push(entry.sku);
    else grouped.get(entry.group).push(entry.sku);
  }

  const activeGroups = GROUP_ORDER.filter(
    (group) => grouped.get(group).length
  );
  const problemCount = activeGroups.reduce(
    (sum, group) => sum + grouped.get(group).length,
    0
  );

  const groups = {
    damaged: grouped.get('damaged'),
    discrepancy: grouped.get('discrepancy'),
    data_error: grouped.get('data_error'),
    unknown: grouped.get('unknown'),
    clean,
  };

  if (!problemCount) {
    return {
      text: 'Расхождений нет — возврат подтверждён в полном объёме.',
      has_discrepancies: false,
      groups,
    };
  }

  const lines = [
    `Нужно ваше решение по объёму возврата для ${problemCount} ` +
      positionsGenitive(problemCount),
  ];

  for (const group of activeGroups) {
    lines.push(
      `• ${GROUP_LABELS[group]} — ${grouped.get(group).join(', ')}.`
    );
  }

  if (clean.length) {
    lines.push('');
    lines.push(
      clean.length === 1
        ? 'По оставшейся позиции расхождений нет — возврат подтверждён в полном объёме.'
        : `По остальным ${clean.length} позициям расхождений нет — возврат подтверждён в полном объёме.`
    );
  }

  return {
    text: lines.join('\n'),
    has_discrepancies: true,
    groups,
  };
}

module.exports = {
  buildMovementAiSummary,
  classifyRow,
  GROUP_LABELS,
};
