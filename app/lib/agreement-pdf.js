const PDFDocument = require('pdfkit');
const path = require('path');

const FONT_SANS = path.join(__dirname, '..', 'assets', 'fonts', 'PT_Sans-Web-Regular.ttf');
const FONT_SANS_BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'PT_Sans-Web-Bold.ttf');
const FONT_SERIF = path.join(__dirname, '..', 'assets', 'fonts', 'PT_Serif-Web-Regular.ttf');
const FONT_SERIF_BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'PT_Serif-Web-Bold.ttf');

const MARGIN = 48;
const BLANK = '______________________';
const SHORT_BLANK = '____________';
const MONEY_FORMAT = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const METHOD_LABELS = {
  store: 'магазин',
  rc: 'РЦ',
  sc: 'СЦ',
};

function formatMoney(value) {
  const number = Number(value);
  return Number.isFinite(number) ? MONEY_FORMAT.format(number) : '0,00';
}

function formatShortDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : SHORT_DATE_FORMAT.format(date);
}

// Дата в формате шаблона: «13» декабря 2026 г.
function formatDocumentDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '«__» ______________ 20__ г.';
  const day = String(date.getDate()).padStart(2, '0');
  const month = MONTHS_GENITIVE[date.getMonth()];
  return `«${day}» ${month} ${date.getFullYear()} г.`;
}

function buildAgreementPdf(data) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: MARGIN,
      bufferPages: true,
      info: {
        Title: `Дополнительное соглашение о возврате товара № ${data.number}`,
        Author: '',
        Subject: '',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    doc.registerFont('Sans', FONT_SANS);
    doc.registerFont('Sans-Bold', FONT_SANS_BOLD);
    doc.registerFont('Serif', FONT_SERIF);
    doc.registerFont('Serif-Bold', FONT_SERIF_BOLD);

    const left = doc.page.margins.left;
    const contentWidth = doc.page.width - left - doc.page.margins.right;
    const pageBottom = doc.page.height - doc.page.margins.bottom - 18;
    const borderColor = '#d6e1d5';
    const ink = '#1d2a22';
    const accent = '#143d25';
    let y = doc.page.margins.top;

    // -----------------------------------------------------------------------
    // Раскладка спецификации (таблица товаров)
    // -----------------------------------------------------------------------
    const columns = [
      { key: 'index', label: '№', width: 30, align: 'center' },
      { key: 'article', label: 'Артикул поставщика', width: 100 },
      { key: 'barcode', label: 'Штрихкод (EAN-13)', width: 100 },
      { key: 'product', label: 'Наименование товара', width: 195 },
      { key: 'basis', label: 'Документ поставки (УПД/СФ и дата)', width: 122 },
      { key: 'unit', label: 'Ед. изм', width: 42, align: 'center' },
      { key: 'qty', label: 'Кол-во к возврату', width: 60, align: 'right' },
      { key: 'net', label: 'Сумма к возврату, руб.', width: 96, align: 'right' },
    ];
    const tableWidth = columns.reduce((acc, column) => acc + column.width, 0);
    const startX = left + Math.max(0, (contentWidth - tableWidth) / 2);
    const columnX = {};
    let cursorX = startX;
    for (const column of columns) {
      columnX[column.key] = cursorX;
      cursorX += column.width;
    }

    // -----------------------------------------------------------------------
    // Раскладка итоговой таблицы
    // -----------------------------------------------------------------------
    const totalsColumns = [
      { key: 'store', label: 'Магазин-инициатор', width: 320 },
      { key: 'positions', label: 'Позиций, шт.', width: 120, align: 'right' },
      { key: 'qty', label: 'Количество, шт.', width: 130, align: 'right' },
      { key: 'cost', label: 'Стоимость, руб.', width: 175, align: 'right' },
    ];
    const totalsWidth = totalsColumns.reduce((acc, column) => acc + column.width, 0);
    const totalsX = {};
    let totalsCursor = left;
    for (const column of totalsColumns) {
      totalsX[column.key] = totalsCursor;
      totalsCursor += column.width;
    }

    const headerHeight = 26;

    const contentText = (value) => value || '—';

    const ensureSpace = (height) => {
      if (y + height > pageBottom) newPage();
    };

    const newPage = () => {
      doc.addPage({ size: 'A4', layout: 'landscape', margin: MARGIN });
      y = doc.page.margins.top;
    };

    const rule = (gap = 10) => {
      doc
        .moveTo(left, y)
        .lineTo(left + contentWidth, y)
        .lineWidth(0.8)
        .strokeColor(borderColor)
        .stroke();
      y += gap;
    };

    const sectionTitle = (title, reserve = 0) => {
      ensureSpace(Math.max(26, reserve));
      doc.font('Serif-Bold').fontSize(11).fillColor(accent);
      doc.text(title, left, y, { width: contentWidth });
      y += 16;
    };

    const paragraph = (text, options = {}) => {
      const {
        font = 'Serif',
        size = 9.8,
        lineGap = 1.6,
        align = 'justify',
        gap = 8,
        indent = 0,
      } = options;
      const width = contentWidth - indent;
      doc.font(font).fontSize(size);
      const height = doc.heightOfString(text, { width, lineGap });
      ensureSpace(height + gap);
      doc.fillColor(ink).text(text, left + indent, y, { width, lineGap, align });
      y += height + gap;
    };

    // Нумерованный пункт: жирный номер, обычный текст с отступом.
    const clause = (number, text, gap = 8) => {
      const indent = 34;
      const width = contentWidth - indent;
      doc.font('Serif').fontSize(9.8);
      const textHeight = doc.heightOfString(text, { width, lineGap: 1.6 });
      const numHeight = doc.heightOfString(`${number} `, {
        width: indent - 4,
        lineGap: 1.6,
      });
      const height = Math.max(textHeight, numHeight);
      ensureSpace(height + gap);
      doc.font('Serif-Bold').fontSize(9.8).fillColor(accent);
      doc.text(number, left, y, { width: indent - 4, lineBreak: false });
      doc.font('Serif').fontSize(9.8).fillColor(ink);
      doc.text(text, left + indent, y, { width, lineGap: 1.6, align: 'justify' });
      y += height + gap;
    };

    // -----------------------------------------------------------------------
    // Шапка документа
    // -----------------------------------------------------------------------
    const drawTitle = () => {
      doc.font('Serif-Bold').fontSize(15).fillColor(accent);
      doc.text(
        `ДОПОЛНИТЕЛЬНОЕ СОГЛАШЕНИЕ № ${data.number}`,
        left,
        y,
        { width: contentWidth, align: 'center' }
      );
      y += 20;

      doc.font('Serif').fontSize(10).fillColor(ink);
      doc.text(
        `к Договору поставки № ${SHORT_BLANK} от «__» ______________ 20__ г.`,
        left,
        y,
        { width: contentWidth, align: 'center' }
      );
      y += 15;

      doc.font('Serif-Bold').fontSize(11.5).fillColor(accent);
      doc.text('о возврате товара надлежащего качества', left, y, {
        width: contentWidth,
        align: 'center',
      });
      y += 20;
      rule(12);
    };

    const drawCityDate = () => {
      ensureSpace(20);
      doc.font('Serif').fontSize(10.5).fillColor(ink);
      doc.text(`г. ${SHORT_BLANK}`, left, y, {
        width: contentWidth / 2,
        align: 'left',
      });
      doc.text(formatDocumentDate(data.agreementDate), left + contentWidth / 2, y, {
        width: contentWidth / 2,
        align: 'right',
      });
      y += 20;
    };

    const drawPreamble = () => {
      const text =
        `${SHORT_BLANK}, именуемое в дальнейшем «Поставщик», в лице ` +
        `${BLANK}, действующего на основании ${SHORT_BLANK}, с одной стороны, и ` +
        `${SHORT_BLANK}, именуемое в дальнейшем «Покупатель», в лице ` +
        `${SHORT_BLANK}, действующего на основании ${SHORT_BLANK}, ` +
        `с другой стороны, вместе именуемые «Стороны», заключили настоящее ` +
        `Соглашение о нижеследующем:`;
      paragraph(text, { gap: 12 });
    };

    // -----------------------------------------------------------------------
    // Таблица спецификации
    // -----------------------------------------------------------------------
    const drawTableHeader = () => {
      doc
        .rect(startX, y, tableWidth, headerHeight)
        .fillAndStroke('#e9f3e3', borderColor);
      doc.font('Sans-Bold').fontSize(6.8).fillColor('#405a48');
      for (const column of columns) {
        doc.text(column.label, columnX[column.key] + 3, y + 6, {
          width: column.width - 6,
          height: headerHeight - 8,
          align: column.align || 'left',
          lineGap: -1,
        });
      }
      y += headerHeight;
    };

    const rowHeight = (line) => {
      const productWidth = columns[3].width - 6;
      const nameHeight = doc
        .font('Sans')
        .fontSize(7.6)
        .heightOfString(line.productName, { width: productWidth, lineGap: -0.5 });
      return Math.max(21, nameHeight + 13);
    };

    const drawLineRow = (line, index, rowY, height) => {
      if (index % 2 === 1) {
        doc.rect(startX, rowY, tableWidth, height).fill('#fbfdf9');
      }
      doc
        .rect(startX, rowY, tableWidth, height)
        .lineWidth(0.45)
        .strokeColor(borderColor)
        .stroke();
      for (let i = 1; i < columns.length; i += 1) {
        const x = columnX[columns[i].key];
        doc
          .moveTo(x, rowY)
          .lineTo(x, rowY + height)
          .lineWidth(0.35)
          .strokeColor(borderColor)
          .stroke();
      }

      const middle = rowY + height / 2;

      doc.font('Sans').fontSize(7.2).fillColor(ink);
      doc.text(`${index}`, columnX.index + 3, middle - 4, {
        width: columns[0].width - 6,
        align: 'center',
        lineBreak: false,
      });

      // Артикул поставщика. Внутренний SKU в печатную форму не выводим.
      doc.font('Sans-Bold').fontSize(7.2).fillColor(ink);
      doc.text(line.article || line.sku || '—', columnX.article + 3, middle - 4, {
        width: columns[1].width - 6,
        lineBreak: false,
        ellipsis: true,
      });

      doc.font('Sans').fontSize(7.2).fillColor('#5d6f63');
      doc.text(line.barcode || '—', columnX.barcode + 3, middle - 4, {
        width: columns[2].width - 6,
        lineBreak: false,
        ellipsis: true,
      });

      doc.font('Sans').fontSize(7.6).fillColor(ink);
      doc.text(line.productName, columnX.product + 3, rowY + 4, {
        width: columns[3].width - 6,
        lineGap: -0.5,
      });

      // Документ поставки: номер УПД/СФ и дата — двумя строками.
      doc.font('Sans-Bold').fontSize(7.2).fillColor(ink);
      doc.text(contentText(line.invoiceNumber || line.supplyNumber), columnX.basis + 3, rowY + 4, {
        width: columns[4].width - 6,
        lineBreak: false,
        ellipsis: true,
      });
      doc.font('Sans').fontSize(6.4).fillColor('#5d6f63');
      doc.text(
        line.supplyDate ? `от ${formatShortDate(line.supplyDate)}` : '',
        columnX.basis + 3,
        rowY + 14,
        {
          width: columns[4].width - 6,
          lineBreak: false,
          ellipsis: true,
        }
      );

      doc.font('Sans').fontSize(7.2).fillColor(ink);
      doc.text('шт', columnX.unit + 3, middle - 4, {
        width: columns[5].width - 6,
        align: 'center',
        lineBreak: false,
      });

      const numeric = [
        ['qty', String(line.qty)],
        ['net', formatMoney(line.net)],
      ];
      for (const [key, value] of numeric) {
        const column = columns.find((item) => item.key === key);
        doc.font('Sans').fontSize(7.4).fillColor(ink);
        doc.text(value, columnX[key] + 3, middle - 4, {
          width: column.width - 6,
          align: 'right',
          lineBreak: false,
        });
      }
    };

    const drawSubtotal = (store) => {
      ensureSpace(22);
      doc
        .rect(startX, y, tableWidth, 20)
        .fillAndStroke('#eef6e8', borderColor);
      doc.font('Sans-Bold').fontSize(7.3).fillColor(accent);
      doc.text(
        `Итого по магазину ${store.code}`,
        startX + 4,
        y + 6,
        { width: columnX.qty - startX - 8, lineBreak: false }
      );
      doc.text(String(store.totalQty), columnX.qty + 3, y + 6, {
        width: columns.find((c) => c.key === 'qty').width - 6,
        align: 'right',
        lineBreak: false,
      });
      doc.text(formatMoney(store.totalNet), columnX.net + 3, y + 6, {
        width: columns.find((c) => c.key === 'net').width - 6,
        align: 'right',
        lineBreak: false,
      });
      y += 20;
    };

    const drawStore = (store) => {
      ensureSpace(24 + headerHeight + 22);

      doc
        .roundedRect(startX, y, tableWidth, 22, 4)
        .fillAndStroke('#f4f8f1', '#dce7da');
      doc.font('Sans-Bold').fontSize(8.6).fillColor(accent);
      doc.text(
        `Магазин ${store.code} · ${store.address || store.name}`,
        startX + 8,
        y + 6,
        { width: tableWidth - 16, lineBreak: false, ellipsis: true }
      );
      y += 26;

      drawTableHeader();

      store.items.forEach((line, index) => {
        const height = rowHeight(line);
        if (y + height > pageBottom) {
          newPage();
          doc.font('Sans-Bold').fontSize(8).fillColor(accent);
          doc.text(`Магазин ${store.code} · продолжение`, left, y, {
            width: contentWidth,
          });
          y += 14;
          drawTableHeader();
        }
        drawLineRow(line, index + 1, y, height);
        y += height;
      });

      if (y + 22 > pageBottom) {
        newPage();
        doc.font('Sans-Bold').fontSize(8).fillColor(accent);
        doc.text(`Магазин ${store.code} · итог`, left, y, { width: contentWidth });
        y += 14;
        drawTableHeader();
      }
      drawSubtotal(store);
      y += 8;
    };

    // -----------------------------------------------------------------------
    // Итоговая таблица (по магазинам-инициаторам)
    // -----------------------------------------------------------------------
    const drawTotalsTable = () => {
      const stores = data.calculation.stores;
      const totals = data.calculation.totals;
      const rowH = 20;
      const totalPositions = stores.reduce(
        (acc, store) => acc + store.items.length,
        0
      );
      ensureSpace(22 + rowH * (stores.length + 1) + 46);

      doc
        .rect(left, y, totalsWidth, 22)
        .fillAndStroke('#e9f3e3', borderColor);
      doc.font('Sans-Bold').fontSize(7).fillColor('#405a48');
      for (const column of totalsColumns) {
        doc.text(column.label, totalsX[column.key] + 3, y + 6, {
          width: column.width - 6,
          align: column.align || 'left',
          lineBreak: false,
        });
      }
      y += 22;

      stores.forEach((store, index) => {
        if (index % 2 === 1) {
          doc.rect(left, y, totalsWidth, rowH).fill('#fbfdf9');
        }
        doc
          .rect(left, y, totalsWidth, rowH)
          .lineWidth(0.45)
          .strokeColor(borderColor)
          .stroke();
        for (let i = 1; i < totalsColumns.length; i += 1) {
          const x = totalsX[totalsColumns[i].key];
          doc
            .moveTo(x, y)
            .lineTo(x, y + rowH)
            .lineWidth(0.35)
            .strokeColor(borderColor)
            .stroke();
        }
        doc.font('Sans').fontSize(7.6).fillColor(ink);
        doc.text(`${store.code} · ${store.address || store.name}`, totalsX.store + 3, y + 5, {
          width: totalsColumns[0].width - 6,
          lineBreak: false,
          ellipsis: true,
        });
        doc.text(String(store.items.length), totalsX.positions + 3, y + 5, {
          width: totalsColumns[1].width - 6,
          align: 'right',
          lineBreak: false,
        });
        doc.text(String(store.totalQty), totalsX.qty + 3, y + 5, {
          width: totalsColumns[2].width - 6,
          align: 'right',
          lineBreak: false,
        });
        doc.text(formatMoney(store.totalNet), totalsX.cost + 3, y + 5, {
          width: totalsColumns[3].width - 6,
          align: 'right',
          lineBreak: false,
        });
        y += rowH;
      });

      doc
        .rect(left, y, totalsWidth, rowH)
        .fillAndStroke('#eef6e8', borderColor);
      for (let i = 1; i < totalsColumns.length; i += 1) {
        const x = totalsX[totalsColumns[i].key];
        doc
          .moveTo(x, y)
          .lineTo(x, y + rowH)
          .lineWidth(0.35)
          .strokeColor(borderColor)
          .stroke();
      }
      doc.font('Sans-Bold').fontSize(7.8).fillColor(accent);
      doc.text('Всего', totalsX.store + 3, y + 5, {
        width: totalsColumns[0].width - 6,
        lineBreak: false,
      });
      doc.text(String(totalPositions), totalsX.positions + 3, y + 5, {
        width: totalsColumns[1].width - 6,
        align: 'right',
        lineBreak: false,
      });
      doc.text(String(totals.totalQty), totalsX.qty + 3, y + 5, {
        width: totalsColumns[2].width - 6,
        align: 'right',
        lineBreak: false,
      });
      doc.text(formatMoney(totals.totalNet), totalsX.cost + 3, y + 5, {
        width: totalsColumns[3].width - 6,
        align: 'right',
        lineBreak: false,
      });
      y += rowH + 10;

      paragraph(
        `Общая стоимость возвращаемого Товара: ${formatMoney(totals.totalNet)} руб. ` +
        `(НДС не облагается).`,
        { gap: 4 }
      );
      paragraph(
        `Сумма прописью: ${totals.amountInWords}`,
        { font: 'Serif-Bold', gap: 10 }
      );
    };

    // -----------------------------------------------------------------------
    // Раздел 5: реквизиты и подписи
    // -----------------------------------------------------------------------
    const drawRequisites = () => {
      const gap = 24;
      const columnWidth = (contentWidth - gap) / 2;
      const rightX = left + columnWidth + gap;
      const lineH = 12.5;

      const supplierLines = [
        `ИНН/КПП: ${SHORT_BLANK} / ${SHORT_BLANK}`,
        `ОГРН: ${SHORT_BLANK}`,
        `Адрес: ${SHORT_BLANK}`,
        `Р/с: ${SHORT_BLANK}`,
        `Банк: ${SHORT_BLANK}`,
        `БИК: ${SHORT_BLANK}`,
        `К/с: ${SHORT_BLANK}`,
      ];

      const buyerLines = [
        `ИНН/КПП: ${SHORT_BLANK} / ${SHORT_BLANK}`,
        `ОГРН: ${SHORT_BLANK}`,
        `Адрес: ${SHORT_BLANK}`,
        `Р/с: ${SHORT_BLANK}`,
        `Банк: ${SHORT_BLANK}`,
        `БИК: ${SHORT_BLANK}`,
        `К/с: ${SHORT_BLANK}`,
      ];

      const rows = Math.max(supplierLines.length, buyerLines.length);
      ensureSpace(24 + 14 + rows * lineH + 46);

      doc.font('Serif-Bold').fontSize(9.5).fillColor(accent);
      doc.text('Поставщик', left, y, { width: columnWidth });
      doc.text('Покупатель', rightX, y, { width: columnWidth });
      y += 15;

      doc.font('Serif').fontSize(8.4).fillColor(ink);
      doc.text(`${SHORT_BLANK}`, left, y, { width: columnWidth, lineBreak: false, ellipsis: true });
      doc.text(`${SHORT_BLANK}`, rightX, y, { width: columnWidth, lineBreak: false, ellipsis: true });
      y += lineH + 2;

      supplierLines.forEach((line, index) => {
        doc.text(line, left, y + index * lineH, { width: columnWidth });
      });
      buyerLines.forEach((line, index) => {
        doc.text(line, rightX, y + index * lineH, { width: columnWidth });
      });
      y += rows * lineH + 12;

      doc.font('Serif').fontSize(8.6).fillColor(ink);
      doc.text(`${SHORT_BLANK}`, rightX, y, { width: columnWidth });
      y += lineH;
      doc.text(`${SHORT_BLANK} / ${SHORT_BLANK} /`, left, y, { width: columnWidth });
      doc.text(`${SHORT_BLANK} / ${SHORT_BLANK} /`, rightX, y, { width: columnWidth });
      y += lineH + 2;
      doc.font('Sans').fontSize(7.5).fillColor('#5d6f63');
      doc.text('М.П.', left, y, { width: columnWidth });
      doc.text('М.П.', rightX, y, { width: columnWidth });
      y += 18;
    };

    // -----------------------------------------------------------------------
    // Документ
    // -----------------------------------------------------------------------
    drawTitle();
    drawCityDate();
    drawPreamble();

    sectionTitle('1. ПРЕДМЕТ СОГЛАШЕНИЯ', 70);
    clause(
      '1.1.',
      `Стороны пришли к соглашению о возврате Покупателем и приемке ` +
      `Поставщиком Товара надлежащего качества, ранее поставленного по ` +
      `Договору поставки № ${SHORT_BLANK} от «__» ______________ 20__ г. ` +
      `по накладной/УПД № ${SHORT_BLANK} от «__» ______________ 20__ г.`
    );
    clause('1.2.', 'Перечень возвращаемого Товара:', 8);

    data.calculation.stores.forEach((store) => drawStore(store));

    drawTotalsTable();
    y += 4;

    sectionTitle('2. ПОРЯДОК ПЕРЕДАЧИ И ДОСТАВКИ ТОВАРА', 70);
    clause(
      '2.1.',
      `Возвращаемый Товар должен быть надлежащего качества, не бывшим в ` +
      `употреблении, с сохранением товарного вида, потребительских свойств, ` +
      `заводской упаковки, пломб, ярлыков и полной комплектности.`
    );
    const shippingPlace = `${data.shipping.address || data.shipping.name}`;
    clause(
      '2.2.',
      `Передача Товара осуществляется в срок до «__» ______________ 20__ г. ` +
      `по адресу склада Покупателя: ${shippingPlace}.`
    );
    clause(
      '2.3.',
      `Вывоз и доставку возвращаемого Товара организует и оплачивает ` +
      `Поставщик за свой счет.`
    );
    clause(
      '2.4.',
      `Право собственности на возвращаемый Товар и риск его случайной гибели ` +
      `переходят от Покупателя к Поставщику в момент подписания Сторонами ` +
      `передаточных документов на возврат Товара.`
    );

    sectionTitle('3. ДОКУМЕНТООБОРОТ И ПОРЯДОК РАСЧЕТОВ', 70);
    clause(
      '3.1.',
      `Документальное оформление возврата (формирование товарной накладной ` +
      `ТОРГ-12 / акта о возврате, а также корректировочного счета-фактуры или ` +
      `универсального корректировочного документа при работе с НДС) ` +
      `осуществляется Поставщиком в течение ${SHORT_BLANK} рабочих дней с ` +
      `даты фактической приемки Товара.`
    );
    clause(
      '3.2.',
      `Покупатель обязуется подписать и направить Поставщику свой экземпляр ` +
      `оформленных документов в течение ${SHORT_BLANK} рабочих дней с момента ` +
      `их получения.`
    );
    clause(
      '3.3.',
      `Поставщик возвращает Покупателю денежные средства за возвращенный ` +
      `Товар в размере ${formatMoney(data.calculation.totals.totalNet)} руб. ` +
      `в течение ${SHORT_BLANK} рабочих дней с даты подписания документов о ` +
      `приемке Товара путем перечисления на расчетный счет Покупателя, ` +
      `указанный в разделе 5 настоящего Соглашения.`
    );
    clause(
      '3.4.',
      `Обязательство Поставщика по возврату денежных средств считается ` +
      `исполненным с момента их списания с расчетного счета Поставщика.`
    );

    sectionTitle('4. ЗАКЛЮЧИТЕЛЬНЫЕ ПОЛОЖЕНИЯ', 70);
    clause(
      '4.1.',
      `Настоящее Соглашение вступает в силу с момента его подписания и ` +
      `является неотъемлемой частью Договора поставки № ${SHORT_BLANK} от ` +
      `«__» ______________ 20__ г.`
    );
    clause(
      '4.2.',
      `Во всем остальном, что не предусмотрено настоящим Соглашением, ` +
      `Стороны руководствуются условиями Договора поставки № ${SHORT_BLANK} ` +
      `от «__» ______________ 20__ г. и действующим законодательством РФ.`
    );
    clause(
      '4.3.',
      `Соглашение составлено в двух экземплярах, имеющих одинаковую ` +
      `юридическую силу, по одному для каждой из Сторон.`
    );

    sectionTitle('5. АДРЕСА, РЕКВИЗИТЫ И ПОДПИСИ СТОРОН', 230);
    drawRequisites();

    // -----------------------------------------------------------------------
    // Колонтитулы
    // -----------------------------------------------------------------------
    const range = doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index += 1) {
      doc.switchToPage(index);
      // Колонтитул печатаем ниже поля: временно убираем нижний отступ,
      // иначе pdfkit считает текст выходящим за поле и добавляет страницу.
      const bottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .font('Sans')
        .fontSize(7)
        .fillColor('#7b8c81')
        .text(
          `Дополнительное соглашение о возврате товара № ${data.number} · ` +
          `Стр. ${index - range.start + 1} из ${range.count}`,
          left,
          doc.page.height - 30,
          { width: contentWidth, align: 'center', lineBreak: false }
        );
      doc.page.margins.bottom = bottomMargin;
    }

    doc.end();
  });
}

module.exports = {
  buildAgreementPdf,
  formatMoney,
  formatShortDate,
  formatDocumentDate,
};
