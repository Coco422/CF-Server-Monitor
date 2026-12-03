import { checkAuth, simpleAuthResponse } from '../../middleware/auth.js';
import { isSmtpNotificationTarget } from '../../services/notification.js';
import {
  createBadRequestResponse,
  createErrorResponse,
  createNotFoundResponse,
  createSuccessResponse
} from '../../utils/errors.js';
import { computeRenewedDueDate, diffDays, getZonedNowParts, isValidDateString } from './dates.js';
import {
  bulkImportSubscriptions,
  deleteSubscriptionById,
  getShouwangSettings,
  getSubscriptionById,
  listSubscriptions,
  sanitizeSubsSettingsForClient,
  saveShouwangSettings,
  upsertSubscription
} from './db.js';
import {
  describeSmtpTarget,
  dryRunSubscriptionReminders,
  resolveSubscriptionSmtpTarget,
  sendSubscriptionTestEmail
} from './reminder.js';
import {
  convertAnySubscription,
  extractRawSubscriptionList,
  normalizeCurrency,
  normalizeCycle,
  normalizePrice,
  normalizeRemindDays
} from './v2Converter.js';

function withNoStore(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function summarizeSubscriptions(subscriptions, todayDateStr) {
  let enabledCount = 0;
  let disabledCount = 0;
  let expiring7d = 0;
  let expiring30d = 0;
  let overdueCount = 0;
  const monthlyByCurrency = {};
  const yearlyByCurrency = {};

  for (const sub of subscriptions) {
    if (!sub.enabled) {
      disabledCount += 1;
      continue;
    }
    enabledCount += 1;

    const daysLeft = diffDays(sub.due_date, todayDateStr);
    if (Number.isFinite(daysLeft)) {
      if (daysLeft < 0) overdueCount += 1;
      if (daysLeft >= 0 && daysLeft <= 7) expiring7d += 1;
      if (daysLeft >= 0 && daysLeft <= 30) expiring30d += 1;
    }

    if (sub.price !== null && sub.price !== undefined && Number.isFinite(Number(sub.price))) {
      const amount = Number(sub.price);
      const currency = sub.currency || 'CNY';
      let monthly = 0;
      let yearly = 0;
      if (sub.cycle_type === 'month') {
        monthly = amount;
        yearly = amount * 12;
      } else if (sub.cycle_type === 'quarter') {
        monthly = amount / 3;
        yearly = amount * 4;
      } else if (sub.cycle_type === 'year') {
        monthly = amount / 12;
        yearly = amount;
      } else {
        const days = Math.max(1, Number(sub.cycle_days) || 30);
        monthly = amount * (30 / days);
        yearly = amount * (365 / days);
      }
      monthlyByCurrency[currency] = Math.round(((monthlyByCurrency[currency] || 0) + monthly) * 100) / 100;
      yearlyByCurrency[currency] = Math.round(((yearlyByCurrency[currency] || 0) + yearly) * 100) / 100;
    }
  }

  return {
    total: subscriptions.length,
    enabled: enabledCount,
    disabled: disabledCount,
    expiring_7d: expiring7d,
    expiring_30d: expiring30d,
    overdue: overdueCount,
    monthly_by_currency: monthlyByCurrency,
    yearly_by_currency: yearlyByCurrency
  };
}

function validateAndBuildSubscription(body, existing = null, nowMs = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: '请求体必须是 JSON 对象' };
  }
  const name = String(body.name ?? existing?.name ?? '').trim().slice(0, 120);
  if (!name) return { error: '订阅名称不能为空' };

  const dueDate = String(body.due_date ?? existing?.due_date ?? '').trim();
  if (!isValidDateString(dueDate)) {
    return { error: '到期日期格式必须为 YYYY-MM-DD' };
  }

  const startDateRaw = body.start_date !== undefined ? String(body.start_date ?? '').trim() : (existing?.start_date || '');
  if (startDateRaw && !isValidDateString(startDateRaw)) {
    return { error: '开始日期格式必须为 YYYY-MM-DD' };
  }

  const cycleInputType = body.cycle_type !== undefined ? body.cycle_type : (existing?.cycle_type || 'month');
  const cycleInputDays = body.cycle_days !== undefined ? body.cycle_days : existing?.cycle_days;
  if (cycleInputType === 'custom_days') {
    const parsedDays = Number(cycleInputDays);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
      return { error: '自定义周期天数必须为 1-3650 的整数' };
    }
  }
  const cycle = normalizeCycle(cycleInputType, cycleInputDays);

  let price = existing ? existing.price : null;
  if (body.price !== undefined) {
    if (body.price === null || body.price === '') {
      price = null;
    } else {
      const normalizedPrice = normalizePrice(body.price);
      if (normalizedPrice === null) {
        return { error: '价格必须为非负数字或留空' };
      }
      price = normalizedPrice;
    }
  }

  const currency = normalizeCurrency(
    body.currency !== undefined ? body.currency : (existing?.currency || 'CNY'),
    'CNY'
  );
  const category = String(body.category !== undefined ? (body.category ?? '') : (existing?.category || '')).trim().slice(0, 80);
  const notes = String(body.notes !== undefined ? (body.notes ?? '') : (existing?.notes || '')).trim().slice(0, 1000);

  const autoRenew = body.auto_renew !== undefined
    ? Boolean(body.auto_renew === true || body.auto_renew === 1 || body.auto_renew === '1' || body.auto_renew === 'true')
    : Boolean(existing?.auto_renew);

  const enabled = body.enabled !== undefined
    ? !(body.enabled === false || body.enabled === 0 || body.enabled === '0' || body.enabled === 'false')
    : (existing ? Boolean(existing.enabled) : true);

  const remindDays = body.remind_days !== undefined
    ? normalizeRemindDays(body.remind_days, [])
    : (existing ? existing.remind_days : [7, 3, 1, 0]);

  return {
    subscription: {
      id: existing ? existing.id : `sw_${crypto.randomUUID()}`,
      name,
      category,
      price,
      currency,
      cycle_type: cycle.cycle_type,
      cycle_days: cycle.cycle_days,
      start_date: startDateRaw,
      due_date: dueDate,
      auto_renew: autoRenew ? 1 : 0,
      notes,
      remind_days: remindDays,
      enabled: enabled ? 1 : 0,
      created_at: existing ? existing.created_at : nowMs,
      updated_at: nowMs
    }
  };
}

async function readJsonBody(request) {
  try {
    const text = await request.text();
    if (!text.trim()) return { ok: true, data: {} };
    return { ok: true, data: JSON.parse(text) };
  } catch (_) {
    return { ok: false, error: '无效的 JSON 请求体' };
  }
}

export async function handleShouwangSubsAPI(request, env, ensureSiteSettings) {
  const sys = await ensureSiteSettings();
  // 所有 /api/shouwang/* 端点严格要求管理员 JWT（不接受 X-App-Password）
  const isAdmin = await checkAuth(request, env, sys);
  if (!isAdmin) {
    return withNoStore(simpleAuthResponse());
  }

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const subPath = url.pathname.replace(/^\/api\/shouwang\/subs\/?/, '').replace(/\/+$/, '');

  try {
    // GET /api/shouwang/subs
    if (subPath === '' && method === 'GET') {
      const [subscriptions, settings] = await Promise.all([
        listSubscriptions(env.DB),
        getShouwangSettings(env.DB)
      ]);
      const nowParts = getZonedNowParts(Date.now(), settings.reminder_timezone);
      const summary = summarizeSubscriptions(subscriptions, nowParts.date);
      const smtpTarget = resolveSubscriptionSmtpTarget(settings, sys);
      return withNoStore(createSuccessResponse({
        subscriptions,
        summary,
        settings: sanitizeSubsSettingsForClient(settings),
        today: nowParts.date,
        smtp_configured: smtpTarget.source !== 'none',
        smtp_source: smtpTarget.source,
        smtp_summary: describeSmtpTarget(smtpTarget.token)
      }));
    }

    // POST /api/shouwang/subs
    if (subPath === '' && method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));
      const { subscription, error } = validateAndBuildSubscription(parsed.data, null);
      if (error) return withNoStore(createBadRequestResponse(error));
      const saved = await upsertSubscription(env.DB, subscription);
      return withNoStore(createSuccessResponse({ success: true, subscription: saved }));
    }

    // GET /api/shouwang/subs/export
    if (subPath === 'export' && method === 'GET') {
      const [subscriptions, settings] = await Promise.all([
        listSubscriptions(env.DB),
        getShouwangSettings(env.DB)
      ]);
      return withNoStore(createSuccessResponse({
        version: 1,
        exported_at: new Date().toISOString(),
        settings: sanitizeSubsSettingsForClient(settings),
        subscriptions
      }));
    }

    // POST /api/shouwang/subs/import
    if (subPath === 'import' && method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));

      const body = parsed.data;
      const mode = body?.mode === 'replace' ? 'replace' : 'merge';
      let rawList;
      try {
        rawList = extractRawSubscriptionList(body?.data !== undefined ? body.data : body);
      } catch (err) {
        return withNoStore(createBadRequestResponse(err.message));
      }

      if (rawList.length > 500) {
        return withNoStore(createBadRequestResponse('单次导入最多支持 500 条订阅'));
      }

      const swSettings = await getShouwangSettings(env.DB);
      const nowMs = Date.now();
      const converted = [];
      const errors = [];
      rawList.forEach((item, index) => {
        try {
          converted.push(convertAnySubscription(item, { timeZone: swSettings.reminder_timezone, nowMs }));
        } catch (err) {
          errors.push({ index, error: err.message });
        }
      });

      if (errors.length > 0 && converted.length === 0) {
        return withNoStore(createBadRequestResponse(`导入失败：${errors[0].error}`));
      }

      const result = await bulkImportSubscriptions(env.DB, converted, { replace: mode === 'replace' });
      return withNoStore(createSuccessResponse({
        success: true,
        mode,
        ...result,
        skipped: errors.length,
        errors
      }));
    }

    // GET/PUT /api/shouwang/subs/settings
    if (subPath === 'settings' && method === 'GET') {
      const settings = await getShouwangSettings(env.DB);
      const smtpTarget = resolveSubscriptionSmtpTarget(settings, sys);
      return withNoStore(createSuccessResponse({
        settings: sanitizeSubsSettingsForClient(settings),
        smtp_configured: smtpTarget.source !== 'none',
        smtp_source: smtpTarget.source,
        smtp_summary: describeSmtpTarget(smtpTarget.token)
      }));
    }
    if (subPath === 'settings' && method === 'PUT') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));
      if (parsed.data?.smtp_url !== undefined) {
        const candidate = String(parsed.data.smtp_url || '').trim();
        if (candidate && !isSmtpNotificationTarget(candidate)) {
          return withNoStore(createBadRequestResponse('独立 SMTP 配置必须以 smtp:// 开头'));
        }
      }
      const settings = await saveShouwangSettings(env.DB, parsed.data);
      const smtpTarget = resolveSubscriptionSmtpTarget(settings, sys);
      return withNoStore(createSuccessResponse({
        success: true,
        settings: sanitizeSubsSettingsForClient(settings),
        smtp_configured: smtpTarget.source !== 'none',
        smtp_source: smtpTarget.source,
        smtp_summary: describeSmtpTarget(smtpTarget.token)
      }));
    }

    // POST /api/shouwang/subs/reminders/dry-run
    if (subPath === 'reminders/dry-run' && method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));
      const date = parsed.data?.date ? String(parsed.data.date).trim() : undefined;
      if (date && !isValidDateString(date)) {
        return withNoStore(createBadRequestResponse('模拟日期格式必须为 YYYY-MM-DD'));
      }
      const report = await dryRunSubscriptionReminders(env, {
        date,
        includeSent: Boolean(parsed.data?.include_sent),
        siteSettings: sys
      });
      return withNoStore(createSuccessResponse(report));
    }

    // POST /api/shouwang/subs/reminders/test-email
    if (subPath === 'reminders/test-email' && method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));
      if (parsed.data?.confirm !== true) {
        return withNoStore(createBadRequestResponse('发送测试邮件需要显式确认 confirm: true'));
      }
      const result = await sendSubscriptionTestEmail(env, {
        to: parsed.data?.to ? String(parsed.data.to).trim() : '',
        siteSettings: sys
      });
      if (!result.ok) {
        return withNoStore(createBadRequestResponse(result.error || '发送测试邮件失败'));
      }
      return withNoStore(createSuccessResponse({ success: true, sent_at: result.sent_at }));
    }

    // Item routes: /:id and /:id/renew
    const segments = subPath.split('/').filter(Boolean);
    if (segments.length === 1) {
      const id = decodeURIComponent(segments[0]);
      if (method === 'GET') {
        const sub = await getSubscriptionById(env.DB, id);
        if (!sub) return withNoStore(createNotFoundResponse('订阅不存在'));
        return withNoStore(createSuccessResponse({ subscription: sub }));
      }
      if (method === 'PUT') {
        const existing = await getSubscriptionById(env.DB, id);
        if (!existing) return withNoStore(createNotFoundResponse('订阅不存在'));
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));
        const { subscription, error } = validateAndBuildSubscription(parsed.data, existing);
        if (error) return withNoStore(createBadRequestResponse(error));
        const saved = await upsertSubscription(env.DB, subscription);
        return withNoStore(createSuccessResponse({ success: true, subscription: saved }));
      }
      if (method === 'DELETE') {
        const deleted = await deleteSubscriptionById(env.DB, id);
        if (!deleted) return withNoStore(createNotFoundResponse('订阅不存在'));
        return withNoStore(createSuccessResponse({ success: true }));
      }
    }

    if (segments.length === 2 && segments[1] === 'renew' && method === 'POST') {
      const id = decodeURIComponent(segments[0]);
      const existing = await getSubscriptionById(env.DB, id);
      if (!existing) return withNoStore(createNotFoundResponse('订阅不存在'));
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return withNoStore(createBadRequestResponse(parsed.error));

      const count = Math.max(1, Math.min(24, Math.floor(Number(parsed.data?.count) || 1)));
      const fromToday = Boolean(parsed.data?.from_today);
      const swSettings = await getShouwangSettings(env.DB);
      const todayDate = getZonedNowParts(Date.now(), swSettings.reminder_timezone).date;
      const previousDueDate = existing.due_date;
      const nextDueDate = computeRenewedDueDate(
        existing.due_date,
        existing.cycle_type,
        existing.cycle_days,
        todayDate,
        { count, fromToday }
      );
      if (!nextDueDate) {
        return withNoStore(createBadRequestResponse('无法计算顺延后的到期日'));
      }

      const saved = await upsertSubscription(env.DB, {
        ...existing,
        due_date: nextDueDate,
        updated_at: Date.now()
      });
      return withNoStore(createSuccessResponse({
        success: true,
        previous_due_date: previousDueDate,
        due_date: nextDueDate,
        subscription: saved
      }));
    }

    return withNoStore(createNotFoundResponse('Not Found'));
  } catch (err) {
    return withNoStore(createErrorResponse(err));
  }
}
