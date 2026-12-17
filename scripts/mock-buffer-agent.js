#!/usr/bin/env node
// Простой локальный мок внешнего ИИ-агента (n8n) для ручной проверки.
//
// Он принимает исходящее задание, выводит его в консоль и отправляет обратно
// callback с готовным «анализом»: позиции, где факт отличается от плана,
// помечаются недостачей и требуют ручной проверки, остальные — по плану.
//
// Запуск:
//   node scripts/mock-buffer-agent.js
//
// Переменные окружения:
//   MOCK_PORT        — порт мока (по умолчанию 4000);
//   APP_BASE_URL     — базовый URL приложения (по умолчанию http://localhost:3000);
//   BUFFER_AGENT_SECRET — секрет для заголовка X-Webhook-Secret.
//
// В .env кабинета при этом задайте:
//   BUFFER_AGENT_WEBHOOK_URL=http://host.docker.internal:4000/webhook/buffer-audit
//   (для запуска дашборда в Docker) или http://localhost:4000/webhook/buffer-audit.

const http = require('http');

const port = Number(process.env.MOCK_PORT || 4000);
const baseUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(
  /\/+$/,
  ''
);
const secret = process.env.BUFFER_AGENT_SECRET || '';
const callbackPath = '/api/integrations/buffer-audit/callback';

// Раскладка QWERTY → ЙЦУКЕН: мок «исправляет» комментарий, набранный
// латиницей, и возвращает расшифровку в decoded_comment.
const LATIN_TO_CYRILLIC = {
  q: 'й', w: 'ц', e: 'у', r: 'к', t: 'е', y: 'н', u: 'г', i: 'ш', o: 'щ',
  p: 'з', '[': 'х', ']': 'ъ', a: 'ф', s: 'ы', d: 'в', f: 'а', g: 'п', h: 'р',
  j: 'о', k: 'л', l: 'д', ';': 'ж', "'": 'э', z: 'я', x: 'ч', c: 'с', v: 'м',
  b: 'и', n: 'т', m: 'ь', ',': 'б', '.': 'ю',
};

function fixLayout(text) {
  return String(text).replace(/[A-Za-z[\]{};:'",.<>-]/g, (ch) => {
    const lower = ch.toLowerCase();
    const mapped = LATIN_TO_CYRILLIC[lower];
    if (!mapped) return ch;
    return ch === lower ? mapped : mapped.toUpperCase();
  });
}

function buildAnalysis(task) {
  const items = Array.isArray(task.items) ? task.items : [];
  let hasDiscrepancies = false;
  let requiresManualCheck = false;

  const itemsAnalysis = items.map((item) => {
    const planned = Number(item.planned_qty) || 0;
    const actual =
      (Number(item.fact_b02) || 0) + (Number(item.fact_u01) || 0);
    const mismatch = planned !== actual;

    if (mismatch) {
      hasDiscrepancies = true;
      requiresManualCheck = true;
    }

    const comment = String(item.comment || '');
    const decoded = /[A-Za-z]/.test(comment) ? fixLayout(comment) : null;

    return {
      item_id: item.item_id,
      sku: item.sku,
      verified_qty: actual,
      reason: mismatch ? 'shortage' : 'none',
      note: mismatch ? `В буфере ${actual} из ${planned}` : '',
      decoded_comment: decoded,
    };
  });

  const summary = hasDiscrepancies
    ? `Проверено позиций: ${items.length}. Есть расхождения: ` +
      itemsAnalysis.filter((i) => i.reason !== 'none').length + ' шт.'
    : `Проверено позиций: ${items.length}. Все позиции по плану.`;

  return {
    task_id: task.task_id,
    analysis: {
      has_discrepancies: hasDiscrepancies,
      requires_manual_check: requiresManualCheck,
      summary_for_mtz: summary,
      items_analysis: itemsAnalysis,
    },
  };
}

async function sendCallback(body) {
  if (typeof fetch !== 'function') {
    console.error('[mock] нужен Node 18+ (нет global fetch)');
    return;
  }

  try {
    const response = await fetch(`${baseUrl}${callbackPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Secret': secret,
      },
      body: JSON.stringify(body),
    });
    console.log(`[mock] callback -> ${response.status}`);
  } catch (error) {
    console.error(`[mock] не удалось отправить callback: ${error.message}`);
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }

  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    let task = null;
    try {
      task = JSON.parse(raw || '{}');
    } catch (error) {
      console.error('[mock] некорректный JSON');
      res.writeHead(400).end();
      return;
    }

    console.log(
      `[mock] задание ${task.task_number || task.task_id}: ` +
        `${(task.items || []).length} поз., магазин ${task.store_name || '—'}`
    );

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));

    // Отвечаем 200 сразу, анализ уходит отдельным callback-запросом.
    setTimeout(() => sendCallback(buildAnalysis(task)), 300);
  });
});

server.listen(port, () => {
  console.log(`[mock] ИИ-агент слушает http://localhost:${port}/webhook/buffer-audit`);
  console.log(`[mock] callback пойдёт на ${baseUrl}${callbackPath}`);
});
