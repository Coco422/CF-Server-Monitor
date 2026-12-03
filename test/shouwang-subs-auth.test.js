import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { APP_PASSWORD_HEADER, generateToken } from '../src/middleware/auth.js';
import { clearSiteSettingsCache } from '../src/utils/settings.js';
import { clearShouwangSettingsCache } from '../src/shouwang/subs/db.js';
import { createPasskeyTestDb } from './passkey-d1.js';

const API_SECRET = 'shouwang-test-secret-0123456789';
const JWT_SECRET = '0123456789abcdef0123456789abcdef';
const APP_PASSWORD = 'app-pass-0123456789';

async function setupEnv(siteOverrides = {}) {
  clearSiteSettingsCache();
  const db = await createPasskeyTestDb();
  await db.prepare('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)').run();
  const siteOptions = {
    is_public: 'true',
    jwt_secret: JWT_SECRET,
    app_password: APP_PASSWORD,
    turnstile_enabled: 'true',
    turnstile_secret_key: 'dummy-turnstile-secret',
    tg_bot_token: 'smtp://user%40example.com:pass@smtp.example.com:465?from=user@example.com&to=to@example.com&secure=tls',
    ...siteOverrides
  };
  await db.prepare("INSERT INTO settings (key, value) VALUES ('site_options', ?)").bind(JSON.stringify(siteOptions)).run();
  const env = { DB: db, API_SECRET };
  const token = await generateToken(env, siteOptions);
  return { db, env, siteOptions, token };
}

test('all /api/shouwang/* endpoints reject unauthenticated and X-App-Password requests with 401', async () => {
  const { db, env } = await setupEnv();
  try {
    const cases = [
      ['GET', '/api/shouwang/subs'],
      ['POST', '/api/shouwang/subs'],
      ['PUT', '/api/shouwang/subs/sub-1'],
      ['DELETE', '/api/shouwang/subs/sub-1'],
      ['POST', '/api/shouwang/subs/sub-1/renew'],
      ['GET', '/api/shouwang/subs/export'],
      ['POST', '/api/shouwang/subs/import'],
      ['GET', '/api/shouwang/subs/settings'],
      ['PUT', '/api/shouwang/subs/settings'],
      ['POST', '/api/shouwang/subs/reminders/dry-run'],
      ['POST', '/api/shouwang/subs/reminders/test-email'],
      ['GET', '/api/shouwang/unknown']
    ];

    for (const [method, path] of cases) {
      const anonRes = await worker.fetch(new Request(`https://watch.example.com${path}`, { method }), env, {});
      assert.equal(anonRes.status, 401, `expected 401 for anonymous ${method} ${path}`);
      assert.equal(anonRes.headers.get('Cache-Control'), 'no-store');

      // X-App-Password must NEVER authorize subscription management
      const appRes = await worker.fetch(new Request(`https://watch.example.com${path}`, {
        method,
        headers: { [APP_PASSWORD_HEADER]: APP_PASSWORD }
      }), env, {});
      assert.equal(appRes.status, 401, `expected 401 for X-App-Password on ${method} ${path}`);
    }
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});

test('admin JWT supports full CRUD, quick renew, export/import, and bypasses global Turnstile', async () => {
  const { db, env, token } = await setupEnv();
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`
  };

  try {
    // 1. Create subscription (with month-end date to test clamping on renew)
    const createRes = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Cloud Storage',
        category: '云服务',
        price: 68,
        currency: 'CNY',
        cycle_type: 'month',
        start_date: '2026-01-31',
        due_date: '2026-01-31',
        auto_renew: true,
        remind_days: [7, 3, 1, 0],
        notes: '主账号'
      })
    }), env, {});
    assert.equal(createRes.status, 200);
    assert.equal(createRes.headers.get('Cache-Control'), 'no-store');
    const created = await createRes.json();
    assert.equal(created.success, true);
    const subId = created.subscription.id;
    assert.equal(created.subscription.price, 68);
    assert.deepEqual(created.subscription.remind_days, [7, 3, 1, 0]);

    // 2. List via Cookie auth as well
    const listRes = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs', {
      headers: { Cookie: `cfsm_auth=${token}` }
    }), env, {});
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.subscriptions.length, 1);
    assert.equal(listBody.summary.enabled, 1);
    assert.equal(listBody.summary.monthly_by_currency.CNY, 68);
    assert.equal(listBody.summary.yearly_by_currency.CNY, 816);
    assert.equal(listBody.smtp_configured, true);

    // 3. Renew once: 2026-01-31 + 1 month => 2026-02-28 (clamped safely)
    const renewRes = await worker.fetch(new Request(`https://watch.example.com/api/shouwang/subs/${subId}/renew`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ count: 1 })
    }), env, {});
    assert.equal(renewRes.status, 200);
    const renewed = await renewRes.json();
    assert.equal(renewed.previous_due_date, '2026-01-31');
    assert.equal(renewed.due_date, '2026-02-28');

    // 4. Update to custom_days & validate invalid input rejection
    const badUpdateRes = await worker.fetch(new Request(`https://watch.example.com/api/shouwang/subs/${subId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ due_date: '2026-02-30' })
    }), env, {});
    assert.equal(badUpdateRes.status, 400);

    const updateRes = await worker.fetch(new Request(`https://watch.example.com/api/shouwang/subs/${subId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ cycle_type: 'custom_days', cycle_days: 45, price: 90 })
    }), env, {});
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.subscription.cycle_type, 'custom_days');
    assert.equal(updated.subscription.cycle_days, 45);
    assert.equal(updated.subscription.price, 90);

    // 5. Dedicated SMTP stored in sw_settings must never leak in API or export JSON
    const saveSmtpRes = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs/settings', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        smtp_url: 'smtp://resend:re_never_leak_token@smtp.resend.com:465?from=a@example.com&to=b@example.com&secure=tls'
      })
    }), env, {});
    assert.equal(saveSmtpRes.status, 200);
    const saveSmtpText = await saveSmtpRes.text();
    assert.equal(saveSmtpText.includes('re_never_leak_token'), false);
    const saveSmtpBody = JSON.parse(saveSmtpText);
    assert.equal(saveSmtpBody.smtp_source, 'dedicated');
    assert.equal(saveSmtpBody.smtp_summary.host, 'smtp.resend.com');

    // Export JSON must also never leak smtp_url
    const exportRes = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs/export', {
      headers: authHeaders
    }), env, {});
    assert.equal(exportRes.status, 200);
    const exportRaw = await exportRes.text();
    assert.equal(exportRaw.includes('re_never_leak_token'), false);
    assert.equal(exportRaw.includes('smtp_url'), false);
    const exported = JSON.parse(exportRaw);
    assert.equal(exported.version, 1);
    assert.equal(exported.subscriptions.length, 1);

    // 6. Import legacy v2 array in merge mode
    const importRes = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs/import', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mode: 'merge',
        data: [
          {
            id: 'v2-item-1',
            name: 'Domain Renewal',
            category: '域名',
            expiryDate: '2026-12-31T00:00:00.000Z',
            periodValue: 1,
            periodUnit: 'year',
            amount: 10.44,
            currency: 'USD',
            reminderUnit: 'day',
            reminderValue: 14,
            isActive: true,
            autoRenew: false
          }
        ]
      })
    }), env, {});
    assert.equal(importRes.status, 200);
    const imported = await importRes.json();
    assert.equal(imported.inserted, 1);
    assert.equal(imported.updated, 0);

    // 7. Test-email guard requires confirm: true
    const unconfirmedTestMail = await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs/reminders/test-email', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    }), env, {});
    assert.equal(unconfirmedTestMail.status, 400);

    // 8. Delete subscription
    const delRes = await worker.fetch(new Request(`https://watch.example.com/api/shouwang/subs/${subId}`, {
      method: 'DELETE',
      headers: authHeaders
    }), env, {});
    assert.equal(delRes.status, 200);

    const listAfterDel = await (await worker.fetch(new Request('https://watch.example.com/api/shouwang/subs', {
      headers: authHeaders
    }), env, {})).json();
    assert.equal(listAfterDel.subscriptions.length, 1);
    assert.equal(listAfterDel.subscriptions[0].id, 'v2-item-1');
  } finally {
    clearShouwangSettingsCache(db);
    db.close();
  }
});
