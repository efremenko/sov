const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isEligible,
  effectiveQty,
  groupEligible,
  buildAgreementNumber,
  agreementDateIso,
  checkAgreementAccess,
} = require('../lib/agreement-rules');
const { lineNet, amountToWordsRu } = require('../lib/money-ru');
const { buildAgreementCalculation } = require('../lib/agreement-calc');

function item(overrides = {}) {
  return {
    decision: 'approved',
    qty: 10,
    qty_approved: 10,
    supplier_id: 3,
    shipping_facility_id: 43,
    shipping_method: 'store',
    ...overrides,
  };
}

test('порог 70%: граница 70.0% проходит', () => {
  assert.equal(isEligible(item({ qty: 10, qty_approved: 7 })), true);
  assert.equal(isEligible(item({ qty: 1000, qty_approved: 700 })), true);
});

test('порог 70%: 69.9% не проходит', () => {
  assert.equal(isEligible(item({ qty: 1000, qty_approved: 699 })), false);
  assert.equal(isEligible(item({ qty: 10, qty_approved: 6 })), false);
});

test('порог 70%: дробные доли считаются целочисленно', () => {
  // 3 * 0.7 = 2.1 — округление вверх до 2 не проходит, до 3 проходит.
  assert.equal(isEligible(item({ qty: 3, qty_approved: 2 })), false);
  assert.equal(isEligible(item({ qty: 3, qty_approved: 3 })), true);
  assert.equal(isEligible(item({ qty: 7, qty_approved: 5 })), true);
  assert.equal(isEligible(item({ qty: 7, qty_approved: 4 })), false);
});

test('порог 70%: без изменения берётся запрошенное количество', () => {
  const value = item({ qty: 10, qty_approved: null });
  assert.equal(effectiveQty(value), 10);
  assert.equal(isEligible(value), true);
});

test('порог 70%: отказ и нулевое количество не проходят', () => {
  assert.equal(isEligible(item({ decision: 'rejected' })), false);
  assert.equal(isEligible(item({ qty: 10, qty_approved: 0 })), false);
  assert.equal(isEligible(item({ qty: 0, qty_approved: 0 })), false);
});

test('группировка по поставщику, точке отгрузки и способу', () => {
  const groups = groupEligible([
    item({ id: 1, supplier_id: 3, shipping_facility_id: 43, shipping_method: 'store' }),
    item({ id: 2, supplier_id: 3, shipping_facility_id: 43, shipping_method: 'store' }),
    item({ id: 3, supplier_id: 3, shipping_facility_id: 10, shipping_method: 'rc' }),
    item({ id: 4, supplier_id: 4, shipping_facility_id: 43, shipping_method: 'store' }),
    // Ниже порога и решение отсутствует — в группы не попадают.
    item({ id: 5, qty: 10, qty_approved: 6 }),
    item({ id: 6, decision: null }),
  ]);

  assert.equal(groups.length, 3);
  const byKey = new Map(groups.map((group) => [group.key, group]));
  assert.equal(byKey.get('3:43:store').items.length, 2);
  assert.equal(byKey.get('3:10:rc').items.length, 1);
  assert.equal(byKey.get('4:43:store').items.length, 1);
});

test('группировка пропускает позиции без точки отгрузки', () => {
  const groups = groupEligible([
    item({ shipping_facility_id: null }),
    item({ shipping_method: null }),
  ]);
  assert.equal(groups.length, 0);
});

test('номер соглашения: короткий формат СВ-XXXXXX', () => {
  assert.equal(buildAgreementNumber(1), 'СВ-000001');
  assert.equal(buildAgreementNumber(42), 'СВ-000042');
  assert.equal(buildAgreementNumber(123456), 'СВ-123456');
  assert.match(buildAgreementNumber(7), /^СВ-\d{6}$/);
});

test('дата по московскому времени', () => {
  // 2026-12-13T22:30:00Z = 2026-12-14 01:30 MSK.
  assert.equal(
    agreementDateIso(new Date('2026-12-13T22:30:00Z'), 'Europe/Moscow'),
    '2026-12-14'
  );
  assert.equal(
    agreementDateIso(new Date('2026-12-13T20:30:00Z'), 'Europe/Moscow'),
    '2026-12-13'
  );
});

test('деньги: стоимость строки и сумма прописью', () => {
  assert.equal(lineNet(9, '4702.50').toFixed(2), '42322.50');
  assert.equal(amountToWordsRu('42322.50'), 'Сорок две тысячи триста двадцать два рубля 50 копеек');
});

test('расчёт соглашения: подытоги по магазинам и общий итог', () => {
  const calculation = buildAgreementCalculation(
    [
      {
        id: 1,
        request_id: 2,
        line_no: 1,
        qty: 10,
        qty_approved: 9,
        unit_price: '4702.50',
        sku: 'KUH-005',
        supplier_article: 'АРТ-003-0053',
        product_name: 'Смеситель с фильтром',
        facility_id: 43,
        facility_code: 'ST-033',
        facility_name: '«Сделай сам» — Новосибирск',
        facility_address: 'Новосибирск, ул. Советская, д. 65',
        request_number: 'ЗВ-000002',
      },
      {
        id: 2,
        request_id: 2,
        line_no: 2,
        qty: 4,
        qty_approved: 4,
        unit_price: '100.00',
        sku: 'ABC-001',
        product_name: 'Товар',
        facility_id: 10,
        facility_code: 'ST-001',
        facility_name: '«Сделай сам» — Москва',
        facility_address: 'Москва',
        request_number: 'ЗВ-000002',
      },
    ]
  );

  assert.equal(calculation.stores.length, 2);
  const store = calculation.stores.find((row) => row.id === 43);
  assert.equal(store.totalQty, 9);
  assert.equal(store.totalNet.toFixed(2), '42322.50');

  assert.deepEqual(
    calculation.stores.map((row) => row.code),
    ['ST-001', 'ST-033']
  );
  assert.equal(calculation.totals.totalSku, 2);
  assert.equal(calculation.totals.totalQty, 13);
  assert.equal(calculation.totals.totalNet.toFixed(2), '42722.50');
  assert.equal(
    calculation.totals.amountInWords,
    'Сорок две тысячи семьсот двадцать два рубля 50 копеек'
  );
});

test('доступ к соглашению', () => {
  const agreement = {
    supplier_id: 3,
    shipping_facility_id: 43,
    store_participates: false,
  };

  assert.equal(checkAgreementAccess(agreement, {}).ok, false);
  assert.equal(checkAgreementAccess(agreement, { supplierId: 3 }).ok, true);
  assert.equal(checkAgreementAccess(agreement, { supplierId: 2 }).ok, false);
  assert.equal(checkAgreementAccess(agreement, { facilityId: 43 }).ok, true);
  assert.equal(checkAgreementAccess(agreement, { facilityId: 7 }).ok, false);
  assert.equal(
    checkAgreementAccess({ ...agreement, store_participates: true }, { facilityId: 7 }).ok,
    true
  );
});
