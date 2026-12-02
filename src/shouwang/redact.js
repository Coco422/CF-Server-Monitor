export const PUBLIC_REDACTED_BILLING_FIELDS = Object.freeze([
  'price',
  'billing_cycle',
  'auto_renewal',
  'currency',
  'expire_date'
]);

/**
 * 未登录且无合法 App 访问口令时，从单台服务器响应对象中剔除账单/续费敏感字段。
 * 已登录或携带合法 X-App-Password 时保持上游原行为不变。
 */
export function redactServerBillingFields(server, canViewPrivate = false) {
  if (canViewPrivate || !server || typeof server !== 'object' || Array.isArray(server)) {
    return server;
  }
  const sanitized = { ...server };
  for (const field of PUBLIC_REDACTED_BILLING_FIELDS) {
    delete sanitized[field];
  }
  return sanitized;
}

/**
 * 对 /api/servers 列表响应执行未登录账单字段脱敏，并关闭 sysConfig 中的价格/到期展示开关。
 */
export function redactServersPayload(payload, canViewPrivate = false) {
  if (canViewPrivate || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  const next = { ...payload };
  if (Array.isArray(payload.servers)) {
    next.servers = payload.servers.map(server => redactServerBillingFields(server, false));
  }
  if (payload.sysConfig && typeof payload.sysConfig === 'object' && !Array.isArray(payload.sysConfig)) {
    next.sysConfig = {
      ...payload.sysConfig,
      show_price: false,
      show_expire: false
    };
  }
  return next;
}
