const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildDispatchPayload,
  parseCallbackPayload,
  itemIsClean,
  generateToken,
  safeEqual,
  expiryFrom,
  reasonLabel,
  REASON_CODES,
  DEFAULT_EXPIRY_HOURS,
} = require('../lib/buffer-audit-agent');

test('токен: длина от 32 символов и уникальность', () => {
  const tokens = new Set();
  for (let i = 0; i < 100; i += 1) {
    const token = generateToken();
    assert.ok(token.length >= 32, `короткий токен: ${token.length}`);
    tokens.add(token);
  }
  assert.equal(tokens.size, 100);
});

test('safeEqual: совпадение и различие строк, устойчивость к разной длине', () => {
  assert.equal(safeEqual('secret-value', 'secret-value'), true);
  assert.equal(safeEqual('secret-value', 'secret-valuf'), false);
  assert.equal(safeEqual('short', 'much-longer-value'), false);
  assert.equal(safeEqual(undefined, 'x'), false);
});

test('expiryFrom: срок по умолчанию 72 часа', () => {
  const now = new Date('2026-12-14T00:00:00.000Z');
  const expires = expiryFrom(now);
  const hours = (expires.getTime() - now.getTime()) / 3_600_000;
  assert.equal(hours, DEFAULT_EXPIRY_HOURS);
});

test('исходящий контракт: маппинг внутренних моделей в универсальный JSON', () => {
  const movement = {
    id: 42,
    number: 'ПЗ-20261214-000001',
    facility_name: '«Сделай сам» — Новосибирск',
    facility_code: 'ST-033',
    mtz_email: 'mtz+st-033@local.test',
    lines: [
      {
        id: 7,
        sku: 'KUH-005',
        product_name: 'Смеситель с фильтром',
        plan_qty: 10,
        warehouse_actual_qty: 9,
        warehouse_comment: 'Повреждена коробка',
        note: 'Проверить упаковку',
      },
      {
        id: 8,
        sku: 'SAN-002',
        product_name: 'Душевая кабина',
        plan_qty: 5,
        warehouse_actual_qty: null,
        note: '',
      },
    ],
  };

  const payload = buildDispatchPayload(
    movement,
    'http://localhost:3000/api/integrations/buffer-audit/callback'
  );

  assert.equal(payload.task_id, 42);
  assert.equal(payload.task_number, 'ПЗ-20261214-000001');
  assert.equal(payload.store_name, '«Сделай сам» — Новосибирск');
  assert.equal(payload.mtz_email, 'mtz+st-033@local.test');
  assert.equal(
    payload.callback_url,
    'http://localhost:3000/api/integrations/buffer-audit/callback'
  );
  assert.equal(payload.items.length, 2);

  assert.deepEqual(payload.items[0], {
    item_id: 7,
    sku: 'KUH-005',
    name: 'Смеситель с фильтром',
    planned_qty: 10,
    actual_qty: 9,
    comment: 'Повреждена коробка',
    suppliers: [],
  });

  // Факт не введён — в контракт идёт плановое количество.
  assert.equal(payload.items[1].actual_qty, 5);
  assert.equal(payload.items[1].comment, '');
});

test('исходящий контракт: разбивка по поставщикам передаётся агенту', () => {
  const movement = {
    id: 77,
    number: 'ПЗ-000077',
    facility_code: 'ST-033',
    lines: [
      {
        id: 700,
        sku: 'DVE-006',
        product_name: 'Окно ПВХ 1450×1300 мм',
        plan_qty: 6,
        location_code: 'ТЗ-01',
        warehouse_actual_qty: 5,
        warehouse_comment: '',
        suppliers: [
          {
            supplier_id: 4,
            name: 'ООО «АкваТерм»',
            supply_numbers: 'П-00403',
            planned_qty: 4,
            actual_qty: 3,
            comment: 'Одна упаковка повреждена',
          },
          {
            supplier_id: 11,
            name: 'ООО «МеталлоФурнитура»',
            supply_numbers: 'П-00297',
            planned_qty: 1,
            actual_qty: 1,
            comment: '',
          },
          {
            supplier_id: 7,
            name: 'ООО «ПлитТорг»',
            supply_numbers: 'П-00350',
            planned_qty: 1,
            actual_qty: 1,
            comment: '',
          },
        ],
      },
    ],
  };

  const payload = buildDispatchPayload(movement, 'https://example.test/cb');
  const suppliers = payload.items[0].suppliers;
  assert.equal(suppliers.length, 3);
  assert.deepEqual(suppliers[0], {
    supplier_id: 4,
    supplier_name: 'ООО «АкваТерм»',
    supply_numbers: 'П-00403',
    planned_qty: 4,
    actual_qty: 3,
    comment: 'Одна упаковка повреждена',
  });
  // Сумма факта по поставщикам равна факту позиции.
  assert.equal(
    suppliers.reduce((sum, s) => sum + s.actual_qty, 0),
    payload.items[0].actual_qty
  );
});

test('входящий контракт: корректный payload разбирается в нормализованные поля', () => {  const parsed = parseCallbackPayload({
    task_id: 42,
    analysis: {
      has_discrepancies: true,
      requires_manual_check: true,
      summary_for_mtz: 'Недостача по двум позициям',
      items_analysis: [
        {
          item_id: 7,
          sku: 'KUH-005',
          verified_qty: 8,
          reason: 'shortage',
          requires_manual_check: true,
          note: 'Не хватает одной упаковки',
        },
        { item_id: 8, verified_qty: 5 },
      ],
    },
  });

  assert.equal(parsed.taskId, '42');
  assert.equal(parsed.hasDiscrepancies, true);
  assert.equal(parsed.requiresManualCheck, true);
  assert.equal(parsed.summary, 'Недостача по двум позициям');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].reason, 'shortage');
  assert.equal(parsed.items[0].requires_manual_check, true);
  assert.equal(parsed.items[1].reason, 'none');
  assert.equal(parsed.items[1].requires_manual_check, false);
  assert.equal(parsed.items[1].verified_qty, 5);
});

test('входящий контракт: некорректные payload отклоняются 400', () => {
  assert.throws(() => parseCallbackPayload(null), (error) => error.status === 400);
  assert.throws(
    () => parseCallbackPayload({ analysis: {} }),
    (error) => error.status === 400
  );
  assert.throws(
    () => parseCallbackPayload({ task_id: 1 }),
    (error) => error.status === 400
  );
  assert.throws(
    () =>
      parseCallbackPayload({
        task_id: 1,
        analysis: { items_analysis: [{ item_id: 5, reason: 'unknown' }] },
      }),
    (error) => error.status === 400
  );
  assert.throws(
    () =>
      parseCallbackPayload({
        task_id: 1,
        analysis: { items_analysis: [{ item_id: 5, verified_qty: -1 }] },
      }),
    (error) => error.status === 400
  );
});

test('классификация позиции: чистая только без расхождения и без ручной проверки', () => {
  assert.equal(itemIsClean({ reason: 'none' }, false), true);
  assert.equal(itemIsClean({ reason: 'none' }, true), false);
  assert.equal(itemIsClean({ reason: 'shortage' }, false), false);
  assert.equal(itemIsClean({ reason: 'damaged_packaging' }, true), false);
});

test('метки причин расхождения', () => {
  assert.equal(reasonLabel('shortage'), 'Недостача');
  assert.equal(reasonLabel('damaged_packaging'), 'Повреждена упаковка');
  assert.equal(reasonLabel('unknown-code'), 'Другое');
});

test('исходящий контракт: ручное завершение сохраняет нулевой факт', () => {
  const movement = {
    id: 90,
    number: 'ПЗ-20261214-000090',
    facility_code: 'ST-007',
    mtz_email: 'mtz+st-007@local.test',
    lines: [
      {
        id: 501,
        sku: 'HRA-007',
        product_name: 'Стеллаж 4 полки',
        plan_qty: 5,
        // Логист завершил подсчёт в карточке и указал 0 — это не «факт не введён».
        warehouse_actual_qty: 0,
        warehouse_comment: 'Не нашли на месте',
        note: 'Проверить витрину',
      },
    ],
  };

  const payload = buildDispatchPayload(movement, 'https://example.test/cb');

  // Нет названия магазина — в контракт идёт код точки.
  assert.equal(payload.store_name, 'ST-007');
  assert.equal(payload.items[0].actual_qty, 0);
  assert.equal(payload.items[0].comment, 'Не нашли на месте');
});

test('исходящий контракт: пустое задание даёт пустой массив позиций', () => {
  const payload = buildDispatchPayload(
    { id: 1, number: 'ПЗ-1', facility_name: 'Магазин' },
    'https://example.test/cb'
  );
  assert.deepEqual(payload.items, []);
  assert.equal(payload.mtz_email, '');
});

test('входящий контракт: отсутствующие поля анализа безопасны', () => {
  const parsed = parseCallbackPayload({
    task_id: 'PZ-1',
    analysis: {},
  });
  assert.deepEqual(parsed.items, []);
  assert.equal(parsed.summary, null);
  assert.equal(parsed.hasDiscrepancies, false);
  assert.equal(parsed.requiresManualCheck, false);
});

test('входящий контракт: нулевой verified_qty сохраняется, reason по умолчанию none', () => {
  const parsed = parseCallbackPayload({
    task_id: 7,
    analysis: {
      items_analysis: [{ item_id: 1, verified_qty: 0 }],
    },
  });
  assert.equal(parsed.items[0].verified_qty, 0);
  assert.equal(parsed.items[0].reason, 'none');
  assert.equal(parsed.items[0].note, null);
});

test('коды причин: у каждого кода есть метка', () => {
  REASON_CODES.forEach((code) => {
    assert.ok(reasonLabel(code), `нет метки для ${code}`);
  });
});
