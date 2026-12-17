const test = require('node:test');
const assert = require('node:assert/strict');

const {
  RETURN_REQUEST_STATUS_LABELS,
  RETURN_REQUEST_STATUS_ORDER,
  deriveReturnRequestStatus,
} = require('../lib/return-request-status');

test('статус заявки: без решений поставщика — pending', () => {
  assert.equal(
    deriveReturnRequestStatus([
      { decision: null, batch_status: 'under_review' },
      { decision: null, batch_status: 'pending' },
    ]),
    'pending'
  );
  // Пока ни одна позиция не обработана, статус партии не важен.
  assert.equal(
    deriveReturnRequestStatus([
      { decision: null, batch_status: 'awaiting_confirmation' },
    ]),
    'pending'
  );
});

test('статус заявки: есть awaiting_confirmation — in_work_retailer', () => {
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'supplier_approved' },
      { decision: 'approved', batch_status: 'awaiting_confirmation' },
    ]),
    'in_work_retailer'
  );
  // Приоритет in_work_retailer выше awaiting_sov и completed.
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'processing_completed' },
      { decision: 'approved', batch_status: 'awaiting_confirmation' },
    ]),
    'in_work_retailer'
  );
});

test('статус заявки: согласовано и ждёт СОВ — awaiting_sov', () => {
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'supplier_approved' },
    ]),
    'awaiting_sov'
  );
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'agreed_in_sov' },
      { decision: 'rejected', batch_status: 'supplier_rejected' },
    ]),
    'awaiting_sov'
  );
  // Приоритет awaiting_sov выше completed.
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'processing_completed' },
      { decision: 'approved', batch_status: 'agreed_in_sov' },
    ]),
    'awaiting_sov'
  );
});

test('статус заявки: позиции включены в СОВ — completed', () => {
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'processing_completed' },
      { decision: 'rejected', batch_status: 'supplier_rejected' },
    ]),
    'completed'
  );
});

test('статус заявки: согласованных позиций нет — cancelled', () => {
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'rejected', batch_status: 'supplier_rejected' },
    ]),
    'cancelled'
  );
  assert.equal(
    deriveReturnRequestStatus([
      { decision: 'approved', batch_status: 'returned_to_sale' },
    ]),
    'cancelled'
  );
});

test('статус заявки: справочник подписей и порядок статусов', () => {
  assert.deepEqual(
    RETURN_REQUEST_STATUS_ORDER,
    ['pending', 'in_work_retailer', 'awaiting_sov', 'completed', 'cancelled']
  );
  for (const status of RETURN_REQUEST_STATUS_ORDER) {
    assert.equal(typeof RETURN_REQUEST_STATUS_LABELS[status], 'string');
    assert.ok(RETURN_REQUEST_STATUS_LABELS[status].length > 0);
  }
});
