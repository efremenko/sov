const test = require('node:test');
const assert = require('node:assert/strict');

const { buildMovementAiSummary } = require('../lib/movement-ai-summary');

function row(overrides = {}) {
  return {
    line_no: 1,
    sku: 'sku',
    plan_qty: 1,
    fact_buffer_qty: 1,
    fact_markdown_qty: 0,
    verified_qty: 1,
    discrepancy_reason: 'none',
    requires_manual_check: false,
    ...overrides,
  };
}

test('резюме: все позиции чистые, включая уценку при план = Б-02 + У-01', () => {
  const summary = buildMovementAiSummary([
    row({ line_no: 1, sku: 'sku_X' }),
    row({
      line_no: 2,
      sku: 'sku_Y',
      plan_qty: 5,
      fact_buffer_qty: 4,
      fact_markdown_qty: 1,
      verified_qty: 4,
    }),
  ]);

  assert.equal(summary.has_discrepancies, false);
  assert.equal(
    summary.text,
    'Расхождений нет — возврат подтверждён в полном объёме.'
  );
  assert.deepEqual(summary.groups.clean, ['sku_X', 'sku_Y']);
});

test('резюме: группы по приоритету и порядку строк задания', () => {
  const summary = buildMovementAiSummary([
    row({
      line_no: 3,
      sku: 'sku_D',
      discrepancy_reason: 'typo_suspected',
    }),
    row({
      line_no: 1,
      sku: 'sku_A',
      plan_qty: 5,
      fact_buffer_qty: 2,
      verified_qty: 2,
      discrepancy_reason: 'shortage',
    }),
    row({
      line_no: 4,
      sku: 'sku_C',
      discrepancy_reason: 'defect',
    }),
    row({
      line_no: 2,
      sku: 'sku_B',
      plan_qty: 4,
      fact_buffer_qty: 5,
      verified_qty: 5,
      discrepancy_reason: 'none',
    }),
    row({ line_no: 5, sku: 'sku_F' }),
    row({ line_no: 6, sku: 'sku_G' }),
  ]);

  assert.equal(summary.has_discrepancies, true);
  assert.equal(
    summary.text,
    [
      'Нужно ваше решение по объёму возврата для 4 позиций',
      '• Повреждённые позиции, возврат поставщику по договору невозможен — sku_C.',
      '• Выявлены расхождения (недостача, излишек или подтверждено меньше факта) — sku_A, sku_B.',
      '• Возможна ошибка в данных — sku_D.',
      '',
      'По остальным 2 позициям расхождений нет — возврат подтверждён в полном объёме.',
    ].join('\n')
  );
});

test('резюме: other, ручная проверка и подтверждено меньше факта', () => {
  const summary = buildMovementAiSummary([
    row({
      line_no: 1,
      sku: 'sku_OTHER',
      discrepancy_reason: 'other',
    }),
    row({
      line_no: 2,
      sku: 'sku_MANUAL',
      requires_manual_check: true,
    }),
    row({
      line_no: 3,
      sku: 'sku_LESS',
      verified_qty: 0,
    }),
    row({
      line_no: 4,
      sku: 'sku_ZERO',
      plan_qty: 3,
      fact_buffer_qty: 0,
      verified_qty: 0,
      discrepancy_reason: 'none',
    }),
  ]);

  assert.equal(
    summary.text,
    [
      'Нужно ваше решение по объёму возврата для 4 позиций',
      '• Выявлены расхождения (недостача, излишек или подтверждено меньше факта) — sku_LESS, sku_ZERO.',
      '• Возможна ошибка в данных — sku_MANUAL.',
      '• ИИ-контролёр не смог определить проблему — sku_OTHER.',
    ].join('\n')
  );
});

test('резюме: конкретная причина важнее флага ручной проверки', () => {
  const summary = buildMovementAiSummary([
    row({
      line_no: 1,
      sku: 'sku_SHORT',
      plan_qty: 4,
      fact_buffer_qty: 2,
      verified_qty: 2,
      discrepancy_reason: 'shortage',
      requires_manual_check: true,
    }),
    row({
      line_no: 2,
      sku: 'sku_DEFECT',
      discrepancy_reason: 'defect',
      requires_manual_check: true,
    }),
    row({
      line_no: 3,
      sku: 'sku_LESS',
      verified_qty: 0,
      discrepancy_reason: 'damaged_packaging',
    }),
  ]);

  assert.deepEqual(summary.groups.damaged, ['sku_DEFECT', 'sku_LESS']);
  assert.deepEqual(summary.groups.discrepancy, ['sku_SHORT']);
  assert.deepEqual(summary.groups.data_error, []);
});

test('резюме: один SKU в нескольких местах хранения попадает в одну группу', () => {
  const summary = buildMovementAiSummary([
    row({ line_no: 1, sku: 'sku_A' }),
    row({
      line_no: 2,
      sku: 'sku_A',
      discrepancy_reason: 'damaged_packaging',
    }),
    row({ line_no: 3, sku: 'sku_B' }),
    row({
      line_no: 4,
      sku: 'sku_B',
      plan_qty: 3,
      fact_buffer_qty: 2,
      verified_qty: 2,
      discrepancy_reason: 'shortage',
    }),
    row({ line_no: 5, sku: 'sku_C' }),
  ]);

  assert.deepEqual(summary.groups.damaged, ['sku_A']);
  assert.deepEqual(summary.groups.discrepancy, ['sku_B']);
  assert.deepEqual(summary.groups.clean, ['sku_C']);
  assert.match(summary.text, /для 2 позиций/);
  assert.match(summary.text, /По оставшейся позиции расхождений нет/);
});

test('резюме: уценка не влияет, пока план сходится с Б-02 + У-01', () => {
  const clean = buildMovementAiSummary([
    row({
      plan_qty: 5,
      fact_buffer_qty: 3,
      fact_markdown_qty: 2,
      verified_qty: 3,
    }),
  ]);
  assert.equal(clean.has_discrepancies, false);

  const withShortage = buildMovementAiSummary([
    row({
      plan_qty: 5,
      fact_buffer_qty: 2,
      fact_markdown_qty: 2,
      verified_qty: 2,
      discrepancy_reason: 'shortage',
    }),
  ]);
  assert.equal(withShortage.has_discrepancies, true);
  assert.deepEqual(withShortage.groups.discrepancy, ['sku']);
});

test('резюме: заголовок и финальная строка в единственном числе', () => {
  const summary = buildMovementAiSummary([
    row({
      line_no: 1,
      sku: 'sku_A',
      plan_qty: 3,
      fact_buffer_qty: 2,
      verified_qty: 2,
      discrepancy_reason: 'shortage',
    }),
    row({ line_no: 2, sku: 'sku_B' }),
  ]);

  assert.equal(
    summary.text,
    [
      'Нужно ваше решение по объёму возврата для 1 позиции',
      '• Выявлены расхождения (недостача, излишек или подтверждено меньше факта) — sku_A.',
      '',
      'По оставшейся позиции расхождений нет — возврат подтверждён в полном объёме.',
    ].join('\n')
  );
});

test('резюме: пустой список позиций не даёт текста', () => {
  assert.equal(buildMovementAiSummary([]), null);
  assert.equal(buildMovementAiSummary(null), null);
});
