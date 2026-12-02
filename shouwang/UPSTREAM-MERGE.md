# 守望（Shouwang）上游同步与合并指南

## 分支约定

- `origin`：`https://github.com/Coco422/CF-Server-Monitor`
- `upstream`：`https://github.com/huilang-me/CF-Server-Monitor`
- **`main` 分支**：永远保持上游 `upstream/main` 的纯镜像，只做 `--ff-only`，禁止提交任何守望改动。
- **`watch` 分支**：守望开发与发布分支，只跟随上游 `main`（不合并 `upstream/dev`）。

## 标准合并步骤

```bash
# 1. 仅 fast-forward 同步上游 main
git fetch upstream main
git checkout main
git merge --ff-only upstream/main
git push origin main

# 2. 在 watch 分支合并 main（用 merge 保留可追溯历史，不用 rebase）
git checkout watch
git merge main

# 3. 安装依赖并运行全部必检测试与构建
npm ci
npm test
node --test test/shouwang-*.test.js
npm run test:agent-config
npm run test:history-query
npm run build:frontend
```

> 本地无系统 CA 信任且首次跑 Vite 测试时，如 `vite-plugin-mkcert` 触发下载或 sudo 提示，可先执行一次 `TRUST_STORES=none node --test test/frontend-live-socket.test.js` 缓存本地测试证书（不写入系统钥匙串）。

## 冲突热点清单（全仓库仅 4 个上游接线文件）

| 上游文件 | 守望接线位置 | 冲突处理原则 |
|---|---|---|
| `src/index.js` | 1. 顶部 1 行 import<br>2. `isTurnstileBypassed` 放行 `/api/shouwang/`<br>3. `routes` 循环后 4 行 `/api/shouwang/` 分发<br>4. `cron === '0 * * * *'` 末尾 1 行 `runShouwangHourlyCron` | 保留上游全部改动，仅确保这 4 处钩子仍在正确位置；检查上游是否改名 `ensureSiteSettings` 或 `applyCors`。 |
| `src/handlers/dashboard.js` | 1. 顶部 1 行 import `redact.js`<br>2. `handleServerAPI` 出口包一层 `redactServerBillingFields`<br>3. `handleServersAPI` 出口包一层 `redactServersPayload` | 若上游新增了账单/价格类字段，同步加入 `src/shouwang/redact.js` 的 `PUBLIC_REDACTED_BILLING_FIELDS`。 |
| `src/frontend/router/index.js` | `routes` 数组新增 `/subs` 路由 | 保留上游全部路由，仅保留 `/subs` 项。 |
| `src/frontend/components/TerminalHeader.vue` | 顶栏控件区登录后展示 `/#/subs` 图标链接 | 保留上游顶栏控件结构，确认链接指向根路径 `/#/subs`（避免触发 `adminEntryUrl.js` 归一化）。 |

> 其余上游高频变动文件（`schema.js`、`update.js`、`MetricsBroadcaster.js`、`auth.js`、`notification.js`、`updateDatabase.js`、`wrangler.toml`、`locales/*.js`）均为 **0 行改动**，不会产生合并冲突。

## 合并后必跑冒烟清单

1. **测试**：`npm test` 与 `node --test test/shouwang-*.test.js` 全部通过，`npm run build:frontend` 成功。
2. **先部署预览**：`npx wrangler deploy -c wrangler.shouwang.toml`（确认配置指向 `shouwang-preview` 且 `crons = []`）。
3. **看板脱敏冒烟**：未登录 `curl https://<preview>/api/servers` 与 `/api/server?id=<id>`，确认响应中不含 `price`、`expire_date`、`billing_cycle`、`auto_renewal`、`currency`；登录后仍正常返回。
4. **订阅模块冒烟**：
   - 未登录请求 `/api/shouwang/subs` 返回 `401`。
   - 登录 `/admin#/admin` 后顶栏出现订阅入口，打开 `/#/subs` 列表正常、Dry-Run 正常。
5. **数据库与 Agent 兼容检查**：查看上游本次更新说明是否涉及「数据库维护」或 Agent 最低版本变更，预览验证无误后再按 [DEPLOY.md](./DEPLOY.md) 升级线上。
