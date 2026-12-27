// Карточка задания на перемещение в буферную зону (личный кабинет магазина).
// Сделана по образцу карточки заявки на возврат: тот же drawer, те же стили.
(function () {
  const MOVEMENT_STATUS_LABELS = {
    pending: 'Ожидает подсчёта',
    completed: 'Завершено',
    expired: 'Срок ссылки истёк',
  };

  // Статусы партии, по которым сотрудник ещё не принял решение: для них в
  // карточке показывается панель быстрого подтверждения. Терминальные и уже
  // отправленные поставщику статусы (under_review, supplier_*, agreed_in_sov,
  // returned_to_sale, processing_completed) решение не предлагают.
  const BATCH_DECIDABLE_STATUSES = new Set([
    'pending',
    'stock_check',
    'awaiting_confirmation',
    'awaiting_submission',
  ]);

  // Партия без строки статуса считается «Ожидает обработки».
  function batchAwaitingDecision(meta) {
    if (!meta) return false;
    if (meta.status === null || meta.status === undefined) return true;
    return BATCH_DECIDABLE_STATUSES.has(meta.status);
  }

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
    // Объект выбранной партии: { batchId, supplyNumber, sku, productName }.
    // Режим фокуса фильтрует всё задание по этой партии, а не по одной секции.
    focus: null,
    showAllInFocus: false,
    movement: null,
    items: [],
    batches: [],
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

  // Текст подсказки о жёстком лимите: к возврату поставщику нельзя заявить
  // больше планового остатка по партии. Выявленные излишки в возврат не идут.
  function plannedCapHint(planned) {
    return (
      'К возврату поставщику можно заявить не более планового остатка по партии ' +
      `(${formatNumber(planned)} шт.). Выявленные излишки фиксируются в акте ` +
      'пересчёта и передаются в контур складской инвентаризации WMS ' +
      '(вне рамок текущего модуля возвратов).'
    );
  }

  // Необязательный комментарий сотрудника к количеству к возврату.
  function makeEmployeeComment(className, placeholder) {
    const area = document.createElement('textarea');
    area.rows = 2;
    area.maxLength = 2000;
    area.className = className || 'movement-batch-comment';
    area.placeholder = placeholder || 'Необязательный комментарий сотрудника';
    return area;
  }

  // Сотрудник кабинета фиксирован: задания, оформленные вручную, сохраняют
  // именно его как исполнителя.
  function cabinetEmployee() {
    return 'Иванов И.И.';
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

    // В шапке — время создания и время предоставления результатов, по аналогии
    // с заявкой на возврат (создана … · решение от …). Если результаты
    // требовали подтверждения, добавляем дату завершения обработки.
    const parts = [`создано ${formatDate(movement.created_at)}`];
    if (movement.completed_at) {
      parts.push(`результаты ${formatDate(movement.completed_at)}`);
    }
    if (movement.confirmed_at) {
      parts.push(`подтверждено ${formatDate(movement.confirmed_at)}`);
    }
    q('movement-drawer-created').textContent = parts.join(' · ');

    const status = q('movement-drawer-status');
    status.hidden = false;
    status.textContent = statusLabel(movement.status);
    status.className = `request-status movement-status status-${movement.status}`;

    q('movement-detail-store').textContent = storeLabel(movement);
    q('movement-detail-author').textContent =
      movement.employee_name || '—';
    q('movement-detail-assigned').textContent =
      movement.assigned_staff_name || '—';

    const operation = q('movement-detail-operation');
    if (operation) operation.textContent = movement.operation || '—';
    const due = q('movement-detail-due');
    if (due) due.textContent = movement.due_at
      ? `до ${formatDate(movement.due_at)}`
      : '—';
    const priority = q('movement-detail-priority');
    if (priority) priority.textContent = movement.priority || '—';

    // Срок действия ссылки показываем, только пока задание ожидает подсчёта:
    // у завершённого задания ссылка уже не актуальна.
    const expiresRow = q('movement-detail-expires-row');
    const showExpires = movement.status !== 'completed';
    if (expiresRow) expiresRow.hidden = !showExpires;
    if (showExpires) {
      q('movement-detail-expires').textContent = movement.expires_at
        ? formatDate(movement.expires_at)
        : 'Без срока';
    }
  }

  function itemSuppliers(item) {
    return Array.isArray(item.suppliers) ? item.suppliers : [];
  }

  function normalizeFocus(value) {
    if (value === null || value === undefined || value === '') return null;

    if (typeof value === 'object') {
      const rawBatchId =
        value.batchId !== undefined ? value.batchId : value.batch_id;
      const rawSupply =
        value.supplyNumber !== undefined
          ? value.supplyNumber
          : value.supply_number;
      const rawProduct =
        value.productName !== undefined
          ? value.productName
          : value.product_name !== undefined
            ? value.product_name
            : value.name;

      const batchId =
        rawBatchId === null || rawBatchId === undefined || rawBatchId === ''
          ? null
          : String(rawBatchId);
      const supplyNumber = rawSupply ? String(rawSupply).trim() : null;

      if (!batchId && !supplyNumber) return null;

      return {
        batchId,
        supplyNumber: supplyNumber || null,
        sku: value.sku ? String(value.sku) : null,
        productName: rawProduct ? String(rawProduct) : '',
      };
    }

    // Обратная совместимость: раньше вторым аргументом передавали batch_id.
    return {
      batchId: String(value),
      supplyNumber: null,
      sku: null,
      productName: '',
    };
  }

  function supplierSupplyNumbers(supplier) {
    return String(supplier.supply_numbers || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }

  function supplierMatchesFocus(supplier, focus) {
    if (!focus) return true;

    const batchIds = Array.isArray(supplier.batch_ids)
      ? supplier.batch_ids.map((id) => String(id))
      : [];

    if (focus.batchId) {
      // Если у строки поставщика есть привязка к партиям — сверяем строго
      // по batch_id, чтобы не захватить однофамильный номер поставки.
      if (batchIds.length) return batchIds.includes(focus.batchId);
      if (focus.supplyNumber) {
        return supplierSupplyNumbers(supplier).includes(focus.supplyNumber);
      }
      return false;
    }

    if (focus.supplyNumber) {
      return supplierSupplyNumbers(supplier).includes(focus.supplyNumber);
    }
    return true;
  }

  function itemMatchesFocus(item, focus) {
    if (!focus) return false;
    if (focus.sku && String(item.sku || '') !== String(focus.sku)) return false;

    const suppliers = itemSuppliers(item);
    if (suppliers.length) {
      return suppliers.some((supplier) => supplierMatchesFocus(supplier, focus));
    }

    // Задания без разбивки по поставщикам: сверяем по партиям позиции.
    if (!focus.batchId) return false;
    const batchIds =
      Array.isArray(item.batch_ids) && item.batch_ids.length
        ? item.batch_ids
        : item.batch_id !== null && item.batch_id !== undefined
          ? [item.batch_id]
          : [];
    return batchIds.map((id) => String(id)).includes(focus.batchId);
  }

  // Возвращает копию позиции для режима фокуса: только поставщики выбранной
  // партии и план/факт, пересчитанные по этой партии в данной локации.
  function filterItemForFocus(item, focus) {
    if (focus.sku && String(item.sku || '') !== String(focus.sku)) return null;

    const suppliers = itemSuppliers(item);
    if (!suppliers.length) {
      if (!itemMatchesFocus(item, focus)) return null;
      return {
        ...item,
        suppliers: [],
        planned_qty: Number(item.planned_qty) || 0,
      };
    }

    const matchedSuppliers = suppliers.filter((supplier) =>
      supplierMatchesFocus(supplier, focus)
    );
    if (!matchedSuppliers.length) return null;

    const plannedQty = matchedSuppliers.reduce(
      (sum, supplier) => sum + (Number(supplier.planned_qty) || 0),
      0
    );

    let actualQty = null;
    const allActualKnown = matchedSuppliers.every(
      (supplier) =>
        supplier.actual_qty !== null && supplier.actual_qty !== undefined
    );
    if (allActualKnown) {
      actualQty = matchedSuppliers.reduce(
        (sum, supplier) => sum + (Number(supplier.actual_qty) || 0),
        0
      );
    }

    return {
      ...item,
      suppliers: matchedSuppliers,
      planned_qty: plannedQty,
      actual_qty: actualQty,
    };
  }

  function lineBuffer(line) {
    const value = line ? line.fact_buffer_qty : null;
    if (value !== null && value !== undefined) return Number(value) || 0;
    const legacy = line ? line.actual_qty : null;
    return legacy === null || legacy === undefined ? 0 : Number(legacy) || 0;
  }

  function lineMarkdown(line) {
    const value = line ? line.fact_markdown_qty : null;
    return value === null || value === undefined ? 0 : Number(value) || 0;
  }

  function supplierActualQty(item) {
    const suppliers = itemSuppliers(item);
    const lines = suppliers.length ? suppliers : [item];
    return lines.reduce(
      (sum, line) => sum + lineBuffer(line) + lineMarkdown(line),
      0
    );
  }

  function capitalizePart(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // Человекочитаемое место хранения без технического кода зоны:
  // «А-1 · Торговый зал · зона А-1» → «Торговый зал · Зона А-1».
  function locationTitle(item) {
    const code = String((item && item.location_code) || '').trim();
    let name = String((item && item.location) || '').trim();
    if (code && name.startsWith(code)) {
      name = name.slice(code.length).replace(/^\s*·\s*/, '');
    }

    const parts = name.split('·').map(capitalizePart).filter(Boolean);
    return parts.length ? parts.join(' · ') : 'Место хранения';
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

  function syncOverState(row, buffer, markdown, planned, commentArea) {
    const total = (Number(buffer) || 0) + (Number(markdown) || 0);
    const mismatch = total !== (Number(planned) || 0);
    const hasMarkdown = (Number(markdown) || 0) > 0;
    const over = total > (Number(planned) || 0);
    if (row) row.classList.toggle('is-over', over);
    if (commentArea) {
      commentArea.classList.toggle('is-required', mismatch || hasMarkdown);
      commentArea.placeholder = mismatch || hasMarkdown
        ? 'Комментарий обязателен: факт не совпадает с планом или есть уценка'
        : 'Комментарий склада';
    }
    return over;
  }

  // Статус ИИ-контролёра для бейджа. Конкретная причина важнее флага ручной
  // проверки: «Требует проверки» показываем только при reason = none.
  // Пока задание не проверено, discrepancy_reason не проставлен, и бейджа нет.
  const AI_BADGES = {
    none: { label: 'По плану', className: 'is-ok' },
    shortage: { label: 'Недостача', className: 'is-warn' },
    defect: { label: 'Брак', className: 'is-bad' },
    damaged_packaging: { label: 'Повреждена упаковка', className: 'is-warn' },
    typo_suspected: { label: 'Ошибка в данных', className: 'is-attention' },
    other: { label: 'Не определена', className: 'is-attention' },
    verified_less: { label: 'Подтверждено меньше', className: 'is-warn' },
    manual: { label: 'Требует проверки', className: 'is-attention' },
  };

  function isAudited() {
    return Boolean(state.movement && state.movement.audited);
  }

  function aiBadge(row) {
    if (!row || !row.item) return null;
    const item = row.item;
    const reason = item.discrepancy_reason;
    if (reason === null || reason === undefined) return null;
    if (reason && reason !== 'none') return AI_BADGES[reason] || AI_BADGES.other;
    if (item.requires_manual_check) return AI_BADGES.manual;
    if (rowVerifiedShortfall(row)) return AI_BADGES.verified_less;
    return AI_BADGES.none;
  }

  function hasAnyComment(item) {
    if (String(item.comment || '').trim()) return true;
    return itemSuppliers(item).some((supplier) =>
      Boolean(String(supplier.comment || '').trim())
    );
  }

  function actualDiffersFromPlan(item) {
    const suppliers = itemSuppliers(item);
    if (suppliers.length) {
      return suppliers.some((supplier) => {
        if (
          supplier.actual_qty === null ||
          supplier.actual_qty === undefined
        ) {
          return false;
        }
        return (
          Number(supplier.actual_qty) !== (Number(supplier.planned_qty) || 0)
        );
      });
    }
    if (item.actual_qty === null || item.actual_qty === undefined) {
      return false;
    }
    return Number(item.actual_qty) !== (Number(item.planned_qty) || 0);
  }

  // Карточка требует внимания сотрудника, если факт не сошёлся с планом,
  // есть замечание ИИ-контролёра или оставлен комментарий склада.
  // Чистая строка «По плану» (подтверждённая сервером) внимания не требует:
  // поясняющий ai_note или комментарий склада сами по себе не подсвечивают её.
  function itemNeedsAttention(item) {
    if (item && item.plan_clean) return false;
    if (actualDiffersFromPlan(item)) return true;
    if (item.discrepancy_reason && item.discrepancy_reason !== 'none') {
      return true;
    }
    if (item.requires_manual_check) return true;
    if (String(item.ai_note || '').trim()) return true;
    return hasAnyComment(item);
  }

  function itemHasAiConcern(item) {
    return Boolean(
      item.requires_manual_check ||
        (item.discrepancy_reason && item.discrepancy_reason !== 'none') ||
        String(item.ai_note || '').trim()
    );
  }

  // План/факт строки места хранения внутри партии.
  function rowPlannedQty(row) {
    if (row.supplier) return Number(row.supplier.planned_qty) || 0;
    return Number(row.item.planned_qty) || 0;
  }

  function lineField(line, key) {
    if (!line) return null;
    const value = line[key];
    return value === null || value === undefined ? null : Number(value);
  }

  // Факт в буфер возврата (Б-02). Откат на старое единственное количество.
  function rowBufferQty(row) {
    const line = row.supplier || row.item;
    const buffer = lineField(line, 'fact_buffer_qty');
    if (buffer !== null) return buffer;
    return lineField(line, 'actual_qty');
  }

  // Факт в зону уценки (У-01).
  function rowMarkdownQty(row) {
    const line = row.supplier || row.item;
    return lineField(line, 'fact_markdown_qty') || 0;
  }

  // Итог найденного по строке — сумма буфера и уценки.
  function rowActualQty(row) {
    const buffer = rowBufferQty(row);
    if (buffer === null) return null;
    return buffer + rowMarkdownQty(row);
  }

  // Подтверждённое ИИ количество по строке: у строки поставщика это остаток,
  // распределённый по этой поставке, у позиции без разбивки — по позиции.
  // Страховка: ИИ не может подтвердить больше, чем факт в буфер (Б-02).
  function rowVerifiedQty(row) {
    const verified = lineField(row.supplier || row.item, 'verified_qty');
    if (verified === null || verified === undefined) return null;
    const factB02 = rowBufferQty(row) || 0;
    return Math.min(verified, Math.max(0, factB02));
  }

  // ИИ подтвердил меньше фактического объёма в буфере (Б-02). Уценка У-01
  // сюда не входит: если план = Б-02 + У-01, расхождения нет.
  function rowVerifiedShortfall(row) {
    if (!isAudited()) return false;
    const verified = rowVerifiedQty(row);
    if (verified === null || verified === undefined) return false;
    return verified < (rowBufferQty(row) || 0);
  }

  // Строка расходится с выводом ИИ: подтверждено меньше факта в буфере либо
  // у позиции есть причина расхождения. Проверяем только после проверки ИИ.
  function rowHasAiWarning(row) {
    if (!isAudited()) return false;
    const reason = row.item.discrepancy_reason;
    if (reason && reason !== 'none') return true;
    return rowVerifiedShortfall(row);
  }

  // Колонка «Комментарий и вывод ИИ»: комментарий склада (или его расшифровка
  // от ИИ), бейдж статуса ИИ и замечание агента.
  function renderCommentCell(row) {
    const item = row.item;
    const lineComment = String(
      (row.supplier ? row.supplier.comment : item.comment) || ''
    ).trim();
    const decoded = isAudited()
      ? String(item.decoded_comment || '').trim()
      : '';
    const note = isAudited() ? String(item.ai_note || '').trim() : '';
    const badge = isAudited() ? aiBadge(row) : null;

    if (!lineComment && !decoded && !note && !badge) {
      return detailCell('—');
    }

    const cell = createEl('div', 'movement-comment-cell');
    if (decoded) {
      // Показываем расшифровку, исходный текст с латиницей — в подсказке.
      const text = createEl('div', 'movement-comment-text', decoded);
      if (lineComment) text.title = lineComment;
      cell.append(text);
      cell.append(
        createEl('span', 'movement-comment-decoded', 'Исправлена раскладка')
      );
    } else if (lineComment) {
      cell.append(createEl('div', 'movement-comment-text', lineComment));
    }

    if (badge) {
      cell.append(
        createEl('span', `movement-ai-badge ${badge.className}`, badge.label)
      );
    }
    // Для «По плану» лишний текст не выводим.
    if (note && (!badge || badge.label !== 'По плану')) {
      cell.append(createEl('div', 'movement-ai-note', note));
    }
    return detailCell(cell);
  }

  function rowTotalPlan(row, buffer, markdown) {
    return (Number(buffer) || 0) + (Number(markdown) || 0);
  }

  // Строка «По плану» без расхождений: сервер уже проверил совпадение плана
  // и фактов, отсутствие уценки и подтверждённое ИИ количество.
  function rowIsPlanClean(item, supplier) {
    const line = supplier || item;
    return Boolean(line && line.plan_clean);
  }

  function blockAllPlanClean(rows) {
    return (
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.every(({ item, supplier }) => rowIsPlanClean(item, supplier))
    );
  }

  // Партия уже ждёт отправки поставщику, но подтверждённый остаток не сохранён.
  // Такое встречается в исторических заданиях: статус выставлен, а строки
  // batch_count нет, поэтому кнопка отправки в кабинете заблокирована.
  function batchCountMissing(meta) {
    return (
      Boolean(meta) &&
      (meta.qty_counted === null || meta.qty_counted === undefined)
    );
  }

  // Панель быстрого подтверждения нужна для партий, ожидающих решения:
  // либо есть строки, требующие внимания, либо партия уже в awaiting_submission,
  // но подтверждённого остатка нет. Второй случай нельзя скрывать из-за
  // plan_clean: иначе сотруднику негде подтвердить количество.
  // Если количество уже подтвердил сотрудник (employee_confirmed), повторно
  // панель для awaiting_submission не показываем.
  function shouldShowBatchQuickPanel(rows, meta) {
    if (!batchAwaitingDecision(meta)) return false;
    const awaitingSubmission = Boolean(
      meta && meta.status === 'awaiting_submission'
    );
    if (awaitingSubmission && meta.employee_confirmed) return false;
    if (!blockAllPlanClean(rows)) return true;
    return awaitingSubmission && batchCountMissing(meta);
  }

  // Строка подсвечивается, если в этом месте хранения факт не сошёлся
  // с планом, оставлен комментарий склада или ИИ-контролёр просит проверить
  // именно эту позицию. Чистая строка «По плану» не подсвечивается даже
  // внутри партии, где есть расхождения по другим местам хранения.
  function rowNeedsAttention(item, supplier) {
    if (rowIsPlanClean(item, supplier)) return false;
    if (!supplier) return itemNeedsAttention(item);
    if (String(supplier.comment || '').trim()) return true;
    if (itemHasAiConcern(item)) return true;
    const hasFact =
      supplier.fact_buffer_qty !== null &&
      supplier.fact_buffer_qty !== undefined;
    const total = hasFact
      ? Number(supplier.fact_buffer_qty) +
        (Number(supplier.fact_markdown_qty) || 0)
      : supplier.actual_qty;
    if (total === null || total === undefined) return false;
    return Number(total) !== (Number(supplier.planned_qty) || 0);
  }

  function batchActions(meta, batchId) {
    const wrap = createEl('div', 'movement-batch-quick-panel');
    const actions = createEl('div', 'movement-batch-actions');

    // К возврату поставщику нельзя заявить больше планового остатка партии.
    const planned = Math.max(
      0,
      Math.trunc(Number(meta.total_planned_qty) || 0)
    );
    // Количество к возврату: подтверждённое ИИ (или факт Б-02) в пределах
    // факта в буфере и планового остатка. Бэкенд отдаёт его в qty_to_return;
    // при отсутствии поля (устаревший ответ) — прежнее поведение.
    const returnable = Number.isFinite(Number(meta.qty_to_return))
      ? Math.max(0, Math.trunc(Number(meta.qty_to_return)))
      : Math.min(
          planned,
          Math.max(0, Math.trunc(Number(meta.total_actual_qty) || 0))
        );
    const allowedActual = Math.min(returnable, planned);

    // Комментарий сотрудника — общий для всех действий по партии.
    const commentArea = makeEmployeeComment();

    // Если количество к возврату не меньше плана (например, все позиции
    // ушли в буфер), отдельного выбора нет — подтверждаем плановый остаток.
    if (allowedActual >= planned) {
      const planButton = createEl(
        'button',
        'btn btn-small',
        `Подтвердить по плану (${formatNumber(planned)} шт.)`
      );
      planButton.type = 'button';
      planButton.addEventListener('click', () => {
        confirmBatch(batchId, 'planned', null, planButton, commentArea.value);
      });
      actions.append(planButton);
    } else {
      const factButton = createEl(
        'button',
        'btn btn-small',
        `Принять факт (${formatNumber(allowedActual)} шт.)`
      );
      factButton.type = 'button';
      factButton.addEventListener('click', () => {
        confirmBatch(batchId, 'actual', null, factButton, commentArea.value);
      });

      const planButton = createEl(
        'button',
        'btn btn-small btn-ghost',
        `Оставить по плану (${formatNumber(planned)} шт.)`
      );
      planButton.type = 'button';
      planButton.addEventListener('click', () => {
        confirmBatch(batchId, 'planned', null, planButton, commentArea.value);
      });

      actions.append(factButton, planButton);
    }

    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = String(planned);
    input.step = '1';
    input.className = 'movement-batch-input';
    input.placeholder = 'Кол-во, шт.';
    input.setAttribute(
      'aria-label',
      `Другое количество для партии ${batchId}`
    );

    const customButton = createEl(
      'button',
      'btn btn-small btn-ghost',
      'Применить'
    );
    customButton.type = 'button';
    customButton.addEventListener('click', () => {
      const raw = String(input.value).trim();
      const qty = raw === '' ? NaN : Number(raw);
      if (!Number.isInteger(qty) || qty < 0) {
        notifyError('Укажите целое неотрицательное количество');
        return;
      }
      if (qty > planned) {
        notifyError(
          `К возврату можно заявить не более планового остатка — ` +
            `${formatNumber(planned)} шт.`
        );
        return;
      }
      confirmBatch(batchId, 'custom', qty, customButton, commentArea.value);
    });

    actions.append(input, customButton);

    const commentField = createEl('label', 'movement-batch-comment-field');
    commentField.append(
      createEl('span', 'movement-batch-comment-label', 'Комментарий сотрудника')
    );
    commentField.append(commentArea);

    wrap.append(actions, commentField);
    wrap.append(createEl('p', 'movement-batch-hint', plannedCapHint(planned)));
    return wrap;
  }

  function firstBatchId(ids) {
    const list = Array.isArray(ids) ? ids : [];
    for (const value of list) {
      if (value !== null && value !== undefined && value !== '') {
        return String(value);
      }
    }
    return null;
  }

  function blockBatchId(item, supplier) {
    if (supplier) return firstBatchId(supplier.batch_ids);
    if (Array.isArray(item.batch_ids) && item.batch_ids.length) {
      return firstBatchId(item.batch_ids);
    }
    return item.batch_id !== null && item.batch_id !== undefined
      ? String(item.batch_id)
      : null;
  }

  // В кабинете сотрудника задания группируются не по местам хранения, а по
  // партии товара поставщика: одна карточка = товар + поставщик + поставка
  // (batch_id). Внутри карточки — строки мест хранения этой партии.
  function buildMovementBlocks(items) {
    const metaById = new Map(
      (state.batches || []).map((batch) => [String(batch.batch_id), batch])
    );
    const blocks = new Map();

    function getBlock(item, supplier) {
      const batchId = blockBatchId(item, supplier);
      const key = batchId
        ? `batch:${batchId}`
        : supplier
          ? `supplier:${item.item_id}:${supplier.supplier_item_id}`
          : `item:${item.item_id}`;

      let block = blocks.get(key);
      if (!block) {
        block = {
          key,
          batchId,
          meta: batchId ? metaById.get(batchId) || null : null,
          name: item.name,
          sku: item.sku,
          barcode: item.barcode,
          supplierName: supplier ? supplier.name : null,
          supplyNumbers: supplier ? supplier.supply_numbers || '' : '',
          rows: [],
        };
        blocks.set(key, block);
      }
      block.rows.push({ item, supplier });
      return block;
    }

    items.forEach((item) => {
      const suppliers = itemSuppliers(item);
      if (suppliers.length) {
        suppliers.forEach((supplier) => getBlock(item, supplier));
      } else {
        getBlock(item, null);
      }
    });

    const result = [...blocks.values()];
    result.forEach((block) => {
      block.plannedQty = block.rows.reduce(
        (sum, row) => sum + rowPlannedQty(row),
        0
      );
      const actuals = block.rows.map(rowActualQty);
      block.allActualKnown = actuals.every((value) => value !== null);
      block.actualQty = actuals.reduce(
        (sum, value) => sum + (Number(value) || 0),
        0
      );
      block.hasDiscrepancy = block.rows.some((row) => {
        const actual = rowActualQty(row);
        return actual !== null && Number(actual) !== rowPlannedQty(row);
      });
      block.hasAiConcern = block.rows.some(
        ({ item, supplier }) =>
          !rowIsPlanClean(item, supplier) && itemHasAiConcern(item)
      );
      block.needsAttention =
        block.hasDiscrepancy ||
        block.hasAiConcern ||
        block.rows.some(({ item, supplier }) =>
          rowNeedsAttention(item, supplier)
        );

      // Внутри карточки сначала показываем строки, требующие внимания
      // (факт ≠ план, замечание ИИ-контролёра или комментарий склада),
      // ниже — «чистые» строки. Сортировка стабильная: относительный порядок
      // мест хранения внутри каждой группы сохраняется.
      block.rows.sort(
        (left, right) =>
          Number(rowNeedsAttention(right.item, right.supplier)) -
          Number(rowNeedsAttention(left.item, left.supplier))
      );
    });
    return result;
  }

  function buildBlockTitle(block) {
    const title = createEl('div', 'movement-item-title');
    title.append(createEl('span', 'cell-title', block.name));
    if (block.sku) {
      title.append(createEl('span', 'movement-meta-item', block.sku));
    }
    if (block.supplierName) {
      title.append(createEl('span', 'movement-meta-item', block.supplierName));
    }
    if (block.supplyNumbers) {
      title.append(
        createEl('span', 'movement-meta-item', `Поставка ${block.supplyNumbers}`)
      );
    }
    if (block.barcode) {
      title.append(
        createEl('span', 'movement-meta-item', `Штрихкод: ${block.barcode}`)
      );
    }
    return title;
  }

  function renderMovementBlock(block, editable) {
    const section = createEl('section', 'movement-block');
    section.dataset.blockKey = block.key;
    if (block.batchId) section.dataset.batchId = block.batchId;
    if (block.needsAttention) section.classList.add('is-attention');

    const head = createEl('header', 'movement-block-head');
    head.append(buildBlockTitle(block));
    section.append(head);

    const table = createEl(
      'table',
      'movement-suppliers movement-suppliers-block'
    );
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    [
      'Место отбора',
      'План, шт.',
      'Факт Б-02, шт.',
      'Факт У-01, шт.',
      'Подтверждено ИИ, шт.',
      'Комментарий и вывод ИИ',
    ].forEach((label, index) => {
      const th = document.createElement('th');
      th.textContent = label;
      if (index >= 1 && index <= 4) th.className = 'num';
      headRow.append(th);
    });
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement('tbody');
    const rowRecords = [];

    block.rows.forEach((row) => {
      const { item, supplier } = row;
      const tr = document.createElement('tr');
      tr.dataset.itemId = String(item.item_id);
      if (supplier) {
        tr.dataset.supplierItemId = String(supplier.supplier_item_id);
      }
      if (rowNeedsAttention(item, supplier)) tr.classList.add('is-attention');

      tr.append(
        detailCell(
          createEl('span', 'movement-location-name', locationTitle(item))
        ),
        detailCell(formatNumber(rowPlannedQty(row)), 'num')
      );

      const line = supplier || item;
      if (editable) {
        if (lineField(line, 'fact_buffer_qty') === null) {
          line.fact_buffer_qty = Number(line.planned_qty) || 0;
        }
        if (lineField(line, 'fact_markdown_qty') === null) {
          line.fact_markdown_qty = 0;
        }
        if (typeof line.comment !== 'string') line.comment = '';

        const bufferInput = document.createElement('input');
        bufferInput.type = 'number';
        bufferInput.min = '0';
        bufferInput.step = '1';
        bufferInput.className = 'movement-actual-input movement-buffer-input';
        bufferInput.value = String(Number(line.fact_buffer_qty) || 0);
        bufferInput.setAttribute(
          'aria-label',
          `Факт в буфер Б-02: ${block.name}, ${locationTitle(item)}`
        );

        const markdownInput = document.createElement('input');
        markdownInput.type = 'number';
        markdownInput.min = '0';
        markdownInput.step = '1';
        markdownInput.className = 'movement-actual-input movement-markdown-input';
        markdownInput.value = String(Number(line.fact_markdown_qty) || 0);
        markdownInput.setAttribute(
          'aria-label',
          `Факт в уценку У-01: ${block.name}, ${locationTitle(item)}`
        );

        const area = makeSupplierComment(line);

        const sync = () => {
          const buffer = Number(bufferInput.value);
          const markdown = Number(markdownInput.value);
          line.fact_buffer_qty =
            Number.isInteger(buffer) && buffer >= 0 ? buffer : null;
          line.fact_markdown_qty =
            Number.isInteger(markdown) && markdown >= 0 ? markdown : null;
          syncOverState(
            tr,
            line.fact_buffer_qty,
            line.fact_markdown_qty,
            rowPlannedQty(row),
            area
          );
          refresh();
        };
        bufferInput.addEventListener('input', sync);
        markdownInput.addEventListener('input', sync);
        area.addEventListener('input', () => {
          refresh();
        });
        syncOverState(
          tr,
          line.fact_buffer_qty,
          line.fact_markdown_qty,
          rowPlannedQty(row),
          area
        );

        tr.append(
          detailCell(bufferInput, 'num'),
          detailCell(markdownInput, 'num'),
          detailCell('—', 'num movement-verified'),
          detailCell(area)
        );
      } else {
        const buffer = rowBufferQty(row);
        const markdown = rowMarkdownQty(row);
        const verified = isAudited() ? rowVerifiedQty(row) : null;
        const verifiedCell = detailCell(
          verified === null || verified === undefined
            ? '—'
            : formatNumber(verified),
          'num movement-verified'
        );
        if (rowHasAiWarning(row)) {
          verifiedCell.classList.add('is-ai-warning');
        }
        tr.append(
          detailCell(buffer === null ? '—' : formatNumber(buffer), 'num'),
          detailCell(formatNumber(markdown), 'num'),
          verifiedCell,
          renderCommentCell(row)
        );
      }

      rowRecords.push({ tr, item, supplier });
      tbody.append(tr);
    });

    table.append(tbody);

    const tfoot = document.createElement('tfoot');
    const footRow = document.createElement('tr');
    const labelCell = detailCell('Итого по партии');
    labelCell.className = 'movement-total-label';
    labelCell.colSpan = 1;
    const planTotalCell = detailCell('—', 'num movement-total-plan');
    const bufferTotalCell = detailCell('—', 'num movement-total-buffer');
    const markdownTotalCell = detailCell('—', 'num movement-total-markdown');
    const verifiedTotalCell = detailCell('—', 'num movement-total-verified');
    footRow.append(
      labelCell,
      planTotalCell,
      bufferTotalCell,
      markdownTotalCell,
      verifiedTotalCell,
      detailCell('')
    );
    tfoot.append(footRow);
    table.append(tfoot);
    section.append(table);

    function refresh() {
      const plannedTotal = block.rows.reduce(
        (sum, entry) => sum + rowPlannedQty(entry),
        0
      );
      const buffers = block.rows.map(rowBufferQty);
      const markdowns = block.rows.map(rowMarkdownQty);
      const allKnown = buffers.every((value) => value !== null);
      const bufferTotal = buffers.reduce(
        (sum, value) => sum + (Number(value) || 0),
        0
      );
      const markdownTotal = markdowns.reduce(
        (sum, value) => sum + (Number(value) || 0),
        0
      );
      const verifiedTotal = block.rows.reduce(
        (sum, entry) => sum + (rowVerifiedQty(entry) || 0),
        0
      );

      planTotalCell.textContent = formatNumber(plannedTotal);
      bufferTotalCell.textContent = allKnown
        ? formatNumber(bufferTotal)
        : '—';
      markdownTotalCell.textContent = allKnown
        ? formatNumber(markdownTotal)
        : '—';
      verifiedTotalCell.textContent = isAudited()
        ? formatNumber(verifiedTotal)
        : '—';

      rowRecords.forEach((record) => {
        const { tr, item, supplier } = record;
        if (rowNeedsAttention(item, supplier)) {
          tr.classList.add('is-attention');
        } else {
          tr.classList.remove('is-attention');
        }
      });
    }

    // Панель быстрого подтверждения для партии, которая ещё ждёт решения
    // сотрудника. Если все места хранения партии — «По плану», возврат уже
    // подтверждён автоматически: блок не показываем.
    if (
      !editable &&
      block.batchId &&
      shouldShowBatchQuickPanel(block.rows, block.meta)
    ) {
      const quick = createEl('div', 'movement-block-quick');
      quick.append(batchActions(block.meta, block.batchId));
      section.append(quick);
    }

    refresh();
    return section;
  }

  async function confirmBatch(batchId, mode, qty, button, comment) {
    if (!state.movement) return;
    if (button) button.disabled = true;
    try {
      const response = await fetch(
        `/api/cabinet/movements/${encodeURIComponent(
          state.movement.id
        )}/batches/${encodeURIComponent(batchId)}/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            ...(mode === 'custom' ? { qty } : {}),
            comment: typeof comment === 'string' ? comment.trim() : '',
            employee_name: cabinetEmployee(),
          }),
        }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          data && data.error ? data.error : `Ошибка: ${response.status}`
        );
      }

      notifyToast(
        `Партия № ${batchId}: ${formatNumber(data.qty_counted)} шт., ` +
          'ожидает отправки поставщику'
      );
      await load(state.movement.id);
      if (typeof window.refresh === 'function') {
        await Promise.resolve(window.refresh());
      }
    } catch (error) {
      notifyError(error.message || 'Не удалось подтвердить партию');
      if (button) button.disabled = false;
    }
  }

  function buildFocusedItems() {
    if (!state.focus) return null;
    const matched = [];
    state.items.forEach((item) => {
      const filtered = filterItemForFocus(item, state.focus);
      if (filtered) matched.push(filtered);
    });
    return matched.length ? matched : null;
  }

  function updateFocusBar(matchedItems) {
    // Кнопка живёт в нижней панели рядом с иконками документов.
    const button = q('movement-focus-toggle');
    if (!button) return;

    const hasFocus = Boolean(state.focus) && Boolean(matchedItems);
    button.hidden = !hasFocus;
    if (!hasFocus) return;

    if (!state.showAllInFocus) {
      button.textContent = 'Показать все задание на перемещение';
      button.dataset.mode = 'all';
    } else {
      button.textContent = 'Вернуться к выбранной позиции';
      button.dataset.mode = 'focus';
    }
  }

  function renderItems() {
    const body = q('movement-detail-body');
    body.replaceChildren();

    if (!state.items.length) {
      updateFocusBar(null);
      body.append(createEl('p', 'empty', 'В задании нет позиций'));
      return;
    }

    const editable = Boolean(
      state.editMode && state.movement && state.movement.status === 'pending'
    );

    // Фильтр по партии включаем только для завершённого задания (просмотр
    // результатов). Пока идёт подсчёт, документ открывается целиком.
    const canFocus = Boolean(
      state.movement && state.movement.status === 'completed'
    );
    const matchedFocusItems =
      canFocus && state.focus ? buildFocusedItems() : null;
    const focusMode = Boolean(matchedFocusItems) && !state.showAllInFocus;
    updateFocusBar(matchedFocusItems);

    const visibleItems = focusMode ? matchedFocusItems : state.items;
    // Карточки партий сортируем так, чтобы расхождения и замечания
    // ИИ-контролёра оказались наверху. Сортировка стабильная.
    const blocks = buildMovementBlocks(visibleItems).sort(
      (left, right) =>
        Number(right.needsAttention) - Number(left.needsAttention)
    );

    blocks.forEach((block) => {
      body.append(renderMovementBlock(block, editable));
    });
  }

  function renderAi(movement) {
    const text = q('movement-ai-text');
    const box = q('movement-ai');
    box.classList.remove('is-discrepancy', 'is-empty');

    if (movement.ai_summary) {
      text.textContent = movement.ai_summary;
      if (movement.has_discrepancies) box.classList.add('is-discrepancy');
    } else if (movement.status === 'pending') {
      text.textContent =
        'Проверка ИИ-агентом выполнится после завершения подсчёта.';
      box.classList.add('is-empty');
    } else if (movement.completed_manually) {
      text.textContent =
        'Подсчёт выполнен вручную — проверка ИИ-контролёром не проводилась.';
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

    // Ссылка доступна и в завершённом задании: ею можно поделиться
    // результатами проверки.
    copy.hidden = !movement.link_url;
    recheck.hidden = !(
      movement.status === 'completed' &&
      !movement.audited &&
      !movement.completed_manually
    );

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
    // Блоки партий используют статусы и остатки, поэтому при повторном
    // рендере внутри карточки сохраняем уже загруженные данные.
    state.batches = data.batches || state.batches || [];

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

  function open(id, focus) {
    state.activeId = id;
    state.focus = normalizeFocus(focus);
    state.showAllInFocus = false;
    state.editMode = false;

    q('movement-drawer-backdrop').hidden = false;
    q('movement-drawer').hidden = false;
    q('movement-drawer-number').textContent = '…';
    q('movement-drawer-created').textContent = '';
    q('movement-drawer-status').hidden = true;
    q('movement-detail-body').replaceChildren();
    q('movement-ai-text').textContent = 'Загрузка…';
    const focusToggle = q('movement-focus-toggle');
    if (focusToggle) focusToggle.hidden = true;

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
    state.focus = null;
    state.showAllInFocus = false;
    state.movement = null;
    state.items = [];
    state.batches = [];
    state.editMode = false;
  }

  function toggleFocus() {
    if (
      !state.focus ||
      !state.movement ||
      state.movement.status !== 'completed'
    ) {
      return;
    }
    if (!state.showAllInFocus) {
      state.showAllInFocus = true;
      renderItems();
      return;
    }

    state.showAllInFocus = false;
    if (state.editMode) {
      // Возврат фильтра во время ввода результатов закрывает редактирование,
      // чтобы фильтр не скрывал позиции, которые нужно заполнить.
      cancelEdit();
      return;
    }
    renderItems();
  }

  function startEdit() {
    if (!state.movement || state.movement.status !== 'pending') return;
    state.editMode = true;
    // Редактировать нужно всё задание, поэтому фильтр по партии снимаем.
    state.showAllInFocus = true;
    render({
      movement: state.movement,
      items: state.items,
      batches: state.batches,
    });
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

  // Перед отправкой заново читаем значения из полей карточки, чтобы на
  // сервер гарантированно ушли все введённые факты и комментарии.
  function parseQtyInput(input) {
    if (!input) return null;
    const raw = String(input.value).trim();
    if (raw === '') return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : null;
  }

  // Перед отправкой на сервер переносим значения из полей карточки в state,
  // чтобы ушли все введённые факты и комментарии по каждому месту хранения.
  function syncInputsIntoState() {
    document
      .querySelectorAll('#movement-detail-body .movement-block')
      .forEach((blockEl) => {
        blockEl.querySelectorAll('tbody tr').forEach((row) => {
          const itemId = row.dataset.itemId;
          const item = state.items.find(
            (entry) => String(entry.item_id) === String(itemId)
          );
          if (!item) return;

          const bufferInput = row.querySelector('.movement-buffer-input');
          const markdownInput = row.querySelector('.movement-markdown-input');
          const area = row.querySelector('.movement-comment-input');
          const supplierItemId = row.dataset.supplierItemId;

          const line = supplierItemId
            ? itemSuppliers(item).find(
                (entry) =>
                  String(entry.supplier_item_id) === String(supplierItemId)
              )
            : item;
          if (!line) return;

          if (bufferInput) line.fact_buffer_qty = parseQtyInput(bufferInput);
          if (markdownInput) {
            line.fact_markdown_qty = parseQtyInput(markdownInput);
          }
          if (area) line.comment = area.value;
        });
      });

    state.items.forEach((item) => {
      if (itemSuppliers(item).length) item.actual_qty = supplierActualQty(item);
    });
  }

  // Итоговое количество к возврату, которое сотрудник уточнил в карточках с
  // расхождением, отправляем вместе с завершением подсчёта.
  // Проверка строки задания: два факта заполнены; любое расхождение с планом
  // (и излишек, и недостача) и уценка (У-01 > 0) требуют комментария склада.
  function lineValidationError(line, label) {
    const buffer = Number(line.fact_buffer_qty);
    const markdown = Number(line.fact_markdown_qty);
    if (!Number.isInteger(buffer) || buffer < 0) {
      return `Заполните факт Б-02: ${label}`;
    }
    if (!Number.isInteger(markdown) || markdown < 0) {
      return `Заполните факт У-01: ${label}`;
    }
    const planned = Number(line.planned_qty || 0);
    const mismatch = buffer + markdown !== planned;
    if (
      (mismatch || markdown > 0) &&
      !String(line.comment || '').trim()
    ) {
      return `Заполните комментарий склада: ${label}`;
    }
    return null;
  }

  async function complete() {
    if (!state.movement) return;
    syncInputsIntoState();
    for (const item of state.items) {
      const suppliers = itemSuppliers(item);
      const lines = suppliers.length ? suppliers : [item];
      for (const line of lines) {
        const label = suppliers.length
          ? `${item.name} — ${line.name}`
          : item.name;
        const error = lineValidationError(line, label);
        if (error) {
          notifyError(error);
          return;
        }
      }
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
              if (suppliers.length) {
                return {
                  item_id: item.item_id,
                  fact_buffer_qty: suppliers.reduce(
                    (sum, supplier) =>
                      sum + (Number(supplier.fact_buffer_qty) || 0),
                    0
                  ),
                  fact_markdown_qty: suppliers.reduce(
                    (sum, supplier) =>
                      sum + (Number(supplier.fact_markdown_qty) || 0),
                    0
                  ),
                  comment: item.comment || '',
                  suppliers: suppliers.map((supplier) => ({
                    supplier_item_id: supplier.supplier_item_id,
                    fact_buffer_qty: Number(supplier.fact_buffer_qty) || 0,
                    fact_markdown_qty: Number(supplier.fact_markdown_qty) || 0,
                    comment: supplier.comment || '',
                  })),
                };
              }
              return {
                item_id: item.item_id,
                fact_buffer_qty: Number(item.fact_buffer_qty) || 0,
                fact_markdown_qty: Number(item.fact_markdown_qty) || 0,
                comment: item.comment || '',
                suppliers: [],
              };
            }),
            employee_name: cabinetEmployee(),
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
        await Promise.resolve(window.refresh());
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

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      rowIsPlanClean,
      rowNeedsAttention,
      itemNeedsAttention,
      blockAllPlanClean,
      shouldShowBatchQuickPanel,
    };
  }

  if (typeof window !== 'undefined') {
    window.openMovementDrawer = open;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
      if (!q('movement-drawer')) return;
      q('movement-drawer-close').addEventListener('click', close);
      q('movement-drawer-backdrop').addEventListener('click', close);
      q('movement-start-edit').addEventListener('click', startEdit);
      q('movement-cancel-edit').addEventListener('click', cancelEdit);
      q('movement-complete').addEventListener('click', complete);
      q('movement-recheck').addEventListener('click', recheck);
      q('movement-focus-toggle').addEventListener('click', toggleFocus);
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
  }
})();
