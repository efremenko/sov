// Единая подсказка для причин отказа и причин изменения количества.
// Работает по делегированию: любой элемент с data-tooltip показывает
// текст из атрибута (строки разделяются переводом строки).
(function () {
  let tooltip = null;

  function ensureTooltip() {
    if (tooltip) return tooltip;

    tooltip = document.createElement('div');
    tooltip.className = 'status-tooltip';
    tooltip.id = 'status-tooltip';
    tooltip.hidden = true;
    document.body.append(tooltip);
    return tooltip;
  }

  function show(target) {
    const text = target && target.dataset ? target.dataset.tooltip : '';
    if (!text) return;

    const tip = ensureTooltip();
    tip.replaceChildren();
    text.split('\n').forEach((line) => {
      const row = document.createElement('span');
      row.className = 'status-tooltip-line';
      row.textContent = line;
      tip.append(row);
    });

    tip.hidden = false;
    tip.style.left = '0px';
    tip.style.top = '0px';

    const rect = target.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8)
    );
    const top = rect.top - height - 8;

    tip.style.left = `${left}px`;
    tip.style.top = `${top > 8 ? top : rect.bottom + 8}px`;
  }

  function hide() {
    if (tooltip) tooltip.hidden = true;
  }

  document.addEventListener('mouseover', (event) => {
    const target = event.target.closest('[data-tooltip]');
    if (target) show(target);
  });

  document.addEventListener('mouseout', (event) => {
    const target = event.target.closest('[data-tooltip]');
    if (!target) return;
    const next = event.relatedTarget;
    if (next && target.contains(next)) return;
    hide();
  });

  document.addEventListener('focusin', (event) => {
    const target = event.target.closest('[data-tooltip]');
    if (target) show(target);
  });

  document.addEventListener('focusout', (event) => {
    if (event.target.closest('[data-tooltip]')) hide();
  });

  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);

  window.StatusTooltip = { show, hide };
})();
