-- 守望（Shouwang）订阅管理模块 D1 幂等初始化 DDL
-- 所有表均以 sw_ 为前缀，与上游表隔离；运行时同时由 src/shouwang/subs/db.js 惰性建表保障。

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
);

CREATE INDEX IF NOT EXISTS idx_sw_subscriptions_due_date
  ON sw_subscriptions(due_date);

CREATE TABLE IF NOT EXISTS sw_reminder_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sub_id TEXT NOT NULL,
  due_date TEXT NOT NULL,
  days_before INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  UNIQUE(sub_id, due_date, days_before)
);

CREATE INDEX IF NOT EXISTS idx_sw_reminder_log_sent_at
  ON sw_reminder_log(sent_at);

CREATE TABLE IF NOT EXISTS sw_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
