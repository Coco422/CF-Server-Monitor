<template>
  <div class="container sw-container">
    <TerminalHeader title="守望 · 订阅管理" />

    <div class="sw-header-bar">
      <div class="sw-title-group">
        <h1 class="sw-page-title"><span class="prompt">$</span> 订阅管理</h1>
        <span class="sw-subtitle">
          今日 {{ today || '--' }}（{{ settings.reminder_timezone }}）· 每日 {{ padHour(settings.reminder_hour) }}:00
          <span :class="['sw-badge', smtpConfigured ? 'sw-badge-ok' : 'sw-badge-warn']">
            {{ smtpBadgeLabel }}
          </span>
        </span>
      </div>
      <div class="sw-toolbar-actions">
        <button type="button" class="btn btn-primary" @click="openCreateDialog">+ 新增订阅</button>
        <button type="button" class="btn" @click="openReminderDialog">提醒预览 / 设置</button>
        <button type="button" class="btn" @click="openImportDialog">导入 JSON</button>
        <button type="button" class="btn" @click="handleExport" :disabled="busy">导出 JSON</button>
        <button type="button" class="btn" @click="loadData" :disabled="loading">↻ 刷新</button>
      </div>
    </div>

    <div v-if="statusMessage" class="sw-status-banner" :class="statusKind" role="status" aria-live="polite">
      <span>{{ statusMessage }}</span>
      <button type="button" class="sw-banner-close" aria-label="关闭提示" @click="statusMessage = ''">✕</button>
    </div>

    <section class="sw-kpi-grid" aria-label="订阅汇总指标">
      <div class="sw-kpi-card">
        <div class="sw-kpi-label">启用订阅</div>
        <div class="sw-kpi-value">{{ summary.enabled }} <span class="sw-kpi-sub">/ {{ summary.total }}</span></div>
      </div>
      <div class="sw-kpi-card">
        <div class="sw-kpi-label">7 天内到期</div>
        <div class="sw-kpi-value" :class="{ 'sw-text-warn': summary.expiring_7d > 0 }">{{ summary.expiring_7d }}</div>
      </div>
      <div class="sw-kpi-card">
        <div class="sw-kpi-label">已过期 / 30 天内</div>
        <div class="sw-kpi-value">
          <span :class="{ 'sw-text-danger': summary.overdue > 0 }">{{ summary.overdue }}</span>
          <span class="sw-kpi-sub"> / {{ summary.expiring_30d }}</span>
        </div>
      </div>
      <div class="sw-kpi-card">
        <div class="sw-kpi-label">折合月 / 年支出</div>
        <div class="sw-kpi-value sw-kpi-spend">
          <template v-if="spendSummaryList.length > 0">
            <div v-for="item in spendSummaryList" :key="item.currency" class="sw-spend-line">
              {{ item.currency }} {{ item.monthly.toFixed(2) }}/月 · {{ item.yearly.toFixed(2) }}/年
            </div>
          </template>
          <span v-else class="sw-kpi-sub">--</span>
        </div>
      </div>
    </section>

    <search class="sw-filter-panel">
      <form class="sw-filter-form" @submit.prevent>
        <div class="sw-filter-field sw-filter-grow">
          <label for="sw-search-input">搜索</label>
          <input
            id="sw-search-input"
            v-model.trim="filters.query"
            type="search"
            class="sw-input"
            placeholder="按名称、分类、备注筛选..."
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
          >
        </div>
        <div class="sw-filter-field">
          <label for="sw-category-filter">分类</label>
          <select id="sw-category-filter" v-model="filters.category" class="sw-input">
            <option value="">全部分类</option>
            <option v-for="cat in categoryOptions" :key="cat" :value="cat">{{ cat }}</option>
          </select>
        </div>
        <div class="sw-filter-field">
          <label for="sw-status-filter">状态</label>
          <select id="sw-status-filter" v-model="filters.status" class="sw-input">
            <option value="all">全部</option>
            <option value="enabled">仅启用</option>
            <option value="soon">30 天内到期</option>
            <option value="overdue">已过期</option>
            <option value="disabled">已停用</option>
          </select>
        </div>
        <div class="sw-filter-field">
          <label for="sw-sort-select">排序</label>
          <select id="sw-sort-select" v-model="filters.sort" class="sw-input">
            <option value="due_asc">到期日最近</option>
            <option value="price_desc">价格从高到低</option>
            <option value="name_asc">名称 A-Z</option>
          </select>
        </div>
      </form>
    </search>

    <div v-if="loading" class="loading-state">
      <div class="loading-spinner"></div>
      <div class="loading-text">$ 正在加载订阅数据...</div>
    </div>

    <div v-else class="sw-table-wrapper" tabindex="0" role="region" aria-labelledby="sw-subs-caption">
      <table class="sw-table">
        <caption id="sw-subs-caption" class="sw-visually-hidden">个人订阅与续费列表</caption>
        <thead>
          <tr>
            <th scope="col">订阅名称</th>
            <th scope="col">分类</th>
            <th scope="col">价格 / 周期</th>
            <th scope="col">到期日 / 剩余</th>
            <th scope="col">提前提醒</th>
            <th scope="col">状态</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="filteredSubscriptions.length === 0">
            <td colspan="7" class="sw-empty-cell">暂无匹配的订阅记录，点击右上角「+ 新增订阅」或「导入 JSON」开始使用。</td>
          </tr>
          <tr
            v-for="sub in filteredSubscriptions"
            :key="sub.id"
            :class="{ 'sw-row-disabled': !sub.enabled }"
          >
            <th scope="row" class="sw-cell-name">
              <div class="sw-name-main">{{ sub.name }}</div>
              <div v-if="sub.notes" class="sw-name-note">{{ sub.notes }}</div>
            </th>
            <td data-label="分类">
              <span v-if="sub.category" class="sw-tag">{{ sub.category }}</span>
              <span v-else class="sw-muted">-</span>
            </td>
            <td data-label="价格 / 周期" class="sw-num">
              <div>{{ formatPrice(sub) }}</div>
              <div class="sw-sub-text">{{ formatCycle(sub) }}</div>
            </td>
            <td data-label="到期日 / 剩余" class="sw-num">
              <div>{{ sub.due_date }}</div>
              <span :class="['sw-badge', dueBadgeClass(sub)]">{{ formatDaysRemaining(sub) }}</span>
            </td>
            <td data-label="提前提醒" class="sw-num">
              <span v-if="sub.remind_days && sub.remind_days.length > 0">
                {{ sub.remind_days.map(d => (d === 0 ? '当天' : `${d}天`)).join(' / ') }}
              </span>
              <span v-else class="sw-muted">关闭</span>
            </td>
            <td data-label="状态">
              <span :class="['sw-badge', sub.enabled ? 'sw-badge-ok' : 'sw-badge-muted']">
                {{ sub.enabled ? '启用' : '停用' }}
              </span>
              <span v-if="sub.auto_renew" class="sw-badge sw-badge-info">自动续费</span>
            </td>
            <td data-label="操作" class="sw-actions-cell">
              <button
                type="button"
                class="sw-action-btn sw-action-renew"
                :disabled="busy"
                title="按当前周期顺延一次到期日"
                @click="handleQuickRenew(sub)"
              >续费+1</button>
              <button type="button" class="sw-action-btn" :disabled="busy" @click="openEditDialog(sub)">编辑</button>
              <button type="button" class="sw-action-btn" :disabled="busy" @click="handleToggleEnabled(sub)">
                {{ sub.enabled ? '停用' : '启用' }}
              </button>
              <button type="button" class="sw-action-btn sw-action-danger" :disabled="busy" @click="openDeleteDialog(sub)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 新增 / 编辑订阅弹窗 -->
    <dialog ref="editDialogRef" class="sw-dialog" aria-labelledby="sw-edit-dialog-title" @close="handleEditDialogClose">
      <div class="sw-dialog-header">
        <h1 id="sw-edit-dialog-title" class="sw-dialog-title">{{ editingId ? '编辑订阅' : '新增订阅' }}</h1>
        <button type="button" class="sw-dialog-close" aria-label="关闭弹窗" @click="closeEditDialog">✕</button>
      </div>
      <form class="sw-form" @submit.prevent="handleSaveSubscription">
        <div class="sw-form-grid">
          <div class="sw-form-field sw-span-2">
            <label for="sw-f-name">订阅名称 <span aria-hidden="true">*</span></label>
            <input
              id="sw-f-name"
              ref="nameInputRef"
              v-model.trim="form.name"
              name="name"
              type="text"
              class="sw-input"
              maxlength="120"
              required
              autofocus
              placeholder="例如：Cloudflare 域名 / Apple iCloud+"
            >
          </div>
          <div class="sw-form-field">
            <label for="sw-f-category">分类</label>
            <input
              id="sw-f-category"
              v-model.trim="form.category"
              name="category"
              type="text"
              list="sw-category-datalist"
              class="sw-input"
              maxlength="80"
              placeholder="例如：域名 / 云服务 / 软件"
            >
            <datalist id="sw-category-datalist">
              <option v-for="cat in categoryOptions" :key="cat" :value="cat" />
            </datalist>
          </div>
          <div class="sw-form-field">
            <label for="sw-f-currency">币种</label>
            <select id="sw-f-currency" v-model="form.currency" name="currency" class="sw-input">
              <option value="CNY">CNY (¥)</option>
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
              <option value="HKD">HKD (HK$)</option>
              <option value="JPY">JPY (¥)</option>
              <option value="GBP">GBP (£)</option>
            </select>
          </div>
          <div class="sw-form-field">
            <label for="sw-f-price">价格（留空表示未设）</label>
            <input
              id="sw-f-price"
              v-model="form.price"
              name="price"
              type="text"
              inputmode="decimal"
              class="sw-input"
              placeholder="例如：68.00"
            >
          </div>
          <div class="sw-form-field">
            <label for="sw-f-cycle-type">周期</label>
            <select id="sw-f-cycle-type" v-model="form.cycle_type" name="cycle_type" class="sw-input">
              <option value="month">按月</option>
              <option value="quarter">按季（3 个月）</option>
              <option value="year">按年</option>
              <option value="custom_days">自定义天数</option>
            </select>
          </div>
          <div v-if="form.cycle_type === 'custom_days'" class="sw-form-field">
            <label for="sw-f-cycle-days">自定义周期天数 <span aria-hidden="true">*</span></label>
            <input
              id="sw-f-cycle-days"
              v-model.number="form.cycle_days"
              name="cycle_days"
              type="number"
              min="1"
              max="3650"
              class="sw-input"
              required
            >
          </div>
          <div class="sw-form-field">
            <label for="sw-f-start-date">开始日期（可选）</label>
            <input id="sw-f-start-date" v-model="form.start_date" name="start_date" type="date" class="sw-input">
          </div>
          <div class="sw-form-field">
            <label for="sw-f-due-date">到期日期 <span aria-hidden="true">*</span></label>
            <input id="sw-f-due-date" v-model="form.due_date" name="due_date" type="date" class="sw-input" required>
          </div>
          <div class="sw-form-field sw-span-2">
            <label for="sw-f-remind-days">提前提醒天数（英文逗号分隔，0 表示到期当天）</label>
            <input
              id="sw-f-remind-days"
              v-model="form.remind_days_text"
              name="remind_days"
              type="text"
              class="sw-input"
              placeholder="例如：7,3,1,0"
              aria-describedby="sw-f-remind-help"
            >
            <div id="sw-f-remind-help" class="sw-help-row">
              <span>快捷预设：</span>
              <button type="button" class="sw-chip" @click="form.remind_days_text = '30,7,3,1,0'">30/7/3/1/当天</button>
              <button type="button" class="sw-chip" @click="form.remind_days_text = '7,3,1,0'">7/3/1/当天</button>
              <button type="button" class="sw-chip" @click="form.remind_days_text = '3,1'">3/1 天</button>
              <button type="button" class="sw-chip" @click="form.remind_days_text = ''">不提醒</button>
            </div>
          </div>
          <div class="sw-form-field sw-span-2 sw-checkbox-row">
            <span class="sw-check-item">
              <input id="sw-f-auto-renew" v-model="form.auto_renew" name="auto_renew" type="checkbox">
              <label for="sw-f-auto-renew">自动续费（过期后自动顺延至下周期）</label>
            </span>
            <span class="sw-check-item">
              <input id="sw-f-enabled" v-model="form.enabled" name="enabled" type="checkbox">
              <label for="sw-f-enabled">启用该订阅</label>
            </span>
          </div>
          <div class="sw-form-field sw-span-2">
            <label for="sw-f-notes">备注</label>
            <textarea id="sw-f-notes" v-model="form.notes" name="notes" rows="3" maxlength="1000" class="sw-input" placeholder="账号说明、付款方式等备注..."></textarea>
          </div>
        </div>
        <div v-if="formError" class="sw-inline-error" role="alert">{{ formError }}</div>
        <div class="sw-dialog-footer">
          <button type="button" class="btn" @click="closeEditDialog">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? '保存中...' : '保存订阅' }}</button>
        </div>
      </form>
    </dialog>

    <!-- 删除确认弹窗（安全焦点默认落在「取消」） -->
    <dialog ref="deleteDialogRef" class="sw-dialog sw-dialog-sm" aria-labelledby="sw-delete-title" @close="handleDeleteDialogClose">
      <div class="sw-dialog-header">
        <h1 id="sw-delete-title" class="sw-dialog-title">确认删除订阅</h1>
        <button type="button" class="sw-dialog-close" aria-label="关闭弹窗" @click="closeDeleteDialog">✕</button>
      </div>
      <p class="sw-confirm-text">
        确定要删除订阅「<strong>{{ deletingSub?.name }}</strong>」吗？该操作会同时清理其提醒去重记录且不可撤销。
      </p>
      <div class="sw-dialog-footer">
        <button type="button" class="btn" autofocus @click="closeDeleteDialog">取消</button>
        <button type="button" class="btn btn-red" :disabled="busy" @click="confirmDelete">确认删除</button>
      </div>
    </dialog>

    <!-- 提醒设置 & 一键 Dry-Run 预览弹窗 -->
    <dialog ref="reminderDialogRef" class="sw-dialog sw-dialog-lg" aria-labelledby="sw-reminder-title" @close="handleReminderDialogClose">
      <div class="sw-dialog-header">
        <h1 id="sw-reminder-title" class="sw-dialog-title">提醒设置与 Dry-Run 预览</h1>
        <button type="button" class="sw-dialog-close" aria-label="关闭弹窗" @click="closeReminderDialog">✕</button>
      </div>

      <form class="sw-form" @submit.prevent="handleSaveSettings">
        <fieldset class="sw-fieldset">
          <legend>定时邮件提醒配置（独立 SMTP 优先，不干扰后台飞书等监控通知）</legend>
          <div v-if="smtpSummary" class="sw-dryrun-meta">
            当前发信通道：<strong>{{ smtpSource === 'dedicated' ? '守望独立 SMTP' : '复用后台 SMTP' }}</strong>
            · {{ smtpSummary.host }}:{{ smtpSummary.port }}（{{ smtpSummary.secure }}）
            · 发件人 {{ smtpSummary.from }} → 收件人 {{ smtpSummary.to }}
          </div>
          <div v-else class="sw-dryrun-meta">
            当前未配置 SMTP 发信通道（可通过迁移脚本导入旧 subs 的 Resend 配置，或在后台通知设置配置 SMTP）。
          </div>
          <div class="sw-form-grid">
            <div class="sw-form-field">
              <label for="sw-s-tz">时区</label>
              <input id="sw-s-tz" v-model.trim="settingsForm.reminder_timezone" name="reminder_timezone" type="text" class="sw-input" required>
            </div>
            <div class="sw-form-field">
              <label for="sw-s-hour">每日发送小时（0-23）</label>
              <select id="sw-s-hour" v-model="settingsForm.reminder_hour" name="reminder_hour" class="sw-input">
                <option v-for="h in 24" :key="h - 1" :value="String(h - 1)">{{ padHour(h - 1) }}:00</option>
              </select>
            </div>
            <div class="sw-form-field sw-span-2 sw-checkbox-row">
              <span class="sw-check-item">
                <input id="sw-s-enabled" v-model="settingsForm.reminder_enabled_bool" name="reminder_enabled" type="checkbox">
                <label for="sw-s-enabled">启用每日自动邮件提醒（挂接于上游每小时 Cron）</label>
              </span>
            </div>
          </div>
          <div class="sw-inline-actions">
            <button type="submit" class="btn btn-primary" :disabled="busy">保存提醒设置</button>
          </div>
        </fieldset>
      </form>

      <fieldset class="sw-fieldset">
        <legend>一键 Dry-Run（仅预览待发邮件，绝不真实发信）</legend>
        <div class="sw-dryrun-controls">
          <div class="sw-filter-field">
            <label for="sw-dry-date">模拟检查日期</label>
            <input id="sw-dry-date" v-model="dryRunDate" type="date" class="sw-input">
          </div>
          <span class="sw-check-item sw-dryrun-check">
            <input id="sw-dry-include-sent" v-model="dryRunIncludeSent" type="checkbox">
            <label for="sw-dry-include-sent">包含已发送项</label>
          </span>
          <button type="button" class="btn btn-primary" :disabled="dryRunLoading" @click="handleDryRun">
            {{ dryRunLoading ? '计算中...' : '运行 Dry-Run' }}
          </button>
        </div>

        <div v-if="dryRunResult" class="sw-dryrun-output">
          <div class="sw-dryrun-meta">
            检查日期：<strong>{{ dryRunResult.date }}</strong> · 命中 {{ dryRunResult.matched_count }} 项 · 待发送 {{ dryRunResult.pending_count }} 项 · SMTP：{{ dryRunResult.smtp_configured ? '已配置' : '未配置' }}
          </div>
          <div v-if="dryRunResult.candidates.length === 0" class="sw-muted">该日期没有命中提醒条件的订阅。</div>
          <template v-else>
            <ul class="sw-dryrun-list">
              <li v-for="item in dryRunResult.candidates" :key="`${item.sub_id}-${item.days_before}`">
                <strong>{{ item.name }}</strong>（到期 {{ item.due_date }}，{{ item.days_before === 0 ? '今天到期' : `提前 ${item.days_before} 天` }}）
                <span :class="['sw-badge', item.will_send ? 'sw-badge-ok' : 'sw-badge-muted']">
                  {{ item.will_send ? '将发送' : '已去重跳过' }}
                </span>
              </li>
            </ul>
            <pre v-if="dryRunResult.preview && dryRunResult.preview.text" class="sw-mail-preview">主题: {{ dryRunResult.preview.subject }}

{{ dryRunResult.preview.text }}</pre>
          </template>
        </div>
      </fieldset>

      <fieldset class="sw-fieldset">
        <legend>显式测试邮件（会向真实邮箱发出一封测试信）</legend>
        <div class="sw-dryrun-controls">
          <div class="sw-filter-field sw-filter-grow">
            <label for="sw-test-to">临时测试收件人（留空则发往后台 SMTP 默认收件人）</label>
            <input
              id="sw-test-to"
              v-model.trim="testEmailTo"
              type="email"
              class="sw-input"
              placeholder="test@example.com（可选）"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
            >
          </div>
          <button type="button" class="btn" :disabled="busy || !smtpConfigured" @click="handleSendTestEmail">
            发送测试邮件
          </button>
        </div>
      </fieldset>

      <div class="sw-dialog-footer">
        <button type="button" class="btn" @click="closeReminderDialog">关闭</button>
      </div>
    </dialog>

    <!-- JSON 导入弹窗 -->
    <dialog ref="importDialogRef" class="sw-dialog" aria-labelledby="sw-import-title" @close="handleImportDialogClose">
      <div class="sw-dialog-header">
        <h1 id="sw-import-title" class="sw-dialog-title">导入订阅 JSON</h1>
        <button type="button" class="sw-dialog-close" aria-label="关闭弹窗" @click="closeImportDialog">✕</button>
      </div>
      <form class="sw-form" @submit.prevent="handleImportSubmit">
        <p class="sw-muted">支持守望导出 JSON 及旧版 SubsTracker v2（<code>subscriptions</code> 数组）格式。</p>
        <div class="sw-form-field">
          <label for="sw-import-file">选择 JSON 文件</label>
          <input id="sw-import-file" type="file" accept=".json,application/json" class="sw-input" @change="handleImportFile">
        </div>
        <div class="sw-form-field">
          <label for="sw-import-text">或直接粘贴 JSON 内容</label>
          <textarea id="sw-import-text" v-model="importText" rows="6" class="sw-input" placeholder='[{"name":"...","expiryDate":"2026-12-31"}]'></textarea>
        </div>
        <div class="sw-form-field">
          <label for="sw-import-mode">导入模式</label>
          <select id="sw-import-mode" v-model="importMode" class="sw-input">
            <option value="merge">合并导入（按 ID 更新已有项、追加新项）</option>
            <option value="replace">覆盖导入（清空当前订阅表后写入）</option>
          </select>
        </div>
        <div v-if="importError" class="sw-inline-error" role="alert">{{ importError }}</div>
        <div class="sw-dialog-footer">
          <button type="button" class="btn" @click="closeImportDialog">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">开始导入</button>
        </div>
      </form>
    </dialog>

    <Footer />
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import TerminalHeader from '../../components/TerminalHeader.vue'
import Footer from '../../components/Footer.vue'
import { subsApi } from './subsApi'

const loading = ref(true)
const busy = ref(false)
const subscriptions = ref([])
const today = ref('')
const smtpConfigured = ref(false)
const smtpSource = ref('none')
const smtpSummary = ref(null)
const smtpBadgeLabel = computed(() => {
  if (smtpSource.value === 'dedicated') return '独立 SMTP 已配置'
  if (smtpSource.value === 'upstream') return '复用后台 SMTP'
  return 'SMTP 未配置'
})
const summary = ref({
  total: 0,
  enabled: 0,
  disabled: 0,
  expiring_7d: 0,
  expiring_30d: 0,
  overdue: 0,
  monthly_by_currency: {},
  yearly_by_currency: {}
})
const settings = ref({
  reminder_enabled: 'true',
  reminder_timezone: 'Asia/Shanghai',
  reminder_hour: '9'
})

const statusMessage = ref('')
const statusKind = ref('sw-status-ok')

const filters = reactive({
  query: '',
  category: '',
  status: 'all',
  sort: 'due_asc'
})

// Dialog refs
const editDialogRef = ref(null)
const deleteDialogRef = ref(null)
const reminderDialogRef = ref(null)
const importDialogRef = ref(null)
const nameInputRef = ref(null)

// Edit form
const editingId = ref('')
const formError = ref('')
const form = reactive({
  name: '',
  category: '',
  price: '',
  currency: 'CNY',
  cycle_type: 'month',
  cycle_days: 30,
  start_date: '',
  due_date: '',
  remind_days_text: '7,3,1,0',
  auto_renew: false,
  enabled: true,
  notes: ''
})

// Delete state
const deletingSub = ref(null)

// Reminder modal state
const settingsForm = reactive({
  reminder_timezone: 'Asia/Shanghai',
  reminder_hour: '9',
  reminder_enabled_bool: true
})
const dryRunDate = ref('')
const dryRunIncludeSent = ref(false)
const dryRunLoading = ref(false)
const dryRunResult = ref(null)
const testEmailTo = ref('')

// Import modal state
const importText = ref('')
const importMode = ref('merge')
const importError = ref('')

const padHour = (h) => String(Number(h) || 0).padStart(2, '0')

const showNotice = (msg, isError = false) => {
  statusMessage.value = msg
  statusKind.value = isError ? 'sw-status-err' : 'sw-status-ok'
}

const dateToSerial = (dateStr) => {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return NaN
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000)
}

const getDaysLeft = (sub) => {
  if (!today.value || !sub?.due_date) return NaN
  return dateToSerial(sub.due_date) - dateToSerial(today.value)
}

const categoryOptions = computed(() => {
  const set = new Set()
  for (const sub of subscriptions.value) {
    if (sub.category) set.add(sub.category)
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
})

const spendSummaryList = computed(() => {
  const monthly = summary.value.monthly_by_currency || {}
  const yearly = summary.value.yearly_by_currency || {}
  const currencies = Array.from(new Set([...Object.keys(monthly), ...Object.keys(yearly)])).sort()
  return currencies.map(currency => ({
    currency,
    monthly: Number(monthly[currency] || 0),
    yearly: Number(yearly[currency] || 0)
  }))
})

const filteredSubscriptions = computed(() => {
  const q = filters.query.toLowerCase()
  const list = subscriptions.value.filter(sub => {
    if (filters.category && sub.category !== filters.category) return false
    const days = getDaysLeft(sub)
    if (filters.status === 'enabled' && !sub.enabled) return false
    if (filters.status === 'disabled' && sub.enabled) return false
    if (filters.status === 'overdue' && !(sub.enabled && Number.isFinite(days) && days < 0)) return false
    if (filters.status === 'soon' && !(sub.enabled && Number.isFinite(days) && days >= 0 && days <= 30)) return false
    if (q) {
      const haystack = `${sub.name} ${sub.category} ${sub.notes}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })

  return [...list].sort((a, b) => {
    if (filters.sort === 'price_desc') {
      return (Number(b.price) || -1) - (Number(a.price) || -1)
    }
    if (filters.sort === 'name_asc') {
      return a.name.localeCompare(b.name)
    }
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
    return a.due_date.localeCompare(b.due_date)
  })
})

const formatPrice = (sub) => {
  if (sub.price === null || sub.price === undefined) return '未设价格'
  return `${sub.currency || 'CNY'} ${Number(sub.price).toFixed(2)}`
}

const formatCycle = (sub) => {
  if (sub.cycle_type === 'month') return '月付'
  if (sub.cycle_type === 'quarter') return '季付'
  if (sub.cycle_type === 'year') return '年付'
  return `每 ${sub.cycle_days || 30} 天`
}

const formatDaysRemaining = (sub) => {
  const days = getDaysLeft(sub)
  if (!Number.isFinite(days)) return '--'
  if (days < 0) return `已过期 ${Math.abs(days)} 天`
  if (days === 0) return '今天到期'
  return `剩余 ${days} 天`
}

const dueBadgeClass = (sub) => {
  if (!sub.enabled) return 'sw-badge-muted'
  const days = getDaysLeft(sub)
  if (!Number.isFinite(days)) return 'sw-badge-muted'
  if (days < 0) return 'sw-badge-danger'
  if (days <= 7) return 'sw-badge-warn'
  return 'sw-badge-ok'
}

const loadData = async () => {
  loading.value = true
  const res = await subsApi.list()
  loading.value = false
  if (res.error || !res.data) {
    if (res.status !== 401) {
      showNotice(`加载失败：${res.error || '未知错误'}`, true)
    }
    return
  }
  subscriptions.value = res.data.subscriptions || []
  summary.value = res.data.summary || summary.value
  settings.value = res.data.settings || settings.value
  today.value = res.data.today || ''
  smtpConfigured.value = Boolean(res.data.smtp_configured)
  smtpSource.value = res.data.smtp_source || 'none'
  smtpSummary.value = res.data.smtp_summary || null
  if (!dryRunDate.value && today.value) {
    dryRunDate.value = today.value
  }
}

const openCreateDialog = async () => {
  editingId.value = ''
  formError.value = ''
  form.name = ''
  form.category = ''
  form.price = ''
  form.currency = 'CNY'
  form.cycle_type = 'month'
  form.cycle_days = 30
  form.start_date = today.value || ''
  form.due_date = today.value || ''
  form.remind_days_text = '7,3,1,0'
  form.auto_renew = false
  form.enabled = true
  form.notes = ''
  editDialogRef.value?.showModal()
  await nextTick()
  nameInputRef.value?.focus()
}

const openEditDialog = async (sub) => {
  editingId.value = sub.id
  formError.value = ''
  form.name = sub.name || ''
  form.category = sub.category || ''
  form.price = sub.price === null || sub.price === undefined ? '' : String(sub.price)
  form.currency = sub.currency || 'CNY'
  form.cycle_type = sub.cycle_type || 'month'
  form.cycle_days = sub.cycle_days || 30
  form.start_date = sub.start_date || ''
  form.due_date = sub.due_date || ''
  form.remind_days_text = Array.isArray(sub.remind_days) ? sub.remind_days.join(',') : ''
  form.auto_renew = Boolean(sub.auto_renew)
  form.enabled = Boolean(sub.enabled)
  form.notes = sub.notes || ''
  editDialogRef.value?.showModal()
  await nextTick()
  nameInputRef.value?.focus()
}

const closeEditDialog = () => editDialogRef.value?.close()
const handleEditDialogClose = () => {
  if (editDialogRef.value) editDialogRef.value.returnValue = ''
}

const handleSaveSubscription = async () => {
  formError.value = ''
  const payload = {
    name: form.name,
    category: form.category,
    price: form.price === '' ? null : Number(form.price),
    currency: form.currency,
    cycle_type: form.cycle_type,
    cycle_days: form.cycle_type === 'custom_days' ? Number(form.cycle_days) : null,
    start_date: form.start_date,
    due_date: form.due_date,
    remind_days: form.remind_days_text,
    auto_renew: form.auto_renew,
    enabled: form.enabled,
    notes: form.notes
  }
  if (payload.price !== null && (!Number.isFinite(payload.price) || payload.price < 0)) {
    formError.value = '价格请输入非负数字或留空'
    return
  }

  busy.value = true
  const res = editingId.value
    ? await subsApi.update(editingId.value, payload)
    : await subsApi.create(payload)
  busy.value = false

  if (res.error) {
    formError.value = res.error
    return
  }
  closeEditDialog()
  showNotice(editingId.value ? '订阅已更新' : '订阅已新增')
  await loadData()
}

const handleQuickRenew = async (sub) => {
  busy.value = true
  const res = await subsApi.renew(sub.id, { count: 1 })
  busy.value = false
  if (res.error) {
    showNotice(`续费顺延失败：${res.error}`, true)
    return
  }
  showNotice(`「${sub.name}」已顺延至 ${res.data.due_date}`)
  await loadData()
}

const handleToggleEnabled = async (sub) => {
  busy.value = true
  const res = await subsApi.update(sub.id, { enabled: !sub.enabled })
  busy.value = false
  if (res.error) {
    showNotice(`更新状态失败：${res.error}`, true)
    return
  }
  showNotice(`「${sub.name}」已${sub.enabled ? '停用' : '启用'}`)
  await loadData()
}

const openDeleteDialog = (sub) => {
  deletingSub.value = sub
  deleteDialogRef.value?.showModal()
}
const closeDeleteDialog = () => deleteDialogRef.value?.close()
const handleDeleteDialogClose = () => {
  if (deleteDialogRef.value) deleteDialogRef.value.returnValue = ''
}
const confirmDelete = async () => {
  if (!deletingSub.value) return
  const target = deletingSub.value
  busy.value = true
  const res = await subsApi.remove(target.id)
  busy.value = false
  closeDeleteDialog()
  if (res.error) {
    showNotice(`删除失败：${res.error}`, true)
    return
  }
  showNotice(`已删除「${target.name}」`)
  await loadData()
}

const openReminderDialog = () => {
  settingsForm.reminder_timezone = settings.value.reminder_timezone || 'Asia/Shanghai'
  settingsForm.reminder_hour = String(settings.value.reminder_hour ?? '9')
  settingsForm.reminder_enabled_bool = settings.value.reminder_enabled !== 'false'
  dryRunDate.value = dryRunDate.value || today.value || ''
  dryRunResult.value = null
  reminderDialogRef.value?.showModal()
}
const closeReminderDialog = () => reminderDialogRef.value?.close()
const handleReminderDialogClose = () => {
  if (reminderDialogRef.value) reminderDialogRef.value.returnValue = ''
}

const handleSaveSettings = async () => {
  busy.value = true
  const res = await subsApi.saveSettings({
    reminder_timezone: settingsForm.reminder_timezone,
    reminder_hour: settingsForm.reminder_hour,
    reminder_enabled: settingsForm.reminder_enabled_bool ? 'true' : 'false'
  })
  busy.value = false
  if (res.error) {
    showNotice(`保存提醒设置失败：${res.error}`, true)
    return
  }
  settings.value = res.data.settings
  showNotice('提醒设置已保存')
}

const handleDryRun = async () => {
  dryRunLoading.value = true
  const res = await subsApi.dryRunReminders({
    date: dryRunDate.value || undefined,
    include_sent: dryRunIncludeSent.value
  })
  dryRunLoading.value = false
  if (res.error) {
    showNotice(`Dry-Run 失败：${res.error}`, true)
    return
  }
  dryRunResult.value = res.data
}

const handleSendTestEmail = async () => {
  const recipientHint = testEmailTo.value || '后台 SMTP 默认收件人'
  if (!window.confirm(`确定向「${recipientHint}」发送一封真实测试邮件吗？`)) return
  busy.value = true
  const res = await subsApi.sendTestEmail(testEmailTo.value)
  busy.value = false
  if (res.error) {
    showNotice(`测试邮件发送失败：${res.error}`, true)
    return
  }
  showNotice(`测试邮件已发送（${res.data.sent_at}）`)
}

const handleExport = async () => {
  busy.value = true
  const res = await subsApi.exportJson()
  busy.value = false
  if (res.error || !res.data) {
    showNotice(`导出失败：${res.error || '未知错误'}`, true)
    return
  }
  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `shouwang-subs-${today.value || 'export'}.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  showNotice(`已导出 ${res.data.subscriptions?.length || 0} 条订阅`)
}

const openImportDialog = () => {
  importText.value = ''
  importMode.value = 'merge'
  importError.value = ''
  importDialogRef.value?.showModal()
}
const closeImportDialog = () => importDialogRef.value?.close()
const handleImportDialogClose = () => {
  if (importDialogRef.value) importDialogRef.value.returnValue = ''
}

const handleImportFile = async (event) => {
  const file = event.target?.files?.[0]
  if (!file) return
  importError.value = ''
  try {
    importText.value = await file.text()
  } catch (err) {
    importError.value = `读取文件失败：${err.message}`
  }
}

const handleImportSubmit = async () => {
  importError.value = ''
  if (!importText.value.trim()) {
    importError.value = '请选择或粘贴要导入的 JSON 内容'
    return
  }
  let parsed
  try {
    parsed = JSON.parse(importText.value)
  } catch (_) {
    importError.value = 'JSON 格式无效，请检查语法'
    return
  }
  busy.value = true
  const res = await subsApi.importJson(parsed, importMode.value)
  busy.value = false
  if (res.error) {
    importError.value = res.error
    return
  }
  closeImportDialog()
  showNotice(`导入完成：共 ${res.data.total} 条（新增 ${res.data.inserted}，更新 ${res.data.updated}，跳过 ${res.data.skipped}）`)
  await loadData()
}

onMounted(() => {
  loadData()
})
</script>

<style scoped>
.sw-container {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sw-header-bar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 6px;
}

.sw-page-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
}

.sw-subtitle {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.sw-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sw-status-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  font-size: 13px;
}

.sw-status-ok {
  background: rgba(0, 212, 170, 0.12);
  border-color: var(--accent-green);
  color: var(--text-primary);
}

.sw-status-err {
  background: rgba(248, 81, 73, 0.14);
  border-color: var(--accent-red);
  color: var(--text-primary);
}

.sw-banner-close {
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
  padding: 2px 6px;
}

.sw-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
}

.sw-kpi-card {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 12px 14px;
}

.sw-kpi-label {
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.sw-kpi-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.sw-kpi-spend {
  font-size: 13px;
  line-height: 1.5;
}

.sw-kpi-sub {
  font-size: 13px;
  color: var(--text-secondary);
  font-weight: 400;
}

.sw-text-warn {
  color: var(--accent-yellow);
}

.sw-text-danger {
  color: var(--accent-red);
}

.sw-filter-panel {
  display: block;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 12px 14px;
}

.sw-filter-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
}

.sw-filter-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 140px;
}

.sw-filter-grow {
  flex: 1 1 240px;
}

.sw-filter-field label,
.sw-form-field label {
  font-size: 12px;
  color: var(--text-secondary);
}

.sw-input {
  width: 100%;
  font: inherit;
  font-size: 13px;
  padding: 7px 10px;
  min-height: 36px;
  background: var(--input-bg);
  color: var(--text-primary);
  border: 1px solid var(--input-border);
  border-radius: 4px;
}

.sw-input:focus-visible {
  outline: 2px solid var(--accent-blue);
  outline-offset: 1px;
}

.sw-input:user-invalid {
  border-color: var(--accent-red);
}

.sw-table-wrapper {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: auto;
  max-inline-size: 100%;
  container-type: inline-size;
}

.sw-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  text-align: left;
}

.sw-table thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--bg-card-solid);
}

.sw-table th,
.sw-table td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
  vertical-align: middle;
}

.sw-table thead th {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}

.sw-cell-name {
  font-weight: 500;
  color: var(--text-primary);
  min-width: 160px;
}

.sw-name-note {
  font-size: 11px;
  color: var(--text-secondary);
  font-weight: 400;
  margin-top: 2px;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw-row-disabled {
  opacity: 0.6;
}

.sw-num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sw-sub-text,
.sw-muted {
  font-size: 12px;
  color: var(--text-secondary);
}

.sw-tag {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--bg-hover-solid);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
}

.sw-badge {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  margin-inline-end: 4px;
  border: 1px solid transparent;
}

.sw-badge-ok {
  color: var(--accent-green);
  border-color: var(--accent-green);
}

.sw-badge-warn {
  color: var(--accent-yellow);
  border-color: var(--accent-yellow);
}

.sw-badge-danger {
  color: var(--accent-red);
  border-color: var(--accent-red);
}

.sw-badge-info {
  color: var(--accent-blue);
  border-color: var(--accent-blue);
}

.sw-badge-muted {
  color: var(--text-secondary);
  border-color: var(--border-color);
}

.sw-actions-cell {
  white-space: nowrap;
}

.sw-action-btn {
  font: inherit;
  font-size: 12px;
  padding: 4px 8px;
  margin-inline-end: 4px;
  background: var(--bg-hover-solid);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
}

.sw-action-btn:hover:not(:disabled) {
  border-color: var(--accent-blue);
}

.sw-action-renew {
  color: var(--accent-green);
  border-color: var(--accent-green);
}

.sw-action-danger {
  color: var(--accent-red);
}

.sw-empty-cell {
  text-align: center;
  padding: 32px 16px;
  color: var(--text-secondary);
}

.sw-visually-hidden {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

/* Native <dialog> modal styling */
.sw-dialog {
  width: min(640px, calc(100vw - 24px));
  max-height: calc(100vh - 32px);
  margin: auto;
  padding: 18px;
  background: var(--bg-card-solid);
  color: var(--text-primary);
  border: 1px solid var(--border-active);
  border-radius: 8px;
  overflow: auto;
}

.sw-dialog-sm {
  width: min(440px, calc(100vw - 24px));
}

.sw-dialog-lg {
  width: min(760px, calc(100vw - 24px));
}

.sw-dialog:modal {
  overscroll-behavior: contain;
}

.sw-dialog::backdrop {
  background: rgba(0, 0, 0, 0.55);
  overflow: hidden;
  overscroll-behavior: contain;
}

.sw-dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-color);
}

.sw-dialog-title {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}

.sw-dialog-close {
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 4px 8px;
}

.sw-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sw-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.sw-form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sw-span-2 {
  grid-column: span 2;
}

.sw-help-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.sw-chip {
  font: inherit;
  font-size: 11px;
  padding: 2px 7px;
  background: var(--bg-hover-solid);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
}

.sw-checkbox-row {
  flex-direction: row;
  flex-wrap: wrap;
  gap: 16px;
}

.sw-check-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.sw-check-item input[type='checkbox'] {
  accent-color: var(--accent-green);
}

.sw-fieldset {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 12px;
}

.sw-fieldset legend {
  padding: 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-blue);
}

.sw-inline-actions {
  margin-top: 10px;
}

.sw-dryrun-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
}

.sw-dryrun-check {
  padding-bottom: 8px;
}

.sw-dryrun-output {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}

.sw-dryrun-meta {
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.sw-dryrun-list {
  list-style: disc;
  padding-inline-start: 18px;
  margin-bottom: 10px;
  font-size: 13px;
}

.sw-mail-preview {
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 10px;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
  max-height: 220px;
}

.sw-confirm-text {
  line-height: 1.6;
  margin-bottom: 14px;
}

.sw-inline-error {
  color: var(--accent-red);
  font-size: 12px;
}

.sw-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}

@container (width < 720px) {
  .sw-table,
  .sw-table thead,
  .sw-table tbody,
  .sw-table tr,
  .sw-table th,
  .sw-table td {
    display: block;
  }

  .sw-table thead {
    display: none;
  }

  .sw-table tr {
    margin: 10px;
    border: 1px solid var(--border-color);
    border-radius: 6px;
    background: var(--bg-card-solid);
  }

  .sw-table th,
  .sw-table td {
    border-bottom: 1px solid var(--border-color);
    padding: 8px 10px;
  }

  .sw-table td:last-child {
    border-bottom: none;
  }

  .sw-table td::before {
    content: attr(data-label) "：";
    display: inline-block;
    min-width: 76px;
    color: var(--text-secondary);
    font-size: 12px;
  }
}

@media (pointer: coarse) {
  .sw-input {
    font-size: 1rem;
    min-height: 44px;
  }
}

@media (max-width: 600px) {
  .sw-form-grid {
    grid-template-columns: 1fr;
  }

  .sw-span-2 {
    grid-column: span 1;
  }
}
</style>
