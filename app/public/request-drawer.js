// Карточка заявки на возврат в режиме только для чтения.
// Используется в кабинете сотрудника и на дашборде: тот же API и разметка,
// что и Drawer портала поставщика.
(function () {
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

  const ITEM_STATUS_LABELS = {
    pending: 'Ожидает решения поставщика',
    in_work: 'В работе у ритейлера',
    awaiting_sov: 'Ожидает включения в СОВ',
    in_sov: 'Включено в СОВ',
    rejected: 'Отклонено поставщиком',
    cancelled: 'Отменено (возвращена в продажу)',
  };

  const ITEM_STATUS_CLASS = {
    pending: 'is-pending',
    in_work: 'is-in-work',
    awaiting_sov: 'is-approved',
    in_sov: 'is-in-sov',
    rejected: 'is-rejected',
    cancelled: 'is-cancelled',
  };

  const numberFormat = new Intl.NumberFormat('ru-RU');
  const moneyFormat = new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    maximumFractionDigits: 0,
  });
  const moneyPlainFormat = new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 2,
  });
  const dateFormat = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const state = {
    activeId: null,
    highlightBatchId: null,
  };

  const q = (id) => document.getElementById(id);

  function fillAgreementLink(link, url, number, date) {
    if (typeof window.fillAgreementBadge === 'function') {
      window.fillAgreementBadge(link, url, number, date);
    }
  }


  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatNumber(value) {
    return numberFormat.format(Number(value) || 0);
  }

  function formatMoney(value) {
    return moneyFormat.format(Number(value) || 0);
  }

  function formatPlainMoney(value) {
    return moneyPlainFormat.format(Number(value) || 0);
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
  }

  function notifyError(message) {
    if (typeof window.showError === 'function') {
      window.showError(message);
    }
  }

  function requestStatusLabel(status) {
    return REQUEST_STATUS_LABELS[status] || REQUEST_STATUS_LABELS.pending;
  }

  function itemStatusKey(item) {
    if (!item || !item.decision) return 'pending';
    switch (item.batch_status) {
      case 'awaiting_confirmation':
        return 'in_work';
      case 'supplier_approved':
      case 'agreed_in_sov':
        return 'awaiting_sov';
      case 'processing_completed':
        return 'in_sov';
      case 'supplier_rejected':
        return 'rejected';
      case 'returned_to_sale':
        return 'cancelled';
      default:
        return item.decision === 'rejected' ? 'rejected' : 'awaiting_sov';
    }
  }

  function itemStatusLabel(item) {
    if (item && item.item_status_label) return item.item_status_label;
    return ITEM_STATUS_LABELS[itemStatusKey(item)];
  }

  function requestDateText(request) {
    const created = `создана ${formatDate(request.created_at)}`;
    return request.decided_at
      ? `${created} · решение от ${formatDate(request.decided_at)}`
      : created;
  }

  // ФИО и контакты сотрудника поставщика, обработавшего заявку.
  function renderDecisionAuthor(request) {
    const row = q('request-detail-decided-row');
    const value = q('request-detail-decided');
    if (!row || !value) return;

    const name = request.decided_by_name || request.supplier_contact_person || '';
    const contact = request.decided_by_contact || '';

    if (!request.decided_at || (!name && !contact)) {
      row.hidden = true;
      value.textContent = '—';
      return;
    }

    row.hidden = false;
    value.textContent = name && contact ? `${name} · ${contact}` : name || contact;
  }

  // Пока поставщик не принял решение, напоминаем о сроке: заявка будет
  // согласована автоматически на следующий день.
  function renderDeadlineNotice(request) {
    const notice = q('request-drawer-deadline');
    if (!notice) return;

    if (request.status !== 'pending') {
      notice.hidden = true;
      notice.textContent = '';
      return;
    }

    let deadline = request.deadline_at ? new Date(request.deadline_at) : null;
    if (!deadline || Number.isNaN(deadline.getTime())) {
      deadline = request.auto_approve_at ? new Date(request.auto_approve_at) : null;
      if (deadline && !Number.isNaN(deadline.getTime())) {
        deadline.setDate(deadline.getDate() - 1);
      }
    }
    if (!deadline || Number.isNaN(deadline.getTime())) {
      notice.hidden = true;
      notice.textContent = '';
      return;
    }

    notice.hidden = false;
    notice.textContent =
      `Решение по заявке необходимо принять до ${formatDate(deadline)} ` +
      'включительно. Иначе она будет согласована автоматически.';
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

  function approvedQty(item) {
    if (item.decision !== 'approved') return null;
    return Number(item.qty_effective ?? item.qty_approved ?? item.qty) || 0;
  }

  // Подзаголовок «подтверждено на возврат от …» — дата присвоения статуса
  // «Согласовано в СОВ» (решение сотрудника о включении в СОВ).
  function renderConfirmed(request) {
    const node = q('request-drawer-confirmed');
    if (!node) return;
    if (request.confirmed_sov_at) {
      node.hidden = false;
      node.textContent =
        `подтверждено на возврат от ${formatDate(request.confirmed_sov_at)}`;
    } else {
      node.hidden = true;
      node.textContent = '';
    }
  }

  // Итоговая сумма заявки: по факту (согласованные и ещё не рассмотренные
  // позиции) и план — изначально запрошенное количество.
  function formatAmountLine(request) {
    const planned = Number(request.planned_amount) || 0;
    const final = Number(
      request.final_amount === undefined ? planned : request.final_amount
    ) || 0;
    return `${formatMoney(final)} (из ${formatMoney(planned)} по плану)`;
  }

  function buildRow(item) {
    const row = document.createElement('tr');
    row.dataset.itemId = String(item.id);
    row.dataset.batchId = String(item.batch_id);
    if (String(item.batch_id) === String(state.highlightBatchId)) {
      row.classList.add('is-highlighted');
    }

    const statusKey = itemStatusKey(item);
    // Согласовано, но ниже 70% — привлекаем внимание: соглашение не будет
    // сформировано, хотя позиция считается согласованной.
    if (
      item.decision === 'approved'
      && item.agreement_eligible === false
    ) {
      row.classList.add('is-below-threshold');
    }

    // В интерфейсе — только артикул поставщика. Технический product.sku
    // показываем лишь как запасной вариант, если артикула поставщика нет.
    const sku = createEl(
      'span',
      'cell-sku',
      item.supplier_article || item.sku || '—'
    );

    // Документ поставки/СФ — номер и дата двумя строками.
    const basis = document.createDocumentFragment();
    basis.append(
      createEl('span', 'basis-number',
        item.invoice_number || item.supply_number || '—')
    );
    if (item.supply_date) {
      basis.append(createEl('span', 'basis-date', `от ${formatDate(item.supply_date)}`));
    }

    const rejected = item.decision === 'rejected';
    const approved = approvedQty(item);

    // Запрошенное количество не меняется — это исходная позиция заявки.
    // Согласованное показывает решение поставщика: у отклонённой позиции 0,
    // до решения — прочерк. Причину изменения количества выводим под числом.
    let approvedCell;
    if (rejected) {
      approvedCell = createEl('span', 'qty-value', '0');
    } else if (approved === null) {
      approvedCell = createEl('span', 'muted', '—');
    } else {
      const wrap = document.createDocumentFragment();
      wrap.append(createEl('span', 'qty-value', formatNumber(approved)));
      if (
        item.decision === 'approved'
        && item.qty_change_comment
        && Number(item.qty_approved) !== Number(item.qty)
      ) {
        wrap.append(
          createEl(
            'span',
            'qty-note qty-note-comment',
            `Причина: ${item.qty_change_comment}`
          )
        );
      }
      approvedCell = wrap;
    }

    row.append(
      detailCell(sku),
      detailCell(createEl('span', 'cell-title', item.product_name)),
      detailCell(basis),
      detailCell(formatPlainMoney(item.unit_price), 'num'),
      detailCell(formatNumber(item.qty), 'num qty-cell'),
      detailCell(approvedCell, 'num qty-cell cell-approved'),
      detailCell(
        createEl(
          'span',
          `item-status ${ITEM_STATUS_CLASS[statusKey]}`,
          itemStatusLabel(item)
        ),
        'status-cell'
      )
    );

    return row;
  }

  function buildRejectedRow(item) {
    const row = document.createElement('tr');
    row.className = 'decision-row';

    const td = document.createElement('td');
    td.colSpan = 7;

    const wrap = createEl('div', 'decision-readonly');

    const reason = item.reject_reason_name || 'Причина не указана';
    wrap.append(createEl('span', 'decision-reason', `Причина: ${reason}`));
    if (item.reject_comment) {
      wrap.append(
        createEl('span', 'decision-comment', `Комментарий: ${item.reject_comment}`)
      );
    }

    td.append(wrap);
    row.append(td);
    return row;
  }

  function renderRows(items) {
    const body = q('request-detail-body');
    body.replaceChildren();

    if (!items.length) {
      const row = document.createElement('tr');
      const empty = detailCell('В заявке нет позиций', 'empty');
      empty.colSpan = 7;
      row.append(empty);
      body.append(row);
      return;
    }

    items.forEach((item) => {
      body.append(buildRow(item));

      if (item.decision === 'rejected') {
        body.append(buildRejectedRow(item));
      }
    });

    const highlighted = body.querySelector('tr.is-highlighted');
    if (highlighted) {
      highlighted.scrollIntoView({ block: 'center' });
    }
  }

  function render(data) {
    const request = data.request;
    const items = Array.isArray(data.items) ? data.items : [];

    q('request-drawer-number').textContent = request.number;
    q('request-drawer-created').textContent = requestDateText(request);

    const statusNode = q('request-drawer-status');
    statusNode.className =
      `request-status ${REQUEST_STATUS_CLASS[request.status] || REQUEST_STATUS_CLASS.pending}`;
    statusNode.textContent = requestStatusLabel(request.status);
    statusNode.hidden = false;

    q('request-detail-store').textContent =
      `${request.facility_code} · ${request.facility_address || request.facility_name}`;
    q('request-detail-shipping').textContent =
      `${request.shipping_code} · ${request.shipping_address || request.shipping_name}`;
    q('request-detail-method').textContent = request.return_method || '—';
    q('request-detail-amount').textContent = formatAmountLine(request);
    q('request-detail-reason').textContent = request.return_reason || '—';
    q('request-detail-basis').textContent = request.contract || '—';

    renderDecisionAuthor(request);
    renderConfirmed(request);
    renderDeadlineNotice(request);
    renderRows(items);

    // В подвале карточки не дублируем решениие — оставляем только ссылку на
    // соглашение (СОВ), если оно сформировано.
    const footer = q('request-drawer-footer');
    const agreement = q('request-drawer-agreement');
    fillAgreementLink(
      agreement,
      request.agreement_pdf_url,
      request.agreement_number,
      request.agreement_date
    );
    footer.hidden = !(agreement && !agreement.hidden && agreement.getAttribute('href'));
  }

  function showLoading() {
    const body = q('request-detail-body');
    const row = document.createElement('tr');
    const cellNode = detailCell('Загрузка…', 'empty');
    cellNode.colSpan = 7;
    row.append(cellNode);
    body.replaceChildren(row);
  }

  async function open(requestId, batchId) {
    state.activeId = String(requestId);
    state.highlightBatchId = batchId === undefined || batchId === null
      ? null
      : String(batchId);

    q('request-drawer-backdrop').hidden = false;
    q('request-drawer').hidden = false;
    q('request-drawer-number').textContent = '…';
    q('request-drawer-created').textContent = '';
    q('request-drawer-status').hidden = true;
    q('request-detail-store').textContent = '—';
    q('request-detail-shipping').textContent = '—';
    q('request-detail-method').textContent = '—';
    q('request-detail-amount').textContent = '—';
    q('request-detail-reason').textContent = '—';
    q('request-detail-basis').textContent = '—';
    const confirmed = q('request-drawer-confirmed');
    if (confirmed) {
      confirmed.hidden = true;
      confirmed.textContent = '';
    }
    const decidedRow = q('request-detail-decided-row');
    if (decidedRow) decidedRow.hidden = true;
    const deadline = q('request-drawer-deadline');
    if (deadline) {
      deadline.hidden = true;
      deadline.textContent = '';
    }
    q('request-drawer-footer').hidden = true;
    q('request-drawer-agreement').hidden = true;
    showLoading();

    try {
      const response = await fetch(
        `/api/supplier/returns/${encodeURIComponent(requestId)}`,
        { cache: 'no-store' }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          data && data.error ? data.error : `Ошибка запроса: ${response.status}`
        );
      }
      render(data);
    } catch (error) {
      notifyError(error.message || 'Не удалось загрузить состав заявки');
      close();
    }
  }

  function close() {
    q('request-drawer').hidden = true;
    q('request-drawer-backdrop').hidden = true;
    state.activeId = null;
    state.highlightBatchId = null;
    q('request-detail-body').replaceChildren();
  }

  window.openRequestDrawer = open;
  window.closeRequestDrawer = close;

  document.addEventListener('DOMContentLoaded', () => {
    q('request-drawer-close').addEventListener('click', close);
    q('request-drawer-backdrop').addEventListener('click', close);
  });
})();
