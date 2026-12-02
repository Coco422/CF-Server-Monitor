import { checkAuth, simpleAuthResponse } from '../middleware/auth.js';
import { createNotFoundResponse } from '../utils/errors.js';
import { handleShouwangSubsAPI } from './subs/handler.js';
import { runShouwangHourlyCron } from './subs/reminder.js';

export { runShouwangHourlyCron };

/**
 * 守望模块统一 API 入口（挂载于 /api/shouwang/*）。
 * 所有路径均强制管理员登录校验，未登录一律返回 401。
 */
export async function handleShouwangAPI(request, env, ensureSiteSettings) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/shouwang/subs' || path.startsWith('/api/shouwang/subs/')) {
    return handleShouwangSubsAPI(request, env, ensureSiteSettings);
  }

  const sys = await ensureSiteSettings();
  if (!await checkAuth(request, env, sys)) {
    const res = simpleAuthResponse();
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  const res = createNotFoundResponse('Not Found');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
