import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearShouwangSettingsCache,
  getSubscriptionById,
  saveShouwangSettings,
  upsertSubscription
} from '../src/shouwang/subs/db.js';
import {
  dryRunSubscriptionReminders,
  overrideSmtpRecipient,
  runShouwangHourlyCron,
  sendSubscriptionTestEmail
} from '../src/shouwang/subs/reminder.js';
import { createPasskeyTestDb } from './passkey-d1.js';

const SMTP_SITE_SETTINGS = {
  tg_bot_token: 'smtp://sender%40example.com:secret@smtp.example.com:465?from=sender@example.com&to=default@example.com&secure=tls',
  notification_webhook_enabled: 'false',
  notification_timezone: 'Asia/Shanghai'
};

async function seedSubs(db) {
  const now = Date.parse('2026-12-03T01:00:00Z'); // 09:00 Asia/Shanghai
  await upsertSubscription(db, {
    id: 'sub-7d',
    name: 'VPN Service',
    category: '网络',
    price: 99,
    currency: 'CNY',
    cycle_type: 'year',
    cycle_days: null,
    start_date: '2025-12-10',
    due_date: '2026-12-10', // +7 days from 2026-12-03
    auto_renew: 0,
    notes: '',
    remind_days: [7, 3, 1, 0],
    enabled: 1,
    created_at: now,
    updated_at: now
  });
  await upsertSubscription(db, {
    id: 'sub-today',
    name: 'Domain A',
    category: '域名',
    price: 10.44,
    currency: 'USD',
    cycle_type: 'year',
    cycle_days: null,
    start_date: '2025-12-03',
    due_date: '2026-12-03', // 0 days from 2026-12-03
    auto_renew: 0,
    notes: '',
    remind_days: [3, 0],
    enabled: 1,
    created_at: now,
    updated_at: now
  });
  await upsertSubscription(db, {
    id: 'sub-disabled',
    name: 'Disabled Sub',
    category: '测试',
    price: 10,
    currency: 'CNY',
    cycle_type: 'month',
    cycle_days: null,
    start_date: '2026-11-03',
    due_date: '2026-12-03',
    auto_renew: 0,
    notes: '',
    remind_days: [0],
    enabled: 0,
    created_at: now,
    updated_at: now
  });
  await upsertSubscription(db, {
    id: 'sub-auto-past',
    name: 'Auto Cloud',
    category: '云服务',
    price: 30,
    currency: 'CNY',
    cycle_type: 'month',
    cycle_days: null,
    start_date: '2026-11-01',
    due_date: '2026-12-01', // past due with auto_renew=1 -> rolls to 2027-01-01
    auto_renew: 1,
    notes: '',
    remind_days: [7, 1],
    enabled: 1,
    created_at: now,
    updated_at: now
  });
}

test('hourly cron respects Asia/Shanghai target hour and short-circuits outside hour', async () => {
  const db = await createPasskeyTestDb();
  try {
    await seedSubs(db);
    await saveShouwangSettings(db, {
      reminder_enabled: 'true',
      reminder_timezone: 'Asia/Shanghai',
      reminder_hour: '9'
    });

    const sentPayloads = [];
    const mockSend = async (settings, msg, ctx) => {
      sentPayloads.push({ settings, msg, ctx });
      return undefined;
    };

    // 2026-12-03 00:00 UTC == 08:00 Asia/Shanghai -> must skip!
    const early = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T00:00:00Z'),
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: mockSend
    });
    assert.equal(early.skipped, true);
    assert.equal(early.reason, 'outside_hour');
    assert.equal(sentPayloads.length, 0);

    // 2026-12-03 01:00 UTC == 09:00 Asia/Shanghai -> fires once!
    const hit = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T01:00:00Z'),
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: mockSend
    });
    assert.equal(hit.skipped, false);
    assert.equal(hit.sent, 2); // sub-7d & sub-today (sub-disabled skipped)
    assert.equal(hit.autoRenewed, 1); // sub-auto-past rolled forward
    assert.equal(sentPayloads.length, 1);
    assert.match(sentPayloads[0].msg, /VPN Service/);
    assert.match(sentPayloads[0].msg, /Domain A/);
    assert.doesNotMatch(sentPayloads[0].msg, /Disabled Sub/);

    const rolled = await getSubscriptionById(db, 'sub-auto-past');
    assert.equal(rolled.due_date, '2027-01-01');

    // Second execution in same hour/day must deduplicate via sw_reminder_log
    const dup = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T01:30:00Z'),
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: mockSend
    });
    assert.equal(dup.sent, 0);
    assert.equal(dup.reason, 'all_deduped');
    assert.equal(sentPayloads.length, 1);

    // Dry-run after sending marks matched items as already_sent and will_send=false
    const dryAfter = await dryRunSubscriptionReminders({ DB: db }, {
      date: '2026-12-03',
      siteSettings: SMTP_SITE_SETTINGS
    });
    assert.equal(dryAfter.matched_count, 2);
    assert.equal(dryAfter.pending_count, 0);
    assert.equal(dryAfter.candidates.every(c => c.already_sent && !c.will_send), true);
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});

test('failed SMTP send does not write sw_reminder_log so retry succeeds', async () => {
  const db = await createPasskeyTestDb();
  try {
    await seedSubs(db);
    let attempts = 0;
    const flakySend = async () => {
      attempts += 1;
      if (attempts === 1) return 'SMTP 临时错误 421';
      return undefined;
    };

    const first = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T01:00:00Z'),
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: flakySend
    });
    assert.equal(first.sent, 0);
    assert.ok(first.error);

    const second = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T01:05:00Z'),
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: flakySend
    });
    assert.equal(second.sent, 2);
    assert.equal(attempts, 2);
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});

test('dry-run never mutates DB or sends emails, and test-email supports temporary recipient override', async () => {
  const db = await createPasskeyTestDb();
  try {
    await seedSubs(db);
    const dry = await dryRunSubscriptionReminders({ DB: db }, {
      date: '2026-12-03',
      siteSettings: SMTP_SITE_SETTINGS
    });
    assert.equal(dry.matched_count, 2);
    assert.equal(dry.pending_count, 2);
    assert.match(dry.preview.subject, /订阅到期提醒（2 项）/);

    const logCount = await db.prepare('SELECT COUNT(*) AS cnt FROM sw_reminder_log').first();
    assert.equal(Number(logCount.cnt), 0);

    // Override recipient helper
    const overridden = overrideSmtpRecipient(SMTP_SITE_SETTINGS.tg_bot_token, 'ray-test@example.com');
    assert.equal(new URL(overridden).searchParams.get('to'), 'ray-test@example.com');
    assert.equal(new URL(SMTP_SITE_SETTINGS.tg_bot_token).searchParams.get('to'), 'default@example.com');

    let capturedTo = '';
    const res = await sendSubscriptionTestEmail({ DB: db }, {
      to: 'ray-test@example.com',
      siteSettings: SMTP_SITE_SETTINGS,
      sendNotificationFn: async (s) => {
        capturedTo = new URL(s.tg_bot_token).searchParams.get('to');
        return undefined;
      }
    });
    assert.equal(res.ok, true);
    assert.equal(capturedTo, 'ray-test@example.com');
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});

test('Plan B: dedicated sw_settings.smtp_url overrides upstream Feishu without mutating upstream channel', async () => {
  const db = await createPasskeyTestDb();
  try {
    await seedSubs(db);
    const dedicatedSmtp = 'smtp://resend:re_secret_test_key@smtp.resend.com:465?from=notice@example.com&to=owner@example.com&secure=tls';
    await saveShouwangSettings(db, {
      reminder_enabled: 'true',
      reminder_timezone: 'Asia/Shanghai',
      reminder_hour: '9',
      smtp_url: dedicatedSmtp
    });
    // Updating reminder_hour without smtp_url must preserve existing dedicated smtp_url
    const afterHourUpdate = await saveShouwangSettings(db, { reminder_hour: '10' });
    assert.equal(afterHourUpdate.smtp_url, dedicatedSmtp);

    const feishuSiteSettings = {
      tg_bot_token: 'https://open.feishu.cn/open-apis/bot/v2/hook/mock-feishu-id',
      notification_webhook_enabled: 'false',
      notification_timezone: 'Asia/Shanghai'
    };

    let capturedToken = '';
    const cronRes = await runShouwangHourlyCron({ DB: db }, {
      now: Date.parse('2026-12-03T02:00:00Z'), // 10:00 Asia/Shanghai
      siteSettings: feishuSiteSettings,
      sendNotificationFn: async (s) => {
        capturedToken = s.tg_bot_token;
        return undefined;
      }
    });
    assert.equal(cronRes.sent, 2);
    assert.equal(capturedToken, dedicatedSmtp);
    // Upstream Feishu config object remains completely untouched
    assert.match(feishuSiteSettings.tg_bot_token, /open\.feishu\.cn/);

    const dry = await dryRunSubscriptionReminders({ DB: db }, {
      date: '2026-12-03',
      siteSettings: feishuSiteSettings
    });
    assert.equal(dry.smtp_configured, true);
    assert.equal(dry.smtp_source, 'dedicated');
    assert.equal(dry.smtp_summary.host, 'smtp.resend.com');
    assert.equal(JSON.stringify(dry).includes('re_secret_test_key'), false);
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});

test('runShouwangHourlyCron isolates unexpected DB failures without throwing', async () => {
  const brokenDb = {
    prepare() { throw new Error('simulated D1 outage'); },
    batch() { throw new Error('simulated D1 outage'); }
  };
  const result = await runShouwangHourlyCron({ DB: brokenDb }, { now: Date.parse('2026-12-03T01:00:00Z') });
  assert.equal(result.sent, 0);
  assert.match(result.error, /simulated D1 outage/);
});
