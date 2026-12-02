export const DEFAULT_SHOUWANG_TIMEZONE = 'Asia/Shanghai';
export const VALID_CYCLE_TYPES = Object.freeze(['month', 'quarter', 'year', 'custom_days']);
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeTimezone(value, fallback = DEFAULT_SHOUWANG_TIMEZONE) {
  const tz = String(value || '').trim();
  if (!tz || tz.length > 64) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return tz;
  } catch (_) {
    return fallback;
  }
}

export function isValidDateString(value) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function formatUtcDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function dateToSerial(dateStr) {
  if (!isValidDateString(dateStr)) return NaN;
  const [year, month, day] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function serialToDate(serial) {
  if (!Number.isFinite(serial)) return '';
  const date = new Date(serial * DAY_MS);
  return formatUtcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function diffDays(dueDateStr, todayDateStr) {
  const dueSerial = dateToSerial(dueDateStr);
  const todaySerial = dateToSerial(todayDateStr);
  if (!Number.isFinite(dueSerial) || !Number.isFinite(todaySerial)) return NaN;
  return dueSerial - todaySerial;
}

export function getZonedNowParts(nowMs = Date.now(), timeZone = DEFAULT_SHOUWANG_TIMEZONE) {
  const tz = normalizeTimezone(timeZone);
  const date = new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map(part => [part.type, part.value])
  );
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    timezone: tz,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    date: dateStr,
    serial: dateToSerial(dateStr),
    formatted: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
  };
}

/**
 * 将各种输入日期（YYYY-MM-DD、UTC 零点 ISO、带时区 ISO）转换为纯日历日期 YYYY-MM-DD。
 */
export function normalizeCalendarDate(input, timeZone = DEFAULT_SHOUWANG_TIMEZONE) {
  if (input === null || input === undefined) return '';
  const raw = String(input).trim();
  if (!raw) return '';

  if (isValidDateString(raw)) {
    return raw;
  }

  // Workers 侧 new Date('YYYY-MM-DD').toISOString() 产生的 UTC 零点字符串直接取日期部分，避免跨日偏移
  const utcMidnightMatch = raw.match(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/);
  if (utcMidnightMatch && isValidDateString(utcMidnightMatch[1])) {
    return utcMidnightMatch[1];
  }

  // 带斜杠的 YYYY/MM/DD
  const slashMatch = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (slashMatch) {
    const candidate = formatUtcDate(Number(slashMatch[1]), Number(slashMatch[2]), Number(slashMatch[3]));
    return isValidDateString(candidate) ? candidate : '';
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return getZonedNowParts(parsed.getTime(), timeZone).date;
}

function addCalendarMonths(dateStr, monthsToAdd) {
  const [year, month, day] = dateStr.split('-').map(Number);
  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return formatUtcDate(targetYear, targetMonthIndex + 1, clampedDay);
}

export function addBillingCycle(dateStr, cycleType = 'month', cycleDays = null, count = 1) {
  if (!isValidDateString(dateStr)) return '';
  const times = Math.max(1, Math.min(120, Math.floor(Number(count) || 1)));
  switch (cycleType) {
    case 'month':
      return addCalendarMonths(dateStr, times);
    case 'quarter':
      return addCalendarMonths(dateStr, times * 3);
    case 'year':
      return addCalendarMonths(dateStr, times * 12);
    case 'custom_days': {
      const days = Math.max(1, Math.min(3650, Math.floor(Number(cycleDays) || 30)));
      return serialToDate(dateToSerial(dateStr) + days * times);
    }
    default:
      return addCalendarMonths(dateStr, times);
  }
}

/**
 * 顺延到期日：
 * - 手动续费默认以当前到期日为基准顺延 count 个周期；若 fromToday 为 true 则以今天为基准。
 * - 自动续费补齐（catchUp = true）时，不断顺延直到 >= todayDateStr。
 */
export function computeRenewedDueDate(currentDueDate, cycleType, cycleDays, todayDateStr, options = {}) {
  const { count = 1, fromToday = false, catchUp = false } = options;
  const baseDate = fromToday && isValidDateString(todayDateStr)
    ? todayDateStr
    : currentDueDate;
  if (!isValidDateString(baseDate)) return '';

  if (catchUp && isValidDateString(todayDateStr)) {
    let next = currentDueDate;
    let guard = 0;
    while (diffDays(next, todayDateStr) < 0 && guard < 120) {
      next = addBillingCycle(next, cycleType, cycleDays, 1);
      guard += 1;
    }
    return next;
  }

  return addBillingCycle(baseDate, cycleType, cycleDays, count);
}
