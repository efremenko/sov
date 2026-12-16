const $ = (id) => document.getElementById(id);

const token = (() => {
  const parts = window.location.pathname.split('/').filter(Boolean);
  return parts.length ? decodeURIComponent(parts[parts.length - 1]) : '';
})();

const state = {
  task: null,
  items: [],
  readOnly: false,
};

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
}

function setLoading(isLoading) {
  document.body.classList.toggle('is-loading', Boolean(isLoading));
}

function hideAllScreens() {
  $('state-message').hidden = true;
  $('task-view').hidden = true;
}

async function fetchTask() {
  const response = await fetch(
    `/api/public/buffer-tasks/${encodeURIComponent(token)}`,
    { cache: 'no-store' }
  );

  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    // ignore
  }

  if (response.ok) {
    return data;
  }

  if (response.status === 403) {
    showState(
      'Задание недоступно',
      (data && data.error) || 'Нет доступа к заданию.'
    );
  } else if (response.status === 404) {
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

function itemSuppliers(item) {
  return Array.isArray(item.suppliers) ? item.suppliers : [];
}

// Факт в буфер возврата (Б-02): новый формат, с откатом на старый actual_qty.
function lineBufferQty(line) {
  if (line.fact_buffer_qty !== null && line.fact_buffer_qty !== undefined) {
    return Number(line.fact_buffer_qty) || 0;
  }
  if (line.actual_qty !== null && line.actual_qty !== undefined) {
    return Number(line.actual_qty) || 0;
  }
  return 0;
}

// Факт в зону уценки (У-01).
function lineMarkdownQty(line) {
  if (line.fact_markdown_qty !== null && line.fact_markdown_qty !== undefined) {
    return Number(line.fact_markdown_qty) || 0;
  }
  return 0;
}

function lineReason(line) {
  return line.markdown_reason || '';
}

function initEditableLine(line) {
  if (
    line.fact_buffer_qty === null ||
    line.fact_buffer_qty === undefined ||
    !Number.isInteger(Number(line.fact_buffer_qty)) ||
    Number(line.fact_buffer_qty) < 0
  ) {
    line.fact_buffer_qty = Number(line.planned_qty) || 0;
  } else {
    line.fact_buffer_qty = Number(line.fact_buffer_qty);
  }
  const markdown = Number(line.fact_markdown_qty);
  line.fact_markdown_qty =
    Number.isInteger(markdown) && markdown >= 0 ? markdown : 0;
  if (typeof line.markdown_reason !== 'string') line.markdown_reason = '';
  if (typeof line.comment !== 'string') line.comment = '';
}

// Одна позиция считается подтверждённой, когда факты заполнены, уценка
// обоснована, а превышение плана прокомментировано.
function lineError(line, label) {
  const buffer = Number(line.fact_buffer_qty);
  const markdown = Number(line.fact_markdown_qty);
  if (!Number.isInteger(buffer) || buffer < 0) {
    return `Заполните факт Б-02: ${label}`;
  }
  if (!Number.isInteger(markdown) || markdown < 0) {
    return `Заполните факт У-01: ${label}`;
  }
  if (
    buffer + markdown > Number(line.planned_qty || 0) &&
    !String(line.comment || '').trim()
  ) {
    return `Факт больше плана — заполните комментарий склада: ${label}`;
  }
  if (markdown > 0 && !String(line.markdown_reason || '').trim()) {
    return `Укажите причину уценки: ${label}`;
  }
  return null;
}

function itemError(item) {
  const suppliers = itemSuppliers(item);
  if (suppliers.length) {
    for (const supplier of suppliers) {
      const error = lineError(supplier, `${item.name} — ${supplier.name}`);
      if (error) return error;
    }
    return null;
  }
  return lineError(item, item.name);
}

// Факты позиции: сумма по строкам поставщиков либо одна строка целиком.
function itemFacts(item) {
  const suppliers = itemSuppliers(item);
  const lines = suppliers.length ? suppliers : [item];
  let buffer = 0;
  let markdown = 0;
  lines.forEach((line) => {
    buffer += Number(line.fact_buffer_qty) || 0;
    markdown += Number(line.fact_markdown_qty) || 0;
  });
  return { buffer, markdown };
}

// Шаг количества (Б-02 или У-01). Поле линии обновляется сразу при вводе.
function makeStepper(target, field, onChange, ariaLabel) {
  if (
    target[field] === null ||
    target[field] === undefined ||
    !Number.isInteger(Number(target[field])) ||
    Number(target[field]) < 0
  ) {
    target[field] = 0;
  } else {
    target[field] = Number(target[field]);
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
  input.value = String(target[field]);
  input.setAttribute('aria-label', ariaLabel || 'Количество, шт.');

  const plus = createEl('button', null, '+');
  plus.type = 'button';
  plus.setAttribute('aria-label', 'Увеличить количество');

  minus.addEventListener('click', () => {
    const next = Math.max(0, (Number(input.value) || 0) - 1);
    input.value = String(next);
    target[field] = next;
    notify();
  });

  plus.addEventListener('click', () => {
    const next = (Number(input.value) || 0) + 1;
    input.value = String(next);
    target[field] = next;
    notify();
  });

  input.addEventListener('input', () => {
    wrap.classList.remove('is-error');
    const value = Number(input.value);
    target[field] = Number.isInteger(value) && value >= 0 ? value : null;
    notify();
  });

  input.addEventListener('blur', () => {
    if (target[field] === null || !Number.isInteger(target[field])) {
      target[field] = 0;
      notify();
    }
    input.value = String(target[field]);
  });

  wrap.append(minus, input, plus);
  return { wrap, input };
}

function makeTextarea(target, field, placeholder, className) {
  const area = createEl('textarea', className || 'item-comment');
  area.rows = 2;
  area.maxLength = 2000;
  area.placeholder = placeholder;
  area.value = target[field] || '';
  area.addEventListener('input', () => {
    target[field] = area.value;
  });
  return area;
}

function syncOverState(container, buffer, markdown, planned, area) {
  const over =
    (Number(buffer) || 0) + (Number(markdown) || 0) > (Number(planned) || 0);
  if (container) container.classList.toggle('is-over', over);
  if (area) {
    area.classList.toggle('is-required', over);
    area.placeholder = over
      ? 'Комментарий склада (обязательно: факт больше плана)'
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

function makePhotoButton() {
  const button = createEl('button', 'btn-photo', 'Загрузить фото');
  button.type = 'button';
  button.disabled = true;
  button.title = 'Функция в разработке';
  button.setAttribute('aria-disabled', 'true');
  return button;
}

// Одна строка «поставщик + поставка + факты» внутри карточки товара.
function renderSupplier(supplier, item, onChange) {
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
      metaRow('Факт в буфер (Б-02)', `${lineBufferQty(supplier)} шт.`),
      metaRow('Факт в уценку (У-01)', `${lineMarkdownQty(supplier)} шт.`)
    );
    if (lineReason(supplier)) {
      block.append(metaRow('Причина уценки', lineReason(supplier)));
    }
    if (supplier.comment) {
      block.append(metaRow('Комментарий склада', supplier.comment));
    }
    return block;
  }

  initEditableLine(supplier);

  const bufferRow = createEl('div', 'qty-row');
  bufferRow.append(createEl('span', 'qty-label', 'Факт в буфер (Б-02), шт.'));
  const buffer = makeStepper(
    supplier,
    'fact_buffer_qty',
    onChange,
    'Факт в буфер возврата, шт.'
  );
  bufferRow.append(buffer.wrap);
  block.append(bufferRow);

  const markdownRow = createEl('div', 'qty-row');
  markdownRow.append(createEl('span', 'qty-label', 'Факт в уценку (У-01), шт.'));
  const markdown = makeStepper(
    supplier,
    'fact_markdown_qty',
    onChange,
    'Факт в зону уценки, шт.'
  );
  markdownRow.append(markdown.wrap);
  block.append(markdownRow);

  const reason = makeTextarea(
    supplier,
    'markdown_reason',
    'Причина отправки в уценку (обязательно при У-01)'
  );
  block.append(reason);

  const comment = makeTextarea(
    supplier,
    'comment',
    'Комментарий склада (необязательно)'
  );
  block.append(comment);

  const sync = () => {
    syncOverState(block, supplier.fact_buffer_qty, supplier.fact_markdown_qty, supplier.planned_qty, comment);
    const reasonNeeded = (Number(supplier.fact_markdown_qty) || 0) > 0;
    reason.classList.toggle('is-required', reasonNeeded);
  };
  buffer.input.addEventListener('input', sync);
  markdown.input.addEventListener('input', sync);
  sync();

  block.append(makePhotoButton());
  return block;
}

function renderItem(item) {
  initEditableLine(item);
  const card = createEl('article', 'item-card');
  if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
    card.classList.add('is-discrepancy');
  }
  if (item.confirmed) card.classList.add('is-confirmed');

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
    const facts = itemFacts(item);
    total.textContent =
      `Итого: Б-02 ${facts.buffer} шт. · У-01 ${facts.markdown} шт.`;
  };

  if (state.readOnly) {
    if (suppliers.length) {
      const list = createEl('div', 'supplier-list');
      suppliers.forEach((supplier) => list.append(renderSupplier(supplier, item)));
      card.append(list);
    } else {
      card.append(
        metaRow('Факт в буфер (Б-02)', `${lineBufferQty(item)} шт.`),
        metaRow('Факт в уценку (У-01)', `${lineMarkdownQty(item)} шт.`)
      );
      if (lineReason(item)) card.append(metaRow('Причина уценки', lineReason(item)));
      if (item.comment) card.append(metaRow('Комментарий склада', item.comment));
    }
  } else if (item.confirmed) {
    // Позиция подтверждена: показываем факты, разблокировать можно кнопкой.
    const summary = createEl('div', 'item-summary');
    suppliers.length
      ? suppliers.forEach((supplier) => {
          const facts = itemFacts({ suppliers: [supplier], name: item.name });
          summary.append(
            metaRow(supplier.name, `Б-02 ${facts.buffer} шт. · У-01 ${facts.markdown} шт.`)
          );
        })
      : summary.append(
          metaRow(
            'Факт',
            `Б-02 ${itemFacts(item).buffer} шт. · У-01 ${itemFacts(item).markdown} шт.`
          )
        );
    card.append(summary);
    if (item.markdown_reason) {
      card.append(metaRow('Причина уценки', item.markdown_reason));
    }
    card.append(createEl('span', 'confirm-badge', 'Позиция подтверждена'));
  } else {
    if (suppliers.length) {
      const list = createEl('div', 'supplier-list');
      suppliers.forEach((supplier) =>
        list.append(renderSupplier(supplier, item, refreshTotal))
      );
      card.append(list);
      refreshTotal();
    } else {
      const bufferRow = createEl('div', 'qty-row');
      bufferRow.append(createEl('span', 'qty-label', 'Факт в буфер (Б-02), шт.'));
      const buffer = makeStepper(
        item,
        'fact_buffer_qty',
        refreshTotal,
        'Факт в буфер возврата, шт.'
      );
      bufferRow.append(buffer.wrap);

      const markdownRow = createEl('div', 'qty-row');
      markdownRow.append(createEl('span', 'qty-label', 'Факт в уценку (У-01), шт.'));
      const markdown = makeStepper(
        item,
        'fact_markdown_qty',
        refreshTotal,
        'Факт в зону уценки, шт.'
      );
      markdownRow.append(markdown.wrap);

      const reason = makeTextarea(
        item,
        'markdown_reason',
        'Причина отправки в уценку (обязательно при У-01)'
      );
      const comment = makeTextarea(
        item,
        'comment',
        'Комментарий склада (необязательно)'
      );
      const sync = () => {
        syncOverState(card, item.fact_buffer_qty, item.fact_markdown_qty, item.planned_qty, comment);
        reason.classList.toggle(
          'is-required',
          (Number(item.fact_markdown_qty) || 0) > 0
        );
      };
      buffer.input.addEventListener('input', sync);
      markdown.input.addEventListener('input', sync);
      sync();

      card.append(bufferRow, markdownRow, reason, comment, makePhotoButton());
      refreshTotal();
    }
  }

  if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
    card.append(
      createEl('span', 'badge-reason', item.discrepancy_label || 'Расхождение')
    );
  }
  if (item.ai_note) {
    card.append(createEl('div', 'ai-note', item.ai_note));
  }

  if (!state.readOnly) {
    const actions = createEl('div', 'item-actions');
    if (item.confirmed) {
      const edit = createEl('button', 'btn btn-small', 'Изменить');
      edit.type = 'button';
      edit.addEventListener('click', () => {
        item.confirmed = false;
        renderTask();
      });
      actions.append(edit);
    } else {
      const confirm = createEl('button', 'btn btn-small', 'Подтвердить позицию');
      confirm.type = 'button';
      confirm.addEventListener('click', () => {
        const error = itemError(item);
        if (error) {
          showError(error);
          return;
        }
        item.confirmed = true;
        renderTask();
      });
      actions.append(confirm, makePhotoButton());
    }
    card.append(actions);
  }

  if (!state.readOnly && suppliers.length) {
    card.append(total);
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

function updateSubmitBar() {
  if (state.readOnly) return;
  const total = state.items.length;
  const confirmed = state.items.filter((item) => item.confirmed).length;
  const submit = $('submit');
  submit.disabled = confirmed < total || total === 0;
  const hint = $('submit-hint');
  if (hint) {
    hint.textContent =
      confirmed < total
        ? `Подтвердите позиции: ${confirmed} из ${total}`
        : 'Все позиции подтверждены — можно подтвердить результаты.';
  }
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
    $('read-only-note').hidden = true;
    updateSubmitBar();
  }
}

function openConfirm() {
  if (!state.items.length) {
    showError('В задании нет позиций');
    return;
  }

  for (const item of state.items) {
    const error = itemError(item);
    if (error) {
      showError(error);
      return;
    }
  }

  const list = $('confirm-list');
  list.replaceChildren();

  const addRow = (name, location, buffer, markdown) => {
    const row = createEl('div', 'confirm-row');
    const info = createEl('div', 'confirm-info');
    info.append(createEl('span', 'confirm-name', name));
    info.append(createEl('span', 'confirm-location', location));
    row.append(info);

    const value = createEl('span', 'confirm-qty');
    if (Number(markdown) > 0) {
      value.classList.add('diff');
    }
    value.textContent =
      `Б-02 ${buffer} шт.` + (Number(markdown) > 0 ? ` · У-01 ${markdown} шт.` : '');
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
          Number(supplier.fact_buffer_qty) || 0,
          Number(supplier.fact_markdown_qty) || 0
        );
      });
    } else {
      addRow(
        item.name,
        place,
        Number(item.fact_buffer_qty) || 0,
        Number(item.fact_markdown_qty) || 0
      );
    }
  });

  const comment = $('confirm-comment');
  if (comment) comment.value = '';

  $('confirm-modal').hidden = false;
}

function closeConfirm() {
  $('confirm-modal').hidden = true;
}

async function reloadTask() {
  const fresh = await fetchTask();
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
    const fresh = await fetchTask();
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

  const commentField = $('confirm-comment');
  const resultComment = commentField ? commentField.value.trim() : '';

  try {
    const response = await fetch(
      `/api/public/buffer-tasks/${encodeURIComponent(token)}/submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comment: resultComment,
          items: state.items.map((item) => {
            const suppliers = itemSuppliers(item);
            return {
              item_id: item.item_id,
              fact_buffer_qty: suppliers.length
                ? itemFacts(item).buffer
                : Number(item.fact_buffer_qty) || 0,
              fact_markdown_qty: suppliers.length
                ? itemFacts(item).markdown
                : Number(item.fact_markdown_qty) || 0,
              markdown_reason: item.markdown_reason || '',
              comment: item.comment || '',
              suppliers: suppliers.map((supplier) => ({
                supplier_item_id: supplier.supplier_item_id,
                fact_buffer_qty: Number(supplier.fact_buffer_qty) || 0,
                fact_markdown_qty: Number(supplier.fact_markdown_qty) || 0,
                markdown_reason: supplier.markdown_reason || '',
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
        showState(
          'Задание недоступно',
          (data && data.error) || 'Нет доступа к заданию.'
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
    showToast('Результаты подтверждены');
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
  $('confirm-modal').addEventListener('click', (event) => {
    if (event.target === $('confirm-modal')) closeConfirm();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('confirm-modal').hidden) closeConfirm();
  });

  setLoading(true);
  const data = await fetchTask();
  setLoading(false);

  if (!data) return;

  state.task = data.task;
  state.items = data.items;
  state.readOnly = Boolean(data.task.read_only);

  renderTask();
}

init();
