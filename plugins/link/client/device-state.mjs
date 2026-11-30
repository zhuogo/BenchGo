const statuses = { online: '可连接', connected: '已连接', offline: '离线', connecting: '连接中', failed: '连接失败', disconnected: '未连接', 'auth-required': '待认证', unknown: '' };
export function deviceStatus(device) { return statuses[device?.status] || ''; }
export function deviceIcon(device) {
  const type = device?.sshManaged ? 'server' : device?.deviceType || device?.kind;
  if (['mobile', 'phone', 'android', 'ios', 'tablet'].includes(type)) return 'mobile';
  if (['ssh', 'server'].includes(type)) return 'server';
  if (['local', 'computer', 'desktop', 'laptop'].includes(type)) return 'computer';
  return 'devices';
}
export function deviceKind(device) { return device?.kind === 'local' ? '本机' : ({ computer: '电脑', mobile: '移动设备', server: '服务器', devices: '设备' })[deviceIcon(device)]; }
export function jobFinished(job) { return ['ready', 'done', 'completed', 'succeeded', 'success', 'failed', 'error', 'cancelled'].includes(job?.state); }
export function jobFailed(job) { return ['failed', 'error'].includes(job?.state); }
export function isTerminalJobResponse(job, jobId) {
  return typeof jobId === 'string' && jobId.length > 0 && job?.id === jobId && jobFinished(job);
}
export function sshInput(form) {
  const port = Number(form.port);
  if (!form.host.trim() || !form.username.trim()) throw new Error('请填写服务器地址和用户名');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SSH 端口应为 1–65535');
  return { host: form.host.trim(), port, username: form.username.trim(), name: form.name.trim() || form.host.trim(), source: form.source, ...sshCredentials(form) };
}
export function sshCredentials(form) {
  if (form.auth === 'agent') return {};
  if (form.auth === 'key') return { privateKey: form.privateKey, passphrase: form.passphrase };
  return { password: form.password };
}
/** Only isolated loopback proxies or trusted HTTPS workbenches may be embedded. */
export function workbenchUrl(value, origin) {
  const url = new URL(value, origin);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw new Error('工作台地址无效');
  return url.href;
}
