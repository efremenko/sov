// Портал поставщика — заявки на возврат товаров.
// Один экран: таблица заявок + выезжающая панель (Drawer) с составом.

// Сотрудник портала поставщика — фиксированное имя.
const SUPPLIER_EMPLOYEE = 'Петров П.П.';

const SHIPPING_LABELS = {
  store: 'Магазин',
  rc: 'РЦ',
  sc: 'СЦ',
};

const REQUEST_STATUS_LABELS = {
  pending: 'Ожидает решения поставщика',
  in_work_retailer: 'В работе у ритейлера',
  awaiting_sov: 'Ожидает СОВ',
  completed: 'Завершена',
  cancelled: 'Отменена',
};

const REQUEST_STATUS_CLASS = {
  pending: 'request-status-pending',
  in_work_retailer: 'request-status-in-work',
  awaiting_sov: 'request-status-awaiting-sov',
  completed: 'request-status-completed',
  cancelled: 'request-status-cancelled',
};

const DECISION_LABELS = {
  approved: 'Согласовано',
  rejected: 'Отклонено',
};

const state = {
  shippingPoint: '',
  shippingFacility: '',
  status: '',
  supplierId: '',
  supplierName: '',
  employee: '',
  suppliers: [],
  section: 'requests',
  agreements: [],
  agreementNewCount: 0,
  q: '',
  limit: 50,
  offset: 0,
  total: 0,
  items: [],
  shippingLabels: { ...SHIPPING_LABELS },
  statusLabels: { ...REQUEST_STATUS_LABELS },
  decisionLabels: { ...DECISION_LABELS },
  shippingFacilities: [],
  activeId: null,
  activeRequest: null,
  activeItems: [],
  rejectReasons: [],
  decisions: new Map(),
  detailStatus: 'pending',
  saving: false,
  editingItemId: null,
  qtyDraft: '',
  qtyCommentItemId: null,
  qtyCommentDraft: '',
  qtySaving: false,
};

const SUPPLIER_SESSION_KEY = 'sov.supplier.session';

function readSupplierSession() {
  try {
    const raw = localStorage.getItem(SUPPLIER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

function saveSupplierSession() {
  try {
    localStorage.setItem(
      SUPPLIER_SESSION_KEY,
      JSON.stringify({
        supplierId: state.supplierId,
        employee: state.employee,
      })
    );
  } catch (error) {
    // Приватный режим браузера может запрещать localStorage.
  }
}

const $ = (id) => document.getElementById(id);

const money = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 0,
});

const moneyPlain = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 2,
});

const numberFormat = new Intl.NumberFormat('ru-RU');

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

let errorTimer = null;

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatMoney(value) {
  return money.format(Number(value) || 0);
}

function formatNumber(value) {
  return numberFormat.format(Number(value) || 0);
}

function formatPlainMoney(value) {
  return moneyPlain.format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function shippingLabel(method) {
  return state.shippingLabels[method] || SHIPPING_LABELS[method] || method || '—';
}

function requestStatusLabel(status) {
  return state.statusLabels[status] || REQUEST_STATUS_LABELS[status] || REQUEST_STATUS_LABELS.pending;
}

function requestStatusBadge(status) {
  return createEl(
    'span',
    `request-status ${REQUEST_STATUS_CLASS[status] || REQUEST_STATUS_CLASS.pending}`,
    requestStatusLabel(status)
  );
}

function reasonByCode(code) {
  return state.rejectReasons.find((reason) => reason.code === code) || null;
}

function getDecision(itemId) {
  return state.decisions.get(String(itemId)) || {
    checked: true,
    reasonCode: '',
    comment: '',
    autoRejected: false,
  };
}

// Поставщик может оставить к возврату 0 шт. Такая позиция считается
// не согласованной: количество 0 не даёт права на возврат.
function isZeroQty(item) {
  return effectiveReturnQty(item) === 0;
}

// Количество, которое поставщик оставляет к возврату. До первого
// изменения совпадает с исходным количеством заявки.
function effectiveReturnQty(item) {
  return Number(item.qty_effective ?? item.qty_approved ?? item.qty) || 0;
}

function effectiveReturnAmount(item) {
  if (item.amount_effective !== undefined && item.amount_effective !== null) {
    return Number(item.amount_effective) || 0;
  }
  return effectiveReturnQty(item) * (Number(item.unit_price) || 0);
}

function qtyWasChanged(item) {
  return item.qty_approved !== null
    && item.qty_approved !== undefined
    && Number(item.qty_approved) !== Number(item.qty);
}

function pluralizeRequests(value) {
  const count = Math.abs(Number(value) || 0);
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${formatNumber(count)} заявка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${formatNumber(count)} заявки`;
  }
  return `${formatNumber(count)} заявок`;
}

function facilityGroupLabel(method) {
  return method === 'store' ? 'Магазины' : shippingLabel(method);
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch (error) {
    throw new Error('Сервер вернул некорректный ответ');
  }

  if (!response.ok) {
    throw new Error(data && data.error ? data.error : `Ошибка запроса: ${response.status}`);
  }

  return data;
}

function setLoading(isLoading) {
  document.body.classList.toggle('is-loading', isLoading);
  document.body.setAttribute('aria-busy', isLoading ? 'true' : 'false');
}

function showError(message) {
  const banner = $('error-banner');
  banner.textContent = message;
  banner.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => {
    banner.hidden = true;
  }, 8000);
}

function hideError() {
  $('error-banner').hidden = true;
}

let toastTimer = null;

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('is-error');
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 4500);
}

function fillSelect(select, items, placeholder) {
  const current = select.value;
  select.replaceChildren(new Option(placeholder, ''));
  items.forEach((item) => {
    select.add(new Option(item.name, item.id));
  });
  if ([...select.options].some((option) => option.value === current)) {
    select.value = current;
  }
}

function fillFacilitySelect() {
  const select = $('filter-facility');
  const current = select.value || state.shippingFacility;
  const facilities = state.shippingFacilities.filter(
    (point) => !state.shippingPoint || point.method === state.shippingPoint
  );

  select.replaceChildren(
    new Option(
      state.shippingPoint ? 'Все точки выбранного типа' : 'Все точки',
      ''
    )
  );

  const groups = new Map();
  facilities.forEach((point) => {
    let group = groups.get(point.method);
    if (!group) {
      group = document.createElement('optgroup');
      group.label = facilityGroupLabel(point.method);
      groups.set(point.method, group);
      select.append(group);
    }
    const where = point.city || point.name;
    group.append(
      new Option(
        `${point.code} · ${where} — ${pluralizeRequests(point.requests)}`,
        String(point.id)
      )
    );
  });

  if ([...select.options].some((option) => option.value === current)) {
    select.value = current;
  } else {
    select.value = '';
  }

  state.shippingFacility = select.value;
}

async function loadFilters() {
  const data = await fetchJson('/api/supplier/returns/filters');
  state.shippingLabels = data.shipping_labels || { ...SHIPPING_LABELS };
  if (data.status_labels) state.statusLabels = data.status_labels;
  state.shippingFacilities = Array.isArray(data.shipping_facilities)
    ? data.shipping_facilities
    : [];
  state.suppliers = Array.isArray(data.suppliers) ? data.suppliers : [];

  fillSelect(
    $('filter-shipping'),
    (data.shipping_points || []).map((point) => ({
      id: point.id,
      name: shippingLabel(point.id),
    })),
    'Все типы (Магазин / РЦ / СЦ)'
  );
  fillFacilitySelect();

  fillSelect(
    $('filter-status'),
    (data.statuses || []).map((row) => ({ id: row.id, name: row.name })),
    'Все статусы'
  );

  const supplierSelect = $('login-supplier');
  if (supplierSelect) {
    const current = supplierSelect.value || state.supplierId;
    supplierSelect.replaceChildren(new Option('Выберите поставщика', ''));
    state.suppliers.forEach((supplier) => {
      supplierSelect.add(
        new Option(
          `${supplier.name} — ${pluralizeRequests(supplier.requests)}`,
          String(supplier.id)
        )
      );
    });
    if (
      [...supplierSelect.options].some(
        (option) => option.value === String(current)
      )
    ) {
      supplierSelect.value = String(current);
    }
  }

  return data;
}

function renderSupplierBanner() {
  $('supplier-name').textContent = state.supplierName || '—';
  $('supplier-employee').textContent = `Сотрудник: ${SUPPLIER_EMPLOYEE}`;
}

async function enterPortal(supplier) {
  state.supplierId = String(supplier.id);
  state.supplierName = supplier.name;
  state.employee = SUPPLIER_EMPLOYEE;
  state.shippingPoint = '';
  state.shippingFacility = '';
  state.status = '';
  state.q = '';
  state.offset = 0;

  saveSupplierSession();
  renderSupplierBanner();

  $('login-supplier').value = state.supplierId;
  $('login-view').hidden = true;
  $('supplier-view').hidden = false;

  $('filter-shipping').value = '';
  $('filter-facility').value = '';
  $('filter-status').value = '';
  $('filter-search').value = '';
  setSection('requests');

  await refresh({ resetOffset: true });
  loadAgreements();
}

function showLogin() {
  $('supplier-view').hidden = true;
  $('login-view').hidden = false;
  if (state.supplierId) {
    $('login-supplier').value = state.supplierId;
  }
  $('login-supplier').focus();
}

function buildParams() {
  const params = new URLSearchParams({
    limit: String(state.limit),
    offset: String(state.offset),
  });
  if (state.shippingPoint) params.set('shipping_point', state.shippingPoint);
  if (state.shippingFacility) {
    params.set('shipping_facility', state.shippingFacility);
  }
  if (state.status) params.set('status', state.status);
  if (state.supplierId) params.set('supplier', state.supplierId);
  if (state.q) params.set('q', state.q);
  return params;
}

function cell(content, className) {
  const node = document.createElement('td');
  if (className) node.className = className;
  if (typeof content === 'string') {
    node.textContent = content;
  } else if (content) {
    node.append(content);
  }
  return node;
}

function updateTableHint() {
  const hint = $('table-hint');
  const point = state.shippingFacility
    ? state.shippingFacilities.find(
        (item) => String(item.id) === state.shippingFacility
      )
    : null;

  if (point) {
    const where = point.city || point.name;
    hint.textContent =
      `Все возвраты из точки ${point.code} · ${where} — ` +
      `${pluralizeRequests(state.total)}. Заберите одним выездом.`;
    return;
  }

  hint.textContent = 'Нажмите на строку, чтобы открыть состав заявки';
}

function renderRows(data) {
  state.total = Number(data.total) || 0;
  state.offset = Number(data.offset) || 0;
  state.items = Array.isArray(data.items) ? data.items : [];
  if (data.shipping_labels) state.shippingLabels = data.shipping_labels;
  if (data.status_labels) state.statusLabels = data.status_labels;
  if (data.decision_labels) state.decisionLabels = data.decision_labels;

  const body = $('returns-body');
  body.replaceChildren();

  if (!state.items.length) {
    const row = document.createElement('tr');
    const empty = cell('По выбранным фильтрам заявок не найдено', 'empty');
    empty.colSpan = 7;
    row.append(empty);
    body.append(row);
  } else {
    state.items.forEach((item) => {
      const row = document.createElement('tr');
      row.dataset.requestId = String(item.id);
      if (state.activeId === String(item.id)) row.classList.add('is-active');

      // № заявки оформлен ссылкой; дата создания — подписью под номером.
      const number = document.createDocumentFragment();
      const link = createEl('a', 'request-number', item.number);
      link.href = '#';
      link.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openRequest(item.id);
      });
      number.append(link);
      number.append(createEl('span', 'request-date', formatDate(item.created_at)));

      // Крайний срок ответа — день, предшествующий автосогласованию.
      const deadline = createEl(
        'span',
        item.deadline_at ? 'deadline-date' : 'muted',
        item.deadline_at ? formatDate(item.deadline_at) : '—'
      );

      // Магазин-инициатор — как на дашборде: адрес заголовком, код подписью.
      const store = document.createDocumentFragment();
      store.append(
        createEl('span', 'cell-title', item.facility_address || item.facility_name)
      );
      store.append(createEl('span', 'cell-sub', item.facility_code));

      // Точка отгрузки — тот же формат: адрес заголовком, код подписью.
      const shipping = document.createDocumentFragment();
      shipping.append(
        createEl('span', 'cell-title', item.shipping_address || item.shipping_name)
      );
      shipping.append(createEl('span', 'cell-sub', item.shipping_code));

      // Объём и сумма. Пока решение не принято — запрошенные значения;
      // после решения — только согласованные (у отклонённой заявки 0).
      const decided = Boolean(item.status) && item.status !== 'pending';
      const volumeSku = decided ? item.approved_sku : item.total_sku;
      const volumeQty = decided ? item.approved_qty : item.total_qty;
      const amount = decided ? item.approved_amount : item.total_amount;

      const volume = document.createDocumentFragment();
      volume.append(
        createEl('span', 'volume', `${formatNumber(volumeSku)} SKU`)
      );
      volume.append(
        createEl('span', 'volume-sub', `${formatNumber(volumeQty)} шт.`)
      );

      row.append(
        cell(number),
        cell(store),
        cell(shipping),
        cell(volume, 'num'),
        cell(formatPlainMoney(amount), 'num cell-amount'),
        cell(deadline, 'num deadline-cell'),
        cell(requestStatusBadge(item.status))
      );

      row.addEventListener('click', () => openRequest(item.id));
      body.append(row);
    });
  }

  const shownFrom = state.total === 0 ? 0 : state.offset + 1;
  const shownTo = Math.min(state.offset + Number(data.limit), state.total);

  $('table-count').textContent = pluralizeRequests(state.total);
  updateTableHint();
  $('showing').textContent = state.total === 0
    ? 'Нет данных'
    : `Показано ${formatNumber(shownFrom)}–${formatNumber(shownTo)} из ${formatNumber(state.total)}`;

  $('prev-page').disabled = state.offset <= 0;
  $('next-page').disabled = state.offset + Number(data.limit) >= state.total;
}

async function refresh(options = {}) {
  const { resetOffset = false } = options;
  if (resetOffset) state.offset = 0;

  setLoading(true);
  hideError();

  try {
    const data = await fetchJson(`/api/supplier/returns?${buildParams().toString()}`);
    renderRows(data);
  } catch (error) {
    showError(error.message || 'Не удалось загрузить заявки');
  } finally {
    setLoading(false);
  }
}

function pluralizeAgreements(value) {
  const count = Math.abs(Number(value) || 0);
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${formatNumber(count)} соглашение`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${formatNumber(count)} соглашения`;
  }
  return `${formatNumber(count)} соглашений`;
}

// Раздел «Соглашение о возврате»: итоговые документы поставщика и счётчик
// новых СОВ, сформированных последним успешным прогоном крона.
function renderAgreements(data) {
  state.agreements = Array.isArray(data.items) ? data.items : [];
  state.agreementNewCount = Number(data.new_count) || 0;

  const body = $('agreements-body');
  body.replaceChildren();

  if (!state.agreements.length) {
    const row = document.createElement('tr');
    const empty = cell('Соглашения о возврате пока не сформированы', 'empty');
    empty.colSpan = 7;
    row.append(empty);
    body.append(row);
  } else {
    state.agreements.forEach((item) => {
      const row = document.createElement('tr');

      const shipping = document.createDocumentFragment();
      shipping.append(
        createEl('span', 'cell-title', item.shipping_address || item.shipping_name)
      );
      shipping.append(createEl('span', 'cell-sub', item.shipping_code));

      const volume = document.createDocumentFragment();
      volume.append(createEl('span', 'volume', `${formatNumber(item.total_sku)} SKU`));
      volume.append(
        createEl('span', 'volume-sub', `${formatNumber(item.total_qty)} шт.`)
      );

      const documentCell = document.createDocumentFragment();
      if (item.pdf_url) {
        const link = createEl('a', 'agreement-link', 'Открыть PDF');
        // Открываем PDF во встроенном просмотрщике новой вкладки.
        const inlineUrl = new URL(item.pdf_url, window.location.origin);
        inlineUrl.searchParams.set('disposition', 'inline');
        link.href = inlineUrl.toString();
        link.target = '_blank';
        link.rel = 'noopener';
        documentCell.append(link);
      } else {
        documentCell.append(document.createTextNode('—'));
      }

      row.append(
        cell(createEl('span', 'agreement-number', item.number)),
        cell(formatDate(item.agreement_date)),
        cell(shipping),
        cell(item.request_numbers || '—'),
        cell(volume, 'num'),
        cell(formatPlainMoney(item.total_net), 'num cell-amount'),
        cell(documentCell)
      );
      body.append(row);
    });
  }

  const counterBadge = $('agreement-counter');
  if (counterBadge) {
    counterBadge.hidden = state.agreementNewCount <= 0;
    counterBadge.textContent = String(state.agreementNewCount);
  }

  const sectionCounter = $('agreements-counter');
  if (sectionCounter) {
    sectionCounter.hidden = state.agreementNewCount <= 0;
    sectionCounter.textContent = `${state.agreementNewCount} новых`;
  }

  $('agreements-count').textContent = pluralizeAgreements(state.agreements.length);
}

async function loadAgreements() {
  if (!state.supplierId) return;
  try {
    const data = await fetchJson(
      `/api/supplier/agreements?supplier=${encodeURIComponent(state.supplierId)}`
    );
    renderAgreements(data);
  } catch (error) {
    showError(error.message || 'Не удалось загрузить соглашения о возврате');
  }
}

function setSection(section) {
  state.section = section === 'agreements' ? 'agreements' : 'requests';

  document.querySelectorAll('.portal-tab').forEach((tab) => {
    const active = tab.dataset.section === state.section;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  $('requests-section').hidden = state.section !== 'requests';
  $('agreements-section').hidden = state.section !== 'agreements';

  if (state.section === 'agreements') loadAgreements();
}

function markActiveRow(id) {
  document.querySelectorAll('.returns-table tbody tr').forEach((row) => {
    row.classList.toggle('is-active', row.dataset.requestId === String(id));
  });
}

function detailCell(content, className) {
  const node = document.createElement('td');
  if (className) node.className = className;
  if (typeof content === 'string') {
    node.textContent = content;
  } else if (content) {
    node.append(content);
  }
  return node;
}

function reasonRequiresComment(reason) {
  return Boolean(reason && reason.requires_comment);
}

// Обязательность комментария показываем прямо в поле — как «Необязательно»
// в форме отправки на почту в кабинете сотрудника.
function reasonCommentPlaceholder(reason) {
  if (!reasonRequiresComment(reason)) {
    return 'Необязательно';
  }
  const hint = reason && reason.comment_placeholder
    ? reason.comment_placeholder
    : 'Комментарий';
  return `${hint} (обязательно)`;
}

function initDecisions(request, items) {
  state.decisions = new Map();
  const pending = request.status === 'pending';

  items.forEach((item) => {
    if (pending) {
      // Нулевое количество — это отказ в согласовании. Комментарий
      // к изменению количества показываем как комментарий к отказу.
      const zeroQty = item.qty_approved !== null
        && item.qty_approved !== undefined
        && Number(item.qty_approved) === 0;

      state.decisions.set(String(item.id), {
        checked: !zeroQty,
        reasonCode: zeroQty ? 'other' : '',
        comment: zeroQty ? (item.qty_change_comment || '') : '',
        autoRejected: zeroQty,
      });
      return;
    }

    state.decisions.set(String(item.id), {
      checked: item.decision === 'approved',
      reasonCode: item.decision === 'rejected'
        ? item.reject_reason_code || ''
        : '',
      comment: item.decision === 'rejected'
        ? item.reject_comment || ''
        : '',
      autoRejected: false,
    });
  });
}

function isDecisionRowValid(itemId) {
  const decision = getDecision(itemId);
  if (decision.checked) return true;
  if (!decision.reasonCode) return false;

  const reason = reasonByCode(decision.reasonCode);
  if (!reason) return false;
  if (reasonRequiresComment(reason) && !decision.comment.trim()) return false;

  return true;
}

function invalidDecisionRows() {
  return state.activeItems.filter((item) => !isDecisionRowValid(item.id));
}

function decisionTotals() {
  const totals = {
    totalCount: 0,
    totalQty: 0,
    totalAmount: 0,
    approvedCount: 0,
    approvedQty: 0,
    approvedAmount: 0,
    rejectedCount: 0,
    rejectedQty: 0,
    rejectedAmount: 0,
  };

  state.activeItems.forEach((item) => {
    const decision = getDecision(item.id);
    const qty = Number(item.qty) || 0;
    const amount = Number(item.amount) || 0;

    totals.totalCount += 1;
    totals.totalQty += qty;
    totals.totalAmount += amount;

    if (decision.checked) {
      totals.approvedCount += 1;
      totals.approvedQty += effectiveReturnQty(item);
      totals.approvedAmount += effectiveReturnAmount(item);
    } else {
      totals.rejectedCount += 1;
      totals.rejectedQty += qty;
      totals.rejectedAmount += amount;
    }
  });

  return totals;
}

function decisionSummaryText(totals) {
  return (
    `К согласованию: ${formatNumber(totals.approvedCount)} из ` +
    `${formatNumber(totals.totalCount)} поз. на ${formatMoney(totals.approvedAmount)}` +
    ` · Отказ: ${formatNumber(totals.rejectedCount)} поз.` +
    (totals.rejectedCount
      ? ` на ${formatMoney(totals.rejectedAmount)}`
      : '')
  );
}

function buildReasonRow(item) {
  const row = document.createElement('tr');
  row.className = 'reason-row';
  row.dataset.role = 'reason-row';
  row.dataset.itemId = String(item.id);
  row.hidden = true;

  const td = document.createElement('td');
  td.colSpan = 10;

  const wrap = createEl('div', 'reason-fields');

  const reasonField = document.createElement('label');
  reasonField.className = 'field';
  reasonField.append(createEl('span', '', 'Причина отказа'));

  const select = document.createElement('select');
  select.dataset.role = 'reason-select';
  select.setAttribute('aria-label', `Причина отказа по позиции ${item.line_no}`);
  select.append(new Option('Выберите причину', ''));
  state.rejectReasons.forEach((reason) => {
    select.add(new Option(reason.name, reason.code));
  });
  select.addEventListener('change', () => {
    const decision = getDecision(item.id);
    decision.reasonCode = select.value;
    decision.autoRejected = false;
    if (!select.value) decision.comment = '';
    syncDecisionUi();
  });

  reasonField.append(select);

  const commentField = document.createElement('label');
  commentField.className = 'field';
  commentField.dataset.role = 'comment-field';
  commentField.append(createEl('span', '', 'Комментарий'));

  const textarea = document.createElement('textarea');
  textarea.rows = 2;
  textarea.maxLength = 1000;
  textarea.dataset.role = 'comment';
  textarea.setAttribute(
    'aria-label',
    `Комментарий к причине отказа по позиции ${item.line_no}`
  );
  textarea.addEventListener('input', () => {
    const decision = getDecision(item.id);
    decision.comment = textarea.value;
    decision.autoRejected = false;
    syncDecisionUi();
  });

  commentField.append(textarea);
  wrap.append(reasonField, commentField);
  td.append(wrap);
  row.append(td);

  return row;
}

function startQtyEdit(item) {
  if (state.detailStatus !== 'pending' || state.qtySaving) return;

  // Для позиции, которую поставщик отметил как несогласованную,
  // количество к возврату не редактируется.
  const decision = getDecision(item.id);
  if (!decision.checked && !decision.autoRejected) return;

  state.editingItemId = String(item.id);
  state.qtyDraft = String(effectiveReturnQty(item));
  state.qtyCommentItemId = null;
  state.qtyCommentDraft = '';
  renderDetailRows();
  syncDecisionUi();

  const input = $('detail-body').querySelector(
    `[data-role="qty-input"][data-item-id="${item.id}"]`
  );
  if (input) {
    input.focus();
    input.select();
  }
}

function cancelQtyEdit() {
  state.editingItemId = null;
  state.qtyDraft = '';
  state.qtyCommentItemId = null;
  state.qtyCommentDraft = '';
  renderDetailRows();
  syncDecisionUi();
}

function saveQtyDraft(item) {
  const input = $('detail-body').querySelector(
    `[data-role="qty-input"][data-item-id="${item.id}"]`
  );
  const raw = input ? String(input.value).trim() : state.qtyDraft;
  const qty = Number(raw);

  if (raw === '' || !Number.isInteger(qty) || qty < 0) {
    if (input) input.classList.add('is-error');
    showError('Укажите целое количество от 0 до исходного значения');
    return;
  }

  if (qty > Number(item.qty)) {
    if (input) input.classList.add('is-error');
    showError(
      `Количество не может превышать исходное (${formatNumber(item.qty)} шт.)`
    );
    return;
  }

  if (qty === effectiveReturnQty(item)) {
    cancelQtyEdit();
    return;
  }

  // Если количество вернули к изначально запрошенному, это уже не изменение:
  // причина не нужна, а сохранённое ранее изменение снимается.
  if (qty === Number(item.qty)) {
    commitQtyChange(item, { qty, comment: '' });
    return;
  }

  state.qtyDraft = String(qty);
  state.qtyCommentItemId = String(item.id);
  state.qtyCommentDraft = '';
  renderDetailRows();
  syncDecisionUi();

  const textarea = $('detail-body').querySelector('[data-role="qty-comment"]');
  if (textarea) textarea.focus();
}

function buildQtyCommentRow(item) {
  const row = document.createElement('tr');
  row.className = 'qty-comment-row';
  row.dataset.role = 'qty-comment-row';
  row.dataset.itemId = String(item.id);

  const td = document.createElement('td');
  td.colSpan = 10;

  const wrap = createEl('div', 'qty-comment-fields');
  const field = document.createElement('label');
  field.className = 'field qty-comment-field';
  field.append(createEl('span', '', 'Причина изменения количества'));

  const textarea = document.createElement('textarea');
  textarea.rows = 2;
  textarea.maxLength = 1000;
  textarea.dataset.role = 'qty-comment';
  textarea.value = state.qtyCommentDraft;
  textarea.placeholder =
    `Почему количество изменено с ${formatNumber(item.qty)} до ` +
    `${formatNumber(state.qtyDraft)} шт.`;
  textarea.setAttribute(
    'aria-label',
    `Причина изменения количества по позиции ${item.line_no}`
  );
  textarea.addEventListener('input', () => {
    state.qtyCommentDraft = textarea.value;
    syncDecisionUi();
  });
  field.append(textarea);

  const actions = createEl('div', 'qty-comment-actions');
  const cancel = createEl('button', 'btn btn-small btn-ghost', 'Отмена');
  cancel.type = 'button';
  cancel.dataset.role = 'qty-comment-cancel';
  cancel.addEventListener('click', cancelQtyEdit);

  const save = createEl('button', 'btn btn-small', 'Сохранить изменение');
  save.type = 'button';
  save.dataset.role = 'qty-comment-save';
  save.addEventListener('click', () => commitQtyChange(item));

  actions.append(cancel, save);
  wrap.append(field, actions);
  td.append(wrap);
  row.append(td);
  return row;
}

async function commitQtyChange(item, override = null) {
  if (state.qtySaving) return;

  const qty = override ? Number(override.qty) : Number(state.qtyDraft);
  const comment = override
    ? String(override.comment || '')
    : state.qtyCommentDraft.trim();

  // Причина обязательна только для нового количества, отличного
  // от изначально запрошенного.
  if (!comment && qty !== Number(item.qty)) {
    showError('Укажите причину изменения количества');
    syncDecisionUi();
    return;
  }

  state.qtySaving = true;
  syncDecisionUi();

  try {
    const data = await fetchJson(
      `/api/supplier/returns/${encodeURIComponent(state.activeId)}/items/` +
        `${encodeURIComponent(item.id)}/qty`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qty, comment }),
      }
    );

    state.qtySaving = false;
    state.editingItemId = null;
    state.qtyDraft = '';
    state.qtyCommentItemId = null;
    state.qtyCommentDraft = '';

    // Обновляем только позицию, чтобы не сбросить уже отмеченные решения
    // и введённые причины отказа по другим строкам.
    const updated = (data.items || []).find(
      (row) => String(row.id) === String(item.id)
    );
    if (updated) Object.assign(item, updated);

    // Нулевое количество трактуем как отказ: снимаем галочку и переносим
    // причину изменения в комментарий к отказу. Если количество снова
    // больше нуля, возвращаем позицию в согласованные.
    const decision = getDecision(item.id);
    if (qty === 0) {
      if (decision.checked || decision.autoRejected) {
        decision.checked = false;
        decision.reasonCode = 'other';
        decision.comment = item.qty_change_comment || comment;
        decision.autoRejected = true;
      }
    } else if (decision.autoRejected) {
      decision.checked = true;
      decision.reasonCode = '';
      decision.comment = '';
      decision.autoRejected = false;
    }

    renderDetailRows();
    syncDecisionUi();
    showToast(
      qty === Number(item.qty)
        ? 'Изменение количества отменено.'
        : 'Количество к возврату обновлено.'
    );
  } catch (error) {
    state.qtySaving = false;
    showError(error.message || 'Не удалось изменить количество');
    syncDecisionUi();
  }
}

function createQtyCell(item, pending) {
  const wrap = createEl('div', 'qty-editor');
  const decision = getDecision(item.id);
  // Позиция, которую поставщик снял вручную (не из-за нулевого
  // количества), не редактируется и показывается прочерком.
  const manuallyRejected = pending && !decision.checked && !decision.autoRejected;
  const rejected = pending
    ? manuallyRejected
    : item.decision === 'rejected';

  // Согласованное количество: 0 у отклонённой позиции, прочерк до решения.
  if (rejected) {
    wrap.append(createEl('span', 'qty-value', '0'));
    return wrap;
  }

  if (pending && state.editingItemId === String(item.id)) {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'qty-input';
    input.min = '0';
    input.max = String(item.qty);
    input.step = '1';
    input.dataset.role = 'qty-input';
    input.dataset.itemId = String(item.id);
    input.value = state.qtyDraft !== ''
      ? state.qtyDraft
      : String(effectiveReturnQty(item));
    input.setAttribute('aria-label', `Количество к возврату: ${item.product_name}`);
    input.addEventListener('input', () => {
      state.qtyDraft = input.value;
      input.classList.remove('is-error');
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveQtyDraft(item);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancelQtyEdit();
      }
    });

    const save = createEl('button', 'qty-action', '✓');
    save.type = 'button';
    save.title = 'Сохранить количество';
    save.setAttribute('aria-label', 'Сохранить количество');
    save.addEventListener('click', () => saveQtyDraft(item));

    const cancel = createEl('button', 'qty-action qty-action-cancel', '×');
    cancel.type = 'button';
    cancel.title = 'Отменить изменение';
    cancel.setAttribute('aria-label', 'Отменить изменение количества');
    cancel.addEventListener('click', cancelQtyEdit);

    wrap.append(input, save, cancel);
    return wrap;
  }

  wrap.append(createEl('span', 'qty-value', formatNumber(effectiveReturnQty(item))));

  if (pending) {
    const edit = createEl('button', 'qty-edit-btn', '✎');
    edit.type = 'button';
    edit.disabled = manuallyRejected;
    edit.title = manuallyRejected
      ? 'Для отклонённой позиции количество изменить нельзя'
      : 'Изменить количество';
    edit.setAttribute('aria-label', `Изменить количество: ${item.product_name}`);
    edit.addEventListener('click', () => {
      if (!edit.disabled) startQtyEdit(item);
    });
    wrap.append(edit);
  }

  return wrap;
}

function renderDetailRows() {
  const body = $('detail-body');
  body.replaceChildren();

  if (!state.activeItems.length) {
    const row = document.createElement('tr');
    const empty = detailCell('В заявке нет позиций', 'empty');
    empty.colSpan = 10;
    row.append(empty);
    body.append(row);
    return;
  }

  const pending = state.detailStatus === 'pending';

  state.activeItems.forEach((item) => {
    const row = document.createElement('tr');
    row.dataset.role = 'decision-item';
    row.dataset.itemId = String(item.id);

    const checkCell = document.createElement('td');
    checkCell.className = 'check-col';

    if (pending) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.role = 'row-check';
      checkbox.setAttribute('aria-label', `Согласовать позицию ${item.line_no}`);
      checkbox.addEventListener('change', () => {
        const decision = getDecision(item.id);
        decision.checked = checkbox.checked;
        decision.autoRejected = false;
        if (checkbox.checked) {
          decision.reasonCode = '';
          decision.comment = '';
        } else if (
          state.editingItemId === String(item.id)
          || state.qtyCommentItemId === String(item.id)
        ) {
          // Отклонённая позиция не редактируется — незавершённое
          // изменение количества закрываем.
          state.editingItemId = null;
          state.qtyDraft = '';
          state.qtyCommentItemId = null;
          state.qtyCommentDraft = '';
        }
        renderDetailRows();
        syncDecisionUi();
      });
      checkCell.append(checkbox);
    }
    // В режиме просмотра иконку статуса не дублируем: решение видно
    // в столбце «Статус».

    // В интерфейсе — только артикул поставщика. Технический product.sku
    // показываем лишь как запасной вариант, если артикула поставщика нет.
    const article = createEl(
      'span',
      'cell-sku',
      item.supplier_article || item.sku || '—'
    );

    const barcode = createEl(
      'span',
      'cell-barcode',
      item.supplier_barcode || '—'
    );

    // Документ-основание у каждой партии свой (приходная поставка).
    const basis = document.createDocumentFragment();
    basis.append(
      createEl('span', 'basis-number',
        item.invoice_number || item.supply_number || '—')
    );
    if (item.supply_date) {
      basis.append(createEl('span', 'basis-date', `от ${formatDate(item.supply_date)}`));
    }

    const decisionState = getDecision(item.id);
    const manuallyRejected = pending
      && !decisionState.checked
      && !decisionState.autoRejected;

    const rejectedReadOnly = !pending && item.decision === 'rejected';
    if (
      !pending
      && item.decision === 'approved'
      && item.agreement_eligible === false
    ) {
      row.classList.add('is-below-threshold');
    }

    row.append(
      checkCell,
      detailCell(article),
      detailCell(barcode),
      detailCell(createEl('span', 'cell-title', item.product_name)),
      detailCell(basis),
      detailCell(formatPlainMoney(item.unit_price), 'num'),
      detailCell(formatNumber(item.qty), 'num qty-cell'),
      detailCell(createQtyCell(item, pending), 'num qty-cell cell-approved'),
      detailCell(
        createEl(
          'span',
          `item-status ${itemStatusClass(item)}`,
          detailItemStatusLabel(item)
        ),
        'status-cell'
      ),
      detailCell(buildCommentCell(item, pending), 'comment-cell')
    );

    body.append(row);
    if (pending) {
      // В режиме согласования под позицией раскрывается форма отказа.
      body.append(buildReasonRow(item));
      if (state.qtyCommentItemId === String(item.id)) {
        body.append(buildQtyCommentRow(item));
      }
    }
  });
}

// Комментарий к позиции: причина отказа с текстом либо причина изменения
// количества. В режиме согласования причина отказа вводится в форме под
// строкой, поэтому здесь показываем только уже сохранённые значения.
// Подпись статуса позиции в составе заявки. Источник — статус партии
// (batch_status) после решения поставщика; пока решения нет — ожидает.
function detailItemStatusLabel(item) {
  if (!item || !item.decision) return 'Ожидает решения поставщика';
  if (item.item_status_label) return item.item_status_label;
  switch (item.batch_status) {
    case 'awaiting_confirmation':
      return 'В работе у ритейлера';
    case 'supplier_approved':
    case 'agreed_in_sov':
      return 'Ожидает включения в СОВ';
    case 'processing_completed':
      return 'Включено в СОВ';
    case 'supplier_rejected':
      return 'Отклонено поставщиком';
    case 'returned_to_sale':
      return 'Отменено (возвращена в продажу)';
    default:
      return item.decision === 'rejected'
        ? 'Отклонено поставщиком'
        : 'Ожидает включения в СОВ';
  }
}

function itemStatusClass(item) {
  if (!item || !item.decision) return 'is-pending';
  switch (item.batch_status) {
    case 'awaiting_confirmation':
      return 'is-in-work';
    case 'processing_completed':
      return 'is-in-sov';
    case 'supplier_rejected':
      return 'is-rejected';
    case 'returned_to_sale':
      return 'is-cancelled';
    default:
      return 'is-approved';
  }
}

function buildCommentCell(item, pending) {
  const wrap = document.createDocumentFragment();
  const rejected = item.decision === 'rejected';

  if (rejected) {
    const reason = item.reject_reason_name
      || (reasonByCode(item.reject_reason_code) || {}).name
      || 'Причина не указана';
    wrap.append(createEl('span', 'comment-reason', reason));
    if (item.reject_comment) {
      wrap.append(createEl('span', 'comment-text', item.reject_comment));
    }
    return wrap;
  }

  if (
    (!pending && item.decision === 'approved' && qtyWasChanged(item)
      && item.qty_change_comment)
    || (pending && !isZeroQty(item) && item.qty_change_comment)
  ) {
    wrap.append(createEl('span', 'comment-text', item.qty_change_comment));
    return wrap;
  }

  wrap.append(createEl('span', 'muted', '—'));
  return wrap;
}

function syncDecisionUi() {
  const pending = state.detailStatus === 'pending'
    && Boolean(state.activeRequest)
    && state.activeRequest.status === 'pending';
  const totals = decisionTotals();
  const busy = state.saving || state.qtySaving;
  const editing = Boolean(state.editingItemId) || Boolean(state.qtyCommentItemId);

  state.activeItems.forEach((item) => {
    const decision = getDecision(item.id);
    const row = $('detail-body').querySelector(
      `tr[data-role="decision-item"][data-item-id="${item.id}"]`
    );
    if (!row) return;

    const checkbox = row.querySelector('[data-role="row-check"]');
    if (checkbox) {
      checkbox.checked = decision.checked;
      checkbox.disabled = busy || editing || isZeroQty(item);
      if (isZeroQty(item)) {
        checkbox.title = 'Позиция с количеством 0 считается не согласованной';
      } else {
        checkbox.removeAttribute('title');
      }
    }

    const qtyInput = row.querySelector('[data-role="qty-input"]');
    if (qtyInput) {
      if (
        document.activeElement !== qtyInput
        && qtyInput.value !== state.qtyDraft
      ) {
        qtyInput.value = state.qtyDraft;
      }
      qtyInput.disabled = busy;
    }

    const reasonRow = $('detail-body').querySelector(
      `tr[data-role="reason-row"][data-item-id="${item.id}"]`
    );

    if (reasonRow) {
      reasonRow.hidden = decision.checked;

      const select = reasonRow.querySelector('[data-role="reason-select"]');
      const commentField = reasonRow.querySelector('[data-role="comment-field"]');
      const textarea = reasonRow.querySelector('[data-role="comment"]');
      const reason = reasonByCode(decision.reasonCode);

      if (select) {
        if (select.value !== decision.reasonCode) select.value = decision.reasonCode;
        select.disabled = busy;
      }

      // Комментарий показываем только после выбора причины, чтобы блок
      // причины не «прыгал» при переключении галочки.
      if (commentField) commentField.hidden = !decision.reasonCode;

      if (textarea) {
        if (document.activeElement !== textarea && textarea.value !== decision.comment) {
          textarea.value = decision.comment;
        }
        textarea.placeholder = reasonCommentPlaceholder(reason);
        textarea.disabled = busy;
      }

      const reasonInvalid = !decision.checked && !decision.reasonCode;
      const commentInvalid = !decision.checked
        && reasonRequiresComment(reason)
        && !decision.comment.trim();

      if (select) {
        select.classList.toggle('is-invalid', reasonInvalid);
        select.setAttribute('aria-invalid', reasonInvalid ? 'true' : 'false');
      }

      if (textarea) {
        textarea.classList.toggle('is-invalid', commentInvalid);
        textarea.setAttribute('aria-invalid', commentInvalid ? 'true' : 'false');
      }
    }
  });

  const qtyComment = $('detail-body').querySelector('[data-role="qty-comment"]');
  if (qtyComment) {
    if (
      document.activeElement !== qtyComment
      && qtyComment.value !== state.qtyCommentDraft
    ) {
      qtyComment.value = state.qtyCommentDraft;
    }
    qtyComment.disabled = busy;
    const invalid = !state.qtyCommentDraft.trim();
    qtyComment.classList.toggle('is-invalid', invalid);
    qtyComment.setAttribute('aria-invalid', invalid ? 'true' : 'false');
  }

  const qtyCommentSave = $('detail-body').querySelector(
    '[data-role="qty-comment-save"]'
  );
  if (qtyCommentSave) {
    qtyCommentSave.disabled = busy || !state.qtyCommentDraft.trim();
    qtyCommentSave.textContent = state.qtySaving
      ? 'Сохранение…'
      : 'Сохранить изменение';
  }

  const eligibleItems = state.activeItems.filter((item) => !isZeroQty(item));
  const checkedEligible = eligibleItems.filter(
    (item) => getDecision(item.id).checked
  ).length;
  const master = $('detail-check-all');
  if (master) {
    master.hidden = !pending;
    master.disabled = !pending || busy || editing || !eligibleItems.length;
    master.checked = eligibleItems.length > 0
      && checkedEligible === eligibleItems.length;
    master.indeterminate = checkedEligible > 0
      && checkedEligible < eligibleItems.length;
  }

  const footer = $('drawer-footer');
  const submit = $('submit-decision');
  const summary = $('decision-summary');

  footer.hidden = !state.activeItems.length;

  if (pending) {
    summary.textContent = decisionSummaryText(totals);
    submit.hidden = false;
    submit.disabled =
      invalidDecisionRows().length > 0 || busy || editing;
    submit.textContent = state.saving ? 'Отправка…' : 'Отправить решение';
  } else {
    submit.hidden = true;
    const decided = state.activeRequest && state.activeRequest.decided_at
      ? ` · решение от ${formatDate(state.activeRequest.decided_at)}`
      : '';
    summary.textContent =
      `${requestStatusLabel(state.activeRequest && state.activeRequest.status)}: ` +
      `согласовано ${formatNumber(totals.approvedCount)} из ` +
      `${formatNumber(totals.totalCount)} поз.` +
      ` · отклонено ${formatNumber(totals.rejectedCount)} поз.` +
      decided;
  }
}

function renderDetail(data) {
  const request = data.request;
  if (data.shipping_labels) state.shippingLabels = data.shipping_labels;
  if (data.status_labels) state.statusLabels = data.status_labels;
  if (data.decision_labels) state.decisionLabels = data.decision_labels;

  state.activeRequest = request;
  state.activeItems = Array.isArray(data.items) ? data.items : [];
  state.rejectReasons = Array.isArray(data.reject_reasons)
    ? data.reject_reasons
    : [];
  state.detailStatus = request.status || 'pending';
  state.saving = false;
  state.qtySaving = false;
  state.editingItemId = null;
  state.qtyDraft = '';
  state.qtyCommentItemId = null;
  state.qtyCommentDraft = '';
  initDecisions(request, state.activeItems);

  $('drawer-number').textContent = request.number;
  const created = `создана ${formatDate(request.created_at)}`;
  $('drawer-created').textContent = request.decided_at
    ? `${created} · решение от ${formatDate(request.decided_at)}`
    : created;

  const statusNode = $('drawer-status');
  statusNode.className =
    `request-status ${REQUEST_STATUS_CLASS[request.status] || REQUEST_STATUS_CLASS.pending}`;
  statusNode.textContent = requestStatusLabel(request.status);
  statusNode.hidden = false;

  $('detail-store').textContent =
    `${request.facility_code} · ${request.facility_address || request.facility_name}`;

  const shippingNode = $('detail-shipping');
  shippingNode.textContent =
    `${request.shipping_code} · ${request.shipping_address || request.shipping_name}`;

  // Реквизиты возврата в шапке: способ, итоговая сумма (план/факт), причина
  // и основание — общие с кабинетом сотрудника.
  $('detail-method').textContent = request.return_method || '—';
  $('detail-amount').textContent = formatRequestAmountLine(request);
  $('detail-reason').textContent = request.return_reason || '—';
  $('detail-contract').textContent = request.contract || '—';

  // Автосогласование: дата наступления (создание + 3 календарных дня),
  // «включительно» — позиции, не получившие решение, согласуются автоматически.
  const autoApprove = $('detail-autoapprove');
  if (autoApprove) {
    autoApprove.textContent = request.auto_approve_at
      ? `после ${formatDate(request.auto_approve_at)} (включительно)`
      : '—';
  }

  renderDetailRows();
  fillAgreementBadge(
    $('drawer-agreement'),
    request.agreement_pdf_url,
    request.agreement_number,
    request.agreement_date
  );
  syncDecisionUi();
}

// Итоговая сумма заявки: факт (согласованные и ещё не рассмотренные позиции)
// и план — изначально запрошенное количество.
function formatRequestAmountLine(request) {
  const planned = Number(request.planned_amount) || 0;
  const final = Number(
    request.final_amount === undefined ? planned : request.final_amount
  ) || 0;
  return `${formatPlainMoney(final)} ₽ (из ${formatPlainMoney(planned)} ₽ по плану)`;
}

async function openRequest(id) {
  state.activeId = String(id);
  markActiveRow(id);

  state.activeRequest = null;
  state.activeItems = [];
  state.rejectReasons = [];
  state.decisions = new Map();
  state.detailStatus = 'pending';
  state.saving = false;
  state.qtySaving = false;
  state.editingItemId = null;
  state.qtyDraft = '';
  state.qtyCommentItemId = null;
  state.qtyCommentDraft = '';

  $('drawer-backdrop').hidden = false;
  $('drawer').hidden = false;
  $('drawer-number').textContent = '…';
  $('drawer-created').textContent = '';
  $('drawer-status').hidden = true;
  $('detail-store').textContent = '—';
  $('detail-shipping').textContent = '—';
  $('detail-method').textContent = '—';
  $('detail-amount').textContent = '—';
  $('detail-reason').textContent = '—';
  $('detail-contract').textContent = '—';
  const autoApproveNode = $('detail-autoapprove');
  if (autoApproveNode) autoApproveNode.textContent = '—';
  $('drawer-footer').hidden = true;
  $('drawer-agreement').hidden = true;
  $('detail-body').replaceChildren(
    (() => {
      const row = document.createElement('tr');
      const cellNode = detailCell('Загрузка…', 'empty');
      cellNode.colSpan = 10;
      row.append(cellNode);
      return row;
    })()
  );

  try {
    const data = await fetchJson(`/api/supplier/returns/${encodeURIComponent(id)}`);
    renderDetail(data);
  } catch (error) {
    showError(error.message || 'Не удалось загрузить состав заявки');
    closeDrawer();
  }
}

function closeDrawer() {
  closeDecisionModal();
  $('drawer').hidden = true;
  $('drawer-backdrop').hidden = true;
  state.activeId = null;
  state.activeRequest = null;
  state.activeItems = [];
  state.rejectReasons = [];
  state.decisions = new Map();
  state.detailStatus = 'pending';
  state.saving = false;
  state.qtySaving = false;
  state.editingItemId = null;
  state.qtyDraft = '';
  state.qtyCommentItemId = null;
  state.qtyCommentDraft = '';
  markActiveRow(null);
}

function openDecisionModal() {
  if (
    state.saving
    || state.qtySaving
    || state.editingItemId
    || state.qtyCommentItemId
    || state.detailStatus !== 'pending'
  ) {
    return;
  }
  if (invalidDecisionRows().length) {
    syncDecisionUi();
    showError('Заполните причину отказа для всех снятых позиций');
    return;
  }

  const totals = decisionTotals();
  $('decision-modal-text').textContent = totals.rejectedCount
    ? `Вы согласовываете ${formatNumber(totals.approvedCount)} поз. на ` +
      `${formatMoney(totals.approvedAmount)} и отклоняете ` +
      `${formatNumber(totals.rejectedCount)} поз. на ` +
      `${formatMoney(totals.rejectedAmount)}. Отправить ответ ритейлеру?`
    : `Вы согласовываете все ${formatNumber(totals.approvedCount)} поз. на ` +
      `${formatMoney(totals.approvedAmount)}. Отправить ответ ритейлеру?`;

  $('decision-modal-backdrop').hidden = false;
  $('decision-modal-confirm').disabled = false;
  $('decision-modal-cancel').disabled = false;
  $('decision-modal-confirm').focus();
}

function closeDecisionModal() {
  $('decision-modal-backdrop').hidden = true;
}

async function submitDecision() {
  if (
    state.saving
    || state.qtySaving
    || state.editingItemId
    || state.qtyCommentItemId
    || state.detailStatus !== 'pending'
  ) {
    return;
  }
  if (invalidDecisionRows().length) {
    syncDecisionUi();
    return;
  }

  const items = state.activeItems.map((item) => {
    const decision = getDecision(item.id);
    if (decision.checked) {
      return { item_id: Number(item.id), decision: 'approved' };
    }
    return {
      item_id: Number(item.id),
      decision: 'rejected',
      reason_code: decision.reasonCode,
      comment: decision.comment.trim(),
    };
  });

  state.saving = true;
  syncDecisionUi();

  const confirm = $('decision-modal-confirm');
  const cancel = $('decision-modal-cancel');
  confirm.disabled = true;
  cancel.disabled = true;
  confirm.textContent = 'Отправка…';

  try {
    const data = await fetchJson(
      `/api/supplier/returns/${encodeURIComponent(state.activeId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, employee_name: state.employee }),
      }
    );

    state.saving = false;
    closeDecisionModal();
    renderDetail(data);

    const listItem = state.items.find(
      (item) => String(item.id) === String(data.request.id)
    );
    if (listItem) {
      listItem.status = data.request.status;
      listItem.status_label = requestStatusLabel(data.request.status);
      listItem.decided_at = data.request.decided_at;
    }

    renderRows({
      items: state.items,
      total: state.total,
      limit: state.limit,
      offset: state.offset,
      shipping_labels: state.shippingLabels,
      status_labels: state.statusLabels,
      decision_labels: state.decisionLabels,
    });

    showToast('Решение отправлено. Статус заявки обновлён.');
  } catch (error) {
    state.saving = false;
    closeDecisionModal();
    showError(error.message || 'Не удалось отправить решение');
    syncDecisionUi();

    // Если заявку уже обработали в другой вкладке — перечитываем её.
    try {
      const fresh = await fetchJson(
        `/api/supplier/returns/${encodeURIComponent(state.activeId)}`
      );
      renderDetail(fresh);
      await refresh();
    } catch (refreshError) {
      // Основная ошибка уже показана.
    }
  } finally {
    confirm.disabled = false;
    cancel.disabled = false;
    confirm.textContent = 'Отправить решение';
  }
}

function onSearch() {
  state.q = $('filter-search').value.trim();
  refresh({ resetOffset: true });
}

function bindEvents() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();

    const supplierId = $('login-supplier').value;
    const supplier = state.suppliers.find(
      (item) => String(item.id) === String(supplierId)
    );

    if (!supplier) {
      showError('Выберите поставщика');
      return;
    }

    try {
      await enterPortal(supplier);
    } catch (error) {
      showError(error.message || 'Не удалось открыть портал поставщика');
    }
  });

  $('change-supplier').addEventListener('click', showLogin);

  document.querySelectorAll('.portal-tab').forEach((tab) => {
    tab.addEventListener('click', () => setSection(tab.dataset.section));
  });

  $('filter-shipping').addEventListener('change', () => {
    state.shippingPoint = $('filter-shipping').value;
    fillFacilitySelect();
    refresh({ resetOffset: true });
  });

  $('filter-facility').addEventListener('change', () => {
    state.shippingFacility = $('filter-facility').value;

    // Выбор конкретной точки сам подставляет её тип, чтобы фильтры
    // не противоречили друг другу.
    if (state.shippingFacility) {
      const point = state.shippingFacilities.find(
        (item) => String(item.id) === state.shippingFacility
      );
      if (point && point.method !== state.shippingPoint) {
        state.shippingPoint = point.method;
        $('filter-shipping').value = point.method;
        fillFacilitySelect();
      }
    }

    refresh({ resetOffset: true });
  });

  $('filter-status').addEventListener('change', () => {
    state.status = $('filter-status').value;
    refresh({ resetOffset: true });
  });

  let searchTimer = null;
  $('filter-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(onSearch, 300);
  });
  $('filter-search').addEventListener('search', onSearch);

  $('prev-page').addEventListener('click', () => {
    state.offset = Math.max(0, state.offset - state.limit);
    refresh();
  });
  $('next-page').addEventListener('click', () => {
    if (state.offset + state.limit < state.total) {
      state.offset += state.limit;
      refresh();
    }
  });

  $('detail-check-all').addEventListener('change', () => {
    const checked = $('detail-check-all').checked;

    state.activeItems.forEach((item) => {
      // Позиция с количеством 0 всегда остаётся отказом: её нельзя
      // согласовать и нельзя перевести в ручной отказ (иначе потеряется
      // возможность вернуть количество).
      if (isZeroQty(item)) return;

      const decision = getDecision(item.id);
      decision.checked = checked;
      decision.autoRejected = false;
      if (checked) {
        decision.reasonCode = '';
        decision.comment = '';
      }
    });

    renderDetailRows();
    syncDecisionUi();
  });

  $('submit-decision').addEventListener('click', openDecisionModal);
  $('decision-modal-cancel').addEventListener('click', closeDecisionModal);
  $('decision-modal-confirm').addEventListener('click', submitDecision);
  $('decision-modal-backdrop').addEventListener('click', (event) => {
    if (event.target === $('decision-modal-backdrop')) closeDecisionModal();
  });

  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('decision-modal-backdrop').hidden) {
      closeDecisionModal();
      return;
    }
    if (!$('drawer').hidden) closeDrawer();
  });
}

async function init() {
  bindEvents();

  try {
    await loadFilters();

    const session = readSupplierSession();
    const supplier = session
      ? state.suppliers.find(
          (item) => String(item.id) === String(session.supplierId)
        )
      : null;

    if (supplier) {
      await enterPortal(supplier);
    } else {
      showLogin();
    }
  } catch (error) {
    showError(error.message || 'Не удалось загрузить данные портала');
    showLogin();
  }
}

init();
