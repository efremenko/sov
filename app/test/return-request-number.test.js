'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildReturnRequestNumber,
} = require('../lib/return-request-number');

test('номер заявки: короткий формат ЗВ-XXXXXX', () => {
  assert.equal(buildReturnRequestNumber(1), 'ЗВ-000001');
  assert.equal(buildReturnRequestNumber(2), 'ЗВ-000002');
  assert.equal(buildReturnRequestNumber(42), 'ЗВ-000042');
  assert.equal(buildReturnRequestNumber(123456), 'ЗВ-123456');
});

test('номер заявки: длинная последовательность не обрезается', () => {
  assert.equal(buildReturnRequestNumber(1000000), 'ЗВ-1000000');
});

test('номер заявки: номер начинается с префикса ЗВ-', () => {
  assert.match(buildReturnRequestNumber(7), /^ЗВ-\d{6}$/);
});

test('номер заявки: некорректная последовательность отклоняется', () => {
  assert.throws(() => buildReturnRequestNumber(0), RangeError);
  assert.throws(() => buildReturnRequestNumber(-1), RangeError);
  assert.throws(() => buildReturnRequestNumber(1.5), RangeError);
  assert.throws(() => buildReturnRequestNumber('abc'), RangeError);
});
