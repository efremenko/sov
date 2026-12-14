#!/usr/bin/env node
const { Pool } = require('pg');
const { runAgreements } = require('../lib/agreement-runner');

async function main() {
  const pool = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL })
    : new Pool();

  const dryRun = process.argv.includes('--dry-run');

  try {
    const summary = await runAgreements({
      pool,
      dryRun,
      logger: console,
    });
    if (!summary.skipped && summary.failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('[agreements] фатальная ошибка:', error);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
}

main();
