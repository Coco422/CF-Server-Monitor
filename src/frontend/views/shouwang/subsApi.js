import { http } from '../../utils/http'

const BASE = '/api/shouwang/subs'

export const subsApi = {
  list() {
    return http.get(BASE, { includeTurnstile: false })
  },

  create(payload) {
    return http.post(BASE, payload, { includeTurnstile: false })
  },

  update(id, payload) {
    return http.put(`${BASE}/${encodeURIComponent(id)}`, payload, { includeTurnstile: false })
  },

  remove(id) {
    return http.delete(`${BASE}/${encodeURIComponent(id)}`, { includeTurnstile: false })
  },

  renew(id, options = {}) {
    return http.post(`${BASE}/${encodeURIComponent(id)}/renew`, options, { includeTurnstile: false })
  },

  exportJson() {
    return http.get(`${BASE}/export`, { includeTurnstile: false })
  },

  importJson(data, mode = 'merge') {
    return http.post(`${BASE}/import`, { data, mode }, { includeTurnstile: false })
  },

  saveSettings(settings) {
    return http.put(`${BASE}/settings`, settings, { includeTurnstile: false })
  },

  dryRunReminders(options = {}) {
    return http.post(`${BASE}/reminders/dry-run`, options, { includeTurnstile: false })
  },

  sendTestEmail(to = '') {
    return http.post(
      `${BASE}/reminders/test-email`,
      { confirm: true, to: to || undefined },
      { includeTurnstile: false }
    )
  }
}
