const { Decimal, dec, lineNet, amountToWordsRu } = require('./money-ru');
const { effectiveQty } = require('./agreement-rules');

// Расчёт соглашения о возврате: суммы указываются без НДС — в модели налог
// отсутствует (см. 013_supplier_returns.sql).
function buildAgreementCalculation(items) {
  const stores = new Map();
  const skus = new Set();

  let totalQty = 0;
  let totalNet = new Decimal(0);

  for (const item of items) {
    const qty = effectiveQty(item);
    if (qty <= 0) continue;

    const net = lineNet(qty, item.unit_price);

    const storeId = Number(item.facility_id);
    if (!stores.has(storeId)) {
      stores.set(storeId, {
        id: storeId,
        code: item.facility_code,
        name: item.facility_name,
        address: item.facility_address,
        city: item.facility_city || item.city,
        items: [],
        totalQty: 0,
        totalNet: new Decimal(0),
      });
    }

    const store = stores.get(storeId);
    const line = {
      id: Number(item.id),
      requestId: Number(item.request_id),
      requestNumber: item.request_number,
      lineNo: Number(item.line_no),
      sku: item.sku,
      article: item.supplier_article || '',
      barcode: item.supplier_barcode || item.barcode || '',
      productName: item.product_name,
      invoiceNumber: item.invoice_number || '',
      supplyNumber: item.supply_number || '',
      supplyDate: item.supply_date || null,
      qty,
      requestedQty: Number(item.qty) || 0,
      qtyChangeComment: item.qty_change_comment || '',
      unitPrice: dec(item.unit_price),
      net,
    };

    store.items.push(line);
    store.totalQty += qty;
    store.totalNet = store.totalNet.plus(net);

    totalQty += qty;
    totalNet = totalNet.plus(net);
    skus.add(item.sku);
  }

  const storeList = [...stores.values()]
    .map((store) => ({
      ...store,
      items: store.items.sort((a, b) => {
        const requestCompare = String(a.requestNumber).localeCompare(
          String(b.requestNumber),
          'ru'
        );
        return requestCompare || a.lineNo - b.lineNo;
      }),
    }))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), 'ru'));

  return {
    stores: storeList,
    totals: {
      totalSku: skus.size,
      totalQty,
      totalNet,
      amountInWords: amountToWordsRu(totalNet),
    },
  };
}

module.exports = { buildAgreementCalculation };
