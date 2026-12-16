const state = {
  supplier: '',
  facility: '',
  category: '',
  status: '',
  q: '',
  limit: 50,
  offset: 0,
  total: 0,
};

const rub = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 0,
});

const rubCompact = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  notation: 'compact',
  maximumFractionDigits: 1,
});

const numberFormat = new Intl.NumberFormat('ru-RU');
const moneyPlain = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 2,
});
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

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

function statusBadge(status) {
  const key = status || 'pending';
  const label = STATUS_LABELS[key] || STATUS_LABELS.pending;
  return createEl(
    'span',
    `status-text status-${String(key).replace(/_/g, '-')}`,
    label
  );
}

const donutColors = [
  '#00843d',
  '#78be20',
  '#ee8422',
  '#2f7d6a',
  '#9bc53d',
  '#d9a441',
  '#5f8f6a',
  '#c7d9a8',
  '#b85f08',
  '#8fb7a0',
];

const $ = (id) => document.getElementById(id);

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function money(value) {
  return rub.format(Number(value) || 0);
}

function moneyCompact(value) {
  return rubCompact.format(Number(value) || 0);
}

function num(value) {
  return numberFormat.format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function formatPercent(value) {
  return `${(Number(value) * 100).toFixed(1).replace('.', ',')}%`;
}

async function fetchJson(url) {
  const response = await fetch(url);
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

function buildParams() {
  const params = new URLSearchParams();
  if (state.supplier) params.set('supplier', state.supplier);
  if (state.facility) params.set('facility', state.facility);
  if (state.category) params.set('category', state.category);
  if (state.status) params.set('status', state.status);
  if (state.q) params.set('q', state.q);
  return params;
}

function setLoading(isLoading) {
  document.body.classList.toggle('is-loading', isLoading);
  document.body.setAttribute('aria-busy', isLoading ? 'true' : 'false');
}

function showError(message) {
  const banner = $('error-banner');
  banner.textContent = message;
  banner.hidden = false;
}

function hideError() {
  $('error-banner').hidden = true;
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

async function loadFilters() {
  const data = await fetchJson('/api/filters');
  fillSelect($('filter-supplier'), data.suppliers, 'Все поставщики');
  fillSelect($('filter-facility'), data.facilities, 'Все магазины');
  fillSelect($('filter-category'), data.categories, 'Все категории');
  fillSelect($('filter-status'), data.statuses || [], 'Все статусы');
  state.status = $('filter-status').value;
}

function renderBars(container, rows, options) {
  const { labelKey, valueKey, titleKey, valueFormatter, rowClass } = options;
  container.replaceChildren();

  const values = rows.map((row) => Number(row[valueKey]) || 0);
  const max = Math.max(...values, 0);

  if (!rows.length || max <= 0) {
    container.append(createEl('div', 'bars-empty', 'Нет данных за выбранный период'));
    return;
  }

  rows.forEach((row, index) => {
    const value = Number(row[valueKey]) || 0;
    const barRow = createEl('div', 'bar-row');
    if (rowClass) barRow.classList.add(rowClass(index, row));

    const label = createEl('div', 'bar-label', row[labelKey]);
    if (titleKey && row[titleKey]) label.title = row[titleKey];

    const track = createEl('div', 'bar-track');
    const fill = createEl('div', 'bar-fill');
    fill.style.width = value > 0 ? `${Math.max(2, (value / max) * 100)}%` : '0%';
    track.append(fill);

    const amount = createEl(
      'div',
      'bar-value',
      valueFormatter ? valueFormatter(row) : moneyCompact(value)
    );

    barRow.append(label, track, amount);
    container.append(barRow);
  });
}

function renderSupplierBars(rows) {
  renderBars($('supplier-bars'), rows, {
    labelKey: 'supplier_name',
    valueKey: 'dead_cost',
  });
}

function renderStoreBars(rows) {
  const normalized = rows.map((row) => ({
    ...row,
    short_label: `${row.facility_code} · ${row.city}`,
  }));

  renderBars($('store-bars'), normalized, {
    labelKey: 'short_label',
    valueKey: 'dead_cost',
    titleKey: 'facility_name',
  });
}

function renderAgeBars(rows) {
  const buckets = [
    { key: '30-59', label: '30–59 дней', className: 'age-0' },
    { key: '60-89', label: '60–89 дней', className: 'age-1' },
    { key: '90+', label: '90+ дней', className: 'age-2' },
  ];

  const byKey = new Map(rows.map((row) => [row.age_bucket, row]));
  const normalized = buckets.map((bucket) => {
    const row = byKey.get(bucket.key) || {};
    return {
      label: bucket.label,
      dead_cost: Number(row.dead_cost) || 0,
      dead_batches: Number(row.dead_batches) || 0,
      className: bucket.className,
    };
  });

  renderBars($('age-bars'), normalized, {
    labelKey: 'label',
    valueKey: 'dead_cost',
    rowClass: (index, row) => row.className,
    valueFormatter: (row) =>
      `${moneyCompact(row.dead_cost)} · ${num(row.dead_batches)} поз.`,
  });
}

function renderCategoryDonut(rows) {
  const donut = $('category-donut');
  const legend = $('category-legend');
  const center = $('donut-total');

  const items = rows
    .map((row) => ({
      name: row.category_name,
      value: Number(row.dead_cost) || 0,
    }))
    .filter((row) => row.value > 0);

  const total = items.reduce((sum, row) => sum + row.value, 0);

  legend.replaceChildren();

  if (!items.length || total <= 0) {
    donut.style.background = '#edf2ec';
    center.textContent = '0 ₽';
    legend.append(createEl('div', 'legend-empty', 'Нет мёртвого стока'));
    return;
  }

  let cursor = 0;
  const stops = [];

  items.forEach((item, index) => {
    const start = cursor;
    const end = cursor + (item.value / total) * 100;
    stops.push(`${donutColors[index % donutColors.length]} ${start}% ${end}%`);
    cursor = end;
  });

  donut.style.background = `conic-gradient(${stops.join(', ')})`;
  center.textContent = moneyCompact(total);

  items.forEach((item, index) => {
    const row = createEl('div', 'legend-item');
    const dot = createEl('span', 'legend-dot');
    dot.style.background = donutColors[index % donutColors.length];

    const name = createEl('span', 'legend-name', item.name);
    name.title = `${item.name} · ${formatPercent(item.value / total)}`;

    const value = createEl('span', 'legend-value', moneyCompact(item.value));
    row.append(dot, name, value);
    legend.append(row);
  });
}

function renderSummary(data) {
  const summary = data.summary;
  const deadCost = Number(summary.dead_cost) || 0;
  const availableCost = Number(summary.available_cost) || 0;
  const deadShare = availableCost > 0 ? deadCost / availableCost : 0;

  $('kpi-cost').textContent = money(deadCost);
  $('kpi-cost-sub').textContent = availableCost > 0
    ? `${formatPercent(deadShare)} от стоимости остатка`
    : 'нет остатка';

  $('kpi-qty').textContent = num(summary.dead_qty);
  $('kpi-qty-sub').textContent = `в ${num(summary.stores_with_dead)} магазинах`;

  $('kpi-batches').textContent = num(summary.dead_batches);
  $('kpi-batches-sub').textContent = `у ${num(summary.suppliers_with_dead)} поставщиков`;

  $('kpi-days').textContent = `${num(summary.avg_days_without_sale)} дн.`;

  renderSupplierBars(data.by_supplier || []);
  renderCategoryDonut(data.by_category || []);
  renderAgeBars(data.by_age || []);
  renderStoreBars(data.by_store || []);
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
// «Насос циркуляционный Pro 25/6 · АРТ-013-0058», где артикул берётся
// у поставщика (supplier_product.supplier_article).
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

function renderItems(data) {
  state.total = Number(data.total) || 0;
  state.offset = Number(data.offset) || 0;

  const body = $('items-body');
  body.replaceChildren();

  if (!data.items.length) {
    const row = document.createElement('tr');
    const empty = cell('По выбранным фильтрам ничего не найдено', 'empty');
    empty.colSpan = 7;
    row.append(empty);
    body.append(row);
  } else {
    data.items.forEach((item) => {
      const row = document.createElement('tr');
      if (item.is_dead) row.classList.add('is-dead');

      const product = productArticleCell(item);

      const days = Number(item.days_without_sale) || 0;
      let daysClass = 'num cell-days';
      if (days >= 90) daysClass += ' is-critical';
      else if (days >= 60) daysClass += ' is-warning';

      row.append(
        cell(item.supplier_name, 'cell-strong'),
        cell(item.facility_code),
        cell(product),
        cell(num(days), daysClass),
        cell(num(item.qty_available), 'num cell-strong'),
        cell(moneyPlain.format(Number(item.available_cost) || 0), 'num cell-cost'),
        cell(statusBadge(item.status), 'status-cell')
      );

      body.append(row);
    });
  }

  const shownFrom = state.total === 0 ? 0 : state.offset + 1;
  const shownTo = Math.min(state.offset + Number(data.limit), state.total);

  $('table-count').textContent = `${num(state.total)} поз.`;
  $('showing').textContent = state.total === 0
    ? 'Нет данных'
    : `Показано ${num(shownFrom)}–${num(shownTo)} из ${num(state.total)}`;

  $('prev-page').disabled = state.offset <= 0;
  $('next-page').disabled = state.offset + Number(data.limit) >= state.total;
}

async function refresh(options = {}) {
  const { resetOffset = false } = options;
  if (resetOffset) state.offset = 0;

  setLoading(true);
  hideError();

  try {
    const summaryParams = buildParams();
    const itemsParams = buildParams();
    itemsParams.set('limit', String(state.limit));
    itemsParams.set('offset', String(state.offset));

    const [summary, items] = await Promise.all([
      fetchJson(`/api/summary?${summaryParams.toString()}`),
      fetchJson(`/api/items?${itemsParams.toString()}`),
    ]);

    renderSummary(summary);
    renderItems(items);
  } catch (error) {
    showError(error.message || 'Не удалось загрузить данные');
  } finally {
    setLoading(false);
  }
}

function bindEvents() {
  $('filter-supplier').addEventListener('change', (event) => {
    state.supplier = event.target.value;
    refresh({ resetOffset: true });
  });

  $('filter-facility').addEventListener('change', (event) => {
    state.facility = event.target.value;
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

  $('reset-filters').addEventListener('click', () => {
    state.supplier = '';
    state.facility = '';
    state.category = '';
    state.status = '';
    state.q = '';

    $('filter-supplier').value = '';
    $('filter-facility').value = '';
    $('filter-category').value = '';
    $('filter-status').value = '';
    $('filter-search').value = '';

    refresh({ resetOffset: true });
  });

  $('prev-page').addEventListener('click', () => {
    state.offset = Math.max(0, state.offset - state.limit);
    refresh();
  });

  $('next-page').addEventListener('click', () => {
    state.offset += state.limit;
    refresh();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const drawer = $('request-drawer');
    if (drawer && !drawer.hidden && typeof window.closeRequestDrawer === 'function') {
      window.closeRequestDrawer();
    }
  });
}

async function init() {
  bindEvents();
  try {
    await loadFilters();
  } catch (error) {
    showError(error.message || 'Не удалось загрузить фильтры');
  }
  refresh();
}

init();
