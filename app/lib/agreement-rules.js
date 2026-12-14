const SHARE_NUMERATOR = 7;
const SHARE_DENOMINATOR = 10;

function effectiveQty(item) {
  const value = item.qty_approved === null || item.qty_approved === undefined
    ? item.qty
    : item.qty_approved;
  return Number(value) || 0;
}

// Порог 70% проверяется целочисленно: approved * 10 >= requested * 7.
// Это исключает ошибки плавающей точки на границе 69.9% / 70.0%.
function isEligible(item) {
  if (!item || item.decision !== 'approved') return false;
  const requested = Number(item.qty) || 0;
  const approved = effectiveQty(item);
  if (requested <= 0 || approved <= 0) return false;
  return approved * SHARE_DENOMINATOR >= requested * SHARE_NUMERATOR;
}

function groupKey(item) {
  return [
    item.supplier_id,
    item.shipping_facility_id,
    item.shipping_method,
  ].join(':');
}

function groupEligible(items) {
  const groups = new Map();

  for (const item of items) {
    if (!isEligible(item)) continue;
    if (!item.supplier_id || !item.shipping_facility_id || !item.shipping_method) {
      continue;
    }

    const key = groupKey(item);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        supplier_id: Number(item.supplier_id),
        shipping_facility_id: Number(item.shipping_facility_id),
        shipping_method: item.shipping_method,
        items: [],
      });
    }
    groups.get(key).items.push(item);
  }

  return [...groups.values()];
}

function agreementDateIso(date = new Date(), timeZone = 'Europe/Moscow') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

// Короткий номер соглашения: NN-XXXXXX, где NN — буквенный код, XXXXXX —
// порядковый номер. Дата из номера убрана: последовательность уникальна, а
// дата формирования видна в самом документе и в списке рядом с номером.
function buildAgreementNumber(sequence) {
  const value = Number(sequence);
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(
      'Номер соглашения: последовательность должна быть целым положительным числом'
    );
  }
  return `СВ-${String(value).padStart(6, '0')}`;
}

// Базовая проверка доступа: поставщик видит свои соглашения, сотрудник
// магазина — соглашения, в которые входит хотя бы одна позиция его магазина.
function checkAgreementAccess(agreement, context = {}) {
  const supplierId = Number(context.supplierId) || null;
  const facilityId = Number(context.facilityId) || null;

  if (!supplierId && !facilityId) {
    return { ok: false, status: 400, message: 'Не указан контекст доступа к соглашению' };
  }

  if (supplierId && Number(agreement.supplier_id) !== supplierId) {
    return { ok: false, status: 403, message: 'Соглашение принадлежит другому поставщику' };
  }

  if (facilityId) {
    const isShippingPoint = Number(agreement.shipping_facility_id) === facilityId;
    const storeParticipates = Boolean(agreement.store_participates);
    if (!isShippingPoint && !storeParticipates) {
      return { ok: false, status: 403, message: 'Соглашение недоступно для этой точки' };
    }
  }

  return { ok: true };
}

module.exports = {
  SHARE_NUMERATOR,
  SHARE_DENOMINATOR,
  effectiveQty,
  isEligible,
  groupKey,
  groupEligible,
  agreementDateIso,
  buildAgreementNumber,
  checkAgreementAccess,
};
