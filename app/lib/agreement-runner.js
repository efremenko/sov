const fs = require('fs/promises');
const path = require('path');

const {
  agreementDateIso,
  buildAgreementNumber,
  groupEligible,
} = require('./agreement-rules');
const { buildAgreementCalculation } = require('./agreement-calc');
const { buildAgreementPdf } = require('./agreement-pdf');

const DEFAULT_AGREEMENTS_DIR = path.join(__dirname, '..', 'storage', 'agreements');

const CANDIDATE_QUERY = `
  SELECT
    i.id,
    i.request_id,
    i.line_no,
    i.qty,
    i.qty_approved,
    i.decision,
    i.qty_change_comment,
    i.unit_price::text AS unit_price,
    i.sku,
    i.supplier_article,
    i.product_name,
    r.number AS request_number,
    r.supplier_id,
    r.facility_id,
    r.shipping_facility_id,
    r.shipping_method,
    sup.name AS supplier_name,
    sup.inn AS supplier_inn,
    sup.contact_person AS supplier_contact_person,
    sup.phone AS supplier_phone,
    sup.email AS supplier_email,
    st.code AS facility_code,
    st.name AS facility_name,
    st.address AS facility_address,
    st.city AS facility_city,
    sf.code AS shipping_code,
    sf.name AS shipping_name,
    sf.address AS shipping_address,
    sf.city AS shipping_city,
    sp.number AS supply_number,
    sp.invoice_number,
    sp.received_at AS supply_date
  FROM supplier_return_request_item i
  JOIN supplier_return_request r ON r.id = i.request_id
  JOIN supplier sup ON sup.id = r.supplier_id
  JOIN facility st ON st.id = r.facility_id
  JOIN facility sf ON sf.id = r.shipping_facility_id
  LEFT JOIN stock_batch b ON b.id = i.batch_id
  LEFT JOIN supply_item si ON si.id = b.supply_item_id
  LEFT JOIN supply sp ON sp.id = si.supply_id
  WHERE i.decision = 'approved'
    AND i.agreement_id IS NULL
  ORDER BY
    r.supplier_id,
    r.shipping_facility_id,
    r.shipping_method,
    st.code,
    r.number,
    i.line_no
`;

function agreementsDir() {
  const dir = process.env.AGREEMENTS_DIR || DEFAULT_AGREEMENTS_DIR;
  return path.resolve(dir);
}

function supplierFromItem(item) {
  return {
    name: item.supplier_name,
    inn: item.supplier_inn,
    contact_person: item.supplier_contact_person,
    phone: item.supplier_phone,
    email: item.supplier_email,
  };
}

function shippingFromItem(item) {
  return {
    method: item.shipping_method,
    code: item.shipping_code,
    name: item.shipping_name,
    address: item.shipping_address,
    city: item.shipping_city,
  };
}

function buildDocumentData(group, items, number, dateIso) {
  const first = items[0];
  const calculation = buildAgreementCalculation(items);

  return {
    number,
    agreementDate: dateIso,
    supplier: supplierFromItem(first),
    shipping: shippingFromItem(first),
    calculation,
  };
}

async function lockEligibleItems(client, group) {
  const ids = group.items.map((item) => Number(item.id));
  const { rows } = await client.query(
    `SELECT id
     FROM supplier_return_request_item
     WHERE id = ANY($1::bigint[])
       AND agreement_id IS NULL
       AND decision = 'approved'
     FOR UPDATE`,
    [ids]
  );
  const locked = new Set(rows.map((row) => Number(row.id)));
  return group.items.filter((item) => locked.has(Number(item.id)));
}

async function createAgreementForGroup(pool, group, options) {
  const { now, logger, dryRun } = options;
  const client = await pool.connect();
  let filePath = null;

  try {
    await client.query('BEGIN');

    const items = await lockEligibleItems(client, group);
    if (!items.length) {
      await client.query('ROLLBACK');
      return { created: false, skipped: true, items: 0 };
    }

    const dateIso = agreementDateIso(now);
    const { rows: numberRows } = await client.query(
      `SELECT nextval('return_agreement_number_seq') AS value`
    );
    const number = buildAgreementNumber(numberRows[0].value);

    const document = buildDocumentData(group, items, number, dateIso);
    const totals = document.calculation.totals;

    if (dryRun) {
      await client.query('ROLLBACK');
      logger.log(
        `[agreements] dry-run: ${number} · поставщик ${document.supplier.name} · ` +
        `точка ${document.shipping.code} · позиций ${items.length} · ` +
        `${totals.totalQty} шт. · ${totals.totalNet.toFixed(2)} ₽`
      );
      return {
        created: false,
        dryRun: true,
        number,
        items: items.length,
        totals,
      };
    }

    const pdf = await buildAgreementPdf(document);

    const relativePath = path.posix.join(
      String(group.shipping_facility_id),
      `${number}.pdf`
    );
    const absolutePath = path.join(agreementsDir(), relativePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, pdf);
    filePath = absolutePath;

    const { rows: agreementRows } = await client.query(
      `INSERT INTO return_agreements
         (number, agreement_date, supplier_id, shipping_facility_id,
          shipping_method, total_sku, total_qty, total_net,
          amount_in_words, file_path)
       VALUES
         ($1, $2, $3, $4, $5, $6, $7, $8::numeric,
          $9, $10)
       RETURNING id`,
      [
        number,
        dateIso,
        group.supplier_id,
        group.shipping_facility_id,
        group.shipping_method,
        totals.totalSku,
        totals.totalQty,
        totals.totalNet.toFixed(2),
        totals.amountInWords,
        relativePath,
      ]
    );
    const agreementId = agreementRows[0].id;

    const update = await client.query(
      `UPDATE supplier_return_request_item
       SET agreement_id = $2
       WHERE id = ANY($1::bigint[])
         AND agreement_id IS NULL`,
      [items.map((item) => Number(item.id)), agreementId]
    );

    if (update.rowCount !== items.length) {
      throw new Error(
        `Не удалось привязать все позиции к соглашению: ` +
        `${update.rowCount} из ${items.length}`
      );
    }

    await client.query('COMMIT');

    logger.log(
      `[agreements] создано ${number}: поставщик ${document.supplier.name}, ` +
      `точка ${document.shipping.code}, магазинов ` +
      `${document.calculation.stores.length}, позиций ${items.length}, ` +
      `${totals.totalQty} шт., ${totals.totalNet.toFixed(2)} ₽`
    );

    return {
      created: true,
      number,
      id: agreementId,
      items: items.length,
      totals,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (filePath) {
      await fs.unlink(filePath).catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
}

async function runAgreements(options = {}) {
  const pool = options.pool;
  if (!pool) throw new Error('Не передан пул PostgreSQL');

  const logger = options.logger || console;
  const now = options.now || new Date();
  const dryRun = Boolean(options.dryRun);

  const lockClient = await pool.connect();
  let locked = false;
  try {
    const { rows } = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtext('sov:return-agreements')) AS locked"
    );
    locked = Boolean(rows[0] && rows[0].locked);
    if (!locked) {
      logger.log('[agreements] предыдущий запуск ещё выполняется, пропуск');
      return { groups: 0, created: 0, failed: 0, skipped: true };
    }

    const { rows: candidates } = await lockClient.query(CANDIDATE_QUERY);
    const groups = groupEligible(candidates);

    if (!groups.length) {
      logger.log('[agreements] нет позиций для формирования соглашений');
      return { groups: 0, created: 0, failed: 0, skipped: false };
    }

    logger.log(
      `[agreements] найдено групп: ${groups.length}, позиций: ` +
      `${groups.reduce((sum, group) => sum + group.items.length, 0)}`
    );

    if (dryRun) {
      for (const group of groups) {
        const first = group.items[0];
        const calculation = buildAgreementCalculation(group.items);
        logger.log(
          `[agreements] dry-run: поставщик ${first.supplier_name} · ` +
          `точка ${first.shipping_code} · магазинов ${calculation.stores.length} · ` +
          `позиций ${group.items.length} · ${calculation.totals.totalQty} шт. · ` +
          `${calculation.totals.totalNet.toFixed(2)} ₽`
        );
      }
      return {
        groups: groups.length,
        created: 0,
        failed: 0,
        dryRun: true,
      };
    }

    let created = 0;
    let failed = 0;

    for (const group of groups) {
      try {
        const result = await createAgreementForGroup(pool, group, {
          now,
          logger,
          dryRun,
        });
        if (result.created) created += 1;
      } catch (error) {
        failed += 1;
        const first = group.items[0];
        logger.error(
          `[agreements] ошибка группы ${first.supplier_name} / ` +
          `${first.shipping_code}: ${error.message}`,
          error
        );
      }
    }

    logger.log(
      `[agreements] завершено: создано ${created}, ошибок ${failed}`
    );

    return { groups: groups.length, created, failed };
  } finally {
    if (locked) {
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtext('sov:return-agreements'))")
        .catch(() => {});
    }
    lockClient.release();
  }
}

module.exports = {
  runAgreements,
  agreementsDir,
  CANDIDATE_QUERY,
};
