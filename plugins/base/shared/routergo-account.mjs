import { routerGo } from './builtin-providers.mjs';

export const routerGoAccountPath = '/api/benchgo/routergo';
export const routerGoOrigin = 'https://routergo.cn';
export const routerGoRecharge = routerGoOrigin + '/workbench/recharge';

export function normalizeRouterGoBaseURL(value) {
  if (value === undefined || typeof value === 'string' && !value.trim()) return routerGo.baseURL;
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f]/u.test(value)) return undefined;
  let url;
  try { url = new URL(value.trim()); } catch { return undefined; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/u.test(url.href)) return undefined;
  return url.href.replace(/\/+$/u, '');
}

export const routerGoBaseURLFailure = '请输入有效的 HTTP 或 HTTPS API 地址，不带用户名、密码、查询参数或片段。';

export function isRouterGoAccountReference(ref) {
  return typeof ref === 'string' && /^BENCHGO_ROUTERGO_KEY_[a-f0-9]{32}$/.test(ref);
}

export function routerGoAccountTokenReference(ref) {
  return ref.replace('_KEY_', '_ACCOUNT_');
}
