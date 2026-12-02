import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildMigrationSql,
  convertKvPayload,
  formatAnonymousReconciliation
} from '../shouwang/scripts/import-kv-subs.mjs';
import { createPasskeyTestDb } from './passkey-d1.js';

const SAMPLE_V2_KV_EXPORT = {
  keys: {
    subscriptions: JSON.stringify([
      {
        id: '1760000000001',
        name: 'Private Service Alpha',
        customType: '云存储',
        category: '基础设施',
        startDate: '2026-01-15T00:00:00.000Z',
        expiryDate: '2027-01-15T00:00:00.000Z',
        periodValue: 1,
        periodUnit: 'year',
        reminderUnit: 'day',
        reminderValue: 7,
        notes: "Ray's secret account note",
        amount: 199.5,
        currency: 'CNY',
        isActive: true,
        autoRenew: true,
        useLunar: false,
        createdAt: '2026-01-15T08:00:00.000Z'
      },
      {
        id: '1760000000002',
        name: 'Quarterly Tool Beta',
        category: '软件',
        startDate: '2026-10-01',
        // Shanghai midnight (2026-12-31 00:00 +08:00 == 2026-12-30 16:00 Z)
        expiryDate: '2026-12-30T16:00:00.000Z',
        periodValue: 3,
        periodUnit: 'month',
        reminderUnit: 'hour',
        reminderValue: 48,
        notes: '',
        amount: 15,
        currency: '$',
        isActive: true,
        autoRenew: false,
        useLunar: true
      },
      {
        id: '1760000000003',
        name: 'Paused Custom Cycle',
        category: '',
        expiryDate: '2026-12-20',
        periodValue: 45,
        periodUnit: 'day',
        reminderDays: 3,
        amount: null,
        currency: '€',
        isActive: false,
        autoRenew: false
      }
    ])
  }
};

test('convertKvPayload converts SubsTracker v2 fields accurately without timezone drift', () => {
  const report = convertKvPayload(SAMPLE_V2_KV_EXPORT, {
    timeZone: 'Asia/Shanghai',
    nowMs: 1764720000000
  });

  assert.equal(report.source_count, 3);
  assert.equal(report.converted_count, 3);
  assert.equal(report.error_count, 0);
  assert.deepEqual(report.source_totals_by_currency, { CNY: 199.5, USD: 15 });
  assert.deepEqual(report.converted_totals_by_currency, { CNY: 199.5, USD: 15 });

  const [a, b, c] = report.converted;
  assert.equal(a.due_date, '2027-01-15');
  assert.equal(a.start_date, '2026-01-15');
  assert.equal(a.cycle_type, 'year');
  assert.equal(a.price, 199.5);
  assert.equal(a.currency, 'CNY');
  assert.equal(a.auto_renew, 1);
  assert.equal(a.enabled, 1);
  assert.deepEqual(a.remind_days, [7]);
  assert.match(a.notes, /\[原类型:云存储\]/);

  // 2026-12-30T16:00:00.000Z => 2026-12-31 in Asia/Shanghai
  assert.equal(b.due_date, '2026-12-31');
  assert.equal(b.cycle_type, 'quarter');
  assert.equal(b.currency, 'USD');
  assert.deepEqual(b.remind_days, [2]); // 48 hours -> 2 days
  assert.match(b.notes, /\[原农历订阅\]/);

  assert.equal(c.due_date, '2026-12-20');
  assert.equal(c.cycle_type, 'custom_days');
  assert.equal(c.cycle_days, 45);
  assert.equal(c.price, null);
  assert.equal(c.currency, 'EUR');
  assert.equal(c.enabled, 0);
});

test('generated migration SQL executes idempotently on SQLite and anonymous report hides names/notes', async () => {
  const report = convertKvPayload(SAMPLE_V2_KV_EXPORT, {
    timeZone: 'Asia/Shanghai',
    nowMs: 1764720000000
  });

  // Anonymous reconciliation table MUST NOT leak names or notes
  const text = formatAnonymousReconciliation(report);
  assert.equal(text.includes('Private Service Alpha'), false);
  assert.equal(text.includes("Ray's secret account note"), false);
  assert.equal(text.includes('Quarterly Tool Beta'), false);
  assert.match(text, /2027-01-15/);
  assert.match(text, /2026-12-31/);

  const initDdl = readFileSync(new URL('../shouwang/migrations/0001_init_subs.sql', import.meta.url), 'utf8');
  const sql = buildMigrationSql(report.converted, initDdl);

  // Execute twice against real SQLite to verify idempotency and SQL apostrophe escaping
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(sql);
    sqlite.exec(sql);
    const rows = sqlite.prepare('SELECT id, name, due_date, price, currency, notes FROM sw_subscriptions ORDER BY id ASC').all();
    assert.equal(rows.length, 3);
    assert.equal(rows[0].due_date, '2027-01-15');
    assert.equal(rows[0].price, 199.5);
    assert.match(rows[0].notes, /Ray's secret account note/);
    assert.equal(rows[1].due_date, '2026-12-31');
    assert.equal(rows[1].currency, 'USD');
    assert.equal(rows[2].price, null);
  } finally {
    sqlite.close();
  }
});
