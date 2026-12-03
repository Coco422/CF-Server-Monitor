import { isSmtpNotificationTarget, sendNotification } from '../../services/notification.js';
import { loadSiteSettings } from '../../utils/settings.js';
import {
  DEFAULT_SHOUWANG_TIMEZONE,
  computeRenewedDueDate,
  diffDays,
  getZonedNowParts,
  isValidDateString
} from './dates.js';
import {
  getSentReminderKeySet,
  getShouwangSettings,
  listSubscriptions,
  recordSentReminders,
  upsertSubscription
} from './db.js';

const CYCLE_LABELS = Object.freeze({
  month: '月付',
  quarter: '季付',
  year: '年付',
  custom_days: '自定义'
});

function formatPriceText(sub) {
  if (sub.price === null || sub.price === undefined) return '未设价格';
  return `${sub.currency || 'CNY'} ${Number(sub.price).toFixed(2)}`;
}

function formatDaysLabel(daysBefore) {
  if (daysBefore === 0) return '今天到期';
  return `剩余 ${daysBefore} 天`;
}

export function buildReminderEmailContent(entries, { dateStr, timezone = DEFAULT_SHOUWANG_TIMEZONE } = {}) {
  const count = entries.length;
  const event = `订阅到期提醒（${count} 项）`;
  const lines = entries.map(item => {
    const cycleLabel = item.cycle_type === 'custom_days'
      ? `每 ${item.cycle_days || 30} 天`
      : (CYCLE_LABELS[item.cycle_type] || item.cycle_type);
    const renewTag = item.auto_renew ? ' [自动续费]' : '';
    const catTag = item.category ? ` [${item.category}]` : '';
    return `- ${item.name}${catTag}${renewTag} | ${formatDaysLabel(item.days_before)}（到期日 ${item.due_date}）| ${formatPriceText(item)} / ${cycleLabel}`;
  });
  const message = lines.join('\n');
  const subject = `⚠️ ${event}`;
  const text = `⚠️【守望】${event}\n\n${message}\n\n日期：${dateStr}（${timezone}）`;
  return { event, subject, message, text };
}

/**
 * 订阅提醒 SMTP 通道解析（方案 B）：
 * 1. 优先使用守望独立配置 sw_settings.smtp_url（与上游飞书/其他监控通道彻底解耦）
 * 2. 未配置独立 SMTP 时，回落复用上游 site_options.tg_bot_token（若为 smtp://）
 */
export function resolveSubscriptionSmtpTarget(swSettings, siteSettings) {
  const dedicated = String(swSettings?.smtp_url || '').trim();
  if (isSmtpNotificationTarget(dedicated)) {
    return { token: dedicated, source: 'dedicated' };
  }
  const upstream = String(siteSettings?.tg_bot_token || '').trim();
  if (isSmtpNotificationTarget(upstream)) {
    return { token: upstream, source: 'upstream' };
  }
  return { token: '', source: 'none' };
}

/**
 * 提取脱敏后的 SMTP 摘要（绝不含密码/API Key），供前端展示当前生效通道。
 */
export function describeSmtpTarget(rawToken) {
  if (!isSmtpNotificationTarget(rawToken)) return null;
  try {
    const url = new URL(String(rawToken).trim());
    const secure = (url.searchParams.get('secure') || 'auto').toLowerCase();
    const port = url.port ? Number(url.port) : (secure === 'tls' ? 465 : 587);
    return {
      host: url.hostname || '',
      port,
      secure,
      from: url.searchParams.get('from') || '',
      to: url.searchParams.get('to') || ''
    };
  } catch (_) {
    return null;
  }
}

/**
 * 构造临时 SMTP 覆盖配置（仅用于测试发信指定收件人，不持久化到 D1）。
 */
export function overrideSmtpRecipient(rawToken, toAddress) {
  const cleanedTo = String(toAddress || '').replace(/[\r\n]/g, '').trim();
  if (!cleanedTo) return rawToken;
  if (!isSmtpNotificationTarget(rawToken)) {
    throw new Error('订阅提醒尚未配置 SMTP 邮件渠道');
  }
  const url = new URL(String(rawToken).trim());
  url.searchParams.set('to', cleanedTo);
  return url.toString();
}

export function evaluateSubscriptionReminders(subscriptions, todayDateStr) {
  const matches = [];
  for (const sub of subscriptions || []) {
    if (!sub || !sub.enabled || !isValidDateString(sub.due_date)) continue;
    const daysLeft = diffDays(sub.due_date, todayDateStr);
    if (!Number.isFinite(daysLeft)) continue;
    const remindDays = Array.isArray(sub.remind_days) ? sub.remind_days : [];
    if (remindDays.includes(daysLeft)) {
      matches.push({
        sub_id: sub.id,
        name: sub.name,
        category: sub.category || '',
        price: sub.price,
        currency: sub.currency || 'CNY',
        cycle_type: sub.cycle_type,
        cycle_days: sub.cycle_days,
        due_date: sub.due_date,
        days_before: daysLeft,
        auto_renew: Boolean(sub.auto_renew)
      });
    }
  }
  return matches.sort((a, b) => a.days_before - b.days_before || a.due_date.localeCompare(b.due_date));
}

/**
 * Dry-run 评估：只计算今日（或指定日期）将发送的邮件，绝不发送真实邮件、绝不写库。
 */
export async function dryRunSubscriptionReminders(env, options = {}) {
  const db = env.DB;
  const swSettings = await getShouwangSettings(db);
  const siteSettings = options.siteSettings ?? await loadSiteSettings(db);
  const nowParts = getZonedNowParts(options.now ?? Date.now(), swSettings.reminder_timezone);
  const targetDate = isValidDateString(options.date) ? options.date : nowParts.date;

  const subs = await listSubscriptions(db, { onlyEnabled: true });
  const rawCandidates = evaluateSubscriptionReminders(subs, targetDate);
  const sentKeys = await getSentReminderKeySet(db, rawCandidates);

  const candidates = rawCandidates.map(item => {
    const key = `${item.sub_id}|${item.due_date}|${item.days_before}`;
    const alreadySent = sentKeys.has(key);
    return {
      ...item,
      already_sent: alreadySent,
      will_send: !alreadySent
    };
  });

  const pending = candidates.filter(item => item.will_send);
  const previewItems = options.includeSent ? candidates : pending;
  const preview = previewItems.length > 0
    ? buildReminderEmailContent(previewItems, { dateStr: targetDate, timezone: swSettings.reminder_timezone })
    : { event: '', subject: '', message: '', text: '' };

  const smtpTarget = resolveSubscriptionSmtpTarget(swSettings, siteSettings);

  return {
    date: targetDate,
    timezone: swSettings.reminder_timezone,
    reminder_enabled: swSettings.reminder_enabled === 'true',
    reminder_hour: Number(swSettings.reminder_hour),
    current_hour: nowParts.hour,
    smtp_configured: smtpTarget.source !== 'none',
    smtp_source: smtpTarget.source,
    smtp_summary: describeSmtpTarget(smtpTarget.token),
    total_enabled_subscriptions: subs.length,
    matched_count: candidates.length,
    pending_count: pending.length,
    candidates,
    preview
  };
}

/**
 * 挂到上游每小时 cron 末尾的提醒任务：
 * 1. 先检查 reminder_enabled 与当前 Asia/Shanghai 小时，非目标小时直接短路（0 次订阅表 D1 查询）。
 * 2. 命中目标小时时，按 sw_reminder_log 严格去重，通过上游 SMTP 发送汇总邮件，成功后落库去重记录。
 * 3. 已过期且开启 auto_renew 的订阅在提醒完成后顺延至下一个周期。
 * 4. 任何异常内部捕获，绝不影响上游监控定时任务。
 */
export async function runShouwangHourlyCron(env, options = {}) {
  try {
    if (!env?.DB) return { skipped: true, reason: 'no_db' };
    const db = env.DB;
    const now = Number(options.now ?? Date.now());
    const swSettings = await getShouwangSettings(db);

    if (swSettings.reminder_enabled !== 'true') {
      return { skipped: true, reason: 'disabled' };
    }

    const nowParts = getZonedNowParts(now, swSettings.reminder_timezone);
    const targetHour = Number(swSettings.reminder_hour);
    if (!options.forceHour && nowParts.hour !== targetHour) {
      return { skipped: true, reason: 'outside_hour', currentHour: nowParts.hour, targetHour };
    }

    const subs = await listSubscriptions(db, { onlyEnabled: true });
    let autoRenewedCount = 0;

    // 自动续费滚动：仅对已过期的自动续费订阅顺延（到期当天仍允许发送提醒）
    for (const sub of subs) {
      if (sub.auto_renew && isValidDateString(sub.due_date) && diffDays(sub.due_date, nowParts.date) < 0) {
        const nextDue = computeRenewedDueDate(sub.due_date, sub.cycle_type, sub.cycle_days, nowParts.date, { catchUp: true });
        if (nextDue && nextDue !== sub.due_date) {
          await upsertSubscription(db, {
            ...sub,
            due_date: nextDue,
            updated_at: now
          });
          sub.due_date = nextDue;
          autoRenewedCount += 1;
        }
      }
    }

    const rawCandidates = evaluateSubscriptionReminders(subs, nowParts.date);
    if (rawCandidates.length === 0) {
      return { skipped: false, sent: 0, autoRenewed: autoRenewedCount, reason: 'no_matches' };
    }

    const sentKeys = await getSentReminderKeySet(db, rawCandidates);
    const pending = rawCandidates.filter(item => !sentKeys.has(`${item.sub_id}|${item.due_date}|${item.days_before}`));
    if (pending.length === 0) {
      return { skipped: false, sent: 0, autoRenewed: autoRenewedCount, reason: 'all_deduped' };
    }

    const siteSettings = options.siteSettings ?? await loadSiteSettings(db);
    const smtpTarget = resolveSubscriptionSmtpTarget(swSettings, siteSettings);
    const smtpReady = smtpTarget.source !== 'none';
    if (!smtpReady && !siteSettings?.tg_bot_token) {
      return { skipped: false, sent: 0, autoRenewed: autoRenewedCount, reason: 'no_notification_target' };
    }

    const sender = options.sendNotificationFn || sendNotification;
    const email = buildReminderEmailContent(pending, {
      dateStr: nowParts.date,
      timezone: swSettings.reminder_timezone
    });

    // 方案 B：优先使用守望独立 SMTP，其次复用上游 SMTP；均不修改上游 site_options（保留飞书等监控渠道）
    const mailSettings = smtpReady
      ? {
          ...siteSettings,
          tg_bot_token: smtpTarget.token,
          notification_webhook_enabled: 'false',
          notification_timezone: swSettings.reminder_timezone
        }
      : {
          ...siteSettings,
          notification_timezone: swSettings.reminder_timezone
        };

    const sendError = await sender(mailSettings, email.message, {
      event: email.event,
      emoji: '⚠️',
      clients: pending.map(item => item.name),
      count: pending.length,
      message: email.message
    });

    if (sendError) {
      console.warn('[Shouwang Cron] 订阅提醒发送失败:', sendError);
      return { skipped: false, sent: 0, autoRenewed: autoRenewedCount, error: sendError };
    }

    await recordSentReminders(db, pending, now);
    return {
      skipped: false,
      sent: pending.length,
      autoRenewed: autoRenewedCount,
      date: nowParts.date
    };
  } catch (err) {
    console.error('[Shouwang Cron] 执行异常（已隔离，不影响监控）:', err);
    return { skipped: false, sent: 0, error: err?.message || String(err) };
  }
}

/**
 * 显式发送一封测试邮件（仅由已登录管理员手动触发，支持临时测试收件人）。
 */
export async function sendSubscriptionTestEmail(env, options = {}) {
  const db = env.DB;
  const swSettings = await getShouwangSettings(db);
  const siteSettings = options.siteSettings ?? await loadSiteSettings(db);
  const smtpTarget = resolveSubscriptionSmtpTarget(swSettings, siteSettings);
  if (smtpTarget.source === 'none') {
    return { ok: false, error: '尚未配置订阅提醒 SMTP 邮件渠道（独立 SMTP 与后台 SMTP 均为空）' };
  }

  let token = smtpTarget.token;
  if (options.to) {
    try {
      token = overrideSmtpRecipient(token, options.to);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const nowParts = getZonedNowParts(options.now ?? Date.now(), swSettings.reminder_timezone);
  const sender = options.sendNotificationFn || sendNotification;
  const msg = `这是一封来自「守望」订阅提醒模块的测试邮件。\n当前提醒时区：${swSettings.reminder_timezone}\n每日发送时间：${String(swSettings.reminder_hour).padStart(2, '0')}:00\n发送时间：${nowParts.formatted}`;

  const err = await sender(
    {
      ...siteSettings,
      tg_bot_token: token,
      notification_webhook_enabled: 'false',
      notification_timezone: swSettings.reminder_timezone
    },
    msg,
    {
      event: '守望订阅提醒测试邮件',
      emoji: '✅',
      clients: ['守望订阅管理'],
      count: 1,
      message: msg
    }
  );

  if (err) {
    return { ok: false, error: err };
  }
  return { ok: true, sent_at: nowParts.formatted };
}
