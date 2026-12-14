// Карточка задания на перемещение в буферную зону (личный кабинет магазина).
// Сделана по образцу карточки заявки на возврат: тот же drawer, те же стили.
(function () {
  const MOVEMENT_STATUS_LABELS = {
    pending: 'Ожидает подсчёта',
    completed: 'Завершено',
    expired: 'Срок ссылки истёк',
  };

  const DISCREPANCY_LABELS = {
    none: 'Расхождений нет',
    shortage: 'Недостача',
    damaged_packaging: 'Повреждена упаковка',
    defect: 'Брак',
    typo_suspected: 'Похоже на опечатку',
    other: 'Другое',
  };

  const numberFormat = new Intl.NumberFormat('ru-RU');
  const dateFormat = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const state = {
    activeId: null,
    highlightBatchId: null,
    movement: null,
    items: [],
    editMode: false,
  };

  const q = (id) => document.getElementById(id);

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatNumber(value) {
    return numberFormat.format(Number(value) || 0);
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
  }

  function statusLabel(status) {
    return MOVEMENT_STATUS_LABELS[status] || status;
  }

  function discrepancyLabel(code) {
    return DISCREPANCY_LABELS[code] || DISCREPANCY_LABELS.other;
  }

  // Магазин в формате дашборда: «ST-033 · Новосибирск, ул. Советская, д. 65».
  function storeLabel(movement) {
    const code = movement.store_code || movement.store_name;
    const address = movement.store_address || '';
    if (!code) return '—';
    return address ? `${code} · ${address}` : code;
  }

  function notifyError(message) {
    if (typeof window.showError === 'function') {
      window.showError(message);
    }
  }

  function notifyToast(message) {
    if (typeof window.showToast === 'function') {
      window.showToast(message);
    }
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

  function renderMeta(movement) {
    q('movement-drawer-number').textContent = movement.number;
    q('movement-drawer-created').textContent =
      `создано ${formatDate(movement.created_at)}`;

    const status = q('movement-drawer-status');
    status.hidden = false;
    status.textContent = statusLabel(movement.status);
    status.className = `request-status movement-status status-${movement.status}`;

    q('movement-detail-store').textContent = storeLabel(movement);
    q('movement-detail-author').textContent =
      movement.staff_name || movement.employee_name || '—';
    q('movement-detail-state').textContent = statusLabel(movement.status);
    q('movement-detail-expires').textContent = movement.expires_at
      ? formatDate(movement.expires_at)
      : 'Без срока';
    q('movement-detail-completed').textContent = movement.completed_at
      ? formatDate(movement.completed_at)
      : '—';
  }

  function itemSuppliers(item) {
    return Array.isArray(item.suppliers) ? item.suppliers : [];
  }

  function supplierActualQty(item) {
    const suppliers = itemSuppliers(item);
    if (!suppliers.length) return Number(item.actual_qty) || 0;
    return suppliers.reduce(
      (sum, supplier) => sum + (Number(supplier.actual_qty) || 0),
      0
    );
  }

  function actualLabel(item) {
    if (state.editMode) {
      return `Факт: ${formatNumber(supplierActualQty(item))} шт.`;
    }
    if (item.actual_qty === null || item.actual_qty === undefined) return '';
    return `Факт: ${formatNumber(item.actual_qty)} шт.`;
  }

  // Позиции задания группируются по месту хранения, как и на публичной
  // странице: сначала «где искать», внутри — товары и поставщики.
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

  function groupTitle(group) {
    if (group.code && group.name) return `${group.code} · ${group.name}`;
    return group.code || group.name || 'Место не указано';
  }

  function makeSupplierComment(supplier) {
    const area = document.createElement('textarea');
    area.rows = 2;
    area.maxLength = 2000;
    area.className = 'movement-comment-input';
    area.placeholder = 'Комментарий склада';
    area.value = supplier.comment || '';
    area.addEventListener('input', () => {
      supplier.comment = area.value;
    });
    return area;
  }

  function makeSupplierActual(supplier, item, totalNode) {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = '1';
    input.className = 'movement-actual-input';
    input.value = String(supplier.actual_qty);
    input.setAttribute(
      'aria-label',
      `Фактически перемещено: ${supplier.name}, ${item.name}`
    );
    input.addEventListener('input', () => {
      const value = Number(input.value);
      supplier.actual_qty =
        Number.isInteger(value) && value >= 0 ? value : null;
      item.actual_qty = supplierActualQty(item);
      totalNode.textContent = actualLabel(item);
    });
    return input;
  }

  function renderSupplierRows(item, editable, tbody, totalNode) {
    const suppliers = itemSuppliers(item);

    // Задания, созданные до появления разбивки: поставщик не детализирован,
    // поэтому факт вводится по строке целиком.
    if (!suppliers.length) {
      const row = document.createElement('tr');
      row.append(
        createEl('td', 'movement-supplier-name', 'Поставщик не указан'),
        detailCell('—'),
        detailCell(formatNumber(item.planned_qty), 'num')
      );

      if (editable) {
        if (item.actual_qty === null || item.actual_qty === undefined) {
          item.actual_qty = Number(item.planned_qty) || 0;
        }
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.step = '1';
        input.className = 'movement-actual-input';
        input.value = String(item.actual_qty);
        input.setAttribute('aria-label', `Фактически перемещено: ${item.name}`);
        input.addEventListener('input', () => {
          const value = Number(input.value);
          item.actual_qty =
            Number.isInteger(value) && value >= 0 ? value : null;
          totalNode.textContent = actualLabel(item);
        });
        row.append(detailCell(input, 'num'));

        const area = document.createElement('textarea');
        area.rows = 2;
        area.maxLength = 2000;
        area.className = 'movement-comment-input';
        area.placeholder = 'Комментарий склада';
        area.value = item.comment || '';
        area.addEventListener('input', () => {
          item.comment = area.value;
        });
        row.append(detailCell(area));
      } else {
        row.append(
          detailCell(
            item.actual_qty === null ? '—' : formatNumber(item.actual_qty),
            'num'
          ),
          detailCell(item.comment || '—')
        );
      }

      tbody.append(row);
      return;
    }

    suppliers.forEach((supplier) => {
      if (
        editable &&
        (supplier.actual_qty === null || supplier.actual_qty === undefined)
      ) {
        supplier.actual_qty = Number(supplier.planned_qty) || 0;
        item.actual_qty = supplierActualQty(item);
      }

      const row = document.createElement('tr');
      row.dataset.supplierItemId = String(supplier.supplier_item_id);

      const nameCell = document.createElement('td');
      nameCell.append(
        createEl('span', 'movement-supplier-name', supplier.name)
      );
      row.append(nameCell);
      row.append(detailCell(supplier.supply_numbers || '—'));
      row.append(detailCell(formatNumber(supplier.planned_qty), 'num'));

      if (editable) {
        row.append(
          detailCell(makeSupplierActual(supplier, item, totalNode), 'num')
        );
        row.append(detailCell(makeSupplierComment(supplier)));
      } else {
        row.append(
          detailCell(
            supplier.actual_qty === null
              ? '—'
              : formatNumber(supplier.actual_qty),
            'num'
          ),
          detailCell(supplier.comment || '—')
        );
      }

      tbody.append(row);
    });
  }

  function renderMovementItem(item, editable) {
    const card = createEl('article', 'movement-item');
    card.dataset.itemId = String(item.item_id);
    if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
      card.classList.add('is-discrepancy');
    }
    if (String(item.batch_id) === String(state.highlightBatchId)) {
      card.classList.add('is-highlighted');
    }

    if (editable) {
      itemSuppliers(item).forEach((supplier) => {
        if (
          supplier.actual_qty === null ||
          supplier.actual_qty === undefined
        ) {
          supplier.actual_qty = Number(supplier.planned_qty) || 0;
        }
      });
      item.actual_qty = supplierActualQty(item);
    }

    const head = createEl('header', 'movement-item-head');
    const title = document.createElement('div');
    title.append(createEl('span', 'cell-title', item.name));
    if (item.sku) {
      title.append(createEl('span', 'cell-sub', item.sku));
    }
    if (item.barcode) {
      title.append(createEl('span', 'cell-sub', `Штрихкод: ${item.barcode}`));
    }
    if (item.ai_note) {
      title.append(createEl('span', 'cell-sub', item.ai_note));
    } else if (
      item.discrepancy_reason &&
      item.discrepancy_reason !== 'none'
    ) {
      title.append(
        createEl('span', 'cell-sub', discrepancyLabel(item.discrepancy_reason))
      );
    }

    const totals = createEl('div', 'movement-item-totals');
    totals.append(
      createEl(
        'span',
        'movement-item-plan',
        `План: ${formatNumber(item.planned_qty)} шт.`
      )
    );
    const factTotal = createEl('span', 'movement-item-fact', actualLabel(item));
    totals.append(factTotal);

    head.append(title, totals);
    card.append(head);

    const table = createEl('table', 'movement-suppliers');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Поставщик', 'Поставка', 'План, шт.', 'Факт, шт.', 'Комментарий склада'].forEach(
      (label, index) => {
        const th = document.createElement('th');
        th.textContent = label;
        if (index === 2 || index === 3) th.className = 'num';
        headRow.append(th);
      }
    );
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement('tbody');
    renderSupplierRows(item, editable, tbody, factTotal);
    table.append(tbody);
    card.append(table);

    return card;
  }

  function renderItems() {
    const body = q('movement-detail-body');
    body.replaceChildren();

    if (!state.items.length) {
      body.append(createEl('p', 'empty', 'В задании нет позиций'));
      return;
    }

    const editable = Boolean(
      state.editMode && state.movement && state.movement.status === 'pending'
    );

    groupByLocation(state.items).forEach((group) => {
      const section = createEl('section', 'movement-group');
      const head = createEl('header', 'movement-group-head');
      head.append(createEl('span', 'movement-group-title', groupTitle(group)));
      section.append(head);

      group.items.forEach((item) => {
        section.append(renderMovementItem(item, editable));
      });

      body.append(section);
    });
  }

  function renderAi(movement) {
    const text = q('movement-ai-text');
    const itemsBox = q('movement-ai-items');
    const box = q('movement-ai');
    itemsBox.replaceChildren();
    box.classList.remove('is-discrepancy', 'is-empty');

    if (movement.ai_summary) {
      text.textContent = movement.ai_summary;
      if (movement.has_discrepancies) box.classList.add('is-discrepancy');
    } else if (movement.status === 'pending') {
      text.textContent =
        'Проверка ИИ-агентом выполнится после завершения подсчёта.';
      box.classList.add('is-empty');
    } else if (!movement.audited) {
      text.textContent =
        'Проверка ИИ-агентом ещё не выполнялась. Комментарии склада сохранены ' +
        'и будут проанализированы после отправки на проверку.';
      box.classList.add('is-empty');
    } else {
      text.textContent = 'Резюме ИИ-контролёра не содержит текста.';
      box.classList.add('is-empty');
    }

    const notes = state.items.filter(
      (item) => item.ai_note || (item.discrepancy_reason &&
        item.discrepancy_reason !== 'none')
    );
    if (movement.ai_summary && notes.length) {
      notes.forEach((item) => {
        const row = createEl('div', 'movement-ai-item');
        row.append(createEl('span', 'movement-ai-sku', item.sku || '—'));
        const reason = item.discrepancy_reason &&
          item.discrepancy_reason !== 'none'
          ? discrepancyLabel(item.discrepancy_reason)
          : 'По плану';
        row.append(createEl('span', 'movement-ai-reason', reason));
        if (item.ai_note) {
          row.append(createEl('span', 'movement-ai-note', item.ai_note));
        }
        itemsBox.append(row);
      });
    }
  }

  function renderActions(movement) {
    const copy = q('movement-copy');
    const recheck = q('movement-recheck');
    const complete = q('movement-complete');
    const startEdit = q('movement-start-edit');
    const cancelEdit = q('movement-cancel-edit');
    const pdf = q('movement-pdf');
    const print = q('movement-print');
    const email = q('movement-email');

    const pending = movement.status === 'pending';

    copy.hidden = !(pending && movement.link_url);
    recheck.hidden = !(movement.status === 'completed' && !movement.audited);

    // Карточка по умолчанию только для чтения: поля фактического количества
    // и комментария включаются кнопкой «Внести результаты».
    startEdit.hidden = !(pending && !state.editMode);
    cancelEdit.hidden = !(pending && state.editMode);
    complete.hidden = !(pending && state.editMode);
    complete.disabled = false;

    pdf.href = `/api/cabinet/movements/${movement.id}/pdf?refresh=1`;
    print.href =
      `/api/cabinet/movements/${movement.id}.pdf?refresh=1&disposition=inline`;
    email.disabled = false;
  }

  function render(data) {
    state.movement = data.movement;
    state.items = data.items || [];

    renderMeta(data.movement);
    renderItems();
    renderAi(data.movement);
    renderActions(data.movement);
  }

  async function load(id) {
    const response = await fetch(
      `/api/cabinet/movements/${encodeURIComponent(id)}`,
      { cache: 'no-store' }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(
        data && data.error ? data.error : `Ошибка запроса: ${response.status}`
      );
    }
    render(data);
    return data;
  }

  function open(id, highlightBatchId) {
    state.activeId = id;
    state.highlightBatchId = highlightBatchId || null;
    state.editMode = false;

    q('movement-drawer-backdrop').hidden = false;
    q('movement-drawer').hidden = false;
    q('movement-drawer-number').textContent = '…';
    q('movement-drawer-created').textContent = '';
    q('movement-drawer-status').hidden = true;
    q('movement-detail-body').replaceChildren();
    q('movement-ai-text').textContent = 'Загрузка…';
    q('movement-ai-items').replaceChildren();

    load(id).catch((error) => {
      notifyError(error.message || 'Не удалось загрузить задание');
      close();
    });
  }

  function close() {
    q('movement-drawer').hidden = true;
    q('movement-drawer-backdrop').hidden = true;
    closeEmailModal();
    state.activeId = null;
    state.movement = null;
    state.items = [];
    state.editMode = false;
  }

  function startEdit() {
    if (!state.movement || state.movement.status !== 'pending') return;
    state.editMode = true;
    render({ movement: state.movement, items: state.items });
  }

  function cancelEdit() {
    if (!state.movement) return;
    state.editMode = false;
    load(state.movement.id).catch((error) => {
      notifyError(error.message || 'Не удалось обновить задание');
    });
  }

  function openEmailModal() {
    if (!state.movement) return;
    const modal = q('movement-email-modal');
    if (!modal) return;
    q('movement-email-hint').textContent =
      `Задание № ${state.movement.number} будет отправлено вложением.`;
    modal.hidden = false;
    const to = q('movement-email-to');
    if (to) to.focus();
  }

  function closeEmailModal() {
    const modal = q('movement-email-modal');
    if (modal) modal.hidden = true;
  }

  async function sendEmail(event) {
    event.preventDefault();
    if (!state.movement) return;
    const modal = q('movement-email-modal');
    const to = q('movement-email-to');
    const message = q('movement-email-message');
    const submit = q('movement-email-send');

    const email = to ? to.value.trim() : '';
    if (!email) {
      notifyError('Укажите адрес электронной почты');
      return;
    }

    submit.disabled = true;
    try {
      const response = await fetch(
        `/api/cabinet/movements/${encodeURIComponent(state.movement.id)}/email`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            message: message ? message.value.trim() : '',
          }),
        }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          (data && data.error) || `Не удалось отправить письмо: ${response.status}`
        );
      }
      closeEmailModal();
      if (message) message.value = '';
      notifyToast(`Задание № ${data.number} отправлено на ${data.email_to}`);
    } catch (error) {
      notifyError(error.message || 'Не удалось отправить письмо');
    } finally {
      submit.disabled = false;
    }
  }

  async function complete() {
    if (!state.movement) return;
    const hasInvalidActual = (item) => {
      const suppliers = itemSuppliers(item);
      if (suppliers.length) {
        return suppliers.some(
          (supplier) =>
            supplier.actual_qty === null ||
            !Number.isInteger(supplier.actual_qty)
        );
      }
      return item.actual_qty === null || !Number.isInteger(item.actual_qty);
    };
    if (state.items.some(hasInvalidActual)) {
      notifyError('Заполните фактическое количество по каждому поставщику');
      return;
    }

    const button = q('movement-complete');
    button.disabled = true;
    try {
      const response = await fetch(
        `/api/cabinet/movements/${encodeURIComponent(state.movement.id)}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: state.items.map((item) => {
              const suppliers = itemSuppliers(item);
              return {
                item_id: item.item_id,
                actual_qty: suppliers.length
                  ? supplierActualQty(item)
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
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          data && data.error ? data.error : `Ошибка: ${response.status}`
        );
      }
      notifyToast('Подсчёт завершён');
      state.editMode = false;
      await load(state.movement.id);
      if (typeof window.refresh === 'function') {
        window.refresh();
      }
    } catch (error) {
      notifyError(error.message || 'Не удалось завершить подсчёт');
      button.disabled = false;
    }
  }

  async function recheck() {
    if (!state.movement) return;
    const button = q('movement-recheck');
    button.disabled = true;
    try {
      const response = await fetch(
        `/api/cabinet/movements/${encodeURIComponent(state.movement.id)}/recheck`,
        { method: 'POST' }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          data && data.error ? data.error : `Ошибка: ${response.status}`
        );
      }
      notifyToast('Задание отправлено на проверку ИИ-агенту');
    } catch (error) {
      notifyError(error.message || 'Не удалось отправить на проверку');
    } finally {
      button.disabled = false;
    }
  }

  async function copyLink() {
    if (!state.movement || !state.movement.link_url) return;
    const url = state.movement.link_url;
    const ok =
      typeof window.copyText === 'function'
        ? await window.copyText(url)
        : false;
    notifyToast(ok ? 'Ссылка скопирована' : url);
  }

  window.openMovementDrawer = open;

  document.addEventListener('DOMContentLoaded', () => {
    if (!q('movement-drawer')) return;
    q('movement-drawer-close').addEventListener('click', close);
    q('movement-drawer-backdrop').addEventListener('click', close);
    q('movement-start-edit').addEventListener('click', startEdit);
    q('movement-cancel-edit').addEventListener('click', cancelEdit);
    q('movement-complete').addEventListener('click', complete);
    q('movement-recheck').addEventListener('click', recheck);
    q('movement-copy').addEventListener('click', copyLink);
    q('movement-email').addEventListener('click', openEmailModal);
    q('movement-email-close').addEventListener('click', closeEmailModal);
    q('movement-email-cancel').addEventListener('click', closeEmailModal);
    q('movement-email-form').addEventListener('submit', sendEmail);
    q('movement-email-modal').addEventListener('click', (event) => {
      if (event.target === q('movement-email-modal')) closeEmailModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!q('movement-email-modal').hidden) {
        closeEmailModal();
        return;
      }
      if (!q('movement-drawer').hidden) close();
    });
  });
})();
