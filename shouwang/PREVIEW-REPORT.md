# 守望（Shouwang）预览验收报告（本地开发完成，待线上预览实测）

> 更新时间：2026-12-03（Asia/Shanghai）
> 分支：`watch`（基于上游 `main` = `a1c78a5fb77c83e4a151f73167e959de1985d0f5`）
> 安全说明：本文不含任何密钥、邮箱、服务器主机名/IP 或个人订阅明细。

---

## 1. 上游文件改动统计（最小冲突原则）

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

## 2. 本地测试与构建结果

| 检查项 | 结果 | 详情 |
|---|---|---|
| 上游 `npm test` | ✅ 265/265 通过 | 0 fail |
| 上游 `npm run test:agent-config` | ✅ 通过 | `agent config tests passed` |
| 上游 `npm run test:history-query` | ✅ 6/6 通过 | 0 fail |
| 守望 `node --test test/shouwang-*.test.js` | ✅ 14/14 通过 | 覆盖账单脱敏、401 鉴权（含拒绝 `X-App-Password`）、CRUD/续费/导入导出、Asia/Shanghai 时区与去重、失败重试不落去重表、KV v2→D1 幂等 SQL 与匿名对账 |
| `npm run build:frontend` | ✅ 通过 | `Subscriptions` 独立拆包（JS 9.73 kB gzip / CSS 2.02 kB gzip），不影响看板首屏体积 |

---

## 3. 待完成项（需 Ray 完成 `wrangler login` 后继续执行阶段 2 & 阶段 5 实测）

当前仅因本机 `wrangler` 令牌已过期（非交互终端无法刷新），以下线上只读与预览实测项待登录恢复后立即补全：

- [ ] **阶段 2 备份与只读核验**：导出 `server-monitor-db` 至仓库外、记录 Time Travel 书签、只读导出旧订阅 KV（`46f68db397f0473dad925b7c7e4d397a`）、核实 `metrics_history` 的 `MIN(id) > 10000000000000`。
- [ ] **阶段 2 纯上游 `main` 预览验证**：创建 `shouwang-preview-db` 并清空通知渠道 → Ray 交互式设置预览 `API_SECRET` → 原样部署上游 `main` 到 `shouwang-preview`（`crons = []`）→ 执行「数据库维护」并实测旧版 Agent 1.0.3 上报兼容。
- [ ] **阶段 3-5 `watch` 分支预览验收**：
  - 未登录 `curl` 预览 `/api/servers`、`/api/server` 确认无价格/到期字段；登录后仍有。
  - 未登录 `curl` `/api/shouwang/subs` 返回 `401`。
  - 使用 `shouwang/scripts/import-kv-subs.mjs` 导入预览库并附匿名对账表。
  - 在预览页验证看板、登录、订阅 CRUD、续费顺延、Dry-Run 预览；经 Ray 确认测试收件人后发送 1 封测试邮件。
  - 记录预览 D1 读/写增量、Worker 请求量、DO 时长实测数据并回填本报告。

---

## 4. 已知风险提示

1. **`metrics_history` 分区 ID**：需在阶段 2 导出的副本上确认 `MIN(id) > 10000000000000`（线上库建于 2026-09-02，预期满足，但切换前必须实测确认）。
2. **旧版 Agent 1.0.3 兼容**：阶段 2 需对预览实例实测 `POST /update` 兼容。
3. **第三方主题边界**：若后续在后台配置第三方 `theme_url`，根路径 `/` 会反代第三方主题；使用内置默认主题（`theme_url` 为空）时 `/#/subs` 正常由内置应用渲染。
4. **DO 免费额度时长**：正式切换后请观察后台 Cloudflare 用量面板中的 DO GB-s 消耗，必要时缩小 WSS 开启时段或调整 Agent 上报间隔至 60~120s。
