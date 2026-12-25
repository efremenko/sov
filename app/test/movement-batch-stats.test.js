const test = require('node:test');
const assert = require('node:assert/strict');

const {
  aggregateMovementBatchStats,
  computeMovementBatchStatuses,
  batchReturnableQty,
  planCleanRow,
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

test('чистая строка «По плану»: план = Б-02, У-01 = 0, подтверждено ИИ', () => {
  const item = {
    discrepancy_reason: 'none',
    requires_manual_check: false,
    // Пояснение агента и комментарий склада не делают строку проблемной,
    // если ИИ по результатам их анализа вынес «По плану».
    ai_note: 'Количество соответствует плану',
    comment: 'Проверили витрину полностью',
    suppliers: [
      {
        planned_qty: 4,
        fact_buffer_qty: 4,
        fact_markdown_qty: 0,
        verified_qty: 4,
      },
    ],
  };

  assert.equal(planCleanRow(item, item.suppliers[0]), true);
  assert.equal(planCleanRow(item, null), true);
  // Если агент не прислал verified_qty, расчёт использует факт Б-02.
  assert.equal(
    planCleanRow(item, {
      ...item.suppliers[0],
      verified_qty: null,
    }),
    true
  );
});

test('строка без разбивки по поставщикам считается чистой по тем же правилам', () => {
  assert.equal(
    planCleanRow(
      {
        discrepancy_reason: 'none',
        requires_manual_check: false,
        planned_qty: 2,
        fact_buffer_qty: 2,
        fact_markdown_qty: 0,
        verified_qty: 2,
      },
      null
    ),
    true
  );
});

test('недостача, брак, ручная проверка и меньшее подтверждение не чистые; уценка при плане = Б-02 + У-01 чистая', () => {
  const base = {
    discrepancy_reason: 'none',
    requires_manual_check: false,
    suppliers: [
      {
        planned_qty: 4,
        fact_buffer_qty: 4,
        fact_markdown_qty: 0,
        verified_qty: 4,
      },
    ],
  };

  assert.equal(
    planCleanRow(
      { ...base, discrepancy_reason: 'shortage' },
      base.suppliers[0]
    ),
    false
  );
  assert.equal(
    planCleanRow(
      { ...base, requires_manual_check: true },
      base.suppliers[0]
    ),
    false
  );
  assert.equal(
    planCleanRow(base, {
      planned_qty: 4,
      fact_buffer_qty: 3,
      fact_markdown_qty: 0,
      verified_qty: 3,
    }),
    false
  );
  // Уценка не делает строку проблемной, если план равен сумме Б-02 и У-01,
  // а ИИ подтвердил весь факт в буфере.
  assert.equal(
    planCleanRow(base, {
      planned_qty: 4,
      fact_buffer_qty: 3,
      fact_markdown_qty: 1,
      verified_qty: 3,
    }),
    true
  );
  // А вот если план не сходится с суммой фактов — это уже расхождение.
  assert.equal(
    planCleanRow(base, {
      planned_qty: 4,
      fact_buffer_qty: 2,
      fact_markdown_qty: 1,
      verified_qty: 2,
    }),
    false
  );
  assert.equal(
    planCleanRow(base, {
      planned_qty: 4,
      fact_buffer_qty: 4,
      fact_markdown_qty: 0,
      verified_qty: 3,
    }),
    false
  );
});

test('смешанная партия: чистые места «По плану» не смешиваются с проблемными', () => {
  const items = [
    {
      discrepancy_reason: 'shortage',
      requires_manual_check: false,
      suppliers: [
        {
          planned_qty: 2,
          fact_buffer_qty: 1,
          fact_markdown_qty: 0,
          verified_qty: 1,
        },
      ],
    },
    {
      discrepancy_reason: 'defect',
      requires_manual_check: false,
      suppliers: [
        {
          planned_qty: 1,
          fact_buffer_qty: 0,
          fact_markdown_qty: 1,
          verified_qty: 0,
        },
      ],
    },
    {
      discrepancy_reason: 'none',
      requires_manual_check: false,
      ai_note: 'В порядке',
      suppliers: [
        {
          planned_qty: 4,
          fact_buffer_qty: 4,
          fact_markdown_qty: 0,
          verified_qty: 4,
        },
      ],
    },
    {
      discrepancy_reason: 'none',
      requires_manual_check: false,
      suppliers: [
        {
          planned_qty: 4,
          fact_buffer_qty: 4,
          fact_markdown_qty: 0,
          verified_qty: 4,
        },
      ],
    },
  ];

  assert.deepEqual(
    items.map((item) => planCleanRow(item, item.suppliers[0])),
    [false, false, true, true]
  );
});

test('партия только из «По плану» автоматически уходит на отправку с полным возвратом', () => {
  const stats = aggregateMovementBatchStats(
    [
      { id: 1, batch_ids: [7], plan_qty: 4, fact_buffer_qty: 4, fact_markdown_qty: 0, verified_qty: 4 },
      { id: 2, batch_ids: [7], plan_qty: 4, fact_buffer_qty: 4, fact_markdown_qty: 0, verified_qty: 4 },
    ],
    []
  );

  assert.equal(computeMovementBatchStatuses(stats).get(7), 'awaiting_submission');
  assert.equal(batchReturnableQty(stats.get(7)), 8);
});
