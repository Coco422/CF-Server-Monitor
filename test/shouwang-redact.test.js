import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_REDACTED_BILLING_FIELDS,
  redactServerBillingFields,
  redactServersPayload
} from '../src/shouwang/redact.js';
import { handleServerAPI, handleServersAPI } from '../src/handlers/dashboard.js';
import { APP_PASSWORD_HEADER, generateToken } from '../src/middleware/auth.js';
import { clearServerDetailCache, clearServersListCache } from '../src/utils/cache.js';
import { clearSiteSettingsCache } from '../src/utils/settings.js';

const APP_PASSWORD = 'app-pass-0123456789';
const JWT_SECRET = '0123456789abcdef0123456789abcdef';

function createServer(id = 'srv-1') {
  return {
    id,
    name: 'Node-01',
    server_group: 'Default',
    region: 'HK',
    tags: 'prod',
    note: 'internal-note',
    price: '128.50',
    billing_cycle: 'year',
    auto_renewal: '1',
    currency: '¥',
    expire_date: '2026-12-31',
    traffic_limit: '1000',
    traffic_calc_type: 'total',
    reset_day: 1,
    collect_interval: 1,
    report_interval: 60,
    wss_report_interval: 2,
    ping_mode: 'tcp',
    is_hidden: '0',
    sort_order: 0,
    history_partition_id: 1,
    timestamp: Date.now()
  };
}

function createDashboardDb(servers) {
  const normalizeSql = (sql) => String(sql).replace(/\s+/g, ' ').trim();
  function prepare(sql) {
    const text = normalizeSql(sql);
    const statement = {
      args: [],
      bind(...values) {
        statement.args = values;
        return statement;
      },
      async first() {
        if (/^SELECT \* FROM servers WHERE id = \?$/.test(text)) {
          return servers.find(server => server.id === statement.args[0]) || null;
        }
        return null;
      },
      async all() {
        if (/^SELECT \* FROM servers ORDER BY sort_order ASC$/.test(text)) {
          return { results: servers.map(server => ({ ...server })) };
        }
        return { results: [] };
      },
      async run() {
        return { success: true };
      }
    };
    return statement;
  }
  return { prepare, batch: async () => [] };
}

function resetCaches() {
  clearSiteSettingsCache();
  clearServersListCache();
  clearServerDetailCache();
}

test('redactServerBillingFields strips all billing fields for unauthenticated callers', () => {
  const server = createServer();
  const redacted = redactServerBillingFields(server, false);
  for (const field of PUBLIC_REDACTED_BILLING_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(redacted, field), false, `expected ${field} removed`);
  }
  assert.equal(redacted.name, 'Node-01');
  assert.equal(redacted.traffic_limit, '1000');
  // Original object must not be mutated
  assert.equal(server.price, '128.50');
  assert.equal(server.expire_date, '2026-12-31');
});

test('redactServerBillingFields keeps billing fields when canViewPrivate is true', () => {
  const server = createServer();
  const kept = redactServerBillingFields(server, true);
  assert.equal(kept.price, '128.50');
  assert.equal(kept.expire_date, '2026-12-31');
  assert.equal(kept.auto_renewal, '1');
  assert.equal(kept.billing_cycle, 'year');
  assert.equal(kept.currency, '¥');
});

test('GET /api/servers strips billing fields and disables show_price/show_expire when unauthenticated', async () => {
  resetCaches();
  const env = { DB: createDashboardDb([createServer()]), API_SECRET: 'secret-123456' };
  const sys = {
    is_public: 'true',
    show_price: 'true',
    show_expire: 'true',
    show_tf: 'true',
    show_three_net_details: 'false',
    jwt_secret: JWT_SECRET,
    app_password: APP_PASSWORD
  };

  const res = await handleServersAPI(new Request('https://watch.example.com/api/servers'), env, sys);
  assert.equal(res.status, 200);
  const raw = await res.text();
  for (const field of PUBLIC_REDACTED_BILLING_FIELDS) {
    assert.equal(raw.includes(`"${field}"`), false, `unauthenticated /api/servers leaked ${field}`);
  }
  assert.equal(raw.includes('128.50'), false);
  assert.equal(raw.includes('2026-12-31'), false);

  const body = JSON.parse(raw);
  assert.equal(body.servers.length, 1);
  assert.equal(body.sysConfig.show_price, false);
  assert.equal(body.sysConfig.show_expire, false);
  assert.equal(body.sysConfig.show_tf, true);
});

test('GET /api/servers preserves billing fields for admin JWT and valid X-App-Password', async () => {
  resetCaches();
  const env = { DB: createDashboardDb([createServer()]), API_SECRET: 'secret-123456' };
  const sys = {
    is_public: 'true',
    show_price: 'true',
    show_expire: 'true',
    show_tf: 'true',
    show_three_net_details: 'false',
    jwt_secret: JWT_SECRET,
    app_password: APP_PASSWORD
  };

  const token = await generateToken(env, sys);
  const jwtRes = await handleServersAPI(
    new Request('https://watch.example.com/api/servers', {
      headers: { Authorization: `Bearer ${token}` }
    }),
    env,
    sys
  );
  const jwtBody = await jwtRes.json();
  assert.equal(jwtBody.servers[0].price, '128.50');
  assert.equal(jwtBody.servers[0].expire_date, '2026-12-31');
  assert.equal(jwtBody.servers[0].auto_renewal, '1');
  assert.equal(jwtBody.sysConfig.show_price, true);
  assert.equal(jwtBody.sysConfig.show_expire, true);

  const appRes = await handleServersAPI(
    new Request('https://watch.example.com/api/servers', {
      headers: { [APP_PASSWORD_HEADER]: APP_PASSWORD }
    }),
    env,
    sys
  );
  const appBody = await appRes.json();
  assert.equal(appBody.servers[0].price, '128.50');
  assert.equal(appBody.servers[0].expire_date, '2026-12-31');
  assert.equal(appBody.sysConfig.show_price, true);
});

test('GET /api/server strips billing fields when unauthenticated and keeps them when authenticated', async () => {
  resetCaches();
  const env = { DB: createDashboardDb([createServer('srv-1')]), API_SECRET: 'secret-123456' };
  const sys = {
    is_public: 'true',
    jwt_secret: JWT_SECRET,
    app_password: APP_PASSWORD
  };

  const anonRes = await handleServerAPI(
    new Request('https://watch.example.com/api/server?id=srv-1'),
    env,
    sys
  );
  assert.equal(anonRes.status, 200);
  const anonRaw = await anonRes.text();
  for (const field of PUBLIC_REDACTED_BILLING_FIELDS) {
    assert.equal(anonRaw.includes(`"${field}"`), false, `unauthenticated /api/server leaked ${field}`);
  }
  assert.equal(anonRaw.includes('128.50'), false);
  assert.equal(anonRaw.includes('2026-12-31'), false);

  const token = await generateToken(env, sys);
  const authRes = await handleServerAPI(
    new Request('https://watch.example.com/api/server?id=srv-1', {
      headers: { Cookie: `cfsm_auth=${token}` }
    }),
    env,
    sys
  );
  assert.equal(authRes.status, 200);
  const authBody = await authRes.json();
  assert.equal(authBody.price, '128.50');
  assert.equal(authBody.expire_date, '2026-12-31');
  assert.equal(authBody.billing_cycle, 'year');
  assert.equal(authBody.currency, '¥');
  assert.equal(authBody.auto_renewal, '1');
});

test('redactServersPayload handles null/empty payloads safely', () => {
  assert.equal(redactServersPayload(null, false), null);
  assert.deepEqual(redactServersPayload({ servers: [] }, false), { servers: [] });
});
