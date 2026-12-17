const test = require('node:test');
const assert = require('node:assert/strict');

const {
  aggregateMovementBatchStats,
  computeMovementBatchStatuses,
  batchReturnableQty,
} = require('../lib/movement-batch-stats');

test('итоги по партии суммируются по всем локациям задания', () => {
  const items = [
    { id: 10, batch_ids: [1, 2], plan_qty: 6, warehouse_actual_qty: 5 },
    { id: 11, batch_ids: [1, 2], plan_qty: 4, warehouse_actual_qty: 4 },
  ];
  const suppliers = [
    {
      id: 100,
      item_id: 10,
      batch_ids: [1],
      plan_qty: 4,
      actual_qty: 3,
    },
    {
      id: 101,
      item_id: 10,
      batch_ids: [2],
      plan_qty: 2,
      actual_qty: 2,
    },
    {
      id: 102,
      item_id: 11,
      batch_ids: [1],
      plan_qty: 1,
      actual_qty: 1,
    },
    {
      id: 103,
      item_id: 11,
      batch_ids: [2],
      plan_qty: 3,
      actual_qty: 2,
    },
  ];

  const stats = aggregateMovementBatchStats(items, suppliers);
  const batch1 = stats.get(1);
  const batch2 = stats.get(2);

  assert.equal(batch1.totalPlannedQty, 5);
  assert.equal(batch1.totalActualQty, 4);
  assert.equal(batch1.totalVerifiedQty, 4);
  assert.equal(batch2.totalPlannedQty, 5);
  assert.equal(batch2.totalActualQty, 4);
  assert.equal(batch2.totalVerifiedQty, 4);

  // Обычная недостача без сомнений ИИ сразу уходит на отправку поставщику.
  const statuses = computeMovementBatchStatuses(stats);
  assert.equal(statuses.get(1), 'awaiting_submission');
  assert.equal(statuses.get(2), 'awaiting_submission');
});

test('недостача без сомнений ИИ сразу уходит на отправку', () => {
  const stats = aggregateMovementBatchStats(
    [{ id: 1, batch_ids: [7], plan_qty: 5, warehouse_actual_qty: 3 }],
    [{ item_id: 1, batch_ids: [7], plan_qty: 5, actual_qty: 3 }]
  );

  assert.equal(
    computeMovementBatchStatuses(stats).get(7),
    'awaiting_submission'
  );
});

test('излишек и нулевой остаток требуют подтверждения', () => {
  const excess = aggregateMovementBatchStats(
    [{ id: 1, batch_ids: [8], plan_qty: 2, warehouse_actual_qty: 3 }],
    [{ item_id: 1, batch_ids: [8], plan_qty: 2, actual_qty: 3 }]
  );
  assert.equal(
    computeMovementBatchStatuses(excess).get(8),
    'awaiting_confirmation'
  );

  const empty = aggregateMovementBatchStats(
    [{ id: 1, batch_ids: [9], plan_qty: 4, warehouse_actual_qty: 0 }],
    [{ item_id: 1, batch_ids: [9], plan_qty: 4, actual_qty: 0 }]
  );
  assert.equal(
    computeMovementBatchStatuses(empty).get(9),
    'awaiting_confirmation'
  );
});

test('сомнение ИИ или подозрение на опечатку требует подтверждения', () => {
  const stats = aggregateMovementBatchStats(
    [
      { id: 1, batch_ids: [7], plan_qty: 2, warehouse_actual_qty: 2 },
      { id: 2, batch_ids: [7], plan_qty: 3, warehouse_actual_qty: 2 },
    ],
    [
      { item_id: 1, batch_ids: [7], plan_qty: 2, actual_qty: 2 },
      { item_id: 2, batch_ids: [7], plan_qty: 3, actual_qty: 2 },
    ]
  );

  assert.equal(
    computeMovementBatchStatuses(stats).get(7),
    'awaiting_submission'
  );
  assert.equal(
    computeMovementBatchStatuses(stats, new Set(['2'])).get(7),
    'awaiting_confirmation'
  );
});

test('совпадение итога при расхождении по локациям не блокирует отправку', () => {
  const stats = aggregateMovementBatchStats(
    [
      { id: 1, batch_ids: [7], plan_qty: 2, warehouse_actual_qty: 2 },
      { id: 2, batch_ids: [7], plan_qty: 2, warehouse_actual_qty: 2 },
    ],
    [
      { item_id: 1, batch_ids: [7], plan_qty: 2, actual_qty: 1 },
      { item_id: 2, batch_ids: [7], plan_qty: 2, actual_qty: 3 },
    ]
  );

  const batch = stats.get(7);
  assert.equal(batch.totalPlannedQty, 4);
  assert.equal(batch.totalActualQty, 4);
  assert.equal(
    computeMovementBatchStatuses(stats).get(7),
    'awaiting_submission'
  );
});

test('verified_qty используется для подтверждённого остатка партии', () => {
  const stats = aggregateMovementBatchStats(
    [{ id: 1, batch_ids: [7], plan_qty: 5, warehouse_actual_qty: 3 }],
    [
      {
        item_id: 1,
        batch_ids: [7],
        plan_qty: 5,
        actual_qty: 3,
        verified_qty: 2,
      },
    ]
  );

  const batch = stats.get(7);
  assert.equal(batch.totalActualQty, 3);
  assert.equal(batch.totalVerifiedQty, 2);
  assert.equal(
    computeMovementBatchStatuses(stats).get(7),
    'awaiting_submission'
  );
});

test('точное совпадение по партии и локациям уходит в ожидание отправки', () => {
  const stats = aggregateMovementBatchStats(
    [
      { id: 1, batch_ids: [7], plan_qty: 2, warehouse_actual_qty: 2 },
      { id: 2, batch_ids: [7], plan_qty: 3, warehouse_actual_qty: 3 },
    ],
    [
      { item_id: 1, batch_ids: [7], plan_qty: 2, actual_qty: 2 },
      { item_id: 2, batch_ids: [7], plan_qty: 3, actual_qty: 3 },
    ]
  );

  assert.equal(
    computeMovementBatchStatuses(stats).get(7),
    'awaiting_submission'
  );
  assert.equal(
    computeMovementBatchStatuses(stats, new Set(['2'])).get(7),
    'awaiting_confirmation'
  );
});

test('устаревшие задания без разбивки по поставщикам считаются по строке', () => {
  const stats = aggregateMovementBatchStats(
    [
      { id: 5, batch_ids: [9], plan_qty: 4, warehouse_actual_qty: 4 },
      { id: 6, batch_ids: [9], plan_qty: 2, warehouse_actual_qty: 2 },
    ],
    []
  );
  const batch = stats.get(9);
  assert.equal(batch.totalPlannedQty, 6);
  assert.equal(batch.totalActualQty, 6);
  assert.equal(batch.totalVerifiedQty, 6);
  assert.equal(
    computeMovementBatchStatuses(stats).get(9),
    'awaiting_submission'
  );
});

test('количество к возврату — Б-02 (или подтверждённое ИИ) в пределах плана', () => {
  // Весь факт ушёл в уценку, в буфер (Б-02) ничего — к возврату 0.
  const markdownOnly = aggregateMovementBatchStats(
    [
      {
        id: 1,
        batch_ids: [7],
        plan_qty: 4,
        fact_buffer_qty: 0,
        fact_markdown_qty: 3,
      },
    ],
    []
  );
  assert.equal(batchReturnableQty(markdownOnly.get(7)), 0);

  // Подтверждено ИИ меньше буфера — берём подтверждённое значение.
  const verifiedLower = aggregateMovementBatchStats(
    [
      {
        id: 1,
        batch_ids: [7],
        plan_qty: 5,
        fact_buffer_qty: 3,
        fact_markdown_qty: 0,
        verified_qty: 2,
      },
    ],
    []
  );
  assert.equal(batchReturnableQty(verifiedLower.get(7)), 2);

  // Подтверждено ИИ больше буфера — ограничиваем фактом Б-02.
  const verifiedHigher = aggregateMovementBatchStats(
    [
      {
        id: 1,
        batch_ids: [7],
        plan_qty: 5,
        fact_buffer_qty: 3,
        fact_markdown_qty: 0,
        verified_qty: 8,
      },
    ],
    []
  );
  assert.equal(batchReturnableQty(verifiedHigher.get(7)), 3);

  // Больше планового остатка партии заявить нельзя.
  const overPlan = aggregateMovementBatchStats(
    [
      {
        id: 1,
        batch_ids: [7],
        plan_qty: 2,
        fact_buffer_qty: 5,
        fact_markdown_qty: 0,
      },
    ],
    []
  );
  assert.equal(batchReturnableQty(overPlan.get(7)), 2);

  // Партии нет в расчёте.
  assert.equal(batchReturnableQty(null), 0);
  assert.equal(batchReturnableQty(undefined), 0);
});
