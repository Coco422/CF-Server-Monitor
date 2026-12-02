#!/usr/bin/env node
/**
 * 守望（Shouwang）旧订阅 KV 导出文件 -> D1 SQL 转换与导入脚本
 *
 * 设计约束：
 * - 只读读取本地 KV 导出 JSON 文件，绝不修改或删除旧 KV。
 * - 默认仅生成幂等 SQL 文件并打印匿名对账表（不打印个人订阅名称/备注）。
 * - 显式传入 --execute --db <name> 时才调用 wrangler d1 execute；
 *   默认禁止写入线上主库 server-monitor-db（除非显式传入 --allow-prod）。
 *
 * 用法示例：
 *   node shouwang/scripts/import-kv-subs.mjs \
 *     --input ../shouwang-backup/kv-subs.json \
 *     --out-sql ../shouwang-backup/import-sw-subs.sql
 *
 *   node shouwang/scripts/import-kv-subs.mjs \
 *     --input ../shouwang-backup/kv-subs.json \
 *     --out-sql ../shouwang-backup/import-sw-subs.sql \
 *     --execute --db shouwang-preview-db --remote
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  convertAnySubscription,
  extractRawSubscriptionList,
  normalizeCurrency,
  normalizePrice
} from '../../src/shouwang/subs/v2Converter.js';
import { DEFAULT_SHOUWANG_TIMEZONE, normalizeCalendarDate } from '../../src/shouwang/subs/dates.js';

const PROD_DB_NAMES = new Set(['server-monitor-db', 'a3538268-d2fe-48f1-825e-fef0e7e24cae']);

export function sqlQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function buildMigrationSql(convertedRows, initDdl = '') {
  const lines = [];
  if (initDdl.trim()) {
    lines.push(initDdl.trim());
    lines.push('');
  }
  lines.push('-- Converted subscriptions (idempotent UPSERT)');
  for (const row of convertedRows) {
    const remindJson = JSON.stringify(Array.isArray(row.remind_days) ? row.remind_days : []);
    lines.push(
      `INSERT INTO sw_subscriptions (` +
      `id, name, category, price, currency, cycle_type, cycle_days, ` +
      `start_date, due_date, auto_renew, notes, remind_days, enabled, created_at, updated_at` +
      `) VALUES (` +
      `${sqlQuote(row.id)}, ${sqlQuote(row.name)}, ${sqlQuote(row.category)}, ` +
      `${sqlQuote(row.price)}, ${sqlQuote(row.currency)}, ${sqlQuote(row.cycle_type)}, ${sqlQuote(row.cycle_days)}, ` +
      `${sqlQuote(row.start_date)}, ${sqlQuote(row.due_date)}, ${row.auto_renew ? 1 : 0}, ` +
      `${sqlQuote(row.notes)}, ${sqlQuote(remindJson)}, ${row.enabled ? 1 : 0}, ` +
      `${sqlQuote(row.created_at)}, ${sqlQuote(row.updated_at)}` +
      `) ON CONFLICT(id) DO UPDATE SET ` +
      `name = excluded.name, category = excluded.category, price = excluded.price, ` +
      `currency = excluded.currency, cycle_type = excluded.cycle_type, cycle_days = excluded.cycle_days, ` +
      `start_date = excluded.start_date, due_date = excluded.due_date, auto_renew = excluded.auto_renew, ` +
      `notes = excluded.notes, remind_days = excluded.remind_days, enabled = excluded.enabled, ` +
      `updated_at = excluded.updated_at;`
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function convertKvPayload(payload, options = {}) {
  const timeZone = options.timeZone || DEFAULT_SHOUWANG_TIMEZONE;
  const nowMs = options.nowMs ?? Date.now();
  const rawList = extractRawSubscriptionList(payload);

  const converted = [];
  const reconciliation = [];
  const errors = [];
  const sourceTotalsByCurrency = {};
  const convertedTotalsByCurrency = {};

  rawList.forEach((raw, index) => {
    try {
      const row = convertAnySubscription(raw, { timeZone, nowMs });
      converted.push(row);

      const srcDue = normalizeCalendarDate(raw.due_date ?? raw.expiryDate ?? raw.expire_date, timeZone);
      const srcPrice = normalizePrice(raw.price !== undefined ? raw.price : raw.amount);
      const srcCurrency = normalizeCurrency(raw.currency, 'CNY');

      if (srcPrice !== null) {
        sourceTotalsByCurrency[srcCurrency] = Math.round(((sourceTotalsByCurrency[srcCurrency] || 0) + srcPrice) * 100) / 100;
      }
      if (row.price !== null) {
        convertedTotalsByCurrency[row.currency] = Math.round(((convertedTotalsByCurrency[row.currency] || 0) + row.price) * 100) / 100;
      }

      reconciliation.push({
        seq: index + 1,
        id_suffix: row.id.slice(-6),
        due_date: row.due_date,
        due_match: srcDue === row.due_date,
        price: row.price,
        price_match: srcPrice === row.price,
        currency: row.currency,
        cycle: row.cycle_type === 'custom_days' ? `${row.cycle_days}d` : row.cycle_type,
        enabled: row.enabled === 1,
        auto_renew: row.auto_renew === 1
      });
    } catch (err) {
      errors.push({ seq: index + 1, error: err.message });
    }
  });

  return {
    source_count: rawList.length,
    converted_count: converted.length,
    error_count: errors.length,
    source_totals_by_currency: sourceTotalsByCurrency,
    converted_totals_by_currency: convertedTotalsByCurrency,
    reconciliation,
    converted,
    errors
  };
}

export function formatAnonymousReconciliation(report) {
  const lines = [
    `=== 订阅迁移对账表（匿名脱敏，不含订阅名称与备注）===`,
    `源条目数: ${report.source_count} | 转换成功: ${report.converted_count} | 失败: ${report.error_count}`,
    `源金额合计: ${JSON.stringify(report.source_totals_by_currency)}`,
    `目标金额合计: ${JSON.stringify(report.converted_totals_by_currency)}`,
    '',
    '| # | ID后6位 | 到期日 | 到期核对 | 价格 | 价格核对 | 币种 | 周期 | 启用 | 自动续费 |',
    '|---|---|---|---|---|---|---|---|---|---|'
  ];
  for (const row of report.reconciliation) {
    lines.push(
      `| ${row.seq} | ${row.id_suffix} | ${row.due_date} | ${row.due_match ? 'OK' : 'DIFF'} | ` +
      `${row.price === null ? '-' : row.price} | ${row.price_match ? 'OK' : 'DIFF'} | ` +
      `${row.currency} | ${row.cycle} | ${row.enabled ? 'Y' : 'N'} | ${row.auto_renew ? 'Y' : 'N'} |`
    );
  }
  if (report.errors.length > 0) {
    lines.push('', '失败条目：');
    for (const err of report.errors) {
      lines.push(`- #${err.seq}: ${err.error}`);
    }
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const args = {
    input: '',
    outSql: '',
    timezone: DEFAULT_SHOUWANG_TIMEZONE,
    execute: false,
    db: '',
    remote: false,
    local: false,
    config: '',
    allowProd: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--input') args.input = argv[++i] || '';
    else if (token === '--out-sql') args.outSql = argv[++i] || '';
    else if (token === '--timezone') args.timezone = argv[++i] || DEFAULT_SHOUWANG_TIMEZONE;
    else if (token === '--execute') args.execute = true;
    else if (token === '--db') args.db = argv[++i] || '';
    else if (token === '--remote') args.remote = true;
    else if (token === '--local') args.local = true;
    else if (token === '--config' || token === '-c') args.config = argv[++i] || '';
    else if (token === '--allow-prod') args.allowProd = true;
    else if (token === '--help' || token === '-h') args.help = true;
  }
  return args;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.input) {
    console.log(
      '用法: node shouwang/scripts/import-kv-subs.mjs --input <kv-export.json> [--out-sql <output.sql>] [--execute --db <db-name> --remote|--local] [-c wrangler.shouwang.toml]'
    );
    process.exit(args.help ? 0 : 1);
  }

  const inputPath = resolve(args.input);
  const rawJson = JSON.parse(readFileSync(inputPath, 'utf8'));
  const report = convertKvPayload(rawJson, { timeZone: args.timezone });

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const initSqlPath = resolve(__dirname, '../migrations/0001_init_subs.sql');
  const initDdl = readFileSync(initSqlPath, 'utf8');
  const sql = buildMigrationSql(report.converted, initDdl);

  console.log(formatAnonymousReconciliation(report));

  if (report.error_count > 0) {
    console.error(`\n存在 ${report.error_count} 条转换失败记录，请核查后重试。`);
    process.exit(1);
  }

  if (args.outSql) {
    const outPath = resolve(args.outSql);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, sql, 'utf8');
    console.log(`\n已写入 SQL 文件（请勿提交到仓库）: ${outPath}`);
  }

  if (args.execute) {
    if (!args.db) {
      console.error('使用 --execute 时必须指定 --db <database-name>');
      process.exit(1);
    }
    if (!args.outSql) {
      console.error('使用 --execute 时必须同时指定 --out-sql <output.sql>');
      process.exit(1);
    }
    if (PROD_DB_NAMES.has(args.db) && !args.allowProd) {
      console.error(`安全拦截：禁止向线上主库 ${args.db} 执行导入（如已获 Ray 明确切换授权，请追加 --allow-prod）。`);
      process.exit(2);
    }
    const wranglerArgs = ['wrangler', 'd1', 'execute', args.db, '--file', resolve(args.outSql)];
    if (args.remote) wranglerArgs.push('--remote', '--yes');
    else wranglerArgs.push('--local');
    if (args.config) wranglerArgs.push('-c', args.config);

    console.log(`\n执行命令: npx ${wranglerArgs.join(' ')}`);
    const res = spawnSync('npx', wranglerArgs, { stdio: 'inherit' });
    process.exit(res.status ?? 1);
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
