const $ = (id) => document.getElementById(id);

const token = (() => {
  const parts = window.location.pathname.split('/').filter(Boolean);
  return parts.length ? decodeURIComponent(parts[parts.length - 1]) : '';
})();

const state = {
  task: null,
  items: [],
  readOnly: false,
  staffId: null,
  staffList: [],
};

const STAFF_KEY = `sov:buffer-task:${token}:staff_id`;

function getSavedStaffId() {
  try {
    const value = localStorage.getItem(STAFF_KEY);
    return value ? Number(value) : null;
  } catch (error) {
    return null;
  }
}

function saveStaffId(id) {
  try {
    localStorage.setItem(STAFF_KEY, String(id));
  } catch (error) {
    // приватный режим — работаем без сохранения
  }
}

function clearSavedStaffId() {
  try {
    localStorage.removeItem(STAFF_KEY);
  } catch (error) {
    // ignore
  }
}

state.staffId = getSavedStaffId();

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer = null;
let errorTimer = null;

function showToast(message, isError = false) {
  const box = $('toast');
  box.textContent = message;
  box.classList.toggle('is-error', Boolean(isError));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 3600);
}

function showError(message) {
  const box = $('error-banner');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => {
    box.hidden = true;
  }, 6000);
}

function showState(title, text) {
  $('state-title').textContent = title;
  $('state-text').textContent = text;
  $('state-message').hidden = false;
  $('task-view').hidden = true;
  const select = $('staff-select');
  const blocked = $('staff-blocked');
  if (select) select.hidden = true;
  if (blocked) blocked.hidden = true;
}

function setLoading(isLoading) {
  document.body.classList.toggle('is-loading', Boolean(isLoading));
}

function hideAllScreens() {
  $('state-message').hidden = true;
  $('task-view').hidden = true;
  $('staff-select').hidden = true;
  $('staff-blocked').hidden = true;
}

function renderStaffOptions(list, selectedId) {
  const box = $('staff-select-list');
  box.replaceChildren();
  (list || []).forEach((person) => {
    const label = createEl('label', 'staff-option');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'staff-option';
    radio.value = String(person.id);
    radio.checked = String(person.id) === String(selectedId || '');
    radio.addEventListener('change', () => {
      const confirm = $('staff-select-confirm');
      if (confirm) confirm.disabled = false;
    });
    const text = createEl('span', 'staff-option-text');
    text.append(createEl('span', 'staff-option-name', person.full_name));
    if (person.role) {
      text.append(createEl('span', 'staff-option-role', person.role));
    }
    label.append(radio, text);
    box.append(label);
  });

  return box;
}

function showStaffSelect(info) {
  hideAllScreens();
  state.staffList = Array.isArray(info.staff_list) ? info.staff_list : [];
  $('staff-select').hidden = false;
  $('staff-select-number').textContent = info.task_number
    ? `№ ${info.task_number}`
    : '';
  const store = info.store_name || info.store_code || '';
  $('staff-select-store').textContent = store;
  renderStaffOptions(state.staffList, null);
  $('staff-select-confirm').disabled = true;
}

function showStaffBlocked(data) {
  hideAllScreens();
  state.staffList = Array.isArray(data.staff_list) ? data.staff_list : [];
  $('staff-blocked').hidden = false;
  $('staff-blocked-text').textContent =
    data.error || 'Задание уже взято в работу другим сотрудником.';
}

async function fetchTask(staffId) {
  const query = staffId ? `?staff_id=${encodeURIComponent(staffId)}` : '';
  const response = await fetch(
    `/api/public/buffer-tasks/${encodeURIComponent(token)}${query}`,
    { cache: 'no-store' }
  );

  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    // ignore
  }

  if (response.ok) {
    if (data && data.requires_staff_selection) {
      showStaffSelect(data);
      return null;
    }
    return data;
  }

  if (
    response.status === 400 &&
    data &&
    data.code === 'INVALID_STAFF' &&
    staffId
  ) {
    clearSavedStaffId();
    state.staffId = null;
    return fetchTask(null);
  }

  if (
    response.status === 403 &&
    data &&
    (data.code === 'TASK_TAKEN' || data.code === 'NOT_ASSIGNED')
  ) {
    if (data.code === 'NOT_ASSIGNED') {
      showStaffSelect(data);
    } else {
      showStaffBlocked(data);
    }
    return null;
  }

  if (response.status === 404) {
    showState(
      'Задание не найдено',
      'Проверьте ссылку — возможно, она введена с ошибкой или задание удалено.'
    );
  } else if (response.status === 410) {
    showState(
      'Срок ссылки истёк',
      'Ссылка действует 72 часа. Запросите новое задание у сотрудника магазина.'
    );
  } else {
    hideAllScreens();
    showState(
      'Не удалось загрузить задание',
      (data && data.error) || `Ошибка ${response.status}`
    );
  }
  return null;
}

function makeStepper(target, onChange) {
  // Если факт ещё не вводили, стартовое значение — план.
  if (!Number.isInteger(target.actual_qty) || target.actual_qty < 0) {
    target.actual_qty = Number(target.planned_qty) || 0;
  }

  const wrap = createEl('div', 'stepper');

  const notify = () => {
    if (typeof onChange === 'function') onChange();
  };

  const minus = createEl('button', null, '−');
  minus.type = 'button';
  minus.setAttribute('aria-label', 'Уменьшить количество');

  const input = createEl('input');
  input.type = 'number';
  input.min = '0';
  input.step = '1';
  input.inputMode = 'numeric';
  input.value = String(target.actual_qty);
  input.setAttribute('aria-label', 'Факт в буфере, шт.');

  const plus = createEl('button', null, '+');
  plus.type = 'button';
  plus.setAttribute('aria-label', 'Увеличить количество');

  minus.addEventListener('click', () => {
    const next = Math.max(0, (Number(input.value) || 0) - 1);
    input.value = String(next);
    target.actual_qty = next;
    notify();
  });

  plus.addEventListener('click', () => {
    const next = (Number(input.value) || 0) + 1;
    input.value = String(next);
    target.actual_qty = next;
    notify();
  });

  input.addEventListener('input', () => {
    wrap.classList.remove('is-error');
    const value = Number(input.value);
    target.actual_qty = Number.isInteger(value) && value >= 0 ? value : null;
    notify();
  });

  input.addEventListener('blur', () => {
    if (target.actual_qty === null || !Number.isInteger(target.actual_qty)) {
      target.actual_qty = 0;
      notify();
    }
    input.value = String(target.actual_qty);
  });

  wrap.append(minus, input, plus);
  return { wrap, input };
}

function makeComment(target) {
  const area = createEl('textarea', 'item-comment');
  area.rows = 2;
  area.maxLength = 2000;
  area.placeholder = 'Комментарий склада (необязательно)';
  area.value = target.comment || '';
  area.addEventListener('input', () => {
    target.comment = area.value;
  });
  return area;
}

function syncOverState(container, actual, planned, area) {
  const over =
    Number.isInteger(actual) && Number(actual) > (Number(planned) || 0);
  if (container) container.classList.toggle('is-over', over);
  if (area) {
    area.classList.toggle('is-required', over);
    area.placeholder = over
      ? 'Комментарий обязателен: факт больше плана'
      : 'Комментарий склада (необязательно)';
  }
  return over;
}

function metaRow(label, value) {
  const row = createEl('div', 'meta-row');
  row.append(createEl('span', 'meta-label', label));
  row.append(createEl('span', 'meta-value', value));
  return row;
}

function itemSuppliers(item) {
  return Array.isArray(item.suppliers) ? item.suppliers : [];
}

function suppliersTotal(item) {
  return itemSuppliers(item).reduce(
    (sum, supplier) => sum + (Number(supplier.actual_qty) || 0),
    0
  );
}

// Одна строка «поставщик + поставка + факт» внутри карточки товара.
function renderSupplier(supplier, item, refreshTotal) {
  const block = createEl('div', 'supplier-row');

  const head = createEl('div', 'supplier-head');
  head.append(createEl('span', 'supplier-name', supplier.name));
  head.append(
    createEl('span', 'supplier-plan', `План: ${supplier.planned_qty} шт.`)
  );
  block.append(head);

  if (supplier.supply_numbers) {
    block.append(
      createEl('div', 'supplier-sub', `Поставка ${supplier.supply_numbers}`)
    );
  }

  if (state.readOnly) {
    block.append(
      metaRow(
        'Фактически перемещено',
        supplier.actual_qty === null || supplier.actual_qty === undefined
          ? '—'
          : `${supplier.actual_qty} шт.`
      )
    );
    if (supplier.verified_qty !== null && supplier.verified_qty !== undefined) {
      block.append(metaRow('Проверено ИИ', `${supplier.verified_qty} шт.`));
    }
    if (supplier.comment) {
      block.append(metaRow('Комментарий склада', supplier.comment));
    }
    return block;
  }

  const qtyRow = createEl('div', 'qty-row');
  qtyRow.append(createEl('span', 'qty-label', 'Факт, шт.'));
  const { wrap, input } = makeStepper(supplier, refreshTotal);
  const area = makeComment(supplier);
  input.addEventListener('input', () => {
    syncOverState(block, supplier.actual_qty, supplier.planned_qty, area);
  });
  syncOverState(block, supplier.actual_qty, supplier.planned_qty, area);
  qtyRow.append(wrap);
  block.append(qtyRow);
  block.append(area);

  return block;
}

function renderItem(item) {
  const card = createEl('article', 'item-card');
  if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
    card.classList.add('is-discrepancy');
  }

  // Наименование, SKU и штрихкод. Место хранения теперь в заголовке группы.
  const head = createEl('div', 'item-head');
  const left = document.createElement('div');
  left.append(createEl('div', 'item-name', item.name));
  const sub = [item.sku, item.barcode].filter(Boolean).join(' · ');
  if (sub) left.append(createEl('div', 'item-sub', sub));

  const plan = createEl('div', 'item-plan');
  plan.append(document.createTextNode('План'));
  plan.append(createEl('strong', null, String(item.planned_qty)));
  plan.append(document.createTextNode('шт.'));

  head.append(left, plan);
  card.append(head);

  const suppliers = itemSuppliers(item);
  const total = createEl('div', 'item-fact-total');

  const refreshTotal = () => {
    const sum = suppliersTotal(item);
    item.actual_qty = sum;
    total.textContent = `Итого факт: ${sum} шт.`;
  };

  if (suppliers.length) {
    const list = createEl('div', 'supplier-list');
    suppliers.forEach((supplier) =>
      list.append(renderSupplier(supplier, item, refreshTotal))
    );
    card.append(list);
    if (!state.readOnly) {
      refreshTotal();
      card.append(total);
    }
  } else if (state.readOnly) {
    card.append(
      metaRow(
        'Фактически перемещено',
        item.actual_qty === null ? '—' : `${item.actual_qty} шт.`
      )
    );
    if (item.verified_qty !== null && item.verified_qty !== undefined) {
      card.append(metaRow('Проверено ИИ', `${item.verified_qty} шт.`));
    }
    if (item.comment) {
      card.append(metaRow('Комментарий склада', item.comment));
    }
  } else {
    const qtyRow = createEl('div', 'qty-row');
    qtyRow.append(
      createEl('span', 'qty-label', 'Фактически перемещено в буфер, шт.')
    );
    const { wrap, input } = makeStepper(item, () => {
      total.textContent = `Итого факт: ${item.actual_qty} шт.`;
    });
    const area = makeComment(item);
    input.addEventListener('input', () => {
      syncOverState(card, item.actual_qty, item.planned_qty, area);
    });
    syncOverState(card, item.actual_qty, item.planned_qty, area);
    qtyRow.append(wrap);
    card.append(qtyRow);
    card.append(area);
    total.textContent = `Итого факт: ${item.actual_qty} шт.`;
    card.append(total);
  }

  if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
    card.append(
      createEl('span', 'badge-reason', item.discrepancy_label || 'Расхождение')
    );
  }
  if (item.ai_note) {
    card.append(createEl('div', 'ai-note', item.ai_note));
  }

  return card;
}

function renderAiSummary() {
  const box = $('ai-summary');
  const text = $('ai-summary-text');
  const note = $('ai-summary-note');

  box.classList.remove('is-empty', 'is-discrepancy');
  note.hidden = true;

  if (!state.readOnly) {
    box.hidden = true;
    return;
  }

  if (state.task.ai_summary) {
    text.textContent = state.task.ai_summary;
    if (state.task.has_discrepancies) box.classList.add('is-discrepancy');
  } else if (!state.task.audited) {
    text.textContent = 'ИИ-контролёр проверяет задание…';
    box.classList.add('is-empty');
    note.hidden = false;
    note.textContent =
      'Данные отправлены. Резюме появится после проверки — нажмите «Обновить».';
  } else {
    text.textContent = 'Резюме ИИ-контролёра не содержит текста.';
    box.classList.add('is-empty');
  }

  box.hidden = false;
}

function groupByLocation(items) {
  const groups = new Map();
  items.forEach((item) => {
    const key = `${item.location_code || ''}|${item.location || ''}`;
    if (!groups.has(key)) {
      groups.set(key, {
        code: item.location_code || '',
        name: item.location || '',
        items: [],
      });
    }
    groups.get(key).items.push(item);
  });
  return [...groups.values()];
}

function renderTask() {
  hideAllScreens();
  $('task-view').hidden = false;
  $('task-number').textContent = `№ ${state.task.number}`;
  const storeCode = state.task.store_code || state.task.store_name || '—';
  const storeAddress = state.task.store_address || '';
  $('task-store').textContent = storeAddress
    ? `${storeCode} · ${storeAddress}`
    : storeCode;
  $('task-expires').textContent = state.task.expires_at
    ? formatDate(state.task.expires_at)
    : '—';
  const assigned = $('task-assigned');
  if (assigned) {
    assigned.textContent = state.task.assigned_staff_name || '—';
  }

  renderAiSummary();

  const container = $('items');
  container.replaceChildren();
  groupByLocation(state.items).forEach((group) => {
    const section = createEl('section', 'location-group');

    const head = createEl('header', 'location-head');
    const title = createEl('div', 'location-title');
    title.append(createEl('span', 'location-code', group.code || 'Место'));
    if (group.name) {
      title.append(createEl('span', 'location-name', group.name));
    }
    head.append(title);

    const total = group.items.reduce(
      (sum, item) => sum + (Number(item.planned_qty) || 0),
      0
    );
    head.append(createEl('span', 'location-total', `${total} шт.`));
    section.append(head);

    const list = createEl('div', 'buffer-items');
    group.items.forEach((item) => list.append(renderItem(item)));
    section.append(list);

    container.append(section);
  });

  if (state.readOnly) {
    $('buffer-hint').hidden = true;
    $('submit-bar').hidden = true;
    $('read-only-note').hidden = false;
  } else {
    $('submit-bar').hidden = false;
  }
}

function openConfirm() {
  if (!state.items.length) {
    showError('В задании нет позиций');
    return;
  }

  const invalid = state.items.some((item) => {
    const suppliers = itemSuppliers(item);
    if (suppliers.length) {
      return suppliers.some(
        (supplier) =>
          supplier.actual_qty === null ||
          !Number.isInteger(supplier.actual_qty)
      );
    }
    return item.actual_qty === null || !Number.isInteger(item.actual_qty);
  });
  if (invalid) {
    showError('Заполните фактическое количество по каждому поставщику');
    return;
  }

  const overWithoutComment = state.items.some((item) => {
    const suppliers = itemSuppliers(item);
    if (suppliers.length) {
      return suppliers.some(
        (supplier) =>
          Number.isInteger(supplier.actual_qty) &&
          Number(supplier.actual_qty) > Number(supplier.planned_qty || 0) &&
          !String(supplier.comment || '').trim()
      );
    }
    return (
      Number.isInteger(item.actual_qty) &&
      Number(item.actual_qty) > Number(item.planned_qty || 0) &&
      !String(item.comment || '').trim()
    );
  });
  if (overWithoutComment) {
    showError(
      'Факт превышает план — заполните комментарий склада по этим позициям'
    );
    return;
  }

  const list = $('confirm-list');
  list.replaceChildren();

  const addRow = (name, location, planned, actual) => {
    const row = createEl('div', 'confirm-row');
    const info = createEl('div', 'confirm-info');
    info.append(createEl('span', 'confirm-name', name));
    info.append(createEl('span', 'confirm-location', location));
    row.append(info);

    const value = createEl('span', 'confirm-qty');
    if (Number(actual) !== Number(planned)) {
      value.className = 'confirm-qty diff';
      value.textContent = `${planned} → ${actual} шт.`;
    } else {
      value.textContent = `${actual} шт.`;
    }
    row.append(value);
    list.append(row);
  };

  state.items.forEach((item) => {
    const place = [item.location_code, item.location]
      .filter(Boolean)
      .join(' · ');
    const suppliers = itemSuppliers(item);
    if (suppliers.length) {
      suppliers.forEach((supplier) => {
        addRow(
          `${item.name} — ${supplier.name}`,
          place,
          supplier.planned_qty,
          supplier.actual_qty
        );
      });
    } else {
      addRow(item.name, place, item.planned_qty, item.actual_qty);
    }
  });

  $('confirm-modal').hidden = false;
}

function closeConfirm() {
  $('confirm-modal').hidden = true;
}

async function reloadTask() {
  const fresh = await fetchTask(state.staffId);
  if (!fresh) return null;
  state.task = fresh.task;
  state.items = fresh.items;
  state.readOnly = Boolean(fresh.task.read_only);
  renderTask();
  return fresh;
}

let pollTimer = null;

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// ИИ-агент отвечает асинхронно: после отправки данных опрашиваем статус,
// чтобы резюме появилось без ручного обновления страницы.
function startPolling() {
  stopPolling();
  let attempts = 0;
  pollTimer = setInterval(async () => {
    attempts += 1;
    const fresh = await fetchTask(state.staffId);
    if (fresh) {
      state.task = fresh.task;
      state.items = fresh.items;
      state.readOnly = Boolean(fresh.task.read_only);
      renderTask();
      if (fresh.task.audited || attempts >= 16) stopPolling();
    } else if (attempts >= 16) {
      stopPolling();
    }
  }, 2500);
}

async function submit() {
  const button = $('confirm-submit');
  button.disabled = true;
  setLoading(true);

  try {
    const response = await fetch(
      `/api/public/buffer-tasks/${encodeURIComponent(token)}/submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staff_id: state.staffId,
          items: state.items.map((item) => {
            const suppliers = itemSuppliers(item);
            return {
              item_id: item.item_id,
              actual_qty: suppliers.length
                ? suppliersTotal(item)
                : item.actual_qty,
              comment: item.comment || '',
              suppliers: suppliers.map((supplier) => ({
                supplier_item_id: supplier.supplier_item_id,
                actual_qty: supplier.actual_qty,
                comment: supplier.comment || '',
              })),
            };
          }),
        }),
      }
    );

    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      // ignore
    }

    if (!response.ok) {
      if (response.status === 403) {
        closeConfirm();
        showStaffBlocked(
          data || { error: 'Задание уже взято в работу другим сотрудником.' }
        );
        return;
      }
      if (response.status === 409) {
        closeConfirm();
        showState('Задание уже обработано', 'Данные по этой ссылке уже внесены.');
        return;
      }
      if (response.status === 410) {
        closeConfirm();
        showState('Срок ссылки истёк', 'Запросите новое задание у сотрудника магазина.');
        return;
      }
      throw new Error((data && data.error) || `Ошибка ${response.status}`);
    }

    closeConfirm();
    setLoading(false);
    state.readOnly = true;
    $('submit').disabled = true;
    showToast('Данные отправлены на проверку');
    await reloadTask();
    startPolling();
  } catch (error) {
    showError(error.message || 'Не удалось отправить данные');
  } finally {
    button.disabled = false;
    setLoading(false);
  }
}

async function init() {
  if (!token) {
    showState('Некорректная ссылка', 'В ссылке нет токена задания.');
    return;
  }

  $('submit').addEventListener('click', openConfirm);
  $('confirm-cancel').addEventListener('click', closeConfirm);
  $('confirm-close').addEventListener('click', closeConfirm);
  $('confirm-submit').addEventListener('click', submit);
  const refreshBtn = $('refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', reloadTask);
  }
  $('staff-select-confirm').addEventListener('click', confirmStaffSelection);
  $('staff-blocked-change').addEventListener('click', () => {
    showStaffSelect({ staff_list: state.staffList });
  });
  $('confirm-modal').addEventListener('click', (event) => {
    if (event.target === $('confirm-modal')) closeConfirm();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('confirm-modal').hidden) closeConfirm();
  });

  setLoading(true);
  const data = await fetchTask(state.staffId);
  setLoading(false);

  if (!data) return;

  state.task = data.task;
  state.items = data.items;
  state.readOnly = Boolean(data.task.read_only);

  renderTask();
}

async function confirmStaffSelection() {
  const checked = document.querySelector(
    'input[name="staff-option"]:checked'
  );
  if (!checked) {
    showError('Выберите сотрудника из списка');
    return;
  }
  const id = Number(checked.value);
  if (!Number.isInteger(id) || id <= 0) return;
  state.staffId = id;
  saveStaffId(id);
  await reloadTask();
}

init();
