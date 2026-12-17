const SESSION_KEY = 'sov.cabinet.session';

// Автор задания/заявки из кабинета магазина — фиксированное имя.
const CABINET_EMPLOYEE = 'Иванов И.И.';

const STATUS_LABELS = {
  pending: 'Ожидает обработки',
  stock_check: 'Уточнение стока',
  awaiting_confirmation: 'Ожидает подтверждения',
  awaiting_submission: 'Ожидает отправки на согласование поставщику',
  under_review: 'На согласовании',
  supplier_approved: 'Согласовано поставщиком',
  supplier_rejected: 'Отклонено поставщиком',
  agreed_in_sov: 'Согласовано в СОВ',
  returned_to_sale: 'Возвращена в продажу',
  processing_completed: 'Обработка завершена',
};

const state = {
  stores: [],
  facilityId: null,
  facility: null,
  employee: '',
  supplier: '',
  category: '',
  status: '',
  q: '',
  limit: 50,
  offset: 0,
  total: 0,
  pageItems: [],
  selected: new Map(),
};

// Подсказка для заблокированного флажка: за одну операцию нельзя смешивать
// позиции разных статусов.
const MIXED_STATUS_HINT =
  'За одну операцию можно выбрать позиции только одного статуса. ' +
  'Снимите выделение, чтобы выбрать позиции другого статуса.';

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

const $ = (id) => document.getElementById(id);

let toastTimer = null;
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

function itemStatus(item) {
  return item && item.status ? item.status : 'pending';
}

function itemStatusLabel(item) {
  const status = itemStatus(item);
  return (item && item.status_label) || STATUS_LABELS[status] || STATUS_LABELS.pending;
}

// Строку можно выбрать, если по её статусу доступно действие в кабинете:
// «Ожидает обработки» (создать задание), «Ожидает отправки на согласование
// поставщику» (отправить / вернуть в продажу), «Ожидает подтверждения»
// (подтвердить включение в СОВ при частичном согласовании / вернуть в продажу).
const SELECTABLE_STATUSES = new Set([
  'pending',
  'awaiting_submission',
  'awaiting_confirmation',
]);

function isRowSelectable(item) {
  return SELECTABLE_STATUSES.has(itemStatus(item));
}

// Позицию можно включить в новое задание на перемещение — только «Ожидает
// обработки» и ещё не привязанную к заданию.
function isMovementEligible(item) {
  return itemStatus(item) === 'pending' && !item.movement_id;
}

function statusClass(status) {
  return `status-${String(status || 'pending').replace(/_/g, '-')}`;
}

function createStatusBadge(item) {
  const badge = createEl(
    'span',
    `status-text ${statusClass(itemStatus(item))}`,
    itemStatusLabel(item)
  );
  badge.dataset.batchId = String(item.batch_id);
  return badge;
}

function updateStatusBadges() {
  document.querySelectorAll('.status-text[data-batch-id]').forEach((badge) => {
    const item = findPageItem(badge.dataset.batchId);
    if (!item) return;
    badge.textContent = itemStatusLabel(item);
    badge.className = `status-text ${statusClass(itemStatus(item))}`;
  });
}

// Плановая стоимость к возврату по позиции — в закупочных ценах.
function planCost(item) {
  return (Number(item.qty_available) || 0) * (Number(item.unit_cost) || 0);
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch (error) {
    throw new Error('Сервер вернул некорректный ответ');
  }

  if (!response.ok) {
    const error = new Error(
      data && data.error ? data.error : `Ошибка запроса: ${response.status}`
    );
    error.code = data && data.code;
    throw error;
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

function showToast(message, isError = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.toggle('is-error', isError);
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

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

function saveSession() {
  try {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        facilityId: state.facilityId,
        employee: state.employee,
      })
    );
  } catch (error) {
    // Приватный режим браузера может запрещать localStorage.
  }
}

function renderStoreBanner() {
  const store = state.facility;
  $('store-code').textContent = store ? store.code : '—';
  $('store-address').textContent = store ? store.address : '—';
  $('store-city').textContent = store ? store.city : '—';
  $('store-employee').textContent = `Сотрудник: ${CABINET_EMPLOYEE}`;
}

async function enterCabinet(store) {
  state.facilityId = String(store.id);
  state.facility = store;
  state.employee = CABINET_EMPLOYEE;
  state.supplier = '';
  state.category = '';
  state.status = '';
  state.q = '';
  state.offset = 0;
  state.selected.clear();

  saveSession();
  renderStoreBanner();

  $('login-facility').value = state.facilityId;
  $('login-view').hidden = true;
  $('cabinet-view').hidden = false;
  $('selection-bar').hidden = true;

  $('filter-supplier').value = '';
  $('filter-category').value = '';
  $('filter-status').value = '';
  $('filter-search').value = '';

  await loadCabinetFilters();
  await refresh({ resetOffset: true });
}

function showLogin() {
  state.selected.clear();
  updateSelectionBar();

  $('cabinet-view').hidden = true;
  $('login-view').hidden = false;
  $('selection-bar').hidden = true;
  if (state.facilityId) {
    $('login-facility').value = state.facilityId;
  }
  $('login-facility').focus();
}

async function loadStores() {
  const data = await fetchJson('/api/cabinet/stores');
  state.stores = data.stores || [];

  const select = $('login-facility');
  select.replaceChildren(new Option('Выберите магазин', ''));
  state.stores.forEach((store) => {
    select.add(
      new Option(`${store.code} · ${store.address}`, store.id)
    );
  });

  if (!state.stores.length) {
    select.options[0].textContent = 'Нет магазинов с мёртвым стоком';
    $('login-submit').disabled = true;
  }
}

async function loadCabinetFilters() {
  const data = await fetchJson(
    `/api/cabinet/filters?facility=${encodeURIComponent(state.facilityId)}`
  );
  fillSelect($('filter-supplier'), data.suppliers || [], 'Все поставщики');
  fillSelect($('filter-category'), data.categories || [], 'Все категории');
  fillSelect($('filter-status'), data.statuses || [], 'Все статусы');
  state.status = $('filter-status').value;
}

async function refreshCabinetFilters() {
  try {
    await loadCabinetFilters();
  } catch (error) {
    // Обновление списка статусов не должно ломать выполненное действие.
  }
}

function buildItemsParams() {
  const params = new URLSearchParams({
    facility: state.facilityId,
    limit: String(state.limit),
    offset: String(state.offset),
  });

  if (state.supplier) params.set('supplier', state.supplier);
  if (state.category) params.set('category', state.category);
  if (state.status) params.set('status', state.status);
  if (state.q) params.set('q', state.q);

  return params;
}

function buildSummaryParams() {
  const params = new URLSearchParams({ facility: state.facilityId });
  if (state.supplier) params.set('supplier', state.supplier);
  if (state.category) params.set('category', state.category);
  if (state.status) params.set('status', state.status);
  if (state.q) params.set('q', state.q);
  return params;
}

function renderKpis(summary) {
  $('kpi-batches').textContent = formatNumber(summary.dead_batches);
  $('kpi-qty').textContent = formatNumber(summary.dead_qty);
  $('kpi-cost').textContent = formatMoney(summary.dead_cost);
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

// Колонка «Товар и артикул (SKU)» — одним значением вида
// «Смеситель кухонный · АРТ-002-0062» (артикул поставщика).
function productArticleCell(item) {
  const wrap = document.createElement('span');
  const name = createEl('span', 'cell-product', item.product_name);
  name.title = item.product_name;
  wrap.append(name);

  const article = item.supplier_article || '';
  if (article) {
    wrap.append(createEl('span', 'article-sep', ' · '));
    wrap.append(createEl('span', 'cell-article', article));
  }

  return wrap;
}

// «К возврату, план / факт». План — изначально рассчитанный остаток партии
// (qty_available). Факт — фактически перемещённое в буфер возврата (Б-02);
// товар из зоны уценки (У-01) в факт не входит, поэтому берём qty_buffer.
function createPlanFactQtyCell(item) {
  const plan = Number(item.qty_available) || 0;
  const fact = item.qty_buffer === null || item.qty_buffer === undefined
    ? null
    : Number(item.qty_buffer);

  const wrap = createEl('span', 'plan-fact');
  wrap.append(createEl('span', 'plan-fact-value', formatNumber(plan)));
  wrap.append(createEl('span', 'plan-fact-sep', '/'));
  wrap.append(
    createEl('span', 'plan-fact-value', fact === null ? '—' : formatNumber(fact))
  );
  return wrap;
}

// «Сумма к возврату, план / факт» — стоимость в закупочных ценах.
function createPlanFactAmountCell(item) {
  const unitCost = Number(item.unit_cost) || 0;
  const plan = Number(item.qty_available) || 0;
  const fact = item.qty_buffer === null || item.qty_buffer === undefined
    ? null
    : Number(item.qty_buffer);

  const wrap = createEl('span', 'plan-fact');
  wrap.append(
    createEl('span', 'plan-fact-value', formatPlainMoney(plan * unitCost))
  );
  wrap.append(createEl('span', 'plan-fact-sep', '/'));
  wrap.append(
    createEl(
      'span',
      'plan-fact-value',
      fact === null ? '—' : formatPlainMoney(fact * unitCost)
    )
  );
  return wrap;
}

// Ссылка-документ, открывающая карточку (Drawer) по клику/Enter.
function createDocumentLink(text, title, onClick) {
  const link = createEl('span', 'doc-link', text);
  if (title) link.title = title;

  link.addEventListener('click', onClick);
  link.tabIndex = 0;
  link.setAttribute('role', 'link');
  link.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClick();
    }
  });
  return link;
}

// «Документы» — номера сформированных документов по одному на строку:
// задание на перемещение (ПЗ) и заявка на возврат (ЗВ) открываются в Drawer,
// соглашение о возврате (СВ) — в новой вкладке в формате PDF.
function createDocumentsCell(item) {
  const lines = [];

  if (item.movement_number && item.movement_id) {
    const movementId = item.movement_id;
    lines.push(
      createDocumentLink(
        item.movement_number,
        'Открыть задание на перемещение в буферную зону',
        () => {
          if (typeof window.openMovementDrawer === 'function') {
            window.openMovementDrawer(movementId, {
              batchId: item.batch_id,
              supplyNumber: item.supply_number || '',
              sku: item.supplier_article || '',
              productName: item.product_name || '',
            });
          }
        }
      )
    );
  }

  if (item.return_request_number && item.return_request_id) {
    const requestId = item.return_request_id;
    const title = item.return_request_qty_comment
      ? 'Открыть заявку. Причина изменения количества: ' +
        item.return_request_qty_comment
      : 'Открыть заявку на возврат';
    lines.push(
      createDocumentLink(item.return_request_number, title, () => {
        if (typeof window.openRequestDrawer === 'function') {
          window.openRequestDrawer(requestId, item.batch_id);
        }
      })
    );
  }

  if (item.agreement_number && item.agreement_pdf_url) {
    const link = document.createElement('a');
    link.className = 'doc-link';
    link.textContent = item.agreement_number;
    link.href = item.agreement_pdf_url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title =
      `Соглашение о возврате № ${item.agreement_number} от ` +
      `${formatDate(item.agreement_date)}`;
    lines.push(link);
  }

  if (!lines.length) return '—';

  const wrap = document.createDocumentFragment();
  lines.forEach((link) => {
    const line = createEl('div', 'doc-line');
    line.append(link);
    wrap.append(line);
  });
  return wrap;
}

function renderItems(data) {
  state.total = Number(data.total) || 0;
  state.offset = Number(data.offset) || 0;
  state.pageItems = Array.isArray(data.items) ? data.items : [];

  const body = $('items-body');
  body.replaceChildren();

  // Статус уже выбранных позиций. Пока он есть, позиции других статусов
  // выбрать нельзя — за одну операцию смешивать статусы запрещено.
  const statusLock = selectedStatusKey();

  if (!state.pageItems.length) {
    const row = document.createElement('tr');
    const empty = cell('По выбранным фильтрам ничего не найдено', 'empty');
    empty.colSpan = 8;
    row.append(empty);
    body.append(row);
  } else {
    state.pageItems.forEach((item) => {
      const id = String(item.batch_id);
      // Недоступные для выбора позиции не должны оставаться в выделении.
      if (!isRowSelectable(item)) state.selected.delete(id);
      const isSelected = state.selected.has(id);
      const row = document.createElement('tr');
      if (isSelected) row.classList.add('is-selected');

      const checkCell = document.createElement('td');
      checkCell.className = 'check-col';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'row-check';
      checkbox.dataset.batchId = id;
      checkbox.checked = isSelected;
      checkbox.setAttribute('aria-label', `Выбрать ${item.product_name}`);
      if (!isRowSelectable(item)) {
        checkbox.disabled = true;
        checkbox.checked = false;
        checkbox.title = 'Позицию нельзя выбрать в текущем статусе';
      } else if (statusLock && itemStatus(item) !== statusLock) {
        // Уже выбрана позиция другого статуса — эту строку блокируем.
        checkbox.disabled = true;
        checkbox.checked = false;
        checkbox.title = MIXED_STATUS_HINT;
      }
      checkCell.append(checkbox);

      row.append(
        checkCell,
        cell(item.supplier_name, 'cell-strong'),
        cell(productArticleCell(item)),
        cell(item.supply_number || '—', 'cell-supply'),
        cell(createPlanFactQtyCell(item), 'num cell-plan-fact'),
        cell(createPlanFactAmountCell(item), 'num cell-cost'),
        cell(createStatusBadge(item), 'status-cell'),
        cell(createDocumentsCell(item), 'documents-cell')
      );

      body.append(row);
    });
  }

  const shownFrom = state.total === 0 ? 0 : state.offset + 1;
  const shownTo = Math.min(state.offset + Number(data.limit), state.total);

  $('table-count').textContent = `${formatNumber(state.total)} поз.`;
  $('showing').textContent = state.total === 0
    ? 'Нет данных'
    : `Показано ${formatNumber(shownFrom)}–${formatNumber(shownTo)} из ${formatNumber(state.total)}`;

  $('prev-page').disabled = state.offset <= 0;
  $('next-page').disabled =
    state.offset + Number(data.limit) >= state.total;

  updateSelectPage();
  updateSelectionBar();
}

async function refresh(options = {}) {
  const { resetOffset = false } = options;
  if (resetOffset) state.offset = 0;

  setLoading(true);
  hideError();

  try {
    const [summary, items] = await Promise.all([
      fetchJson(`/api/summary?${buildSummaryParams().toString()}`),
      fetchJson(`/api/cabinet/items?${buildItemsParams().toString()}`),
    ]);

    renderKpis(summary.summary);
    renderItems(items);
  } catch (error) {
    showError(error.message || 'Не удалось загрузить данные');
  } finally {
    setLoading(false);
  }
}

function syncCheckboxes() {
  document.querySelectorAll('.row-check').forEach((checkbox) => {
    const id = checkbox.dataset.batchId;
    const checked = state.selected.has(id);
    checkbox.checked = checked;
    const row = checkbox.closest('tr');
    if (row) row.classList.toggle('is-selected', checked);
  });
  updateRowCheckboxAvailability();
}

// Статус уже выбранных позиций (или null, если ничего не выбрано).
// Используется, чтобы не смешивать статусы в одной операции.
function selectedStatusKey() {
  for (const item of state.selected.values()) {
    return itemStatus(item);
  }
  return null;
}

// Блокирует флажки позиций с другим статусом, пока есть выделение. Так за одну
// операцию нельзя смешать позиции разных статусов; снятие выделения
// разблокирует их снова.
function updateRowCheckboxAvailability() {
  const lock = selectedStatusKey();
  document.querySelectorAll('.row-check').forEach((checkbox) => {
    const item = findPageItem(checkbox.dataset.batchId);
    if (!item) return;

    if (!isRowSelectable(item)) {
      checkbox.disabled = true;
      checkbox.checked = false;
      return;
    }

    const blocked = Boolean(lock) && itemStatus(item) !== lock;
    checkbox.disabled = blocked;
    if (blocked) {
      checkbox.checked = false;
      checkbox.title = MIXED_STATUS_HINT;
    } else {
      checkbox.removeAttribute('title');
    }
  });
}

function updateSelectPage() {
  const selectPage = $('select-page');
  const checkboxes = [...document.querySelectorAll('.row-check')].filter(
    (checkbox) => !checkbox.disabled
  );
  const checked = checkboxes.filter((checkbox) => checkbox.checked);

  selectPage.disabled = checkboxes.length === 0;
  selectPage.checked = checkboxes.length > 0 && checked.length === checkboxes.length;
  selectPage.indeterminate =
    checked.length > 0 && checked.length < checkboxes.length;
}

function updateSelectionBar() {
  const items = [...state.selected.values()];
  const count = items.length;
  const qty = items.reduce(
    (sum, item) => sum + (Number(item.qty_available) || 0),
    0
  );
  const cost = items.reduce((sum, item) => sum + planCost(item), 0);

  const stockCheckItems = items.filter(
    (item) => itemStatus(item) === 'stock_check'
  );
  const submissionItems = items.filter(
    (item) => itemStatus(item) === 'awaiting_submission'
  );
  const underReviewItems = items.filter(
    (item) => itemStatus(item) === 'under_review'
  );

  $('sel-count').textContent = formatNumber(count);
  $('sel-qty').textContent = formatNumber(qty);
  $('sel-cost').textContent = formatMoney(cost);
  $('selection-bar').hidden = count === 0;
  document.body.classList.toggle('has-selection', count > 0);

  const submitButton = $('submit-approval');
  const confirmButton = $('confirm-sov');
  const returnButton = $('return-to-sale');
  const magicLinkButton = $('magic-link');

  // Действия зависят только от статуса выбранных позиций (за одну операцию
  // можно выбрать позиции только одного статуса).
  const allPending =
    items.length > 0 &&
    items.every((item) => itemStatus(item) === 'pending');
  const allSubmission =
    items.length > 0 &&
    items.every((item) => itemStatus(item) === 'awaiting_submission');
  const allConfirmation =
    items.length > 0 &&
    items.every((item) => itemStatus(item) === 'awaiting_confirmation');
  const allSupplierPartial =
    allConfirmation && items.every((item) => item.supplier_partial === true);

  const submissionReady =
    allSubmission &&
    items.every(
      (item) => item.qty_counted !== null && item.qty_counted !== undefined
    );

  submitButton.hidden = !allSubmission;
  submitButton.disabled = !submissionReady;
  submitButton.title = submissionReady
    ? 'Перевести в статус «На согласовании»'
    : 'Доступно после подтверждения остатков по всем выбранным позициям';

  confirmButton.hidden = !allSupplierPartial;
  confirmButton.disabled = false;

  returnButton.hidden = !(allSubmission || allConfirmation);
  returnButton.disabled = false;

  $('status-group').hidden = !(allSubmission || allConfirmation);

  const movementReady =
    allPending && items.every((item) => isMovementEligible(item));
  const documentsGroup = $('documents-group');
  // Создать задание можно только для позиций «Ожидает обработки».
  if (documentsGroup) documentsGroup.hidden = !allPending;

  if (magicLinkButton) {
    magicLinkButton.disabled = !movementReady;
    magicLinkButton.title = movementReady
      ? 'Сформировать задание на перемещение для выбранных позиций и передать логисту'
      : 'Среди выбранных позиций есть уже включённые в задание';
  }

  let hint = '';
  if (count > 0) {
    if (allSubmission) {
      const missingCount = submissionItems.some(
        (item) =>
          item.qty_counted === null || item.qty_counted === undefined
      );
      hint = missingCount
        ? 'По части позиций не подтверждён остаток — ' +
          'откройте задание и внесите результаты подсчёта.'
        : 'Остатки подтверждены. Отправьте позиции на согласование поставщику ' +
          'или верните их в продажу.';
    } else if (allConfirmation) {
      hint = allSupplierPartial
        ? 'Поставщик согласовал меньше 70 % запрошенного объёма. ' +
          'Подтвердите включение в СОВ или верните позиции в продажу.'
        : 'Позиции ожидают подтверждения. Верните их в продажу, ' +
          'если возврат не нужен.';
    } else if (underReviewItems.length) {
      hint = 'Позиции уже находятся на согласовании у поставщика.';
    } else if (stockCheckItems.length) {
      hint =
        'Задание сформировано. Откройте карточку в колонке «Задание на перемещение», ' +
        'чтобы внести результаты, скачать или отправить бланк.';
    } else if (allPending) {
      hint =
        'Нажмите «Создать задание» — сформируется задание на перемещение ' +
        'в буферную зону для выбранных позиций.';
    }
  }

  $('selection-hint').textContent = hint;
  $('selection-hint').hidden = !hint;
}

// Подтверждение включения в СОВ для позиций, которые поставщик согласовал
// меньше чем на 70 % (awaiting_confirmation, причина supplier_partial).
async function confirmSov() {
  const items = [...state.selected.values()];
  if (
    !items.length ||
    items.some((item) => itemStatus(item) !== 'awaiting_confirmation')
  ) {
    showError('Выберите позиции, ожидающие подтверждения');
    return;
  }

  setLoading(true);
  hideError();

  try {
    await fetchJson('/api/cabinet/return-request-items/confirm-sov', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        facility_id: Number(state.facilityId),
        employee_name: state.employee,
        item_ids: items.map((item) => Number(item.return_request_item_id)),
      }),
    });

    state.selected.clear();
    await refreshCabinetFilters();
    await refresh();
    showToast('Задание на возврат товара сформировано');
  } catch (error) {
    showError(error.message || 'Не удалось подтвердить включение в СОВ');
  } finally {
    setLoading(false);
  }
}

// Возврат выбранных позиций в продажу (awaiting_submission и
// awaiting_confirmation). После действия — стандартный тост.
async function returnToSale() {
  const items = [...state.selected.values()];
  if (
    !items.length ||
    items.some(
      (item) =>
        itemStatus(item) !== 'awaiting_submission' &&
        itemStatus(item) !== 'awaiting_confirmation'
    )
  ) {
    showError('Выберите позиции, ожидающие отправки или подтверждения');
    return;
  }

  setLoading(true);
  hideError();

  try {
    await fetchJson('/api/cabinet/return-request-items/return-to-sale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        facility_id: Number(state.facilityId),
        employee_name: state.employee,
        batch_ids: items.map((item) => Number(item.batch_id)),
      }),
    });

    state.selected.clear();
    await refreshCabinetFilters();
    await refresh();
    showToast('Задание на возврат товара сформировано');
  } catch (error) {
    showError(error.message || 'Не удалось вернуть позиции в продажу');
  } finally {
    setLoading(false);
  }
}

function findPageItem(id) {
  return state.pageItems.find((item) => String(item.batch_id) === id);
}

function applyStatusUpdates(rows) {
  const byId = new Map(
    (rows || []).map((row) => [String(row.batch_id), row])
  );

  const apply = (item) => {
    const row = byId.get(String(item.batch_id));
    if (!row) return;
    item.status = row.status;
    item.status_label = row.status_label;
    item.status_updated_at = row.status_updated_at || item.status_updated_at;
  };

  state.pageItems.forEach(apply);
  state.selected.forEach(apply);

  // После смены статуса часть строк могла стать недоступной для выбора.
  [...state.selected.keys()].forEach((id) => {
    const item = state.selected.get(id);
    if (!item || !isRowSelectable(item)) state.selected.delete(id);
  });

  updateStatusBadges();
  updateRowCheckboxAvailability();
  updateSelectionBar();
}

function markSelectedStockCheck() {
  let changed = false;

  const apply = (item) => {
    if (itemStatus(item) !== 'pending') return;
    item.status = 'stock_check';
    item.status_label = STATUS_LABELS.stock_check;
    item.status_updated_at = new Date().toISOString();
    changed = true;
  };

  state.selected.forEach(apply);
  state.pageItems.forEach(apply);

  if (changed) {
    updateStatusBadges();
    updateSelectionBar();
  }
}

async function submitForApproval() {
  const items = [...state.selected.values()];

  if (
    !items.length ||
    items.some((item) => itemStatus(item) !== 'awaiting_submission')
  ) {
    showError(
      'Сначала подтвердите остатки по всем выбранным позициям'
    );
    return;
  }

  setLoading(true);
  hideError();

  try {
    const data = await fetchJson('/api/cabinet/items/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        facility_id: Number(state.facilityId),
        employee_name: state.employee,
        action: 'submit_approval',
        batch_ids: items.map((item) => Number(item.batch_id)),
      }),
    });

    applyStatusUpdates(data.items);

    // Проставляем номер и id созданной заявки в колонке «Заявка на возврат»,
    // не дожидаясь полной перезагрузки списка.
    const requestBySupplier = new Map(
      (data.requests || []).map((request) => [
        String(request.supplier_id),
        request,
      ])
    );
    const touched = new Set();

    const assignNumber = (item) => {
      const request = requestBySupplier.get(String(item.supplier_id));
      if (!request || item.return_request_number) return;
      item.return_request_number = request.number;
      item.return_request_id = request.id;
      touched.add(String(item.batch_id));
    };

    state.pageItems.forEach(assignNumber);
    state.selected.forEach(assignNumber);

    if (touched.size) {
      document.querySelectorAll('#items-body tr').forEach((row) => {
        const checkbox = row.querySelector('.row-check');
        if (!checkbox || !touched.has(checkbox.dataset.batchId)) return;
        const item = findPageItem(checkbox.dataset.batchId);
        const cell = row.querySelector('.documents-cell');
        if (!item || !cell) return;
        cell.replaceChildren(createDocumentsCell(item));
      });
    }

    const numbers = (data.requests || []).map((request) => request.number);
    const message =
      `Позиции отправлены на согласование поставщику: ${formatNumber(items.length)}` +
      (numbers.length ? `. Заявка: ${numbers.join(', ')}` : '');

    showToast(message);
    await refreshCabinetFilters();
  } catch (error) {
    showError(error.message || 'Не удалось отправить позиции на согласование');
  } finally {
    setLoading(false);
  }
}

function toggleItem(item, checked) {
  const id = String(item.batch_id);
  if (checked) {
    state.selected.set(id, { ...item });
  } else {
    state.selected.delete(id);
  }

  const row = document.querySelector(`.row-check[data-batch-id="${id}"]`);
  if (row) {
    const tr = row.closest('tr');
    if (tr) tr.classList.toggle('is-selected', checked);
  }

  // Пока есть выделение, флажки позиций других статусов блокируем.
  updateRowCheckboxAvailability();
  updateSelectPage();
  updateSelectionBar();
}

function selectedPayload() {
  return [...state.selected.values()].map((item) => ({
    batch_id: item.batch_id,
  }));
}

function requestPayload() {
  return {
    facility_id: Number(state.facilityId),
    employee_name: state.employee,
    items: selectedPayload(),
  };
}


async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      // В некоторых браузерах буфер обмена без жеста пользователя не отвечает
      // вовсе, поэтому ограничиваем ожидание и уходим на запасной способ.
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise((resolve, reject) =>
          setTimeout(() => reject(new Error('clipboard timeout')), 800)
        ),
      ]);
      return true;
    } catch (error) {
      // переходим к запасному способу
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch (error) {
    return false;
  }
}

async function sendMagicLink() {
  if (!state.selected.size) {
    showError('Сначала выберите хотя бы одну позицию');
    return;
  }

  const selectedItems = [...state.selected.values()];
  if (selectedItems.some((item) => !isMovementEligible(item))) {
    showError(
      'Среди выбранных позиций есть уже включённые в задание или ' +
        'отправленные на согласование. Уберите их из выбора.'
    );
    return;
  }

  setLoading(true);
  hideError();

  try {
    const response = await fetch('/api/cabinet/movement/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestPayload()),
    });

    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      // ignore
    }

    if (!response.ok) {
      throw new Error(
        (data && data.error) || `Не удалось создать задание: ${response.status}`
      );
    }

    markSelectedStockCheck();
    await refreshCabinetFilters();
    await refresh();

    const base = `Задание № ${data.number} создано`;

    if (data.url) {
      const copied = await copyText(data.url);
      if (data.email_sent) {
        showToast(
          copied
            ? `${base} и отправлена на ${data.email_to}. Скопирована`
            : `${base} и отправлена на ${data.email_to}`
        );
      } else {
        showToast(
          copied
            ? `${base}. Почта не настроена — ссылка скопирована`
            : `${base}. Почта не настроена`
        );
      }
    } else {
      showToast(base);
    }
  } catch (error) {
    showError(error.message || 'Не удалось создать задание');
  } finally {
    setLoading(false);
  }
}

function bindEvents() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();

    const facilityId = $('login-facility').value;
    const store = state.stores.find(
      (item) => String(item.id) === String(facilityId)
    );

    if (!store) {
      showError('Выберите магазин');
      return;
    }

    try {
      await enterCabinet(store);
    } catch (error) {
      showError(error.message || 'Не удалось открыть личный кабинет');
    }
  });

  $('change-store').addEventListener('click', showLogin);

  $('filter-supplier').addEventListener('change', (event) => {
    state.supplier = event.target.value;
    refresh({ resetOffset: true });
  });

  $('filter-category').addEventListener('change', (event) => {
    state.category = event.target.value;
    refresh({ resetOffset: true });
  });

  $('filter-status').addEventListener('change', (event) => {
    state.status = event.target.value;
    refresh({ resetOffset: true });
  });

  let searchTimer = null;
  $('filter-search').addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = event.target.value.trim();
      refresh({ resetOffset: true });
    }, 300);
  });

  $('items-body').addEventListener('change', (event) => {
    const checkbox = event.target.closest('.row-check');
    if (checkbox) {
      const item = findPageItem(checkbox.dataset.batchId);
      if (item) toggleItem(item, checkbox.checked);
      return;
    }

  });

  $('select-page').addEventListener('change', (event) => {
    const checked = event.target.checked;

    // «Выбрать все» тоже не смешивает статусы: выделяем только строки того
    // статуса, что у первой доступной позиции страницы.
    const selectable = state.pageItems.filter(isRowSelectable);
    const lock = selectable.length ? itemStatus(selectable[0]) : null;

    state.pageItems.forEach((item) => {
      if (!isRowSelectable(item)) return;
      if (checked && lock && itemStatus(item) !== lock) return;
      const id = String(item.batch_id);
      if (checked) {
        state.selected.set(id, { ...item });
      } else {
        state.selected.delete(id);
      }
    });

    syncCheckboxes();
    updateSelectPage();
    updateSelectionBar();
  });

  $('prev-page').addEventListener('click', () => {
    state.offset = Math.max(0, state.offset - state.limit);
    refresh();
  });

  $('next-page').addEventListener('click', () => {
    state.offset += state.limit;
    refresh();
  });

  $('submit-approval').addEventListener('click', submitForApproval);
  $('confirm-sov').addEventListener('click', confirmSov);
  $('return-to-sale').addEventListener('click', returnToSale);
  $('magic-link').addEventListener('click', sendMagicLink);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (typeof window.closeRequestDrawer === 'function') {
      window.closeRequestDrawer();
    }
  });
}

// Интерфейсы карточки задания используют эти функции для уведомлений и
// обновления таблицы позиций после завершения подсчёта.
// Важно: передаём саму функцию refresh, а не стрелку-обёртку, которая
// обратилась бы к window.refresh (тот же глобальный binding) и ушла бы в
// бесконечную рекурсию.
window.refresh = refresh;
window.showError = showError;
window.showToast = showToast;
window.copyText = copyText;
// Сотрудник кабинета фиксирован — карточка задания берёт его как исполнителя.
window.getCabinetEmployee = () => CABINET_EMPLOYEE;

async function init() {
  bindEvents();

  try {
    await loadStores();

    const session = readSession();
    const store = session
      ? state.stores.find(
          (item) => String(item.id) === String(session.facilityId)
        )
      : null;

    if (store) {
      try {
        await enterCabinet(store);
      } catch (error) {
        showLogin();
        showError(error.message || 'Не удалось открыть личный кабинет');
      }
    } else {
      showLogin();
    }
  } catch (error) {
    showError(error.message || 'Не удалось загрузить магазины');
    showLogin();
  }
}

init();
