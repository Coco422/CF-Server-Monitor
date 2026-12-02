import { DEFAULT_SHOUWANG_TIMEZONE, VALID_CYCLE_TYPES, normalizeCalendarDate } from './dates.js';

const CURRENCY_ALIASES = Object.freeze({
  '¥': 'CNY',
  '￥': 'CNY',
  RMB: 'CNY',
  CNY: 'CNY',
  '$': 'USD',
  USD: 'USD',
  '€': 'EUR',
  EUR: 'EUR',
  '£': 'GBP',
  GBP: 'GBP',
  HK$: 'HKD',
  HKD: 'HKD',
  JPY: 'JPY',
  TWD: 'TWD',
  NT$: 'TWD',
  SGD: 'SGD'
});

export function normalizeCurrency(value, fallback = 'CNY') {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  const upper = raw.toUpperCase();
  if (CURRENCY_ALIASES[raw]) return CURRENCY_ALIASES[raw];
  if (CURRENCY_ALIASES[upper]) return CURRENCY_ALIASES[upper];
  return upper.slice(0, 12);
}

export function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

export function normalizeRemindDays(value, fallback = [7, 3, 1, 0]) {
  if (value === undefined || value === null) return [...fallback];

  let items;
  if (Array.isArray(value)) {
    items = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        items = trimmed.split(/[,\s，、]+/);
      }
    } else {
      items = trimmed.split(/[,\s，、]+/);
    }
  } else if (typeof value === 'number') {
    items = [value];
  } else {
    return [...fallback];
  }

  const normalized = Array.from(new Set(
    items
      .map(item => Number(item))
      .filter(num => Number.isInteger(num) && num >= 0 && num <= 365)
  )).sort((a, b) => b - a);

  return normalized;
}

export function normalizeCycle(cycleType, cycleDays) {
  const normalizedType = VALID_CYCLE_TYPES.includes(String(cycleType || '').trim())
    ? String(cycleType).trim()
    : 'month';
  if (normalizedType === 'custom_days') {
    const parsedDays = Math.floor(Number(cycleDays));
    const safeDays = Number.isFinite(parsedDays) && parsedDays >= 1 && parsedDays <= 3650
      ? parsedDays
      : 30;
    return { cycle_type: 'custom_days', cycle_days: safeDays };
  }
  return { cycle_type: normalizedType, cycle_days: null };
}

function convertV2Cycle(periodValue, periodUnit) {
  const value = Math.max(1, Math.floor(Number(periodValue) || 1));
  const unit = String(periodUnit || 'month').trim().toLowerCase();

  if (unit === 'month' || unit === 'months') {
    if (value === 1) return { cycle_type: 'month', cycle_days: null };
    if (value === 3) return { cycle_type: 'quarter', cycle_days: null };
    if (value === 12) return { cycle_type: 'year', cycle_days: null };
    return { cycle_type: 'custom_days', cycle_days: Math.min(3650, value * 30) };
  }
  if (unit === 'quarter' || unit === 'quarters') {
    if (value === 1) return { cycle_type: 'quarter', cycle_days: null };
    return { cycle_type: 'custom_days', cycle_days: Math.min(3650, value * 90) };
  }
  if (unit === 'year' || unit === 'years') {
    if (value === 1) return { cycle_type: 'year', cycle_days: null };
    return { cycle_type: 'custom_days', cycle_days: Math.min(3650, value * 365) };
  }
  // day / days / week / weeks
  if (unit === 'week' || unit === 'weeks') {
    return { cycle_type: 'custom_days', cycle_days: Math.min(3650, value * 7) };
  }
  return { cycle_type: 'custom_days', cycle_days: Math.min(3650, value) };
}

function convertV2RemindDays(item) {
  if (item.remind_days !== undefined) {
    return normalizeRemindDays(item.remind_days);
  }
  if (Array.isArray(item.reminderDays)) {
    return normalizeRemindDays(item.reminderDays);
  }
  const unit = String(item.reminderUnit || 'day').toLowerCase();
  if (unit === 'hour' || unit === 'hours') {
    const hours = Number(item.reminderValue ?? item.reminderHours ?? 0);
    if (!Number.isFinite(hours) || hours <= 0) return [0];
    return normalizeRemindDays([Math.max(0, Math.ceil(hours / 24))]);
  }
  const days = Number(item.reminderValue ?? item.reminderDays ?? 7);
  if (!Number.isFinite(days) || days < 0) return [7];
  return normalizeRemindDays([Math.floor(days)]);
}

function normalizeTimestampMs(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 10000000000 ? Math.floor(value * 1000) : Math.floor(value);
  }
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * 将 SubsTracker v2（单 Key subscriptions 数组）或守望原生 JSON 对象统一转换为守望 D1 行格式。
 */
export function convertAnySubscription(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('订阅条目必须是 JSON 对象');
  }
  const timeZone = options.timeZone || DEFAULT_SHOUWANG_TIMEZONE;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();

  const name = String(raw.name ?? '').trim().slice(0, 120);
  if (!name) {
    throw new Error('订阅名称不能为空');
  }

  const dueDate = normalizeCalendarDate(raw.due_date ?? raw.expiryDate ?? raw.expire_date, timeZone);
  if (!dueDate) {
    throw new Error(`订阅「${name}」缺少有效到期日期`);
  }

  const startDate = normalizeCalendarDate(raw.start_date ?? raw.startDate, timeZone);
  const category = String(raw.category ?? raw.customType ?? '').trim().slice(0, 80);

  let cycle;
  if (raw.cycle_type !== undefined) {
    cycle = normalizeCycle(raw.cycle_type, raw.cycle_days);
  } else {
    cycle = convertV2Cycle(raw.periodValue, raw.periodUnit);
  }

  const price = normalizePrice(raw.price !== undefined ? raw.price : raw.amount);
  const currency = normalizeCurrency(raw.currency, 'CNY');

  const autoRenewRaw = raw.auto_renew !== undefined ? raw.auto_renew : raw.autoRenew;
  const autoRenew = autoRenewRaw === true || autoRenewRaw === 1 || autoRenewRaw === '1' || autoRenewRaw === 'true' ? 1 : 0;

  const enabledRaw = raw.enabled !== undefined ? raw.enabled : raw.isActive;
  const enabled = enabledRaw === false || enabledRaw === 0 || enabledRaw === '0' || enabledRaw === 'false' ? 0 : 1;

  const remindDays = convertV2RemindDays(raw);

  // 若旧数据启用了农历或存在 customType 且未合入 category，保留说明到备注，避免丢失信息
  const noteParts = [];
  const baseNotes = String(raw.notes ?? raw.note ?? '').trim();
  if (baseNotes) noteParts.push(baseNotes);
  if (raw.customType && raw.category && String(raw.customType).trim() !== String(raw.category).trim()) {
    const tag = `[原类型:${String(raw.customType).trim()}]`;
    if (!baseNotes.includes(tag)) noteParts.push(tag);
  }
  if (raw.useLunar === true) {
    const tag = '[原农历订阅]';
    if (!baseNotes.includes(tag)) noteParts.push(tag);
  }
  const notes = noteParts.join(' ').slice(0, 1000);

  const rawId = String(raw.id ?? '').trim().slice(0, 80);
  const id = rawId || `sw_${crypto.randomUUID()}`;
  const createdAt = normalizeTimestampMs(raw.created_at ?? raw.createdAt, nowMs);
  const updatedAt = normalizeTimestampMs(raw.updated_at ?? raw.updatedAt, createdAt);

  return {
    id,
    name,
    category,
    price,
    currency,
    cycle_type: cycle.cycle_type,
    cycle_days: cycle.cycle_days,
    start_date: startDate,
    due_date: dueDate,
    auto_renew: autoRenew,
    notes,
    remind_days: remindDays,
    enabled,
    created_at: createdAt,
    updated_at: updatedAt
  };
}

/**
 * 从 KV 导出 JSON（支持直接数组、{ subscriptions: [...] }、或含字符串化 subscriptions 的 KV 导出）提取原始数组。
 */
export function extractRawSubscriptionList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') {
    throw new Error('导入文件必须是 JSON 数组或包含 subscriptions 字段的对象');
  }

  let source = payload.subscriptions;
  if (source === undefined && payload.keys && typeof payload.keys === 'object') {
    source = payload.keys.subscriptions;
  }
  if (typeof source === 'string') {
    source = JSON.parse(source);
  }
  if (!Array.isArray(source)) {
    throw new Error('未找到有效的 subscriptions 数组');
  }
  return source;
}
