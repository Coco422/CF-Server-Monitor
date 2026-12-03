# 守望（Shouwang）预览验收报告（阶段 5）

> 更新时间：2026-12-03（Asia/Shanghai）
> 分支：`watch`（基于上游 `main` = `a1c78a5fb77c83e4a151f73167e959de1985d0f5`）
> 预览地址：`https://shouwang-preview.ray281868.workers.dev`（独立预览 Worker，**`crons = []`**，无真实通知渠道）
> 安全说明：本文不含任何密钥、邮箱、服务器主机名/IP 或个人订阅明细。

---

## 1. 上游文件改动清单（最小冲突原则）

全仓库仅触碰 **4 个上游文件**（合计 `+29 / -6` 行），其余全部位于独立目录：

| 上游文件 | 变更行数 | 用途 |
|---|---|---|
| `src/index.js` | `+8 / -0` | 挂接 `/api/shouwang/` 路由（免全局 Turnstile，由模块内部强校验管理员 JWT）与每小时 cron 末尾 1 行调用 |
| `src/handlers/dashboard.js` | `+3 / -2` | `/api/servers` 与 `/api/server` 出口处对未登录且无合法 `X-App-Password` 响应执行账单字段脱敏 |
| `src/frontend/router/index.js` | `+5 / -0` | 新增 `/subs` 路由指向 `src/frontend/views/shouwang/Subscriptions.vue` |
| `src/frontend/components/TerminalHeader.vue` | `+13 / -4` | 登录后在顶栏显示 `/#/subs` 入口链接与首页/后台导航切换 |

### 新增文件清单
- 后端模块：`src/shouwang/redact.js`、`src/shouwang/index.js`、`src/shouwang/subs/{dates,v2Converter,db,reminder,handler}.js`
- 前端页面：`src/frontend/views/shouwang/{Subscriptions.vue,subsApi.js}`
- 运维/迁移/文档：`wrangler.shouwang.toml`、`shouwang/migrations/0001_init_subs.sql`、`shouwang/scripts/import-kv-subs.mjs`、`shouwang/{NOTES,THIRD_PARTY,UPSTREAM-MERGE,DEPLOY,PREVIEW-REPORT}.md`
- 单元测试：`test/shouwang-{redact,subs-auth,subs-reminder,kv-import}.test.js`

---

## 2. 自动化测试与构建结果

| 检查项 | 结果 | 详情 |
|---|---|---|
| 上游 `npm test` | ✅ 265/265 通过 | 0 fail |
| 上游 `npm run test:agent-config` | ✅ 通过 | `agent config tests passed` |
| 上游 `npm run test:history-query` | ✅ 6/6 通过 | 0 fail |
| 守望 `node --test test/shouwang-*.test.js` | ✅ 14/14 通过 | 覆盖账单脱敏、401 鉴权（含拒绝 `X-App-Password`）、CRUD/续费/导入导出、Asia/Shanghai 时区与去重、失败重试不落去重表、KV v2→D1 幂等 SQL 与匿名对账 |
| `npm run build:frontend` | ✅ 通过 | `Subscriptions` 独立懒加载拆包（JS 9.73 kB gzip / CSS 2.02 kB gzip），不影响看板首屏体积 |

---

## 3. 阶段 2–4 预览实例实测验收记录

### 阶段 2：备份与纯上游 `main` 预览基线（版本 `67071574`）
- ✅ 只读备份已落盘仓库外（76 MB D1 SQL、Time Travel 书签 `0000024c-00000148-00005135-8a455beee03c8722d4d519fa8a5439d6`、线上回滚版本 `65bf0b8e-fc04-4990-a06a-38773c0eb00e`、旧 KV 导出）。
- ✅ 预览登录成功；看板显示 9 台服务器与最近 24h 历史数据。
- ✅ `POST /updateDatabase` 成功（`databaseUpgradeSuccess`：`servers` +6 列、`metrics_history`/`old` +16 列，0 报错）。
- ✅ `metrics_history` `MIN(id) = 10261129000200`（`metrics_history_old` `MIN(id) = 10261122000202`），均 `> 10000000000000`。
- ✅ 模拟旧版 Agent `1.0.3` 无 schema 头 `POST /update` 返回 `200 OK`（`text/plain`）并成功写入历史行。
- ✅ 预览 Worker `crons = []`、通知渠道字段全部为空、DO `/__do/health` 返回 `{"ok":true}`。

### 阶段 3：看板品牌与账单脱敏（`watch` 版本 `d4a930a9`）
- ✅ 首页 `<title>守望</title>`，`/api/config` 返回 `site_title: "守望"`、`is_public: true`。
- ✅ 未登录 `GET /api/servers` 与 `GET /api/server?id=...` 原始响应均不含 `price`、`billing_cycle`、`auto_renewal`、`currency`、`expire_date`（`show_price: false`、`show_expire: false`）。
- ✅ 管理员 JWT 登录后 `/api/servers` 与 `/api/server?id=...` 完整保留账单字段（8 台含价格、7 台含到期日）。

### 阶段 4：订阅模块与旧 KV 迁移实测
- ✅ 未登录访问全部 `/api/shouwang/*` 端点一律返回 `401` 且带 `Cache-Control: no-store`。
- ✅ 11 条旧 KV 订阅通过 `shouwang/scripts/import-kv-subs.mjs` 导入预览库，匿名对账 11/11 全一致（`CNY 686.19` == `CNY 686.19`，折合月度 `CNY 113.97` / 年度 `CNY 1368.43`）：

| # | ID后6位 | 到期日 | 到期核对 | 价格 | 价格核对 | 币种 | 周期 | 启用 | 自动续费 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 966916 | 2026-12-24 | OK | 6 | OK | CNY | month | Y | Y |
| 2 | 513593 | 2035-11-18 | OK | 52 | OK | CNY | 3650d | Y | N |
| 3 | 569016 | 2026-12-17 | OK | 71.55 | OK | CNY | year | Y | N |
| 4 | 989649 | 2026-12-22 | OK | 81 | OK | CNY | quarter | Y | N |
| 5 | 201464 | 2027-11-02 | OK | 93.5 | OK | CNY | year | Y | N |
| 6 | 254618 | 2027-07-04 | OK | 93.5 | OK | CNY | year | Y | N |
| 7 | 318942 | 2027-09-28 | OK | 98 | OK | CNY | 730d | Y | N |
| 8 | 376061 | 2026-12-24 | OK | 21 | OK | CNY | month | Y | Y |
| 9 | 439030 | 2027-03-22 | OK | 88 | OK | CNY | year | Y | N |
| 10 | 455785 | 2027-12-02 | OK | 60 | OK | CNY | year | Y | Y |
| 11 | 759732 | 2026-12-05 | OK | 21.64 | OK | CNY | month | Y | Y |

- ✅ Dry-Run 接口实测正常（`2026-12-03` 命中 0 项；`2026-12-17` 命中 2 项并生成邮件主题与正文预览；执行后 `sw_reminder_log` 仍为 0 行）。
- ✅ CRUD + 续费顺延端到端往返验证通过（临时测试条目已清理，库内维持 11 条）。
- ✅ `watch` 分支上模拟旧版 Agent `1.0.3` `POST /update` 仍返回 `200 OK`，未触碰任何 `sw_*` 表。
- ✅ 真实测试邮件验收通过（Ray 已在预览站通过迁自旧 `subs` 的 Resend SMTP 实测收信成功）；并已按 Ray 选择升级为**方案 B**（独立 `sw_settings.smtp_url` 优先于上游通道，保留线上飞书机器人用于服务器离线/到期告警，且 API 与 JSON 导出严禁回传密钥明文）。

---

## 4. 免费档容量实测（预览库 `shouwang-preview-db`）

来自 `npx wrangler d1 info shouwang-preview-db` 实测（含 7,722 行一次性初始种子导入与全套冒烟验证）：

| 指标 | 预览实测 | 免费档日上限 | 评估 |
|---|---|---|---|
| D1 存储体积 | `2.73 MB`（7 张表） | `5 GB` | 极充裕（< 0.1%） |
| D1 24h 行读 | `23,351` 行（54 次查询） | `5,000,000` 行/天 | 极充裕（0.47%） |
| D1 24h 行写 | `7,745` 行（其中 7,722 为一次性导入，实际业务冒烟写入仅 ~23 行） | `100,000` 行/天 | 新增订阅读写极低，`/update` 零增量 |
| Cron Triggers | 预览 `0` 个；正式切换沿用线上 `2` 个（账户总计仍 `3/5`） | `5` 个/账户 | 不新增 Cron |
| DO 状态 | `/__do/health` 正常（0 空闲连接） | 免费档 SQLite DO | 正式切换后观察后台「Cloudflare 用量」DO GB-s 曲线，必要时收窄 WSS 时段 |

---

## 5. 已知风险与切换前提示

1. **真实邮件端到端验证**：预览环境尚未配置 SMTP（防止误发）；如需在预览阶段实测发信，可在预览后台「设置 → 通知」填入 SMTP 配置并在 `#/subs`「提醒预览 / 设置」中填写测试收件人手动点击「发送测试邮件」。
2. **线上切换时机（阶段 6）**：仅在你走完预览验收并明确同意后执行，建议低峰期原地升级 `cf-server-monitor`（切换前再做一次 D1 导出 + Time Travel 书签，先保活 `monitor.anluoying.com` 观察 30 分钟，确认无误后再挂载 `watch.anluoying.com` 并导入订阅）。
3. **第三方主题边界**：使用内置默认主题（`theme_url` 为空）时 `/#/subs` 正常由内置前端托管；如后续启用第三方主题，根路径 `/` 会被第三方主题接管。
