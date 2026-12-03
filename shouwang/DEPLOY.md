# 守望（Shouwang）部署、备份与回滚手册

> 守望一律通过**本地 Wrangler** 手动部署，**不要**在 GitHub 仓库配置 `CF_ACCOUNT_ID` / `CF_API_TOKEN`（避免触发上游 `deploy.yml` 误建 `server-monitor-pro` Worker）。
> 本文档不包含任何密钥明文、邮箱地址或服务器主机名/IP。

---

## 1. 所需 Secrets 与环境变量名称（不含值）

| 名称 | 类型 | 说明 |
|---|---|---|
| `API_SECRET` | Worker Secret | Agent 上报密钥与初始后台密码。**正式环境切勿修改**，否则现有 Agent 与登录态将失效。设置方式：`npx wrangler secret put API_SECRET -c wrangler.shouwang.toml`（交互式输入）。 |
| `API_USER_NAME` | Worker Var（可选） | 默认管理员用户名（与 `keep_vars = true` 配合保留，若已在 D1 `site_options` 设置自定义用户名则优先使用 D1）。 |

---

## 2. 线上只读备份命令（切换前与阶段 2 必做）

所有备份文件必须放到**仓库外目录**（如 `../shouwang-backup/`），严禁提交进 Git。

```bash
mkdir -p ../shouwang-backup
DATE=$(date +%Y-%m-%d)

# 1. 确认登录态
npx wrangler whoami

# 2. 只读导出线上 D1（server-monitor-db）
npx wrangler d1 export server-monitor-db --remote \
  --output "../shouwang-backup/server-monitor-db-${DATE}.sql"

# 3. 记录 D1 Time Travel 书签（免费档保留 7 天）
npx wrangler d1 time-travel info server-monitor-db

# 4. 只读导出旧订阅 KV（namespace id: 46f68db397f0473dad925b7c7e4d397a）
npx wrangler kv key list --remote --namespace-id 46f68db397f0473dad925b7c7e4d397a \
  > "../shouwang-backup/kv-keys-${DATE}.json"
npx wrangler kv key get --remote --namespace-id 46f68db397f0473dad925b7c7e4d397a subscriptions \
  > "../shouwang-backup/kv-subs-${DATE}.json"

# 5. 记录线上当前部署版本（供回滚使用）
npx wrangler deployments list --name cf-server-monitor
```

---

## 3. 预览环境部署（`shouwang-preview`，安全隔离）

1. 创建预览专用 D1 数据库（首次）：
   ```bash
   npx wrangler d1 create shouwang-preview-db
   ```
   将返回的预览库 UUID 填入本地 `wrangler.shouwang.toml` 的 `database_id`（确认 `name = "shouwang-preview"` 且 `[triggers] crons = []`）。
2. 将备份 SQL 导入预览库后，**立刻清空预览库的通知渠道设置**，确保预览绝不会向真实渠道发消息：
   ```bash
   npx wrangler d1 execute shouwang-preview-db --remote --file "../shouwang-backup/server-monitor-db-${DATE}.sql"
   npx wrangler d1 execute shouwang-preview-db --remote --command \
     "UPDATE settings SET value = json_set(value, '$.tg_bot_token', '', '$.tg_chat_id', '', '$.notification_webhook_enabled', 'false', '$.notification_webhook_url', '') WHERE key = 'site_options' AND json_valid(value);"
   ```
3. 核对 `metrics_history` 分区 ID（必须 `> 10000000000000`）：
   ```bash
   npx wrangler d1 execute shouwang-preview-db --remote --command "SELECT MIN(id) AS min_id, COUNT(*) AS cnt FROM metrics_history;"
   ```
4. 交互式设置预览 `API_SECRET`：
   ```bash
   npx wrangler secret put API_SECRET -c wrangler.shouwang.toml
   ```
5. 构建并部署预览（阶段 2 先在 `main` 原样部署一次验收，阶段 3-5 在 `watch` 部署）：
   ```bash
   npm run build:frontend
   npx wrangler deploy -c wrangler.shouwang.toml
   ```
6. 导入旧订阅到预览库并核对匿名对账表：
   ```bash
   node shouwang/scripts/import-kv-subs.mjs \
     --input "../shouwang-backup/kv-subs-${DATE}.json" \
     --out-sql "../shouwang-backup/import-sw-subs-${DATE}.sql" \
     --execute --db shouwang-preview-db --remote -c wrangler.shouwang.toml
   ```

---

## 4. 正式切换（仅在 Ray 预览验收并明确同意后执行）

采用**原地升级 `cf-server-monitor`**（保持 D1、DO、`monitor.anluoying.com` 与全部已装 Agent 不变）：

1. 切换前再执行一次第 2 节的完整 D1 导出、Time Travel 书签与 `deployments list` 记录。
2. 在低峰期准备正式版配置（不提交含私有配置/未同意路由的临时文件，或单独使用本地副本 `wrangler.shouwang.prod.toml`）：
   - `name = "cf-server-monitor"`
   - `keep_vars = true`
   - `routes = [{ pattern = "monitor.anluoying.com", custom_domain = true }]`（先保留原域名）
   - `[triggers] crons = ["*/1 * * * *", "0 * * * *"]`（不新增 cron）
   - `database_name = "server-monitor-db"`，`database_id = "a3538268-d2fe-48f1-825e-fef0e7e24cae"`
   - `[[migrations]] tag = "v1"`，`new_sqlite_classes = ["MetricsBroadcaster"]`（**不得改动标签**）
3. 执行构建与部署：
   ```bash
   npm run build:frontend
   npx wrangler deploy -c wrangler.shouwang.prod.toml
   ```
4. 登录后台执行「数据库维护」→「升级数据库」，观察 30 分钟确认 9 台服务器在线、Agent 日志正常、无大面积 4xx/5xx、D1/DO 用量曲线正常。
5. 经 Ray 确认后，在 `routes` 中追加 `{ pattern = "watch.anluoying.com", custom_domain = true }` 并再次部署（`monitor.anluoying.com` 保持保留给 Agent）。
6. 将旧订阅与独立邮件配置（方案 B：保留线上飞书机器人用于服务器告警，守望独立使用迁入 `sw_settings` 的 Resend SMTP 发送订阅提醒）导入线上库（需显式加 `--allow-prod`）：
   ```bash
   node shouwang/scripts/import-kv-subs.mjs \
     --input "../shouwang-backup/kv-subs-${DATE}.json" \
     --out-sql "../shouwang-backup/import-sw-subs-${DATE}.sql" \
     --execute --db server-monitor-db --remote --allow-prod -c wrangler.shouwang.prod.toml

   node shouwang/scripts/import-kv-config.mjs \
     --input "../shouwang-backup/kv-config-${DATE}.json" \
     --out-sql "../shouwang-backup/.tmp-prod-smtp-${DATE}.sql" \
     --execute --db server-monitor-db --remote --allow-prod -c wrangler.shouwang.prod.toml
   rm -f "../shouwang-backup/.tmp-prod-smtp-${DATE}.sql"
   ```
   与旧站并行核对数天，确认每日邮件提醒正常后，再由 Ray 自行决定是否停用 `subscription-manager`。

---

## 5. 回滚步骤

1. **Worker 代码回滚**（立即可用）：
   ```bash
   npx wrangler deployments list --name cf-server-monitor
   npx wrangler rollback <previous-version-id> --name cf-server-monitor
   ```
2. **D1 数据回滚**（仅当已执行「数据库维护」导致旧代码不兼容且 Ray 在场确认时）：
   ```bash
   npx wrangler d1 time-travel restore server-monitor-db --bookmark="<切换前记录的书签>"
   ```
   （或从切换前导出的 `../shouwang-backup/server-monitor-db-<日期>.sql` 恢复）。
