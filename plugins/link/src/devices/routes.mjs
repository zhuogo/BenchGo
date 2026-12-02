import { normalizeRoutes, normalizeTarget } from './registry.mjs';
import { probeRemote, remoteJson } from './remote.mjs';

const unreachable = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET']);
const transient = new Set(['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN']);
const gatewayUnavailable = new Set([502, 503, 504]);
const relayTlsError = /^(?:ERR_(?:SSL|TLS)_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_|INVALID_CA$)/;
const routePriority = (route, index) => Number.isInteger(route.priority) ? route.priority : index;
const cooling = (route, now) => Number.isInteger(route.cooldownUntil) && route.cooldownUntil > now;
const loopback = value => {
  const host = new URL(value).hostname;
  return host === 'localhost' || host === '[::1]' || /^127\./.test(host);
};
export function deviceIdentity(candidate, value) {
  const { hostId, authorizationId } = value ?? {};
  const known = [candidate.hostId, candidate.relayTarget, candidate.pin && 'sha256:' + candidate.pin,
    ...(candidate.routes?.filter(route => route.kind === 'direct').map(route => 'sha256:' + route.pin) ?? [])].filter(Boolean);
  if (hostId !== undefined && (typeof hostId !== 'string' || !/^sha256:[A-Za-z0-9+/]{43}=$/.test(hostId) || known.some(id => id !== hostId))
    || authorizationId !== undefined && (typeof authorizationId !== 'string' || !authorizationId || authorizationId.length > 256
      || candidate.authorizationId && candidate.authorizationId !== authorizationId)) {
    throw Object.assign(new Error('目标设备身份或配对授权已变化'), { code: 'IDENTITY_CHANGED', status: 409 });
  }
  const routes = normalizeRoutes(value?.routes);
  if (routes?.some(route => route.kind === 'direct' && 'sha256:' + route.pin !== hostId || route.relayTarget && route.relayTarget !== hostId)) {
    throw Object.assign(new Error('主机提供的连接路线与已配对身份不一致'), { code: 'IDENTITY_CHANGED', status: 409 });
  }
  return { hostId, authorizationId, routes };
}
export async function openRemoteWorkbench(candidate, { agent, groupAssetLease } = {}) {
  const expectedHostId = candidate.hostId || candidate.relayTarget || (candidate.pin ? 'sha256:' + candidate.pin : undefined);
  const { value, headers } = await remoteJson(candidate, '/link/api/workbench', {
    expectedHostId, expectedAuthorizationId: candidate.authorizationId, ...(groupAssetLease && { groupAssetLease: true }),
  }, { agent, timeout: 3500 });
  const cookie = headers['set-cookie']?.find(value => value.startsWith('dsh_link_workbench='));
  if (!cookie || value?.url !== '/link/workbench/' || !value.hostId || !value.authorizationId || groupAssetLease && value.groupAssetLease !== true) {
    throw Object.assign(new Error('请更新目标主机上的 BenchGo 以打开工作台'), { status: 409 });
  }
  return { ...deviceIdentity(candidate, value), cookie };
}
/** Stable route order: direct first, then relays by configured priority. */
export function orderRoutes(routes, now = Date.now()) {
  const direct = routes.map((route, index) => ({ route, index })).filter(({ route }) => route.kind === 'direct');
  const relay = routes.map((route, index) => ({ route, index }))
    .filter(({ route }) => route.kind === 'relay')
    .sort((a, b) => routePriority(a.route, a.index) - routePriority(b.route, b.index) || a.index - b.index);
  return [...direct, ...relay].filter(({ route }) => !cooling(route, now)).map(({ route }) => route);
}
/** Choose only among authenticated pairing candidates, before any business request is sent. */
export async function selectRoute(target, { timeout = 2500, signal, probe = probeRemote, accept, onHealth, connectFirst = false, openSsh } = {}) {
  const routes = normalizeRoutes(target.routes) ?? [];
  // Older pairings have one saved endpoint and retain their established trust policy.
  if (!routes.length && !openSsh) {
    const candidate = { ...target, ...normalizeTarget(target) };
    if (!connectFirst && target.ssh) await probe({ url: candidate.url, pin: candidate.pin }, { timeout, signal });
    signal?.throwIfAborted();
    await accept?.(candidate);
    return candidate;
  }
  // A remote host's loopback names this client after crossing a relay/LAN.
  // Keep it only when pairing explicitly admitted that same local endpoint
  // (including the SSH tunnel); never probe another machine's advertised one.
  const saved = target.url ? normalizeTarget(target) : undefined;
  const admitted = saved?.url;
  if (!routes.length && saved?.pin) routes.push({ ...saved, kind: 'direct' });
  const candidates = routes.filter(route => route.kind !== 'direct' || !loopback(route.url) || route.url === admitted);
  const now = Date.now(), ordered = orderRoutes(candidates, now);
  const relayIndex = ordered.findIndex(route => route.kind === 'relay');
  const directEnd = relayIndex === -1 ? ordered.length : relayIndex;
  const localRoutes = openSsh ? [{ kind: 'ssh' }] : [];
  if ((target.pairedEndpointFallback === true || !routes.length) && admitted && !saved.pin && !loopback(admitted) &&
      !candidates.some(route => route.url === admitted)) {
    const publicRoute = { kind: target.relayTarget ? 'relay' : 'public', url: admitted, relayTarget: target.relayTarget };
    if (openSsh && !publicRoute.relayTarget) localRoutes.unshift(publicRoute);
    else ordered.push(publicRoute);
  }
  ordered.splice(directEnd, 0, ...localRoutes);
  const retryAt = Math.min(...candidates.filter(route => route.kind === 'relay' && cooling(route, now)).map(route => route.cooldownUntil));
  const recovering = () => Object.assign(new Error('中继连接正在恢复，请稍后重试或在设备中心检查连接'), { code: 'ROUTES_COOLDOWN', status: 503, retryAt });
  if (!ordered.length) {
    const error = Number.isFinite(retryAt)
      ? recovering()
      : Object.assign(new Error('目标未提供可用的设备连接地址，请在设备中心重新连接'), { code: 'OFFLINE' });
    throw error;
  }
  const attempts = [...ordered];
  const controller = new AbortController();
  const probeSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const preflights = new Map();
  const preflight = (index, delay) => {
    const route = attempts[index];
    const pending = preflights.get(index);
    if (pending) {
      if (!delay) pending.start();
      return pending.result;
    }
    const { promise: result, resolve } = Promise.withResolvers();
    let timer, started = false;
    const start = () => {
      if (started) return;
      started = true;
      clearTimeout(timer);
      probeSignal.removeEventListener('abort', cancel);
      Promise.resolve().then(() => {
        probeSignal.throwIfAborted();
        return probe({ url: route.url, pin: route.kind === 'direct' ? route.pin : '' }, { timeout, signal: probeSignal });
      }).then(() => resolve(null), resolve);
    };
    const cancel = () => { clearTimeout(timer); resolve(probeSignal.reason); };
    preflights.set(index, { result, start });
    if (delay) {
      timer = setTimeout(start, delay);
      probeSignal.addEventListener('abort', cancel, { once: true });
    } else start();
    return result;
  };
  let lastError, sshError, retryQueued = false;
  try {
    for (let index = 0; index < attempts.length; index++) {
      signal?.throwIfAborted();
      const route = attempts[index];
      const needsProbe = route.kind !== 'ssh' && (!connectFirst || index > 0);
      // Bound the SSH attempt when there is another path to try.
      const sshDeadline = route.kind === 'ssh' && index + 1 < attempts.length ? AbortSignal.timeout(3500) : undefined;
      const current = needsProbe ? preflight(index) : null;
      for (let offset = 1; offset <= 2 && index + offset < ordered.length; offset++) {
        if (route.kind === 'ssh' || ordered[index + offset].kind === 'ssh') break;
        preflight(index + offset, 100 * offset);
      }
      let candidate;
      try {
        if (current) {
          const error = await current;
          if (error) throw error;
        }
        signal?.throwIfAborted();
        if (route.kind === 'ssh') {
          const sshSignal = sshDeadline && signal ? AbortSignal.any([signal, sshDeadline]) : sshDeadline ?? signal;
          candidate = await openSsh(sshSignal);
          if (!connectFirst) await probe({ url: candidate.url, pin: candidate.pin }, { timeout, signal: sshSignal });
        } else {
          candidate = { ...target, url: route.url, pin: route.kind === 'direct' ? route.pin : '', relayTarget: route.relayTarget };
        }
        await accept?.(candidate, route.kind === 'public' ? undefined : route);
        signal?.throwIfAborted();
      } catch (error) {
        signal?.throwIfAborted();
        const status = error.statusCode ?? error.status;
        const sshHostKeyMismatch = route.kind === 'ssh' && error.sshHostKeyMismatch === true;
        if ((error.code === 'IDENTITY_CHANGED' && !sshHostKeyMismatch) || ['ERR_LINK_CERTIFICATE', 'UNAUTHORIZED'].includes(error.code) || [401, 403].includes(status)) throw error;
        const sshCredentialError = sshHostKeyMismatch || (route.kind === 'ssh' && error.code === 'SSH_AUTH_REQUIRED');
        if (sshCredentialError) sshError = error;
        const sshUnavailable = sshCredentialError || sshDeadline?.aborted;
        const relayTlsUnavailable = (route.kind === 'relay' || Boolean(route.relayTarget)) && relayTlsError.test(error.code ?? '');
        if (!sshUnavailable && !relayTlsUnavailable && !unreachable.has(error.code) && !gatewayUnavailable.has(status)) throw error;
        lastError = relayTlsUnavailable
          ? Object.assign(new Error('中继 TLS 验证失败，请检查中继证书或服务', { cause: error }), { code: 'RELAY_TLS_FAILED', status: 503 })
          : sshDeadline?.aborted && !sshCredentialError ? sshDeadline.reason : error;
        if (!retryQueued && route.kind === 'relay' && transient.has(error.code)) { retryQueued = true; attempts.push(route); continue; }
        if (route.kind === 'relay') await onHealth?.(route, 'unhealthy', { cooldownUntil: Date.now() + 10_000, lastError: lastError.message });
        continue;
      }
      if (route.kind === 'relay') await onHealth?.(route, 'healthy', { cooldownUntil: 0, lastError: null });
      return candidate;
    }
  } finally {
    controller.abort();
  }
  if (sshError) throw sshError;
  if (retryAt > Date.now() && Number.isFinite(retryAt)) throw recovering();
  throw lastError;
}
