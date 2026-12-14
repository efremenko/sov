// Ссылка на соглашение о возврате (СОВ): иконка документа и подпись.
// Используется в таблицах и Drawer на дашборде, у поставщика и в кабинете.
(function () {
  const PDF_ICON =
    '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<path d="M4 1.5h5l3 3v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" ' +
    'fill="none" stroke="currentColor" stroke-width="1.2"/>' +
    '<path d="M9 1.5v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
    '</svg>';

  const dateFormat = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  function formatDate(value) {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
  }

  function inlinePdfUrl(url) {
    if (!url) return '';
    const parsed = new URL(url, window.location.origin);
    parsed.searchParams.set('disposition', 'inline');
    return parsed.pathname + parsed.search;
  }

  function fillAgreementBadge(link, url, number, date) {
    if (!link) return;
    if (!url || !number) {
      link.hidden = true;
      link.removeAttribute('href');
      link.removeAttribute('data-tooltip');
      link.replaceChildren();
      return;
    }

    const dateText = formatDate(date);
    const title = `Соглашение о возврате № ${number}` +
      (dateText ? ` от ${dateText}` : '');

    link.hidden = false;
    link.href = inlinePdfUrl(url);
    link.target = '_blank';
    link.rel = 'noopener';
    link.dataset.tooltip = title;
    link.setAttribute('aria-label', `Открыть ${title.toLowerCase()}`);

    const icon = document.createElement('span');
    icon.className = 'agreement-badge-icon';
    icon.innerHTML = PDF_ICON;

    const label = document.createElement('span');
    label.textContent = 'СОВ';

    link.replaceChildren(icon, label);
  }

  function createAgreementBadge(url, number, date) {
    const link = document.createElement('a');
    link.className = 'agreement-badge';
    fillAgreementBadge(link, url, number, date);
    return link.hidden ? null : link;
  }

  window.inlinePdfUrl = inlinePdfUrl;
  window.fillAgreementBadge = fillAgreementBadge;
  window.createAgreementBadge = createAgreementBadge;
})();
