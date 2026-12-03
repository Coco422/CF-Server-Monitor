#!/usr/bin/env node
/**
 * 守望（Shouwang）旧订阅 KV config（Resend 邮件配置）-> 上游原生 SMTP 配置转换与导入脚本
 *
 * 设计约束：
 * - 只读读取本地 KV 导出的 config.json（绝不修改旧 KV，绝不在 stdout 打印密钥或邮箱明文）。
 * - 将旧 SubsTracker 的 RESEND_API_KEY / EMAIL_FROM / EMAIL_TO 转为上游支持的：
 *     smtp://resend:<encoded_api_key>@smtp.resend.com:465?from=<EMAIL_FROM>&to=<EMAIL_TO>&secure=tls
 * - 默认禁止写入线上主库 server-monitor-db（除非显式传入 --allow-prod）。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const PROD_DB_NAMES = new Set(['server-monitor-db', 'a3538268-d2fe-48f1-825e-fef0e7e24cae']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function buildResendSmtpUrl(kvConfig) {
  const apiKey = String(kvConfig?.RESEND_API_KEY || '').trim();
  const from = String(kvConfig?.EMAIL_FROM || '').replace(/[\r\n]/g, '').trim();
  const toList = String(kvConfig?.EMAIL_TO || '')
    .split(',')
    .map(v => v.replace(/[\r\n]/g, '').trim())
    .filter(Boolean);

  if (!apiKey) throw new Error('旧 config 中缺少 RESEND_API_KEY');
  if (!EMAIL_RE.test(from)) throw new Error('旧 config 中 EMAIL_FROM 不是合法邮箱地址');
  if (toList.length === 0 || toList.some(t => !EMAIL_RE.test(t))) {
    throw new Error('旧 config 中 EMAIL_TO 缺少或包含非法邮箱地址');
  }

  const encodedPass = encodeURIComponent(apiKey);
  const params = new URLSearchParams({
    from,
    to: toList.join(','),
    secure: 'tls'
  });
  return `smtp://resend:${encodedPass}@smtp.resend.com:465?${params.toString()}`;
}

function sqlQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

export function buildSmtpUpdateSql(kvConfig) {
  const smtpUrl = buildResendSmtpUrl(kvConfig);
  const timezone = String(kvConfig?.TIMEZONE || 'Asia/Shanghai').trim() || 'Asia/Shanghai';
  const now = Date.now();
  return [
    '-- Migrate Resend email config from legacy subs KV into upstream site_options.tg_bot_token (SMTP)',
    `INSERT INTO settings (key, value) VALUES ('site_options', json_object('tg_bot_token', ${sqlQuote(smtpUrl)}, 'notification_webhook_enabled', 'false', 'notification_timezone', ${sqlQuote(timezone)}))`,
    `ON CONFLICT(key) DO UPDATE SET value = CASE`,
    `  WHEN json_valid(value) THEN json_set(value, '$.tg_bot_token', ${sqlQuote(smtpUrl)}, '$.tg_chat_id', '', '$.notification_webhook_enabled', 'false', '$.notification_timezone', ${sqlQuote(timezone)})`,
    `  ELSE json_object('tg_bot_token', ${sqlQuote(smtpUrl)}, 'notification_webhook_enabled', 'false', 'notification_timezone', ${sqlQuote(timezone)})`,
    `END;`,
    `INSERT INTO sw_settings (key, value, updated_at) VALUES ('reminder_timezone', ${sqlQuote(timezone)}, ${now})`,
    `ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`,
    ''
  ].join('\n');
}

function parseCliArgs(argv) {
  const args = { input: '', outSql: '', execute: false, db: '', remote: false, config: '', allowProd: false };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--input') args.input = argv[++i] || '';
    else if (t === '--out-sql') args.outSql = argv[++i] || '';
    else if (t === '--execute') args.execute = true;
    else if (t === '--db') args.db = argv[++i] || '';
    else if (t === '--remote') args.remote = true;
    else if (t === '--config' || t === '-c') args.config = argv[++i] || '';
    else if (t === '--allow-prod') args.allowProd = true;
  }
  return args;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.input || !args.outSql) {
    console.log('用法: node shouwang/scripts/import-kv-config.mjs --input <kv-config.json> --out-sql <out.sql> [--execute --db <db-name> --remote -c wrangler.shouwang.toml]');
    process.exit(1);
  }
  const kvConfig = JSON.parse(readFileSync(resolve(args.input), 'utf8'));
  const sql = buildSmtpUpdateSql(kvConfig);
  const outPath = resolve(args.outSql);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, sql, { encoding: 'utf8', mode: 0o600 });
  console.log(`已生成 Resend -> SMTP 迁移 SQL（权限 0600，请勿入库，导入后建议删除）: ${outPath}`);

  if (args.execute) {
    if (!args.db) {
      console.error('使用 --execute 时必须指定 --db <database-name>');
      process.exit(1);
    }
    if (PROD_DB_NAMES.has(args.db) && !args.allowProd) {
      console.error(`安全拦截：禁止向线上主库 ${args.db} 执行导入（如已获授权请追加 --allow-prod）。`);
      process.exit(2);
    }
    const wranglerArgs = ['wrangler', 'd1', 'execute', args.db, '--file', outPath];
    if (args.remote) wranglerArgs.push('--remote', '--yes');
    else wranglerArgs.push('--local');
    if (args.config) wranglerArgs.push('-c', args.config);
    const res = spawnSync('npx', wranglerArgs, { stdio: 'inherit' });
    process.exit(res.status ?? 1);
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) main();
