const test = require('node:test');
const assert = require('node:assert/strict');

const {
  rowNeedsAttention,
  itemNeedsAttention,
  blockAllPlanClean,
  shouldShowBatchQuickPanel,
} = require('../public/movement-drawer');

test('чистая строка «По плану» не подсвечивается даже с комментарием и ai_note', () => {
  const item = {
    discrepancy_reason: 'none',
    requires_manual_check: false,
    ai_note: 'Количество соответствует плану',
    comment: 'Комментарий склада проверен',
    plan_clean: false,
  };
  const supplier = {
    planned_qty: 4,
    fact_buffer_qty: 4,
    fact_markdown_qty: 0,
    verified_qty: 4,
    comment: 'Проверили ячейку',
    plan_clean: true,
  };

  assert.equal(rowNeedsAttention(item, supplier), false);
  assert.equal(itemNeedsAttention({ ...item, plan_clean: true }), false);
});

test('проблемные строки по-прежнему требуют внимания', () => {
  const item = {
    discrepancy_reason: 'shortage',
    requires_manual_check: false,
    plan_clean: false,
  };
  const supplier = {
    planned_qty: 2,
    fact_buffer_qty: 1,
    fact_markdown_qty: 0,
    verified_qty: 1,
    plan_clean: false,
  };

  assert.equal(rowNeedsAttention(item, supplier), true);
});

test('блок подтверждения скрывается только если все строки партии чистые', () => {
  const clean = { item: { plan_clean: true }, supplier: { plan_clean: true } };
  const dirty = { item: { plan_clean: false }, supplier: { plan_clean: false } };

  assert.equal(blockAllPlanClean([clean, clean]), true);
  assert.equal(blockAllPlanClean([dirty, clean, clean]), false);
  assert.equal(blockAllPlanClean([]), false);
});

test('панель подтверждения показывается для awaiting_submission без остатка', () => {
  const clean = { item: { plan_clean: true }, supplier: { plan_clean: true } };
  const dirty = { item: { plan_clean: false }, supplier: { plan_clean: false } };

  // Историческое задание ПЗ-000004: все строки «По плану», статус ожидает
  // отправки, но batch_count не сохранён — сотруднику нужно подтвердить остаток.
  assert.equal(
    shouldShowBatchQuickPanel([clean, clean], {
      status: 'awaiting_submission',
      qty_counted: null,
    }),
    true
  );
  // Остаток уже подтверждён — панель для чистой партии не нужна.
  assert.equal(
    shouldShowBatchQuickPanel([clean, clean], {
      status: 'awaiting_submission',
      qty_counted: 4,
    }),
    false
  );
  // Партия с расхождениями, которую посчитали автоматически, показывает
  // панель, пока сотрудник не подтвердил количество.
  assert.equal(
    shouldShowBatchQuickPanel([dirty, clean], {
      status: 'awaiting_submission',
      qty_counted: 4,
      employee_confirmed: false,
    }),
    true
  );
  // После подтверждения сотрудником панель по партии не показываем снова,
  // даже если строки с расхождениями остались не «По плану».
  assert.equal(
    shouldShowBatchQuickPanel([dirty, clean], {
      status: 'awaiting_submission',
      qty_counted: 15,
      employee_confirmed: true,
    }),
    false
  );
  // Партия, ожидающая подтверждения, по-прежнему показывает панель.
  assert.equal(
    shouldShowBatchQuickPanel([dirty, clean], {
      status: 'awaiting_confirmation',
      qty_counted: null,
      employee_confirmed: false,
    }),
    true
  );
  // По уже обработанной партии решение не предлагаем.
  assert.equal(
    shouldShowBatchQuickPanel([clean, clean], {
      status: 'processing_completed',
      qty_counted: null,
    }),
    false
  );
});
