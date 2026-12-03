import { DEFAULT_SHOUWANG_TIMEZONE, normalizeTimezone } from './dates.js';
import { normalizeRemindDays } from './v2Converter.js';

export const DEFAULT_SUBS_SETTINGS = Object.freeze({
  reminder_enabled: 'true',
  reminder_timezone: DEFAULT_SHOUWANG_TIMEZONE,
  reminder_hour: '9',
  smtp_url: ''
});

const SETTINGS_CACHE_TTL_MS = 5 * 60 * 1000;

// 沿用上游 src/handlers/passkey.js 的惰性建表模式：
// 绝不跨请求共享进行中的 D1 Promise（Cloudflare Workers I/O 归属单次请求）。
const initializedDatabases = new WeakSet();
const settingsCacheByDb = new WeakMap();

export async function ensureShouwangTables(db) {
  if (!db) throw new Error('Database binding is required');
  if (initializedDatabases.has(db)) return;

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS sw_subscriptions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        price REAL,
        currency TEXT NOT NULL DEFAULT 'CNY',
        cycle_type TEXT NOT NULL DEFAULT 'month',
        cycle_days INTEGER,
        start_date TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL,
        auto_renew INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        remind_days TEXT NOT NULL DEFAULT '[7,3,1,0]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_sw_subscriptions_due_date
      ON sw_subscriptions(due_date)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS sw_reminder_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sub_id TEXT NOT NULL,
        due_date TEXT NOT NULL,
        days_before INTEGER NOT NULL,
        sent_at INTEGER NOT NULL,
        UNIQUE(sub_id, due_date, days_before)
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_sw_reminder_log_sent_at
      ON sw_reminder_log(sent_at)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS sw_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
  ]);

  initializedDatabases.add(db);
}

export function clearShouwangSettingsCache(db = null) {
  if (db) {
    settingsCacheByDb.delete(db);
  }
}

export function normalizeReminderHour(value, fallback = '9') {
  const num = Number(String(value ?? '').trim());
  if (Number.isInteger(num) && num >= 0 && num <= 23) {
    return String(num);
  }
  return String(fallback);
}

export function normalizeSubsSettings(raw = {}) {
  const enabledRaw = raw.reminder_enabled;
  const enabled = enabledRaw === false || enabledRaw === 'false' || enabledRaw === 0 || enabledRaw === '0'
    ? 'false'
    : 'true';
  return {
    reminder_enabled: enabled,
    reminder_timezone: normalizeTimezone(raw.reminder_timezone, DEFAULT_SHOUWANG_TIMEZONE),
    reminder_hour: normalizeReminderHour(raw.reminder_hour, DEFAULT_SUBS_SETTINGS.reminder_hour),
    smtp_url: String(raw.smtp_url || '').trim()
  };
}

export function sanitizeSubsSettingsForClient(settings = {}) {
  return {
    reminder_enabled: settings.reminder_enabled === 'false' ? 'false' : 'true',
    reminder_timezone: settings.reminder_timezone || DEFAULT_SHOUWANG_TIMEZONE,
    reminder_hour: String(settings.reminder_hour ?? DEFAULT_SUBS_SETTINGS.reminder_hour)
  };
}

export async function getShouwangSettings(db, { forceRefresh = false } = {}) {
  await ensureShouwangTables(db);
  const now = Date.now();
  const cached = settingsCacheByDb.get(db);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { ...cached.data };
  }

  const { results = [] } = await db.prepare('SELECT key, value FROM sw_settings').all();
  const map = {};
  for (const row of results) {
    map[row.key] = row.value;
  }
  const normalized = normalizeSubsSettings({ ...DEFAULT_SUBS_SETTINGS, ...map });
  settingsCacheByDb.set(db, { data: normalized, expiresAt: now + SETTINGS_CACHE_TTL_MS });
  return { ...normalized };
}

export async function saveShouwangSettings(db, input = {}) {
  await ensureShouwangTables(db);
  const current = await getShouwangSettings(db, { forceRefresh: true });
  const nextInput = { ...input };
  if (nextInput.clear_smtp === true) {
    nextInput.smtp_url = '';
  } else if (nextInput.smtp_url === undefined) {
    nextInput.smtp_url = current.smtp_url;
  }
  const merged = normalizeSubsSettings({ ...current, ...nextInput });
  const now = Date.now();
  const statements = Object.entries(merged).map(([key, value]) =>
    db.prepare(`
      INSERT INTO sw_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).bind(key, String(value), now)
  );
  await db.batch(statements);
  settingsCacheByDb.set(db, { data: merged, expiresAt: now + SETTINGS_CACHE_TTL_MS });
  return { ...merged };
}

function hydrateRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    name: String(row.name || ''),
    category: String(row.category || ''),
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    currency: String(row.currency || 'CNY'),
    cycle_type: String(row.cycle_type || 'month'),
    cycle_days: row.cycle_days === null || row.cycle_days === undefined ? null : Number(row.cycle_days),
    start_date: String(row.start_date || ''),
    due_date: String(row.due_date || ''),
    auto_renew: Number(row.auto_renew) === 1,
    notes: String(row.notes || ''),
    remind_days: normalizeRemindDays(row.remind_days, []),
    enabled: Number(row.enabled) !== 0,
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0)
  };
}

export async function listSubscriptions(db, { onlyEnabled = false } = {}) {
  await ensureShouwangTables(db);
  const sql = onlyEnabled
    ? 'SELECT * FROM sw_subscriptions WHERE enabled = 1 ORDER BY due_date ASC, name ASC'
    : 'SELECT * FROM sw_subscriptions ORDER BY enabled DESC, due_date ASC, name ASC';
  const { results = [] } = await db.prepare(sql).all();
  return results.map(hydrateRow);
}

export async function getSubscriptionById(db, id) {
  await ensureShouwangTables(db);
  const row = await db.prepare('SELECT * FROM sw_subscriptions WHERE id = ?').bind(String(id)).first();
  return hydrateRow(row);
}

export async function upsertSubscription(db, sub) {
  await ensureShouwangTables(db);
  const remindJson = JSON.stringify(normalizeRemindDays(sub.remind_days, []));
  await db.prepare(`
    INSERT INTO sw_subscriptions (
      id, name, category, price, currency, cycle_type, cycle_days,
      start_date, due_date, auto_renew, notes, remind_days, enabled,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      category = excluded.category,
      price = excluded.price,
      currency = excluded.currency,
      cycle_type = excluded.cycle_type,
      cycle_days = excluded.cycle_days,
      start_date = excluded.start_date,
      due_date = excluded.due_date,
      auto_renew = excluded.auto_renew,
      notes = excluded.notes,
      remind_days = excluded.remind_days,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `).bind(
    sub.id,
    sub.name,
    sub.category,
    sub.price,
    sub.currency,
    sub.cycle_type,
    sub.cycle_days,
    sub.start_date,
    sub.due_date,
    sub.auto_renew ? 1 : 0,
    sub.notes,
    remindJson,
    sub.enabled ? 1 : 0,
    sub.created_at,
    sub.updated_at
  ).run();
  return getSubscriptionById(db, sub.id);
}

export async function bulkImportSubscriptions(db, items, { replace = false } = {}) {
  await ensureShouwangTables(db);
  const existingRows = await listSubscriptions(db);
  const existingIds = new Set(existingRows.map(item => item.id));

  const statements = [];
  if (replace) {
    statements.push(db.prepare('DELETE FROM sw_subscriptions'));
    statements.push(db.prepare('DELETE FROM sw_reminder_log'));
  }

  let inserted = 0;
  let updated = 0;
  for (const sub of items) {
    if (!replace && existingIds.has(sub.id)) {
      updated += 1;
    } else {
      inserted += 1;
      existingIds.add(sub.id);
    }
    const remindJson = JSON.stringify(normalizeRemindDays(sub.remind_days, []));
    statements.push(db.prepare(`
      INSERT INTO sw_subscriptions (
        id, name, category, price, currency, cycle_type, cycle_days,
        start_date, due_date, auto_renew, notes, remind_days, enabled,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        price = excluded.price,
        currency = excluded.currency,
        cycle_type = excluded.cycle_type,
        cycle_days = excluded.cycle_days,
        start_date = excluded.start_date,
        due_date = excluded.due_date,
        auto_renew = excluded.auto_renew,
        notes = excluded.notes,
        remind_days = excluded.remind_days,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).bind(
      sub.id,
      sub.name,
      sub.category,
      sub.price,
      sub.currency,
      sub.cycle_type,
      sub.cycle_days,
      sub.start_date,
      sub.due_date,
      sub.auto_renew ? 1 : 0,
      sub.notes,
      remindJson,
      sub.enabled ? 1 : 0,
      sub.created_at,
      sub.updated_at
    ));
  }

  if (statements.length > 0) {
    // 分批执行避免单次 batch 过大
    const CHUNK = 50;
    for (let i = 0; i < statements.length; i += CHUNK) {
      await db.batch(statements.slice(i, i + CHUNK));
    }
  }

  return { total: items.length, inserted, updated };
}

export async function deleteSubscriptionById(db, id) {
  await ensureShouwangTables(db);
  const results = await db.batch([
    db.prepare('DELETE FROM sw_reminder_log WHERE sub_id = ?').bind(String(id)),
    db.prepare('DELETE FROM sw_subscriptions WHERE id = ?').bind(String(id))
  ]);
  const deleted = Number(results?.[1]?.meta?.changes ?? results?.[1]?.changes ?? 0);
  return deleted > 0;
}

export async function getSentReminderKeySet(db, candidates) {
  await ensureShouwangTables(db);
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return new Set();
  }
  const subIds = Array.from(new Set(candidates.map(c => c.sub_id)));
  const placeholders = subIds.map(() => '?').join(', ');
  const { results = [] } = await db.prepare(
    `SELECT sub_id, due_date, days_before FROM sw_reminder_log WHERE sub_id IN (${placeholders})`
  ).bind(...subIds).all();

  const keys = new Set();
  for (const row of results) {
    keys.add(`${row.sub_id}|${row.due_date}|${Number(row.days_before)}`);
  }
  return keys;
}

export async function recordSentReminders(db, entries, sentAt = Date.now()) {
  await ensureShouwangTables(db);
  if (!Array.isArray(entries) || entries.length === 0) return 0;

  const statements = entries.map(entry =>
    db.prepare(`
      INSERT OR IGNORE INTO sw_reminder_log (sub_id, due_date, days_before, sent_at)
      VALUES (?, ?, ?, ?)
    `).bind(entry.sub_id, entry.due_date, Number(entry.days_before), sentAt)
  );
  await db.batch(statements);
  return entries.length;
}
