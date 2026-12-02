# 守望（Shouwang）架构与接线笔记（阶段 0 基线）

> 生成时间：2026-12-03（Asia/Shanghai）
> 分支：`watch`（切自 `main` = `upstream/main` = `a1c78a5fb77c83e4a151f73167e959de1985d0f5`）
> 上游文档版本：`2.8.8 Beta2`（`package.json` 版本 `2.8.7`）

---

## 1. 环境与基线验证结果

| 项目 | 结果 | 说明 |
|---|---|---|
| 仓库与分支 | ✅ 已核实 | `origin` = `Coco422/CF-Server-Monitor`，`upstream` = `huilang-me/CF-Server-Monitor`；`main` 与 `upstream/main` 均为 `a1c78a5fb77c83e4a151f73167e959de1985d0f5`；已切出 `watch` 分支 |
| Node / npm / Wrangler | ✅ 已核实 | Node `v22.22.1`（≥ 20）、npm `10.9.4`、本地 `wrangler 4.120.0` |
| `npm ci` | ✅ 通过 | 108 packages |
| `npm run build:frontend` | ✅ 通过 | 产出 `dist/dashboard.html` 与 `dist/static/*`（919ms） |
| `npm run test:agent-config` | ✅ 通过 | `agent config tests passed` |
| `npm run test:history-query` | ✅ 通过 | 6/6 pass |
| `npm test` | ⚠️ 264/265 pass | 唯一失败为 `test/frontend-live-socket.test.js:36`：本机未安装 `mkcert`，Vite 测试启动时 `vite-plugin-mkcert` 无 token 请求 `https://api.github.com/repos/FiloSottile/mkcert/releases/latest` 触发 GitHub 403 限流，与代码逻辑无关 |

---

## 2. 要接线的上游文件及精确行数（最小冲突清单）

总计仅触碰 **4 个上游文件（约 20 行接线代码）**，其余所有守望代码均放在新目录 `src/shouwang/`、`src/frontend/views/shouwang/`、`shouwang/` 中。

| 上游文件 | 接线位置（行号） | 预计改动量 | 接线内容与说明 |
|---|---|---|---|
| `src/index.js` | `L1-30`（import）<br>`L237-241`（Turnstile bypass）<br>`L460-462`（路由分发）<br>`L498-499`（每小时 cron） | ~7 行 | 1. 导入 `handleShouwangAPI`、`runShouwangHourlyCron`。<br>2. 在 `isTurnstileBypassed` 中放行 `/api/shouwang/` 前缀（与 `/admin/api` 一致，由守望自身强制要求管理员 JWT）。<br>3. 在 `routes` 精确匹配循环后增加 `/api/shouwang/` 前缀路由分发并套用 `applyCors`。<br>4. 在 `cron === '0 * * * *'` 分支 `checkExpiringServers` 之后追加 1 行 `runShouwangHourlyCron`（内部吞错，绝不影响监控）。 |
| `src/handlers/dashboard.js` | `L1-17`（import）<br>`L209`（`handleServerAPI` 出口）<br>`L301`（`handleServersAPI` 出口） | 3 行 | 1. 导入 `src/shouwang/redact.js` 的脱敏函数。<br>2. 在 `handleServerAPI` 返回前对 `!canViewPrivate` 剔除账单字段（`price`、`billing_cycle`、`auto_renewal`、`currency`、`expire_date`）。<br>3. 在 `handleServersAPI` 返回前对 `!canViewPrivate` 剔除上述字段，并将 `sysConfig.show_price` 与 `sysConfig.show_expire` 置为 `false`（已登录 / 合法 `X-App-Password` 保持上游原行为）。 |
| `src/frontend/router/index.js` | `L8-24`（`routes` 数组） | 5 行 | 新增 `{ path: '/subs', name: 'Subscriptions', component: () => import('../views/shouwang/Subscriptions.vue') }`。 |
| `src/frontend/components/TerminalHeader.vue` | `L53-58`（右上角导航栏）<br>`L62-85`（script） | ~7 行 | 复用 `isAdminLoggedIn()`（`src/frontend/utils/http.js:259`，纯本地检查，0 API 请求），登录后在顶栏展示「订阅」入口链接 `href="/#/subs"`。 |

### 明确不改动的上游文件（0 行改动）

- **严禁改动**：`src/database/schema.js`、`src/handlers/update.js`、`src/durable/MetricsBroadcaster.js`、`src/middleware/auth.js`、`src/services/notification.js`、`src/database/updateDatabase.js`、`wrangler.toml`。
- **无需改动**：
  - `src/frontend/views/Dashboard.vue` / `ServerDetail.vue`：经审计，当 `/api/servers` 返回 `sysConfig.show_price = false`、`show_expire = false` 且 `server.expire_date` 被剔除后，`Dashboard.vue:146-156`（剩余价值卡片）与 `ServerDetail.vue:55-58`（到期项）会自动隐藏，无需改上游前端组件。
  - `src/frontend/locales/*.js`：`test/i18n-locales.test.js:21-57` 强校验 7 种语言文件 key 完全一致；守望新增页面文案直接放在 `src/frontend/views/shouwang/` 内（中文），零改动上游语言文件。
  - 独立部署配置放 `wrangler.shouwang.toml`，不改 `wrangler.toml`。

---

## 3. 核实的上游机制与复用方案

1. **账单字段暴露面审计（阶段 3 依据）**
   - 仅 `/api/servers`（`src/handlers/dashboard.js:212-302`）与 `/api/server`（`L181-210`）返回 `servers` 表账单字段：`price`、`billing_cycle`、`auto_renewal`、`currency`、`expire_date`（`withoutPrivateServerFields` 目前只删了 `bandwidth`、`note`、`auto_update`）。
   - `/api/history/all`（`src/utils/historyFields.js:15-48`）、`/api/ws`（`BROADCAST_DELETE_FIELDS` `L68-86`）、`/api/config`（`src/index.js:319-351`）均不含账单字段。
2. **管理员鉴权复用**
   - 直接调用 `checkAuth(request, env, sys)` 与 `simpleAuthResponse()`（`src/middleware/auth.js:134,236`），同时兼容 `Authorization: Bearer <jwt>` 与同域 `cfsm_auth` HttpOnly Cookie；**不接受** `X-App-Password`。
   - 前端请求复用 `src/frontend/utils/http.js`（自动附带 JWT 与 `credentials: 'include'`，401 自动清 token 跳 `/admin`）。
3. **惰性建表模式（核实自 `src/handlers/passkey.js:44-87`）**
   - 上游 Passkey 使用 `const initializedDatabases = new WeakSet()` + `db.batch([...CREATE TABLE IF NOT EXISTS...])`，**严禁跨请求共享进行中的 D1 Promise**（Cloudflare Workers I/O 归属单次请求）。
   - 守望 `sw_subscriptions` / `sw_reminder_log` 表完全沿用该 `WeakSet` 惰性建表模式，并将幂等 DDL 同步存档于 `shouwang/migrations/`。
4. **SMTP 邮件复用（核实自 `src/services/notification.js:655-886`）**
   - 上游 SMTP 存于 `site_options.tg_bot_token`（`smtp://...` 前缀），直接复用 `sendNotification(siteSettings, msg, context)` 即可走 `cloudflare-smtp` 与重试逻辑（注意仅支持纯文本且会剔除 `*`，端口仅允许 465/587）。
5. **路由与主题注意项**
   - `src/frontend/router/adminEntryUrl.js:34-44` 会把所有 `/admin` 路径归一化为 `/admin#/admin`，因此订阅页链接必须指向根路径 `/#/subs`（不可写成 `/admin#/subs`）。
   - `src/handlers/frontend.js:493-495` 仅对 `/admin` 强制走内置前端；使用内置默认主题（`theme_url` 为空）时 `/#/subs` 正常由内置前端渲染。
6. **D1 与 DO 消耗铁律**
   - 不在 `/update`、每分钟 cron（`*/1 * * * *`）或前端轮询中增加任何 D1 读写。
   - 每小时 cron 中的订阅提醒先按 `Asia/Shanghai` 判断是否命中目标发送小时（默认 `09`），其余 23 小时直接短路返回（0 次订阅表 D1 查询）。
   - `metrics_history` 分区 ID 乘数核实为 `HISTORY_PARTITION_MULTIPLIER = 10000000000000`（`src/database/indexOptimization.js:4`），阶段 2 将在导出副本上核对 `MIN(id) > 10000000000000`。

---

## 4. 阶段 1 核实记录（已完成）

- **核实对象**：Ray 本机旧部署目录（HEAD = `93cb624b2539900b0c3cf8f36e2b0fe0f8cde302`，`2026-08-28 23:54:50 +08:00`）。
- **卡顿原因**：416 个仓库文件中有 73 个处于 macOS iCloud `compressed,dataless` 卸载状态，触发 `git status` 同步拉取导致阻塞。
- **逐文件核对结果**：
  - 文件集合与上游 `93cb624` 完全一致（新增文件 0、缺失文件 0）。
  - 全部 343 个本地实体文件与 `93cb624` 逐一比对 SHA-256，**仅 `wrangler.toml` 有差异**。
  - 全部 73 个 `dataless` 文件大小与 `93cb624` 完全一致，且修改时间均为初次克隆时段（`2026-09-02 00:22-00:23`），未做过任何修改。
  - `wrangler.toml` 差异仅两处：新增 `routes = [{ pattern = "monitor.anluoying.com", custom_domain = true }]` 与 D1 `database_id = "a3538268-d2fe-48f1-825e-fef0e7e24cae"`（`keep_vars = true` 在 `93cb624` 已存在）。
- **结论**：✅ 线上无任何额外源码定制需要回迁保留。

### 补充说明（阶段 0 本地全量测试与阶段 2 前置）
- 通过 `brew install mkcert` 并以 `TRUST_STORES=none`（不写入系统钥匙串、无需 sudo）预生成本地 dev 证书缓存后，`npm test` 已 **265/265 全绿**。
- `npx wrangler whoami` 返回登录令牌已过期（非交互环境无法自动刷新），阶段 2 远程只读导出与预览部署需先由 Ray 在交互终端执行 `npx wrangler login`。
